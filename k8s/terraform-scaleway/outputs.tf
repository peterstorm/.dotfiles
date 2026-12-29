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

output "database_ca" {
  description = "Certificate that signs the managed instance's TLS certificate (public). Clients need it to verify the connection."
  value       = scaleway_rdb_instance.chatbot.certificate
}

output "email_domain" {
  description = "Whether email can be sent (status \"checked\"), and the DNS records it needs. A name has one SPF record: add the include to the one that is there."
  value = {
    status = scaleway_tem_domain.chatbot.status
    spf    = "include:_spf.tem.scaleway.com"
    dkim   = { name = scaleway_tem_domain.chatbot.dkim_name, txt = scaleway_tem_domain.chatbot.dkim_config }
    dmarc  = { name = scaleway_tem_domain.chatbot.dmarc_name, txt = scaleway_tem_domain.chatbot.dmarc_config }
  }
}
