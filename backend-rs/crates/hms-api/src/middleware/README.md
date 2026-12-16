# hms-api/src/middleware

Status: active
Owner: Backend/Observability Engineering
Last reviewed: 2026-06-01
Scope: request middleware for Rust V2 API.

## Role

Middleware provides cross-cutting HTTP behavior such as request IDs, telemetry,
and tracing.

## Invariants

- Middleware must not log request bodies or PHI.
- Metrics should use route templates and stable operational labels.
- Middleware failures must not weaken access enforcement.

## Read deadlines

After routing, the deadline covers network and access checks, pool waits
and the handler through creation of the response. GET, HEAD and the exact
POST reads in `network::read_post` share the clinical statement timeout
(default 3 seconds). The operational reads listed in `deadline::background_read`
use the background statement timeout (default 8 seconds). Keep this list
aligned with the pool used by each service. Clients cannot extend either budget.

An expired read returns HTTP 504 with `read_deadline_exceeded`, its request
ID and `Cache-Control: no-store`. The server drops the in-flight future on
expiry or detected disconnect. Already dispatched SQL remains subject to
the database timeout. A proxy may delay detection of a disconnected client.

Health checks retain their readiness and liveness contracts. The deadline
excludes WebSocket upgrades, mutations and uploads. Per-statement database
limits still apply. An interrupted write requires the existing outcome and
receipt checks before another attempt.
