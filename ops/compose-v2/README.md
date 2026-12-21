# HMS V2 Single-VM Compose Deployment Runbook

This kit deploys the Rust HMS V2 API and the maintained React/Vite frontend in
`rust-v2` mode for one client per VPS/VM. It runs Caddy, the React static
frontend, `hms-api`, `hms-worker`, one-shot `hms-migrator`, Postgres,
and PgBouncer. Redis is optional on single-replica hosts.

The Oracle synthetic profile requires a [prebuilt ARM64 release](../free-testing/PREBUILT_RELEASES.md).
Use [the root deployment command](../oracle/README.md) for staging. The
generic commands below apply only to standalone Compose installations.
[Hospital Edge](../hospital-edge/README.md) has its own offline delivery,
startup and recovery procedures.

The stack serves only `/api/v2/*` from Rust. It does not include Django admin,
Django sessions, old API shapes, old data migration, or AI shell modules.

Migration deployments now use a maintenance window: after backup/build/check-db
gates, API and worker are drained and verified stopped before migration. Python
3 is required for atomic fsynced deployment-state files. Explicit artifact and
actual DB schema compatibility gates apply even to `--skip-migrations` recovery.
Migration 202610170023 cannot use checkpoint 12 binaries as an automatic runtime
rollback. Migration202610170024 additionally requires the governed-referral
runtime: an old023 artifact cannot be restored after024. Migration202610170025
additionally requires the placement/routing runtime: old024 artifacts cannot be
restored after025. API and worker refuse startup unless the actual schema probe
confirms025, coherent committed checksums, placement/routing layout and guards;
skip-migration recovery cannot bypass this. Use a reviewed compatible forward
artifact or separately reviewed database restoration. See the [schema compatibility contract](../../docs/v2/2026-10-17-runtime-schema-compatibility-scope.md).
All supported host deploy entrypoints share the private kernel lease at
`/opt/.hms-deploy-state/deploy.lock`, held across migration and recovery. Nested
calls inherit the actual descriptor; an environment flag cannot bypass it.
Existing legacy `/tmp/hms-deploy.lock` state fails closed for operator review;
no PID-based stale-lock deletion runs. Use one reviewed deployment identity on
the host; ownership mismatches are not silently repaired.

## Crash dump privacy

