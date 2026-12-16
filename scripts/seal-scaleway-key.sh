#!/bin/sh
# Seal the Scaleway API key that Terraform uses (k8s/terraform-scaleway) into
# secrets/hosts/scaleway/scw.yaml, but only a key that authenticates and can see the project.
#
# zsh (prompts for all three, so nothing has to be edited into the command line):
#   read -r 'P?Project ID: ' && read -r 'A?Access key: ' && read -rs 'S?Secret key: ' && echo \
#     && printf '%s\n%s\n' "$A" "$S" | SCW_PROJECT_ID="$P" scripts/seal-scaleway-key.sh
#   unset A S P
#
# stdin is two lines: the access key (SCW…, an identifier used for S3 signing) and the secret
# key (the credential). SCW_PROJECT_ID names the project the key's IAM policy is scoped to; it is
# sealed with the key (project_id), so the key and the project it was checked against travel
# together and Terraform reads all three from this one file.
#
# The check is behavioural and changes nothing:
#   - GET /instance/v1/zones/<zone>/servers?project=<id>  must answer 200 (the secret key
#     authenticates and its policy covers instances in that project); 401 means a bad key,
#     403 means the policy does not cover the project.
# Write access is not probed: no Scaleway write endpoint rejects an empty body before it
# authorizes without risking a created resource. It follows from the IAM policy instead
# (AllProductsFullAccess on the project; see k8s/terraform-scaleway/README.md).
# It also reports, without failing, the availability of SCW_SERVER_TYPE (default DEV1-L, the stack's type) in
# SCW_ZONE (default nl-ams-1, the stack's zone) from the public products/servers/availability
# endpoint.
#
# The secret key reaches curl as a config on stdin (-K -), never argv, and is never printed. The
# sealed file is encrypted to the keys `.sops.yaml` names for its path and replaces the previous
# one by rename: a failed run leaves the old secret intact. Pinned by
# tests/seal-scaleway-key-contract.sh.
#
# Exit status: 0 sealed; 1 the check failed; 2 usage; 3 sealing failed.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$here/.."

api=${SCW_API:-https://api.scaleway.com}
curl_bin=${CURL:-curl}
zone=${SCW_ZONE:-nl-ams-1}
server_type=${SCW_SERVER_TYPE:-DEV1-L}
project=${SCW_PROJECT_ID:-}
sealed=secrets/hosts/scaleway/scw.yaml

usage() {
  printf '%s\n' "usage: two lines on stdin (access key, then secret key) | SCW_PROJECT_ID=<uuid> $0" >&2
  exit 2
}

ACCESS=
SECRET=
IFS= read -r ACCESS || true
IFS= read -r SECRET || true
[ -n "$ACCESS" ] && [ -n "$SECRET" ] || usage
uuid='^[0-9a-f]\{8\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{12\}$'
printf '%s\n' "$project" | grep -q "$uuid" || { echo "SCW_PROJECT_ID must be the project's UUID" >&2; usage; }
printf '%s\n' "$SECRET" | grep -q "$uuid" || { echo "the secret key is not a UUID; were the two lines swapped?" >&2; usage; }
case $ACCESS in SCW*) ;; *) echo "the access key should start with SCW; were the two lines swapped?" >&2; usage ;; esac

body=$(mktemp)
trap 'rm -f "$body"' EXIT

status=$(printf 'header = "X-Auth-Token: %s"\n' "$SECRET" \
  | "$curl_bin" -sS -K - -o "$body" -w '%{http_code}' \
      "$api/instance/v1/zones/$zone/servers?project=$project&per_page=1" || echo 000)
case $status in
  200) echo "ok: the key authenticates and can see project $project" ;;
  401) echo "not sealed: the secret key was rejected (401); copy it again" >&2; exit 1 ;;
  403) echo "not sealed: the key's policy does not cover project $project (403)" >&2; exit 1 ;;
  *) echo "not sealed: the check answered $status, expected 200" >&2; exit 1 ;;
esac

# Informational and public: is the planned server type in stock in the planned zone?
availability=unknown
if [ "$("$curl_bin" -sS -o "$body" -w '%{http_code}' "$api/instance/v1/zones/$zone/products/servers/availability" </dev/null || echo 000)" = 200 ]; then
  availability=$(jq -r --arg t "$server_type" '.servers[$t].availability // "unknown"' "$body" 2>/dev/null || echo unknown)
fi
case $availability in
  available) echo "info: $server_type is available in $zone" ;;
  scarce) echo "info: $server_type is scarce in $zone (orderable, but stock is low)" ;;
  shortage) echo "info: $server_type is out of stock in $zone right now (pick another type or zone)" ;;
  *) echo "info: could not determine $server_type availability in $zone" ;;
esac

mkdir -p "$(dirname "$sealed")"
new="$sealed.new"
if ! SCW_A="$ACCESS" SCW_S="$SECRET" SCW_P="$project" \
  jq -n '{access_key: env.SCW_A, secret_key: env.SCW_S, project_id: env.SCW_P}' \
  | sops --encrypt --input-type json --output-type yaml --filename-override "$sealed" /dev/stdin >"$new"; then
  rm -f "$new"
  echo "not sealed: sops failed; the previous sealed file, if any, is untouched" >&2
  exit 3
fi
mv "$new" "$sealed"
echo "sealed: $sealed"
