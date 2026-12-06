#!/bin/sh
# Seal the cert-manager DNS-01 token into its ksops Secret, but only a token whose scope passes
# scripts/check-cloudflare-dns01-token.sh. "Never seal a token that failed its check" is code
# here, not a snippet someone re-types: this script owns the check, the seal and the atomic
# write, and tests/seal-cloudflare-dns01-token-contract.sh pins all three.
#
#   read -rs T && printf %s "$T" | scripts/seal-cloudflare-dns01-token.sh; unset T
#
# The token is read from stdin, never argv. The zone and account ids come from the sops file
# under secrets/hosts/homelab/ that holds `zone_id`, found by that plaintext key name, so the
# file can be split in two without touching this script. CF_ZONE_NAME (default peterstorm.io)
# is the one zone the token is for. The sealed file is encrypted to the key `.sops.yaml` names
# for its path, and replaces the previous one by rename: a failed run leaves the old secret
# intact. Nothing is printed but the check's verdicts and the sealed path.
#
# Exit status: the checker's own when it does not pass (1 not clear, 2 usage, 4 miscount),
# 2 when the ids cannot be found, 3 when sealing fails.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$here/.."

zone_name=${CF_ZONE_NAME:-peterstorm.io}
sealed=k8s/argocd-homelab/cert-manager/secrets.enc.yaml

TOKEN=
IFS= read -r TOKEN || [ -n "$TOKEN" ] || {
  echo "usage: printf %s \"\$TOKEN\" | $0" >&2
  exit 2
}

ids=$(grep -l '^zone_id:' secrets/hosts/homelab/cloudflare*.yaml 2>/dev/null | head -n 1 || true)
[ -n "$ids" ] || {
  echo "no sops file under secrets/hosts/homelab/ holds zone_id" >&2
  exit 2
}
cfid() { sops -d --extract "[\"$1\"]" "$ids"; }
account=$(cfid account_id)
zone=$(cfid zone_id)
deny=$(cfid dotslash_zone_id)

status=0
printf %s "$TOKEN" \
  | CF_ACCOUNT_ID="$account" CF_ZONE_ID="$zone" CF_ZONE_NAME="$zone_name" CF_DENY_ZONE_ID="$deny" \
    sh "$here/check-cloudflare-dns01-token.sh" || status=$?
if [ "$status" -ne 0 ]; then
  echo "not sealed: the scope check did not pass (exit $status)" >&2
  exit "$status"
fi

new="$sealed.new"
if ! CF_DNS_TOKEN="$TOKEN" jq -n '{apiVersion:"v1",kind:"Secret",metadata:{name:"cloudflare-dns01-token",namespace:"cert-manager"},type:"Opaque",stringData:{"api-token":env.CF_DNS_TOKEN}}' \
  | sops --encrypt --input-type json --output-type yaml --filename-override "$sealed" /dev/stdin >"$new"; then
  rm -f "$new"
  echo "not sealed: sops failed; the previous sealed file, if any, is untouched" >&2
  exit 3
fi
mv "$new" "$sealed"
echo "sealed: $sealed"
