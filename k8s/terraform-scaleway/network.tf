locals {
  # The one definition of the node's private address, shared with NixOS (machines/scaleway reads
  # the same file): k3s's --node-ip/--advertise-address and Cilium's k8sServiceHost must be known
  # when the system is evaluated, before any IP exists, so the address is reserved, not leased.
  # 172.16.32.0/24 is clear of k3s's pods (10.42.0.0/16) and services (10.43.0.0/16).
  network = jsondecode(file("${path.module}/../../machines/scaleway/network.json"))
}

# The database has no public endpoint: it is reachable only on this private network, which the
# instance joins as a second NIC at the reserved node address.
resource "scaleway_vpc_private_network" "chatbot" {
  name   = "chatbot"
  region = var.region
  tags   = ["chatbot"]

  ipv4_subnet {
    subnet = local.network.private_subnet
  }
}

resource "scaleway_ipam_ip" "node" {
  address = local.network.node_address
  region  = var.region
  tags    = ["chatbot"]

  source {
    private_network_id = scaleway_vpc_private_network.chatbot.id
  }
}

resource "scaleway_instance_private_nic" "node" {
  server_id          = scaleway_instance_server.chatbot.id
  private_network_id = scaleway_vpc_private_network.chatbot.id
  ipam_ip_ids        = [scaleway_ipam_ip.node.id]
  tags               = ["chatbot"]
}

resource "scaleway_instance_ip" "chatbot" {
  type = "routed_ipv4"
  tags = ["chatbot"]
}

# The only firewall in front of the node: NixOS's is off because it breaks Cilium's datapath
# (roles/k3s). So the k3s API (6443), the kubelet and Hubble stay unreachable from outside; reach
# the API through ssh (k8s/terraform-scaleway/README.md).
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
