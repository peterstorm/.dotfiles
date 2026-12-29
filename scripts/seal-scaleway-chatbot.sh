#!/bin/sh
# Seal the chatbot's secrets into k8s/argocd-scaleway/chatbot/secrets.enc.yaml, which ksops decrypts on the
# node. Run it after `terraform apply` (it reads the database's address and CA from `terraform output`), and
# again to change a key. Needs an operator's age key: the database password comes from
# secrets/hosts/scaleway/postgres.yaml, the project from scw.yaml there.
#
# zsh (prompts for all four, so nothing has to be edited into the command line; Enter alone keeps the sealed one):
#   read -rs 'C?Claude API key: ' && echo && read -rs 'E?Scaleway email key (its secret key): ' && echo \
#     && read -rs 'G?GitHub token (classic, read:packages only): ' && echo \
#     && read -r 'A?Email address for alerts: ' \
#     && printf '%s\n%s\n%s\n%s\n' "$C" "$E" "$G" "$A" | scripts/seal-scaleway-chatbot.sh
#   unset C E G A
#
# The address gets an email when something goes wrong on the server. It is sealed because this repository
# is public; nothing prints it.
#
# No email yet? Give 00000000-0000-0000-0000-000000000000 as the email key. The server does not start without a key;
# with this one it starts, and every email fails: the alerts, and the confirmations of privacy requests. So
# not for real visitors. Only this exact value is taken without asking Scaleway.
#
# The app's own four secrets (the two session secrets, the email HMAC secret and the encryption key) are
# generated on the first run and KEPT on every later one. Replacing them would log everyone out, cut the
# audit trail off from the addresses it is about, and make the customers' stored API keys unreadable. If the
# sealed file is there but does not give up all four, nothing is written. On what looks like the first run,
# git must agree: a clone that merely lacks the file would otherwise make a second set. Anything else that is
# sealed stays too.
#
# Each new key is tried first, without cost: Claude must list its models, Scaleway must let the email key send (it is
# asked to send an email without sender or recipient, so none goes out), and GitHub must let the token pull the image.
# The keys reach curl as a
# config on stdin (-K -), never argv, and are never printed. The sealed file replaces the previous one by
# rename: a failed run leaves the old one intact. Pinned by tests/seal-scaleway-chatbot-contract.sh; CURL
# and TERRAFORM replace the tools there.
#
# Exit status: 0 sealed; 1 a check failed; 2 usage; 3 sealing failed.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$here/.."
. scripts/lib/scaleway-seal.sh

curl_bin=${CURL:-curl}
sealed=k8s/argocd-scaleway/chatbot/secrets.enc.yaml
owner=peterstorm
package=$owner/chatbot
emails=https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails
no_email=00000000-0000-0000-0000-000000000000

usage() {
  printf '%s\n' "usage: four lines on stdin (Claude key, Scaleway email key, GitHub token, email address for alerts; an empty line keeps the sealed one) | $0" >&2
  exit 2
}
is_uuid() { printf '%s\n' "$1" | grep -qxE '[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'; }

# A missing line is a mistake, an empty one is a choice.
IFS= read -r CLAUDE || usage
IFS= read -r EMAIL || usage
IFS= read -r GITHUB || usage
IFS= read -r ALERTS || [ -n "$ALERTS" ] || usage
# No quote, backslash or space either: the values go into a quoted curl config.
for value in "$CLAUDE" "$EMAIL" "$GITHUB"; do
  case $value in *[!A-Za-z0-9_-]*) usage ;; esac
done
case $CLAUDE in '' | sk-ant-*) ;; *) echo "the Claude key should start with sk-ant-; were the lines swapped?" >&2; usage ;; esac
case $EMAIL in SCW*) echo "that is the access key of the email key; give its secret key" >&2; usage ;; esac
[ -z "$EMAIL" ] || is_uuid "$EMAIL" || { echo "the Scaleway secret key should be a UUID; were the lines swapped?" >&2; usage; }
case $ALERTS in
  '') ;;
  *[!A-Za-z0-9._%+@-]* | *@*@* | @* | *@ | *@.* | *. ) echo "the fourth line should be one email address, for alerts" >&2; usage ;;
  *@*.*) ;;
  *) echo "the fourth line should be one email address, for alerts" >&2; usage ;;
