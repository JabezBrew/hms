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

For development, `./test-dev PACKAGE/TARGET [SELECTOR]` builds and runs one
test executable under the Cargo guard. Use `lib` for library unit tests. A
fully qualified test name selects one exact case. A module path ending in
`::` selects its cases. Omitting the selector runs the whole named executable.
The command reports Cargo build time, test execution time and end-to-end wall
time. It exits unsuccessfully when no test ran. From the repository root, set
`HMS_CARGO_TARGET` to the absolute path of the existing shared target or pass
that path with `--target-dir`. Database-backed cases use local isolated
databases. The default of two test threads matches the full-suite runner and
can be changed with `RUST_TEST_THREADS`.

```bash
./test-dev hms-domain/lib billing::tests::billing_get_query_preserves_patient_filter
./test-dev hms-api/clinical_contracts clinical_notes_contract::
./test-dev hms-db/clinical_repository clinical_notes::
```

### Local edit-to-result measurements

On 2026-12-08, an arm64 Mac ran these cases from an isolated checkout of
`362e820bc` with a warm shared target and the 80 GiB floor. Each timed
invocation followed a source change, including each module invocation.
The command alternated applying and reverting the edit. The table gives
median wall seconds across three successful runs, with the range in parentheses.
The final column is a separate, single unchanged-source control.

| Production edit and affected module | One test (10 s target) | Module (30 s target) | One test, unchanged |
| --- | ---: | ---: | ---: |
| Billing list limit in `hms-domain` (3 tests) | 13.1 (13.1–13.4) | 13.3 (13.2–13.5) | 3.5 |
| Template search SQL in `hms-db` (11 tests) | 30.6 (29.6–30.8) | 39.8 (36.0–42.7) | 5.6 |
| Clinical note recording service in `hms-api` (6 tests) | 62.4 (58.0–75.3) | 69.5 (63.0–72.6) | 5.5 |

The domain edit capped the billing list page size during query conversion.
The single test built in 9.36–9.48 s, with test execution below 0.01 s.
The SQL edit switched the note-template title predicate from `lower/LIKE` to
`ILIKE`. The selected test checked escaped wildcards, filtering and pagination
against PostgreSQL 15 in Docker with a RAM-backed data directory. Its three
post-edit Cargo builds took 23.6–24.8 s and test execution took 1.90–1.94 s.

The API edit moved response mapping into the successful note-recording result.
The selected HTTP contract exercised recording, amendment, history and the
receipt. Its post-edit builds took 51.6–68 s and the test itself took
1.75–2.20 s. The guard enforced the same floor throughout. Both database-backed
modules used isolated databases and the command's default of two test threads.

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

For one or two cases, `./test-dev` can start directly with the storage guard
and avoid preparing a template. For an explicitly pinned database, invoke
`scripts/cargo-budget.py` directly and run serially. Cargo's test profile
optimizes Argon2 so fixtures and HTTP logins use production password parameters.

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
