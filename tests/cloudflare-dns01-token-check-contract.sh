#!/usr/bin/env bash
# Contract for scripts/check-cloudflare-dns01-token.sh, the behavioural scope check for the
# cert-manager DNS-01 token.
#
# The checker is a gate: a token is sealed only when it exits 0. The first version of this gate
# had its pass/fail counters incremented inside pipeline subshells, so it always saw "0 failed"
# and sealed a token whose own output showed failures. What makes a gate trustworthy is pinned
# here: every probe is pinned by its own name (delete one and its case goes red), every
# unexpected access, every "refusal" that is not an authorization refusal and every empty or
# garbage response ends in a non-zero exit and never in "ALL CLEAR", a miscount fails closed, and
# the token reaches curl through stdin only and is never printed.
#
# curl is replaced by tests/fixtures/fake-cloudflare-curl.sh, which records its argv and stdin.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK="${CHECK_UNDER_TEST:-$ROOT/scripts/check-cloudflare-dns01-token.sh}" # overridable so mutants can be tried
SH_UNDER_TEST="${SH_UNDER_TEST:-sh}"
FAKE_CURL="$ROOT/tests/fixtures/fake-cloudflare-curl.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

[ -f "$CHECK" ] || fail "missing $CHECK"
[ -x "$FAKE_CURL" ] || fail "missing or not executable: $FAKE_CURL"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
TOKEN=FAKE_not_a_cloudflare_token_0123456789 # a fixture: neutral prefix so no secret scanner can mistake it

OUT=
RC=0
cases=0

run() { # run [ENV=value ...] : the checker against the fake curl, token on stdin; sets OUT and RC
  : >"$tmp/argv"
  : >"$tmp/stdin"
  RC=0
  OUT=$(printf '%s' "$TOKEN" | env CURL="$FAKE_CURL" FAKE_ARGV="$tmp/argv" FAKE_STDIN="$tmp/stdin" \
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

pinned() { # pinned VERDICT LABEL [ENV=value ...] : blocked, and that probe is the one that failed
  verdict=$1 # "not refused: " for a refusal probe, "" for a check that must succeed
  label=$2
  shift 2
  blocked "$label" "$@"
  case "$OUT" in
    *"FAIL  $verdict$label (HTTP"*) ;;
    *) fail "$label was not reported by its own probe: $OUT" ;;
  esac
}

usage_error() { # usage_error LABEL STDIN [ENV=value ...] : bad input is exit 2, never a pass
  label=$1
  stdin=$2
  shift 2
  RC=0
  OUT=$(printf '%s' "$stdin" | env CURL="$FAKE_CURL" "$@" "$SH_UNDER_TEST" "$CHECK" 2>&1) || RC=$?
  cases=$((cases + 1))
  [ "$RC" -eq 2 ] || fail "$label must exit 2, got $RC"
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

# 3. Every refusal probe is pinned by its own name: a token that wrongly reaches that exact path
# fails that probe and no other. Paths are exact, so /tokens cannot also hit /tokens/verify.
pinned "not refused: " "another zone" FAKE_ALLOW_EXACT=/zones/OTHER
pinned "not refused: " "another zone's DNS records" "FAKE_ALLOW_EXACT=/zones/OTHER/dns_records?per_page=1"
pinned "not refused: " "DNS write in another zone" FAKE_ALLOW_EXACT=/zones/OTHER/dns_records
pinned "not refused: " "Zero Trust Access write" FAKE_ALLOW_EXACT=/accounts/ACCT/access/apps
pinned "not refused: " "Cloudflare Tunnel write" FAKE_ALLOW_EXACT=/accounts/ACCT/cfd_tunnel
pinned "not refused: " "API token creation" FAKE_ALLOW_EXACT=/accounts/ACCT/tokens
pinned "not refused: " "API token listing" FAKE_ALLOW_EXACT=/accounts/ACCT/tokens
pinned "not refused: " "zone rulesets read" FAKE_ALLOW_EXACT=/zones/ZONE/rulesets
pinned "not refused: " "zone ssl/certificate_packs read" FAKE_ALLOW_EXACT=/zones/ZONE/ssl/certificate_packs
pinned "not refused: " "zone firewall/access_rules/rules read" FAKE_ALLOW_EXACT=/zones/ZONE/firewall/access_rules/rules

# 4. Every check that must succeed is pinned too.
pinned "" "token verifies active" FAKE_VERIFY_INACTIVE=1
pinned "" "looks up example.test by name (Zone Read)" FAKE_LOOKUP_EMPTY=1
pinned "" "creates a TXT record (DNS Edit)" FAKE_NO_DNS_EDIT=1
pinned "" "deletes it again" FAKE_DELETE_FAILS=1
case "$OUT" in *LEFTOVER*) ;; *) fail "an undeletable record was not reported as LEFTOVER: $OUT" ;; esac
pinned "" "leaves no record behind" FAKE_LEFTOVER=1
pinned "" "sees only example.test in the zone list" \
  FAKE_ZONES='{"success":true,"result":[{"name":"example.test"},{"name":"other.test"}]}'

