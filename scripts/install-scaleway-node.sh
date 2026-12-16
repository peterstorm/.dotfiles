#!/bin/sh
# Install NixOS (.#scaleway, machines/scaleway) over the bootstrap image of the instance Terraform
# created (k8s/terraform-scaleway), with nixos-anywhere. THIS ERASES THE TARGET'S DISK.
#
#   scripts/install-scaleway-node.sh            # target: `terraform output -raw server_ip`
#   scripts/install-scaleway-node.sh 51.15.x.y  # or name it
#
# Before anything is erased it checks, and refuses on any failure:
#   - the target answers ssh as root and is NOT already NixOS (/etc/NIXOS): a second run against an
#     installed node would wipe the cluster and Redis's volume. Reinstalling is deliberate:
#     FORCE_REINSTALL=1.
#   - the target has exactly one disk, and it is the device machines/scaleway/disks.nix declares
#     (read from the flake, so the config stays the one definition).
#   - the age identity sealed in secrets/hosts/scaleway/age-key.yaml is the one .sops.yaml encrypts
#     the node's secrets to (&scaleway), so ksops (Argo CD) can decrypt them from first boot.
# The identity reaches the node through --extra-files as /var/lib/sops-nix/keys.txt (0600); its
# plaintext lives only in a 0700 temp directory that is removed on exit.
#
# The flake is the committed tree: nix ignores untracked files, so commit machines/scaleway first.
# Pinned by tests/install-scaleway-node-contract.sh. NIX, SSH, SOPS, AGE_KEYGEN and TERRAFORM
# replace the tools (the contract passes fakes).
#
# Exit status: 0 installed; 1 a check refused; 2 usage; 3 the install failed.
set -eu

NIXOS_ANYWHERE=github:nix-community/nixos-anywhere/1.14.0

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH='' cd -- "$here/.." && pwd)
nix_bin=${NIX:-nix}
ssh_bin=${SSH:-ssh}
sops_bin=${SOPS:-sops}
age_keygen=${AGE_KEYGEN:-age-keygen}
terraform_bin=${TERRAFORM:-terraform}

refuse() {
  echo "not installed: $*" >&2
  exit 1
}

usage() {
  echo "usage: $0 [server-ip]${1:+ ($1)}" >&2
  exit 2
}

case $# in
  0) ip=$("$terraform_bin" -chdir="$repo/k8s/terraform-scaleway" output -raw server_ip) \
       || refuse "no target given and \`terraform output server_ip\` failed (apply k8s/terraform-scaleway first)" ;;
  1) ip=$1 ;;
  *) usage ;;
esac
printf '%s\n' "$ip" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' || usage "an IPv4 address, got '$ip'"

# The bootstrap image's host key is thrown away with the image: do not record it.
remote() {
  "$ssh_bin" -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "root@$ip" "$@"
}

# 1. Reachable, and not an installed node.
remote true || refuse "cannot ssh to root@$ip (is the instance up, and is your key in authorized_keys.txt?)"
if remote test -e /etc/NIXOS; then
  [ "${FORCE_REINSTALL:-0}" = 1 ] \
    || refuse "root@$ip already runs NixOS; reinstalling erases its disk (Redis's data with it). Use nixos-rebuild --target-host for changes, or FORCE_REINSTALL=1 to reinstall"
  echo "warning: FORCE_REINSTALL=1: reinstalling over an installed node" >&2
fi

# 2. The disk the config will format is the target's only disk.
declared=$("$nix_bin" eval --raw "$repo#nixosConfigurations.scaleway.config.disko.devices.disk.main.device") \
  || refuse "cannot read disko.devices.disk.main.device from .#scaleway"
# Equal to the one declared device means exactly one disk: none or two cannot match.
disks=$(remote lsblk -dnpo NAME,TYPE | awk '$2 == "disk" { print $1 }' | tr '\n' ' ' | sed 's/ $//')
[ "$disks" = "$declared" ] \
  || refuse "root@$ip's disks are [${disks}], but machines/scaleway/disks.nix formats $declared and expects it to be the only one"

# 3. The sealed identity is the node's recipient in .sops.yaml.
expected=$(sed -n 's/^[[:space:]]*- &scaleway \(age1[0-9a-z]*\).*/\1/p' "$repo/.sops.yaml")
[ -n "$expected" ] || refuse ".sops.yaml has no &scaleway age recipient"

files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT HUP INT TERM
chmod 700 "$files"
mkdir -p "$files/var/lib/sops-nix"
chmod 755 "$files/var" "$files/var/lib" "$files/var/lib/sops-nix"
key="$files/var/lib/sops-nix/keys.txt"
( umask 077; "$sops_bin" -d --extract '["age_key"]' "$repo/secrets/hosts/scaleway/age-key.yaml" > "$key" ) \
  || refuse "cannot decrypt secrets/hosts/scaleway/age-key.yaml"
actual=$("$age_keygen" -y "$key") || refuse "the sealed age identity does not parse"
[ "$actual" = "$expected" ] \
  || refuse "the sealed age identity is $actual, but .sops.yaml encrypts the node's secrets to $expected"

echo "ok: root@$ip, disk $declared, age identity $actual"
echo "installing .#scaleway on $ip; this erases $declared"

# --build-on remote: the closure is x86_64-linux and this may be a Mac.
if ! "$nix_bin" run "$NIXOS_ANYWHERE" -- \
  --flake "$repo#scaleway" \
  --target-host "root@$ip" \
  --build-on remote \
  --extra-files "$files"; then
  echo "install failed: see nixos-anywhere's output above. The node may be half-installed; rerun once fixed (FORCE_REINSTALL=1 if it already reached NixOS)" >&2
  exit 3
fi

echo "installed: ssh peterstorm@$ip, then: kubectl get nodes; kubectl -n argocd get applications (k8s/terraform-scaleway/README.md, Check)"
