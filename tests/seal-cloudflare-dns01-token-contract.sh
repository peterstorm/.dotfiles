#!/usr/bin/env bash
# Contract for scripts/seal-cloudflare-dns01-token.sh, which seals the cert-manager DNS-01 token
# into its ksops Secret only if the token passes the scope check.
#
# The rule "never seal a token that failed its check" used to be an `&&` chain in a README
# snippet that nothing exercised; the first gate of this work failed open in exactly that class
# of way. It is pinned here: the sealed Secret carries the token and nothing else changes; a token
# that fails its check seals nothing and leaves the previous sealed file untouched; a sops failure
# does the same and exits 3; the ids are found by key name, so the split of cloudflare.yaml that
# the plan makes later needs no change; and the token never reaches argv or the output.
#
# Everything runs in scratch repos with a throwaway age key and tests/fixtures/fake-cloudflare-curl.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEAL="${SEAL_UNDER_TEST:-$ROOT/scripts/seal-cloudflare-dns01-token.sh}" # overridable so mutants can be tried
CHECKER="$ROOT/scripts/check-cloudflare-dns01-token.sh"
SH_UNDER_TEST="${SH_UNDER_TEST:-sh}"
FAKE_CURL="$ROOT/tests/fixtures/fake-cloudflare-curl.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

for tool in sops age-keygen jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH"; done
for f in "$SEAL" "$CHECKER" "$FAKE_CURL"; do [ -f "$f" ] || fail "missing $f"; done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
TOKEN=FAKE_not_a_cloudflare_token_0123456789 # a fixture: neutral prefix so no secret scanner can mistake it

# a throwaway age key: no real secret is touched
age-keygen -o "$tmp/key.txt" 2>"$tmp/pub.txt"
pub=$(grep -o 'age1[0-9a-z]*' "$tmp/pub.txt" | head -n 1)
export SOPS_AGE_KEY_FILE="$tmp/key.txt"

encrypt() { # encrypt REPO FILE : plaintext YAML on stdin becomes a sops file at REPO/FILE
  # shellcheck disable=SC2094 # --filename-override only names the file for sops's creation rule; stdin is read
  (cd "$1" && sops --encrypt --input-type yaml --output-type yaml --filename-override "$2" /dev/stdin >"$2")
}

new_repo() { # new_repo NAME LAYOUT : single | split | noids | norule (no .sops.yaml rule for the sealed file)
  repo=$tmp/$1
  mkdir -p "$repo/scripts" "$repo/secrets/hosts/homelab" "$repo/k8s/argocd-homelab/cert-manager"
  cp "$SEAL" "$repo/scripts/seal-cloudflare-dns01-token.sh"
  cp "$CHECKER" "$repo/scripts/check-cloudflare-dns01-token.sh"
  {
    echo 'creation_rules:'
    if [ "$2" != norule ]; then
      printf '%s\n' '  - path_regex: k8s/argocd-homelab/.*\.enc\.(yaml|json)$' '    key_groups:' '    - age:' "      - $pub"
    fi
    printf '%s\n' '  - path_regex: secrets/hosts/homelab/.*\.(yaml|json)$' '    key_groups:' '    - age:' "      - $pub"
  } >"$repo/.sops.yaml"
  case $2 in
    single | norule)
      printf 'api_token: BROAD\nzone_id: ZONE\ndotslash_zone_id: OTHER\naccount_id: ACCT\n' \
        | encrypt "$repo" secrets/hosts/homelab/cloudflare.yaml
      ;;
    split)
      printf 'api_token: BROAD\n' | encrypt "$repo" secrets/hosts/homelab/cloudflare.yaml
      printf 'zone_id: ZONE\ndotslash_zone_id: OTHER\naccount_id: ACCT\n' \
        | encrypt "$repo" secrets/hosts/homelab/cloudflare-ids.yaml
      ;;
    noids)
      printf 'api_token: BROAD\n' | encrypt "$repo" secrets/hosts/homelab/cloudflare.yaml
      ;;
  esac
}

sealed_of() { printf '%s/k8s/argocd-homelab/cert-manager/secrets.enc.yaml' "$1"; }

OUT=
RC=0
cases=0

seal() { # seal REPO STDIN [ENV=value ...] : the seal script inside REPO, fake curl, token on stdin; sets OUT and RC
  repo=$1
  stdin=$2
  shift 2
  : >"$tmp/argv"
  RC=0
  OUT=$(printf '%s' "$stdin" | env CURL="$FAKE_CURL" FAKE_ARGV="$tmp/argv" CF_API=https://api.test/client/v4 \
    CF_ZONE_NAME=example.test "$@" "$SH_UNDER_TEST" "$repo/scripts/seal-cloudflare-dns01-token.sh" 2>&1) || RC=$?
  cases=$((cases + 1))
}

