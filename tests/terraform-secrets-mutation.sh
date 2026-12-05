#!/bin/sh
# Mutation check for tests/terraform-secrets-contract.sh: the contract is only worth trusting if it
# can be made to fail for every reason it claims to catch.
#
# A clean fixture is built from the REAL Terraform files plus synthetic sops files (a throwaway age
# key) and a synthetic clean state. The contract must pass on it. Then it is broken one way at a
# time, and the contract must go red with the message that names that violation. A mutation that
# changes nothing fails loudly, so the check cannot rot into a no-op. A few controls must stay green:
# the one residual the plan allows (Access client secrets) and identifiers that merely look secret.
#
# Run it under both shells: `sh tests/terraform-secrets-mutation.sh` and with SH_UNDER_TEST=dash.
# Needs sops, age-keygen and jq.
# shellcheck disable=SC2016 # sed scripts and HCL snippets are literal text, not expansions
set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
CONTRACT="${CONTRACT_UNDER_TEST:-$ROOT/tests/terraform-secrets-contract.sh}"
SH="${SH_UNDER_TEST:-sh}"
TOKEN='fixture-api-token-7Qx2LmPz9RvKd4Wc'

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

for t in sops age-keygen jq tar cksum; do
  command -v "$t" >/dev/null 2>&1 || fail "this test needs $t"
done

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

age-keygen -o "$tmp/key.txt" >/dev/null 2>&1
pub="$(grep -o 'age1[a-z0-9]*' "$tmp/key.txt" | head -n 1)"
export SOPS_AGE_KEY_FILE="$tmp/key.txt"

# shellcheck disable=SC2094 # --filename-override only names the input for the creation rule; it is not read
seal() { # seal FILE: the YAML on stdin, encrypted to the throwaway key, written to FILE
  sops --encrypt --age "$pub" --input-type yaml --output-type yaml --filename-override "$1" /dev/stdin > "$1"
}

tree_sum() { (cd "$1" && find . -type f | sort | xargs cksum | cksum); }

# --- the clean fixture ----------------------------------------------------------------------------

clean="$tmp/clean"
mkdir -p "$clean/repo/k8s/terraform-homelab" "$clean/repo/secrets/hosts/homelab" "$clean/state"
(cd "$ROOT/k8s/terraform-homelab" && tar cf - --exclude=.terraform --exclude='terraform.tfstate*' .) \
  | (cd "$clean/repo/k8s/terraform-homelab" && tar xf -)
printf 'api_token: %s\n' "$TOKEN" | seal "$clean/repo/secrets/hosts/homelab/cloudflare.yaml"
printf 'zone_id: z1\ndotslash_zone_id: z2\naccount_id: a1\n' | seal "$clean/repo/secrets/hosts/homelab/cloudflare-ids.yaml"

# Shaped like the real state: the allowed Access client secrets and outputs, a token_id and client
# ids (identifiers that merely look secret), the ids data source, and a ClusterIssuer.
cat > "$clean/state/terraform.tfstate" <<'JSON'
{
  "version": 4, "terraform_version": "1.17.1", "serial": 1, "lineage": "00000000-0000-0000-0000-000000000000",
  "outputs": {
    "vllm_access_client_id": {"value": "id-aaaaaaaa", "type": "string", "sensitive": true},
    "vllm_access_client_secret": {"value": "client-secret-vllm-0001", "type": "string", "sensitive": true},
    "ssh_access_client_ids": {"value": {"desktop": "id-bbbbbbbb"}, "type": ["object", {"desktop": "string"}], "sensitive": true},
    "ssh_access_client_secrets": {"value": {"desktop": "client-secret-ssh-0001"}, "type": ["object", {"desktop": "string"}], "sensitive": true}
  },
  "resources": [
    {"mode": "data", "type": "sops_file", "name": "cloudflare_ids", "provider": "p",
     "instances": [{"attributes": {"id": "-", "source_file": "../../secrets/hosts/homelab/cloudflare-ids.yaml",
       "data": {"zone_id": "z1", "dotslash_zone_id": "z2", "account_id": "a1"}, "raw": "zone_id: z1\n"}}]},
    {"module": "module.cloudflare", "mode": "managed", "type": "cloudflare_zero_trust_access_service_token", "name": "vllm_tcp", "provider": "p",
     "instances": [{"attributes": {"id": "tok-id-1", "name": "vllm-tcp", "account_id": "a1", "client_id": "cid-1", "client_secret": "client-secret-vllm-0001"}}]},
    {"module": "module.cloudflare", "mode": "managed", "type": "cloudflare_zero_trust_access_policy", "name": "vllm_tcp", "provider": "p",
     "instances": [{"attributes": {"id": "p1", "include": [{"service_token": {"token_id": "tok-id-1"}}]}}]},
    {"module": "module.cert_manager_issuer", "mode": "managed", "type": "kubectl_manifest", "name": "letsencrypt_prod", "provider": "p",
     "instances": [{"attributes": {"kind": "ClusterIssuer", "name": "letsencrypt-prod", "namespace": null, "yaml_body": "kind: ClusterIssuer"}}]}
  ]
}
JSON

