#!/usr/bin/env bash
# Contract for scripts/seal-scaleway-chatbot.sh: keys are sealed only after each has been tried, a second
# run keeps the four generated secrets and refuses when it cannot read them, any refusal keeps the previous
# sealed file, malformed input is a usage error that calls nothing, and no secret reaches argv, the output
# or the sealed file in plaintext. The manifests must then build with the result: every reference resolves,
# and a changed key changes the names the server refers to.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEAL="${SEAL_UNDER_TEST:-$ROOT/scripts/seal-scaleway-chatbot.sh}"
APP=k8s/argocd-scaleway/chatbot
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in sops age-keygen jq kustomize ksops; do
  command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#sops nixpkgs#age nixpkgs#jq nixpkgs#kustomize nixpkgs#kustomize-sops)"
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Fixtures, not credentials.
CLAUDE=sk-ant-fixture-claude-0001 RESEND=re_fixture_resend_0001 GITHUB=ghp_fixtureGithub0001 PASSWORD='p@ss/w:rd#1'
good="$CLAUDE"$'\n'"$RESEND"$'\n'"$GITHUB"$'\n'
mkdir "$tmp/bin"
for t in curl terraform; do ln -s "$ROOT/tests/fixtures/fake-chatbot-tools.sh" "$tmp/bin/$t"; done
age-keygen -o "$tmp/key.txt" 2>/dev/null
pub=$(age-keygen -y "$tmp/key.txt")
export SOPS_AGE_KEY_FILE="$tmp/key.txt"

