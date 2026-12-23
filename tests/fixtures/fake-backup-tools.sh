#!/bin/sh
# Stand-in for curl and terraform in tests/seal-scaleway-backup-contract.sh, chosen by the name it is
# called through (a symlink).
#   curl: records argv in FAKE_ARGV and prints the status for the -X method: FAKE_PUT (default 200),
#         FAKE_GET and FAKE_DELETE (default 403)
#   terraform: `output -raw NAME` prints a fixture; FAKE_TF_DOWN=1 fails, FAKE_CA replaces the CA
set -eu
case $(basename "$0") in
  curl)
    printf '%s\n' "$*" >>"$FAKE_ARGV"
    cat >/dev/null
    while [ $# -gt 0 ]; do [ "$1" = -X ] && { method=$2; break; }; shift; done
    case $method in PUT) printf '%s' "${FAKE_PUT:-200}" ;; GET) printf '%s' "${FAKE_GET:-403}" ;; DELETE) printf '%s' "${FAKE_DELETE:-403}" ;; esac ;;
  terraform)
    [ "${FAKE_TF_DOWN:-0}" = 0 ] || exit 1
    for last in "$@"; do :; done
    case $last in
      database_host) printf 172.16.32.7 ;;
      database_port) printf 5432 ;;
      database_ca) printf '%s' "${FAKE_CA------BEGIN CERTIFICATE-----
fixture
-----END CERTIFICATE-----}" ;;
      *) exit 1 ;;
    esac ;;
esac
