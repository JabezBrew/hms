# hms-observability

Status: active
Owner: Performance/Operations Engineering
Last reviewed: 2026-06-01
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

## API admission rejections

`hms_api_admission_rejected_total` counts each HTTP 503 issued by the API
concurrency limiter once. Other 503 responses, including failed readiness
checks, do not increment this counter. The API exports HELP and TYPE on
startup and creates a series on the first rejection for each route.

Use the matched Axum route template for `route_pattern`. The status bucket is
`5xx`. Admission precedes authentication, so `facility_safe` stays
`_unknown`. Never derive these labels from request headers, paths or queries.

## Verification

Run from `backend-rs/`:

```bash
cargo test -p hms-observability
cargo test -p hms-api --test telemetry
```
