#!/bin/sh
# Contract: no secret value enters Terraform state.
#
# On 2026-12-04 a `grep -ri dotslash` printed the Cloudflare API token out of terraform.tfstate. Two
# independent paths had put it there (a data "sops_file" over the token file, and a Kubernetes Secret
# built by Terraform), and `sensitive = true` only masks CLI output: state is plaintext JSON. The
# plan is docs/plans/2026-12-04-terraform-state-secrets.md; this test keeps the leak from coming back.
#
# Static checks (the .tf files, and the key NAMES of the sops files, which are plaintext by design):
#   1. Terraform reads a sops file non-ephemerally only if every key in it is an identifier (*_id).
#   2. Terraform never declares a Kubernetes Secret: secrets reach the cluster through ksops.
#   3. Terraform >= 1.10 and the sops provider >= 1.3.0 are required, in the constraints and in the
#      lock file, so "ephemeral is available" is a constraint and not a hope.
# State checks (skipped, visibly, when there is no state: it is untracked and lives only on the host
# that runs terraform; point TF_STATE_DIR at it from anywhere else):
#   4. In the live state, secret-looking attributes, outputs and resource types are a closed, reviewed
#      allow-list (the Cloudflare Access client secrets: Cloudflare generates them, so Terraform has
#      to record them). A new one fails. A managed Kubernetes Secret, or the decrypted contents of a
#      data "sops_file" that are not identifiers, fail too.
#   5. No value read from an ephemeral sops file appears in ANY terraform.tfstate* file, backups
#      included. This one needs the age key and is skipped, visibly, without it.
#
# Every violation is reported (not just the first), as names and paths: never a value.
#
# Environment: ROOT (the repository), TF_STATE_DIR (default k8s/terraform-homelab), STRICT=1 (a
# skipped check fails: use it when you mean "verified"). Needs jq; sops for check 5.
# shellcheck disable=SC2016 # literal HCL and jq text, not expansions
set -eu

ROOT="${ROOT:-$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)}"
TF_DIR="$ROOT/k8s/terraform-homelab"
STATE_DIR="${TF_STATE_DIR:-$TF_DIR}"
STRICT="${STRICT:-0}"

MIN_TERRAFORM=1.10
MIN_SOPS_PROVIDER=1.3.0
# <resource type>.<attribute path, list indexes dropped>. The one residual in the plan (finding 3).
ALLOWED_STATE_SECRETS='cloudflare_zero_trust_access_service_token.client_secret'
ALLOWED_OUTPUT_SECRETS='output.ssh_access_client_secrets output.vllm_access_client_secret'

failures=0
skipped=0
tab="$(printf '\t')"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

bad() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

skip() {
  if [ "$STRICT" = 1 ]; then
    bad "$* (STRICT=1: a skipped check is a failure)"
    return 0
  fi
  echo "SKIP: $*"
  skipped=$((skipped + 1))
}

command -v jq >/dev/null 2>&1 || { echo "FAIL: this test needs jq" >&2; exit 1; }

# --- pure helpers: text in, facts out -----------------------------------------------------------

# The sops_file blocks of one .tf file, as "<data|ephemeral><TAB><name><TAB><source_file>".
sops_blocks() {
  awk '
    /^[[:space:]]*(data|ephemeral)[[:space:]]+"sops_file"[[:space:]]+"[^"]+"[[:space:]]*\{/ {
      kind = $1; name = $3; gsub(/"/, "", name); inblock = 1; next
    }
    inblock && /^[[:space:]]*source_file[[:space:]]*=/ {
      s = $0; sub(/^[^"]*"/, "", s); sub(/".*$/, "", s); print kind "\t" name "\t" s; next
    }
    inblock && /^[[:space:]]*\}/ { inblock = 0 }
  ' "$1"
}

