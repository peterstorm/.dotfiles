#!/usr/bin/env bash
# Contract for scripts/seal-scaleway-chatbot.sh: keys are sealed only after each has been tried, an empty line
# keeps the one that is sealed, a second run keeps the four generated secrets and refuses when it cannot read them, any refusal keeps the previous
# sealed file, malformed input is a usage error that calls nothing, and no secret reaches argv, the output
# or the sealed file in plaintext. The manifests must then build with the result: every reference resolves,
# and a changed key changes the names the server refers to.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEAL="${SEAL_UNDER_TEST:-$ROOT/scripts/seal-scaleway-chatbot.sh}"
APP=k8s/argocd-scaleway/chatbot
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in sops age-keygen jq yq kustomize ksops git; do
  command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#sops nixpkgs#age nixpkgs#jq nixpkgs#yq-go nixpkgs#kustomize nixpkgs#kustomize-sops)"
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Fixtures, not credentials.
PROJECT=7f3a1c52-0000-4000-8000-000000000001 EMAIL=9b2d4e60-0000-4000-8000-000000000002
CLAUDE=sk-ant-fixture-claude-0001 GITHUB=ghp_fixtureGithub0001 PASSWORD='p@ss/w:rd#1' ALERTS=operator+chat@example.test
keys="$CLAUDE"$'\n'"$EMAIL"$'\n'"$GITHUB"$'\n'
good="$keys$ALERTS"$'\n'
mkdir "$tmp/bin"
for t in curl jq sops; do ln -s "$ROOT/tests/fixtures/fake-chatbot-tools.sh" "$tmp/bin/$t"; done
ln -s "$ROOT/tests/fixtures/fake-scaleway-terraform.sh" "$tmp/bin/terraform"
age-keygen -o "$tmp/key.txt" 2>/dev/null
pub=$(age-keygen -y "$tmp/key.txt")
export SOPS_AGE_KEY_FILE="$tmp/key.txt"

