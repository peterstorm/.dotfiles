#!/usr/bin/env bash
# Contract for scripts/seal-scaleway-key.sh: seal the Scaleway API key only when the secret key
# authenticates and its policy covers the project. Pinned here: a good key is sealed and decrypts
# to both values; a rejected or out-of-project key seals nothing and keeps the previous sealed
# file; a sops failure exits 3 the same way; malformed input (missing line, swapped lines, no
# project UUID) is a usage error; availability is reported but never blocks; and the secret key
# never reaches argv, the output, or the sealed file in plaintext.
#
# Runs in scratch repos with a throwaway age key and tests/fixtures/fake-scaleway-curl.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEAL="${SEAL_UNDER_TEST:-$ROOT/scripts/seal-scaleway-key.sh}"
FAKE_CURL="$ROOT/tests/fixtures/fake-scaleway-curl.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

for tool in sops age-keygen jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH"; done
for f in "$SEAL" "$FAKE_CURL"; do [ -f "$f" ] || fail "missing $f"; done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ACCESS=SCWFAKEACCESSKEY0000
SECRET=00000000-0000-4000-8000-0000fa4e5ec7 # a fixture, not a credential
PROJECT=11111111-1111-4111-8111-111111111111

age-keygen -o "$tmp/key.txt" 2>"$tmp/pub.txt"
pub=$(grep -o 'age1[0-9a-z]*' "$tmp/pub.txt" | head -n 1)
export SOPS_AGE_KEY_FILE="$tmp/key.txt"

new_repo() { # new_repo NAME [norule]
  repo=$tmp/$1
  mkdir -p "$repo/scripts"
  cp "$SEAL" "$repo/scripts/seal-scaleway-key.sh"
  cp -R "$ROOT/scripts/lib" "$repo/scripts/"
  regex='secrets/hosts/.*/.*\.(yaml|json)$'
  [ "${2:-}" = norule ] && regex='nothing-matches$'
  printf 'creation_rules:\n  - path_regex: %s\n    key_groups:\n    - age:\n      - %s\n' "$regex" "$pub" >"$repo/.sops.yaml"
}
sealed_of() { printf '%s/secrets/hosts/scaleway/scw.yaml' "$1"; }
keep_previous() { mkdir -p "$(dirname "$(sealed_of "$1")")" && printf 'previous sealed secret\n' >"$(sealed_of "$1")"; }
previous_kept() { [ "$(cat "$(sealed_of "$1")")" = "previous sealed secret" ]; }

OUT='' RC=0 cases=0
seal() { # seal REPO STDIN [ENV=value ...]
  repo=$1 stdin=$2
  shift 2
  : >"$tmp/argv"
  RC=0
  OUT=$(printf '%s' "$stdin" | env CURL="$FAKE_CURL" FAKE_ARGV="$tmp/argv" SCW_API=https://api.test \
    SCW_PROJECT_ID="$PROJECT" "$@" sh "$repo/scripts/seal-scaleway-key.sh" 2>&1) || RC=$?
  cases=$((cases + 1))
}
good="$ACCESS"$'\n'"$SECRET"$'\n'

# 1. A good key is sealed, decrypts to both values, and the secret leaks nowhere.
new_repo ok
seal "$tmp/ok" "$good"
[ "$RC" -eq 0 ] || fail "a good key must be sealed; exit $RC"$'\n'"$OUT"
f=$(sealed_of "$tmp/ok")
[ ! -e "$f.new" ] || fail "a .new file was left behind"
[ "$(cd "$tmp/ok" && sops -d --extract '["secret_key"]' secrets/hosts/scaleway/scw.yaml)" = "$SECRET" ] || fail "secret_key does not decrypt to the secret"
[ "$(cd "$tmp/ok" && sops -d --extract '["access_key"]' secrets/hosts/scaleway/scw.yaml)" = "$ACCESS" ] || fail "access_key does not decrypt to the access key"
[ "$(cd "$tmp/ok" && sops -d --extract '["project_id"]' secrets/hosts/scaleway/scw.yaml)" = "$PROJECT" ] || fail "project_id does not decrypt to the checked project"
if grep -qF "$SECRET" "$f"; then fail "the secret key is in the sealed file in plaintext"; fi
case "$OUT" in *"$SECRET"*) fail "the secret key was printed" ;; esac
if grep -qF "$SECRET" "$tmp/argv"; then fail "the secret key reached curl's argv"; fi
case "$OUT" in *"DEV1-L is available in nl-ams-1"*) ;; *) fail "availability was not reported: $OUT" ;; esac

# 2. Availability never blocks sealing, and a shortage is named.
new_repo short
seal "$tmp/short" "$good" FAKE_AVAILABILITY=shortage
[ "$RC" -eq 0 ] || fail "a stock shortage must not block sealing; exit $RC"
case "$OUT" in *"out of stock"*) ;; *) fail "a shortage was not reported: $OUT" ;; esac

# 3. A rejected key and a key outside the project seal nothing and keep the previous file.
for mode in bad noproject; do
  new_repo "$mode"
  keep_previous "$tmp/$mode"
  seal "$tmp/$mode" "$good" FAKE_KEY_MODE="$mode"
  [ "$RC" -eq 1 ] || fail "FAKE_KEY_MODE=$mode must exit 1, got $RC"$'\n'"$OUT"
  previous_kept "$tmp/$mode" || fail "FAKE_KEY_MODE=$mode clobbered the sealed file"
done

# 4. A sops failure exits 3, keeps the previous file, and leaves no .new behind.
new_repo norule norule
keep_previous "$tmp/norule"
seal "$tmp/norule" "$good"
[ "$RC" -eq 3 ] || fail "a sops failure must exit 3, got $RC"$'\n'"$OUT"
previous_kept "$tmp/norule" || fail "a sops failure clobbered the sealed file"
[ ! -e "$(sealed_of "$tmp/norule").new" ] || fail "a sops failure left a .new file"

# 5. Malformed input is a usage error that writes nothing and calls no API.
new_repo usage
for input in "$ACCESS"$'\n' "$SECRET"$'\n'"$ACCESS"$'\n' ""; do
  seal "$tmp/usage" "$input"
  [ "$RC" -eq 2 ] || fail "malformed input must exit 2, got $RC"$'\n'"$OUT"
done
seal "$tmp/usage" "$good" SCW_PROJECT_ID=not-a-uuid
[ "$RC" -eq 2 ] || fail "a non-UUID project must exit 2, got $RC"
[ ! -e "$(sealed_of "$tmp/usage")" ] || fail "malformed input produced a sealed file"
[ ! -s "$tmp/argv" ] || fail "malformed input still called the API"

printf 'PASS: seal scaleway key contract (%s runs)\n' "$cases"
