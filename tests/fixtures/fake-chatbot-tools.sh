#!/bin/sh
# Stand-in for curl and terraform in tests/seal-scaleway-chatbot-contract.sh, chosen by the name it is
# called through (a symlink).
#   curl: records argv in FAKE_ARGV, then answers by host: FAKE_CLAUDE (default 200), FAKE_RESEND (default
#         401 with the body of a sending-only key; FAKE_RESEND_BODY replaces it), FAKE_GHCR (default 200)
#   terraform: `output -raw NAME` prints a fixture; FAKE_TF_DOWN=1 fails, FAKE_CA replaces the CA
set -eu
case $(basename "$0") in
  curl)
    printf '%s\n' "$*" >>"$FAKE_ARGV"
    cat >/dev/null
    for url in "$@"; do :; done
    case $url in
      https://api.anthropic.com/*) printf '{}\n%s' "${FAKE_CLAUDE:-200}" ;;
      https://api.resend.com/*) printf '%s\n%s' "${FAKE_RESEND_BODY-{\"name\":\"restricted_api_key\"\}}" "${FAKE_RESEND:-401}" ;;
      https://ghcr.io/*) printf '{}\n%s' "${FAKE_GHCR:-200}" ;;
      *) exit 1 ;;
    esac ;;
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
