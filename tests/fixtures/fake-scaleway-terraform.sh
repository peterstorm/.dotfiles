#!/bin/sh
# Stand-in for terraform in the contracts of the seal scripts that read the database's address:
# `output -raw NAME` prints a fixture; FAKE_TF_DOWN=1 fails, FAKE_CA and FAKE_DB_PORT
# replace the CA and the port.
set -eu
[ "${FAKE_TF_DOWN:-0}" = 0 ] || exit 1
for last in "$@"; do :; done
case $last in
  database_host) printf 172.16.32.7 ;;
  database_port) printf '%s' "${FAKE_DB_PORT:-5432}" ;;
  database_ca) printf '%s' "${FAKE_CA------BEGIN CERTIFICATE-----
fixture
-----END CERTIFICATE-----}" ;;
  *) exit 1 ;;
esac
