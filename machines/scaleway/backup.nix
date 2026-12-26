{ inputs, config, lib, pkgs, util, ... }:
# The database's copy outside Amsterdam: a nightly pg_dump, encrypted to the operators' age keys, to a
# bucket in another EU region (./backup.json, k8s/terraform-scaleway/backup.tf). The managed instance's
# own automated backups are snapshots that never leave its region.
#
# What a compromised node can do to old dumps is limited on purpose: it holds only the recipients'
# public keys, so it cannot read them, and its bucket key may only write (scripts/seal-scaleway-backup.sh
# refuses a key that can read or delete).
#
# The secret can only be sealed once `terraform apply` has given the database an address. Until then
# this module leaves the job out and every build warns; scripts/install-scaleway-node.sh refuses to
# install without it.
let
  backup = builtins.fromJSON (builtins.readFile ./backup.json);
  file = "backup.yaml";

  # The operators, from the one place that names them.
  sopsYaml = builtins.readFile ../../.sops.yaml;
  recipient = name:
    let m = builtins.match ".*- &${name} (age1[0-9a-z]+).*" sopsYaml;
    in if m == null then throw "no &${name} age recipient in .sops.yaml" else builtins.head m;

  # credential name -> its sops file and key
  credentials = {
    db_host = { inherit file; };
    db_port = { inherit file; };
    db_ca = { inherit file; };
    s3_access_key = { inherit file; };
    s3_secret_key = { inherit file; };
    db_password = { file = "postgres.yaml"; key = "chatbot_password"; };
  };
  secretName = name: "backup-${name}";
  inherit (config.dotfiles.offsiteBackup) sealed;
in
{
  imports = [ inputs.sops-nix.nixosModules.sops ];

  # An option, so that tests/scaleway-backup-wiring-contract.sh can check the job before the secret exists.
  options.dotfiles.offsiteBackup.sealed = lib.mkOption {
    type = lib.types.bool;
    default = builtins.pathExists (../../secrets/hosts/scaleway + "/${file}");
    internal = true;
    description = "Whether the job's secret is in the tree.";
  };

  config = lib.mkMerge [
    # Placed by scripts/install-scaleway-node.sh; roles/k3s hands the same identity to ksops.
    {
      sops.age.keyFile = "/var/lib/sops-nix/keys.txt";
      warnings = lib.optional (!sealed)
        "pg-offsite-backup left out: secrets/hosts/scaleway/${file} is not sealed, so the database has no copy outside its region (scripts/seal-scaleway-backup.sh, after terraform apply).";
    }

    (lib.mkIf sealed (lib.mkMerge [
      (util.sops.mkSecrets
        (lib.mapAttrsToList
          (name: s: util.sops.hostSecret (secretName name) s.file (s.key or name) { owner = null; group = null; })
          credentials)
        { inherit config; })
      {
        systemd.services.pg-offsite-backup = {
          description = "Encrypted dump of the chatbot database to another region";
          wants = [ "network-online.target" ];
          after = [ "network-online.target" ];
          environment = {
            BACKUP_URL = "https://${backup.bucket}.s3.${backup.region}.scw.cloud";
            BACKUP_REGION = backup.region;
            BACKUP_RECIPIENTS = "${recipient "peterstorm"} ${recipient "hansen142"}";
            PGUSER = "chatbot";
            PGDATABASE = "chatbot";
            # Not verify-full: the CA is this instance's own and signs no other server, so the name adds
            # nothing, and a certificate that does not carry the private address must not stop the dump.
            PGSSLMODE = "verify-ca";
          };
          serviceConfig = {
            Type = "oneshot";
            # A oneshot has no limit of its own: a dump that hangs would never count as failed, and would
            # hold up every later night. The upload alone may take 30 minutes.
            TimeoutStartSec = "2h";
            ExecStart = lib.getExe (import ./backup-package.nix { inherit pkgs; });
            LoadCredential = lib.mapAttrsToList
              (name: _: "${name}:${config.sops.secrets.${secretName name}.path}")
              credentials;
            DynamicUser = true;
            PrivateTmp = true;
            ProtectHome = true;
            NoNewPrivileges = true;
            CapabilityBoundingSet = "";
          };
        };
        systemd.timers.pg-offsite-backup = {
          wantedBy = [ "timers.target" ];
          timerConfig = {
            OnCalendar = "03:30";
            RandomizedDelaySec = "15m";
            Persistent = true; # a node that was off at 03:30 dumps when it is back
          };
        };
      }
    ]))
  ];
}
