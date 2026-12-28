locals {
  # The node's own key list, not the one the other hosts share (the file says why). They reach root on
  # the bootstrap image only, so that nixos-anywhere can log in; NixOS then owns authorized_keys.
  authorized_keys = [
    for line in split("\n", file("${path.module}/../../machines/scaleway/authorized_keys.txt")) : trimspace(line)
    if trimspace(line) != "" && !startswith(trimspace(line), "#")
  ]
}

# Scaleway's image writes root's authorized_keys itself at boot, from the project's keys: a file that
# cloud-init puts there is lost. So the keys are registered with the project, before the server exists.
resource "scaleway_iam_ssh_key" "operator" {
  for_each   = { for key in local.authorized_keys : split(" ", key)[2] => key }
  name       = each.key
  public_key = each.value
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

  # The image fetches them on first boot.
  depends_on = [scaleway_iam_ssh_key.operator]

  lifecycle {
    # After install the instance runs NixOS from this flake: the bootstrap image is history, and
    # changing it must never replace the server. cloud_init: the first instance was made with one.
    ignore_changes = [image, cloud_init]
  }
}
