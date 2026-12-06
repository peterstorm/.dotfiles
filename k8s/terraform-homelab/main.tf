terraform {
  # Ephemeral resources (the API token below) need 1.10.
  required_version = ">= 1.10"

  required_providers {
    helm = {
      source  = "hashicorp/helm"
      version = ">= 2.12"
    }
    kubectl = {
      source  = "alekc/kubectl"
      version = ">= 2.0.2"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = ">= 5.0"
    }
    time = {
      source  = "hashicorp/time"
      version = ">= 0.9"
    }
    sops = {
      source  = "carlpett/sops"
      version = ">= 1.3.0" # ephemeral "sops_file"
    }
  }
}

provider "helm" {
  kubernetes = {
    config_path = "/etc/rancher/k3s/k3s.yaml"
  }
}

provider "kubectl" {
  config_path = "/etc/rancher/k3s/k3s.yaml"
}

provider "sops" {}

# A secret is read ephemerally, so it reaches a provider's configuration and nothing else: not the
# plan, not the state. Terraform persists every data-source result, and `sensitive` only masks CLI
# output. The Cloudflare API token is the one secret Terraform itself needs, which is why it is the
# only key in its file.
ephemeral "sops_file" "cloudflare" {
  source_file = "../../secrets/hosts/homelab/cloudflare.yaml"
}

provider "cloudflare" {
  api_token = ephemeral.sops_file.cloudflare.data["api_token"]
}

# Identifiers only (zone and account ids): ordinary values, fine in state. Anything that is not an
# identifier belongs in the ephemeral file above; tests/terraform-secrets-contract.sh enforces both.
data "sops_file" "cloudflare_ids" {
  source_file = "../../secrets/hosts/homelab/cloudflare-ids.yaml"
}

module "cilium" {
  source = "./helm-cilium"
}

module "cilium_l2" {
  source = "./helm-cilium-l2"

  depends_on = [module.cilium]
}

module "argocd" {
  source = "./argocd"

  depends_on = [module.cilium_l2]
}

module "cert_manager" {
  source = "./helm-cert-manager"

  depends_on = [module.cilium_l2]
}

module "cert_manager_issuer" {
  source = "./cert-manager-issuer"

  depends_on = [module.cert_manager]
}

module "cloudflare" {
  source = "./cloudflare"

  cloudflare_zone_id          = data.sops_file.cloudflare_ids.data["zone_id"]
  cloudflare_dotslash_zone_id = data.sops_file.cloudflare_ids.data["dotslash_zone_id"]
  cloudflare_account_id       = data.sops_file.cloudflare_ids.data["account_id"]
  cloudflare_tunnel_id        = var.cloudflare_tunnel_id
}

module "applicationset" {
  source = "./applicationset"

  depends_on = [module.argocd]
}

# Service-token credentials for the vllm-tcp Access application. Read once with
# `terraform output -raw vllm_access_client_id` / `..._secret`, then store both
# in secrets/users/hansen142/cloudflare-access.yaml via sops.
output "vllm_access_client_id" {
  value     = module.cloudflare.vllm_access_client_id
  sensitive = true
}

output "vllm_access_client_secret" {
  value     = module.cloudflare.vllm_access_client_secret
  sensitive = true
}

# The ssh-<host> Access applications' tokens, keyed by host name (desktop,
# homelab): each has its own token. Store as ssh_<host>_client_id /
# ssh_<host>_client_secret in the same sops file.
output "ssh_access_client_ids" {
  value     = module.cloudflare.ssh_access_client_ids
  sensitive = true
}

output "ssh_access_client_secrets" {
  value     = module.cloudflare.ssh_access_client_secrets
  sensitive = true
}
