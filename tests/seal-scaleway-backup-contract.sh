#!/usr/bin/env bash
# Contract for scripts/seal-scaleway-backup.sh: the node's bucket key is sealed only if it can write and
# can neither read nor delete, together with the database's address and CA from terraform. Any refusal
# keeps the previous sealed file, a sops failure exits 3 the same way, malformed input is a usage error
# that calls nothing, and the secret never reaches argv, the output or the sealed file in plaintext.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEAL="${SEAL_UNDER_TEST:-$ROOT/scripts/seal-scaleway-backup.sh}"
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in sops age-keygen jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH"; done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ACCESS=SCWFAKEACCESSKEY0000
SECRET=00000000-0000-4000-8000-0000fa4e5ec7 # a fixture, not a credential
good="$ACCESS"$'\n'"$SECRET"$'\n'
mkdir "$tmp/bin"
ln -s "$ROOT/tests/fixtures/fake-backup-tools.sh" "$tmp/bin/curl"
ln -s "$ROOT/tests/fixtures/fake-scaleway-terraform.sh" "$tmp/bin/terraform"
age-keygen -o "$tmp/key.txt" 2>/dev/null
pub=$(age-keygen -y "$tmp/key.txt")
export SOPS_AGE_KEY_FILE="$tmp/key.txt"

OUT='' RC=0 cases=0 repo='' sealed=''
seal() { # seal STDIN [ENV=value ...]: in a fresh repo that already holds a sealed file
  stdin=$1
  shift
  cases=$((cases + 1))
  repo=$tmp/repo$cases sealed=$tmp/repo$cases/secrets/hosts/scaleway/backup.yaml
  mkdir -p "$repo/scripts" "$repo/machines/scaleway" "$(dirname "$sealed")"
  cp "$SEAL" "$repo/scripts/seal-scaleway-backup.sh"
  cp -R "$ROOT/scripts/lib" "$repo/scripts/"
  cp "$ROOT/machines/scaleway/backup.json" "$repo/machines/scaleway/"
  printf 'creation_rules:\n  - path_regex: %s\n    key_groups:\n    - age:\n      - %s\n' \
    "${RULE:-secrets/hosts/.*\\.yaml\$}" "$pub" >"$repo/.sops.yaml"
  echo previous >"$sealed"
  : >"$tmp/argv"
  : >"$tmp/sent"
  RC=0
  OUT=$(printf '%s' "$stdin" | env CURL="$tmp/bin/curl" TERRAFORM="$tmp/bin/terraform" FAKE_ARGV="$tmp/argv" FAKE_SENT="$tmp/sent" "$@" \
    sh "$repo/scripts/seal-scaleway-backup.sh" 2>&1) || RC=$?
}
kept() { # kept WANT_RC WHY
  [ "$RC" -eq "$1" ] || fail "$2: expected exit $1, got $RC"$'\n'"$OUT"
  [ "$(cat "$sealed")" = previous ] || fail "$2: the previous sealed file was replaced"
  [ ! -e "$sealed.new" ] || fail "$2: left a .new file"
}
value() { (cd "$repo" && sops -d --extract "[\"$1\"]" secrets/hosts/scaleway/backup.yaml); }

seal "$good"
[ "$RC" -eq 0 ] || fail "a write-only key must be sealed; exit $RC"$'\n'"$OUT"
[ "$(value s3_access_key)" = "$ACCESS" ] || fail "s3_access_key"
[ "$(value s3_secret_key)" = "$SECRET" ] || fail "s3_secret_key"
[ "$(value db_host):$(value db_port)" = 172.16.32.7:5432 ] || fail "the database address"
case "$(value db_ca)" in *"BEGIN CERTIFICATE"*"fixture"*) ;; *) fail "db_ca" ;; esac
if grep -qF "$SECRET" "$sealed" "$tmp/argv"; then fail "the secret leaked into the file or argv"; fi
case "$OUT" in *"$SECRET"*) fail "the secret was printed" ;; esac

# A 403 says something about the key only if the request carried it, signed, to the dumps' own bucket.
bucket=$(jq -r '"https://\(.bucket).s3.\(.region).scw.cloud/seal-check"' "$ROOT/machines/scaleway/backup.json")
region=$(jq -r .region "$ROOT/machines/scaleway/backup.json")
for method in PUT GET DELETE; do
  printf '%s aws:amz:%s:s3 %s\nuser = "%s:%s"\n' "$method" "$region" "$bucket" "$ACCESS" "$SECRET"
done | diff - "$tmp/sent" || fail "the three requests must carry the key to the bucket"

seal "$good" FAKE_PUT=403;      kept 1 "a key that cannot write"
seal "$good" FAKE_GET=200;      kept 1 "a key that can read"
seal "$good" FAKE_DELETE=204;   kept 1 "a key that can delete"
seal "$good" FAKE_GET=000;      kept 1 "a read check that never got an answer"
seal "$good" FAKE_TF_DOWN=1;    kept 1 "no terraform state"
seal "$good" FAKE_CA=nonsense;  kept 1 "a CA that is not PEM"
RULE='nothing$' seal "$good";   kept 3 "a sops failure"
for bad in "" "$ACCESS"$'\n' "$SECRET"$'\n'"$ACCESS"$'\n'; do
  seal "$bad"; kept 2 "malformed input"
  [ ! -s "$tmp/argv" ] || fail "malformed input still called the bucket"
done
printf 'PASS: seal scaleway backup contract (%s runs)\n' "$cases"