Core dumps can contain patient data and credentials. Compose sets the soft
and hard `RLIMIT_CORE` limits to zero for `hms-api`, `hms-worker` and
`hms-migrator`. This prevents ordinary Linux core files for those processes.
[Linux ignores that limit for piped dumps](https://man7.org/linux/man-pages/man5/core.5.html).

Before deployment, inspect `/proc/sys/kernel/core_pattern` privately on the
Linux host running the containers. A leading `|` sends dumps to a program.
Check the host collector and any forwarding agents. Verify that HMS memory,
arguments and environment values cannot be retained or forwarded. Use an
isolated host with synthetic data for crash drills. Never crash a live
service or attach dumps or full container configurations to a report.

After deployment or rollback, verify both limits on the recreated services.
Use the exact Compose files, image pins, environment and profiles from the
deployment. These examples assume the base kit and an already loaded image.
The last command checks a one-off container without invoking migrations.

```bash
for service in hms-api hms-worker; do
  docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml \
    exec -T "$service" grep '^Max core file size' /proc/1/limits
done
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml \
  run --rm --no-deps --pull never -T --entrypoint /bin/grep hms-migrator \
  '^Max core file size' /proc/1/limits
```

Expect `0` in both limit columns on all three lines. Hold cutover if a
limit is missing or nonzero, or if host collection remains unverified.

## Direct TLS and optional Linux network tuning

Caddy serves HTTP/1.1 and HTTP/2 on TCP 443 and HTTP/3 on UDP 443. Allow
UDP 443 through both host and provider firewalls on a direct TLS host when
enabling QUIC. Keep TCP 443 available. Check readiness with an HTTP/3-capable
client using `curl --http3-only` from outside the host and repeat over HTTP/2.
The Oracle tunnel profile keeps just the loopback HTTP mapping.

For a controlled Linux trial, record the current values with `sysctl` and
inspect `tc qdisc show`. Check that `sysctl net.ipv4.tcp_available_congestion_control`
includes `bbr` and that the kernel supports `fq`. If supported, an operator
can test these host-wide settings in a dedicated sysctl.d file.

```ini
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
net.ipv4.tcp_slow_start_after_idle=0
```

Apply only that file with `sudo sysctl -p /etc/sysctl.d/90-hms-network.conf`
if using that filename. Inspect the active egress queue and new TCP sockets
in the relevant network namespace. Changing the [default queue](https://docs.kernel.org/admin-guide/sysctl/net.html)
does not replace all existing or virtual queues. Retaining the
[congestion window after idle](https://docs.kernel.org/networking/ip-sysctl.html)
can increase bursts. Compare tail latency, loss and retransmits before keeping
the change. These TCP settings do not tune QUIC. To roll back, remove the
trial file and restore the recorded values, then check new connections.

## Starting configurations

Choose **Outpatient** for a facility without inpatient admissions, or
**Hospital** for a facility that admits patients. Both use this kit, the same
release, one database per installation and the same backup and upgrade steps.
The initializer writes `clinic` for Outpatient and `hospital` for Hospital.
It runs only when preparing a new single-facility VPS.

Set `HMS_FACILITY_CODE` on the server when provisioning the site. On startup,
the API resolves that code to the installed facility ID. Staff use their email
and password. Login and password recovery
take no facility code. The browser has no facility selector.

For a private LAN installation, use [Hospital Edge](../hospital-edge/README.md).
For Oracle synthetic testing, use the [testing wrapper](../free-testing/README.md).
Each has its own host setup.

### Existing installations

Keep the original private file, project name, facility identity, secrets and
`HMS_DEPLOYMENT_PROFILE` for upgrades and recovery. Keep the existing database
volume and verify a recoverable backup before migration. Never run the
initializer as an upgrade step. All existing profile values remain supported.

Before stopping production writers, verify that the existing private
configuration sets `HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL` to an approved
HTTPS endpoint. The API requires it at startup. Upgrade the committed
reconciliation witness schema (`202612170081`) through service write guards
(`202612170082`), staff service assignments (`202612170083`), the Chronicle
access policy (`202612210084`), observation rounds (`202612210085`),
monitoring plans (`202612210086`) and staff workspace roles (`202612210087`).
Restart writers only after the migrator confirms `202612210087`. If an
upgrade from 085 stops at 086, keep both the old and new writers stopped
until the schema matches the recovery release. Facilities without a saved policy start
with **Require care team** off, including after an upgrade. Saved choices persist.
If a development database already contains the unpublished 079 or 080
migration, review its history separately. Do not edit its migration records
or bypass the compatibility check.

| Profile | Default product surface |
| --- | --- |
| `chps_compound` | CHPS/outreach baseline. |
| `health_center` | Health-center outpatient workflows. |
| `clinic` | Clinic and waiting-room workflows. |
| `hospital` | Single hospital workflows. |
| `district_hospital` | District hospital workflows. |
| `regional_hospital` | Regional referral workflows. |
| `teaching_hospital` | Teaching hospital workflows. |
| `hospital_network` | Hospital services at the configured site. |

The backend seeds deployment-profile features and permissions from the Rust
capability registry. The frontend consumes `/api/v2/system/deployment-capabilities`
and hides routes/actions through typed route metadata and `AccessGate`.

## First Deploy

For an existing VM upgrading to optional Redis, update the checkout to the
reviewed release **before** running `ops/compose-v2/deploy.sh --skip-pull`
for this transition. An older running script can otherwise load new Compose
files with the previous service selection. Follow the [database maintenance
steps](#database-resources-and-private-diagnostics) before deployment.
For all manual Compose commands with bundled Redis, including validation
and recovery, use the [Redis profile options](#optional-redis-on-a-single-vm).

On a clean VPS, use a dedicated deployment account. Replace the sample
hostname and facility details with the reviewed site values. Use
`hospital` in place of `outpatient` for inpatient care.

```bash
sudo mkdir -p /opt/hms
sudo chown deploy:deploy /opt/hms
git clone https://github.com/JabezBrew/hms.git /opt/hms
cd /opt/hms
python3 ops/compose-v2/init-facility.py outpatient \
  --domain hms.facility.example --facility-code MAIN --facility-name 'Example Clinic'
```

The initializer creates `ops/compose-v2/.env` once with mode 0600 and fresh
JWT, database, bootstrap and Grafana secrets. It refuses existing files.
It does not start services or inspect any database. Use a private editor
to complete these fields before deploying.

- Set `ACME_EMAIL`, `HMS_BOOTSTRAP_ADMIN_EMAIL` and the administrator's name.
- For forwarded client addresses, set `HMS_TRUSTED_PROXY_CIDRS` to the
  reviewed, stable proxy peers that connect to the API. An empty list trusts
  no forwarded headers. Keep these addresses separate from facility onsite
  ranges and verify that the chosen proxy addresses survive container recreation.
- Set `HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL` to the approved private HTTPS
  endpoint for staff account and password recovery links. Production requires
  delivery. Only the API receives this setting. The public link origin defaults
  to HTTPS on `CLIENT_DOMAIN`. Verify delivery before opening staff access.
- Fill every remaining `CHANGE_ME` value for [off-server backups](#backups-and-restore).
  Keep the generated credentials private and store a recovery copy securely.

Use a clean shell without settings that override the private file. Validate
without displaying the resolved configuration.

```bash
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml config -q
```

Deploy with the existing wrapper.

```bash
ops/compose-v2/deploy.sh
```

The deploy script validates Compose, starts Postgres, PgBouncer and any selected Redis service, runs the
backup gate for production, builds images, runs `hms-migrator check-db`, runs
`hms-migrator`, starts `hms-api`, `hms-worker`, frontend, and Caddy, then checks
the public edge URL when configured:

```text
https://<client-domain>/api/v2/health/ready
```

Rust image builds keep registry, Git and native target caches in Docker
BuildKit. The target cache is separated by Rust toolchain/base distribution and
CPU architecture. Local workspace and migration file timestamps are refreshed
inside the build so an older Git archive cannot reuse newer application
artifacts during rollback. Dependencies can be reused; application binaries are
copied out of the cache mount into the image in the same build step. The first
build remains cold, and clearing a builder cache only affects build speed.

Public DNS and Cloudflare are not treated as the only source of deployment
truth. Container health, migrations, and Caddy readiness prove the VM deploy;
the public URL proves DNS/Cloudflare cutover. Configure the public edge check
with:

```text
PUBLIC_HEALTHCHECK_MODE=auto      # default; warn/skip if DNS or Cloudflare is not ready
PUBLIC_HEALTHCHECK_MODE=required  # fail unless the public URL passes; use for cutover
PUBLIC_HEALTHCHECK_MODE=skip      # never check the public URL
PUBLIC_HEALTH_TIMEOUT=30
DB_CONNECTIVITY_CHECK=true        # default; run hms-migrator check-db before migrations
```

When `DATABASE_MODE=external-postgres`, production deploys require
`EXTERNAL_DB_BACKUP_CONFIRMED=true` and `EXTERNAL_DB_BACKUP_TARGET_HOST` must
match the effective `HMS_DATABASE_URL` host. This binds the backup/PITR
confirmation to the database the migrator will actually touch.

You can also override the checked URL for temporary Cloudflare hostnames:

```bash
HEALTHCHECK_URL=https://staging.example.com/api/v2/health/ready \
PUBLIC_HEALTHCHECK_MODE=required \
ops/compose-v2/deploy.sh
```

## Migrations and Provisioning

`hms-migrator` runs sqlx migrations from `backend-rs/migrations`. When
`HMS_PROVISION_BASELINE=true`, it also provisions:

- facility row from `HMS_FACILITY_CODE` and `HMS_FACILITY_NAME`
- all supported deployment profiles, features, and permissions
- bootstrap admin from `HMS_BOOTSTRAP_ADMIN_EMAIL`,
  `HMS_BOOTSTRAP_ADMIN_NAME`, and `HMS_BOOTSTRAP_ADMIN_PASSWORD`
- minimum operational catalogs/read models required by the completed V2 slices

Production rejects demo data. Keep `HMS_SEED_DEMO_DATA=false`. After the first
successful setup, set `HMS_PROVISION_BASELINE=false` in the new site's private
file for routine upgrades. Verify the configured services, staff access and
actual ward and bed inventory before admitting patients.

### Enable writes at a new site

In production an unconfigured network policy leaves the facility read-only. After provisioning,
follow the [access contract](../../docs/contracts/README.md#access-contract-rules).
For a new site with no existing policy, replace the placeholders below with the
installed facility code, approved client range, one retained request UUID and a
private review-reason file. This example keeps offsite access read-only.

```bash
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml \
  run --rm -T hms-migrator hms-migrator configure-network \
  --facility-code FACILITY_CODE --onsite-cidr REVIEWED_ONSITE_CIDR \
  --offsite-mode readonly --expected-version 0 --request-id RETAINED_UUID \
  --reason-stdin < /private/path/network-policy-reason.txt
```

Repeat `--onsite-cidr` for each approved range. If the outcome is uncertain,
retry with the same UUID and inputs. Verify onsite writes and offsite denials
using a synthetic case before admitting staff. Do not use proxy addresses to
classify clients as onsite.

### Changing services after installation

1. Sign in as a named facility administrator. Open **Settings → Facility
   services** and review the change. Inpatient care changes admissions, wards
   and nursing together. Emergency care has its own switch. Enabling NHIS also
   enables billing. Enabling pharmacy also enables inventory. The original
   facility type and records are preserved.
2. Use **Access grants** to give another active staff member the required
   permissions. Check the services, patient visibility and expiry for each
   grant. Clinical service assignments require a linked practitioner. Turning
   on a service does not appoint staff. Existing valid grants can become
   effective again when a service is restored.
3. For inpatient care, give the person setting up capacity ward viewing and
   bed management access. Create the actual wards and beds, then assign the
   ward staff. A staffing administrator can choose a ward without opening
   its patient board. Verify access with an assigned clinician before intake.

Before switching a service off, pause new work and resolve its open queues.
The database coordinates protected writes with service changes. If a writer
gets there first, its work is checked before shutdown. A delayed write to a
disabled service is rejected. If a change cannot be confirmed, refresh the
service list and reconcile outstanding work before retrying.

## Health and Metrics

Public readiness:

```bash
curl -i https://<client-domain>/api/v2/health/ready
```

The Rust API exposes PHI-safe Prometheus text at `/api/v2/metrics` on the
container network. Caddy returns `404` for that path publicly, so scrape it from
inside the VPS network or through a private monitoring sidecar.

The V2 Compose stack includes a private Prometheus service that scrapes the
Rust API inside Docker at `hms-api:8080/api/v2/metrics`. It has no published
host port and must not be routed through Caddy. On a running deployment,
start the sidecar without recreating its dependencies.

```bash
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml up -d --no-deps prometheus
```

Grafana is included only as an engineer fallback/debug console. It binds to
`127.0.0.1:${GRAFANA_LOCAL_PORT:-3001}` on the VPS, uses the private
Prometheus datasource, and must be opened through SSH tunneling:

```bash
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml up -d --no-deps grafana
ssh -L 3001:127.0.0.1:3001 hms-staging
```

Then visit `http://127.0.0.1:3001` and sign in with
`GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` from the private `.env` file.
Generate a unique Grafana password per client VPS; do not commit it.

The public Caddy edge can reserve an ops host for the custom HMS Ops dashboard.
Leave `OPS_DOMAIN=localhost` until DNS is ready. The preferred production setup
is Cloudflare Access in front of a dedicated hostname such as
`ops.<client-domain>`, with the DNS record proxied through Cloudflare. The ops
host proxies only `/api/v2/ops/*` to `hms-api`, redirects `/` to `/system/ops`,
and serves the React ops dashboard for everything else. Other `/api/v2/*` paths
on the ops host return `404`. The client hospital host also returns `404` for
`/system/ops` and `/api/v2/ops/*`; those paths are reserved for `OPS_DOMAIN`.

For Cloudflare Access:

1. Put the domain zone on Cloudflare DNS, or Cloudflare Access will not sit in
   front of the hostname on the free plan.
2. Create a proxied DNS record for the ops hostname, for example
   `ops.staging.thehms.systems`, pointing to this VPS or to the existing staging
   hostname.
3. In Cloudflare Zero Trust, create a self-hosted Access application for the ops
   hostname and allow only the operator emails.
4. Copy the application Audience (AUD) tag and set the private `.env` values:

```bash
OPS_DOMAIN=ops.staging.thehms.systems
HMS_OPS_AUTH_MODE=cloudflare_access
HMS_CLOUDFLARE_ACCESS_TEAM_DOMAIN=https://<team-name>.cloudflareaccess.com
HMS_CLOUDFLARE_ACCESS_AUD=<cloudflare-access-aud-tag>
HMS_CLOUDFLARE_ACCESS_ALLOWED_EMAILS=jabezbrew3@gmail.com,jabezbrew79@gmail.com
HMS_OPS_OPERATOR_EMAILS=
```

Cloudflare injects `Cf-Access-Jwt-Assertion` after login. `hms-api` validates
that JWT against the Cloudflare Access signing keys and the configured AUD
before it serves `/api/v2/ops/*`, so operators do not need to be HMS facility
users. `HMS_OPS_OPERATOR_EMAILS` is now a legacy/hybrid fallback for the
`hms_permission` auth mode only. Do not point this route at Grafana or
Prometheus.

### Optional Redis on a single VM

New installations leave `HMS_REDIS_ADDR` empty. The API uses its own
in-process caches. It skips Redis readiness checks and the Compose default
omits the Redis service. Enabling Redis does not provide distributed cache
invalidation or make multiple API replicas safe.

For the bundled service, set `HMS_REDIS_ADDR=redis:6379` in the private
file. Existing files with this setting keep Redis. The wrappers select
`redis-scale`, restore the previous database defaults of 1200m and one CPU
and retain the Redis volume. Explicit nonempty `POSTGRES_MEM_LIMIT` and
`POSTGRES_CPUS` values still take precedence. For direct Compose commands
with the bundled service, use the matching model.

```bash
docker compose --env-file ops/compose-v2/redis-scale.defaults \
  --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml \
  --profile redis-scale config -q
```

To retire an existing bundled service, verify that no other workload uses it
and follow the database maintenance steps below before changing the private
file. Clear `HMS_REDIS_ADDR`, redeploy and check API readiness and the
effective database limits. A disabled profile can leave a previous container
running. Verify its project and ownership before stopping just that project's
Redis service during the maintenance window. Preserve the volume for rollback.
To reverse the change, restore the private setting and redeploy with the
original limits. Update any separate Redis monitoring alongside the service.

### Database resources and private diagnostics

The local database defaults to a 1456m limit, 1.25 CPUs, 256MB shared buffers and a
1GB planner cache estimate. See `env.example` for overrides. Budget for
concurrent [per-operation memory](https://www.postgresql.org/docs/16/runtime-config-resource.html),
maintenance, other containers and the OS. The command disables statement
and parameter logging.

PgBouncer runs in transaction mode with `PGBOUNCER_MAX_PREPARED_STATEMENTS`
set to 200. Verify the effective value with `SHOW CONFIG` on its private
admin connection. SQLx caches up to 128 statements per client connection.
An explicit lower `statement-cache-capacity` in the connection URL still
applies, including zero. Keep PgBouncer statement tracking enabled in
transaction mode. A zero SQLx cache capacity disables reuse, but SQLx
can still issue named statements. Migrations retain a dedicated direct
database connection.

Production and staging request two warm main connections and one warm
authentication connection, each bounded by its pool maximum. Idle timeout
is five minutes and maximum lifetime is 30 minutes. Keep the checkout
health check enabled. A proxy can retire an idle client before SQLx
does, causing the first operation on an unchecked connection to fail.

#### API pool limits and deadlines

The local API uses `HMS_DATABASE_POOL_MODE=transaction`. The pinned proxy
configures three aliases for the same PostgreSQL database. Each alias owns
a separate set of server connections with zero extra reserve. PgBouncer
sets [connection defaults](https://www.pgbouncer.org/config.html#connect_query)
on each physical connection. The API verifies the effective settings and
database identity at startup. A session-level `SET` from a transaction-pooled
client would affect whichever backend happened to serve that statement.

| Workload | Default limit | Control | Default statement timeout |
| --- | ---: | --- | --- |
| Clinical | 10 | `HMS_DATABASE_MAX_CONNECTIONS` | `HMS_DATABASE_STATEMENT_TIMEOUT_MS=3000` |
| Authentication | 5 | Half the clinical limit, rounded down and clamped to 2–8, capped at the clinical limit | Same as clinical |
| Search and heavy reads | 3 | `HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS` | `HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS=8000` |

Use integer milliseconds from 1 to 2147483647. The
[statement timeout](https://www.postgresql.org/docs/16/runtime-config-client.html#GUC-STATEMENT-TIMEOUT)
applies to each SQL statement. The three API aliases also request
`client_connection_check_interval=100` ms. Cancellation timing depends on
when PostgreSQL detects a closed connection. The original proxy route stays
available for the worker, startup maintenance and health checks. Migrations
and the optional realtime listener use direct connections.

For this single-API, single-worker deployment, add the three API maxima
to `PGBOUNCER_DEFAULT_POOL_SIZE` and `PGBOUNCER_RESERVE_POOL_SIZE`.
The defaults allocate at most 38 proxy sessions (10 + 5 + 3 + 15 + 5).
Keep this total at or below 52 of PostgreSQL's 60 slots to leave room for
direct sessions, monitoring and administration. The default proxy pool
must fit `HMS_WORKER_DATABASE_MAX_CONNECTIONS` plus two slots for startup
and the health probe. `PGBOUNCER_MAX_CLIENT_CONN` must fit those clients
and the three API pools, at least 22 with these defaults. The deployment
checks the rendered limits before starting infrastructure. The proxy
rechecks them before creating its aliases. Use a local database name of
1–63 ASCII letters, digits, underscores or hyphens without a leading hyphen.
The names `hms_clinical`, `hms_auth`, `hms_background` and `pgbouncer`
are reserved regardless of case.

Existing private files inherit the new limits. Keep both
`pgbouncer-pools.sh` and `database_pools.py` with the reviewed release.
Follow the maintenance steps below before upgrading or changing limits.
Recreate the proxy and API together. Check the private `SHOW DATABASES`
result for three independent server limits and zero alias reserves.
Through each alias, inspect only the numeric `setting` values in
`pg_settings` for `statement_timeout` and `client_connection_check_interval`.
Verify synthetic search cancellation, an independent clinical request and
API readiness before restoring traffic. Keep resolved configuration, raw
database information and logs private. For rollback, restore the matching
proxy, API and private settings together within the schema recovery rules.

External PostgreSQL overlays must set `HMS_DATABASE_POOL_MODE: direct`
on the API and provide a direct connection for the application pools.
The API uses PostgreSQL startup
options on these connections. Budget for the three API maxima, worker,
startup, migration and any listener on the external server separately.
Do not route direct mode through a transaction pooler.

#### Realtime database sessions

Migration `202612160078` adds commit-time notification triggers. Deploy with
writers drained and a verified backup. After this migration commits,
artifacts targeting `202612110077` or earlier cannot resume service. Use a
compatible forward artifact or a separately reviewed database restoration.
Disabling the listener does not lower the required schema epoch.

Keep `HMS_DIRECT_DATABASE_URL` **unset** for the local database. Existing
private files without this key automatically give the API a direct route
to `db:5432` using the same private settings as migrations. Reserve one
additional database connection per API process. Normal API and worker
queries still use PgBouncer. Transaction pooling cannot keep a PostgreSQL
`LISTEN` subscription attached to a single session.

To use the three-second sampler, add an empty `HMS_DIRECT_DATABASE_URL=`
to the private file and recreate the API. Remove that line to re-enable
the local listener. Clear any shell override first. The source deployment
wrapper selects the sampler for an explicit `HMS_DATABASE_URL` in a custom
or external database deployment. When
using a custom external Compose override manually, set the API's
`HMS_DIRECT_DATABASE_URL` to `""` in that override too.

If the direct session cannot subscribe or loses its connection, the API
samples active projections while it retries. API readiness alone cannot
prove delivery. With an authorized synthetic subscription open, verify the
count of listener sessions privately on the database. Expect one per
connected API process. Avoid printing URLs, credentials or raw event data.

```sql
SELECT count(*) FROM pg_stat_activity
WHERE datname = current_database() AND application_name = 'hms-realtime-v2';
```

With synthetic data, verify that a committed change refreshes the
subscribed screen and a rolled-back change produces no update. Repeat
with the listener disabled to check degraded operation.

#### Database maintenance

**Before a database settings change**, schedule a maintenance window, quiesce
writers and verify a recoverable backup before invoking the deployment wrapper.
Its infrastructure step can recreate Postgres before its own backup and
writer-drain steps. Preserve the database volume. Check the actual host
image and any rollback or restore image for
[zstd WAL support](https://www.postgresql.org/docs/16/runtime-config-wal.html)
before rollout. For example, this check must report `--with-zstd`.

```bash
docker run --rm --pull=never --network none --entrypoint pg_config postgres:16-alpine --configure | grep -o -- '--with-zstd'
```

Test a restart and restore in isolation. Verify `SHOW shared_buffers`,
`SHOW wal_compression` and API readiness before resuming traffic. Restore the
previous settings and recreate the container with a WAL-compatible image
to roll back tuning.

Postgres is started with `pg_stat_statements` preloaded for staging and
production diagnostics. Existing databases still need the extension enabled
once after the Postgres container has restarted with the preload setting:

```bash
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml exec -T db \
  sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"'
```

Verify it privately from the VPS:

```bash
docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml exec -T db \
  sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT queryid, calls, total_exec_time, mean_exec_time, rows FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10;"'
```

Do not expose Postgres, `/api/v2/metrics`, Prometheus, or Grafana publicly.
For a Grafana slow-query table, use a private Postgres datasource or a private
postgres-exporter custom query; group by `queryid` and never display SQL text in
public screenshots. The operational SQL for private runbooks is:

```sql
SELECT queryid,
       calls,
       round(total_exec_time::numeric, 2) AS total_exec_ms,
       round(mean_exec_time::numeric, 2) AS mean_exec_ms,
       rows
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
```

Useful private Grafana PromQL panels:

```promql
# Slow clinical routes p99
histogram_quantile(0.99, sum by (route_pattern, le) (
  rate(hms_api_route_request_duration_seconds_bucket{route_pattern=~"/api/v2/(patients/:id/chronicle|dashboards/.*|wards/board)"}[$__rate_interval])
))

# DB pool pressure
1 - (hms_api_postgres_pool_idle / clamp_min(hms_api_postgres_pool_size, 1))

# Browser API latency p95 by safe route
histogram_quantile(0.95, sum by (route_pattern, le) (
  rate(hms_browser_api_request_duration_seconds_bucket[$__rate_interval])
))

# Dashboard p95/p99
histogram_quantile(0.95, sum by (route_pattern, le) (rate(hms_dashboard_read_seconds_bucket[$__rate_interval])))
histogram_quantile(0.99, sum by (route_pattern, le) (rate(hms_dashboard_read_seconds_bucket[$__rate_interval])))

# Chronicle p95/p99
histogram_quantile(0.95, sum by (route_pattern, le) (rate(hms_chronicle_read_seconds_bucket[$__rate_interval])))
histogram_quantile(0.99, sum by (route_pattern, le) (rate(hms_chronicle_read_seconds_bucket[$__rate_interval])))
```

## Backups and Restore

Production deploys require encrypted off-server restic backups. Fill these
values before treating the client as production-ready:

```text
RESTIC_REPOSITORY=
RESTIC_PASSWORD=
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
BACKUP_RETENTION_DAYS=30
```

Run a backup:

```bash
ops/compose-v2/backup-postgres.sh
```

Restore is destructive and requires explicit confirmation:

```bash
RESTORE_CONFIRM=restore-<client-slug> ops/compose-v2/restore-postgres.sh \
  ops/compose-v2/backups/<client-slug>-YYYYMMDDTHHMMSSZ.dump
```

After restore, verify `/api/v2/health/ready`, login, patient registry, billing,
and dashboard flows before returning users to the system.

## Production Checks

Before cutover:

- `cargo fmt --all --check`
- `cargo test --workspace`
- migration fresh-db/provisioning test
- `cargo run -p hms-api --bin hms-openapi -- openapi/hms-v2.openapi.json`
- `npm run api:v2:generate:check`
- targeted V2 frontend tests
- `npm run build`
- `npm run perf:bundle-budget`
- `docker compose --env-file ops/compose-v2/.env -f ops/compose-v2/compose.yml config -q`
- a successful production backup and a tested restore drill
- `PUBLIC_HEALTHCHECK_MODE=required ops/compose-v2/deploy.sh` after DNS and
  Cloudflare proxy records resolve to the VPS

Migration `202610170026` requires runtime epoch `202610170026`. It preserves referral
consultation commands and bound encounter identity. The deployment lease, writer
drain, read-only candidate probe and compatibility declaration prevent unsupported
rollback to epoch025 or earlier after this migration commits. Older binaries are
not assumed to recognize migrations introduced after their build. The new runtime
refuses an epoch025 database before provisioning or readiness.

Migration `202610170027` requires runtime epoch `202610170027`. Governed
organization unit commands preserve immutable identity, versioned lifecycle and
original actor receipts. The supported deployment protocol refuses runtime026
rollback after027 commits; the new runtime refuses schema026 before provisioning
or readiness. Earlier binaries do not acquire knowledge of future migrations.

Migration `202610170028` requires runtime epoch `202610170028`. Governed
storage-location commands preserve permanent identity, versioned unused-location
maintenance and immutable original-actor receipts. New operational references
retain active same-facility locations; unchanged historical links remain usable
for closure. The supported deployment protocol refuses runtime027 or earlier
after028 commits. The new runtime refuses schema027 before provisioning or
readiness; older binaries are not assumed to know future migrations.


Migration `202610180029` requires runtime epoch `202610180029`. Appointment
service commands retain permanent identity, immutable original-actor receipts,
versioned metadata and reviewed retirement/reactivation. New references retain
active same-facility services; existing booked care keeps its closure path.
The supported deployment protocol refuses runtime 028 or earlier after 029 commits.
The new runtime refuses schema 028 before provisioning, listening or worker
readiness. Older artifacts are not assumed to recognize future migrations.
Local schema/protocol tests do not establish a live migration or rollback drill.


Migration `202611040034_laboratory_ordered_definition_snapshots.sql` uses runtime
epoch `202611040034` for ordered laboratory definition observations and append-only
order-test bindings. This extension is under preparation; checkpoint27 acceptance/
archive and the snapshot feature's full checks are prerequisites to release, not
results established by this runbook. Deploy matching API, worker, migrator and
compiled/generated frontend under the existing deployment lease. The supported
protocol requires033 and the complete023–032 predecessor chain, drains API/worker
writers before034 can commit, and admits services only after the actual migrator
compatibility probe confirms the required034 schema/layout. `--skip-migrations`
is a recovery mode with the same actual-schema requirement, never a bypass.

The new epoch records eight-field ordered-definition observations for genuinely
new bindings. Existing links remain explicitly historical-unknown without backfill
from current names, prices, ranges, timestamps or033's version1. Inline captured
facts and unknown bindings are immutable: row DELETE, identity-key UPDATE, parent
cascading DELETE and statement TRUNCATE are refused. Normal cancellation retains
the bindings. Transaction rollback remains supported; this is not permission to
restart an older runtime.033 and earlier migration/function/trigger bodies stay
exact, with new guards validated separately. This DML protection is not a claim
to resist schema-owner DDL or trigger disabling.

Runtime033 or earlier is not a supported rollback after034 commits. An old
artifact's readiness response does not establish future write compatibility.
Archive/migration failure after writer drain keeps unsafe or unconfirmed old
runtimes stopped, retains release/backup anchors and never automatically restores
the database. Only actual authoritative schema proof may permit a compatible
source/runtime recovery; otherwise use a reviewed forward release or the
separately governed database restore procedure. Process fixtures prove deployment
control flow only. Real old033→034 upgrade, exact snapshot/TRUNCATE guard faults,
API/worker/migrator startup, skip-migration checks and local native/performance/UI
acceptance remain separate; no remote deployment or restore drill is implied.
