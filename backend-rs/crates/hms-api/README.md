# hms-api

Status: active
Owner: Backend Engineering
Last reviewed: 2026-06-01
Scope: Rust V2 HTTP API server and workflow orchestration.

## Purpose

`hms-api` owns the `/api/v2` HTTP surface. It mounts Axum routes, extracts
request context, calls workflow service interfaces, maps responses into OpenAPI
contracts, and exposes runtime middleware for tracing, telemetry, and request
IDs.

## Internal Map

| Path | Owns |
| --- | --- |
| `src/main.rs` | API binary bootstrap. |
| `src/app.rs` | Axum app assembly. |
| `src/config.rs` | Runtime config and environment parsing. |
| `src/state.rs` | Runtime adapter/facade for pools, config, auth helpers, deployment capabilities, and service factories. |
| `src/routes/` | URL mounting only. |
| `src/handlers/` | HTTP extraction, service calls, response mapping. |
| `src/services/` | Workflow interfaces and orchestration. |
| `src/extractors.rs` | Authenticated session and `RequestContext` extraction. |
| `src/cursor_list.rs` | Shared bounded cursor-list parsing/response helpers. |
| `src/middleware/` | request ID, telemetry, and tracing middleware. |
| `src/openapi.rs` | utoipa/OpenAPI registration. |
| `src/bin/openapi.rs` | OpenAPI generation binary. |
| `tests/` | API and contract tests. |

## Route Groups

| Route module | HTTP area | Handler | Service |
| --- | --- | --- | --- |
| `routes/auth.rs` | login, refresh, logout, profile, password, sessions, MFA/passkeys | `handlers/auth.rs` | auth helpers and `hms-auth` |
| `routes/admin.rs` | staff, organization, positions, authority, permissions, features, committees, audit | `handlers/admin.rs` | `services/admin.rs` |
| `routes/patients.rs` | registry, context patients, Chronicle, ward rounds, break-glass | `handlers/patients.rs` | `services/patients.rs`, `services/ward_rounds.rs` |
| `routes/care.rs` | appointments, clinics, visits, triage, encounters | `handlers/care.rs` | `services/care.rs` |
| `routes/clinical.rs` | note templates, notes, problems, allergies, prescriptions, chart entries | `handlers/clinical.rs` | `services/clinical.rs` |
| `routes/ward.rs` | wards, sections, beds, admissions, discharges, nursing, ward stock | `handlers/ward.rs`, `handlers/ward_rounds.rs` | `services/ward/*` |
| `routes/admission_advisories.rs` | Chronicle admission follow-up, protected evidence and original receipts | `handlers/admission_advisories.rs` | `services/ward/admission_advisories.rs` |
| `routes/laboratory.rs` | catalog, panels, orders, specimens, results | `handlers/laboratory.rs` | `services/laboratory/*` |
| `routes/inventory.rs` | items, locations, stock, requisitions, procurement, controlled substances, dispensing | `handlers/inventory.rs` | `services/inventory/*` |
| `routes/billing.rs` | service catalog, invoices, payments, receipts, cash sessions, NHIS | `handlers/billing.rs` | `services/billing/*` |
| `routes/referrals.rs` | referrals, SLA, clinic waitlist | `handlers/referrals.rs` | `services/referrals.rs` |
| `routes/scheduling.rs` | services, sessions, templates, availability, booking, exceptions | `handlers/scheduling.rs` | `services/scheduling.rs` |
| `routes/dashboard.rs` | dashboard snapshots, notifications, realtime subscriptions/ws | `handlers/dashboard.rs` | `services/dashboard.rs` |
| `routes/search.rs` | omni search | `handlers/search.rs` | `hms-db::search` |
| `routes/consent.rs` | consent grants and revocation | `handlers/consent.rs` | `services/consent.rs` |
| `routes/ops.rs` | ops dashboard snapshots and performance surfaces | `handlers/ops.rs` | `services/ops/*` |
| `routes/observability.rs` | browser RUM ingestion | `handlers/observability.rs` | observability helpers |
| `routes/health.rs` | alive/ready health | `handlers/health.rs` | pool/runtime checks |
| `routes/system.rs` | deployment capabilities | `handlers/system.rs` | state/deployment capability helpers |
| `routes/network.rs` | current connection decision and reviewed facility network policy | `handlers/network.rs` | `services/network.rs` |

## Handler Rules

Handlers may extract inputs, call guards/services, and map responses. They must
not own SQL, long workflow decisions, local patient-access shortcuts, or
unbounded list behavior.

## Service Rules