# 5. A create that may have committed says so; a clean refusal stays quiet (nothing was created).
blocked "a create that answered without a record id" FAKE_NO_RECORD_ID=1
case "$OUT" in *UNCERTAIN*) ;; *) fail "an ambiguous create was not reported as UNCERTAIN: $OUT" ;; esac
blocked "a create that was refused" FAKE_NO_DNS_EDIT=1
case "$OUT" in *UNCERTAIN*) fail "a clean refusal must not raise the UNCERTAIN note: $OUT" ;; esac

# 6. A 404 is not a refusal (a typo'd endpoint must not look like a closed door), and neither is
# a 400: on a write it means authorization passed and only validation failed. Garbage fails closed.
blocked "404 where a refusal was expected" FAKE_NOT_FOUND=/cfd_tunnel
blocked "400 on the Access write" FAKE_BAD_REQUEST=/access/apps
blocked "400 on the Tunnel write" FAKE_BAD_REQUEST=/cfd_tunnel
blocked "garbage responses" FAKE_GARBAGE=1

# 7. The miscount guard fails closed, in both directions: copies of the checker whose expected
# count is wrong must exit 4 with INTERNAL ERROR and never print ALL CLEAR.
expected=$(sed -n 's/^expected=\([0-9][0-9]*\)$/\1/p' "$CHECK")
[ -n "$expected" ] || fail "cannot find the expected count in $CHECK"
real_check=$CHECK
for wrong in $((expected - 1)) $((expected + 1)); do
  sed "s/^expected=$expected\$/expected=$wrong/" "$real_check" >"$tmp/miscount.sh"
  cmp -s "$real_check" "$tmp/miscount.sh" && fail "the miscount mutation did not apply to $real_check"
  CHECK="$tmp/miscount.sh"
  run
  CHECK=$real_check
  [ "$RC" -eq 4 ] || fail "expected=$wrong: a miscount must exit 4, got $RC"$'\n'"$OUT"
  case "$OUT" in *"INTERNAL ERROR"*) ;; *) fail "expected=$wrong: no INTERNAL ERROR message: $OUT" ;; esac
  case "$OUT" in *"ALL CLEAR"*) fail "expected=$wrong: a miscount printed ALL CLEAR" ;; esac
done

# 8. Bad input is a usage error (exit 2), not a pass.
usage_error "missing ids" "$TOKEN"
usage_error "an empty token" "" CF_ACCOUNT_ID=A CF_ZONE_ID=Z CF_ZONE_NAME=z.test CF_DENY_ZONE_ID=O
usage_error "a malformed token" "not a token!" CF_ACCOUNT_ID=A CF_ZONE_ID=Z CF_ZONE_NAME=z.test CF_DENY_ZONE_ID=O

printf 'PASS: cloudflare DNS-01 token check contract (%s runs under %s)\n' "$cases" "$SH_UNDER_TEST"
