# shellcheck shell=sh
# What scripts/seal-scaleway-{key,backup,chatbot}.sh share. They source it from the repository root.
# TERRAFORM and sops as in those scripts; exit status 1 is a refusal, 3 a failed sealing.

refuse() {
  echo "not sealed: $*" >&2
  exit 1
}

terraform_output() {
  "${TERRAFORM:-terraform}" -chdir=k8s/terraform-scaleway output -raw "$1" \
    || refuse "\`terraform output $1\` failed (apply k8s/terraform-scaleway first)"
}

# Set db_host, db_port and db_ca to the managed instance's address and CA, or refuse.
read_database_endpoint() {
  db_host=$(terraform_output database_host)
  db_port=$(terraform_output database_port)
  db_ca=$(terraform_output database_ca)
  [ -n "$db_host" ] && [ -n "$db_port" ] || refuse "terraform has no address for the database"
  case $db_ca in *"BEGIN CERTIFICATE"*) ;; *) refuse "terraform output database_ca is not a PEM certificate" ;; esac
}

# seal_to FILE: encrypt the JSON on stdin to the keys .sops.yaml names for FILE. It replaces the previous
# file by rename, so a failed run leaves that one intact.
seal_to() {
  mkdir -p "$(dirname "$1")"
  if ! sops --encrypt --input-type json --output-type yaml --filename-override "$1" /dev/stdin >"$1.new"; then
    rm -f "$1.new"
    echo "not sealed: sops failed; the previous sealed file, if any, is untouched" >&2
    exit 3
  fi
  mv "$1.new" "$1"
}
