locals {
  # The same keys every NixOS host trusts. They reach root on the bootstrap image only, so that
  # nixos-anywhere can log in; NixOS then owns authorized_keys (machines/scaleway).
  authorized_keys = [
    for line in split("\n", file("${path.module}/../../authorized_keys.txt")) : trimspace(line)
    if trimspace(line) != "" && !startswith(trimspace(line), "#")
  ]
}

resource "scaleway_instance_server" "chatbot" {
  name              = "scaleway"
  type              = var.server_type
  image             = var.bootstrap_image
  ip_ids            = [scaleway_instance_ip.chatbot.id]
  security_group_id = scaleway_instance_security_group.chatbot.id
  tags              = ["chatbot", "nixos"]

  root_volume {
    volume_type = "sbs_volume"
    size_in_gb  = var.root_volume_gb
    # The volume is the node's disk, Redis's AOF included: deleting the server must not delete it.
    delete_on_termination = false
  }

  private_network {
    pn_id = scaleway_vpc_private_network.chatbot.id
  }

  cloud_init = <<-EOT
    #cloud-config
    disable_root: false
    write_files:
      - path: /root/.ssh/authorized_keys
        permissions: "0600"
        content: |
          ${indent(6, join("\n", local.authorized_keys))}
  EOT

  lifecycle {
    # After install the instance runs NixOS from this flake: the bootstrap image and its
    # cloud-init are history, and changing either must never replace the server.
    ignore_changes = [image, cloud_init]
  }
}
