#!/usr/bin/env bash
# Prints the settings to connect a database tool (pgAdmin, DBeaver, psql) to the local cluster's Postgres,
# for the owner and every extra role. Tilt runs it from the "Connection settings" button on breakdesk-pg.
# The passwords are random, made when the cluster was created; `mise run down` then `mise run up` makes new ones.
set -euo pipefail

secret_value() { kubectl get secret "$1" -o jsonpath="{.data.$2}" | base64 -d; }

DB=$(secret_value breakdesk-pg-app dbname)
OWNER=$(secret_value breakdesk-pg-app username)

print_role() {
  printf '\n%s\n' "$1"
  printf '  Host:      localhost\n  Port:      5432 (forwarded by Tilt)\n'
  printf '  Database:  %s\n  Username:  %s\n  Password:  %s\n  SSL mode:  require\n' "$DB" "$2" "$3"
  printf '  URI:       postgresql://%s:%s@localhost:5432/%s?sslmode=require\n' "$2" "$3" "$DB"
}

echo "Postgres connection settings (local cluster only)"
print_role "Owner (can read and write everything):" "$OWNER" "$(secret_value breakdesk-pg-app password)"
for role in $(yq '.postgres.roles[].name' infra/charts/breakdesk/values.yaml); do
  print_role "$role (only what migrations grant it):" "$role" "$(secret_value "breakdesk-pg-${role//_/-}" password)"
done
