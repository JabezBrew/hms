# HMS V2 Rust Testing Architecture

`backend-rs/` is the active HMS V2 backend. Tests should prove Rust-native
interfaces and clinical safety invariants; they should not copy Django test
counts or Django test shapes.

## Test Layers

| Layer | Primary seam | Location | Use for |
| --- | --- | --- | --- |
| Invariant/unit | Pure domain and policy functions | `crates/hms-domain/src/**`, `crates/hms-access/src/**`, small `#[cfg(test)]` modules | State rules, projection rules, guard decisions, cursor helpers, PHI-safe label sanitizers. |
| Policy matrix | `hms-access` guards and decisions | `crates/hms-access/src/lib.rs` tests, later `crates/hms-access/tests/*.rs` when large | Missing facility, wrong facility, disabled feature, missing permission, patient visibility, offsite write blocks, high-risk reauth, and active-authority grants/denials. |
| Repository contract | `hms-db` sqlx repositories against Postgres | `crates/hms-db/tests/*_repository/` and standalone targets in `tests/` | Facility-scoped SQL, bounded lists, transaction safety, invalid transitions, append-only ledgers, migration/provisioning idempotency. |
| API workflow contract | Axum handlers/services through `TestApp` | `crates/hms-api/tests/*_contracts/`, standalone targets in `tests/`, and `tests/api_contract/` | Runtime wiring: extract `RequestContext`, call shared guards, return least-privilege payloads, preserve auth/session behavior. |
| End-to-end journey | A small cross-module clinical path | One or two `journey` modules under `hms-api/tests/api_contract/<domain>/` | Admission-to-discharge, lab order-to-result, invoice-to-receipt, stock movement-to-controlled register. Keep these few. |
| Safety/performance regression | Observability, pagination, payload/query budgets | `hms-observability` unit tests, hot API contract tests, focused DB tests | PHI-safe metrics/log labels, route-pattern metrics, bounded pages, cursor correctness, query-count proof points, payload size budgets. |

## Naming

- Unit/policy tests name the invariant: `offsite_write_requires_onsite_context`.
- DB tests name the repository contract:
  `admission_case_invalid_transitions_fail_without_partial_writes`.
- API tests name the workflow contract:
  `patients_hot_list_clamps_limit_and_preserves_cursor_shape`.
- Journey modules can be broad, but should be rare and named as journeys:
  `ward_admission_and_nursing_workflows_are_patient_access_scoped`.

## Choosing a Seam

- Use `hms-access` when the question is "should this actor be allowed?"
- Use `hms-db` when the question is "does Postgres enforce the repository
  contract under real rows, transactions, and facility scope?"
- Use `hms-api` when the question is "is the handler wired to context,
  guards, DTOs, status codes, and middleware correctly?"
- Use an end-to-end journey only when the risk is in cross-workflow
  composition. Do not turn every happy path into a journey test.

## Test Support

- DB/domain setup belongs in `hms-db::test_support`:
  `TestDatabase`, `TestDb`, `ScenarioBuilder`, and scenario records.
- API-only helpers belong in `crates/hms-api/tests/support/mod.rs`:
  `TestApp`, `Actor`, request helpers, response assertions, cursor assertions,
  and PHI-safe text assertions.
- Keep helpers explicit. A test should still show the patient, facility,
  workflow state, and unsafe transition being proven.
- Do not add production-only bypasses, feature flags, or weakened auth paths for
  tests.

## API Contract Layout

Large API contract suites should be module-ready:

```text
crates/hms-api/tests/ward_contract.rs
crates/hms-api/tests/api_contract/ward/
  mod.rs
  journey.rs
  ward_admin.rs
  bed_management.rs
  admission_cases.rs
  discharge_cases.rs
  nursing_tasks.rs
  mar.rs
  observations_monitoring.rs
  handoff.rs
  ward_stock.rs
```

The API and database crates each group integration tests by access, clinical
workflows, and operations. Each suite has a `main.rs` that declares its test
modules. Add related tests to those modules or declare a new module in the
matching suite. Cargo links the shared dependencies once per suite. Some
targets run separately for process isolation or because existing verification
commands select them by name.

During development, select the integration executable with `--test`, then
pass the module name followed by `::` to run that module's cases. A name
filter alone still asks Cargo to build the package's other test executables.
From the repository root with `HMS_CARGO_TARGET` set to the existing absolute
shared target path, run

```bash
python3 scripts/cargo-budget.py --target-dir "$HMS_CARGO_TARGET" -- test -p hms-api --test clinical_contracts clinical_notes_contract::
python3 scripts/cargo-budget.py --target-dir "$HMS_CARGO_TARGET" -- test -p hms-db --test clinical_repository clinical_notes::
```

## Running Suites

From `backend-rs/`:

```bash
cargo fmt --all --check
cargo test -p hms-access -p hms-observability
cargo test -p hms-db --test ward --test patients
cargo test -p hms-api --test patients_contract --test ward_contract --test telemetry
cargo test --workspace
```

High-risk suites before cutover:

```bash
cargo test -p hms-access
cargo test -p hms-db admission -- --nocapture
cargo test -p hms-db inventory -- --nocapture
cargo test -p hms-db billing -- --nocapture
cargo test -p hms-db laboratory -- --nocapture
cargo test -p hms-api --test auth_contract --test patients_contract --test ward_contract
```

Rust DB-backed tests should run against the root Docker Compose `postgres`
service. Start it with `docker compose up -d postgres redis`, then keep any
client-tool password in a private shell environment; do not commit or print DB
passwords. Without `HMS_TEST_DATABASE_URL`, the `hms-db` test support uses
`createdb`/`dropdb` to create isolated `hms_v2_test_*` databases on
`127.0.0.1:5432`. `HMS_TEST_DATABASE_URL` is only for explicitly pinning tests
to a supplied database, and agents should not depend on a machine-local
temporary Postgres cluster for normal HMS verification.

For the full local suite, run this from the repository root after starting
Compose. The runner connects to loopback PostgreSQL as `postgres` using
`HMS_TEST_DATABASE_PASSWORD`, `PGPASSWORD`, or the local Compose default.

```bash
python3 scripts/test-rust.py --target-dir "$HMS_CARGO_TARGET" -- --workspace --no-fail-fast
```

The runner applies the current migrations and the synthetic Hospital baseline
once, closes connections to the template, and gives each ordinary Hospital
fixture a separate PostgreSQL database cloned from it. Fresh-install, historical
migration and custom-provisioning fixtures still build their required state.
The runner removes its databases on completion, failure or a handled interrupt.
Both Cargo invocations use the storage guard. Tests default to two threads and
honor `RUST_TEST_THREADS`.

For one or two cases, the focused commands above can start directly with the
storage guard and avoid preparing a template. Explicit pinned-database runs
use that direct path and should run serially. Cargo's test profile optimizes
Argon2 so fixtures and HTTP logins use production password parameters.

## Failure Locality

- Keep one assertion cluster per invariant. If one test proves admission
  activation, do not also prove cash-session closure there.
- If a journey test fails, add or move the sharper assertion down to `hms-db` or
  `hms-access` before expanding the journey.
- Preserve existing assertions when splitting large files. Move first, sharpen
  second.
- Do not hide failures behind broad helper names like `setup_everything`.
  Helpers should build named clinical states: registered patient, ward bed,
  admission case, lab order, stock item, invoice, or cash session.
