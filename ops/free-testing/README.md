# HMS free solo-testing deployment

Status: Oracle staging host preparation and operator checks
Owner: Operations
Last reviewed: 2026-12-17
Scope: synthetic data, public HMS login with existing accounts, $0 hosting target.

Use one Oracle Cloud Always Free Ubuntu ARM64 VM for the complete Rust V2
Compose stack, with Cloudflare Tunnel on `staging.thehms.systems`. The default
requires Cloudflare Access; explicit `--public` mode uses HMS login alone.
Postgres and PgBouncer run on the VM. Redis is optional. This path requires
no external database or paid load balancer. The existing domain's renewal remains a separate cost.
The wrapper holds the same host-wide deployment lease as standalone Compose
through migration, readiness checks and tunnel changes.
Python 3 and the private canonical lease under `/opt/.hms-deploy-state/` are
required; unsafe ownership or a pre-existing legacy deployment lock fails closed.
See the [runtime schema compatibility contract](../../docs/v2/2026-10-17-runtime-schema-compatibility-scope.md).

For routine releases run [`./deploy`](../oracle/README.md) on the Mac.
The host requires a [verified offline ARM64 bundle](PREBUILT_RELEASES.md).
No application images are built or pulled on the target.

## 1. Obtain the host

Choose `VM.Standard.A1.Flex`, **2 OCPUs / 12 GB RAM**, an Always Free eligible
Ubuntu ARM64 image, and an **80–100 GB boot disk** in the account's **home
region**. Keep all boot/block volumes combined within **200 GB**, and confirm
the console labels every selected resource Always Free eligible before
creating it. These are the limits in
[Oracle's current Always Free documentation](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
checked on 2026-10-13.

Capacity can be unavailable in the chosen region; Oracle may reclaim idle
instances after a seven-day low-utilization period. Keep a private copy of any
synthetic test state worth preserving. Do not upgrade or choose a paid shape to
work around capacity without reviewing its cost. Oracle signup requires card
verification; the free tier has no SLA.
[Oracle Free Tier FAQ](https://www.oracle.com/cloud/free/faq/).

Install Python 3, curl, Tailscale, OpenSSH, Docker Engine and the Compose
plugin. The override requires **Compose 2.24.4 or newer**. Restrict SSH to
approved operators over Tailscale. Keep inbound web and database ports
closed. The tunnel connects outbound from the host. Follow the
[private SSH and directory setup](../oracle/README.md#one-time-setup).
Prepare the selected infrastructure images locally on the VM through a
reviewed process before the first deployment.

## 2. Prepare HMS privately

Use a verified copy of the reviewed operations tree under `/opt/hms` for
bootstrap tooling. Keep it separate from every staged release. On a **new**
host only, create private settings as the deployment operator.

```bash
cd /opt/hms
python3 ops/free-testing/prepare-env.py \
  --domain staging.thehms.systems --admin-email YOUR_EMAIL \
  --output /opt/hms-private/free-testing.env
```

Replace `YOUR_EMAIL` with the operator's email. The helper writes a new
mode 0600 file including generated database, JWT and administrator secrets.
Read bootstrap credentials privately. Keep settings outside Git, logs,
screenshots and chat. Retain the existing private file on upgrades.

This profile uses `HMS_ENV=staging`, the `hospital` deployment profile, and a
small synthetic smoke dataset of 50 patients. Account-setup delivery is
disabled, so staff setup/reset email delivery is not available. Passkey origin
and RP ID use the chosen HTTPS domain. Keep real patient data out of this host.

Use the generated `true` / `smoke` seed settings only to initialize a fresh
synthetic database. Before the next deployment, set `HMS_SEED_DEMO_DATA=false`
and `HMS_DEMO_SEED_PROFILE=off` together in the private env file. Keep that
pair for upgrades to retain existing records. The migrator still applies
schema changes, provisions the baseline and rebuilds search when configured.

This release uses [password-only sign-in](../../backend-rs/README.md#staff-sign-in)
for all HMS accounts. Confirm successful sign-in, password change, privileged
authorization and logout on isolated synthetic accounts. Keep external access
controls and HTTPS origin validation in place.

For initial loopback validation before publishing DNS, follow the
[offline build, transfer and staging instructions](PREBUILT_RELEASES.md).
On the VM, use the exact staged revision and the reviewed bundle.
This step starts services and can migrate the database.

```bash
cd "/opt/hms-releases/${revision:?set the full staged SHA}"
PYTHONDONTWRITEBYTECODE=1 ENV_FILE=/opt/hms-private/free-testing.env \
  sh ops/free-testing/deploy.sh --local-only \
  --prebuilt-bundle "/opt/hms-bundles/$revision"
```

Verify Caddy readiness at `127.0.0.1:8088` or the configured loopback port.
After fresh initialization, change the seed settings to `false` and `off`
before enabling the tunnel. On the VM, rerun the **same staged bundle**
without `--local-only` after completing section 3. Add `--public` only for
explicit public login. Use the root command on the Mac for subsequent releases.

For manual Compose inspection or shutdown in the active release tree, if
`HMS_REDIS_ADDR=redis:6379`, add `--env-file ops/free-testing/redis-scale.defaults`
before the private env file and `--profile redis-scale` alongside the tunnel
profile. The wrapper handles these options for deployments.

### Database and optional Linux tuning

The local PgBouncer service reserves separate server capacity for clinical,
authentication and background reads. Existing private files inherit limits
of 10, 5 and 3 respectively and statement deadlines of 3, 3 and 8 seconds.
Review the [connection budget, maintenance and rollback checks](../compose-v2/README.md#api-pool-limits-and-deadlines)
before upgrading. Keep the proxy and API on the same release.

The API uses one direct local PostgreSQL session for realtime events.
Existing private files work without a new secret. Leave
`HMS_DIRECT_DATABASE_URL` unset to listen, or add an empty
`HMS_DIRECT_DATABASE_URL=` to select the three-second sampler. Clear
shell overrides. Before upgrading, review the [migration 078 recovery
limits and listener checks](../compose-v2/README.md#realtime-database-sessions).

New synthetic environments leave `HMS_REDIS_ADDR` empty. The wrapper honors
existing `redis:6379` settings by adding the `redis-scale` profile alongside
any tunnel and reserving 256m and 0.25 CPU for Redis. In that case Postgres
defaults to 3072m and one CPU. Keep `COMPOSE_PROFILES` unset. For retirement and rollback, follow the
[single-VM procedure](../compose-v2/README.md#optional-redis-on-a-single-vm).

On the 12 GB ARM64 host the database defaults to a 3328m limit, 1.25 CPUs, 512MB
shared buffers and a 2GB planner cache estimate. The generated file includes
commented overrides. Measure peak use including concurrent sorts, backups,
other containers and the OS before trying `POSTGRES_SHARED_BUFFERS=2GB`
with a higher `POSTGRES_MEM_LIMIT` such as `5120m`. Keep the defaults if
headroom is uncertain.

The Oracle profile keeps `zstd` compression for WAL full-page images. An
absent or blank `POSTGRES_WAL_COMPRESSION` retains that default. The
[local comparison and recovery drill](wal/README.md) measured more WAL
with LZ4 and variable throughput. Select `POSTGRES_WAL_COMPRESSION=lz4`
in the **private file only** if a matched test on the intended CPU and
storage improves the target workload and leaves enough
[disk reserve](PREBUILT_RELEASES.md#capacity-policy). The wrapper only
accepts `lz4` and `zstd` as explicit codecs. Clear shell overrides and
use the generated file format with uppercase keys and no `export` prefix.
Other profiles retain their existing settings.

Before switching, check the pinned PostgreSQL image and each recovery or
rollback image using the [maintenance procedure](../compose-v2/README.md#database-maintenance).
Require both `--with-lz4` and `--with-zstd` in `pg_config --configure`
for [mixed WAL replay](https://www.postgresql.org/docs/16/runtime-config-wal.html#GUC-WAL-COMPRESSION).
The prebuilt verifier checks the selected setting and image identity.
Check codec support separately for each pinned image ID. This must print
both build flags. Test restart and recovery in isolation first.

```sh
docker run --rm --pull=never --network=none --entrypoint pg_config \
  "${POSTGRES_IMAGE_ID:?set the checked image ID}" --configure |
  grep -Eo -- '--with-(lz4|zstd)'
```

Schedule a maintenance window, drain writers and verify a recoverable backup
**before** invoking the wrapper. It can recreate the database container
before its backup step. Retain the volume and upgrade seed settings.
Prepare a fresh verified model. Before restoring traffic, check
`SHOW wal_compression` against the selection, verify `fsync`,
`full_page_writes` and `synchronous_commit` remain on and check API
readiness. To roll back, set `POSTGRES_WAL_COMPRESSION=zstd` and repeat
the same maintenance procedure. Retain both codecs for recovery.

For an optional Linux trial of BBR with fq, follow the
[host checks and rollback procedure](../compose-v2/README.md#direct-tls-and-optional-linux-network-tuning)
for `net.core.default_qdisc=fq`, `net.ipv4.tcp_congestion_control=bbr`
and `net.ipv4.tcp_slow_start_after_idle=0`. Only host TCP connections can
benefit. Cloudflare handles browser TLS and HTTP/3. Keep the origin on
HTTP/1.1 and HTTP/2 with its loopback mapping. Open no public ports.

### Trusted client provenance

The synthetic profile separates the Caddy-to-API link from the
connector-to-Caddy link. Each proxy has one explicit static peer; the API trusts
only those two `/32` addresses. It does not trust the shared frontend network,
all private addresses, or caller-supplied offsite/client-IP flags. The API port
remains unpublished. Select non-overlapping private Docker subnets before the
first deployment, using the six `HMS_*_PROXY_*` settings in the private file.
Existing private files use the documented defaults. Changing subnets requires
recreating the affected containers/networks during a planned update; preserve
database volumes and rollback config. Do not use `down -v`.

Caddy trusts only the dedicated connector peer and preserves the complete
`X-Forwarded-For` chain. Cloudflare appends its observed connecting address at
the right; the API validates the entire bounded chain and resolves from the
right through explicit proxy hops. Missing, malformed and entirely trusted
chains cannot establish an onsite client. Direct Caddy connections ignore
caller-supplied forwarding headers. `CF-Connecting-IP`, `X-Real-IP`, `Forwarded`
and `X-HMS-Offsite` are stripped before the API. This follows the
[Caddy proxy trust contract](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults),
[strict right-to-left parsing](https://caddyserver.com/docs/caddyfile/options#trusted_proxies_strict)
and [Cloudflare forwarding behavior](https://developers.cloudflare.com/fundamentals/reference/http-headers/#x-forwarded-for).
Do not add a Worker/CDN/alternate ingress that changes this chain without
reviewing and retesting provenance. An SSH local forward exposes the forwarding
endpoint, not the operator's original Tailscale address.

Staging defaults to network restrictions off until the first facility policy is
published. A verified connection can perform ordinary actions allowed by the
user's permissions. Unknown connections remain read-only. Administrators can
opt in through Settings → Network access. Published policies remain enforced
on upgrades. Container proxy addresses are never facility onsite defaults.
Production requires operator bootstrap before clinical writes.

For bootstrap or an operator recovery, prepare a private review-reason file and
retain one UUID with the exact original options. Read the current policy version
first; a new facility uses version zero. Supply reviewed facility onsite CIDRs
and the chosen offsite mode explicitly, then run the migrator command inside the
verified release model. Under the canonical deployment lease, prepare and
check a fresh private pinned override for the current bundle using
`ops/prebuilt_release.py`. Set `VERIFIED_OVERRIDE` to that checked path,
select the same profiles as the active release and use its release directory.
Do not invoke a migrator from an unpinned model.

```bash
docker compose --env-file /opt/hms-private/free-testing.env \
  -f ops/compose-v2/compose.yml -f ops/free-testing/compose.yml \
  -f "${VERIFIED_OVERRIDE:?verified private override required}" --profile tunnel \
  run --rm --pull never --no-deps -T hms-migrator hms-migrator configure-network \
  --facility-code FACILITY_CODE \
  --onsite-cidr REVIEWED_ONSITE_CIDR \
  --offsite-mode readonly \
  --expected-version CURRENT_VERSION --request-id RETAINED_UUID \
  --reason-stdin < /private/path/network-policy-reason.txt
```

Replace every uppercase argument deliberately; add `--onsite-cidr` for each
reviewed range. `readonly`, `deny` and `fresh_reauth` are supported offsite modes;
fresh credential confirmation is not strong MFA. Universal ranges, implicit
facility defaults and new UUIDs for uncertain retries are not accepted. The CLI
uses the same transactional version/replay/history/audit contract as the API.
It prints only version, range count and replay status. It does not mark the
operator's observed connection onsite or establish original Tailscale provenance.

Gateway failure logs retain status/error diagnostics and remove the request
object, including clinical URI, headers and client address. Local frontend
proxy failures are similarly redacted; verify with `npm run test:proxy-privacy`.

## 3. Protect the domain, then connect the tunnel

### Public login page (explicit opt-in)

For an openly reachable login page, omit the Access application and leave
`HMS_TEST_ACCESS_TEAM_DOMAIN` blank. Create the Tunnel and configure its token
and `staging.thehms.systems` route to `http://caddy:80` as below, but leave
**Protect with Access** disabled. Publish DNS only after the local stack passes
readiness and anonymous `/api/v2/auth/me` and `/api/v2/patients` requests return
401. For initial activation add `--public` to the prebuilt wrapper command
in section 2 in place of `--local-only`. Set `public` to true in the Mac
configuration for subsequent releases. The wrapper checks these authentication
requirements before starting the connector and again over HTTPS.
Public reachability does not enable registration or account-setup email;
users still need individual HMS accounts. Keep bootstrap credentials private.
Do not expose database, metrics, ops or application container ports.
To remove public access, stop only `cloudflared` using the merged Compose
configuration and tunnel profile. Existing local services and volumes remain.

### Access-protected deployment (default)

In the Cloudflare account that owns `thehms.systems`:

1. Create a self-hosted Access application for the **entire** hostname
   `staging.thehms.systems`, with no path restriction. Add one Allow policy for
   **only your tester email** and choose a login provider or email one-time PIN.
   Create this protection before publishing the route. Keep HMS login enabled
   behind Access. Follow the
   [Access application guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/).
2. Create a remotely managed Cloudflare Tunnel. In the private server env file,
   set `CLOUDFLARE_TUNNEL_TOKEN` to its token and
   `HMS_TEST_ACCESS_TEAM_DOMAIN` to your `my-team.cloudflareaccess.com` hostname
   (without `https://`). The kit runs the Docker connector; do not install a
   second host connector with the dashboard's sample command. Follow the
   [Tunnel guide](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/).
3. Record the existing staging A/AAAA/CNAME records privately for DNS rollback.
   Replace conflicting staging records only when the local stack is healthy.
   Publish exactly `staging.thehms.systems` to **`http://caddy:80`**, with no path
   restriction. `localhost` here would refer to the connector container.
4. In that route's origin settings, enable **Protect with Access** and supply
   the Access team name and application Audience (AUD). This makes the
   connector validate Access before forwarding requests. Keep every alternate
   route protected or remove it. See
   [origin Access settings](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/#access).

For first activation, use the staged bundle from section 2 without
`--local-only`. Leave `public` false on the Mac for subsequent releases.

Before changing Docker services, the default wrapper requires anonymous
requests to both `/` and `/api/v2/health/ready` to redirect to that Access team.
It then checks local origin readiness and the connector's `/ready` response;
it does not authenticate to the public application. The tunnel uses outbound
connectivity; use Cloudflare's
[connectivity prechecks](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/connectivity-prechecks/)
if a host firewall prevents it connecting. Preserve the rest of the domain's
DNS records. Follow the verification evidence below to distinguish local
preparation from the subsequent live deployment.

### Cloudflare edge caching and ETag rules

Live WAN checks through Cloudflare require two zone settings so deploys and
conditional shell revalidation work as designed on challenged links:

1. **Bypass cache for `/hms-static-sw.js` and `/build-info.json`:** In
   Cloudflare **Caching → Cache Rules**, bypass edge caching for URI paths
   `/hms-static-sw.js` and `/build-info.json`, and set **Browser Cache TTL**
   to **Respect Existing Headers**. Otherwise Cloudflare's default 4-hour
   Browser Cache TTL rewrites Nginx's `no-cache, must-revalidate` to
   `max-age=14400` and can serve a stale Service Worker after a deploy.
2. **Preserve weak HTML `ETag`s on `GET /`:** Disable Cloudflare **Scrape
   Shield → Email Address Obfuscation** (and any HTML-rewriting feature) for
   `staging.thehms.systems` so Caddy's `ETag: W/"..."` header on `GET /`
   survives the edge and enables `304 Not Modified` shell revalidation.
3. **Keep immutable `/assets/*` cached at the edge:** Hashed JS/CSS/font assets
   carry `Cache-Control: public, max-age=31536000, immutable` and should serve
   `cf-cache-status: HIT` from the nearest PoP.

## 4. Verify before calling it live

Run `./deploy status` and `./deploy verify` on the Mac.
Confirm the expected release SHA, successful migrator exit, healthy API,
worker and tunnel. In a browser, sign in through Access when enabled and then
HMS. Verify `https://staging.thehms.systems/api/v2/health/ready`,
`/build-info.json`, patient registry, Patient Chronicle, ward board and one
synthetic workflow. Confirm an incognito visitor is challenged by Access or,
in public mode, denied protected API access before login.

A redirect to the Access login page proves only that Access is responding;
it does not prove HMS readiness. The wrapper checks this protection and tunnel
connectivity separately. Authenticated browser readiness, login and workflow
smoke remain required before calling the deployment live.

## Stop, update and recover

Stop the stack while preserving its volumes:

```bash
docker compose --env-file /opt/hms-private/free-testing.env \
  -f ops/compose-v2/compose.yml -f ops/free-testing/compose.yml \
  --profile tunnel stop
```

Do not use `down -v`. For updates, record the current SHA, verify the
backup and rollback anchors, then run `./deploy` from the Mac. A previous
release may be incompatible after migration. Follow the
[recovery procedure](PREBUILT_RELEASES.md#deployment-admission-and-recovery).
Disconnecting the tunnel or removing its published route stops public access.

## Verification status

Verify the current release independently after each deployment via
`./deploy status`, `./deploy verify`, `/api/v2/health/ready`, and
`/build-info.json`. This staging profile does not establish production capacity
or clinical acceptance.