OUT='' RC=0 runs=0 repo=$tmp/repo sealed=$tmp/repo/$APP/secrets.enc.yaml
sops_rules() { printf 'creation_rules:\n  - path_regex: .*\\.yaml$\n    key_groups:\n    - age:\n      - %s\n' "$pub" >"$repo/.sops.yaml"; }
fresh() { # a repo in which nothing is sealed yet
  rm -rf "$repo" "$tmp/origin.git"
  mkdir -p "$repo/scripts" "$repo/$APP" "$repo/secrets/hosts/scaleway"
  cp "$SEAL" "$repo/scripts/seal-scaleway-chatbot.sh"
  cp -R "$ROOT/scripts/lib" "$repo/scripts/"
  cp "$ROOT/$APP"/*.yaml "$ROOT/$APP"/*.env "$repo/$APP/"
  rm -f "$sealed"
  git init -q --bare "$tmp/origin.git" 2>/dev/null; git -C "$repo" init -q -b main; git -C "$repo" remote add origin "$tmp/origin.git"
  sops_rules
  jq -n --arg p "$PASSWORD" '{chatbot_password: $p}' | encrypt secrets/hosts/scaleway/postgres.yaml
  jq -n --arg p "$PROJECT" '{project_id: $p}' | encrypt secrets/hosts/scaleway/scw.yaml
}
encrypt() { # encrypt FILE: the JSON on stdin, sealed to the fixture's key
  local out
  out=$(cd "$repo" && sops --encrypt --input-type json --output-type yaml --filename-override "$1" /dev/stdin) && printf '%s\n' "$out" >"$repo/$1"
}
seal() { # seal STDIN [ENV=value ...]
  stdin=$1
  shift
  runs=$((runs + 1))
  : >"$tmp/argv"
  : >"$tmp/sent"
  RC=0
  OUT=$(printf '%s' "$stdin" | env PATH="$tmp/bin:$PATH" CURL="$tmp/bin/curl" FAKE_SENT="$tmp/sent" TERRAFORM="$tmp/bin/terraform" FAKE_ARGV="$tmp/argv" "$@" \
    sh "$repo/scripts/seal-scaleway-chatbot.sh" 2>&1) || RC=$?
  for secret in "$CLAUDE" "$EMAIL" "$GITHUB" "$PASSWORD" "$ALERTS"; do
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
[ "$(env_of CLAUDE_API_KEY)|$(env_of SCALEWAY_EMAIL_SECRET_KEY)|$(env_of SCALEWAY_PROJECT_ID)" = "$CLAUDE|$EMAIL|$PROJECT" ] || fail "the API keys"
[ "$(env_of ALERT_EMAIL_TO)" = "$ALERTS" ] || fail "the address for alerts"
[ "$(env_of DATABASE_URL)" = 'postgres://chatbot:p%40ss%2Fw%3Ard%231@172.16.32.7:5432/chatbot?sslmode=verify-full' ] || fail "DATABASE_URL: $(env_of DATABASE_URL)"
env_of APP_ENCRYPTION_KEY | jq -e '.current.key_id == "v1" and (.current.key | test("^[A-Za-z0-9+/]{43}=$")) and .retired == []' >/dev/null || fail "APP_ENCRYPTION_KEY"
[ "$(generated | sort -u | wc -l)" -eq 4 ] || fail "the four generated secrets must differ"
sops -d --output-type json "$sealed" | jq -e --arg a "$(printf 'peterstorm:%s' "$GITHUB" | base64 | tr -d '\n')" \
  '.items[] | select(.metadata.name == "ghcr").stringData[".dockerconfigjson"] | fromjson | .auths["ghcr.io"].auth == $a' >/dev/null || fail "the pull secret"

sops -d --output-type json "$sealed" | jq -re '.items[] | select(.metadata.name == "chatbot-database-ca").stringData["database-ca.crt"]' \
  | grep -qx fixture || fail "the database CA"
# Each key goes to its own service, in the header that service reads. The email it asks for has nobody to go to.
emails=https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails
diff - "$tmp/sent" <<SENT || fail "what each service was sent"
== https://api.anthropic.com/v1/models
header = "x-api-key: $CLAUDE"
header = "anthropic-version: 2023-06-01"
== $emails
header = "X-Auth-Token: $EMAIL"
header = "Content-Type: application/json"
data = "{\\"project_id\\": \\"$PROJECT\\"}"
== $emails?project_id=$PROJECT&page_size=1
header = "X-Auth-Token: $EMAIL"
== https://ghcr.io/token?service=ghcr.io&scope=repository:peterstorm/chatbot:pull
user = "peterstorm:$GITHUB"
SENT
for k in SESSION_SECRET ADMIN_SESSION_SECRET EMAIL_HMAC_SECRET; do
  if grep -qF -- "$(env_of $k)" "$tmp/argv"; then fail "$k reached argv"; fi
done
if grep -qF -- "$(env_of APP_ENCRYPTION_KEY | jq -r .current.key)" "$tmp/argv"; then fail "the encryption key reached argv"; fi

# The manifests with it.
build >"$tmp/first.yaml" || fail "the manifests do not build"
names() { grep -E '^  name: chatbot-(env|settings|database-ca)-' "$1" | awk '{print $2}' | sort; }
[ "$(names "$tmp/first.yaml" | wc -l)" -eq 3 ] || fail "settings, keys and CA must have a hash in their names"
workloads() { # one line for each server and job of the build: its kind, its name and its pod
  yq -o json -I0 . "$tmp/first.yaml" | jq -c 'select(.kind | IN("Deployment", "Job", "CronJob")) | {kind, name: .metadata.name, pod: (.spec.jobTemplate // .).spec.template.spec}'
}
[ "$(workloads | jq -r .kind | sort -u | tr '\n' ' ')" = "CronJob Deployment Job " ] || fail "the server, the migrations and a knowledge update"
workloads | jq -se 'all(.[].pod.containers[].image; test("^ghcr.io/peterstorm/chatbot@sha256:[0-9a-f]{64}$")) and ([.[].pod.containers[].image] | unique | length) == 1' >/dev/null \
  || fail "the server and the jobs must run the same image, by its digest"
# Each of them uses the settings, the keys, the CA and the pull secret, under the names they have in this build.
made=$(yq -o json -I0 . "$tmp/first.yaml" | jq -sc '[.[] | select(.kind | IN("Secret", "ConfigMap")) | "\(.kind) \(.metadata.name)"] | sort')
astray=$(workloads | jq -r --argjson made "$made" '. as $w | [.pod
  | (.imagePullSecrets[]?.name, .volumes[]?.secret.secretName | values | "Secret \(.)"), (.volumes[]?.configMap.name | values | "ConfigMap \(.)"),
    (.containers[] | (.env[]?.valueFrom.secretKeyRef.name, .envFrom[]?.secretRef.name | values | "Secret \(.)"),
      (.env[]?.valueFrom.configMapKeyRef.name, .envFrom[]?.configMapRef.name | values | "ConfigMap \(.)"))]
  | unique | select(. != $made) | "\($w.kind) \($w.name): \(.)"') || fail "cannot work out what the server and the jobs refer to"
[ -z "$astray" ] || fail "a reference that is missing or points at nothing, where $made is there:"$'\n'"$astray"
object() { # object KIND NAME-PREFIX: that object of the build, as JSON
  yq -o json -I0 . "$tmp/first.yaml" | jq -ce --arg k "$1" --arg n "$2" 'select(.kind == $k and (.metadata.name | startswith($n)))' || fail "no $1 $2"
}
setting() { object ConfigMap chatbot-settings | jq -re --arg k "$1" '.data[$k]'; }
host=$(object Ingress chatbot | jq -re '[.spec.rules[].host, .spec.tls[].hosts[]] | unique | if length == 1 then .[0] else error("several hosts") end') || fail "the ingress must name one host"
for k in BASE_URL ADMIN_BASE_URL ADMIN_CORS_ALLOWED_ORIGINS; do
  [ "$(setting $k)" = "https://$host" ] || fail "$k is not the ingress's host"
done
[[ "$(setting EMAIL_FROM)" == *"@$(sed -n '/scaleway_tem_domain/,/^}/ s/^  name *= "\(.*\)"/\1/p' "$ROOT/k8s/terraform-scaleway/email.tf")" ]] || fail "EMAIL_FROM is not at the domain that may send"
[ "$(setting RESEND_FROM_EMAIL)" = "$(setting EMAIL_FROM)" ] || fail "RESEND_FROM_EMAIL must stay as long as a rollback to an image that needs it is possible"
# The dollar limits decide: a visitor's, which fits a reply (0.04), inside the chatbot's inside the whole,
# each warning before its limit, and never so few tokens (0.10 dollars a million without prompt caching,
# which the server does not use) that they stop it first. A value that is no number is an error here.
object ConfigMap chatbot-settings | jq -e '.data | with_entries(select(.key | test("^CHAT_DAILY_|^CHAT_(GLOBAL|VISITOR)_DAILY_")) | .value |= tonumber)
  | length == 6 and all(. > 0) and .CHAT_VISITOR_DAILY_COST_HARD_LIMIT_USD >= 0.04
  and .CHAT_VISITOR_DAILY_COST_HARD_LIMIT_USD < .CHAT_DAILY_COST_HARD_LIMIT_USD
  and .CHAT_DAILY_COST_HARD_LIMIT_USD <= .CHAT_GLOBAL_DAILY_COST_HARD_LIMIT_USD
  and .CHAT_DAILY_COST_ALERT_USD < .CHAT_DAILY_COST_HARD_LIMIT_USD
  and .CHAT_DAILY_TOKEN_ALERT_THRESHOLD < .CHAT_DAILY_TOKEN_HARD_LIMIT
  and .CHAT_DAILY_TOKEN_HARD_LIMIT >= .CHAT_DAILY_COST_HARD_LIMIT_USD * 10000000' >/dev/null || fail "the daily limits in settings.env do not fit together"
# One proxy, the ingress. With another number a visitor's address is wrong, and with it every limit per visitor.
[ "$(setting TRUSTED_PROXY_COUNT)" = 1 ] || fail "TRUSTED_PROXY_COUNT must count the ingress and nothing else"
# With the redirect on, no certificate is ever issued.
object Ingress chatbot | jq -e '.metadata.annotations["ingress.cilium.io/force-https"] == "disabled"' >/dev/null || fail "Cilium must not force HTTPS"
workloads | jq -se --arg ca "$(setting NODE_EXTRA_CA_CERTS)" 'all(.[].pod.containers[0]; any(.volumeMounts[]; .name == "database-ca" and "\(.mountPath)/database-ca.crt" == $ca))' >/dev/null \
  || fail "NODE_EXTRA_CA_CERTS is not where the CA is mounted"
object Deployment chatbot | jq -e '.spec.strategy.rollingUpdate == {maxSurge: 1, maxUnavailable: 0}
  and (.spec.template.spec.containers[0].readinessProbe.httpGet | .path == "/health" and .httpHeaders == [{name: "X-Forwarded-Proto", value: "https"}])' >/dev/null \
  || fail "the old server must stay until the new one answers /health over what looks like HTTPS"
# Which alerts were mailed is noted in /tmp, and has to outlive a container that cannot start.
object Deployment chatbot | jq -e '.spec.template.spec | [.containers[0].volumeMounts[] | select(.mountPath == "/tmp" and (.readOnly | not)).name] as $tmp
  | any(.volumes[]; .name == $tmp[0] and has("emptyDir") and .emptyDir.medium != "Memory")' >/dev/null || fail "/tmp must be a volume of the pod that can be written"
# The ingress has to hear that the pod is going before it goes, and the drain (28 seconds) still has to fit.
object Deployment chatbot | jq -e '.spec.template.spec | .containers[0].lifecycle.preStop.sleep.seconds as $pause
  | $pause >= 5 and .terminationGracePeriodSeconds >= $pause + 28 + 5' >/dev/null || fail "the server must pause before it stops, and have time to drain after that"
# A Job cannot be changed, so each sync needs a new one.
object Job chatbot-migrate | jq -e '.metadata.annotations | .["argocd.argoproj.io/hook"] == "Sync" and .["argocd.argoproj.io/hook-delete-policy"] == "BeforeHookCreation"' >/dev/null \
  || fail "the migrations must be a new Job in each sync"
# Every knowledge update (chatbot repo, ADR-0090): each night, one at a time, with an end, for the chatbot in its name,
# from an https site that may show the widget (CORS_ALLOWED_ORIGINS), and with the database's address only.
yq -o json -I0 . "$tmp/first.yaml" | jq -c 'select(.kind == "CronJob")' | jq -se --arg sites "$(setting CORS_ALLOWED_ORIGINS)" 'length > 0 and all(.[];
  .metadata.name as $name | .spec | .jobTemplate.spec as $job | $job.template.spec.containers[0] as $c
  | (.schedule | test("^[0-9]+ [0-5] \\* \\* \\*$")) and .timeZone == "Europe/Copenhagen" and .concurrencyPolicy == "Forbid" and $job.backoffLimit == 0
  and ($job.activeDeadlineSeconds | type == "number" and . > 0 and . < 3600)
  and $c.args[:2] == ["bun", "scripts/sync-knowledge.ts"] and ($c.args | length) == 4
  and ($c.args[2] | startswith("--chatbot-id=")) and $name == "chatbot-knowledge-" + ($c.args[2] | ltrimstr("--chatbot-id="))
  and ($c.args[3] as $from | any($sites | split(",")[]; startswith("https://") and (. as $site | $from | startswith("--from=\($site)/"))))
  and [$c.env[].name] == ["DATABASE_URL", "NODE_EXTRA_CA_CERTS"] and ($c | has("envFrom") | not))' >/dev/null || fail "a knowledge update"
# Names that kustomize does not check: from the ingress to the pod, and the issuer.
yq -o json -I0 . "$tmp/first.yaml" | jq -se '(map({key: .kind, value: .}) | from_entries) as $o
  | $o.Ingress.spec.rules[0].http.paths[0].backend.service as $to | $o.Deployment.spec.template as $pod
  | $to.name == $o.Service.metadata.name and any($o.Service.spec.ports[]; .name == $to.port.name)
  and ($o.Service.spec.selector | to_entries | all(.value == $pod.metadata.labels[.key]))
  and any($pod.spec.containers[0].ports[]; .name == $o.Service.spec.ports[0].targetPort)
  and $o.Ingress.metadata.annotations["cert-manager.io/issuer"] == $o.Issuer.metadata.name' >/dev/null || fail "a name in the manifests points at nothing"
# The node must be able to decrypt the file: the repository's own rule for this path.
yq -o json . "$ROOT/.sops.yaml" | jq -e --arg f "$APP/secrets.enc.yaml" --arg node "$(sed -n 's/^ *- &scaleway \(age1[0-9a-z]*\).*/\1/p' "$ROOT/.sops.yaml")" \
  'first(.creation_rules[] | select(.path_regex as $r | $f | test($r))) | [.. | strings] | index($node) and ($node | length > 0)' >/dev/null || fail ".sops.yaml does not seal $APP to the node"
# Settings, secrets and network policies, then the migrations, then the rest; nothing may come later (kustomization.yaml).
waves=$(yq -o json -I0 . "$tmp/first.yaml" | jq -r '"\(.metadata.annotations["argocd.argoproj.io/sync-wave"] // "0") \(.kind)"' | sort -u)
[ "$waves" = "$(printf '%s\n' '-1 Job' '-2 ConfigMap' '-2 NetworkPolicy' '-2 Secret' '0 CronJob' '0 Deployment' '0 Ingress' '0 Issuer' '0 Service' | sort)" ] || fail "the order of a sync:"$'\n'"$waves"
# The old server needs its settings until the new one is up.
yq -o json -I0 . "$tmp/first.yaml" | jq -se '[.[] | select(.metadata.name | test("^chatbot-(env|settings|database-ca)-"))
  | .metadata.annotations["argocd.argoproj.io/sync-options"] == "Prune=false"] | length == 3 and all' >/dev/null || fail "hashed settings and secrets must not be pruned"

