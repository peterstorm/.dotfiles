terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = ">= 5.0"
    }
  }
}

variable "cloudflare_zone_id" {
  type = string
}

variable "cloudflare_dotslash_zone_id" {
  type = string
}

variable "cloudflare_tunnel_id" {
  type = string
}

variable "cloudflare_account_id" {
  type = string
}

# echo-server via Cloudflare tunnel (external access)
resource "cloudflare_dns_record" "echo_server" {
  zone_id = var.cloudflare_zone_id
  name    = "echo-server"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

# SemIf browser demo via Cloudflare tunnel (external access)
resource "cloudflare_dns_record" "semif" {
  zone_id = var.cloudflare_zone_id
  name    = "semif"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

# Obsidian vault MCP server via Cloudflare tunnel (external HTTPS endpoint for
# Gemini and other remote MCP clients; application-layer OAuth 2.1 + PKCE and
# static Bearer auth gate every /mcp call, and the daemon binds 127.0.0.1 only).
resource "cloudflare_dns_record" "notes_mcp" {
  zone_id = var.cloudflare_zone_id
  name    = "notes-mcp"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

# dotslash.dev via Cloudflare tunnel (external access)
resource "cloudflare_dns_record" "dotslash_dev" {
  zone_id = var.cloudflare_dotslash_zone_id
  name    = "@"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

resource "cloudflare_dns_record" "dotslash_dev_www" {
  zone_id = var.cloudflare_dotslash_zone_id
  name    = "www"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

# The chatbot on the Scaleway node (k8s/terraform-scaleway, output server_ip). Not proxied: the node gets
# its own certificate from Let's Encrypt, and the chatbot trusts one proxy, its own ingress, to say who the visitor is.
resource "cloudflare_dns_record" "dotslash_dev_chat" {
  zone_id = var.cloudflare_dotslash_zone_id
  name    = "chat"
  content = "51.15.46.88"
  type    = "A"
  proxied = false
  ttl     = 300
}

# What other mail servers should do with mail that claims to be from dotslash.dev but is not.
# p=none only asks for reports. Tighten to quarantine once DKIM is set up and the reports show
# that our own mail passes.
resource "cloudflare_dns_record" "dotslash_dev_dmarc" {
  zone_id = var.cloudflare_dotslash_zone_id
  name    = "_dmarc"
  content = "\"v=DMARC1; p=none; rua=mailto:hello@dotslash.dev\""
  type    = "TXT"
  ttl     = 1
}

# http:// is answered with a redirect to https://, and TLS 1.0 and 1.1 are refused.
resource "cloudflare_zone_setting" "dotslash_dev" {
  for_each = {
    always_use_https = "on"
    min_tls_version  = "1.2"
  }

  zone_id    = var.cloudflare_dotslash_zone_id
  setting_id = each.key
  value      = each.value
}

# AI crawlers may read dotslash.dev: no blocking, and no Cloudflare text in front of the robots.txt
# the site serves itself. The per-purpose settings (ai_training, ai_search, ai_user) are newer than
# provider 5.16, so they were set to "disabled" (= allow) through the API on 2026-12-26. With
# ai_training at "disallow", Cloudflare answered GPTBot and ClaudeBot with 403.
resource "cloudflare_bot_management" "dotslash_dev" {
  zone_id               = var.cloudflare_dotslash_zone_id
  ai_bots_protection    = "disabled"
  is_robots_txt_managed = false
}

# Services on Cilium ingress LB IP (LAN only, not proxied)
locals {
  lan_services = [
    "argocd",
    "grafana",
    "sonarr",
    "radarr",
    "prowlarr",
    "overseerr",
    "transmission",
    "artex",
    "chat-looks",
  ]
}

resource "cloudflare_dns_record" "lan" {
  for_each = toset(local.lan_services)

  zone_id = var.cloudflare_zone_id
  name    = each.key
  content = "192.168.0.242"
  type    = "A"
  proxied = false
  ttl     = 1
}

# Services on `desktop` (the AI workstation, 192.168.0.80).
#
# These are deliberately unproxied A records pointing at RFC1918 space, which
# makes them unreachable from the public internet — an address nobody can route
# to needs no Access policy to protect it. They resolve for everyone but only
# *work* for clients that can route 192.168.0.0/24: LAN hosts directly, and
# WARP-enrolled devices via the private network route below.
#
# This replaces the previous proxied tunnel CNAME for vllm-stats, which exposed
# the heatmap to the whole internet (the tunnel is transport, not authorization
# — there is no Access application on this zone). The old comment about error
# 81054 applied to having an A record *alongside* the CNAME; with the CNAME gone
# the conflict does too.
locals {
  desktop_services = [
    "vllm",       # OpenAI-compatible inference API, :8000
    "vllm-stats", # heatmap + raw stats.csv, :8090
  ]
}

resource "cloudflare_dns_record" "desktop" {
  for_each = toset(local.desktop_services)

  zone_id = var.cloudflare_zone_id
  name    = each.key
  content = "192.168.0.80"
  type    = "A"
  proxied = false
  ttl     = 1
}

# Private network route: teaches Cloudflare that 192.168.0.0/24 lives behind
# this tunnel, so WARP-enrolled devices can reach LAN IPs directly. Without it
# `warp-routing.enabled` in the cloudflared configmap is inert — that flag only
# says the tunnel is *willing* to carry WARP traffic, not where the LAN is.
#
# This previously existed only as hand-made state in the Zero Trust dashboard;
# declaring it here ends that drift. /24 rather than a /32 so the Cilium ingress
# (.242) and Plex (.241) are reachable the same way.
resource "cloudflare_zero_trust_tunnel_cloudflared_route" "homelab_lan" {
  account_id = var.cloudflare_account_id
  tunnel_id  = var.cloudflare_tunnel_id
  network    = "192.168.0.0/24"
  comment    = "Homelab LAN — WARP private network access"
}

# ---------------------------------------------------------------------------
# vllm-tcp: Access-gated TCP path to the inference API.
#
# The vllm/vllm-stats A records above only work for clients that can route
# 192.168.0.0/24 — LAN hosts, and WARP-enrolled devices via the private network
# route. That excludes any machine running a full-tunnel corporate VPN that
# claims the same prefix, and any machine where the user lacks the admin rights
# the WARP client needs to install. This hostname is the way in for those: a
# proxied tunnel CNAME carrying raw TCP, reached with `cloudflared access tcp`,
# which is a plain userspace process needing no privilege at all.
#
# The Access application is what makes it safe, and is not optional. A tcp://
# ingress on a proxied hostname with no Access policy is an unauthenticated
# inference endpoint published to the internet — the tunnel is transport, not
# authorization. The policy is non_identity/service-token so a headless port
# forward can authenticate without a browser SSO round trip.
# ---------------------------------------------------------------------------
resource "cloudflare_dns_record" "vllm_tcp" {
  zone_id = var.cloudflare_zone_id
  name    = "vllm-tcp"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

resource "cloudflare_zero_trust_access_service_token" "vllm_tcp" {
  account_id = var.cloudflare_account_id
  name       = "vllm-tcp-client"
  duration   = "8760h" # 1 year; rotate by tainting this resource
}

resource "cloudflare_zero_trust_access_policy" "vllm_tcp" {
  account_id = var.cloudflare_account_id
  name       = "vllm-tcp service token"

  # non_identity: authenticate with a service token alone, no IdP round trip.
  decision = "non_identity"

  include = [{
    service_token = {
      token_id = cloudflare_zero_trust_access_service_token.vllm_tcp.id
    }
  }]
}

resource "cloudflare_zero_trust_access_application" "vllm_tcp" {
  account_id       = var.cloudflare_account_id
  name             = "vLLM inference (TCP)"
  domain           = "vllm-tcp.peterstorm.io"
  type             = "self_hosted"
  session_duration = "24h"

  policies = [{
    id         = cloudflare_zero_trust_access_policy.vllm_tcp.id
    precedence = 1
  }]
}

# Read once with `terraform output -raw vllm_access_client_id` (and _secret),
# then put both into secrets/users/hansen142/cloudflare-access.yaml via sops.
# They live in terraform state, so treat that state file as sensitive.
output "vllm_access_client_id" {
  value     = cloudflare_zero_trust_access_service_token.vllm_tcp.client_id
  sensitive = true
}

output "vllm_access_client_secret" {
  value     = cloudflare_zero_trust_access_service_token.vllm_tcp.client_secret
  sensitive = true
}

# ---------------------------------------------------------------------------
# ssh-<host>: Access-gated SSH paths to the LAN hosts, same transport as
# vllm-tcp.
#
# Lets a machine that cannot route 192.168.0.0/24 (the corporate Mac behind
# full-tunnel Cisco) run `ssh desktop` — which is what scripts/inference/
# switch-primary.sh, and so pi's /switch, does off-host — and `ssh homelab`,
# the k3s node where terraform state and kubectl live. Reached with
# `cloudflared access ssh` as an ssh ProxyCommand; see the darwin role.
#
# Every host gets its OWN service token, never one shared with vllm-tcp or with
# another host: shell access is a bigger prize than an inference endpoint, a
# leaked or rotated token must open exactly one door, and each can be revoked
# alone. The Access application is not optional either — an ssh:// ingress with
# no policy publishes sshd to the internet. sshd itself stays the second layer:
# roles/ssh sets PasswordAuthentication = false, so a stolen service token still
# needs a private key to get a shell.
#
# Adding a host: add its name here AND an `ssh-<name>` ingress to the cloudflared
# config (argocd-homelab/cloudflared/config.yaml). The contract test
# tests/cloudflared-tcp-access-contract.sh fails if only one side exists.
# ---------------------------------------------------------------------------
locals {
  ssh_hosts = toset(["desktop", "homelab"])
}

resource "cloudflare_dns_record" "ssh" {
  for_each = local.ssh_hosts

  zone_id = var.cloudflare_zone_id
  name    = "ssh-${each.key}"
  content = "${var.cloudflare_tunnel_id}.cfargotunnel.com"
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

resource "cloudflare_zero_trust_access_service_token" "ssh" {
  for_each = local.ssh_hosts

  account_id = var.cloudflare_account_id
  name       = "ssh-${each.key}-client"
  duration   = "8760h" # 1 year; rotate by tainting this resource
}

resource "cloudflare_zero_trust_access_policy" "ssh" {
  for_each = local.ssh_hosts

  account_id = var.cloudflare_account_id
  name       = "ssh-${each.key} service token"
  decision   = "non_identity"

  include = [{
    service_token = {
      token_id = cloudflare_zero_trust_access_service_token.ssh[each.key].id
    }
  }]
}

resource "cloudflare_zero_trust_access_application" "ssh" {
  for_each = local.ssh_hosts

  account_id       = var.cloudflare_account_id
  name             = "${each.key} SSH"
  domain           = "ssh-${each.key}.peterstorm.io"
  type             = "self_hosted"
  session_duration = "24h"

  policies = [{
    id         = cloudflare_zero_trust_access_policy.ssh[each.key].id
    precedence = 1
  }]
}

# Read once, by host, with
#   terraform output -json ssh_access_client_ids
#   terraform output -json ssh_access_client_secrets
# then put each into secrets/users/hansen142/cloudflare-access.yaml as
# ssh_<host>_client_id / ssh_<host>_client_secret via sops. They live in
# terraform state, so treat that state file as sensitive.
output "ssh_access_client_ids" {
  value     = { for host, token in cloudflare_zero_trust_access_service_token.ssh : host => token.client_id }
  sensitive = true
}

output "ssh_access_client_secrets" {
  value     = { for host, token in cloudflare_zero_trust_access_service_token.ssh : host => token.client_secret }
  sensitive = true
}

# Plex on dedicated LB IP (not proxied)
resource "cloudflare_dns_record" "plex" {
  zone_id = var.cloudflare_zone_id
  name    = "plex"
  content = "192.168.0.241"
  type    = "A"
  proxied = false
  ttl     = 1
}
