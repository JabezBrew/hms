# HMS Load Testing

Status: active performance harness
Owner: Performance Engineering
Last reviewed: 2026-12-17
Scope: k6/Locust load tests, Rust V2 performance regression wrapper, reporter, and baselines.

The active HMS backend is Rust V2. Use `k6-rust-v2-realistic.js` for current
load testing. The older `k6-test.js`, `k6-smoke.js`, `k6-debug.js`, and
`locustfile.py` still target legacy Django `/api/...` paths and should only be
used for explicit legacy-backend work.

The separate Python/Rust comparison [pins its Rust image](python-rust/environment.py)
to revision `733d13fd07f6`. That revision requires `facility_code` set to
`TRIAL` in the comparison fixture’s login body. Current Rust V2 sign-in
accepts email and password only.

The V2 suite is designed to model real hospital use: logged-in concurrent staff,
role-weighted workflows, realistic think time, bounded V2 list endpoints, shared
operational objects, optional synthetic writes, and p99 thresholds from the Rust
V2 performance budget.

## Medium scale CI

Run the local backend performance check from the repository root. It uses
Docker Compose PostgreSQL, PostgreSQL client tools, k6, Node.js and the
[guarded Rust test runner](../../backend-rs/TESTING.md). Configure the
existing shared Cargo target with `HMS_CARGO_TARGET` or the local Git setting
`hms.cargoTarget`. Keep the Compose password in the private test environment.
Leave `HMS_TEST_DATABASE_URL` unset so the runner can isolate and remove the
test database.

```bash
docker compose up -d postgres redis
tests/load/scripts/ci-medium.sh
```

The default free-space floor is 80 GiB. To reproduce a local comparison
with the [isolated test allowance](../../ops/CARGO_BUDGET.md), use
`tests/load/scripts/ci-medium.sh --min-free-gib 70`. The guard checks the
floor during template preparation and test execution.

The command first runs the load harness tests. It then runs the
`phase4_medium` target through `scripts/test-rust.py` with
`--include-ignored --test-threads=1`. This includes role and route
restrictions alongside the workload. An ordinary workspace test run skips
the load test. The integration test serves the API on loopback and
provisions `HMS_PERF_SEED_SCALE=medium`. It verifies 2,500
synthetic performance patients and 8,000 clinical notes across 200 histories.
The fixture counts exclude two baseline patients. It rebuilds Omni Search
and prepares the dashboard before measurement.

The test signs in separate accounts for a nurse, doctor, receptionist, lab
worker, pharmacist, billing worker and administrator. The last two perform
the required WebAuthn ceremony. Only the local k6 child receives their session
tokens. No staging credentials or application URL are needed. The command
clears inherited `HMS_LOAD_*` and `K6_*` options.

Before the first metrics snapshot the fixture warms `GET /api/v2/auth/me` once
for each account. The read-only `medium-ci` scenario runs seven concurrent
virtual users for 100 iterations each with 150 ms between workflows and a
five-minute limit. The measured interval contains 3,798 HTTP requests.
Seven setup identity checks and 350 timed session checks account for 357
server requests to `auth/me`. The nurse records `hms_dashboard_snapshot` on
every iteration. All 100 dashboard trend samples must match successful
server reads, with p95 at most 150 ms and p99 below 250 ms.

