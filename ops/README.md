# HMS operations

## Oracle staging

Run `./deploy` at the repository root on the operator's Mac to release a
reviewed, tested commit to Oracle staging. Local commits and pushes do not
trigger deployments. Read the [one-time setup and commands](oracle/README.md)
before the first run. Use `./deploy --dry-run` for a local preview.

The staging host is an Ubuntu ARM64 VM reached over Tailscale SSH. Cloudflare
Tunnel serves `staging.thehms.systems` with Cloudflare Access by default.
Use synthetic data only. The deployment uses a maintenance window to drain
writers and migrate the database.

- [Host, origin and tunnel setup](free-testing/README.md)
- [Offline ARM64 bundle, backup, recovery and retention](free-testing/PREBUILT_RELEASES.md)
- [Shared Compose services and database maintenance](compose-v2/README.md)

## Hospital Edge

Follow the [Hospital Edge runbook](hospital-edge/README.md) for a new
single-facility LAN installation. It uses the shared Compose kit with private
HTTPS, offline delivery and explicit onsite policy. Use its own startup and
recovery procedures. Keep staging and hospital deployments on separate hosts.
The root deployment command targets Oracle only.

## Checks

Use [the ops suite](tests/README.md) from the repository root with
`.venv/bin/pytest ops/tests`. Follow [the Cargo storage policy](CARGO_BUDGET.md)
for local backend checks. Never commit private settings or deployment secrets.
Verify actual running image identity, frontend commit and readiness after a
release. Preserve rollback anchors and keep all smoke reports PHI-safe.
