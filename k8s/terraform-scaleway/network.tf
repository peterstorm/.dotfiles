# The database has no public endpoint: it is reachable only on this private network, which the
# instance joins as a second NIC. IPAM hands out the addresses on both sides.
resource "scaleway_vpc_private_network" "chatbot" {
  name   = "chatbot"
  region = var.region
  tags   = ["chatbot"]
}

resource "scaleway_instance_ip" "chatbot" {
  type = "routed_ipv4"
  tags = ["chatbot"]
}

# Scaleway's own firewall, in front of the NixOS one (machines/scaleway): both drop everything but
# ssh and the web.
resource "scaleway_instance_security_group" "chatbot" {
  name                    = "chatbot"
  inbound_default_policy  = "drop"
  outbound_default_policy = "accept"
  stateful                = true

  dynamic "inbound_rule" {
    for_each = toset([22, 80, 443])
    content {
      action   = "accept"
      protocol = "TCP"
      port     = inbound_rule.value
    }
  }

  inbound_rule {
    action   = "accept"
    protocol = "ICMP"
  }
}
