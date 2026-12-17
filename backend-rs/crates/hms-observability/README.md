# hms-observability

Status: active
Owner: Performance/Operations Engineering
Last reviewed: 2026-12-16
Scope: tracing, logging, route normalization, and metrics helpers.

## Purpose

`hms-observability` centralizes observability behavior shared by API and worker
runtimes.

## Owns

- PHI-safe route-label normalization.
- Tracing/logging subscriber setup.
- Shared observability helpers used by API/worker.

## Invariants

- Metrics labels must use route templates, not raw URLs.
- Do not put patient IDs, MRNs, names, emails, free-text clinical data, request
  bodies, or SQL text in labels/logs.
- New route families should update route normalization so ops dashboards remain
  useful without leaking identifiers.

## Panics

The API and worker install a process-wide panic hook when tracing starts.
Watch increases in `hms_process_panics_total` on each instance. This counter
includes caught and uncaught panics and resets on restart. The hook attempts
to write the fixed `hms_process_panic` event to stderr without the payload,
thread name or backtrace. A process that exits before the next scrape can
lose the observation. Monitor process restarts separately.

The release profile requires unwinding. A panic while polling an admitted
request before response creation returns HTTP 500 (`request_outcome_unknown`)
with no retry guidance. A clinical write may already have committed. Check
the original receipt or the workflow's authorized recovery view before any
further action. The sampler retires affected realtime subscriptions on
panic. Clients must obtain a fresh authorized subscription. Worker polls
resume on schedule and leave outstanding claims to durable lease recovery.

These protections cannot recover a process kill, stack overflow, double
panic or an interrupted response already in flight. Cargo tests exercise
the test profile. Verify the release artifacts and restart behavior before
rolling out.

## API admission rejections

`hms_api_admission_rejected_total` counts each HTTP 503 issued by the API
concurrency limiter once. Other 503 responses, including failed readiness
checks, do not increment this counter. The API exports HELP and TYPE on
startup and creates a series on the first rejection for each route.

Use the matched Axum route template for `route_pattern`. The status bucket is
`5xx`. Admission precedes authentication, so `facility_safe` stays
`_unknown`. Never derive these labels from request headers, paths or queries.

## Database pool wait

`hms_db_pool_wait_seconds` measures successful SQLx checkouts within the HTTP
request recorder. Each sample covers waiting for a permit, validating a reused
socket or opening a connection, and running any checkout hooks. A request can
have several checkouts. This metric excludes the caller's query execution,
failed or cancelled acquisitions, and work outside the recorder. It cannot
isolate time spent in a PgBouncer server queue.

The SQLx tracing layer reads only elapsed seconds. The HTTP middleware attaches
the existing route template, status bucket and safe facility. Checkout events
never go to the JSON writer, even at trace level. The seven-role medium test
installs the same layer without a writer and checks that one successful SQLx
acquisition produces one sample before collecting traffic. Recheck this proof
on SQLx upgrades. Missing samples leave the wait percentile unknown.

## Session checks

`hms_api_single_session_probe_requests_total` counts responses whose request
completed exactly one session-bound database version check. Compare its
increase with `hms_api_route_requests_total` for the same protected routes,
status buckets and safe facilities. A missed check on one request and two
on another leave both requests out of this count.

A completed lookup that finds no live session still counts as a check.
User-only lookups, failed SQL and cancelled queries do not count. The metric
measures coverage. A completed check alone never implies authorization.

## Verification

Run from `backend-rs/`:

```bash
cargo test -p hms-observability
cargo test -p hms-api --test telemetry
```
