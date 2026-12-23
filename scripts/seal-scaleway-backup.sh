#!/bin/sh
# Seal what the node's nightly database dump needs (machines/scaleway/backup.nix) into
# secrets/hosts/scaleway/backup.yaml: the bucket key, and the managed instance's address and CA read
# from `terraform output`. Run it after `terraform apply`, before scripts/install-scaleway-node.sh.
#
# zsh (prompts for both, so nothing has to be edited into the command line):
#   read -r 'A?Access key: ' && read -rs 'S?Secret key: ' && echo \
#     && printf '%s\n%s\n' "$A" "$S" | scripts/seal-scaleway-backup.sh
#   unset A S
#
# The key belongs to its own IAM application whose only permission set is ObjectStorageObjectsWrite on
# the project (k8s/terraform-scaleway/README.md, "The backup key"). The node holds it, so the check is
# that it can write a dump and can do nothing to one already there:
#   - PUT    <bucket>/seal-check  must answer 200
#   - GET    <bucket>/seal-check  must answer 403
#   - DELETE <bucket>/seal-check  must answer 403
# The object it leaves behind holds no data and expires with the dumps.
#
# The secret key reaches curl as a config on stdin (-K -), never argv, and is never printed. The sealed
# file replaces the previous one by rename: a failed run leaves the old secret intact. Pinned by
# tests/seal-scaleway-backup-contract.sh; CURL and TERRAFORM replace the tools there.
#
# Exit status: 0 sealed; 1 a check failed; 2 usage; 3 sealing failed.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$here/.."

curl_bin=${CURL:-curl}
terraform_bin=${TERRAFORM:-terraform}
sealed=secrets/hosts/scaleway/backup.yaml

usage() {
  printf '%s\n' "usage: two lines on stdin (access key, then secret key) | $0" >&2
  exit 2
}
refuse() {
  echo "not sealed: $*" >&2
  exit 1
}

ACCESS=
SECRET=
IFS= read -r ACCESS || true
IFS= read -r SECRET || true
[ -n "$ACCESS" ] && [ -n "$SECRET" ] || usage
case $ACCESS in SCW*) ;; *) echo "the access key should start with SCW; were the two lines swapped?" >&2; usage ;; esac
printf '%s\n' "$SECRET" | grep -q '^[0-9a-f]\{8\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{12\}$' \
  || { echo "the secret key is not a UUID; were the two lines swapped?" >&2; usage; }

output() {
  "$terraform_bin" -chdir=k8s/terraform-scaleway output -raw "$1" \
    || refuse "\`terraform output $1\` failed (apply k8s/terraform-scaleway first)"
}
db_host=$(output database_host)
db_port=$(output database_port)
db_ca=$(output database_ca)
[ -n "$db_host" ] && [ -n "$db_port" ] || refuse "terraform has no address for the database"
case $db_ca in *"BEGIN CERTIFICATE"*) ;; *) refuse "terraform output database_ca is not a PEM certificate" ;; esac

region=$(jq -er .region machines/scaleway/backup.json)
bucket=$(jq -er .bucket machines/scaleway/backup.json)
url="https://$bucket.s3.$region.scw.cloud/seal-check"

s3() { # s3 METHOD [curl args]: the HTTP status
  method=$1
  shift
  printf 'user = "%s:%s"\n' "$ACCESS" "$SECRET" \
    | "$curl_bin" -sS -K - -o /dev/null -w '%{http_code}' --aws-sigv4 "aws:amz:$region:s3" \
        -X "$method" "$@" "$url" || echo 000
}
status=$(s3 PUT --data-binary seal-check)
[ "$status" = 200 ] || refuse "writing to $bucket answered $status, expected 200 (wrong key, or its policy lacks ObjectStorageObjectsWrite)"
for method in GET DELETE; do
  status=$(s3 "$method")
  [ "$status" = 403 ] || refuse "$method on $bucket answered $status, expected 403: the node's key must only be able to write"
done
echo "ok: the key can write to $bucket, and cannot read or delete"

new="$sealed.new"
mkdir -p "$(dirname "$sealed")"
if ! A="$ACCESS" S="$SECRET" H="$db_host" P="$db_port" C="$db_ca" \
  jq -n '{s3_access_key: env.A, s3_secret_key: env.S, db_host: env.H, db_port: env.P, db_ca: env.C}' \
  | sops --encrypt --input-type json --output-type yaml --filename-override "$sealed" /dev/stdin >"$new"; then
  rm -f "$new"
  echo "not sealed: sops failed; the previous sealed file, if any, is untouched" >&2
  exit 3
fi
mv "$new" "$sealed"
echo "sealed: $sealed; commit it (nix ignores untracked files)"
