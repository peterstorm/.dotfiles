#!/bin/sh
# Stand-in for curl in tests/seal-scaleway-chatbot-contract.sh, chosen by the name it is called through (a
# symlink). jq and sops are the real tools, first on PATH here to record their argv.
#   curl: records argv in FAKE_ARGV and its config (stdin) in FAKE_SENT, then answers by host: FAKE_CLAUDE
#         (default 200), FAKE_EMAIL and FAKE_EMAIL_READ (sending and reading at Scaleway; default 400 and 403, a key
#         that only sends), FAKE_GHCR (default 200)
set -eu
case $(basename "$0") in
  curl)
    printf '%s\n' "$*" >>"$FAKE_ARGV"
    for url in "$@"; do :; done
    { printf '== %s\n' "$url"; cat; } >>"$FAKE_SENT"
    case $url in
      https://api.anthropic.com/*) printf '{}\n%s' "${FAKE_CLAUDE:-200}" ;;
      https://api.scaleway.com/*/emails) printf '{}\n%s' "${FAKE_EMAIL:-400}" ;;
      https://api.scaleway.com/*/emails\?*) printf '{}\n%s' "${FAKE_EMAIL_READ:-403}" ;;
      https://ghcr.io/*) printf '{}\n%s' "${FAKE_GHCR:-200}" ;;
      *) exit 1 ;;
    esac ;;
  jq | sops) # the real one, after recording argv
    printf '%s\n' "$*" >>"$FAKE_ARGV"
    PATH=${PATH#*:} exec "$(basename "$0")" "$@" ;;
esac
