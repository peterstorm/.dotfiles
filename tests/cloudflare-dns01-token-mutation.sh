#!/usr/bin/env bash
# Mutation check for the two Cloudflare DNS-01 token gates (scripts/check-cloudflare-dns01-token.sh
# and scripts/seal-cloudflare-dns01-token.sh).
#
# A contract that cannot fail proves nothing, and the first gate of this work failed open. Each
# mutant below reintroduces one way a gate can fail open or lie; the contract that owns the gate
# must go red for it. A mutant whose edit no longer applies (the script text moved) fails loudly
# instead of passing vacuously: update the sed here together with the script.
#
# Run it under both shells: `bash tests/cloudflare-dns01-token-mutation.sh` and with
# SH_UNDER_TEST=dash.
# shellcheck disable=SC2016 # the sed scripts quote the text of the scripts they mutate: literal `$`, not expansions
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK="$ROOT/scripts/check-cloudflare-dns01-token.sh"
SEAL="$ROOT/scripts/seal-cloudflare-dns01-token.sh"
CHECK_CONTRACT="$ROOT/tests/cloudflare-dns01-token-check-contract.sh"
SEAL_CONTRACT="$ROOT/tests/seal-cloudflare-dns01-token-contract.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

expected=$(sed -n 's/^expected=\([0-9][0-9]*\)$/\1/p' "$CHECK")
[ -n "$expected" ] || fail "cannot find the expected count in $CHECK"
killed=0

mutant() { # mutant check|seal NAME SED-ARGS... : the contract that owns the gate must go red
  kind=$1
  name=$2
  shift 2
  case $kind in
    check) source=$CHECK contract=$CHECK_CONTRACT override=CHECK_UNDER_TEST ;;
    seal) source=$SEAL contract=$SEAL_CONTRACT override=SEAL_UNDER_TEST ;;
    *) fail "unknown mutant kind $kind" ;;
  esac
  sed "$@" "$source" >"$tmp/$name.sh"
  cmp -s "$source" "$tmp/$name.sh" && fail "mutant $name did not apply: the script text moved, update this runner"
  if env "$override=$tmp/$name.sh" bash "$contract" >"$tmp/$name.out" 2>&1; then
    fail "mutant $name SURVIVED: $(basename "$contract") stayed green"
  fi
  killed=$((killed + 1))
}

# The checker. The first two are the original failure: counters lost in pipeline subshells.
mutant check A-counters-in-pipeline-subshells -e 's/^\( *\)\(ok\|denied\) /\1echo | \2 /'
mutant check B-the-same-without-the-miscount-guard -e 's/^\( *\)\(ok\|denied\) /\1echo | \2 /' \
  -e 's/if \[ "\$total" -ne "\$expected" \]; then/if false; then/'
mutant check C-any-status-is-a-refusal -e '/pass_check "refused: /s/401 | 403)/*)/'
mutant check D-a-404-is-a-refusal -e '/pass_check "refused: /s/401 | 403)/401 | 403 | 404)/'
mutant check E-a-400-is-a-refusal -e '/pass_check "refused: /s/401 | 403)/400 | 401 | 403)/'
mutant check F-probes-a-list-endpoint-with-a-read \
  -e 's#call -X POST "$API/accounts/$CF_ACCOUNT_ID/access/apps" --data ....#call "$API/accounts/$CF_ACCOUNT_ID/access/apps?per_page=1"#'
mutant check G-miscount-guard-deleted -e 's/if \[ "\$total" -ne "\$expected" \]; then/if false; then/'
mutant check H-an-ambiguous-create-is-silent -e '/UNCERTAIN: the TXT create/d'
mutant check I-a-probe-is-silently-removed -e '/^call "\$API\/accounts\/\$CF_ACCOUNT_ID\/tokens"$/d' \
  -e '/^denied "API token listing"$/d' -e "s/^expected=$expected\$/expected=$((expected - 1))/"
mutant check J-the-record-is-never-deleted -e '/call -X DELETE/d'

# The seal script.
mutant seal S1-seals-without-checking -e 's#sh "\$here/check-cloudflare-dns01-token.sh"#cat >/dev/null#'
mutant seal S2-ignores-the-checker-status -e 's/|| status=\$?$/|| status=0/'
mutant seal S3-clobbers-the-previous-file -e 's#>"\$new"#>"$sealed"#' -e 's#^mv "\$new" "\$sealed"$#true#'
mutant seal S4-leaves-the-new-file-on-failure -e '/^  rm -f "\$new"$/d'
mutant seal S5-ids-from-a-fixed-file -e 's#^ids=.*$#ids=secrets/hosts/homelab/cloudflare.yaml#'

printf 'PASS: cloudflare DNS-01 token mutation check (%s mutants killed)\n' "$killed"
