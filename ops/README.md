# HMS Operations

Status: active
Owner: Operations
Last reviewed: 2026-12-16
Scope: deployment, rollback, and operations tooling under `ops/`.

## Current Role

The active deployment is the Oracle Cloud Always Free Ubuntu ARM64 VM +
Cloudflare Tunnel at `staging.thehms.systems`, operated over Tailscale SSH.
Use [`free-testing/PREBUILT_RELEASES.md`](free-testing/PREBUILT_RELEASES.md)
for routine offline Mac-built ARM64 releases and
[`free-testing/README.md`](free-testing/README.md) for host and tunnel setup.
`compose-v2/` is the reusable Rust V2 single-VM Compose kit used by the Oracle
profile and generic client VPS shapes. `gcp-staging/` and Hetzner are inactive
historical/reference kits; `hetzner-client-vps/` is legacy Django material.

For a new single-facility LAN installation, follow the
[Hospital Edge runbook](hospital-edge/README.md). It layers private HTTPS,
offline image delivery and an explicit onsite policy over the base Compose kit.
Use its own startup and recovery steps. Keep staging and hospital deployments
on separate hosts.

## Map

| Path | Role |
| --- | --- |
| `free-testing/README.md` | Oracle Always Free or existing-computer synthetic solo-testing runbook; Cloudflare Tunnel/Access domain setup. |
| `free-testing/PREBUILT_RELEASES.md` | Exact-commit local ARM64 images, offline transfer, source staging, disk admission and scoped retention. |
| `../deploy` / `deploy.sh` | GCP staging deploy and edge-verification front door. |
| `gcp-staging/README.md` | earlier GCP staging/perf-lab topology, dated smoke evidence, rollback anchors, cost guardrails. |
| [`hospital-edge/`](hospital-edge/README.md) | Linux ARM64 or x86_64 LAN node, private CA enrollment, offline bootstrap, outage drills and encrypted backups. |
| `compose-v2/` | reusable Rust V2 single-VM Docker Compose deployment kit and rollback reference. |
| `hetzner-v2/` | deprecated compatibility shims that forward to `compose-v2/`. |
| `hetzner-client-vps/` | legacy Django deployment kit; do not use for new Rust V2 deploys. |
| `create-client-deployment.py` | client deployment generator/helper. |
| `tests/` | Python tests for deployment scripts, Caddy routes, tracing config, monitoring config. |
| `CARGO_BUDGET.md` | local shared Cargo target admission, cross-worktree storage guard, lightweight tests, and coordinator-only heavy execution. |

## Rust V2 Compose Kit

For free solo testing, follow [`free-testing/README.md`](free-testing/README.md)
and use `ops/free-testing/deploy.sh`. It merges the base kit with a loopback
HTTP origin and a Cloudflare Tunnel connector. This route does not use the GCP
front door or Cloud SQL override.

For the retained GCP staging path, use the root front door:

```bash
./deploy staging
```

Use `./deploy --in-place` only when already SSH'd into `/opt/hms` on the VM, and
`./deploy verify` for a quick GCP edge check. `./deploy staging` refuses dirty
working trees by default; use `./deploy staging --ignore-dirty` only when the
intended release is the committed `HEAD` snapshot and local changes should be
ignored. The override still refuses dirty deploy control scripts. The
lower-level scripts remain available for incident debugging and reusable client
VPS shapes.

`compose-v2/` contains:

- `compose.yml`
- `Caddyfile`
- `deploy.sh`
- `backup-postgres.sh`
- `restore-postgres.sh`
- `env.example`
- `monitoring/prometheus.yml`

## Legacy Kit

`hetzner-client-vps/` contains the older Django deployment path:

- Caddy/Docker Compose files
- Django-oriented deploy/backup/restore scripts
- env example

Use it only for legacy reference.

## Invariants

- Never commit private env files or deployment secrets.
- Verify the actual remote branch/commit and health endpoint after deploys.
- Preserve rollback anchors before destructive restore/migration work.
- Public smoke reports must be PHI-safe.
- Ops and metrics endpoints must not be publicly exposed without access control.

## Tests

Run from repo root:

```bash
pytest ops/tests
```
