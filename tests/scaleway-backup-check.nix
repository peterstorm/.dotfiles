# The node's off-region database dump, end to end: scripts/pg-offsite-backup.sh (the package the node
# runs) against a TLS-only PostgreSQL and an S3 server with signed requests. The uploaded object must be
# age ciphertext that decrypts with the operator's key, and restores the rows with the README's command: as
# `chatbot`, no admin, into a database whose extension `admin` made. A wrong CA, a dump that
# fails half-way or a rejected upload must fail the run, and the first two must upload nothing.
# Build: nix build .#checks.x86_64-linux.scaleway-backup
{ pkgs }:
let
  package = import ../machines/scaleway/backup-package.nix { inherit pkgs; };
  # Fixtures, generated in the sandbox: no real key or credential.
  fixtures = pkgs.runCommand "backup-fixtures" { nativeBuildInputs = [ pkgs.openssl pkgs.age ]; } ''
    mkdir -p $out/cred && cd $out
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=test-ca -keyout ca.key -out cred/db_ca
    openssl req -newkey rsa:2048 -nodes -subj /CN=db -keyout server.key -out server.csr
    openssl x509 -req -in server.csr -CA cred/db_ca -CAkey ca.key -CAcreateserial -days 3650 -out server.crt
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=other -keyout /dev/null -out other-ca
    age-keygen -o operator.txt
    age-keygen -y operator.txt > operator.pub
    printf 127.0.0.1 > cred/db_host
    printf 5432 > cred/db_port
    printf fixture-password > cred/db_password
    printf SCWFIXTURE > cred/s3_access_key
    printf fixture-secret > cred/s3_secret_key
  '';
in
pkgs.testers.runNixOSTest {
  name = "scaleway-backup";
  nodes.machine = {
    virtualisation.memorySize = 1024;
    environment.systemPackages = [ package pkgs.age pkgs.rclone ];
    systemd.tmpfiles.rules = [ "d /srv/s3/bucket 0755 root root" ];
    services.postgresql = {
      enable = true;
      package = pkgs.postgresql_16;
      enableTCPIP = true;
      settings = {
        ssl = true;
        ssl_cert_file = "/run/pg-tls/server.crt";
        ssl_key_file = "/run/pg-tls/server.key";
      };
      authentication = pkgs.lib.mkForce ''
        local all all peer
        hostssl all chatbot 127.0.0.1/32 scram-sha-256
      '';
    };
    systemd.services.postgresql.serviceConfig.ExecStartPre = pkgs.lib.mkBefore [
      "+${pkgs.writeShellScript "pg-tls" ''
        ${pkgs.coreutils}/bin/install -d -o postgres /run/pg-tls
        ${pkgs.coreutils}/bin/install -o postgres -m 600 ${fixtures}/server.crt ${fixtures}/server.key /run/pg-tls/
      ''}"
    ];
    systemd.services.s3 = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig.ExecStart =
        "${pkgs.rclone}/bin/rclone serve s3 /srv/s3 --addr 127.0.0.1:9000 --auth-key SCWFIXTURE,fixture-secret";
    };
  };
  testScript = ''
    machine.wait_for_unit("postgresql.target")
    machine.wait_for_open_port(5432)
    machine.wait_for_open_port(9000)
    psql = "sudo -u postgres psql -v ON_ERROR_STOP=1 "
    machine.succeed(
        psql + "-c \"create role chatbot login password 'fixture-password'\" -c 'create database chatbot owner chatbot'",
        psql + "chatbot -c 'create extension pg_trgm' -c 'set role chatbot' -c 'create table leads(id int, note text)' -c \"insert into leads values (1, 'plaintext-marker')\"",
        "cp -r ${fixtures}/cred /root/cred",
    )
    run = (
        "CREDENTIALS_DIRECTORY=/root/cred BACKUP_URL=http://127.0.0.1:9000/bucket BACKUP_REGION=fr-par "
        "BACKUP_RECIPIENTS=\"$(cat ${fixtures}/operator.pub)\" PGUSER=chatbot PGDATABASE=chatbot PGSSLMODE=verify-ca "
        "${package}/bin/pg-offsite-backup 2>&1"
    )

    with subtest("a run uploads one encrypted dump that restores"):
        print(machine.succeed(run))
        assert machine.succeed("ls /srv/s3/bucket | wc -l").strip() == "1"
        machine.succeed("head -c 21 /srv/s3/bucket/*.dump.age | grep -q age-encryption.org")
        machine.fail("grep -q plaintext-marker /srv/s3/bucket/*.dump.age")
        machine.succeed(
            "age -d -i ${fixtures}/operator.txt /srv/s3/bucket/*.dump.age > /tmp/dump",
            psql + "-c 'create database restored' -c 'grant all on database restored to chatbot'",
            psql + "restored -c 'create extension pg_trgm' -c 'grant usage, create on schema public to chatbot'",
            "PGPASSWORD=fixture-password pg_restore --exit-on-error --no-owner --no-acl --no-comments "
            "-d 'host=127.0.0.1 user=chatbot dbname=restored' /tmp/dump",
        )
        assert machine.succeed(psql + "-tA restored -c 'select note from leads'").strip() == "plaintext-marker"
        machine.succeed("rm /srv/s3/bucket/*; ! ls -d /tmp/tmp.*")

    with subtest("a server the CA did not sign is refused"):
        machine.succeed("cp ${fixtures}/other-ca /root/cred/db_ca")
        print(machine.fail(run))
        machine.succeed("cp ${fixtures}/cred/db_ca /root/cred/db_ca")

    with subtest("a failed dump uploads nothing"):
        machine.succeed(psql + "chatbot -c 'create table secret(id int)'")  # owned by postgres
        print(machine.fail(run))
        machine.succeed(psql + "chatbot -c 'drop table secret'")
        assert machine.succeed("ls /srv/s3/bucket | wc -l").strip() == "0"

    with subtest("a rejected upload fails the run"):
        machine.succeed("printf wrong > /root/cred/s3_secret_key")
        print(machine.fail(run))
  '';
}
