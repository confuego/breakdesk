#!/usr/bin/env bash
# Restore test: proves a bad migration's damage can be undone from backups (docs/adr/0002-forward-only-migrations.md).
# Run with `mise run backup:test-restore` while the local stack is up (`mise run up`). CI runs it nightly
# in a temporary cluster (.github/workflows/nightly-restore-test.yml).
#
#   1. Write 100 orders, take a base backup, then write 50 more (those exist only in the WAL archive).
#   2. Note the time, then run a bad migration that drops a column, and write 20 rows after it.
#   3. Restore a new cluster to the noted time from the object store, and check that it has all 150 orders
#      with the column, and none of the 20 written after the bad migration.
#
# It uses its own table, restore_test_orders, so it never touches application data. Everything it creates
# is removed at the end, except the base backup, which expires with the normal retention.
set -euo pipefail

CLUSTER=breakdesk-pg
RESTORED=breakdesk-pg-restore-test
DB=breakdesk
STAMP=$(date +%s)

log() { printf '\n== %s\n' "$*"; }
# Runs SQL as the postgres superuser over the pod's local socket. -At: bare values, one per line.
sql() { kubectl exec -i "$1-1" -c postgres -- psql -X -v ON_ERROR_STOP=1 -At -d "$DB" -c "$2"; }
# Polls a command until its output equals the expected value, or fails after a timeout.
wait_for() {
  local description=$1 expected=$2 seconds=$3; shift 3
  for ((i = 0; i < seconds; i += 5)); do
    [[ "$("$@" 2>/dev/null)" == "$expected" ]] && return 0
    sleep 5
  done
  echo "Timed out after ${seconds}s waiting for: $description" >&2
  exit 1
}
cleanup() {
  kubectl delete cluster "$RESTORED" --ignore-not-found --wait=false >/dev/null
  sql "$CLUSTER" 'DROP TABLE IF EXISTS restore_test_orders' >/dev/null || true
}
trap cleanup EXIT

# A previous run's restored cluster may still be shutting down.
kubectl delete cluster "$RESTORED" --ignore-not-found >/dev/null
started=$SECONDS

log "1. Writing 100 orders, backing up, then writing 50 more"
sql "$CLUSTER" 'SET client_min_messages = warning; DROP TABLE IF EXISTS restore_test_orders;
  CREATE TABLE restore_test_orders (order_id int PRIMARY KEY, symbol text NOT NULL, quantity int NOT NULL);
  INSERT INTO restore_test_orders SELECT n, $$ACME$$, 100 * n FROM generate_series(1, 100) n;' >/dev/null

kubectl apply -f - >/dev/null <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: restore-test-$STAMP
spec:
  cluster:
    name: $CLUSTER
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
EOF
wait_for "base backup restore-test-$STAMP" completed 600 \
  kubectl get backup "restore-test-$STAMP" -o jsonpath='{.status.phase}'
echo "Base backup done after $((SECONDS - started))s"

sql "$CLUSTER" 'INSERT INTO restore_test_orders SELECT n, $$ACME$$, 100 * n FROM generate_series(101, 150) n' >/dev/null

log "2. Noting the time, then running a bad migration"
sleep 1
target=$(sql "$CLUSTER" 'SELECT now()::text')
sleep 1
sql "$CLUSTER" 'ALTER TABLE restore_test_orders DROP COLUMN symbol;
  INSERT INTO restore_test_orders SELECT n, 100 * n FROM generate_series(151, 170) n;' >/dev/null
echo "Restore target: $target. Column symbol dropped, 20 rows written after it."

# The restore reads WAL from the object store, so make sure the WAL holding the bad migration is there.
wal=$(sql "$CLUSTER" 'SELECT pg_walfile_name(pg_switch_wal())')
wait_for "WAL $wal archived" t 300 \
  sql "$CLUSTER" "SELECT last_archived_wal >= '$wal' FROM pg_stat_archiver"

log "3. Restoring a new cluster to $target"
restore_started=$SECONDS
kubectl apply -f - >/dev/null <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: $RESTORED
spec:
  instances: 1
  imageCatalogRef:
    apiGroup: postgresql.cnpg.io
    kind: ImageCatalog
    name: $CLUSTER
    major: $(kubectl get cluster "$CLUSTER" -o jsonpath='{.spec.imageCatalogRef.major}')
  postgresUID: 999
  postgresGID: 999
  storage:
    size: 2Gi
  bootstrap:
    recovery:
      source: origin
      recoveryTarget:
        targetTime: "$target"
  externalClusters:
    - name: origin
      plugin:
        name: barman-cloud.cloudnative-pg.io
        parameters:
          barmanObjectName: $CLUSTER-backups
          serverName: $CLUSTER
EOF
kubectl wait --for=condition=Ready "cluster/$RESTORED" --timeout=15m >/dev/null
echo "Restored cluster ready after $((SECONDS - restore_started))s"

log "4. Checking the restored data"
count=$(sql "$RESTORED" 'SELECT count(*) FROM restore_test_orders')
has_symbol=$(sql "$RESTORED" "SELECT count(*) FROM information_schema.columns
  WHERE table_name = 'restore_test_orders' AND column_name = 'symbol'")
symbols=$(sql "$RESTORED" 'SELECT count(*) FROM restore_test_orders WHERE symbol = $$ACME$$')

failed=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; else echo "FAIL  $1: expected $3, got $2"; failed=1; fi; }
check "all 150 orders from before the bad migration are back" "$count" 150
check "the dropped column is back" "$has_symbol" 1
check "every order has its symbol" "$symbols" 150

log "Restore test $([[ $failed == 0 ]] && echo passed || echo FAILED) in $((SECONDS - started))s"
exit "$failed"