esac
case $GITHUB in '' | ghp_*) ;; *) echo "the GitHub token should be a classic one (ghp_): ghcr.io takes no other kind" >&2; usage ;; esac

read_database_endpoint
# The server may only connect to the port its network policy names: on another one every migration times out.
grep -qx " *port: $db_port" k8s/argocd-scaleway/chatbot/networkpolicy.yaml \
  || refuse "the database is on port $db_port, which k8s/argocd-scaleway/chatbot/networkpolicy.yaml does not allow (nor does its test)"
db_password=$(sops -d --extract '["chatbot_password"]' secrets/hosts/scaleway/postgres.yaml) \
  || refuse "cannot decrypt the database password (this needs an operator's age key)"
[ -n "$db_password" ] || refuse "the database password is empty"
project=$(sops -d --extract '["project_id"]' secrets/hosts/scaleway/scw.yaml) \
  || refuse "cannot decrypt the Scaleway project (this needs an operator's age key)"
is_uuid "$project" || refuse "the project in secrets/hosts/scaleway/scw.yaml is not a UUID"

# What is sealed, with the four generated secrets, or four new ones when nothing is sealed yet.
random() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
if [ -e "$sealed" ]; then
  before=$(sops -d --output-type json "$sealed" | jq -ec '
    {env: [.items[] | select(.metadata.name == "chatbot-env").stringData][0],
     github: ([.items[] | select(.metadata.name == "ghcr").stringData[".dockerconfigjson"] | try fromjson catch {}
       | .auths["ghcr.io"].password // empty][0] // "")}
    | if [.env | .SESSION_SECRET, .ADMIN_SESSION_SECRET, .EMAIL_HMAC_SECRET, .APP_ENCRYPTION_KEY] | all(type == "string" and length >= 32)
      then . else error("incomplete") end') \
    || refuse "$sealed exists, but its session, HMAC and encryption secrets cannot be read; they must not be replaced"
  echo "ok: keeping the generated secrets that are already sealed"
else
  git fetch -q origin || refuse "cannot ask origin whether the secrets were sealed before"
  earlier=$(git log --all --format=%h -1 -- "$sealed") || refuse "cannot read the git history"
  [ -z "$earlier" ] || refuse "$sealed was committed in $earlier but is not here; restore it first: it holds the only copy of the generated secrets"
  before=$(S="$(random 48)" A="$(random 48)" H="$(random 48)" K="$(random 32)" jq -nc '{github: "", env: {
    SESSION_SECRET: env.S, ADMIN_SESSION_SECRET: env.A, EMAIL_HMAC_SECRET: env.H,
    APP_ENCRYPTION_KEY: ({current: {key_id: "v1", key: env.K}, retired: []} | tojson)}}')
  echo "ok: generated new session, HMAC and encryption secrets (first run)"
fi
now=$(printf '%s\n' "$before" | C="$CLAUDE" E="$EMAIL" A="$ALERTS" K="$GITHUB" I="$project" jq -c '.env += ({CLAUDE_API_KEY: env.C, SCALEWAY_EMAIL_SECRET_KEY: env.E, ALERT_EMAIL_TO: env.A} | with_entries(select(.value != "")))
  | .env.SCALEWAY_PROJECT_ID = env.I
  | if env.K != "" then .github = env.K else . end')
missing=$(printf '%s\n' "$now" | jq -r '[{"the Claude key": .env.CLAUDE_API_KEY, "the email key": .env.SCALEWAY_EMAIL_SECRET_KEY, "the GitHub token": .github, "the address for alerts": .env.ALERT_EMAIL_TO}
    | to_entries[] | select((.value // "") == "").key] | join(", ")')
[ -z "$missing" ] || refuse "nothing is sealed yet that an empty line could keep: $missing"

ask() { # ask CONFIG_LINE URL: the body, then the HTTP status on a line of its own
  printf '%s\n' "$1" | "$curl_bin" -sS -K - -w '\n%{http_code}' "$2" || printf '\n000'
}
status_of() { printf '%s\n' "$1" | tail -n 1; }

if [ -n "$CLAUDE" ]; then
  answer=$(ask "header = \"x-api-key: $CLAUDE\"
header = \"anthropic-version: 2023-06-01\"" https://api.anthropic.com/v1/models)
  [ "$(status_of "$answer")" = 200 ] || refuse "Claude answered $(status_of "$answer") to this key, expected 200"
  echo "ok: Claude accepts the key"
fi

# Also when an empty line kept it: it may have been forgotten since.
if [ "$(printf '%s\n' "$now" | jq -r .env.SCALEWAY_EMAIL_SECRET_KEY)" = "$no_email" ]; then
  echo "WARNING: no email key: every email will fail, alerts and privacy confirmations too; not for real visitors" >&2
elif [ -n "$EMAIL" ]; then
  answer=$(ask "header = \"X-Auth-Token: $EMAIL\"
header = \"Content-Type: application/json\"
data = \"{\\\"project_id\\\": \\\"$project\\\"}\"" "$emails")
  case $(status_of "$answer") in
    400) ;; # it wants to know from whom, and to whom
    401) refuse "Scaleway does not know this key (is it the secret key?)" ;;
    403) refuse "Scaleway does not let this key send email: its policy needs TransactionalEmailEmailApiCreate on the chatbot's project" ;;
    *) refuse "Scaleway answered $(status_of "$answer") to this key, expected 400" ;;
  esac
  answer=$(ask "header = \"X-Auth-Token: $EMAIL\"" "$emails?project_id=$project&page_size=1")
  case $(status_of "$answer") in
    403) echo "ok: Scaleway lets the key send email, and not read it" ;;
    200) echo "ok: Scaleway lets the key send email, but it can also read what was sent; a key that only sends is safer" ;;
    *) echo "ok: Scaleway lets the key send email; whether it can also read what was sent is not known (Scaleway answered $(status_of "$answer"))" ;;
  esac
fi

if [ -n "$GITHUB" ]; then
  answer=$(ask "user = \"$owner:$GITHUB\"" "https://ghcr.io/token?service=ghcr.io&scope=repository:$package:pull")
  [ "$(status_of "$answer")" = 200 ] || refuse "ghcr.io answered $(status_of "$answer"): this token cannot pull $package (publish the image first; the token needs read:packages)"
  echo "ok: the token can pull $package"
fi

# One List, so that one file holds three Secrets. needs-hash puts a hash of the content in the name of the
# two the server reads, so a new value rolls it. How Argo CD treats them is in kustomization.yaml.
N="$now" P="$db_password" H="$db_host" T="$db_port" CA="$db_ca" U="$owner" jq -n '(env.N | fromjson) as $now |
  def secret(name; hash): {apiVersion: "v1", kind: "Secret", metadata: ({name: name}
    + if hash then {annotations: {"kustomize.config.k8s.io/needs-hash": "true"}} else {} end)};
  {apiVersion: "v1", kind: "List", items: [
    secret("chatbot-env"; true) + {type: "Opaque", stringData: ($now.env + {
      DATABASE_URL: "postgres://chatbot:\(env.P | @uri)@\(env.H):\(env.T)/chatbot?sslmode=verify-full"})},
    secret("chatbot-database-ca"; true) + {type: "Opaque", stringData: {"database-ca.crt": env.CA}},
    secret("ghcr"; false) + {type: "kubernetes.io/dockerconfigjson", stringData: {".dockerconfigjson":
      ({auths: {"ghcr.io": {username: env.U, password: $now.github, auth: ("\(env.U):\($now.github)" | @base64)}}} | tojson)}}
  ]}' | seal_to "$sealed"
echo "sealed: $sealed; once it is on main, Argo CD applies it and rolls the server"
