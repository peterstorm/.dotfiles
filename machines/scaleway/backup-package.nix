# scripts/pg-offsite-backup.sh with its tools; shared by ./backup.nix and tests/scaleway-backup-check.nix.
{ pkgs }:
pkgs.writeShellApplication {
  name = "pg-offsite-backup";
  # pg_dump must be at least the server's major version (database.tf: PostgreSQL-16).
  runtimeInputs = [ pkgs.postgresql_16 pkgs.age pkgs.curl pkgs.coreutils ];
  text = builtins.readFile ../../scripts/pg-offsite-backup.sh;
}
