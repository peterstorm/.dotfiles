#!/bin/sh
# Behavioural scope check for a Cloudflare API token meant for cert-manager's DNS-01 solver:
# it may look up ONE zone and create/delete DNS records in it, and do nothing else.
#
# Why behaviour and not the policy: a token cannot read its own policy (that needs "API Tokens
# Read", which a DNS-only token must not have) and the Terraform token cannot read it either.
# The dashboard summary is the declaration; this is the proof, as far as a probe can be one.
#
# A probe is only valid if it answers 403 when its permission is missing and something else
# when it is present. Two kinds of endpoint fail that test and are never probed: list endpoints
# that answer an unauthorized token with 200 and [] (Access apps, Tunnels, Workers routes: the
# Terraform token sees 4 apps and a tunnel, the narrow one sees none, both get 200), and
# services that validate or look something up before they authorize (Workers routes, zone
# settings, Access ids: a 400 or a 404 there says nothing). What is left are writes with a body
# no API accepts on services that authorize first (403 without the permission, 400 with it) and
# reads that answer 403. Nothing is ever created or changed.
#
# Known blind spot: a token declared "DNS Edit + Zone Read" on one zone was authorized to PATCH
# a zone setting (a same-value no-op, nothing changed) although the dashboard showed nothing
# else and Cloudflare's schema documents no permission group for that endpoint. It cannot be
# probed without writing a setting, so it is a documented residual, not a check.
#
#   CF_ACCOUNT_ID=… CF_ZONE_ID=… CF_ZONE_NAME=peterstorm.io CF_DENY_ZONE_ID=… \
#     scripts/check-cloudflare-dns01-token.sh < token-file
#
# CF_DENY_ZONE_ID is any OTHER zone in the account (dotslash.dev): it must be refused.
# The token is read from stdin and reaches curl as a config on stdin, never argv, and is never
# printed. One TXT record (_acme-challenge.token-scope-check.<zone>) is created and deleted.
# Output is check names only.
#
# Exit 0 only when every check passed. Any doubt fails: an empty response, a 404 where a
# refusal was expected (a typo'd endpoint is not a refusal), a miscount. A gate that can pass
# by accident is worse than none; the first version of this one did, so the counters live in
# this shell (no check function sits on the right-hand side of a pipe) and the total is
# asserted against `expected`. Adding or removing a check means updating `expected`.
set -u

usage() {
  echo "usage: CF_ACCOUNT_ID=… CF_ZONE_ID=… CF_ZONE_NAME=… CF_DENY_ZONE_ID=… $0 < token-file" >&2
  exit 2
}

[ -n "${CF_ACCOUNT_ID:-}" ] && [ -n "${CF_ZONE_ID:-}" ] && [ -n "${CF_ZONE_NAME:-}" ] \
  && [ -n "${CF_DENY_ZONE_ID:-}" ] || usage
case "$CF_ACCOUNT_ID$CF_ZONE_ID$CF_ZONE_NAME$CF_DENY_ZONE_ID" in
  *[!A-Za-z0-9.-]*) usage ;;
esac
TOKEN=
IFS= read -r TOKEN || [ -n "$TOKEN" ] || usage
[ -n "$TOKEN" ] || usage
case "$TOKEN" in
  *[!A-Za-z0-9_-]*)
    echo "the token has characters a Cloudflare token does not" >&2
    exit 2
    ;;
esac

CURL=${CURL:-curl}
API=${CF_API:-https://api.cloudflare.com/client/v4}

BODY=
CODE=
call() { # call CURL-ARGS... : sets BODY (the response) and CODE (its HTTP status) in THIS shell
  out=$(printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" \
    | "$CURL" -sS -m 30 -K - -H 'Content-Type: application/json' -w '\n%{http_code}' "$@") || out=
  CODE=$(printf '%s\n' "$out" | tail -n 1)
  BODY=$(printf '%s\n' "$out" | sed '$d')
}

pass=0
fail=0
expected=16

pass_check() { # pass_check LABEL : the one place a pass is printed and counted
  printf 'PASS  %s\n' "$1"
  pass=$((pass + 1))
}

fail_check() { # fail_check LABEL DETAIL : the one place a failure is printed and counted
  printf 'FAIL  %s (%s)\n' "$1" "$2"
  fail=$((fail + 1))
}

ok() { # ok LABEL JQ-FILTER : HTTP 200 and the filter holds on the body
  if [ "$CODE" = 200 ] && printf '%s' "$BODY" | jq -e "$2" >/dev/null 2>&1; then
    pass_check "$1"
  else
    fail_check "$1" "HTTP ${CODE:-none}"
  fi
}

denied() { # denied LABEL : an authorization refusal (401/403); a 200 or a 404 is not one
  case "$CODE" in
    401 | 403) pass_check "refused: $1" ;;
    *) fail_check "not refused: $1" "HTTP ${CODE:-none}" ;;
  esac
}

