#!/usr/bin/env bash
# Contract for scripts/check-cloudflare-dns01-token.sh, the behavioural scope check for the
# cert-manager DNS-01 token.
#
# The checker is a gate: a token is sealed only when it exits 0. The first version of this gate
# had its pass/fail counters incremented inside pipeline subshells, so it always saw "0 failed"
# and sealed a token that could also read Zero Trust Access apps and Tunnels. What makes a gate
# trustworthy is pinned here: every unexpected access, every "refusal" that is not an
# authorization refusal, every empty or garbage response ends in a non-zero exit and never in
# "ALL CLEAR", and the token reaches curl through stdin only and is never printed.
#
# curl is replaced by a fake that records its argv and stdin and answers from a small table.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK="${CHECK_UNDER_TEST:-$ROOT/scripts/check-cloudflare-dns01-token.sh}" # overridable so mutants can be tried
SH_UNDER_TEST="${SH_UNDER_TEST:-sh}"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

[ -f "$CHECK" ] || fail "missing $CHECK"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
TOKEN=FAKE_not_a_cloudflare_token_0123456789 # a fixture: neutral prefix so no secret scanner can mistake it

cat >"$tmp/curl" <<'FAKE'
#!/usr/bin/env bash
cfg=$(cat) # `-K -`: the Authorization header arrives as a config on stdin
printf '%s\n' "$*" >>"$FAKE_ARGV"
printf '%s\n' "$cfg" >>"$FAKE_STDIN"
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
for frag in ${FAKE_BAD_REQUEST:-}; do # got past authorization, then failed validation
  case "$path" in *"$frag"*) reply 400 '{"success":false,"errors":[{"code":1004,"message":"invalid body"}]}'; exit 0 ;; esac
done
for frag in ${FAKE_ALLOW:-}; do # a too-broad token: also reaches these
  case "$path" in *"$frag"*) reply 200 '{"success":true,"result":[]}'; exit 0 ;; esac
done
case "$method $path" in
  "GET /accounts/ACCT/tokens/verify") reply 200 '{"success":true,"result":{"status":"active"}}' ;;
  "GET /zones?name=example.test") reply 200 '{"success":true,"result":[{"id":"ZONE","name":"example.test"}]}' ;;
  "POST /zones/ZONE/dns_records")
    if [ -n "${FAKE_NO_DNS_EDIT:-}" ]; then reply 403 "$deny"; else reply 200 '{"success":true,"result":{"id":"rec1"}}'; fi ;;
  "DELETE /zones/ZONE/dns_records/rec1")
    if [ -n "${FAKE_DELETE_FAILS:-}" ]; then reply 403 "$deny"; else reply 200 '{"success":true,"result":{"id":"rec1"}}'; fi ;;
  "GET /zones/ZONE/dns_records?type=TXT&name="*) reply 200 '{"success":true,"result":[]}' ;;
  "GET /zones?per_page=50") reply 200 "${FAKE_ZONES:-$zones}" ;;
  *) reply 403 "$deny" ;;
esac
FAKE
chmod +x "$tmp/curl"

OUT=
RC=0
cases=0

run() { # run [ENV=value ...] : the checker against the fake curl, token on stdin; sets OUT and RC
  : >"$tmp/argv"
  : >"$tmp/stdin"
  RC=0
  OUT=$(printf '%s' "$TOKEN" | env CURL="$tmp/curl" FAKE_ARGV="$tmp/argv" FAKE_STDIN="$tmp/stdin" \
    CF_API=https://api.test/client/v4 CF_ACCOUNT_ID=ACCT CF_ZONE_ID=ZONE CF_ZONE_NAME=example.test \
    CF_DENY_ZONE_ID=OTHER "$@" "$SH_UNDER_TEST" "$CHECK" 2>&1) || RC=$?
  cases=$((cases + 1))
}

blocked() { # blocked LABEL [ENV=value ...] : a non-zero exit, and never "ALL CLEAR"
  label=$1
  shift
  run "$@"
  [ "$RC" -ne 0 ] || fail "$label: the gate passed (exit 0)"$'\n'"$OUT"
  case "$OUT" in *"ALL CLEAR"*) fail "$label: printed ALL CLEAR" ;; esac
}