before=$(generated)
seal "${good/claude-0001/claude-0002}"; sealed_ok "a second run"
[ "$(generated)" = "$before" ] || fail "a second run must keep the generated secrets"
[ "$(env_of CLAUDE_API_KEY)" = sk-ant-fixture-claude-0002 ] || fail "a second run must take the new key"
build >"$tmp/second.yaml"
[ "$(names "$tmp/first.yaml" | grep env)" != "$(names "$tmp/second.yaml" | grep env)" ] || fail "a new key must change the Secret's name"
[ "$(names "$tmp/first.yaml" | grep -v env)" = "$(names "$tmp/second.yaml" | grep -v env)" ] || fail "nothing else may change its name"

# An empty line keeps what is sealed, and what is kept is not tried again. The rest that is sealed stays too: the
# server before the change of the email company does not start without its key.
with_env() { # with_env JQ: the sealed file with the server's keys changed
  sops -d --output-type json "$sealed" | jq "(.items[] | select(.metadata.name == \"chatbot-env\").stringData) |= ($1)" | encrypt "$APP/secrets.enc.yaml"
}
pull() { sops -d --output-type json "$sealed" | jq -c '.items[] | select(.metadata.name == "ghcr").stringData'; }
with_env '.RESEND_API_KEY = "re_old" | del(.SCALEWAY_EMAIL_SECRET_KEY)'
was=$(pull)
seal $'\n'"$EMAIL"$'\n\n\n'; sealed_ok "only a new email key"
[ "$(env_of CLAUDE_API_KEY)|$(env_of SCALEWAY_EMAIL_SECRET_KEY)|$(env_of ALERT_EMAIL_TO)|$(env_of RESEND_API_KEY)" = "sk-ant-fixture-claude-0002|$EMAIL|$ALERTS|re_old" ] || fail "an empty line must keep what is sealed"
[ "$(pull)" = "$was" ] || fail "an empty line must keep the GitHub token"
[ "$(generated)" = "$before" ] || fail "a new email key must keep the generated secrets"
if grep -qE 'anthropic|ghcr' "$tmp/sent"; then fail "a key that is kept was tried"; fi
seal $'\n\n\n\n'; sealed_ok "four empty lines"
[ ! -s "$tmp/sent" ] || fail "four empty lines still tried a key"
[ "$(env_of SCALEWAY_EMAIL_SECRET_KEY)" = "$EMAIL" ] || fail "four empty lines must keep the email key"

