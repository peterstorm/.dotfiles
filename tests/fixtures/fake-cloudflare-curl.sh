#!/usr/bin/env bash
# A fake `curl` for the Cloudflare DNS-01 token contracts (the scope checker and the seal script).
# It answers like a correctly scoped token (DNS Edit + Zone Read on one zone, nothing else) and
# lets a test switch one thing at a time: a path the token can wrongly reach, a failing write, a
# garbage response. It records its argv and its stdin, so a test can prove the token travelled by
# stdin only. The ids it knows are fixed: account ACCT, zone ZONE (example.test), other zone OTHER.
#
# Switches (environment; paths are matched against everything after /client/v4):
#   FAKE_ALLOW_EXACT   space-separated EXACT paths a too-broad token also reaches (any method).
#                      Exact on purpose: a substring such as /tokens would also match /tokens/verify.
#   FAKE_BAD_REQUEST   substrings answered 400: got past authorization, then failed validation
#   FAKE_NOT_FOUND     substrings answered 404: a typo'd endpoint, not a refusal
#   FAKE_GARBAGE       every call answers 502 with an HTML body
#   FAKE_NO_DNS_EDIT   the TXT create is refused (403)
#   FAKE_NO_RECORD_ID  the TXT create answers 200 but without a record id
#   FAKE_DELETE_FAILS  the TXT delete is refused (403)
#   FAKE_LEFTOVER      the check for a leftover record finds one
#   FAKE_VERIFY_INACTIVE   the token verifies as not active
#   FAKE_LOOKUP_EMPTY  the zone lookup by name finds nothing
#   FAKE_ZONES         the JSON body of the zone list
#   FAKE_ARGV, FAKE_STDIN  files this fake appends its argv and its stdin config to
cfg=$(cat) # `-K -`: the Authorization header arrives as a config on stdin
printf '%s\n' "$*" >>"${FAKE_ARGV:-/dev/null}"
printf '%s\n' "$cfg" >>"${FAKE_STDIN:-/dev/null}"
method=GET url=
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method=$2; shift ;;
    http*) url=$1 ;;
  esac
  shift
done
path=${url#*/client/v4}
reply() { printf '%s\n%s' "$2" "$1"; } # reply STATUS BODY, as `-w '\n%{http_code}'` appends it
deny='{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}'
zones='{"success":true,"result":[{"name":"example.test"}]}'

if [ -n "${FAKE_GARBAGE:-}" ]; then reply 502 '<html>bad gateway</html>'; exit 0; fi
for frag in ${FAKE_NOT_FOUND:-}; do
  case "$path" in *"$frag"*) reply 404 '{"success":false,"errors":[{"code":7003,"message":"No route"}]}'; exit 0 ;; esac
done
for frag in ${FAKE_BAD_REQUEST:-}; do
  case "$path" in *"$frag"*) reply 400 '{"success":false,"errors":[{"code":1004,"message":"invalid body"}]}'; exit 0 ;; esac
done
for exact in ${FAKE_ALLOW_EXACT:-}; do
  if [ "$path" = "$exact" ]; then reply 200 '{"success":true,"result":[]}'; exit 0; fi
done
case "$method $path" in
  "GET /accounts/ACCT/tokens/verify")
    if [ -n "${FAKE_VERIFY_INACTIVE:-}" ]; then reply 200 '{"success":true,"result":{"status":"disabled"}}'; else reply 200 '{"success":true,"result":{"status":"active"}}'; fi ;;
  "GET /zones?name=example.test")
    if [ -n "${FAKE_LOOKUP_EMPTY:-}" ]; then reply 200 '{"success":true,"result":[]}'; else reply 200 '{"success":true,"result":[{"id":"ZONE","name":"example.test"}]}'; fi ;;
  "POST /zones/ZONE/dns_records")
    if [ -n "${FAKE_NO_DNS_EDIT:-}" ]; then reply 403 "$deny"
    elif [ -n "${FAKE_NO_RECORD_ID:-}" ]; then reply 200 '{"success":true,"result":{}}'
    else reply 200 '{"success":true,"result":{"id":"rec1"}}'; fi ;;
  "DELETE /zones/ZONE/dns_records/rec1")
    if [ -n "${FAKE_DELETE_FAILS:-}" ]; then reply 403 "$deny"; else reply 200 '{"success":true,"result":{"id":"rec1"}}'; fi ;;
  "GET /zones/ZONE/dns_records?type=TXT&name="*)
    if [ -n "${FAKE_LEFTOVER:-}" ]; then reply 200 '{"success":true,"result":[{"id":"rec1"}]}'; else reply 200 '{"success":true,"result":[]}'; fi ;;
  "GET /zones?per_page=50") reply 200 "${FAKE_ZONES:-$zones}" ;;
  *) reply 403 "$deny" ;;
esac
