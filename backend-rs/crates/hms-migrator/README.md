# hms-migrator

Status: active
Owner: Database/Operations Engineering
Last reviewed: 2026-06-01
Scope: migration and provisioning command entrypoint.

## Purpose

`hms-migrator` applies Rust V2 migrations and runs provisioning/seed paths used
for local development, staging, demo data, and performance data.

## Entrypoint

- `src/main.rs`: command binary.

## Commands

- `hms-migrator`: apply migrations and optional provisioning/seed work.
- `hms-migrator provision-edge`: first installation through the
  [Hospital Edge wrapper](../../../ops/hospital-edge/README.md) only. Requires
  an empty, quiescent database, two direct connections, `HMS_ENV=production`,
  `HMS_PROVISION_BASELINE=true`, and the generated facility and administrator
  settings. The wrapper sets `HMS_DEPLOYMENT_PROFILE` to `clinic` for Outpatient
  or `hospital` for Hospital. Other values are refused. It omits fixture accounts,
  rejects demo, performance and extra operator grants, and records
  `hospital_edge.provisioned` in the audit log after search initialization.
  The wrapper checks this marker, facility code and deployment profile
  before configuring network access. Preserve all three when restoring.
  A failed or interrupted installation requires private
  review. Never run the ordinary baseline to resume an edge installation.
- `hms-migrator check-db`: connect with `HMS_DATABASE_URL`, run `SELECT 1`, and
  print only a redacted target summary. Deploy scripts use this before
  migrations.
- `hms-migrator schema-compatibility`: print only the committed, explicitly
  registered breaking-schema epoch (`0` or a registered epoch through
  `202612210087`). The bounded read-only
  probe takes SQLx's actual migration lock and fails closed on concurrent
  migration, incoherent metadata or timeout. It does not apply migrations,
  provision identities or declare a runtime compatible. Deployment compares this
  result with the release's explicit runtime declaration before starting writers
  or restoring an old runtime. See
  `docs/v2/2026-10-17-runtime-schema-compatibility-scope.md`.
- `hms-migrator configure-network`: explicitly bootstrap/recover a facility
  network policy after migrations. Requires `--facility-code`, repeated
  `--onsite-cidr`, `--offsite-mode`, `--expected-version`, `--request-id`, and
  `--reason-stdin`; none has an implicit access-granting default. Output contains
  only version, range count, and replay status. See
  [access contract rules](../../../docs/contracts/README.md#access-contract-rules)
  for the reviewed operator contract.
- `hms-migrator auth-readiness --facility-code ...` confirms the facility
  and reports password authentication with MFA disabled.
- `bootstrap-factor` and `retire-factor` are unavailable in this release.
  Ordinary account provisioning and password replacement remain available.

## Related Code

- `../../migrations/`: SQL migration files.
- `../hms-db/src/migrate.rs`: migration helper logic.
- `../hms-db/src/provision.rs`: baseline, demo, and performance provisioning.

## Seed Modes

- Baseline provisioning is controlled by HMS provisioning env.
- Use the [five clinical cases](../../../docs/v2/rust-v2-demo-seed.md) for local demos. Set `HMS_ENV=development` and `HMS_DEMO_SEED_PROFILE=clinical` once on a fresh loopback Hospital database. The seed publishes no network policy. Development allows ordinary authorised work until an administrator publishes a policy.
- Performance seeding uses `HMS_PERF_SEED_SCALE`.

Do not treat `HMS_LOAD_DATA_SCALE` as the seed-size control; it is a load-run
label.

## Invariants

- Production safety checks must block unsafe demo/performance seeding.
- Migrations should be forward-safe and accompanied by restore/rollback notes
  when deploy risk is meaningful.
- Fresh database provisioning should stay testable.

## Verification

Run from `backend-rs/`:

```bash
cargo test -p hms-db --test migrations
cargo test -p hms-db --test provision_demo_seed
cargo test -p hms-migrator --test provision_edge
```

### Current runtime and historical upgrades

Use the [runtime schema declaration](../../../ops/compose-v2/runtime-schema-epoch)
for the current release. The API and worker require epoch 087 for staff
workspace roles, including the monitoring plans from 086, observation rounds
from 085, Chronicle access policy from 084 and their predecessors.
The read-only probe can report a historical epoch during an upgrade. The
deployment checks still decide whether a runtime can start.

Laboratory epoch 033 extended the chain through `202611030033`. Fixtures
retain epoch 032 as a historical upgrade input.

### Ordered-definition epoch

Epoch 034 requires matching checksums, snapshot columns, defaults, checks,
functions and row and statement guards after all predecessor checks. It
preserves original clinical rows and marks old links unknown. It never
backfills today's catalog into historical observations.
