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

### Change-based development tests

Run **`./test-dev`** at the repository root after editing. Use `./test-dev --plan`
to see the test commands and the files that selected them without starting Cargo
builds or a database. On `main`, the command compares the current files with
`HEAD`, including staged, unstaged and untracked work. On a feature branch with
a local `main`, the comparison starts at their merge base and includes branch
commits. Use `--base REV` for another comparison point.

The runner resolves Cargo targets, Rust module declarations and `#[path]`
aliases. Edits confined to recognized test functions select their qualified
cases. Shared integration helpers select their owning executables. Reviewed
production function mappings cover billing query conversion, clinical note
recording, note template search and preview. Other production edits select
the owning crate and its transitive workspace dependents. Migrations, Cargo
manifests and the lockfile select the full workspace through the isolated
database runner. Overlapping selections run once. Test-runner edits also
select the corresponding Python regression suites. Frontend and legacy Django
tests use their own commands.

Selection follows the default Cargo test configuration. It uses source
ownership and known regression tests to give fast development feedback.
Shared changes can select the whole suite, and release verification still uses
the full runner.
To use the same target in every worktree, set the repository-local default
once with `git config --local hms.cargoTarget /absolute/path/to/existing/shared-target`.
`HMS_CARGO_TARGET` and then `--target-dir` override that setting.

For an explicit choice, `./test-dev PACKAGE/TARGET [SELECTOR]` builds and runs one
test executable under the Cargo guard. Use `lib` for library unit tests. A
fully qualified test name selects one exact case. A module path ending in
`::` selects its cases. Omitting the selector runs the whole named executable.
The command reports Cargo build time, test execution time and end-to-end wall
time. It exits unsuccessfully when no test ran. From the repository root, set
`HMS_CARGO_TARGET` to the absolute path of the existing shared target or pass
that path with `--target-dir`. Database-backed cases use local isolated
databases. This focused command defaults to two test threads and honors
`RUST_TEST_THREADS`.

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
Both Cargo invocations use the storage guard. The full-suite runner uses up to
eight test threads, capped by the available CPU count. Set `RUST_TEST_THREADS`
for an explicit limit. Cargo continues to compile with one job. To select a
70 GiB free-space floor for this run, pass `--min-free-gib 70` before `--`.
The default floor is 80 GiB.

For one or two cases, `./test-dev` can start directly with the storage guard
and avoid preparing a template. For an explicitly pinned database, invoke
`scripts/cargo-budget.py` directly and run serially. Cargo's test profile
optimizes Argon2 so fixtures and HTTP logins use production password parameters.

### Full-suite profile on Apple Silicon

On an 11-CPU Mac with PostgreSQL 15.15 in Docker, the two-thread baseline
spent 335 seconds of 691 seconds of test execution in the clinical, operations
and access API suites. In a controlled trial, the same 41 referral tests took
24.3–25.2 seconds with two threads, 15.1 with four, 12.4 with six and 11.3
with eight. Database-backed cases kept their isolated fixtures.

Process samples from the access and clinical suites also showed SQLx spending
CPU time deriving SCRAM keys for new PostgreSQL connections. With test-profile
optimization for `sqlx-postgres` and `sha2`, median connection time fell from
26.1 ms to 3.5 ms over 60 fresh connections per build against the same server.
At p95 it fell from 27.8 ms to 4.7 ms. Both builds used the same authentication
exchange and server work factor.

All three full runs used the 70 GiB floor and `--workspace --no-fail-fast`.
The same 1,329 tests passed in 75 harnesses each time. Execution sums the
times reported by the test harnesses. End-to-end timing starts with local
PostgreSQL and Redis already running and includes template setup, Cargo and
cleanup.

| Full run | Test execution | End to end |
| --- | ---: | ---: |
| Two-thread baseline, including a rebuild | 11m 31s | 16m 26s |
| Optimized, including relinking | 4m 48s | 7m 42s |
| Optimized, warm build | 4m 49s | 5m 04s |

On the warm run, the clinical, operations and access API suites took 38, 35
and 28 seconds respectively. Both optimized runs finished with zero test
databases remaining and a lowest observed free-space sample of 77.38 GiB.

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

## Verify staff workspaces with distinct accounts

Build the matching API and migrator through the shared Cargo guard and build
the frontend. Start the Docker Compose PostgreSQL service. The role fixture
uses argon2-cffi from the local `backend/.venv` for disposable password hashes.
Run from the repository root on the managed Mac.

```bash
python3 "$HOME/.codex/bin/browser-test.py" -- python3 scripts/test-facility-browser.py --target-dir "$(git config --local hms.cargoTarget)" --roles
```

Each profile gets a fresh database and eight separate password-only accounts.
The doctor and nurse have identical grants, features and visibility. The
runner checks the authenticated identity on login, refresh and profile reads,
the landing page and menu, recovery from a denied workspace, and navigation
through Settings on desktop and mobile. Credential inputs
travel by private pipe. Each browser context is closed and the disposable
database is dropped after its run. No existing site or account is used.
