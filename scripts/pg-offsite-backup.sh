# Dump the chatbot's database, encrypted to the operators, into the bucket in another region.
# Run nightly by machines/scaleway/backup.nix, which wraps it (writeShellApplication: bash, set -euo
# pipefail, tools on PATH). Exercised end to end by tests/scaleway-backup-check.nix.
#
# Environment: BACKUP_URL (bucket endpoint, no trailing slash), BACKUP_REGION, BACKUP_RECIPIENTS (age
# public keys, space separated), PGUSER, PGDATABASE, PGSSLMODE. Secrets are files in
# CREDENTIALS_DIRECTORY (systemd LoadCredential): db_host, db_port, db_ca, db_password,
# s3_access_key, s3_secret_key.
#
# The dump is encrypted as it is written, so no plaintext copy touches the disk, and it is uploaded only
# after the whole pipeline succeeded: a failed pg_dump never leaves a truncated object that looks like a
# backup. Every run writes a new object, so rerunning is safe.
cred() { cat "$CREDENTIALS_DIRECTORY/$1"; }

PGHOST=$(cred db_host)
PGPORT=$(cred db_port)
PGPASSWORD=$(cred db_password)
PGSSLROOTCERT=$CREDENTIALS_DIRECTORY/db_ca
export PGHOST PGPORT PGPASSWORD PGSSLROOTCERT

recipients=()
for r in $BACKUP_RECIPIENTS; do recipients+=(-r "$r"); done
[ "${#recipients[@]}" -gt 0 ] || { echo "no age recipients: refusing to write a dump nobody can read" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
name="$PGDATABASE-$(date -u +%Y%m%dT%H%M%SZ).dump.age"

pg_dump --format=custom | age "${recipients[@]}" -o "$work/$name"

# The key goes to curl on stdin, never argv. One PUT: S3 allows 5 GB in a single request.
printf 'user = "%s:%s"\n' "$(cred s3_access_key)" "$(cred s3_secret_key)" \
  | curl -sS --fail-with-body --max-time 1800 -K - \
      --aws-sigv4 "aws:amz:$BACKUP_REGION:s3" \
      -T "$work/$name" "$BACKUP_URL/$name"
echo "uploaded $name ($(stat -c %s "$work/$name") bytes)"
