terraform {
  required_providers {
    kubectl = {
      source  = "alekc/kubectl"
      version = ">= 2.0.2"
    }
  }
}

# The DNS-01 credential is not Terraform's. It is a narrow Cloudflare token (DNS Edit + Zone Read on
# peterstorm.io only), sealed with ksops and delivered by the ArgoCD app `cert-manager`
# (k8s/argocd-homelab/cert-manager). Terraform only names the Secret, so its value can never reach
# the state.
resource "kubectl_manifest" "letsencrypt_prod" {
  yaml_body = yamlencode({
    apiVersion = "cert-manager.io/v1"
    kind       = "ClusterIssuer"
    metadata = {
      name = "letsencrypt-prod"
    }
    spec = {
      acme = {
        server = "https://acme-v02.api.letsencrypt.org/directory"
        email  = "peterstorm@gmail.com"
        privateKeySecretRef = {
          name = "letsencrypt-prod-account-key"
        }
        solvers = [{
          dns01 = {
            cloudflare = {
              apiTokenSecretRef = {
                name = "cloudflare-dns01-token"
                key  = "api-token"
              }
            }
          }
        }]
      }
    }
  })
}
