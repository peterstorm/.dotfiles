#!/bin/sh
# Stand-in for curl in tests/seal-scaleway-backup-contract.sh: records argv in FAKE_ARGV, and what identifies
# each request in FAKE_SENT (method, signature, URL, and the config from stdin). Prints the status for the
# -X method: FAKE_PUT (default 200), FAKE_GET and FAKE_DELETE (default 403).
set -eu
printf '%s\n' "$*" >>"$FAKE_ARGV"
method='' sigv4='' url=''
while [ $# -gt 0 ]; do
  case $1 in
    -X) method=$2; shift ;;
    --aws-sigv4) sigv4=$2; shift ;;
    -K | -o | -w | --data-binary) shift ;;
    -*) ;;
    *) url=$1 ;;
  esac
  shift
done
{ printf '%s %s %s\n' "$method" "$sigv4" "$url"; cat; } >>"$FAKE_SENT"
case $method in PUT) printf '%s' "${FAKE_PUT:-200}" ;; GET) printf '%s' "${FAKE_GET:-403}" ;; DELETE) printf '%s' "${FAKE_DELETE:-403}" ;; esac
