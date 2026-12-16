variable "project_id" {
  description = "UUID of the Scaleway project the API key in secrets/hosts/scaleway/scw.yaml is scoped to (console: Project settings)."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", var.project_id))
    error_message = "project_id must be the project's UUID."
  }
}

# Amsterdam: the closest Scaleway region to the Copenhagen tenants, and inside the EU.
variable "region" {
  description = "Scaleway region for regional resources (the private network, the managed database)."
  type        = string
  default     = "nl-ams"
}

variable "zone" {
  description = "Scaleway zone for the instance. Must lie in var.region."
  type        = string
  default     = "nl-ams-1"

  validation {
    # The instance joins a regional private network: a zone outside the region cannot.
    condition     = startswith(var.zone, "${var.region}-")
    error_message = "zone must lie in var.region (nl-ams-1, -2 or -3 for nl-ams)."
  }
}

# One Bun process plus Redis: 3 vCPU / 4 GB covers ten-plus tenants with room for nix builds.
variable "server_type" {
  description = "Instance commercial type."
  type        = string
  default     = "DEV1-M"
}

# Only the bootstrap: scripts/install-scaleway-node.sh replaces it with NixOS (nixos-anywhere), so
# it only has to boot, run sshd and kexec. Changes after creation are ignored (see server.tf).
variable "bootstrap_image" {
  description = "Image label the instance first boots, before nixos-anywhere installs NixOS over it."
  type        = string
  default     = "ubuntu_noble"
}

variable "root_volume_gb" {
  description = "Size of the instance's root block volume, in GB. Holds the NixOS system and Redis's AOF."
  type        = number
  default     = 40
}

variable "db_node_type" {
  description = "Managed PostgreSQL node type."
  type        = string
  default     = "DB-DEV-S"
}

variable "db_volume_gb" {
  description = "Managed PostgreSQL volume size, in GB."
  type        = number
  default     = 10
}

# Bump to send a new password_wo: Terraform cannot see a write-only value, so it cannot diff it.
variable "postgres_admin_password_version" {
  description = "Version of the admin password in postgres-admin.yaml. Bump after rotating it."
  type        = number
  default     = 1
}

variable "postgres_chatbot_password_version" {
  description = "Version of the chatbot password in postgres.yaml. Bump after rotating it."
  type        = number
  default     = 1
}
