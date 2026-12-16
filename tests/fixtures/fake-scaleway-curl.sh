#!/bin/sh
# Stand-in for curl in tests/seal-scaleway-key-contract.sh. Answers like the Scaleway API for the
# two calls scripts/seal-scaleway-key.sh makes, and records its argv (FAKE_ARGV) so the contract
# can prove the secret key never reaches a command line.
#   FAKE_KEY_MODE = ok (default) | bad | noproject   -- 200 | 401 | 403 on the servers list
#   FAKE_AVAILABILITY = available (default) | scarce | shortage
set -eu
printf '%s\n' "$*" >>"${FAKE_ARGV:-/dev/null}"
cat >/dev/null # a -K - config (the secret key) may arrive on stdin; drop it

out='' url=''
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift ;;
    -K | -w | -H | -X | --data) shift ;;
    -*) ;;
    *) url=$1 ;;
  esac
  shift
done
respond() { printf '%s' "$2" >"$out"; printf '%s' "$1"; }

case $url in
  */products/servers/availability)
    respond 200 "{\"servers\":{\"DEV1-M\":{\"availability\":\"${FAKE_AVAILABILITY:-available}\"}}}" ;;
  */servers\?project=*)
    case ${FAKE_KEY_MODE:-ok} in
      ok) respond 200 '{"servers":[]}' ;;
      bad) respond 401 '{"type":"denied_authentication"}' ;;
      noproject) respond 403 '{"type":"permissions_denied"}' ;;
    esac ;;
  *) respond 404 '{}' ;;
esac
