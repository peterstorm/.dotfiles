# The domain the chatbot sends email from: lead notifications, the links that confirm privacy requests and new
# passwords, and alerts. Scaleway Transactional Email exists in Paris only, so the emails stay in France.
# The DNS records it needs are `terraform output email_domain`; the zone is at Cloudflare, so they are made by hand.
resource "scaleway_tem_domain" "chatbot" {
  name   = "dotslash.dev"
  region = "fr-par"

  # Applying this accepts Scaleway's terms for Transactional Email.
  accept_tos = true

  lifecycle {
    # A new one has another DKIM key: no email goes out until its record is in DNS and checked.
    prevent_destroy = true
  }
}
