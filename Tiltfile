# BreakDesk local environment. Start everything with `mise run up` (creates the cluster if needed, then runs this).
load('ext://helm_resource', 'helm_resource', 'helm_repo')
load('ext://uibutton', 'cmd_button')

# Never deploy to any other cluster by accident: the local minikube cluster, or CI's temporary kind cluster.
allow_k8s_contexts(['breakdesk', 'kind-breakdesk-ci'])
# On a fresh cluster, Helm installs (cert-manager, the operator) wait for image downloads: allow 5 minutes, not 30 s.
update_settings(k8s_upsert_timeout_secs=300)

# 1. CloudNativePG operator (maintained chart, pinned).
helm_repo('cnpg', 'https://cloudnative-pg.github.io/charts', labels=['infra'])
helm_resource(
    'cnpg-operator',
    'cnpg/cloudnative-pg',
    namespace='cnpg-system',
    flags=['--create-namespace', '--version=0.29.2', '--wait'],
    resource_deps=['cnpg'],
    labels=['infra'],
)

# Backups: CloudNativePG's Barman Cloud plugin streams WAL and base backups to object storage. The plugin
# needs cert-manager for the TLS between it and the operator.
helm_repo('jetstack', 'https://charts.jetstack.io', labels=['infra'])
helm_resource(
    'cert-manager',
    'jetstack/cert-manager',
    namespace='cert-manager',
    flags=['--create-namespace', '--version=v1.21.3', '--set=crds.enabled=true', '--wait'],
    resource_deps=['jetstack'],
    labels=['infra'],
)
helm_resource(
    'barman-cloud-plugin',
    'cnpg/plugin-barman-cloud',
    namespace='cnpg-system',
    flags=['--version=0.9.0', '--wait'],
    resource_deps=['cnpg-operator', 'cert-manager'],
    labels=['infra'],
)

# Local S3-compatible store for the backups (in production, a cloud bucket). Its access keys are made once,
# at random, and never committed.
local_resource(
    'object-store-credentials',
    cmd=['bash', '-c', '''kubectl get secret object-store-credentials >/dev/null 2>&1 && exit 0
id="breakdesk-$(openssl rand -hex 6)"; key="$(openssl rand -hex 24)"
config=$(jq -n --arg id "$id" --arg key "$key" \
  '{identities: [{name: "backups", credentials: [{accessKey: $id, secretKey: $key}], actions: ["Admin", "Read", "Write", "List", "Tagging"]}]}')
kubectl create secret generic object-store-credentials \
  --from-literal=ACCESS_KEY_ID="$id" --from-literal=ACCESS_SECRET_KEY="$key" --from-literal=s3.json="$config"'''],
    labels=['data'],
)
k8s_yaml('infra/local/object-store.yaml')
k8s_resource(
    'object-store',
    objects=['object-store-data:persistentvolumeclaim'],
    resource_deps=['object-store-credentials'],
    labels=['data'],
)

# 2. BreakDesk umbrella chart. Postgres is a CloudNativePG Cluster.
k8s_kind('Cluster', api_version='postgresql.cnpg.io/v1', pod_readiness='wait')
# Passwords for the extra Postgres roles (values.yaml postgres.roles). Made once with a random password and
# never committed; in production a secret manager provides them.
local_resource(
    'postgres-role-secrets',
    cmd=['bash', '-c', '''for role in $(yq '.postgres.roles[].name' infra/charts/breakdesk/values.yaml); do
  secret="breakdesk-pg-${role//_/-}"
  kubectl get secret "$secret" >/dev/null 2>&1 || kubectl create secret generic "$secret" \\
    --type=kubernetes.io/basic-auth --from-literal=username="$role" --from-literal=password="$(openssl rand -hex 24)"
done'''],
    deps=['infra/charts/breakdesk/values.yaml'],
    labels=['data'],
)
k8s_yaml(helm('infra/charts/breakdesk', name='breakdesk'))
k8s_resource(
    'breakdesk-pg',
    objects=[
        'breakdesk-pg:imagecatalog',
        'breakdesk-pg-backups:objectstore',
        'breakdesk-pg-daily:scheduledbackup',
    ],
    resource_deps=['cnpg-operator', 'barman-cloud-plugin', 'object-store', 'postgres-role-secrets'],
    # localhost:5432 for pgAdmin/psql. Credentials: secret breakdesk-pg-app.
    port_forwards=['5432:5432'],
    labels=['data'],
)
# A button on breakdesk-pg that prints host, port, user and password for each role into its log.
cmd_button(
    'breakdesk-pg:connection-settings',
    resource='breakdesk-pg',
    argv=['infra/local/connection-settings.sh'],
    text='Connection settings',
    icon_name='key',
)

def as_db_owner(package, script):
    """A command that runs a pnpm script of a data package, such as oms-data, against the cluster's database, as its
    owner. Retries for up to 30 s, since Tilt's port forward to Postgres can start a moment after the cluster is ready.
    (uselibpqcompat: sslmode=require means "encrypt, don't verify the certificate", as in psql.)"""
    return ['bash', '-c', '''password=$(kubectl get secret breakdesk-pg-app -o jsonpath='{.data.password}' | base64 -d)
export DATABASE_URL="postgresql://breakdesk:$password@localhost:5432/breakdesk?sslmode=require&uselibpqcompat=true"
for attempt in 1 2 3 4 5 6; do
  pnpm --silent --filter @breakdesk/%s %s && exit 0
  sleep 5
done
exit 1''' % (package, script)]

# Applies the oms-data migrations at start-up and whenever a migration changes.
local_resource(
    'oms-migrations',
    cmd=as_db_owner('oms-data', 'migrate'),
    deps=['packages/oms-data/src/migrations', 'packages/migrations/src/migrate.ts'],
    resource_deps=['breakdesk-pg'],
    labels=['data'],
)

# The same for the gateway's tables, in the same database.
local_resource(
    'gateway-migrations',
    cmd=as_db_owner('gateway-data', 'migrate'),
    deps=['packages/gateway-data/src/migrations', 'packages/migrations/src/migrate.ts'],
    resource_deps=['breakdesk-pg'],
    labels=['data'],
)

# A few synthetic orders and allocations to look at (packages/oms-data/scripts/sample-data.ts). Adds only the
# ones missing, so it's safe to rerun.
local_resource(
    'oms-sample-data',
    cmd=as_db_owner('oms-data', 'sample-data'),
    deps=['packages/oms-data/scripts/sample-data.ts'],
    resource_deps=['oms-migrations'],
    labels=['data'],
)

# 3. Local-only tools.
k8s_yaml('infra/local/pgadmin.yaml')
k8s_resource(
    'pgadmin',
    objects=['pgadmin-servers:configmap'],
    resource_deps=['breakdesk-pg'],
    port_forwards=['5050:5050'],
    links=[link('http://localhost:5050', 'pgAdmin (already connected)')],
    labels=['tools'],
)