# 1. A correctly scoped token is sealed: the Secret carries it, only encrypted, and nothing leaks.
new_repo single single
seal "$tmp/single" "$TOKEN"
[ "$RC" -eq 0 ] || fail "a correctly scoped token must be sealed; exit $RC"$'\n'"$OUT"
f=$(sealed_of "$tmp/single")
[ -s "$f" ] || fail "no sealed file was written"
[ ! -e "$f.new" ] || fail "a .new file was left behind"
case "$OUT" in *"ALL CLEAR"*) ;; *) fail "the check's verdict was not shown: $OUT" ;; esac
decrypted=$(cd "$tmp/single" && sops -d k8s/argocd-homelab/cert-manager/secrets.enc.yaml)
printf '%s\n' "$decrypted" | grep -qF "api-token: $TOKEN" || fail "the sealed Secret does not carry the token"
printf '%s\n' "$decrypted" | grep -q 'name: cloudflare-dns01-token' || fail "the sealed Secret has the wrong name"
printf '%s\n' "$decrypted" | grep -q 'namespace: cert-manager' || fail "the sealed Secret has the wrong namespace"
if grep -qF "$TOKEN" "$f"; then fail "the token is in the sealed file in plaintext"; fi
case "$OUT" in *"$TOKEN"*) fail "the token was printed" ;; esac
if grep -qF "$TOKEN" "$tmp/argv"; then fail "the token reached curl's argv"; fi

# 2. The ids are found by key name: after the plan splits cloudflare.yaml, sealing still works.
new_repo split split
seal "$tmp/split" "$TOKEN"
[ "$RC" -eq 0 ] || fail "the split layout (ids in cloudflare-ids.yaml) must still seal; exit $RC"$'\n'"$OUT"
[ -s "$(sealed_of "$tmp/split")" ] || fail "the split layout wrote no sealed file"

# 3. A token that fails its check seals nothing, and the checker's own status is propagated.
new_repo broad single
seal "$tmp/broad" "$TOKEN" FAKE_ALLOW_EXACT=/accounts/ACCT/access/apps
[ "$RC" -eq 1 ] || fail "a failing scope check must propagate exit 1, got $RC"$'\n'"$OUT"
[ ! -e "$(sealed_of "$tmp/broad")" ] || fail "a token that failed its scope check was sealed"
[ ! -e "$(sealed_of "$tmp/broad").new" ] || fail "a failed check left a .new file"
case "$OUT" in *"not sealed"*) ;; *) fail "a refusal to seal was not announced: $OUT" ;; esac

# 4. ...and an existing sealed file is never clobbered by a token that fails.
new_repo keep single
printf 'previous sealed secret\n' >"$(sealed_of "$tmp/keep")"
seal "$tmp/keep" "$TOKEN" FAKE_ALLOW_EXACT=/accounts/ACCT/access/apps
[ "$(cat "$(sealed_of "$tmp/keep")")" = "previous sealed secret" ] || fail "a failed check clobbered the previous sealed file"

# 5. A sops failure exits 3, leaves the previous sealed file untouched and no .new file behind.
new_repo norule norule
printf 'previous sealed secret\n' >"$(sealed_of "$tmp/norule")"
seal "$tmp/norule" "$TOKEN"
[ "$RC" -eq 3 ] || fail "a sops failure must exit 3, got $RC"$'\n'"$OUT"
[ "$(cat "$(sealed_of "$tmp/norule")")" = "previous sealed secret" ] || fail "a sops failure clobbered the previous sealed file"
[ ! -e "$(sealed_of "$tmp/norule").new" ] || fail "a sops failure left a .new file"

# 6. Bad input is a usage error (exit 2) and writes nothing.
new_repo noids noids
seal "$tmp/noids" "$TOKEN"
[ "$RC" -eq 2 ] || fail "missing ids must exit 2, got $RC"$'\n'"$OUT"
[ ! -e "$(sealed_of "$tmp/noids")" ] || fail "a missing ids file still produced a sealed file"
new_repo empty single
seal "$tmp/empty" ""
[ "$RC" -eq 2 ] || fail "an empty token must exit 2, got $RC"$'\n'"$OUT"
[ ! -e "$(sealed_of "$tmp/empty")" ] || fail "an empty token still produced a sealed file"

printf 'PASS: seal cloudflare DNS-01 token contract (%s runs under %s)\n' "$cases" "$SH_UNDER_TEST"