# --- running the contract -------------------------------------------------------------------------

# run_contract DIR [VAR=value ...]: the contract against a fixture; sets $status and $out.
run_contract() {
  dir=$1
  shift
  status=0
  out="$(env ROOT="$dir/repo" TF_STATE_DIR="$dir/state" STRICT=1 "$@" "$SH" "$CONTRACT" 2>&1)" || status=$?
}

run_contract "$clean"
[ "$status" -eq 0 ] || fail "the contract is red on the clean fixture (exit $status): $out"
printf '%s\n' "$out" | grep -q '^PASS:' || fail "the contract did not print PASS on the clean fixture: $out"
printf '%s\n' "$out" | grep -q 'SKIP' && fail "the clean fixture skipped a check: $out"

# --- mutations ------------------------------------------------------------------------------------

killed=0
controls=0

fresh() { # fresh NAME: a copy of the clean fixture, as $work
  work="$tmp/m-$1"
  cp -R "$clean" "$work"
  before="$(tree_sum "$work")"
}

changed() { # changed NAME: the mutation must have changed the fixture
  [ "$(tree_sum "$work")" != "$before" ] || fail "mutation $1 changed nothing, so it proves nothing"
}

mutant() { # mutant NAME FUNCTION 'expected text': break the fixture; the contract must go red saying so
  name=$1
  fresh "$name"
  "$2" "$work"
  changed "$name"
  run_contract "$work"
  [ "$status" -ne 0 ] || fail "mutant $name survived: the contract stayed green"
  printf '%s\n' "$out" | grep -qF -- "$3" || fail "mutant $name was caught, but not for the right reason (wanted: $3): $out"
  killed=$((killed + 1))
}

control() { # control NAME FUNCTION: a change the contract must accept
  name=$1
  fresh "$name"
  "$2" "$work"
  changed "$name"
  run_contract "$work"
  [ "$status" -eq 0 ] || fail "control $name went red, but it must stay green: $out"
  controls=$((controls + 1))
}

tf() { echo "$1/repo/k8s/terraform-homelab"; }
state() { echo "$1/state/terraform.tfstate"; }
state_edit() { # state_edit DIR 'jq filter'
  jq "$2" "$(state "$1")" > "$1/state/next" && mv "$1/state/next" "$(state "$1")"
}

# 1. Terraform reads a sops file non-ephemerally only if every key in it is an identifier.
m_data_over_token_file() { printf '\ndata "sops_file" "token" {\n  source_file = "../../secrets/hosts/homelab/cloudflare.yaml"\n}\n' >> "$(tf "$1")/main.tf"; }
mutant data-over-the-token-file m_data_over_token_file 'non-identifier keys: api_token'

m_secret_key_in_ids_file() { printf 'zone_id: z1\ndotslash_zone_id: z2\naccount_id: a1\ncloudflare_token: x\n' | seal "$1/repo/secrets/hosts/homelab/cloudflare-ids.yaml"; }
mutant secret-key-in-the-ids-file m_secret_key_in_ids_file 'non-identifier keys: cloudflare_token'

m_missing_ids_file() { rm "$1/repo/secrets/hosts/homelab/cloudflare-ids.yaml"; }
mutant data-source-file-missing m_missing_ids_file 'which does not exist'

