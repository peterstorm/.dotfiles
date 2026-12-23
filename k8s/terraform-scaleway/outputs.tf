# Addresses and names only: everything here is fine in state and on a terminal.

output "server_ip" {
  description = "Public IPv4 of the node. scripts/install-scaleway-node.sh installs NixOS on it."
  value       = scaleway_instance_ip.chatbot.address
}

output "database_host" {
  description = "Private-network address of the managed PostgreSQL instance."
  value       = one(scaleway_rdb_instance.chatbot.private_ip[*].address)
}

output "database_port" {
  description = "Port of the managed PostgreSQL instance on the private network."
  value       = one(scaleway_rdb_instance.chatbot.private_network[*].port)
}

output "database_name" {
  value = scaleway_rdb_database.chatbot.name
}

output "database_user" {
  value = scaleway_rdb_user.chatbot.name
}

output "database_ca" {
  description = "Certificate that signs the managed instance's TLS certificate (public). Clients need it to verify the connection."
  value       = scaleway_rdb_instance.chatbot.certificate
}