# --- the token is real and active ---
call "$API/accounts/$CF_ACCOUNT_ID/tokens/verify"
[ "$CODE" = 200 ] || call "$API/user/tokens/verify" # a user-owned token verifies here instead
ok "token verifies active" '.success == true and .result.status == "active"'

# --- what it must be able to do: Zone Read + DNS Edit on one zone ---
call "$API/zones?name=$CF_ZONE_NAME"
ok "looks up $CF_ZONE_NAME by name (Zone Read)" \
  ".success == true and ([.result[]? | select(.id == \"$CF_ZONE_ID\" and .name == \"$CF_ZONE_NAME\")] | length) == 1"

rec="_acme-challenge.token-scope-check.$CF_ZONE_NAME"
call -X POST "$API/zones/$CF_ZONE_ID/dns_records" \
  --data "{\"type\":\"TXT\",\"name\":\"$rec\",\"content\":\"token-scope-check\",\"ttl\":120}"
ok "creates a TXT record (DNS Edit)" '.success == true'
rid=$(printf '%s' "$BODY" | jq -r '.result.id // empty' 2>/dev/null)
if [ -n "$rid" ]; then
  call -X DELETE "$API/zones/$CF_ZONE_ID/dns_records/$rid"
  [ "$CODE" = 200 ] \
    || echo "LEFTOVER: TXT record $rec (id $rid) was created and not deleted; remove it by hand" >&2
else
  # no id came back. A clear refusal (400/401/403) means nothing was created; any other answer
  # (200 without an id, a 5xx, a timeout) may have committed the record.
  case "$CODE" in
    400 | 401 | 403) ;;
    *) echo "UNCERTAIN: the TXT create for $rec answered HTTP ${CODE:-none} without a record id; if it was committed, remove it by hand" >&2 ;;
  esac
  CODE=none
  BODY=
fi
ok "deletes it again" '.success == true'
call "$API/zones/$CF_ZONE_ID/dns_records?type=TXT&name=$rec"
ok "leaves no record behind" '.success == true and (.result | length) == 0'

# --- what it must not be able to do ---
call "$API/zones?per_page=50"
ok "sees only $CF_ZONE_NAME in the zone list" \
  ".success == true and ([.result[]?.name] == [\"$CF_ZONE_NAME\"])"
call "$API/zones/$CF_DENY_ZONE_ID"
denied "another zone"
call "$API/zones/$CF_DENY_ZONE_ID/dns_records?per_page=1"
denied "another zone's DNS records"
call -X POST "$API/zones/$CF_DENY_ZONE_ID/dns_records" --data '{}'
denied "DNS write in another zone"
call -X POST "$API/accounts/$CF_ACCOUNT_ID/access/apps" --data '{}'
denied "Zero Trust Access write"
call -X POST "$API/accounts/$CF_ACCOUNT_ID/cfd_tunnel" --data '{}'
denied "Cloudflare Tunnel write"
call -X POST "$API/accounts/$CF_ACCOUNT_ID/tokens" --data '{}'
denied "API token creation"
call "$API/accounts/$CF_ACCOUNT_ID/tokens"
denied "API token listing"
# reads that answer 403 to a token without the group (list endpoints that answer 200 are not probes)
for endpoint in rulesets ssl/certificate_packs firewall/access_rules/rules; do
  call "$API/zones/$CF_ZONE_ID/$endpoint"
  denied "zone $endpoint read"
done

total=$((pass + fail))
if [ "$total" -ne "$expected" ]; then
  echo "INTERNAL ERROR: ran $total checks, expected $expected; reporting nothing" >&2
  exit 4
fi
if [ "$fail" -ne 0 ]; then
  echo "NOT CLEAR: $fail of $total checks failed"
  exit 1
fi
echo "ALL CLEAR: $total/$total checks passed"