m_unresolvable_path() { sed 's#"../../secrets/hosts/homelab/cloudflare-ids.yaml"#"${var.dir}/cloudflare-ids.yaml"#' "$(tf "$1")/main.tf" > "$1/next" && mv "$1/next" "$(tf "$1")/main.tf"; }
mutant source-file-cannot-be-resolved m_unresolvable_path 'cannot resolve source_file'

m_no_sops_block() { sed 's/"sops_file"/"sops_other"/g' "$(tf "$1")/main.tf" > "$1/next" && mv "$1/next" "$(tf "$1")/main.tf"; }
mutant parser-finds-no-sops-block m_no_sops_block 'found no sops_file block'

# 2. Terraform never declares a Kubernetes Secret.
m_kind_secret_tf() { printf '\nresource "kubectl_manifest" "s" {\n  yaml_body = yamlencode({\n    kind = "Secret"\n  })\n}\n' >> "$(tf "$1")/cert-manager-issuer/main.tf"; }
mutant kind-secret-in-a-tf-file m_kind_secret_tf 'declares a Kubernetes Secret'

m_k8s_secret_resource() { printf '\nresource "kubernetes_secret_v1" "s" {\n}\n' >> "$(tf "$1")/main.tf"; }
mutant kubernetes-secret-resource m_k8s_secret_resource 'declares a Kubernetes Secret'