copy=$(cat "$sealed")
kept() { # kept WANT_RC WHY
  [ "$RC" -eq "$1" ] || fail "$2: expected exit $1, got $RC"$'\n'"$OUT"
  [ "$(cat "$sealed")" = "$copy" ] || fail "$2: the previous sealed file was replaced"
  [ ! -e "$sealed.new" ] || fail "$2: left a .new file"
}
seal "$good" FAKE_CLAUDE=401;                   kept 1 "a Claude key that is refused"
seal "$good" FAKE_EMAIL=401;                    kept 1 "an email key that Scaleway does not know"
seal "$good" FAKE_EMAIL=403;                    kept 1 "an email key that may not send"
seal "$good" FAKE_EMAIL=000;                    kept 1 "Scaleway never answered"
seal "$good" FAKE_EMAIL=200;                    kept 1 "Scaleway accepted an email to nobody"
seal "$good" FAKE_GHCR=403;                     kept 1 "a token that cannot pull"
seal "$good" FAKE_TF_DOWN=1;                    kept 1 "no terraform state"
seal "$good" FAKE_DB_PORT=5433;                 kept 1 "a database port that the network policy does not allow"
seal "$good" FAKE_CA=nonsense;                  kept 1 "a CA that is not PEM"
seal "$good" FAKE_EMAIL_READ=200;               sealed_ok "an email key that can also read"
case "$OUT" in *"but it can also read what was sent"*) ;; *) fail "a key that can read must be named" ;; esac
seal "$good" FAKE_EMAIL_READ=000;               sealed_ok "an email key of which only the sending is known"
case "$OUT" in *"is not known (Scaleway answered 000)"*) ;; *) fail "a check that was not made must be named" ;; esac
# No email yet: only the exact placeholder passes without Scaleway, it says so, and a real key replaces it.
none=00000000-0000-0000-0000-000000000000
seal "${good/$EMAIL/$none}" FAKE_EMAIL=401; sealed_ok "the placeholder for no email"
[ "$(env_of SCALEWAY_EMAIL_SECRET_KEY)" = "$none" ] || fail "the placeholder must be sealed as it is"
case "$OUT" in *"WARNING: no email key"*) ;; *) fail "the placeholder must be warned about" ;; esac
if grep -q api.scaleway.com "$tmp/sent"; then fail "the placeholder was sent to Scaleway"; fi
seal "$CLAUDE"$'\n\n\n\n'; sealed_ok "the placeholder that is kept"
case "$OUT" in *"WARNING: no email key"*) ;; *) fail "the placeholder must be warned about when it is kept, too" ;; esac
if grep -q api.scaleway.com "$tmp/sent"; then fail "the placeholder that is kept was sent to Scaleway"; fi
copy=$(cat "$sealed")
seal "${good/$EMAIL/${none%0}1}" FAKE_EMAIL=401; kept 1 "a key that only looks like the placeholder"
seal "$good"; sealed_ok "a real key after the placeholder"
[ "$(env_of SCALEWAY_EMAIL_SECRET_KEY)" = "$EMAIL" ] || fail "a real key must replace the placeholder"
copy=$(cat "$sealed")
for bad in "" "$CLAUDE"$'\n' "$EMAIL"$'\n'"$CLAUDE"$'\n'"$GITHUB"$'\n'"$ALERTS" "$CLAUDE"$'\n'"$EMAIL"$'\n'"github_pat_x"$'\n'"$ALERTS" \
  "$CLAUDE"$'\n'"SCW0123456789ABCDEFG"$'\n'"$GITHUB"$'\n'"$ALERTS" "$CLAUDE"$'\n'"re_an_old_key"$'\n'"$GITHUB"$'\n'"$ALERTS" \
  "$CLAUDE\""$'\n'"$EMAIL"$'\n'"$GITHUB"$'\n'"$ALERTS" "$keys" "$keys"operator "$keys"@example.test "$keys"operator@example \
  "$keys"a@b@example.test "$keys"a@example.test,b@example.test "$keys"'a b@example.test' "$keys"a@example.test.; do
  seal "$bad"; kept 2 "malformed input"
  [ ! -s "$tmp/argv" ] || fail "malformed input still made a request"
