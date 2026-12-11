# hms-worker

Status: active
Owner: Backend/Operations Engineering
Last reviewed: 2026-06-01
Scope: background worker runtime.

## Purpose

`hms-worker` processes dashboard projection refreshes, due standing stock
requisitions, and authorized appointment schedule publications. It exposes
worker health and metrics.

## Entrypoint And Loop

| File/function | Role |
| --- | --- |
| `src/main.rs` | worker binary bootstrap, DB pool setup, polling loop, metrics server. |
| `process_dashboard_projection_jobs` | locks dashboard projection jobs, refreshes projections, marks jobs complete/failed. |
| `src/standing_stock.rs` | polls the bounded standing stock scheduler. |
| `refresh_worker_metrics` | emits worker/database/job metrics. |
| `spawn_metrics_server` | serves worker health and metrics endpoints. |

## Dependencies

- `hms-db` for database connection and dashboard projection job operations.
- `hms-observability` for logging/tracing setup.
- Runtime env:
  - `HMS_DATABASE_URL`
  - `HMS_WORKER_DATABASE_MAX_CONNECTIONS`
  - `HMS_WORKER_POLL_INTERVAL_SECONDS`
  - `HMS_WORKER_JOB_BATCH_SIZE`
  - `HMS_WORKER_METRICS_LISTEN_ADDR`
  - `HMS_APPOINTMENT_SCHEDULER_SERVICE_ID` (optional)

## Invariants

- Dashboard projection jobs must be safe to retry through DB job state.
- Claims use a 120-second lease. Abandoned claims are recovered by the next
  worker poll, and a job is retired after three attempts. Completion and failure
  are fenced to the current worker, attempt, and unexpired lease.
- Projection refreshes time out after 60 seconds, before their claim expires.
  Refresh transactions also set PostgreSQL statement, lock, and idle transaction
  timeouts to 25, 3, and 30 seconds respectively. These are local transaction
  settings, so a dropped client future cannot leave unbounded database work and
  other pooled operations keep their own timeout policy. Metrics aggregate
  without holding a job-row lock; final snapshot persistence locks and validates
  the current claim, then persists and completes atomically.
  Failed refreshes retry after 30 seconds. Malformed payloads are retired with a
  fixed diagnostic code so they cannot block later work in the same batch.
- Worker logs must not contain PHI.
- Failing jobs should surface through ops/observability without exposing raw
  clinical payloads.
- Persisted job failures and processing logs use fixed codes/classes. Never
  persist or log arbitrary SQL, payload, serde, or error-chain text.
- Each poll also performs best-effort bounded cleanup of authentication grants,
  ceremony challenges and issue budgets expired for more than a day. Child-first
  `SKIP LOCKED` batches and local database timeouts limit work; credentials,
  sessions, audit and reviewed operator evidence are retained. See
  `docs/v2/2026-10-17-session-factor-assurance-scope.md` at the repository root.
- Each poll prunes up to 100 expired administrative audit export payloads.
  Unexpired payloads and the original preparation audit events are retained.
  `SKIP LOCKED` and local timeouts keep cleanup from waiting on active exports.
- Add new worker job families deliberately; do not imply external side effects
  exist here until code implements them.

## Standing stock requisitions

Apply `202612100048_standing_stock_scheduler.sql` before starting a worker with
standing stock scheduling. Each worker poll checks at most 25 due governed
templates and processes at most 25 jobs, further limited by
`HMS_WORKER_JOB_BATCH_SIZE`. The standing stock poll has a ten-second budget.
An exact facility, template version and UTC occurrence share one job and one
canonical requisition, even when a staff member generates it manually.

Workers recover expired 120-second leases. Transient failures retry after 30
seconds for up to three attempts. A template that still needs attention is
reconsidered after an hour. A changed template version, date or status clears
the wait. Job failures use fixed diagnostic codes. The requisition audit records
`standing_stock_scheduler` as the system actor. Generated requests require the
existing approval and issue steps before stock moves.

## Reviewed appointment schedules

Appointment publication is disabled when `HMS_APPOINTMENT_SCHEDULER_SERVICE_ID`
is unset. To enable it, configure a UUID reserved for the deployment's non-login
scheduler in the worker and enable automation for that same identity in the
facility's Scheduling settings.

Each queued publication has a finite set of reviewed dates and slots, a grant
expiry, and one publication identity. The worker revalidates current facility
configuration, reviewer authority, patient scope, and slot evidence before
booking. Another worker retry cannot book the same publication again. A
reviewer can revoke queued work before it publishes. Grant and slot decisions
use the database clock, and worker logs use fixed outcome labels.

## Verification

Run from `backend-rs/`:

```bash
cargo test -p hms-worker
```