m_kind_secret_yaml() { printf 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n' > "$(tf "$1")/helm-cilium-l2/secret.yaml"; }
mutant kind-secret-in-a-yaml-manifest m_kind_secret_yaml 'declares a Kubernetes Secret'

# 3. The version floors, in the constraints and in the lock file.
m_old_terraform() { sed 's/required_version = ">= 1.10"/required_version = ">= 1.0"/' "$(tf "$1")/main.tf" > "$1/next" && mv "$1/next" "$(tf "$1")/main.tf"; }
mutant terraform-floor-lowered m_old_terraform 'admits Terraform below 1.10'

m_no_terraform_floor() { sed '/required_version/d' "$(tf "$1")/main.tf" > "$1/next" && mv "$1/next" "$(tf "$1")/main.tf"; }
mutant terraform-floor-removed m_no_terraform_floor 'required_version "<none>"'

m_old_sops_provider() { sed 's/version = ">= 1.3.0"/version = ">= 1.0"/' "$(tf "$1")/main.tf" > "$1/next" && mv "$1/next" "$(tf "$1")/main.tf"; }
mutant sops-provider-floor-lowered m_old_sops_provider 'admits versions below 1.3.0'

m_old_lock() { sed '/carlpett\/sops/,/^}/ s/version\([[:space:]]*\)= "[0-9.]*"/version\1= "1.2.0"/' "$(tf "$1")/.terraform.lock.hcl" > "$1/next" && mv "$1/next" "$(tf "$1")/.terraform.lock.hcl"; }
mutant lock-file-pins-an-old-sops-provider m_old_lock 'pins the sops provider at "1.2.0"'

# 4. The live state: closed allow-lists, no Secret, no decrypted non-identifier data.
m_new_secret_attribute() { state_edit "$1" '.resources += [{"mode":"managed","type":"some_thing","name":"x","provider":"p","instances":[{"attributes":{"id":"i","api_key":"abcdefghijkl"}}]}]'; }
mutant new-secret-looking-attribute m_new_secret_attribute 'secret-looking attribute not on the reviewed allow-list: some_thing.api_key'

m_secret_holder_type() { state_edit "$1" '.resources += [{"mode":"managed","type":"random_password","name":"x","provider":"p","instances":[{"attributes":{"id":"none","result":"abcdefghijkl"}}]}]'; }
mutant resource-type-that-holds-a-secret m_secret_holder_type 'a type that exists to hold a secret'

m_new_secret_output() { state_edit "$1" '.outputs.db_password = {"value":"abcdefghijkl","type":"string","sensitive":true}'; }
mutant new-secret-looking-output m_new_secret_output 'secret-looking output not on the reviewed allow-list: output.db_password'

m_secret_manifest_in_state() { state_edit "$1" '.resources += [{"mode":"managed","type":"kubectl_manifest","name":"s","provider":"p","instances":[{"attributes":{"kind":"Secret","name":"cloudflare-api-token","namespace":"cert-manager"}}]}]'; }
mutant kubernetes-secret-in-state m_secret_manifest_in_state 'records a Kubernetes Secret that Terraform manages: cert-manager/cloudflare-api-token'

m_decrypted_data_in_state() { state_edit "$1" '.resources += [{"mode":"data","type":"sops_file","name":"cloudflare","provider":"p","instances":[{"attributes":{"id":"-","data":{"api_token":"zzzzzzzzzzzz"},"raw":"x"}}]}]'; }
mutant decrypted-token-file-in-state m_decrypted_data_in_state 'persists decrypted non-identifier keys of a data "sops_file": api_token'

# 5. No value of an ephemeral sops file in any state file, whatever the attribute is called.
m_token_in_live_state() { state_edit "$1" ".resources += [{\"mode\":\"managed\",\"type\":\"kubectl_manifest\",\"name\":\"x\",\"provider\":\"p\",\"instances\":[{\"attributes\":{\"kind\":\"ConfigMap\",\"yaml_body\":\"data: $TOKEN\"}}]}]"; }
mutant token-hidden-under-an-innocent-name m_token_in_live_state 'terraform.tfstate contains the value of "api_token"'

m_token_in_backup() { printf '{"stale":"%s"}\n' "$TOKEN" > "$1/state/terraform.tfstate.backup"; }
mutant token-in-the-backup m_token_in_backup 'terraform.tfstate.backup contains the value of "api_token"'

m_token_in_snapshot() { printf '{"stale":"%s"}\n' "$TOKEN" > "$1/state/terraform.tfstate.pre-something-20261204"; }
mutant token-in-a-snapshot m_token_in_snapshot 'terraform.tfstate.pre-something-20261204 contains the value of "api_token"'

# Controls: these must stay green.
c_second_access_token() { state_edit "$1" '.resources += [{"module":"module.cloudflare","mode":"managed","type":"cloudflare_zero_trust_access_service_token","name":"ssh","provider":"p","instances":[{"attributes":{"id":"t2","client_id":"c2","client_secret":"client-secret-ssh-0001"}}]}]'; }
control another-access-client-secret c_second_access_token

c_identifier_that_looks_secret() { state_edit "$1" '.resources += [{"mode":"managed","type":"some_thing","name":"x","provider":"p","instances":[{"attributes":{"id":"i","token_id":"abcdefghijkl","secret_ids":["abcdefghijkl"]}}]}]'; }
control identifiers-that-merely-look-secret c_identifier_that_looks_secret

c_short_secret_is_noted() { printf 'api_token: short\n' | seal "$1/repo/secrets/hosts/homelab/cloudflare.yaml"; }
control a-too-short-value-is-noted-not-searched c_short_secret_is_noted

# Visible skips: no state, and no age key, are never a silent pass.
fresh no-state
rm "$(state "$work")"
changed no-state
run_contract "$work" STRICT=0
[ "$status" -eq 0 ] || fail "with no state the contract should skip, not fail: $out"
printf '%s\n' "$out" | grep -q '^SKIP: no terraform.tfstate' || fail "with no state the skip was not visible: $out"
run_contract "$work"
[ "$status" -ne 0 ] || fail "with no state and STRICT=1 the contract should fail"
killed=$((killed + 1))

fresh no-key
run_contract "$work" STRICT=0 SOPS_AGE_KEY_FILE=/nonexistent
[ "$status" -eq 0 ] || fail "without an age key the contract should skip, not fail: $out"
printf '%s\n' "$out" | grep -q '^SKIP: cannot decrypt' || fail "without an age key the skip was not visible: $out"
run_contract "$work" SOPS_AGE_KEY_FILE=/nonexistent
[ "$status" -ne 0 ] || fail "without an age key and STRICT=1 the contract should fail"
killed=$((killed + 1))

echo "PASS: terraform secrets contract mutation check ($killed mutants killed, $controls controls stayed green)"
