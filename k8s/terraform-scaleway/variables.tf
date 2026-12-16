# The project is not a variable: it is sealed with the API key in secrets/hosts/scaleway/scw.yaml
# (project_id), checked against it by scripts/seal-scaleway-key.sh.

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

# k3s + Cilium + Argo CD (~2 GB together), Redis capped at 1 GB, the chatbot, and nix builds at
# their ~1.5 GB peak: 8 GB. DEV1-L (4 vCPU / 8 GB) is the cheapest x86_64 type with 8 GB in
# nl-ams-1; the cheaper 8 GB BASIC2 types are arm64, which neither this flake's hosts nor the
# chatbot image target.
variable "server_type" {
  description = "Instance commercial type. x86_64 only (the .#scaleway NixOS host is x86_64-linux)."
  type        = string
  default     = "DEV1-L"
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
