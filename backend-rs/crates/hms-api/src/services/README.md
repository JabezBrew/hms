# hms-api/src/services

Status: active
Owner: Backend/Product Workflow Engineering
Last reviewed: 2026-06-01
Scope: API-layer workflow services.

## Service Map

| Path/File | Owns |
| --- | --- |
| `admin.rs` | admin, organization, authority, staff, and audit workflow. |
| `auth_webauthn.rs` | exact-session enrollment/assertion ceremonies with live proof and atomic credential/audit persistence; no MFA-login claim. |
| `auth_factor.rs` | restricted password+factor login/setup, exact-session UV step-up and existing-factor management; durable proof and final deadlines are enforced in auth persistence. |
| `patients.rs`, `ward_rounds.rs` | patient registry, Chronicle, break-glass, and protected Ward Round history. |
| `care.rs`, `clinical.rs`, `consent.rs`, `referrals.rs`, `scheduling.rs` | care, clinical, consent, referral, and scheduling workflow. |
| `clinical/prescription_courses.rs` | full-clinical prescribing commands, authorization fences and actor-bound result recovery. |
| `appointment_series.rs` | patient-authorized explicit multi-appointment booking, result recovery and future-member cancellation. |
| `ward/` | ward, bed, admission, discharge, nursing, MAR, handoff, monitoring, stock workflow. |
| `billing/`, `inventory/`, `laboratory/` | billing, inventory/pharmacy, and lab workflow. |
| `dashboard.rs`, `ops.rs`, `ops/` | dashboard, notification/projection, ops, and metrics workflow. |

## Invariants

- Services are the main API workflow seam.
- Services coordinate access, domain policy, repository calls, and DTO shape.
- New complex workflows should deepen this layer before adding handler logic.
- Keep external I/O out of open DB transactions.

Ward Round history retains current patient authorization, immutable actor-bound
receipts and read-only detail. All seven mutation routes reject stale clients.
See the [retirement inventory and rollout checks](../../../../../docs/v2/ward-round-retirement.md).

## Database pool selection

Use `AppState::background_pool()` for OmniSearch misses, dashboard snapshots
and refresh enqueues, admin capacity, ward analytics (including the ward
lookup), billing and inventory summaries, posted dispensing reports, the
referral SLA dashboard and Ops snapshots. Keep the existing authorization
checks on each path. Ops reports pressure for the primary, auth and background
pools separately. For API status only, Ops shares the bounded readiness
check with health and metrics. The check probes primary and authentication
connections and any configured Redis endpoint. Overlapping requests share
one check with a 500 ms deadline.

Clinical list filters, Ward Board searches, order reads and the shared
realtime sampler stay on the clinical pool. Moving an expensive read to the
background pool also requires matching its method and route in
`middleware/deadline.rs`. The operations contract tests hold actual PostgreSQL
locks while exercising the HTTP routes in both directions.
