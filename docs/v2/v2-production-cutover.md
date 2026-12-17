# HMS V2 Production Cutover Readiness

HMS V2 uses the Rust backend in `backend-rs/`, the React/Vite frontend in
`frontend/` and generated JavaScript `/api/v2` helpers.

Use [Oracle staging](../../ops/README.md) to exercise releases with synthetic
data. A passing staging run does not establish onsite readiness.
[Hospital Edge](../../ops/hospital-edge/README.md) has a separate installation,
restart and recovery procedure. Keep staging and facility hosts separate.

## Required Services

- `hms-api` serves `/api/v2/*`.
- `hms-worker` runs background jobs and operational heartbeats.
- `hms-migrator` handles migrations and provisioning.
- `frontend` serves the React/Vite build.
- `db` and `pgbouncer` provide PostgreSQL and connection pooling.
- `caddy` routes frontend and API traffic. Oracle uses Cloudflare Tunnel
  for external access. Hospital Edge terminates private HTTPS on the LAN.
- Include Redis when the selected runtime profile requires it.

## Cutover Gates

1. Follow the [prebuilt release guide](../../ops/free-testing/PREBUILT_RELEASES.md)
   for Oracle or the onsite runbook for Hospital Edge.
2. Validate the private environment and effective Compose model. Replace any
   placeholders during initial setup, keep private configuration at mode
   `0600` and preserve existing credentials and records on upgrades.
3. Confirm the intended host identity, database connectivity, current schema,
   candidate runtime compatibility and recovery anchors. Verify a PostgreSQL
   backup before migrating an existing installation.
4. Verify the API and worker database routes using redacted host and port
   checks. Keep internal metrics private.
5. Complete a restore drill before first real-client cutover. Use a safe,
   isolated target with explicit authorization and verify post-restore readiness.

## Deployment Proof Sequence

Run local checks on the reviewed commit first. For Oracle, run
`./deploy --dry-run` to inspect the plan. Once the release is authorized,
run `./deploy` from the repository root. The release uses the local Git
archive and verified ARM64 images. A push and a server-side Git checkout
are unnecessary. For Hospital Edge, follow its installation and acceptance
drills on the facility LAN.

Collect the following evidence without secrets, request bodies or patient data.

1. Record the source branch and full commit. Compare the release manifest,
   actual container image identities and served frontend build with the
   reviewed release.
2. Record successful Compose validation, migrator connectivity and schema
   checks, the deploy result and verified backup location in the private
   operations record.
3. Confirm the required containers are healthy or running as expected,
   including the tunnel for Oracle staging and Redis when selected.
4. Verify `/api/v2/health/ready` through the intended access path. Confirm
   anonymous requests to protected endpoints are denied and perform the
   [authenticated smoke checks](../runbooks/README.md#standard-smoke-checks).
5. Record restore drill evidence, post-restore readiness and the compatible
   recovery release. If the schema is incompatible or unknown, preserve
   backups and release artifacts and follow the recovery procedure before
   restarting writers.

## Contract Boundary

The production V2 path must not call Django endpoints or preserve Django auth,
session, admin, or old data shapes. Frontend route-level list fetching must
continue to use generated `/api/v2` clients, bounded cursor pagination, and
AbortSignal-aware calls.

## Removed From First Cutover

- No standalone `frontend-v2` TypeScript application. `frontend/` remains the
  product UI runtime.
- No FHIR endpoints, record export bundles, consent access tokens, or
  cross-facility record exchange.
- No AI/copilot workflows.
- No onboarding runtime.

FHIR/export/cross-facility work must not be added to the cutover path until a
later approved spec defines recipient identity, consent linkage, minimum export
payloads, retention/expiry, revocation behavior, audit review, alerting, and
breach-response ownership.

## Future Stub Boundary

These areas are named only to keep fail-closed product boundaries visible. Do
not add routes, generated clients, or deployment checklist items until a
separate approved spec exists.

- FHIR interoperability: resource subset, trust model, validation, async sync,
  conflict handling, PHI minimization, retries, and audit review.
- Export bundles: recipient identity, consent linkage, payload minimums,
  expiry, revocation, approvals, download controls, and breach ownership.
- Cross-facility exchange: facility trust, patient matching, grant lifecycle,
  emergency exceptions, routing, revocation, and audit escalation.
- AI/copilot: provider, data residency, retention, clinical review, liability,
  safety controls, and cost ceilings.
- Onboarding runtime: tenant bootstrap authority, first-admin proofing, seed
  data limits, billing handoff, rollback, and deprovisioning.