The Rust test selects the [medium-ci-v2 query contract](../../docs/performance/performance-budget.md#medium-ci-v2)
for this fixed run. CI requires complete workflow counts, paired server
snapshots, a passing v2 verdict and successful tests. A warning, incomplete
run, failed threshold or missing aggregate fails CI.

### Reading the two query verdicts

The top-level `status` applies to `query_contract: medium-ci-v2`.
`historical_queries` compares the same unadjusted counters with the frozen
[May limits](#guardrails). A successful v2 run still records three May
failures for the warm session endpoint, the version lookup count and the
laboratory group. Other query ceilings, latency and drift budgets, payload
checks, errors, pool pressure and slow SQL rules continue to apply.

| Fixed workload | Required evidence |
| --- | --- |
| 3,797 authenticated requests | One completed session probe on each request and 3,797 durable version queries overall. Only readiness is anonymous. |
| 357 warm session reads | Exactly 357 query events and 357 pool checkouts. |
| Laboratory orders, specimens and results | 100 reads and 200 query events for each route. |
| Laboratory test catalog | 100 reads and 700 query events. Each read includes the session probe, transaction timeout, identity, policy lock, authority, page and final deadline checks. |
| Dashboard | 100 timed successes and zero measured refresh, claimed refresh or enqueue operations. |

The reporter checks the delta of `hms_api_single_session_probe_requests_total`
against every protected route count, including routes outside the latency
table. The server increments this counter only when an individual request
has exactly one completed session probe. A duplicate probe cannot offset
a skipped one.

The loopback fixture also inspects the production telemetry on each
successful protected response. It requires one session probe and checks
the exact query count on the session and four laboratory routes. It passes
only a mismatch count to the reporter. Missing evidence or a nonzero
`medium_queries.request_query_mismatches` blocks the v2 gate.

The reporter checks exact changes in process-wide operation counts. Each
laboratory page query, catalog timeout, identity check, authority check
and final deadline check runs 100 times. The shared
`network.publication.lock` counter must increase by 400. Each
[catalog transaction](../../backend-rs/crates/hms-db/src/care/lifecycle.rs)
takes one policy lock. The other 300 come from the 100 task, 100 alert
and 100 vital sign reads that each call
[nursing access verification](../../backend-rs/crates/hms-db/src/ward/nursing_access.rs).
The Rust access and repository tests verify lock order and access decisions.

### Output

On success, `aggregate=` gives the private path to `aggregate.json`. On a
non-passing reporter verdict, `diagnostic=` gives the private path to
`diagnostic.json` and the command exits nonzero. Earlier failures may have
no artifact. The script removes the other intermediates at exit. A passing
v2 aggregate is specific to the fixed medium workload. The reporter
rejects it as a replacement for the [May baseline](../../docs/performance/rust-v2-performance-baseline.md).
Never publish raw k6 exports, session material,
Prometheus snapshots or reports containing local paths. This local check
measures app-stack regressions. Keep separate evidence for WAN latency and
remote stress capacity.

To test the scripts alone without a database or load traffic, run
`node --test tests/load/scripts/*.test.mjs`.

## Historical staging stress baseline

The [original stress baseline](baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json)
preserves aggregate results from the staging run on `2026-05-20T02:41:52Z`.
It predates the dedicated dashboard trend.
The local medium workload has a different data set, concurrency and network path.

Baseline result:

| Surface | Baseline p99 |
| --- | ---: |
| Auth/me | 44.96ms |
| Patient Chronicle | 62.07ms |
| Omni Search | 91.1ms |
| Patient list | 87.51ms |
| Ward board | 44.87ms |
| Laboratory group | 52.63ms |
| Inventory group | 70.1ms |
| Billing group | 55.18ms |

The baseline also recorded `100,077` checks, `0` failed checks, `0` HTTP
failures, and server metrics showing `/api/v2/auth/me` handled `6,046`
requests with `0` DB queries.

## Safety Rules

- Prefer staging, a temporary clone, or a synthetic-data environment.
- Do not enable writes against production PHI data.
- Do not paste response bodies, patient identifiers, names, notes, or raw URLs
  containing identifiers into issue trackers or chat.
- Use a separate load generator for remote stress or capacity measurements.
  Keep the local CI and smoke tests isolated.
- Watch Grafana/Prometheus during every ramp, stress, and soak run.

## Prerequisites

Install k6:

```bash
brew install k6
```

For manual smoke tests on synthetic data, supply `HMS_LOAD_EMAIL` and
`HMS_LOAD_PASSWORD` through private environment variables. For distinct
accounts use `HMS_LOAD_<ROLE>_EMAIL` and `HMS_LOAD_<ROLE>_PASSWORD` with
`NURSE`, `DOCTOR`, `RECEPTION`, `LAB`, `PHARMACY`, `BILLING` and `ADMIN`.
The medium gate provisions its own role-specific sessions.

Set `HMS_LOAD_FACILITY_CODE` to the facility configured at the target API.
The server determines the facility at sign-in. The k6 login body contains
only email and password. Login and session refresh omit `X-Facility-Code`.

## Rust V2 Runs

Local read-only smoke:

```bash
k6 run \
  -e HMS_LOAD_BASE_URL=http://127.0.0.1:8080 \
  -e HMS_LOAD_FACILITY_CODE=HMS \
  -e HMS_LOAD_PROFILE=smoke \
  tests/load/k6-rust-v2-realistic.js
```

Staging baseline:

```bash
k6 run \
  -e HMS_LOAD_BASE_URL=https://staging.thehms.systems \
  -e HMS_LOAD_FACILITY_CODE=HMS \
  -e HMS_LOAD_PROFILE=baseline \
  tests/load/k6-rust-v2-realistic.js
```

Write-enabled staging run:

```bash
k6 run \
  -e HMS_LOAD_BASE_URL=https://staging.thehms.systems \
  -e HMS_LOAD_FACILITY_CODE=HMS \
  -e HMS_LOAD_PROFILE=baseline \
  -e HMS_LOAD_ENABLE_WRITES=true \
  tests/load/k6-rust-v2-realistic.js
```

OPD rush overlay with arrival-rate pressure:

```bash
k6 run \
  -e HMS_LOAD_BASE_URL=https://staging.thehms.systems \
  -e HMS_LOAD_FACILITY_CODE=HMS \
  -e HMS_LOAD_PROFILE=busy-site \
  -e HMS_LOAD_INCLUDE_OPD_RUSH=true \
  -e HMS_LOAD_OPD_HOLD_RATE=30 \
  tests/load/k6-rust-v2-realistic.js
```

## Profiles

| Profile | Shape | Use |
| --- | --- | --- |
| `medium-ci` | 7 users, 100 iterations each | Isolated medium-scale regression gate. |
| `smoke` | 5 users for 2 minutes | Verify credentials, routing, and basic metrics. |
| `baseline` | 25 users for 15 minutes | Normal small-clinic concurrency. |
| `small-site` | 50 users for 30 minutes | Small facility day-load. |
| `busy-site` | 100 users for 30 minutes | Busy outpatient/inpatient concurrency. |
| `stress` | ramps to 200 users | Find the saturation point. |
| `soak` | 75 users for 1 hour by default | Find memory, pool, cache, and queue drift. |

Override soak duration with `HMS_LOAD_SOAK_HOLD_DURATION=2h`.

## Environment Options

| Variable | Default | Purpose |
| --- | --- | --- |
| `HMS_LOAD_BASE_URL` | `http://127.0.0.1:8080` | API origin, without `/api/v2`. |
| `HMS_LOAD_FACILITY_CODE` | `HMS` | Sent as `X-Facility-Code` on requests with a session. Medium runs also check it against each account’s `auth/me` response. |
| `HMS_LOAD_PROFILE` | `smoke` | One of the profiles above. |
| `HMS_LOAD_WORKFLOWS` | all | Comma-separated subset: `reception,doctor,nurse,lab,pharmacy,billing,admin`. |
| `HMS_LOAD_ENABLE_WRITES` | false | Enables synthetic patient, visit, triage, note, vitals, lab, pharmacy, and billing writes. |
| `HMS_LOAD_INCLUDE_OPD_RUSH` | false | Adds an arrival-rate OPD rush scenario. |
| `HMS_LOAD_DATA_SCALE` | `current-seed` | Labels the dataset scale in k6 tags and logs. Use `small`, `medium`, or `large` only after the environment has actually been provisioned with `HMS_PERF_SEED_SCALE` or an equivalent safe seed. |
| `HMS_LOAD_MEDIUM_SEED_JSON` | unset | Database-derived seed counts for the manual medium regression wrapper. |
| `HMS_LOAD_THINK_TIME_SCALE` | `1` | Lower for faster tests, higher for slower human pacing. |
| `HMS_LOAD_BUDGET_MULTIPLIER` | `1` | Multiplies p99 thresholds when measuring over higher-latency public links. |
| `HMS_LOAD_DEBUG_FAILURES` | false | Logs method, route template, role, and status for failed requests. Never logs bodies. |

## Workflows Covered

- Reception: appointments, patient search, optional registration/check-in/triage.
- Doctor: visit/triage review, patient search, omni search, chronicle, notes, optional clinical note and lab order.
- Nurse: dashboard snapshot, ward board, nursing tasks, alerts, vitals reads, optional vitals writes.
- Lab: test catalog, orders, specimens, results, optional lab order writes.
- Pharmacy: inventory summary/items/locations, dispenses, optional dispense writes.
- Billing: dashboard, invoices, payments, service prices, claims, optional invoice writes.
- Admin: capacity dashboard, staff directory, audit events, deployment capabilities.

## Targets

The script uses Rust V2 p99 budgets by default:

| Surface | Default p99 threshold |
| --- | --- |
| `auth/me` | `<75ms` |
| hot patient lists | `<200ms` |
| dashboard snapshot | `<250ms` |
| patient chronicle | `<300ms` |
| ward board | `<250ms` |
| omni search | `<250ms` |
| laboratory route group | `<300ms` |
| inventory/pharmacy route group | `<300ms` |
| billing route group | `<500ms` |
| clinical/operational writes | `<500ms` |
| error rate | `<1%` |

If the k6 generator runs over a public internet path, use
`HMS_LOAD_BUDGET_MULTIPLIER=1.5` only for client-observed latency. Server-side
Grafana metrics should still be judged against the real Rust V2 budget.

## Observability During Runs

For [Oracle staging](../../ops/free-testing/README.md), keep monitoring
endpoints on the private network.
Monitor these indicators during a remote run.

- request rate and route-level latency,
- 4xx/5xx rate,
- slow routes,
- API CPU and memory,
- Postgres/PgBouncer connections,
- Redis health,
- worker queue depth,
- logs filtered by request id, route template, and status.

The Rust API exposes PHI-safe Prometheus text at `/api/v2/metrics` on the
container network. Do not expose that endpoint publicly.

## Regression Workflow

For a full internal app-stack regression run, run k6 from the VPS or another
machine on the same private network path. Use the same credentials and profile
shape as the baseline unless the change being tested explicitly requires a
different profile.

If you have a private metrics URL available from the runner, capture before and
after metrics so the report can compare counter deltas instead of cumulative API
process counters:

```bash
export HMS_LOAD_BASE_URL=https://staging.thehms.systems
export HMS_LOAD_FACILITY_CODE=HMS
export HMS_LOAD_PROFILE=stress
export HMS_LOAD_DATA_SCALE=current-seed
export HMS_LOAD_METRICS_URL=http://hms-api:8080/api/v2/metrics

tests/load/scripts/run-rust-v2-regression.sh
```

`HMS_LOAD_METRICS_URL` is required for a full regression verdict. Without API
metrics the report is `incomplete`, because DB-query budgets, auth guardrails,
and pool pressure were not evaluated. For a k6-only smoke report, set
`HMS_LOAD_ALLOW_MISSING_METRICS=true`; do not treat that mode as a full
regression pass.

If you already have a k6 summary export, generate the report directly:

```bash
node tests/load/scripts/report-rust-v2-performance.mjs \
  --summary /tmp/hms-load-results/vps-edge-https-stress-after-auth-invalidation-cache.json \
  --metrics-after /tmp/hms-load-results/api-metrics-after.prom
```

The report decides pass/fail from:

- k6 `checks` failure rate,
- `http_req_failed` and HMS application error rates,
- custom hot-route p99 absolute budgets and drift from the committed baseline,
- route-level DB queries/request from `hms_api_http_db_query_count_sum`,
- pool snapshot pressure from SQLx pool gauges when metrics are supplied,
- guard query counters such as `auth.user_auth_versions_for_facility`.

Report status meanings:

- `pass`: all budgets and baseline-drift tolerances passed.
- `warn`: route p99 has drifted meaningfully from the committed baseline but has
  not crossed the fail threshold or absolute budget.
- `fail`: checks, errors, p99, query budgets, or guardrails crossed a hard
  failure threshold.
- `incomplete`: required evidence was missing, such as API metrics or matching
  route counters.

The default p99 drift tolerance warns at `>1.2x` the committed baseline and
fails at `>1.5x` the committed baseline. Absolute route p99 budgets always fail.

Keep raw diagnostics private and temporary. Retain only reviewed aggregates
for comparisons.

## Internal Versus User Latency

This harness is for internal app-stack speed: k6 running close to the API, over
the VPS edge or private Docker network, with server metrics from the API
container. It is the right tool for catching Rust API, SQL, cache, pool, and
route-regression problems.

Laptop-to-VPS and real-user latency are different measurements. They include
local ISP routing, TLS connection setup, browser scheduling, frontend render
work, device speed, and geographic distance. Use browser RUM, synthetic browser
checks, and regional probes for that class of latency. Do not claim production
user latency from this k6 baseline alone.

## Data-Scale Profiles

Use the [medium CI command](#medium-scale-ci) to create and measure a fresh
medium fixture. For separate synthetic environments, the
[migrator](../../backend-rs/crates/hms-migrator/README.md) accepts
`HMS_PERF_SEED_SCALE=small|medium|large` outside production.
`HMS_LOAD_DATA_SCALE` labels a workload and never provisions data.

For manual medium runs, `run-rust-v2-regression.sh` additionally requires
a fresh private output directory, `HMS_LOAD_METRICS_URL`, and
`HMS_LOAD_MEDIUM_SEED_JSON` from the measured database. The seed file
holds only `scale`, `patients` and `clinical_notes`. Derive both counts from
the synthetic fixture rows. A hand-written label or a shared administrator
account cannot establish medium performance. Medium profiles require all
seven read-only workflows with distinct accounts. Shared credentials,
workflow filters, writes and the OPD overlay are unavailable. Use the
isolated CI command for privileged accounts that require WebAuthn. Keep both
metrics snapshots and all role checks enabled. Use only a passing
`aggregate.json` for review.

## Guardrails

The manual wrapper and default reporter keep the May query limits. The
isolated Rust test explicitly passes `--query-contract medium-ci-v2`
alongside the fixed profile, k6 exit status and the response checks from
the fixture. Other profiles cannot use it.

The [May stress baseline](baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json)
allows zero database queries for warm `GET /api/v2/auth/me` and zero
`auth.user_auth_versions_for_facility` queries across the run. The
[current access contract](../../docs/v2/2026-10-15-phase-three-verification.md)
requires a durable version lookup even on a cache hit. The
[auth clock test](../../backend-rs/crates/hms-api/tests/access_contracts/auth_clock_contract.rs)
checks that lookup. Warming each session preserves the probe. The
[Phase 2 comparison](../../docs/performance/2026-12-16-challenged-networks-phase-2.md#doctor-smoke-comparison)
also found query overages on several routes. The
[performance contract](../../docs/performance/performance-budget.md#regression-status-rules)
retains the historical failures alongside the separate v2 decision.

- The May guard uses the job name `dashboard.refresh_snapshot`. The
  isolated v2 run also checks actual query counters for
  `dashboard.refresh_projection`, `dashboard.refresh_claimed_projection`
  and `dashboard.queue_projection_refresh`. The seed creates the initial
  projection before the first scrape.
- Hot list endpoints must remain bounded and cursor-paginated.
- Chronicle and omni search must be rerun after larger seeded datasets exist.
- Pool gauges in the report are snapshots. Use Grafana/Prometheus range panels
  to prove peak pool pressure during a stress run.