# 1. A correctly scoped token passes, with every check accounted for.
run
[ "$RC" -eq 0 ] || fail "a correctly scoped token must pass; exit $RC"$'\n'"$OUT"
case "$OUT" in *"ALL CLEAR: 16/16 checks passed"*) ;; *) fail "no accounted ALL CLEAR: $OUT" ;; esac

# 2. The token travels by stdin only: never argv, never the output.
if grep -qF "$TOKEN" "$tmp/argv"; then fail "the token reached curl's argv"; fi
grep -qF "$TOKEN" "$tmp/stdin" || fail "the token did not reach curl as a stdin config"
case "$OUT" in *"$TOKEN"*) fail "the token was printed" ;; esac

# 2b. Never a probe that cannot discriminate: Access apps and Tunnels answer 200 and [] to an
# unauthorized token, so they are only ever touched with an invalid-body write.
if grep -E '/(access/apps|cfd_tunnel)' "$tmp/argv" | grep -qv -- '-X POST'; then
  fail "a list endpoint that answers 200 to anyone was probed with a read"
fi

# 3. Each extra the first real token had, and a few neighbours, blocks the gate and is named.
for frag in /access/apps /cfd_tunnel /tokens /rulesets /ssl/certificate_packs \
  /firewall/access_rules/rules /zones/OTHER; do
  blocked "extra access to $frag" FAKE_ALLOW="$frag"
  case "$OUT" in *"FAIL  "*) ;; *) fail "extra access to $frag was not reported as a FAIL: $OUT" ;; esac
done

# 4. Missing capability, a record that cannot be cleaned up, and a second visible zone.
blocked "DNS Edit denied" FAKE_NO_DNS_EDIT=1
blocked "delete refused" FAKE_DELETE_FAILS=1
case "$OUT" in *LEFTOVER*) ;; *) fail "an undeletable record was not reported as LEFTOVER: $OUT" ;; esac
blocked "a second zone visible" \
  FAKE_ZONES='{"success":true,"result":[{"name":"example.test"},{"name":"other.test"}]}'

# 5. A 404 is not a refusal (a typo'd endpoint must not look like a closed door); garbage fails closed.
blocked "404 where a refusal was expected" FAKE_NOT_FOUND=/cfd_tunnel
# 400 on a write means it got past authorization and only failed validation: the permission exists.
blocked "400 on the Access write" FAKE_BAD_REQUEST=/access/apps
blocked "400 on the Tunnel write" FAKE_BAD_REQUEST=/cfd_tunnel
blocked "garbage responses" FAKE_GARBAGE=1

# 6. Bad input is a usage error (exit 2), not a pass.
RC=0
OUT=$(printf '%s' "$TOKEN" | env CURL="$tmp/curl" "$SH_UNDER_TEST" "$CHECK" 2>&1) || RC=$?
[ "$RC" -eq 2 ] || fail "missing ids must exit 2, got $RC"
RC=0
OUT=$(printf '' | env CURL="$tmp/curl" CF_ACCOUNT_ID=A CF_ZONE_ID=Z CF_ZONE_NAME=z.test CF_DENY_ZONE_ID=O \
  "$SH_UNDER_TEST" "$CHECK" 2>&1) || RC=$?
[ "$RC" -eq 2 ] || fail "an empty token must exit 2, got $RC"
RC=0
OUT=$(printf 'not a token!' | env CURL="$tmp/curl" CF_ACCOUNT_ID=A CF_ZONE_ID=Z CF_ZONE_NAME=z.test CF_DENY_ZONE_ID=O \
  "$SH_UNDER_TEST" "$CHECK" 2>&1) || RC=$?
[ "$RC" -eq 2 ] || fail "a malformed token must exit 2, got $RC"

printf 'PASS: cloudflare DNS-01 token check contract (%s runs under %s)\n' "$cases" "$SH_UNDER_TEST"
