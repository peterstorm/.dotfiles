#!/bin/sh
# Stand-in for curl and terraform in tests/seal-scaleway-chatbot-contract.sh, chosen by the name it is
# called through (a symlink). jq and sops are the real tools, first on PATH here to record their argv.
#   curl: records argv in FAKE_ARGV and its config (stdin) in FAKE_SENT, then answers by host: FAKE_CLAUDE (default 200), FAKE_RESEND (default
#         401 with the body of a sending-only key; FAKE_RESEND_BODY replaces it), FAKE_GHCR (default 200)
#   terraform: `output -raw NAME` prints a fixture; FAKE_TF_DOWN=1 fails, FAKE_CA replaces the CA
set -eu
case $(basename "$0") in
  curl)
    printf '%s\n' "$*" >>"$FAKE_ARGV"
    for url in "$@"; do :; done
    { printf '== %s\n' "$url"; cat; } >>"$FAKE_SENT"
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
  jq | sops) # the real one, after recording argv
    printf '%s\n' "$*" >>"$FAKE_ARGV"
    PATH=${PATH#*:} exec "$(basename "$0")" "$@" ;;
esac
