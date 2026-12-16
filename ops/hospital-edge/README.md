# Hospital Edge

Run one hospital on a dedicated Linux mini-PC. Workstations reach Caddy
directly over the facility LAN. The React frontend, Rust API and worker,
PgBouncer and PostgreSQL stay on the node. A WAN outage leaves this path
intact **only while the node, local network, DNS, time and required local
services remain available**. Loss of the LAN or server requires the hospital's
downtime procedure. Clients cannot authorize reads or queue clinical writes
offline. The matched frontend uses `HMS_HOSPITAL_EDGE=true` so a browser
reporting no Internet connection can still issue requests to the same-origin
LAN API. A visible tab reporting offline probes `/api/v2/health/alive`
without credentials. Liveness grants no access. Use the matched frontend
image from the bundle.

Use this runbook for a **new installation or a same-schema restart**. It uses
[the base kit](../compose-v2/compose.yml) plus [this overlay](compose.yml).
Keep the node isolated until the [acceptance drill](#acceptance-drill) passes.
A successful startup alone does not establish performance, disaster recovery
or clinical readiness.

## Prepare the site

- Use a fanless ARM64 or x86_64 machine with 8–16 GiB RAM, encrypted NVMe,
  wired Ethernet and a tested UPS with orderly shutdown. Include the switch,
  access points, DNS, time and delivery service in the power plan. Reserve
  space for data growth, WAL, two complete releases and the longest expected
  backup backlog. Monitor free space, temperature and UPS health locally.
- Preinstall Python 3.10+, Bash, OpenSSL 3, curl, Docker Engine with API 1.48+
  and [Compose supporting `!override`](https://docs.docker.com/reference/compose-file/merge/)
  (2.24.4+). Use a dedicated non-root deployment account with local Docker
  access via `/var/run/docker.sock`. Restrict that account like root. Provision
  `/opt/.hms-deploy-state` if absent, owned by that operator, mode 0700.
  An unexpected owner or old lock requires investigation. Never delete a
  lease to force a start.
- Reserve a static private IPv4 address. Give one stable hostname under a
  facility-controlled domain a local DNS A record for that address. Use
  split-horizon DNS if appropriate. Check resolution without upstream DNS on
  every device type. Avoid public fallback records, stale AAAA records and
  names intercepted by multicast DNS. Set up a battery-backed clock and local
  time synchronization for the server and workstations. The hostname binds
  TLS, passkeys, account links and the WebSocket origin.
- Admit only the reviewed clinical VLANs to that address on TCP **and** UDP
  443. Apply upstream ACLs and [Docker-aware host filtering](https://docs.docker.com/engine/network/firewall-iptables/)
  for published ports. Deny guest, WAN and management access to the clinical
  listener, including IPv6 and routing to Docker bridges. Block unnecessary
  outbound traffic. No port 80 redirect, public ingress, forwarding proxy or
  source NAT. Preserve the client IP on both transports and prevent address
  spoofing on the LAN.
- Reserve `172.30.241.0/27` exclusively for the three Docker bridges.
  Check LAN, management and delivery routes for overlap with this range.
  [Caddy](Caddyfile) rejects non-onsite source addresses and discards
  caller forwarding headers. The API accepts forwarding evidence only from
  Caddy at `172.30.241.2/32`. Never add an entire bridge, gateway, VPN or
  proxy to the facility's onsite networks.
  The [facility policy](../../docs/v2/2026-10-16-trusted-network-policy-scope.md)
  is a separate check. All ordinary authorization rules still apply.
- Supply the hospital's **local HTTPS account-delivery webhook** and an
  offline-capable way to deliver its links to verified recipients. The
  production API requires this configuration. Use a separate stable DNS name
  and private IP. Allow the API to reach it on TCP 443. The API pins the
  hostname to that IP and requires a certificate chain trusted by its Rust
  client's WebPKI roots. Caddy's local CA does not add trust to this client.
  Stage renewals before expiry, including during extended outages.

The hospital supplies the webhook receiver. It must accept the API's JSON
POSTs for `staff_account_setup`, `staff_password_reset` and `password_reset`,
protect the recipient and single-use link, and acknowledge with 2xx without
redirects. Restrict callers, suppress logs of URLs, headers and bodies, and
test real delivery without the ISP. The [delivery contract](../../docs/contracts/README.md#http-contract-rules)
has no durable retry for public resets. An unavailable receiver can prevent
onboarding and recovery even when readiness passes.

## Stage a release and configure the host

Follow [Offline image transfer](OFFLINE.md) on a connected builder for the
target architecture, then verify both the source archive and manifest hashes
via an independent trusted channel before extracting or running any code.
Load the verified images under the host lease as described there.
Bring the required OS packages, client tools, recovery keys and instructions
on approved media before removing WAN access. Keep the authenticated bundle
outside the source tree for restarts. Do not use the staging deploy wrapper,
a registry pull or a source build on this node.

Use a private Bash session from the verified release root, with tracing and
session recording off. Set `edge_bundle` to the absolute bundle directory,
`edge_manifest_sha256` to the independently approved manifest digest and
`edge_revision` to the approved full lowercase Git SHA. Replace the example
domain, facility, memory size and addresses with reviewed site values.

```bash
umask 077
python3 ops/hospital-edge/edge_config.py init \
  --build-sha "${edge_revision:?}" --domain hms.hospital.example \
  --facility-code MAIN --facility-name 'Example Hospital' --ram-gib 8 \
  --lan-ip 192.168.42.10 --onsite-cidr 192.168.42.0/24 \
  --webhook-ip 192.168.43.11
python3 ops/hospital-edge/edge_config.py check
```

Enter the private webhook URL at the prompt. Use a lowercase HTTPS hostname
and simple path without userinfo, query or fragment. Repeat `--onsite-cidr`
for up to 64 reviewed non-overlapping RFC 1918 IPv4 networks (/16 to /32).
Include the node as a usable host in a /16 to /30. Exclude guest networks
and nonclinical systems. The same list supplies Caddy and the facility policy.
The delivery IP may be on a separate services VLAN.

The initializer creates `ops/hospital-edge/.env` once, mode 0600, including
fresh database, JWT and administrator secrets. [env.example](env.example) is
a field reference. Protect and escrow the private file separately. Never
source it, print the interpolated model, put credentials in arguments or
commit site files. Stop on any failed command.

| Host RAM | PostgreSQL shared buffers | Container limit | Planner cache estimate |
| --- | --- | --- | --- |
| 8 GiB | 2 GiB | 4 GiB | 4 GiB |
| 16 GiB | 4 GiB | 8 GiB | 8 GiB |

The initializer allocates 25% to shared buffers. The cache estimate is a
planner input. Allow headroom for concurrent queries, the OS and other
services and test under peak load. Keep `HMS_REDIS_ADDR` empty for one API
replica. Only if deliberately enabling bundled Redis, use `--redis` for both
packing and initialization. This selects `redis:6379` and `redis-scale`.
It does not provide multi-replica cache coherence.

For manual operations below, define this helper in the same shell after the
private configuration check. It takes the host lease, validates the bundle
and uses the startup code to pin verified images. Keep the release directory
and bundle private. Use the helper only for the commands in this guide and
the [isolated recovery drill](BACKUPS.md#isolated-recovery-drill).

```bash
hms_edge_compose() {
  python3 ops/deploy-lease.py -- python3 -I -B -c '
import os, subprocess, sys, tempfile
from pathlib import Path

sys.path.insert(0, str(Path("ops/hospital-edge").resolve()))
from start import Startup, load_config, offline, HERE

try:
    lease = int(os.environ["HMS_DEPLOY_LEASE_FD"])
    cfg = load_config(HERE / ".env")
    images = offline.verify_installed(Path(sys.argv[1]), sys.argv[2],
                                      cfg["HMS_BUILD_SHA"], bool(cfg["HMS_REDIS_ADDR"]))
    with tempfile.TemporaryDirectory() as work:
        node = Startup(cfg, images, Path(work), lease)
        sys.exit(subprocess.run([*node.compose, *sys.argv[3:]],
                                env=node.env, pass_fds=(lease,)).returncode)
except Exception:
    sys.exit("Edge operation failed. Check the verified release and private configuration.")
' "${edge_bundle:?}" "${edge_manifest_sha256:?}" "$@"
}
hms_edge_compose config -q
```

## Bootstrap once

Confirm there are no existing containers or volumes for the project
`hms-hospital-edge`. Never reuse storage from a different installation.
Generate one request UUID and save it with the reviewed configuration and
reason in the private change record.
Provide a nonempty UTF-8 reason of at most 1,000 characters in a private file
outside the checkout (4,096 bytes maximum). Exclude clinical data, names and
secrets. Set `edge_request_id` and `edge_reason_file` to the retained UUID and
file path.

```bash
python3 ops/hospital-edge/start.py --bundle "${edge_bundle:?}" \
  --sha256 "${edge_manifest_sha256:?}" --bootstrap \
  --request-id "${edge_request_id:?}" < "${edge_reason_file:?}"
hms_edge_compose ps --all --format 'table {{.Service}}\t{{.State}}\t{{.Health}}'
```

The wrapper checks the release under the host deployment lease, migrates
an empty database with `hms-migrator provision-edge` and confirms a single
active administrator. It excludes demo patients and the limited test account.
After verifying the final `hospital_edge.provisioned` audit event it calls
`hms-migrator configure-network` for the explicit facility and CIDRs
with `--offsite-mode deny --expected-version 0 --reason-stdin`. Keep the exact
request ID, arguments and input in case the result is uncertain. Verify the
active policy before opening access. Never run a blanket `docker compose up`.
The local HTTPS check binds to the node's LAN address. If Linux rewrites
that source to a bridge address, correct the network path before continuing.
Do not add the bridge to the onsite list.

**Review the baseline before use.** It includes example reference data.
Have the responsible teams review wards, clinical templates, laboratory
definitions, insurance, prices, supplier contacts and item links. Correct
or retire inappropriate entries before enabling the affected workflows.

## Enroll trust and the named administrator

Export **only the public root** to a new file outside the release. This leaves
client trust stores unchanged.

```bash
edge_trust_dir=$(mktemp -d "$HOME/edge-trust.XXXXXXXX")
python3 ops/hospital-edge/export-ca.py "${edge_trust_dir:?}/root.crt"
openssl x509 -in "$edge_trust_dir/root.crt" -noout -sha256 -fingerprint -dates
```

Retain the SHA-256 fingerprint in the independent release record. Verify it on
each receiving device against the operator console over an authenticated
channel separate from the certificate transfer. Enroll the verified CA
in managed OS and browser trust stores. Visit the exact HTTPS hostname with
normal verification. Never bypass TLS warnings. Protect the named volume
`caddy_data` as a [private signing authority](https://caddyserver.com/docs/automatic-https#local-https).
Monitor expiry. A planned CA change requires managed enrollment of the new
root and removal of the old one. Isolate a suspected compromise immediately.

Run `auth-readiness` privately. Check the HTTPS origin and relying party
configuration. For a fresh installation only, select the sole active owner
confirmed by bootstrap. Replace `MAIN` throughout. Stop if the owner is
missing, another account is active or the identity is in doubt.

```bash
hms_edge_compose run --rm --no-deps --pull never -T hms-migrator \
  hms-migrator auth-readiness --facility-code MAIN
edge_owner_id=$(hms_edge_compose exec -T db sh -c \
  'exec psql -XAtq -v ON_ERROR_STOP=1 -v facility=MAIN -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT u.id FROM users u JOIN facilities f ON f.id = u.facility_id
WHERE u.is_active AND f.is_active AND f.code = :'facility'
  AND (SELECT count(*) FROM users WHERE is_active) = 1;
SQL
)
```

Verify the named administrator's identity in person before acknowledging
`--identity-checked`. Use a new private directory outside the release on an
encrypted local filesystem and issue one short-lived setup token.

```bash
edge_setup_dir=$(mktemp -d "$HOME/edge-setup.XXXXXXXX")
hms_edge_compose run --rm --no-deps --pull never -T \
  --user "$(id -u):$(id -g)" --volume "${edge_setup_dir:?}:/handoff" \
  hms-migrator hms-migrator bootstrap-factor --facility-code MAIN \
  --user-id "${edge_owner_id:?}" --identity-checked --token-file /handoff/setup
```

Give the named recipient the token from `$edge_setup_dir/setup` via a secure
handoff separate from the bootstrap password. Retrieve initial credentials in
a private editor. Complete [first enrollment](../../docs/v2/2026-10-17-authentication-policy.md)
at the trusted hostname, including a separate passkey assertion. Change the
initial password, verify a fresh sign-in, retire the handoff file securely
and repeat readiness. Never share a privileged login. Prove onboarding with
separate least-privilege staff identities before accepting workflows.

## Acceptance drill

Use a synthetic installation and representative ward devices. Keep the
local infrastructure running and disconnect the ISP upstream of the LAN.
Repeat the drill before, during and after the outage, including a cold reboot
with WAN absent. Also interrupt WAN during a signed-in session while
the browser reports offline. Verify new reads and refreshes still reach
the server. Capture only aggregate results.

1. Check the services above. Expect healthy database, pooler, API, worker,
   frontend and Caddy. Expect no Redis by default, no public management
   services and only the LAN address on 443 TCP/UDP. Verify PostgreSQL
   settings privately.

   ```bash
   hms_edge_compose exec -T db sh -c \
     'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SHOW shared_buffers; SHOW wal_compression;"'
   ```

2. From an enrolled **LAN workstation**, verify DNS and both transports with
   an [HTTP/3-enabled curl](https://curl.se/docs/manpage.html#--http3-only).
   Set `edge_revision` there too. Expect HTTP 200 over 1.1, 2 and 3
   respectively. Block UDP in an isolated test and confirm TCP fallback.

   ```bash
   edge_origin=https://hms.hospital.example
   for protocol in --http1.1 --http2 --http3-only; do
     curl -q --noproxy '*' "$protocol" --max-time 10 -fsS -o /dev/null \
       -w '%{response_code} HTTP/%{http_version} %{time_total}s\n' \
       "$edge_origin/api/v2/health/ready"
   done
   curl -q --noproxy '*' --max-time 10 -fsS "$edge_origin/build-info.json" |
     python3 -c 'import json,sys; sys.exit(json.load(sys.stdin)["commit"] != sys.argv[1])' "${edge_revision:?}"
   ```

3. Check status only. Anonymous `/api/v2/auth/me` and `/api/v2/patients`
   should return 401. Expect 404 from `/api/v2/metrics`, `/api/v2/ops`
   and `/system/ops`.
   The firewall must deny guest and maintenance networks. For a controlled
   test of the proxy behind that barrier, confirm Caddy returns 403 to a
   non-onsite source even with fabricated forwarding headers. Confirm onsite
   classification on each accepted subnet via authenticated
   `/api/v2/auth/network-access`.
   Investigate source translation instead of broadening trust.
4. With fresh clients, sign in using real authenticators, verify staff setup
   and reset via local delivery, then exercise authorized Registry, Chronicle,
   Ward Board, realtime updates and a persisted write visible after reload.
   Confirm denied accounts cannot see records. Reconcile any unconfirmed
   writes before retry. Verify logout and a different user's sign-in.
5. Rehearse recovery from clock drift, CA loss or expiry, delivery certificate
   expiry and an unavailable authenticator in isolation. Use independently
   verified time, restore the protected CA or replace trust on managed clients,
   and test the reviewed [factor recovery procedure](../../backend-rs/crates/hms-migrator/README.md#commands).
   Never disable certificate, password or passkey checks.
6. Measure LAN round-trip time separately from HTTP elapsed time. Target
   **1–5 ms LAN RTT** under representative load. Compare sample counts,
   loss, p95/p99, response sizes, errors and pool waits against the
   [performance budget](../../docs/performance/performance-budget.md).
   Report hardware, client type, build and aggregate timings only. No request
   captures, identifiers, addresses, screenshots or raw exports.

## Maintenance and recovery

- Follow [Encrypted backup and retry](BACKUPS.md) to capture encrypted
  PostgreSQL dumps locally and optionally sync asynchronously to approved
  R2/S3 storage. During WAN loss monitor free space and oldest unsent backup.
  Keep independent off-node copies, with restore keys separate from the node.
  Back up the private environment, release manifest, CA state and site network
  configuration separately under encryption. Agree acceptable data loss and
  recovery time with the hospital. Restore in isolation and time the full
  drill before accepting the installation or any change.
- Optional [Tailscale SSH](https://tailscale.com/docs/features/tailscale-ssh)
  is for approved maintenance only. Keep a physical console fallback. Use a
  facility-specific device tag, restrict TCP 22 to named operators and add an
  SSH rule in check mode for a dedicated non-root account with only approved
  permissions. Review overlapping grants and require sign-in for each access.
  From the console enable `tailscale set --ssh` on the enrolled node. Verify
  denied users and ports as well as the approved login. Do not expose HMS,
  route subnets or grant Docker access through this account. End sessions,
  disable with `tailscale set --ssh=false` and withdraw temporary grants
  after the window.

For a planned restart, announce downtime, block new requests, allow in-flight
writes to finish, confirm the backup and keep every volume intact. Verify
service ownership before stopping anything. Stop if a writer remains active
or an unrecognized container appears. Use the original approved bundle.

```bash
hms_edge_compose stop --timeout 60 caddy frontend hms-worker hms-api
hms_edge_compose ps --all --format 'table {{.Service}}\t{{.State}}\t{{.Health}}'
python3 ops/hospital-edge/start.py --bundle "${edge_bundle:?}" \
  --sha256 "${edge_manifest_sha256:?}"
```

Plain start requires the project's original `postgres_data` and `caddy_data`
volumes. It checks the current schema, provisioning audit event, facility and
matching deny policy without reprovisioning. A normal Docker restart uses
container restart policies and skips the wrapper's checks. After any reboot
verify the retained CA fingerprint against the independent record, the
running images against the release and the active facility policy. Repeat
the acceptance checks before admitting staff.

| Failure | Recovery |
| --- | --- |
| First setup interrupted before the provisioning audit event | Keep all evidence and volumes. Investigate the incomplete installation in isolation. Never manufacture the marker or run ordinary baseline provisioning to bypass the check. |
| First setup interrupted while applying policy | Keep ingress closed. Confirm the original database volume, completed provisioning, one initial owner, no patients and the intended schema. Only retry the original policy operation before any application or proxy has started. The signing authority volume must be absent or verified empty. Rerun the bootstrap command replacing `--bootstrap` with `--retry-network`. Retain the exact UUID, reason and options. Never guess a new expected version. |
| Startup or trust check fails | Keep writers and ingress stopped. Preserve volumes, release, keys and change record. Resolve the mismatch, then use plain start only with a verified compatible configuration and release. |
| Schema mismatch, incomplete migration or data damage | Do not downgrade binaries against a newer database. Stop and retain the failed state. Use a reviewed compatible forward release or restore a matched prior backup and release on an isolated replacement. Reconcile intervening writes, invalidate unsafe restored sessions and repeat acceptance before switching traffic. Never allow both copies to serve. |

Before using `--retry-network`, confirm from the independent installation
record that setup stopped during the original policy operation and that
Caddy and the application services have never started. Removed containers
and a lost or emptied CA volume can look like a first installation. The
wrapper cannot distinguish those cases. If that history is uncertain, keep
the node isolated and recover the original trust state under review.

This wrapper does not perform in-place schema upgrades, automatic rollback
or destructive restore. Never reset a live installation with `--bootstrap`
or `down -v`. Follow the [schema compatibility guidance](../compose-v2/README.md#realtime-database-sessions)
and require a separately reviewed change plan for migrations.

## Release checks

For local source checks, use the [Rust test setup](../../backend-rs/TESTING.md)
with the repository's Docker Compose PostgreSQL service. Set
`HMS_CARGO_TARGET` to the existing absolute shared target. Run from the
repository root on the development machine.

```bash
./test-dev hms-api/access_contracts edge_lan_contract::
python3 scripts/test-rust.py --target-dir "${HMS_CARGO_TARGET:?}" -- \
  -p hms-migrator --test provision_edge -- --include-ignored
```

The API test uses a synthetic trusted proxy and a software authenticator.
It checks onsite access, offsite denials and a saved change after the API
router restarts. The opt-in recovery test uses the local Docker socket and
the `hms-postgres` container's own dump and restore tools. It transfers a
newly provisioned synthetic installation through a private pipe between two
disposable databases. The [encrypted backup drill](BACKUPS.md#isolated-recovery-drill)
and [onsite outage drill](#acceptance-drill) remain separate release checks.

During release preparation on a dedicated test machine with pytest, Docker,
OpenSSL 3 and the reviewed `caddy:2-alpine` image already installed, run the
operator tests from the repository root. The opt-in TLS test uses an isolated
container and requires curl with HTTP/3 in that image.

```bash
HMS_RUN_EDGE_TLS_TESTS=1 python3 -m pytest ops/tests
```

Check skipped tests individually. These checks do not replace an outage and
restore drill on the target architecture with the actual release bundle.
