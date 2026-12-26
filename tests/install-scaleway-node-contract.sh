#!/usr/bin/env bash
# Contract for scripts/install-scaleway-node.sh, which erases a disk, so what is pinned is mostly
# when it refuses. nixos-anywhere runs only when the target is reachable, not an installed node, has
# exactly one disk and it is the one the flake declares, the sealed age identity is .sops.yaml's
# &scaleway recipient, and the off-region backup secret is committed. When it runs, it gets the flake, the target, a remote
# build and an --extra-files tree holding that identity at /var/lib/sops-nix/keys.txt, mode 600;
# the tree is gone afterwards, success or failure. Usage errors exit 2, refusals 1, a failed
# install 3.
#
# Runs in scratch repos with throwaway age keys, real sops and age-keygen, and
# tests/fixtures/fake-install-tools.sh standing in for ssh, nix and terraform.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="${INSTALL_UNDER_TEST:-$ROOT/scripts/install-scaleway-node.sh}"
FAKE="$ROOT/tests/fixtures/fake-install-tools.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

for tool in sops age-keygen jq git; do command -v "$tool" >/dev/null || fail "needs $tool on PATH"; done
for f in "$SCRIPT" "$FAKE"; do [ -f "$f" ] || fail "missing $f"; done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
IP=192.0.2.10 # TEST-NET-1

mkdir -p "$tmp/bin"
for t in ssh nix terraform; do ln -s "$FAKE" "$tmp/bin/$t"; done

age-keygen -o "$tmp/operator.txt" 2>/dev/null
operator=$(age-keygen -y "$tmp/operator.txt")
export SOPS_AGE_KEY_FILE="$tmp/operator.txt"
age-keygen -o "$tmp/node.txt" 2>/dev/null
node=$(age-keygen -y "$tmp/node.txt")
age-keygen -o "$tmp/other.txt" 2>/dev/null
other=$(age-keygen -y "$tmp/other.txt")

new_repo() { # new_repo NAME RECIPIENT: a repo whose .sops.yaml names RECIPIENT as &scaleway
  repo=$tmp/$1
  mkdir -p "$repo/scripts" "$repo/secrets/hosts/scaleway"
  cp "$SCRIPT" "$repo/scripts/install-scaleway-node.sh"
  printf 'keys:\n  - &op %s\n  - &scaleway %s\ncreation_rules:\n  - path_regex: secrets/.*\\.yaml$\n    key_groups:\n    - age:\n      - *op\n' \
    "$operator" "$2" >"$repo/.sops.yaml"
  K="$(cat "$tmp/node.txt")" jq -n '{age_key: env.K}' \
    | (cd "$repo" && sops --encrypt --input-type json --output-type yaml \
        --filename-override secrets/hosts/scaleway/age-key.yaml /dev/stdin) \
    >"$repo/secrets/hosts/scaleway/age-key.yaml"
  echo sealed >"$repo/secrets/hosts/scaleway/backup.yaml"
  git -C "$repo" init -q
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm fixture
}

OUT='' RC=0 cases=0
install() { # install REPO [ARG...] -- [ENV=value ...]
  repo=$1
  shift
  args=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do args+=("$1"); shift; done
  [ $# -gt 0 ] && shift
  rm -f "$tmp/run" "$tmp/files" "$tmp/key"
  RC=0
  OUT=$(env NIX="$tmp/bin/nix" SSH="$tmp/bin/ssh" TERRAFORM="$tmp/bin/terraform" \
    FAKE_RUN="$tmp/run" FAKE_FILES_DIR="$tmp/files" FAKE_KEY_SEEN="$tmp/key" "$@" \
    sh "$repo/scripts/install-scaleway-node.sh" ${args[@]+"${args[@]}"} 2>&1) || RC=$?
  cases=$((cases + 1))
}
ran() { [ -e "$tmp/run" ]; }
refused() { # refused WHY: exit 1 and nixos-anywhere never ran
  [ "$RC" -eq 1 ] || fail "$1: expected a refusal (exit 1), got $RC"$'\n'"$OUT"
  if ran; then fail "$1: nixos-anywhere ran anyway"; fi
}
tree_removed() { [ ! -e "$(cat "$tmp/files")" ] || fail "$1: the --extra-files tree (plaintext identity) was left behind"; }

new_repo ok "$node"

# 1. The happy path: the right arguments, the identity placed 0600, the tree removed.
install "$tmp/ok" "$IP"
[ "$RC" -eq 0 ] || fail "a good target must install; exit $RC"$'\n'"$OUT"
run=$(cat "$tmp/run")
for want in "run github:nix-community/nixos-anywhere/" "--flake $tmp/ok#scaleway" "--target-host root@$IP" "--build-on remote" "--extra-files "; do
  case "$run" in *"$want"*) ;; *) fail "nixos-anywhere was not given '$want': $run" ;; esac
