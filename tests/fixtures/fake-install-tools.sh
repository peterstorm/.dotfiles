#!/bin/sh
# Stand-in for ssh, nix and terraform in tests/install-scaleway-node-contract.sh, chosen by the name
# it is called through (a symlink). Nothing here touches a network or a disk.
#   ssh:  FAKE_SSH_DOWN=1 (connection fails), FAKE_NIXOS=node (an installed node: root is refused,
#         peterstorm answers) | root (NixOS that lets root in) | installer (nixos-anywhere's),
#         FAKE_OS_ANSWER (replaces what root answers about its system; "lost": the connection breaks),
#         FAKE_DISKS (lsblk -dnpo NAME,TYPE output; default "/dev/sda disk")
#   nix:  eval prints FAKE_DECLARED (default /dev/sda); run records its argv in FAKE_RUN, the
#         --extra-files directory in FAKE_FILES_DIR, and the placed key's mode and content in
#         FAKE_KEY_SEEN, then exits FAKE_RUN_RC (default 0)
#   terraform: `output -raw server_ip` prints FAKE_TF_IP
set -eu

case $(basename "$0") in
  ssh)
    [ "${FAKE_SSH_DOWN:-0}" = 1 ] && exit 255
    user=
    while [ $# -gt 0 ]; do
      case $1 in
        -o) shift 2 ;;
        *@*) user=${1%%@*}; shift; break ;;
        *) shift ;;
      esac
    done
    case "${FAKE_NIXOS:-}:$user" in node:root | :peterstorm) exit 255 ;; esac
    case "$*" in
      true) exit 0 ;;
      "test -e /etc/NIXOS") [ -n "${FAKE_NIXOS:-}" ] ;;
      *VARIANT_ID*)
        [ "${FAKE_OS_ANSWER-}" != lost ] || exit 255
        case ${FAKE_NIXOS:-} in root) os=installed ;; installer) os=installer ;; *) os=other ;; esac
        printf '%s\n' "${FAKE_OS_ANSWER-$os}" ;;
      lsblk*) printf '%s\n' "${FAKE_DISKS-/dev/sda disk}" ;;
      *) echo "fake ssh: unexpected command: $*" >&2; exit 99 ;;
    esac ;;
  nix)
    case $1 in
      eval) printf '%s' "${FAKE_DECLARED:-/dev/sda}" ;;
      run)
        printf '%s\n' "$*" >"$FAKE_RUN"
        dir=''
        while [ $# -gt 0 ]; do
          [ "$1" = --extra-files ] && { dir=$2; break; }
          shift
        done
        printf '%s' "$dir" >"$FAKE_FILES_DIR"
        key="$dir/var/lib/sops-nix/keys.txt"
        { stat -c %a "$key" 2>/dev/null || stat -f %Lp "$key"; cat "$key"; } >"$FAKE_KEY_SEEN"
        exit "${FAKE_RUN_RC:-0}" ;;
      *) echo "fake nix: unexpected: $*" >&2; exit 99 ;;
    esac ;;
  terraform) printf '%s' "${FAKE_TF_IP:?}" ;;
  *) echo "fake-install-tools: called as $(basename "$0")" >&2; exit 99 ;;
esac