OUT='' RC=0 runs=0 repo=$tmp/repo sealed=$tmp/repo/$APP/secrets.enc.yaml
fresh() { # a repo in which nothing is sealed yet
  rm -rf "$repo"
  mkdir -p "$repo/scripts" "$repo/$APP" "$repo/secrets/hosts/scaleway"
  cp "$SEAL" "$repo/scripts/seal-scaleway-chatbot.sh"
  cp "$ROOT/$APP"/*.yaml "$ROOT/$APP"/*.env "$repo/$APP/"
  rm -f "$sealed"
  printf 'creation_rules:\n  - path_regex: .*\\.yaml$\n    key_groups:\n    - age:\n      - %s\n' "$pub" >"$repo/.sops.yaml"
  jq -n --arg p "$PASSWORD" '{chatbot_password: $p}' | (cd "$repo" && sops --encrypt --input-type json --output-type yaml \
    --filename-override secrets/hosts/scaleway/postgres.yaml /dev/stdin) >"$tmp/postgres.yaml"
  cp "$tmp/postgres.yaml" "$repo/secrets/hosts/scaleway/postgres.yaml"
}
seal() { # seal STDIN [ENV=value ...]
  stdin=$1
  shift
  runs=$((runs + 1))
  : >"$tmp/argv"
  RC=0
  OUT=$(printf '%s' "$stdin" | env CURL="$tmp/bin/curl" TERRAFORM="$tmp/bin/terraform" FAKE_ARGV="$tmp/argv" "$@" \
    sh "$repo/scripts/seal-scaleway-chatbot.sh" 2>&1) || RC=$?
  for secret in "$CLAUDE" "$RESEND" "$GITHUB" "$PASSWORD"; do
    case "$OUT" in *"$secret"*) fail "a secret was printed" ;; esac
    if grep -qF -- "$secret" "$tmp/argv"; then fail "a secret reached argv"; fi
    if [ -e "$sealed" ] && grep -qF -- "$secret" "$sealed"; then fail "a secret is in the sealed file in plaintext"; fi
  done
}
sealed_ok() { [ "$RC" -eq 0 ] || fail "$1: expected exit 0, got $RC"$'\n'"$OUT"; }
env_of() { sops -d --output-type json "$sealed" | jq -r --arg k "$1" '.items[] | select(.metadata.name == "chatbot-env").stringData[$k]'; }
generated() { for k in SESSION_SECRET ADMIN_SESSION_SECRET EMAIL_HMAC_SECRET APP_ENCRYPTION_KEY; do env_of $k; done; }
build() { kustomize build --enable-alpha-plugins --enable-exec "$repo/$APP"; }

fresh
seal "$good"; sealed_ok "a first run"
[ "$(env_of CLAUDE_API_KEY)|$(env_of RESEND_API_KEY)" = "$CLAUDE|$RESEND" ] || fail "the API keys"
[ "$(env_of DATABASE_URL)" = 'postgres://chatbot:p%40ss%2Fw%3Ard%231@172.16.32.7:5432/chatbot?sslmode=verify-full' ] || fail "DATABASE_URL: $(env_of DATABASE_URL)"
env_of APP_ENCRYPTION_KEY | jq -e '.current.key_id == "v1" and (.current.key | @base64d | length) > 0 and .retired == []' >/dev/null || fail "APP_ENCRYPTION_KEY"
[ "$(generated | sort -u | wc -l)" -eq 4 ] || fail "the four generated secrets must differ"
sops -d --output-type json "$sealed" | jq -e --arg a "$(printf 'peterstorm:%s' "$GITHUB" | base64 | tr -d '\n')" \
  '.items[] | select(.metadata.name == "ghcr").stringData[".dockerconfigjson"] | fromjson | .auths["ghcr.io"].auth == $a' >/dev/null || fail "the pull secret"

# The manifests with it.
build >"$tmp/first.yaml" || fail "the manifests do not build"
names() { grep -E '^  name: chatbot-(env|settings|database-ca)-' "$1" | awk '{print $2}' | sort; }
[ "$(names "$tmp/first.yaml" | wc -l)" -eq 3 ] || fail "settings, keys and CA must have a hash in their names"
for name in $(names "$tmp/first.yaml"); do
  [ "$(grep -c "name: $name\$\|secretName: $name\$" "$tmp/first.yaml")" -ge 3 ] || fail "$name must be used by the server and the migrations"
done
[ "$(grep -c 'image: ghcr.io/peterstorm/chatbot@sha256:' "$tmp/first.yaml")" -eq 2 ] || fail "the server and the migrations must name the image by digest"
[ "$(grep 'image: ghcr.io/peterstorm/chatbot' "$tmp/first.yaml" | sort -u | wc -l)" -eq 1 ] || fail "the server and the migrations must run the same image"
# Every hostname in the ingress is the one the settings name.
host=$(sed -n 's|^BASE_URL=https://||p' "$ROOT/$APP/settings.env")
[ "$(grep -cE "^ *(- |- host: )$host\$" "$ROOT/$APP/ingress.yaml")" -eq 2 ] || fail "ingress.yaml and settings.env name different hosts"

before=$(generated)
seal "${good/claude-0001/claude-0002}"; sealed_ok "a second run"
[ "$(generated)" = "$before" ] || fail "a second run must keep the generated secrets"
[ "$(env_of CLAUDE_API_KEY)" = sk-ant-fixture-claude-0002 ] || fail "a second run must take the new key"
build >"$tmp/second.yaml"
[ "$(names "$tmp/first.yaml" | grep env)" != "$(names "$tmp/second.yaml" | grep env)" ] || fail "a new key must change the Secret's name"
[ "$(names "$tmp/first.yaml" | grep -v env)" = "$(names "$tmp/second.yaml" | grep -v env)" ] || fail "nothing else may change its name"

copy=$(cat "$sealed")
kept() { # kept WANT_RC WHY
  [ "$RC" -eq "$1" ] || fail "$2: expected exit $1, got $RC"$'\n'"$OUT"
  [ "$(cat "$sealed")" = "$copy" ] || fail "$2: the previous sealed file was replaced"
  [ ! -e "$sealed.new" ] || fail "$2: left a .new file"
}
seal "$good" FAKE_CLAUDE=401;                   kept 1 "a Claude key that is refused"
seal "$good" FAKE_RESEND_BODY=invalid;          kept 1 "a Resend key that is refused"
seal "$good" FAKE_RESEND=000 FAKE_RESEND_BODY=; kept 1 "Resend never answered"
seal "$good" FAKE_GHCR=403;                     kept 1 "a token that cannot pull"
seal "$good" FAKE_TF_DOWN=1;                    kept 1 "no terraform state"
seal "$good" FAKE_CA=nonsense;                  kept 1 "a CA that is not PEM"
seal "$good" FAKE_RESEND=200;                   sealed_ok "a Resend key with full access"
copy=$(cat "$sealed")
for bad in "" "$CLAUDE"$'\n' "$RESEND"$'\n'"$CLAUDE"$'\n'"$GITHUB"$'\n' "$CLAUDE"$'\n'"$RESEND"$'\n'"github_pat_x"$'\n' \
  "$CLAUDE\""$'\n'"$RESEND"$'\n'"$GITHUB"$'\n'; do
  seal "$bad"; kept 2 "malformed input"
  [ ! -s "$tmp/argv" ] || fail "malformed input still made a request"
done

printf 'creation_rules:\n  - path_regex: nothing$\n    age: %s\n' "$pub" >"$repo/.sops.yaml"
seal "$good"; kept 3 "a sops failure"

echo garbage >"$sealed"; copy=garbage
seal "$good"; kept 1 "a sealed file that cannot be read"
fresh; seal "$good"; sealed_ok "a first run again"
sops -d --output-type json "$sealed" | jq 'del(.items[0].stringData.APP_ENCRYPTION_KEY)' \
  | (cd "$repo" && sops --encrypt --input-type json --output-type yaml --filename-override "$APP/secrets.enc.yaml" /dev/stdin) >"$tmp/partial"
cp "$tmp/partial" "$sealed"; copy=$(cat "$sealed")
seal "$good"; kept 1 "a sealed file without the encryption key"
printf 'PASS: seal scaleway chatbot contract (%s runs)\n' "$runs"