done

printf 'creation_rules:\n  - path_regex: nothing$\n    age: %s\n' "$pub" >"$repo/.sops.yaml"
seal "$good"; kept 3 "a sops failure"
sops_rules
for key in CLAUDE_API_KEY SCALEWAY_EMAIL_SECRET_KEY ALERT_EMAIL_TO; do
  with_env "del(.$key)"; copy=$(cat "$sealed")
  seal $'\n\n\n\n'; kept 1 "an empty line although $key is not sealed"
  seal "$good"; sealed_ok "$key after it was missing"
done
for broken in 'del(.items[] | select(.metadata.name == "ghcr"))' '(.items[] | select(.metadata.name == "ghcr").stringData[".dockerconfigjson"]) = "nonsense"'; do
  sops -d --output-type json "$sealed" | jq "$broken" | encrypt "$APP/secrets.enc.yaml"; copy=$(cat "$sealed")
  seal $'\n\n\n\n'; kept 1 "an empty line although no GitHub token is sealed"
  seal "$good"; sealed_ok "the GitHub token after it was missing"
done
copy=$(cat "$sealed")
for scw in '{project_id: "my-project"}' '{other: "x"}'; do
  jq -n "$scw" | encrypt secrets/hosts/scaleway/scw.yaml
  seal "$good"; kept 1 "a Scaleway project that is not there or no UUID"
  [ ! -s "$tmp/sent" ] || fail "without a project a key was still tried"
