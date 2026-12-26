#!/usr/bin/env bash
# Contract between the parts of the nightly dump that no other test joins: the job as NixOS defines it
# (machines/scaleway/backup.nix), the script it runs, the secret seal-scaleway-backup.sh writes and the
# database's version. Nothing alerts when the dump fails, so a mistake here must show before the node runs.
# The job is evaluated as if its secret were sealed; tests/scaleway-backup-check.nix runs the script itself.
# shellcheck disable=SC2016 # the dollars in single quotes are nix's, jq's and grep's
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in nix jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH"; done
script=$ROOT/scripts/pg-offsite-backup.sh

job=$(nix eval --json "$ROOT#nixosConfigurations.scaleway" --apply 's:
  let
    c = (s.extendModules { modules = [ { dotfiles.offsiteBackup.sealed = true; } ]; }).config;
    job = c.systemd.services.pg-offsite-backup;
    named = p: n: builtins.substring 0 (builtins.stringLength p) n == p;
  in {
    inherit (job) environment;
    service = { inherit (job.serviceConfig) LoadCredential TimeoutStartSec; };
    timer = { inherit (c.systemd.timers.pg-offsite-backup) wantedBy timerConfig; };
    secrets = map (n: let x = c.sops.secrets.${n}; in { inherit (x) key path; file = baseNameOf x.sopsFile; })
      (builtins.filter (named "backup-") (builtins.attrNames c.sops.secrets));
  }')
get() { jq -r "$1" <<<"$job"; }

given=$(get '.service.LoadCredential[] | split(":")[0]' | sort)
read_by_script=$(grep -oE '\$\(cred [a-z0-9_]+\)|CREDENTIALS_DIRECTORY/[a-z0-9_]+' "$script" | sed -E 's/^\$\(cred |\)$|^CREDENTIALS_DIRECTORY\///g' | sort -u)
[ -n "$given" ] && [ "$given" = "$read_by_script" ] || fail "the job hands over [${given//$'\n'/ }], the script reads [${read_by_script//$'\n'/ }]"
[ "$(get '.service.LoadCredential[] | split(":")[1]' | sort)" = "$(get '.secrets[].path' | sort)" ] || fail "a credential is not one of the job's secrets"
sealed=$(sed -nE "s/.*jq -n '\{(s3_access_key.*)\}'.*/\1/p" "$ROOT/scripts/seal-scaleway-backup.sh" | tr ',' '\n' | sed -E 's/^ *([a-z0-9_]+):.*/\1/' | sort)
[ -n "$sealed" ] && [ "$(get '.secrets[] | select(.file == "backup.yaml").key' | sort)" = "$sealed" ] || fail "the job's keys of backup.yaml are not those the seal script writes: [${sealed//$'\n'/ }]"
[ "$(get '.secrets[] | select(.file != "backup.yaml") | "\(.file) \(.key)"')" = "postgres.yaml chatbot_password" ] || fail "the database password must come from postgres.yaml"

jq -e --slurpfile b "$ROOT/machines/scaleway/backup.json" '.environment
  | .BACKUP_URL == "https://\($b[0].bucket).s3.\($b[0].region).scw.cloud" and .BACKUP_REGION == $b[0].region
  and (.PGSSLMODE | IN("verify-ca", "verify-full")) and .PGUSER == "chatbot" and .PGDATABASE == "chatbot"' <<<"$job" >/dev/null || fail "the job's bucket or database"
operators=$(sed -nE 's/^ *- &(peterstorm|hansen142) (age1[0-9a-z]+).*/\2/p' "$ROOT/.sops.yaml" | sort)
[ "$(wc -w <<<"$operators")" -eq 2 ] && [ "$(get .environment.BACKUP_RECIPIENTS | tr ' ' '\n' | sort)" = "$operators" ] || fail "the dump must be encrypted to the two operators and nobody else"
jq -e '(.service.TimeoutStartSec | tostring | test("^[1-9]")) and .timer.wantedBy == ["timers.target"] and .timer.timerConfig.Persistent' <<<"$job" >/dev/null || fail "the job must run every night and give up when it hangs"

server=$(sed -nE 's/^ *engine *= *"PostgreSQL-([0-9]+)"$/\1/p' "$ROOT/k8s/terraform-scaleway/database.tf")
client=$(sed -nE 's/.*pkgs\.postgresql_([0-9]+).*/\1/p' "$ROOT/machines/scaleway/backup-package.nix")
[ -n "$server" ] && [ -n "$client" ] && [ "$client" -ge "$server" ] || fail "pg_dump ${client:-?} cannot dump PostgreSQL ${server:-?}"
echo "PASS: scaleway backup wiring contract"
