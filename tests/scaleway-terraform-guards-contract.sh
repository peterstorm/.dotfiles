#!/usr/bin/env bash
# Contract for k8s/terraform-scaleway: what stands between this stack and the internet, and between a
# mistaken command and the data. NixOS's firewall is off, so the security group is the only one.
# Every check is proven to fail by breaking a copy of the files.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

block() { # block DIR TYPE NAME: that resource, without comments, one space between words
  # It reads to the end, and so does `has`: who stops early ends the writer before it with SIGPIPE, a failure here.
  cat "$1"/*.tf | awk -v head="resource \"$2\" \"$3\" {" '$0 == head { on = 1 } on { print } on && /^}/ { on = 0 }' | sed -E 's/#.*//; s/[[:space:]]+/ /g; s/^ //'
}
has() { grep -cx "$1" >/dev/null; } # has LINE: it is in what is read
problem() { # problem DIR: the first thing that is wrong, or nothing
  local dir=$1 group r
  for r in "scaleway_rdb_instance chatbot" "scaleway_rdb_database chatbot" "scaleway_object_bucket database_backups" "scaleway_tem_domain chatbot"; do
    # shellcheck disable=SC2086 # a type and a name
    block "$dir" $r | has 'prevent_destroy = true' || { echo "$r can be destroyed"; return; }
  done
  ! grep -rqE '^[[:space:]]*load_balancer\b' "$dir"/*.tf || { echo "the database has a public endpoint"; return; }
  block "$dir" scaleway_rdb_instance chatbot | has 'encryption_at_rest = true' || { echo "the database is not encrypted at rest"; return; }
  group=$(block "$dir" scaleway_instance_security_group chatbot)
  grep -qx 'inbound_default_policy = "drop"' <<<"$group" || { echo "the firewall lets in what no rule names"; return; }
  [ "$(grep -E '^(dynamic "inbound_rule"|inbound_rule|for_each|port|protocol|action)' <<<"$group")" = 'dynamic "inbound_rule" {
for_each = toset([22, 80, 443])
action = "accept"
protocol = "TCP"
port = inbound_rule.value
inbound_rule {
action = "accept"
protocol = "ICMP"' ] || { echo "the firewall must accept TCP 22, 80 and 443, and ICMP, only"; return; }
  [ "$(cat "$dir"/*.tf | grep -cE '^resource "scaleway_instance_security_group')" = 1 ] || { echo "a second security group"; return; }
  block "$dir" scaleway_instance_server chatbot | has 'security_group_id = scaleway_instance_security_group.chatbot.id' || { echo "the server is not behind the firewall"; return; }
  block "$dir" scaleway_instance_server chatbot | has 'delete_on_termination = false' || { echo "deleting the server deletes its disk"; return; }
}

found=$(problem "$ROOT/k8s/terraform-scaleway")
[ -z "$found" ] || fail "$found"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mutants=0
broken() { # broken FILE SED-SCRIPT WANTED: with that change, this is the problem
  rm -rf "$tmp/tf"; mkdir "$tmp/tf"; cp "$ROOT"/k8s/terraform-scaleway/*.tf "$tmp/tf/"
  sed -E "$2" "$ROOT/k8s/terraform-scaleway/$1" >"$tmp/tf/$1"
  if cmp -s "$tmp/tf/$1" "$ROOT/k8s/terraform-scaleway/$1"; then fail "'$2' changes nothing in $1"; fi
  found=$(problem "$tmp/tf")
  [ "$found" = "$3" ] || fail "'$2' in $1: found '$found', not '$3'"
  mutants=$((mutants + 1))
}
broken database.tf '/"scaleway_rdb_instance"/,/^}/ s/prevent_destroy = true/prevent_destroy = false/' "scaleway_rdb_instance chatbot can be destroyed"
broken database.tf '/"scaleway_rdb_database"/,/^}/ s/prevent_destroy = true/prevent_destroy = false/' "scaleway_rdb_database chatbot can be destroyed"
broken backup.tf 's/prevent_destroy = true//' "scaleway_object_bucket database_backups can be destroyed"
broken email.tf 's/prevent_destroy = true//' "scaleway_tem_domain chatbot can be destroyed"
broken database.tf 's/^  private_network \{/  load_balancer {}\n&/' "the database has a public endpoint"
broken database.tf 's/(encryption_at_rest = )true/\1false/' "the database is not encrypted at rest"
broken network.tf 's/(inbound_default_policy *= )"drop"/\1"accept"/' "the firewall lets in what no rule names"
broken network.tf 's/22, 80, 443/22, 80, 443, 6443/' "the firewall must accept TCP 22, 80 and 443, and ICMP, only"
broken server.tf '/security_group_id/d' "the server is not behind the firewall"
broken server.tf 's/(delete_on_termination = )false/\1true/' "deleting the server deletes its disk"
printf 'PASS: scaleway terraform guards contract (%s mutants killed)\n' "$mutants"