done
jq -n --arg p "$PROJECT" '{project_id: $p}' | encrypt secrets/hosts/scaleway/scw.yaml

echo garbage >"$sealed"; copy=garbage
seal "$good"; kept 1 "a sealed file that cannot be read"

# A clone that is behind must not make a second set of secrets: origin has the file, this clone does not
# know it yet. Nor may one that cannot ask.
fresh; seal "$good"; sealed_ok "a first run again"
git clone -q "$tmp/origin.git" "$tmp/other" 2>/dev/null
mkdir -p "$tmp/other/$APP"; mv "$sealed" "$tmp/other/$APP/"
(cd "$tmp/other" && git add . && git -c user.name=t -c user.email=t@t commit -qm sealed && git push -q origin HEAD:elsewhere)
refused() { [ "$RC" -eq 1 ] && [ ! -e "$sealed" ] || fail "$1: exit $RC"$'\n'"$OUT"; }
seal "$good"; refused "a first run although origin has the secrets"
fresh; git -C "$repo" remote set-url origin "$tmp/nowhere"
seal "$good"; refused "a first run that cannot ask origin"

fresh; seal "$good"; sealed_ok "a first run again"
git -C "$repo" add "$APP/secrets.enc.yaml"; git -C "$repo" -c user.name=t -c user.email=t@t commit -qm sealed; git -C "$repo" push -q origin main:elsewhere
git -C "$repo" checkout -q --orphan old; rm -rf "$sealed"; git -C "$repo" branch -q -D main
seal "$good"; refused "a first run although the secrets are in git"
git -C "$repo" remote set-url origin "$tmp/nowhere"
seal "$good"; refused "a first run with the secrets in git that cannot ask origin"

fresh; seal $'\n'"$EMAIL"$'\n\n\n'; refused "empty lines on a first run"
fresh; seal "$good"; sealed_ok "a first run again"
with_env 'del(.APP_ENCRYPTION_KEY)'; copy=$(cat "$sealed")
seal "$good"; kept 1 "a sealed file without the encryption key"
printf 'PASS: seal scaleway chatbot contract (%s runs)\n' "$runs"