done
[ "$(head -n 1 "$tmp/key")" = 600 ] || fail "keys.txt was mode $(head -n 1 "$tmp/key"), not 600"
[ "$(tail -n +2 "$tmp/key")" = "$(cat "$tmp/node.txt")" ] || fail "keys.txt is not the sealed node identity"
tree_removed "after success"
case "$OUT" in *AGE-SECRET-KEY*) fail "the identity was printed" ;; esac

# 2. No argument: the target is Terraform's server_ip.
install "$tmp/ok" -- FAKE_TF_IP="$IP"
[ "$RC" -eq 0 ] || fail "the terraform output target must install; exit $RC"$'\n'"$OUT"
case "$(cat "$tmp/run")" in *"root@$IP"*) ;; *) fail "the terraform output was not the target" ;; esac

# 3. An installed node is refused, whether or not it lets root in, and nothing overrides that; the
# installer a failed run left behind is not an installed node.
for kind in node root; do
  install "$tmp/ok" "$IP" -- FAKE_NIXOS=$kind FORCE_REINSTALL=1
  refused "an installed node ($kind)"
  case "$OUT" in *"already runs NixOS"*"-replace=scaleway_instance_server.chatbot"*) ;; *) fail "$kind: the refusal must name the way to reinstall: $OUT" ;; esac
done
install "$tmp/ok" "$IP" -- FAKE_NIXOS=installer
[ "$RC" -eq 0 ] || fail "a rerun over the installer must install; exit $RC"$'\n'"$OUT"

# 3b. No answer is not "nothing installed".
for answer in lost "" garbage; do
  install "$tmp/ok" "$IP" -- FAKE_OS_ANSWER="$answer"
  refused "a target that does not say what runs on it ('$answer')"
done

# 4. Disks: none, two, or not the declared one.
install "$tmp/ok" "$IP" -- FAKE_DISKS=""
refused "no disk"
install "$tmp/ok" "$IP" -- FAKE_DISKS="/dev/sda disk
/dev/sdb disk"
refused "two disks"
install "$tmp/ok" "$IP" -- FAKE_DISKS="/dev/vda disk"
refused "an undeclared disk"
install "$tmp/ok" "$IP" -- FAKE_DISKS="/dev/sda disk
/dev/sr0 rom"
[ "$RC" -eq 0 ] || fail "a CD-ROM is not a disk; exit $RC"$'\n'"$OUT"

# 5. Unreachable target.
install "$tmp/ok" "$IP" -- FAKE_SSH_DOWN=1
refused "an unreachable target"

# 6. The sealed identity is not .sops.yaml's &scaleway recipient.
new_repo mismatch "$other"
install "$tmp/mismatch" "$IP"
refused "a mismatched identity"

# 6b. No committed backup secret: an untracked file is not enough, nix does not see it.
new_repo nobackup "$node"
git -C "$tmp/nobackup" rm -q --cached secrets/hosts/scaleway/backup.yaml
git -C "$tmp/nobackup" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm drop
install "$tmp/nobackup" "$IP"
refused "a node without its off-region backup"
case "$OUT" in *seal-scaleway-backup.sh*) ;; *) fail "the refusal must name the seal script: $OUT" ;; esac

# 7. A failed install exits 3 and still removes the tree.
install "$tmp/ok" "$IP" -- FAKE_RUN_RC=1
[ "$RC" -eq 3 ] || fail "a failed install must exit 3, got $RC"$'\n'"$OUT"
tree_removed "after a failed install"

# 8. Usage: not an IPv4 address, or too many arguments.
for bad in "not-an-ip" "$IP $IP"; do
  # shellcheck disable=SC2086 # deliberate splitting: "$IP $IP" is two arguments
  install "$tmp/ok" $bad
  [ "$RC" -eq 2 ] || fail "'$bad' must be a usage error (exit 2), got $RC"$'\n'"$OUT"
  if ran; then fail "'$bad': nixos-anywhere ran on a usage error"; fi
done

printf 'PASS: install scaleway node contract (%s runs)\n' "$cases"