# The top-level keys of a sops-encrypted YAML file. Key names are plaintext; the values are ENC[...].
key_names() {
  sed -n 's/^\([A-Za-z0-9_][A-Za-z0-9_.-]*\):.*/\1/p' "$1" | grep -vx sops || true
}

# The value of `required_version`, and of one provider's `version` in required_providers.
tf_constraint() {
  sed -n 's/^[[:space:]]*required_version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1
}
provider_constraint() { # FILE NAME
  awk -v n="$2" '
    $0 ~ ("^[[:space:]]*" n "[[:space:]]*=[[:space:]]*\\{") { inb = 1; next }
    inb && /^[[:space:]]*version[[:space:]]*=/ { s = $0; sub(/^[^"]*"/, "", s); sub(/".*$/, "", s); print s; exit }
    inb && /^[[:space:]]*\}/ { inb = 0 }
  ' "$1"
}
lock_version() { # FILE SOURCE
  awk -v src="$2" '
    $0 ~ ("^provider \"" src "\"") { inb = 1; next }
    inb && /^[[:space:]]*version[[:space:]]*=/ { s = $0; sub(/^[^"]*"/, "", s); sub(/".*$/, "", s); print s; exit }
    inb && /^\}/ { inb = 0 }
  ' "$1"
}

# The lowest version a constraint such as ">= 1.10, < 2" admits ("" when it names no lower bound).
lower_bound() {
  printf '%s' "$1" | tr ',' '\n' | sed -E 's/[[:space:]]//g' \
    | sed -nE 's/^(>=|>|~>|=)?([0-9]+(\.[0-9]+)*)$/\2/p' | sort -V | tail -n 1
}
at_least() { # HAVE NEED
  [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$2" ]
}

# The file a source_file points at, normalised; the .tf file's directory is its base.
resolve() { # SOURCE_FILE TF_FILE
  base="$(dirname -- "$2")"
  case "$1" in
    *'${path.module}'*) p="$(printf '%s' "$1" | sed "s#\${path.module}#$base#g")" ;;
    /*) p="$1" ;;
    *) p="$base/$1" ;;
  esac
  case "$p" in *'${'*) return 1 ;; esac
  d="$(CDPATH='' cd -- "$(dirname -- "$p")" 2>/dev/null && pwd)" || return 1
  printf '%s/%s\n' "$d" "$(basename -- "$p")"
}

# What a state file holds that matters here, as "<kind><TAB><subject><TAB><address>": secret-looking
# attributes (a name such as client_secret or api_token that is not an identifier), outputs, resource
# types that exist to hold a secret, managed Kubernetes Secrets, and the decrypted non-identifier
# keys of a data "sops_file". Values are never emitted.
STATE_FACTS='
  def secretish: test("secret|token|passw|private_key|api_key|credential|auth_key|bearer"; "i");
  def idlike: test("_ids?$"; "i");
  def holder: test("secret|passw|private_key|credential"; "i");
  def address: (if .module then .module + "." else "" end) + (if .mode == "data" then "data." else "" end) + .type + "." + .name;
  (
    .resources[]
    | . as $r | address as $addr
    | (
        ( select($r.mode == "managed" and ($r.type | holder)) | ["type", $r.type, $addr] ),
        ( .instances[]? | (.attributes // {}) as $a
          | (
              ( $a | paths(type == "string") as $p
                | select(getpath($p) | length > 0)
                | ($p | map(select(type == "string"))) as $names
                | select(($names | last) as $n | ($n | secretish) and (($n | idlike) | not))
                | ["secret", ($r.type + "." + ($names | join("."))), $addr] ),
              ( select($r.type == "kubectl_manifest" and $a.kind == "Secret")
                | ["manifest", (($a.namespace // "-") + "/" + ($a.name // "-")), $addr] ),
              ( select($r.type == "sops_file" and $r.mode == "data")
                | ($a.data // {} | keys | map(select(idlike | not))) as $keys
                | select($keys | length > 0) | ["sopsdata", ($keys | join(",")), $addr] )
            )
        )
      )
  ),
  ( (.outputs // {}) | to_entries[]
    | select((.key | secretish) and ((.key | idlike) | not))
    | select((.value.value | tostring | length) > 0)
    | ["output", ("output." + .key), "-"] )
  | @tsv
'

# --- static checks 1-3 --------------------------------------------------------------------------

tf_files="$(find "$TF_DIR" -name '*.tf' -not -path '*/.terraform/*' 2>/dev/null | sort)"
[ -n "$tf_files" ] || bad "no .tf files under k8s/terraform-homelab (is ROOT right?)"

blocks=0
ephemeral_files=""
for f in $tf_files; do
  sops_blocks "$f" > "$tmp/blocks"
  while IFS="$tab" read -r kind name src; do
    [ -n "$kind" ] || continue
    blocks=$((blocks + 1))
    if ! path="$(resolve "$src" "$f")"; then
      bad "$kind \"sops_file\" \"$name\" (${f#"$ROOT"/}): cannot resolve source_file \"$src\""
      continue
    fi
    rel="${path#"$ROOT"/}"
    if [ "$kind" = ephemeral ]; then
      ephemeral_files="$ephemeral_files$path
"
      continue
    fi
    if [ ! -f "$path" ]; then
      bad "data \"sops_file\" \"$name\" reads $rel, which does not exist"
      continue
    fi
    case "$path" in
      *.yaml | *.yml) ;;
      *) bad "data \"sops_file\" \"$name\" reads $rel: only YAML sops files can have their keys listed"; continue ;;
    esac
    secrets="$(key_names "$path" | grep -vE '_id$' | paste -sd' ' - || true)"
    if [ -n "$secrets" ]; then
      bad "data \"sops_file\" \"$name\" reads $rel non-ephemerally, but it holds non-identifier keys: $secrets (read secrets with ephemeral \"sops_file\": Terraform persists every data-source result)"
    fi
  done < "$tmp/blocks"
done
[ "$blocks" -gt 0 ] || bad "found no sops_file block in any .tf file: the parser or the config changed shape"

hits="$( { grep -rnE 'kind[[:space:]]*=[[:space:]]*"Secret"|resource[[:space:]]+"kubernetes_secret(_v1)?"' --include='*.tf' "$TF_DIR" 2>/dev/null || true
           grep -rnE '^[[:space:]]*kind:[[:space:]]*"?Secret"?[[:space:]]*$' --include='*.yaml' --include='*.yml' "$TF_DIR" 2>/dev/null || true; } \
         | grep -v '/\.terraform/' | cut -d: -f1,2 | sed "s#^$ROOT/##" | paste -sd' ' - || true)"
if [ -n "$hits" ]; then
  bad "Terraform declares a Kubernetes Secret (${hits}): secrets reach the cluster through ksops, never through Terraform state"
fi

main_tf="$TF_DIR/main.tf"
if [ ! -f "$main_tf" ]; then
  bad "k8s/terraform-homelab/main.tf is missing"
else
  tfc="$(tf_constraint "$main_tf")"
  lb="$(lower_bound "$tfc")"
  if [ -z "$lb" ] || ! at_least "$lb" "$MIN_TERRAFORM"; then
    bad "main.tf required_version \"${tfc:-<none>}\" admits Terraform below $MIN_TERRAFORM; ephemeral resources need $MIN_TERRAFORM+"
  fi
  sc="$(provider_constraint "$main_tf" sops)"
  lb="$(lower_bound "$sc")"
  if [ -z "$lb" ] || ! at_least "$lb" "$MIN_SOPS_PROVIDER"; then
    bad "main.tf constrains the sops provider to \"${sc:-<none>}\", which admits versions below $MIN_SOPS_PROVIDER, the first with ephemeral \"sops_file\""
  fi
fi
locked="$(lock_version "$TF_DIR/.terraform.lock.hcl" 'registry.terraform.io/carlpett/sops' 2>/dev/null || true)"
if [ -z "$locked" ] || ! at_least "$locked" "$MIN_SOPS_PROVIDER"; then
  bad ".terraform.lock.hcl pins the sops provider at \"${locked:-<none>}\", below $MIN_SOPS_PROVIDER"
fi

# --- state checks 4-5 ---------------------------------------------------------------------------

live="$STATE_DIR/terraform.tfstate"
states="$(find "$STATE_DIR" -maxdepth 1 -type f -name 'terraform.tfstate*' 2>/dev/null | sort)"

if [ ! -f "$live" ]; then
  skip "no terraform.tfstate in $STATE_DIR (state is untracked and lives on the host that runs terraform; set TF_STATE_DIR): checks 4 and 5 not run"
else
  # 4. the live state: closed allow-lists, no Secret, no decrypted non-identifier data.
  if ! jq -r "$STATE_FACTS" "$live" > "$tmp/facts" 2> "$tmp/jq.err"; then
    bad "cannot read $live as Terraform state: $(head -n 1 "$tmp/jq.err")"
  else
    printf '%s %s\n' "$ALLOWED_STATE_SECRETS" "$ALLOWED_OUTPUT_SECRETS" | tr ' ' '\n' > "$tmp/allowed"
    sort -u "$tmp/facts" > "$tmp/facts.u"
    while IFS="$tab" read -r kind subject addr; do
      [ -n "$kind" ] || continue
      case "$kind" in
        secret | output)
          what=attribute; [ "$kind" = output ] && what=output
          grep -qxF "$subject" "$tmp/allowed" \
            || bad "the live state holds a secret-looking $what not on the reviewed allow-list: $subject (at $addr)" ;;
        type)
          bad "the live state holds a $subject resource ($addr), a type that exists to hold a secret" ;;
        manifest)
          bad "the live state records a Kubernetes Secret that Terraform manages: $subject (at $addr)" ;;
        sopsdata)
          bad "the live state persists decrypted non-identifier keys of a data \"sops_file\": $subject (at $addr)" ;;
      esac
    done < "$tmp/facts.u"
  fi

  # 5. no value of an ephemeral sops file in any state file (backups too).
  if [ -z "$ephemeral_files" ]; then
    echo "NOTE: no ephemeral \"sops_file\" is declared, so there is no secret value to search state for"
  else
    printf '%s' "$ephemeral_files" | sort -u > "$tmp/ephemeral"
    while IFS= read -r file; do
      [ -n "$file" ] || continue
      rel="${file#"$ROOT"/}"
      if ! command -v sops >/dev/null 2>&1; then
        skip "sops is not installed, so the values in $rel were not searched for in state"
        continue
      fi
      for key in $(key_names "$file"); do
        if ! val="$(sops -d --extract "[\"$key\"]" "$file" 2>/dev/null)"; then
          skip "cannot decrypt \"$key\" of $rel here (no age key?): its value was not searched for in state"
          continue
        fi
        if [ "${#val}" -lt 8 ]; then
          echo "NOTE: \"$key\" of $rel is shorter than 8 characters, too short to search for without false hits"
          continue
        fi
        for s in $states; do
          if printf '%s\n' "$val" | jq -Rr 'select(length >= 8) | ., (@json | .[1:-1])' | grep -qF -f - -- "$s"; then
            bad "${s#"$ROOT"/} contains the value of \"$key\" from $rel: an ephemeral secret reached state (roll that secret, then delete this file)"
          fi
        done
        val=""
      done
    done < "$tmp/ephemeral"
  fi
fi

# --- verdict ------------------------------------------------------------------------------------

if [ "$failures" -gt 0 ]; then
  echo "FAILED: $failures violation(s)" >&2
  exit 1
fi
note=""
[ "$skipped" -eq 0 ] || note=", $skipped check(s) SKIPPED"
echo "PASS: terraform secrets contract ($blocks sops_file block(s)$note)"
