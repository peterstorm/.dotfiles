# Managed PostgreSQL 16: Scaleway runs the daily snapshots, which ADR-0012 in the chatbot repo lists
# as the cost of self-hosting. Private network only, encrypted at rest. Passwords are write-only: they are
# sent to the API and never written to the plan or the state.
resource "scaleway_rdb_instance" "chatbot" {
  name          = "chatbot"
  region        = var.region
  node_type     = var.db_node_type
  engine        = "PostgreSQL-16"
  is_ha_cluster = false
  tags          = ["chatbot"]

  volume_type       = "sbs_5k"
  volume_size_in_gb = var.db_volume_gb

  encryption_at_rest = true

  disable_backup            = false
  backup_schedule_frequency = 24 # hours
  backup_schedule_retention = 14 # days
  # On block storage these are snapshots, and Scaleway keeps snapshots in the instance's own region
  # (backup_same_region only moves the logical backups of local-storage instances). The copy in
  # another region is backup.tf.

  user_name           = "admin"
  password_wo         = ephemeral.sops_file.postgres_admin.data["admin_password"]
  password_wo_version = var.postgres_admin_password_version

  # No load_balancer block: without one the instance has no public endpoint.
  private_network {
    pn_id       = scaleway_vpc_private_network.chatbot.id
    enable_ipam = true
  }

  # Every tenant's data: a destroy, or a change that replaces the instance (user_name, is_ha_cluster,
  # region), must fail the plan. Remove this deliberately to mean it.
  lifecycle {
    prevent_destroy = true
  }
}

resource "scaleway_rdb_database" "chatbot" {
  instance_id = scaleway_rdb_instance.chatbot.id
  name        = "chatbot"

  lifecycle {
    prevent_destroy = true
  }
}

# The application's own login: not an admin, privileges on its database only.
resource "scaleway_rdb_user" "chatbot" {
  instance_id         = scaleway_rdb_instance.chatbot.id
  name                = "chatbot"
  password_wo         = ephemeral.sops_file.postgres.data["chatbot_password"]
  password_wo_version = var.postgres_chatbot_password_version
  is_admin            = false
}

resource "scaleway_rdb_privilege" "chatbot" {
  instance_id   = scaleway_rdb_instance.chatbot.id
  user_name     = scaleway_rdb_user.chatbot.name
  database_name = scaleway_rdb_database.chatbot.name
  permission    = "all"
}
