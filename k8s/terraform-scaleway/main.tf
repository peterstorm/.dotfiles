terraform {
  # Write-only attributes (password_wo) need 1.11; ephemeral resources need 1.10.
  required_version = ">= 1.11"

  required_providers {
    scaleway = {
      source  = "scaleway/scaleway"
      version = ">= 2.95.0" # password_wo on scaleway_rdb_instance and scaleway_rdb_user
    }
    sops = {
      source  = "carlpett/sops"
      version = ">= 1.3.0" # ephemeral "sops_file"
    }
  }
}

provider "sops" {}

# Every secret here is read ephemerally, so it reaches a provider's configuration or a write-only
# attribute and nothing else: not the plan, not the state (tests/terraform-secrets-contract.sh,
# TF_DIR=k8s/terraform-scaleway). scw.yaml is the project-scoped API key and the project it was
# checked against, sealed together by scripts/seal-scaleway-key.sh.
ephemeral "sops_file" "scw" {
  source_file = "../../secrets/hosts/scaleway/scw.yaml"
}

# The managed database's admin password: operator only, never on the node.
ephemeral "sops_file" "postgres_admin" {
  source_file = "../../secrets/hosts/scaleway/postgres-admin.yaml"
}

# The chatbot's database password: the node reads the same file through sops-nix.
ephemeral "sops_file" "postgres" {
  source_file = "../../secrets/hosts/scaleway/postgres.yaml"
}

provider "scaleway" {
  access_key = ephemeral.sops_file.scw.data["access_key"]
  secret_key = ephemeral.sops_file.scw.data["secret_key"]
  project_id = ephemeral.sops_file.scw.data["project_id"]
  region     = var.region
  zone       = var.zone
}