Service interfaces are the main API-layer seam. New complex workflows belong
under `src/services/<domain>/` when they coordinate access, domain policy,
repository calls, events, and response shape.

## Request database pools

Each API instance has three SQLx pools. Session checks, request-context
hydration and network policy checks use the authentication pool for every
request that needs them. A slow report can still wait on authentication.
After authorization, the [designated heavy reads](src/services/README.md#database-pool-selection)
use the background pool without borrowing clinical connections.
All three pools share PostgreSQL CPU, storage and locks.

| Setting | Default | Effect |
| --- | --- | --- |
| `HMS_DATABASE_MAX_CONNECTIONS` | 10 | Clinical slots. Authentication gets half this many, rounded down and clamped to 2–8, with a ceiling of the clinical limit. |
| `HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS` | 3 | Independent slots for heavy work. |
| `HMS_DATABASE_STATEMENT_TIMEOUT_MS` | 3000 | PostgreSQL statement limit for clinical and authentication queries. |
| `HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS` | 8000 | PostgreSQL statement limit for background queries. |
| `HMS_DATABASE_POOL_MODE` | `direct` | Use `direct` with direct PostgreSQL and `transaction` with the configured PgBouncer aliases. |

Both connection limits accept 1–65,535. Deployment budgets can be smaller.
Timeouts accept 1–2,147,483,647 milliseconds. The same limits set the
[HTTP read budgets](src/middleware/README.md#read-deadlines). A transaction
can have a more specific local timeout. Database work may continue until
PostgreSQL detects the disconnect or its statement limit expires.

In transaction mode the [Compose kit](../../../ops/compose-v2/README.md)
configures separate `hms_clinical`, `hms_auth` and `hms_background` server
pools. Each must reach the same database and role as `HMS_DATABASE_URL`.
Startup checks the aliases against the original route and refuses a
mismatch. Runtime connections verify the expected timeout and a 100 ms
`client_connection_check_interval`. A single startup connection on the
original route handles schema checks, baseline provisioning and search
index rebuilds, then closes before serving. Budget it separately from
the optional migration and realtime connections.

Serving readiness requires both the clinical and authentication pools
and Redis when configured. Ops, health and metrics share a check while
it runs. The probes run in parallel with a 500 ms budget that includes
pool checkout. The next check after completion takes a new sample.
Background saturation alone leaves readiness intact. Inspect the size and
idle gauges on `/api/v2/metrics` for pressure on each pool.

## Realtime PostgreSQL connection

Apply the [realtime migration](../../migrations/202612160078_realtime_projection_notifications.sql)
with matching migrator, API and worker binaries. The runtime schema check
requires this migration even when notification delivery is disabled.

Set `HMS_DIRECT_DATABASE_URL` only for a direct PostgreSQL connection to
the same database that serves application queries. Budget one additional
connection per API instance. Never use transaction pooling for `LISTEN`.
The API never infers this setting from application or migration credentials.
The [single-VM Compose kit](../../../ops/compose-v2/README.md) supplies a
direct route to `db:5432` for its local database. An explicitly empty
setting selects the three-second sampler. The external PostgreSQL deployment
wrapper also selects the sampler.

The API shares one listener across continuous subscriptions. It checks the
notification schema and confirms delivery of a one-time probe sent from
the application pool. These checks cannot establish session affinity
through an arbitrary proxy. An absent, rejected or disconnected listener
leaves active subscriptions on the shared three-second sampler. Check
the connection and subscription path separately from API readiness.

Committed notifications on `hms_realtime_v2` contain facility-scoped
hints only. They trigger a new projection read. They cannot supply a
WebSocket payload or grant access. Delivery still requires current session,
network, channel and applicable resource authorization under the
[realtime contract](../../../docs/contracts/README.md#realtime-contract-rules).

## Optional startup migrations

`HMS_AUTO_MIGRATE` defaults to `false`. When explicitly enabled,
`HMS_MIGRATION_DATABASE_URL` is mandatory and is checked before any database pool
opens. Startup creates a separate one-connection migration pool for that route;
there is no fallback to `HMS_DATABASE_URL` or the authentication pool. A missing
or unusable endpoint fails closed before migration/provisioning work. The new
endpoint's `Debug` representation is redacted.

Operators must supply an explicitly reviewed direct or session-affine route to
the intended database. Configuration, a `PgPool` type and hostname/port checks
cannot prove backend session affinity through a transaction-pooling proxy.
When that routing guarantee is unavailable, keep API auto-migration disabled and
use the supported direct migrator deployment. Existing Compose API defaults are
unchanged. `Config::for_tests_with_database_url` explicitly supplies the isolated
Docker database route to both test configuration fields; it is not a production
fallback.

The shared migrator performs read-only committed-layout admission under its
own retained SQLx session lock before history creation or pending DDL. It closes
that session on failure/cancellation; startup closes the dedicated pool before
continuing. The existing runtime-schema gate still runs before baseline/search
work and listening, including when auto-migration is disabled. Fresh and coherent
older supported schemas can migrate; hostile predecessor and partial additive
layouts cannot publish migration or baseline work.

These checkpoint 28 source changes are uncompiled and unrun. The existing
`auth_contract` target now includes real `AppState::new` controls for missing
configuration before connection, unusable explicit endpoint without fallback,
hostile 033 refusal and restored upgrade, plus disabled-auto-migration behavior.
Existing API wire contracts are unchanged.

## HTTP request admission

Each API process reserves separate request slots for clinical work and
operations. OmniSearch, dashboard and reporting traffic cannot take the slots
reserved for authentication, triage, Chronicle, Ward Board and clinical
writes. New routes use the operational lane until their method and route
pattern appear in the [clinical list](src/middleware/admission/classify.rs).
Readiness and metrics share two dedicated slots. Liveness GET and HEAD
bypass the queues.

| API environment setting | Default | Range |
| --- | ---: | ---: |
| `HMS_ADMISSION_CRITICAL_LIMIT` | 32 | 1–1024 active requests |
| `HMS_ADMISSION_OPERATIONAL_LIMIT` | 6 | 1–1024 active requests before the authentication pool cap |
| `HMS_ADMISSION_QUEUE_TIMEOUT_MS` | 175 | 1–250 ms |

The operational lane runs at most one fewer request than the authentication
pool has connections, with a minimum of one. With the default five authentication
connections, this means four active and four waiting operational requests.
A single authentication connection has to be shared. Other callers, including
readiness checks, can still use the authentication pool.

Each lane can queue as many requests as it can run. The queue deadline
applies only while waiting for a slot. A full queue or expired wait returns
HTTP 503 (`admission_rejected`) with `Retry-After: 1` and
`Cache-Control: private, no-store` before the handler runs. Never automatically
replay a clinical write after a 503 or a dropped connection. Follow the
workflow's receipt and recovery rules.

While an extractor is waiting for a request body, ten seconds without new
data ends the read. A stalled login returns HTTP 408 (`request_body_timeout`).
Empty frames do not extend the wait. An upload can take longer than ten
seconds if data keeps arriving. Existing size limits and read deadlines
still apply. The body timer cannot interrupt a write after extraction.

Set whole numbers in the private Compose environment and recreate the API
service to change limits. Missing settings use the defaults. Blank, malformed
and out-of-range values prevent API startup. For a tuning trial, compare
clinical p99, `hms_db_pool_wait_seconds` and the rate of
`hms_api_admission_rejected_total` by route pattern under the same synthetic
load. Rejections precede authentication, so `facility_safe` stays `_unknown`.
Check CPU and database capacity across all replicas before raising limits.
Restore the previous values and recreate the API if clinical latency or
error rates rise.

The API builds its OpenAPI document once per process before serving requests.
A short-lived generator thread uses a 16 MiB stack. Only the compiled schema
is retained as immutable JSON. Requests for `/api/v2/openapi.json` still pass
through operational admission and network policy. If the generator cannot
start or returns an error, this endpoint returns HTTP 503
(`openapi_unavailable`) until restart. No request retries schema generation.

## Authentication Safety

Access tokens carry the original credential authentication time separately
from token issue time. Refresh rotation preserves the session family's
authentication time; it does not renew the fifteen-minute high-risk action
window. Tokens issued before this field was introduced may still authenticate
ordinary requests but do not provide fresh reauthentication evidence.

Login atomically reserves the persisted fifteen-minute budget before password
verification. Failed and in-flight attempts together cannot exceed ten for
that account across API instances. Successful verification releases its slot;
failed verification consumes it. Cancelled/abandoned reservations remain
closed until the original window expires, and stale completion cannot change
a newer window. Unresolved identities and invalid facility attempts have
separate atomic budgets. Rejections keep the ordinary generic login failure
response and never persist raw login input in limiter keys.

Apply migration `202610150001_auth_login_attempt_budgets.sql` before starting
this API version. It preserves active audited failure budgets and adds a table
without changing existing tables, so an older API binary can still run against
the migrated schema during code rollback.

## Trusted Network Access

Apply migration `202610160012_facility_network_policy.sql`. Unconfigured
facilities are read-only until an operator explicitly bootstraps reviewed onsite
CIDRs. Runtime `HMS_TRUSTED_PROXY_CIDRS` defaults to empty; forwarding headers
never establish trust without a matching real socket peer. The central route
guard shares its resolved context with handlers and reads the current facility
policy once per protected request. Credential freshness does not imply strong
MFA. See `docs/v2/2026-10-16-trusted-network-policy-scope.md` at the repository
root for exact operations, exceptions, deadlines, bootstrap, and verification.

## Staff Onboarding Delivery

Staff creation and forced password reset generate short-lived setup/reset
tokens server-side and require fresh high-risk admin reauthentication. In
tests, tokens are captured by an in-memory test sink. Outside tests, account
setup delivery must use a trusted webhook configured with
`HMS_ACCOUNT_SETUP_DELIVERY_MODE=webhook`,
`HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL`, and `HMS_PUBLIC_APP_URL`. Forced
reset tokens are inactive until the reset finalization transaction commits
session revocation, audit, and token activation. Plaintext setup tokens must not
be stored in domain events, audit events, logs, or API responses.

## Contract Tests

Important contract tests include:

| Test | Covers |
| --- | --- |
| `tests/access_contracts/admin_contract.rs`, `tests/access_contracts/admin_authority_contract.rs` | staff, organization, authority, permissions, and admin access behavior. |
| `tests/auth_contract.rs` | login/session/auth contract. |
| `tests/operations_contracts/baseline_contract.rs`, `tests/foundation_contract.rs` | deployment baseline and foundation API behavior. |
| `tests/patients_contract.rs` | patient registry, Chronicle, access, and patient-facing response shape. |
| `tests/clinical_contracts/care_contract.rs`, `tests/operations_contracts/scheduling_contract.rs` | appointments, visits, triage, encounters, and scheduling flows. |
| `tests/clinical_contracts/clinical_contract.rs`, `tests/clinical_contracts/consent_contract.rs` | clinical notes/charts/problems/prescriptions and consent behavior. |
| `tests/ward_contract.rs`, `tests/clinical_contracts/nursing_contract.rs` | ward, bed, admission, discharge, nursing, MAR, and monitoring behavior. |
| `tests/billing_contract.rs` | billing, payments, receipts, cash sessions, and NHIS behavior. |
| `tests/laboratory_contract.rs` | lab catalog, orders, specimens, and results behavior. |
| `tests/inventory_contract.rs` | inventory, procurement, pharmacy, stock, and controlled substances behavior. |
| `tests/clinical_contracts/referrals_contract.rs`, `tests/operations_contracts/dashboards_contract.rs`, `tests/operations_contracts/dashboard_projection_contract.rs` | referral, dashboard, projection, and notification behavior. |
| `tests/ops_contract.rs`, `tests/telemetry.rs` | ops dashboard, metrics, and telemetry behavior. |
| `tests/api_contract/*` | shared HTTP contract fixtures/modules used by the higher-level contract specs. |

Run from `backend-rs/`:

```bash
cargo test -p hms-api
```

## Scheduled stock and care lifetime

Public linked scheduled prescribing requires an explicit reviewed inventory-unit
policy. MAR generation, physical issue, actual dose outcomes, stock receipt and
catalog correction carry server-derived current authority proofs into their
transactions. `tests/clinical_contracts/medication_stock_contract.rs` exercises real routes and
lock-wait expiry/revocation. See the
[scope and compatibility contract](../../../docs/v2/2026-10-16-scheduled-stock-basis-scope.md).

## Clinical note evidence

`handlers/clinical_notes.rs`, `routes/clinical_notes.rs` and
`services/clinical/note_records.rs` expose strict note/template command receipts,
protected exact detail/version reads and bounded history/catalogs. Existing note
and template GET entrypoints delegate to the same current-proof workflows; retired
mutation shapes return typed migration guidance. See the
[note evidence scope](../../../docs/v2/2026-10-16-clinical-note-evidence-scope.md).

### Laboratory historical definition projection

Order test summaries, result DTOs, Chronicle startup labs and laboratory timeline
data always include the eight-field `ordered_definition`. Captured names/code,
required specimen and catalog unit are retained observations. Unknown history is
explicit and may display a qualified current same-facility label; it must never
be reconstructed from aliases/cache data. Actual entered result unit remains
separate. Current response additions do not mutate original Ward/seed receipts.
Request decoder compatibility is preserved: ignored extra snapshot fields cannot
choose the server-derived observation. Filtered `entry_type=lab_result` startup
reads bypass the existing unfiltered startup cache; no instant cross-process
invalidation guarantee is introduced. No new route or metadata editor is enabled.
