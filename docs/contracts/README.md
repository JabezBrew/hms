# HMS Engineering Contracts

Status: active
Owner: Engineering
Last reviewed: 2026-12-17
Scope: durable Interfaces that code, tests, deploys, and frontend integrations rely on.

## Contract Registry

| Contract | Source of truth | Owner | Consumers | Verification |
| --- | --- | --- | --- | --- |
| Rust V2 HTTP contract | `backend-rs/openapi/hms-v2.openapi.json` generated from `hms-api` | Backend owner | frontend V2 bridge, smoke scripts, ops checks | from `backend-rs/`: `cargo run -p hms-api --bin hms-openapi -- openapi/hms-v2.openapi.json` |
| Frontend V2 bridge | `frontend/src/lib/api/v2/` and bridge tests under `frontend/src/lib/api/__tests__/` | Frontend/backend integration owner | feature APIs, pages, hooks | from `frontend/`: `npm run api:v2:generate:check`, targeted bridge tests |
| Request context and access | `backend-rs/crates/hms-access/` | Security/backend owner | handlers, services, repositories, audits | from `backend-rs/`: `cargo test -p hms-access` |
| Repository behavior | `backend-rs/crates/hms-db/` | Database owner | services, migrator, worker | focused `hms-db` tests |
| API handler/DTO behavior | `backend-rs/crates/hms-api/tests/` | Backend owner | frontend bridge, external clients, smoke checks | focused `hms-api` contract tests |
| Migrations and provisioning | `backend-rs/migrations/`, `hms-migrator` | Database/operations owner | deploys, seeds, restores | fresh installation and populated upgrade checks |
| Events and jobs | `backend-rs/crates/hms-events/`, `hms-worker` | Backend/worker owner | async workflows, projections, audits | worker tests and event contract tests |
| Realtime subscriptions | Rust V2 WebSocket/realtime modules and `hms-access` guards | Security/backend owner | frontend realtime hooks, ward/patient dashboards, alerts | subscription authorization tests and PHI-safe channel tests |
| Performance metrics | `docs/performance/performance-budget.md` | Performance owner | load harness, ops dashboard, deploy gates | `tests/load/scripts/run-rust-v2-regression.sh` |
| Deployment runtime | `./deploy`, `ops/free-testing/PREBUILT_RELEASES.md`, `ops/hospital-edge/README.md`, `ops/compose-v2/README.md`, compose/env files | Operations owner | Oracle synthetic staging, Hospital Edge, rollback, smoke, incident response | config/ops tests, local readiness, build identity, public or Access-protected health on Oracle, LAN health on Edge, anonymous API denial, authenticated workflow smoke, rollback evidence |

## HTTP Contract Rules

- OpenAPI is generated from Rust V2 source.
- Frontend callers should not hand-code endpoint shapes that already exist in
  the generated client.
- List endpoints must return lightweight DTOs, not full domain rows.
- Hot list endpoints must be bounded and cursor-paginated.
- Contract tests should assert access behavior, response shape, pagination, and
  error mode.
- Patient Directory, My Work, Outpatient, Inpatient, and Emergency are distinct
  surfaces. A global patient list must not be used as a frontend substitute for
  care-area work queues.
- Patient identity lookup uses `POST /api/v2/patients/identity/lookup`. The
  request may contain identity search fields, but the backend stores only a
  lookup fingerprint, candidate ids, timestamps, and reviewer facts. Raw names,
  DOBs, MRNs, phones, or free-text identity input must not be logged, cached, or
  used as metric/query-key labels.
- Lookup results may be rehydrated with
  `GET /api/v2/patients/identity/lookups/:lookup_id`. The lookup id is opaque
  and scoped to the same facility, user, and unexpired lookup session. This
  endpoint must return only bounded candidate projections and must not expose
  the original raw identity search fields.
- Patient creation through `POST /api/v2/patients` is guarded by backend
  duplicate detection. Possible matches require `duplicate_review.lookup_id`,
  `decision=new_distinct_patient`, and a reason. The write path must rerun
  duplicate detection under a write-path identity lock and reject stale,
  mismatched, or different-reviewer lookup sessions. Duplicate-candidate
  disclosure requires patient demographics visibility.
- Current care context projection uses
  `GET /api/v2/patients/:id/current-contexts` and returns lightweight OPD, IPD,
  and Emergency context rows for intake warnings and reuse. Current Emergency
  context means waiting or assigned triage, not completed triage.
- Care-area intake uses resolved patient ids:
  `/api/v2/care-areas/outpatient/intake`,
  `/api/v2/care-areas/inpatient/intake`, and
  `/api/v2/care-areas/emergency/intake`. These endpoints create or reuse
  bounded scoped care contexts and must not search or create broad patient
  lists. They require idempotency keys; the backend stores only key hashes and
  request fingerprints. Outpatient intake requires an explicit clinic context,
  and inpatient intake must reuse or redirect any current admission instead of
  creating a second current admission.
- Care-area work uses `/api/v2/care-areas/my-work` for bounded landing previews,
  `/api/v2/visits` with server-side `clinic_id`, `practitioner_user_id`,
  `status`, or `active_only` filters for OPD, `/api/v2/triage` with server-side
  `status`, `acuity`, or `assigned_to_user_id` filters for Emergency, and
  `/api/v2/wards/my-board-context` plus `/api/v2/wards/board` for Inpatient.
- Staff creation uses `POST /api/v2/admin/staff` with identity, employment,
  optional workspace preference and optional practitioner facts. The request must not accept
  administrator-entered Employee IDs or passwords, and the action requires
  fresh high-risk admin reauthentication. Rust V2 allocates the facility-scoped
  Employee ID server-side and creates a short-lived setup/reset token plus a
  PHI-safe account-setup event. The raw setup token is delivered only through
  the configured account-setup delivery channel while it is in memory; it must
  not be persisted in domain events, audit logs, or response bodies. Forced
  reset tokens must remain unusable until the finalization transaction commits
  session revocation, audit, and token activation.
- Staff management accepts an optional `workspace_role` when creating or
  updating a staff record. An omitted or null value leaves the current
  selection unchanged on update. Sending `automatic` clears it. The staff
  directory omits the preference. The current user's login, refresh and
  profile responses include `role` only for an explicit selection at the
  same facility. No role is accepted as authority for a request. Personal
  profile edits cannot change the staff preference.
- The API determines the facility from the installation. Sign-in accepts
  email and password. Public password-reset requests accept email alone.
  Both reject a client-supplied `facility_code`, even when it matches the site.
  An account at another facility cannot sign in or receive a reset link
  through this installation.
- Public password-reset requests use the configured trusted account-setup
  delivery adapter with purpose `password_reset`. Disabled delivery accepts
  generically without issuing unreachable tokens. Webhook delivery is off the
  request path, has four admitted in-flight sends, a separate persistent
  ten-per-fifteen-minute account budget, a configured timeout and no redirects.
  Tokens exist only in the transient delivery link; persistence receives hashes
  and events contain no recipient/link/token. This in-process dispatch is not a
  durable delivery queue: provider failure or process termination requires a new
  request. Actual delivery requires operator configuration and sandbox evidence.
  Completing a reset or signed-in password change locks the account, fences
  stale password verification, invalidates all outstanding reset links and
  revokes sessions atomically. Password history preserves the previous hash.
- Ward-board list rows are lightweight sourced projections: census, alert
  counts, nursing-task counts/due timestamps, due MAR counts/timestamps, last
  vitals timestamp, unverified-result and pending-order counts, and discharge
  blocker counts/status. Do not put placeholder risk labels, result values,
  note bodies, discharge hold reasons, or broad patient clinical records in the
  hot board DTO.
- Discharge blocker source checks must be tied to the current discharge or
  admission care journey. A patient-wide legacy discharge summary, invoice, or
  dispense without `admission_case_id`, `encounter_id`, or `visit_id`
  provenance must not clear or block the current admission's discharge state.
- Clinical note template history uses bounded descending version cursors and
  metadata-only rows. Exact revision reads bind facility, template and revision;
  they never replace a missing selection with the latest revision. Recorded
  availability remains separate from current root availability. Scoped identity
  joins redact both foreign creator/owner IDs and names. Imported malformed
  content remains readable evidence without becoming an active copy source.
  A reviewed shared copy uses the existing new-template UUID command, fresh
  management authority and current ownership; it does not grant management of
  its source or establish private-sharing/copy-lineage semantics. Exact body
  copies preserve original text; structured edits must not round unknown JSON
  numbers or collapse duplicate metadata keys. Unsupported lossy structures
  require exact-content mode rather than silent reserialization.

## Access Contract Rules

Any endpoint that accepts a patient identifier must prove patient access before
returning or mutating data.

Access behavior belongs in `hms-access` and request context guards. It should be
covered through tests that call the same Interface production code uses.

For `HMS_ENV=development`, `test` or `staging`, an authenticated request with
a resolved client and a confirmed empty facility policy receives classification
`unrestricted`, `policy_version: 0`, `mode: null`, `reason: policy_unconfigured`
and `read_only: false`. This permits ordinary authorised writes and lets an
authorised administrator publish the first policy after credential confirmation
and a connection check. It grants no onsite identity. Production and unknown
environments retain the read-only default and require operator bootstrap.
Policy lookup failures never establish version zero. Published policies are
enforced in every environment.

Protected business and rich-read transactions retain the exact server-resolved
network-policy version through result construction and commit. An absent
version-zero policy may acquire its unchanged readonly sentinel; configured
proof is SELECT-only. A missing or superseded proof is a definite typed 403,
not an unknown write outcome. This proof grants no patient, ward, permission or
feature access. Own-account authentication and the policy writer's exclusive
compare-and-set protocol remain separate. Commands reviewing other users lock
only the facility and sorted reviewed actor/target users before their first
policy proof, retaining the later active/local eligibility checks.

Patient administrative profile access and Patient Chronicle access are separate
surfaces. Registration/front-desk/billing users may need demographics,
insurance, MRN/NHIS/contact, registration status, and current-context facts, but
they must not receive clinical notes, diagnoses, medications, lab results,
nursing documentation, or clinical timeline access merely because they can
confirm patient identity.

Ward-board access is scoped. Ordinary clinical users need `ward.view`, patient
demographics visibility, the Wards feature, and an active ward staff assignment
for the requested `ward_id`. Loading `/api/v2/wards/board` without a `ward_id`
is the house-board path and requires `ward_board.view_all` or admin
staff/authority permission; enabling the Wards feature alone must not grant
house-board access. The `/api/v2/wards/my-board-context` resolver is the
frontend source of truth for redirects and assigned-ward choices.

The Facility services page reads effective deployment capabilities after
each confirmed change. A `PATCH` to admissions updates wards and nursing
in one transaction. Emergency triage retains its own feature check.
Explicitly enabling NHIS also enables billing. Enabling pharmacy enables
inventory. A `DELETE` resets only the named override. Incompatible
dependencies or outstanding work return `feature_dependency_conflict` or
`feature_open_work` respectively. The service change and guarded writes
serialize on the facility row. See `service_shutdown`,
`admin_contract::cases::feature_` and `facility_journeys` for the regression
tests across both starting configurations.

### Built-in monitoring charts

Patient Chronicle uses `/api/v2/patients/{patient_id}/clinical/configured-charts`
for plans, observations, trends and command receipts. The server accepts only
compiled chart identifiers at version 1 for new plans. A plan targets one
current encounter or admission and has an `interval_minutes` value of 0
(as needed), 15, 30, 60, 120, 240, 360, 480, 720 or 1440. A second active or
paused plan for the same chart and context conflicts. A frequency change
requires an active plan, its expected version and a fresh command ID.
Uncertain retries must reuse the original command and payload.

Chart access checks still apply to the patient and admitting ward. A denied
plan read must not retry automatically. Historical assignments keep their
immutable schema and receipts. Vital signs, pain, glucose, oxygen and weight
use `chart-entries` and `observation-rounds`. Fluid balance stays in its
admission ledger. The plan observation endpoint rejects duplicate recording
for these six chart types. No template directory or publication API is exposed.

### Patient Chronicle access

In Settings → Facility services, **Require care team** controls the relationship
check for Chronicle startup, timeline and summary reads. With the setting off,
staff can read registered, non-deceased, non-superseded charts at their facility
within their existing clinical visibility. They still need the relevant services,
demographics and clinical documentation permissions. A demographics-only
administrator cannot open a chart by changing this setting. Clinical writes,
emergency grants, ward membership and other workflow checks remain independent.

`GET /api/v2/admin/chronicle-access` returns `require_care_team` and `version`.
A facility with no saved setting starts with `require_care_team: false` and
version zero. This includes existing facilities on upgrade. Saved choices persist.
The Admin feature and `admin.authority.manage` are required. Onsite administrators
with fresh confirmation can `PUT` a boolean `require_care_team` and the
`expected_version` they reviewed. The update and audit event commit together.
A stale version returns 409. Read the current setting again after a conflict
or uncertain response. Do not automatically resubmit a change.

Chronicle reads check current facility policy alongside patient evidence
before returning cached data or a conditional response. Enabling the
requirement again takes effect on the next authorized request.

### Chronicle sidebar summaries

Startup groups active prescriptions before applying the five-row limit.
A regimen uses the normalized drug name, inventory item, dose, route, frequency
and recorded PRN policy. The newest order represents the group. `order_count`
counts active orders in it, while `regimen_total` counts distinct regimens.
`possible_overlap` flags intersecting calendar-day courses of the same named drug,
including across regimens. Missing duration leaves the end open. Review these
orders in history before drawing conclusions about duplicate therapy.

Labs use the newest eligible result per test ID and up to four earlier observations
with their own units, verification state and ordered definitions. The visibility
filter applies before ranking. `investigation_total` counts distinct visible tests.
Panel labels come only from the order's recorded membership. Latest critical
results and regimens with possible overlaps sort first within their lists.
Both lists show up to five groups. The paginated timeline retains individual
events across visits and uses its existing permissions and filters.

### Access grants

For access grants, `POST /api/v2/admin/permission-assignments` accepts
explicit `service_features` and optional `patient_visibility` on compatible
facility permissions. Assigning service or visibility rights requires
`admin.authority.manage` and `admin.staff.manage`. Administrators cannot
assign these rights to themselves. The rights follow the grant's effective
dates and revocation.
Permission-only grants retain their prior meaning. Staffing uses the bounded
`GET /api/v2/admin/staff/ward-options` lookup for active local ward IDs,
codes and names. It requires the Admin feature, staff management permission
and an enabled facility ward service. Ward-board scope remains independent.
See the `staff_service_` cases in `access_contracts`.

Authorization-sensitive cache keys must include all visibility-changing scope:
facility, user/profile, patient or ward scope, feature set, permission version,
and query parameters. Use opaque or sanitized identifiers only. Never put MRNs,
names, raw URLs, or free-text clinical identifiers in keys. Never share cached
patient, ward, dashboard, or search responses across users or facilities unless
the response is proven identical for all authorized callers.

### Conditional reads

Only the eleven GET operations declaring 304 in the V2 schema support
private revalidation. Session, permission, facility, network and resource
checks precede validator matching. A matching weak ETag permits an empty
304 for the current representation. Both 200 and 304 carry
`Cache-Control: private, no-cache`, `Vary: Authorization, Accept-Encoding`
and the validator. A 304 contributes zero bytes to the response histogram
even if its Content-Length describes the matching 200. POST searches never
use this path.

The V2 transport uses a bounded memory-only cache and opts out of HTTP
storage. Its keys digest the canonical request within the current read
owner. Authority changes and denials invalidate cached representations.
Only a current, explicitly revalidated response may supply fresh review
evidence for an uncertain write. It cannot renew authentication or authorize
a retry. Cached JSON never supplies session or network proof.

## Realtime Contract Rules

WebSocket and realtime subscriptions must:

- authenticate the session before upgrade or subscription use
- bind the connection to facility and active profile scope
- authorize every channel join through `hms-access`
- enforce patient or ward visibility before joining patient/ward groups
- recheck permission-version changes and fail closed on stale authorization
- use PHI-safe channel names, metric labels, logs, and event payloads
- avoid putting patient identifiers, MRNs, names, or free-text clinical data in
  channel names

Polling is only a fallback. It must follow the same access and cache-scope rules
as realtime.

The Rust upgrade route is `GET /api/v2/realtime/ws`. Its existing one-shot
response remains available. `continuous=true` opts into dashboard projection
freshness, recipient notification preview invalidations, a specified Ward Board
placement window (`channel_kind=ward_board&ward_id=<ward UUID>`), or a specified
laboratory order status (`channel_kind=laboratory&order_id=<order UUID>`). Native
clients authenticate with the ordinary Bearer header. Browser clients offer
`hms.realtime.v2`, `hms.jwt`, and the access
token as handshake subprotocol values from the configured WebAuthn origin.
The server selects only `hms.realtime.v2`. Proxy telemetry must exclude request
headers containing credentials.

The server checks current session, facility, profile, channel permission, and
network policy before upgrade, delivery, and heartbeat. It caps concurrent
connections and reads committed projections in bounded, shared batches.
One direct PostgreSQL listener per active API state receives facility-only
wakeups on `hms_realtime_v2`. Never configure its direct URL through a
transaction pool. Each wakeup carries a fixed event family, facility UUID
in both identifier fields, transaction ID, one allowlisted field and the
transaction timestamp. Transaction IDs may commit out of order. They
are only for coalescing identical hints, never for ordering delivery.
Channel data cannot establish authority or supply fields to a socket.

The API reads immediately on subscription and after establishing LISTEN.
An unavailable, misdirected or disconnected listener falls back to shared
three-second samples until the direct connection can be verified again.
Detection of a silent network failure depends on TCP. Heartbeat
authorization continues every 15 seconds. Each projection retains one
committed sample and coalesces bursts. The Ward Board digest includes the
next 100 open tasks per service ward. Later pages and transitions caused
only by time still require HTTP refresh. Clients keep their HTTP fallback.
The default server frame contains metadata only. Ward Board
rechecks current assignment or the exact existing all-ward capability for the
requested ward. Laboratory rechecks current order and patient visibility and
keeps the order's original patient bound to the connection. Facility-wide Ward
Board and laboratory worklists keep their ordinary HTTP refresh paths. Socket
acceptance through the production proxy and capacity measurement are separate
deployment checks.

Continuous clients can request `patches=true`. The initial frame, legacy
clients, notifications, gaps and ambiguous changes use the metadata frame.
On an exact change the server can additionally send `previous_version`
and a closed `patch` object. Ordering is local to this connection. After
reconnect, refresh the authorized HTTP snapshot before patching again.
The target comes from the authorized subscription. Never take a new ward
or order identity from a frame. See the
[realtime patch policy](../performance/realtime-delta-optimistic-ui-policy.md).

## Persistence Contract Rules

Repository Interfaces should describe product intent. SQL details should remain
inside `hms-db`.

The [facility service migrations](../../backend-rs/migrations/README.md#facility-services-and-staff-assignments-epochs-082-and-083)
follow the committed 078 → 081 sequence. Migration 082 carries existing triage
eligibility forward once and guards service writes. Migration 083 links staff
assignments to service and visibility rights. Verify upgrades from populated
078 and 081 databases with the `service_shutdown` suite. Migration 084 adds
the versioned Chronicle access policy. The runtime defaults the requirement to off.
Observation rounds (085), monitoring plans (086) and staff workspace roles
(087) follow in order. The API and worker require epoch `202612210087` before
accepting work. The deployment probe still recognises earlier upgrade sources.

Invoice finalization preserves the first finalizer, named reviewer and time
evidence and emits one finalization event. A valid repeat returns the protected
current invoice, not an immutable snapshot of later invoice balances. A named
billing reviewer must be a distinct active local user with current Billing
feature and manage authority; this attribution is not a second person's signed
approval. Financial commands check reviewer and acting-user time boundaries at
one final database clock. Reversals serialize on the payment parent before
reading the current ledger total. Repeating a staff activation state must not
revoke newly established sessions or append another transition event.

Clinical care context is a first-class persistence contract:

- Encounter/visit-scoped clinical events must store validated `encounter_id`
  and/or `visit_id` when the caller supplies that context. If both are supplied,
  they must describe the same patient journey.
- Patient administrative record status is not encounter/admission/care status.
  Discharge, checkout, triage completion, and admission cancellation must not
  imply patient-record deactivation.
- Patient identity status is split into administrative `record_status`
  (`registered`, `restricted`, `entered_in_error`, `superseded`) and
  `vital_status` (`presumed_alive`, `deceased`, `unknown`). Legacy
  `patients.status` is compatibility output only while callers migrate.
- Legacy status migration maps `active` to `registered + presumed_alive`,
  `deceased` to `registered + deceased`, and `inactive` to
  `restricted + presumed_alive + legacy_inactive_unreviewed`.
- Normal care intake must block `deceased`, `entered_in_error`, and
  `superseded` records. Restricted records require an explicit authorized
  override and auditable reason before care intake can proceed.
- `superseded_by_patient_id` must point to a same-facility registered canonical
  patient record. Cross-facility canonical links and chains through
  non-canonical records are invalid.
- Admission-scoped inpatient events should derive care journey context from the
  owning `admission_case` when a visit/encounter led to admission, instead of
  making every ward table repeat outpatient columns.
- Discharge-scoped records should remain tied to the admission case and carry
  the inherited or explicit care journey context for Chronicle, billing, and
  audit joins.
- Patient-longitudinal facts such as active problems and allergies remain
  patient facts. They may carry an originating context in future, but focused
  Chronicle views must not hide safety-critical patient facts merely because
  they are not owned by a single encounter.
- Billing rows must preserve clinical provenance when created from a clinical
  source. Invoice context (`encounter_id`, `visit_id`, `admission_case_id`) and
  line provenance (`source_type`, `source_id`, `is_auto_generated`) are
  additive audit fields, not substitutes for patient access checks.

For hot paths, repositories should prove:

- no table scan caused by avoidable date functions
- no N+1 queries
- stable cursor sort
- bounded limit
- selected columns match DTO needs
- facility scope is part of the predicate
- care-area hot lists use indexed filters for clinic, practitioner, ward,
  assignee, status, and stable cursor columns; frontend callers must not sort or
  filter partial server pages as a substitute.

## Frontend Bridge Rules

Feature API adapters translate generated Rust V2 response envelopes into the
shape expected by UI Modules. UI components should not need to know whether an
older compatibility shape or Rust V2 shape was used internally.

Adapters must preserve:

- `AbortSignal`
- `AbortError`
- server-side pagination
- feature gating
- PHI-safe, scoped query keys and browser events

The shared mutation client disables automatic retries and checks access at
submission time without queuing offline writes for reconnect. Reads retain
their own retry policy. Tracked writes refuse redirects. Only a matching
`authentication_required` challenge for this dispatch can enter the normal
401 refresh path, which rechecks authority before resubmission. A known
validation, authorization or business refusal settles only that attempt.
Preserve any earlier [unconfirmed write](#recovering-an-interrupted-write).

Chronicle context handoff must preserve real workflow context. OPD and
Emergency links may set `visit=<encounter_id>` only when the list row carries a
real encounter id; ward-board links may set `admission=<admission_case_id>`.
Adapters must not translate raw visit ids into Chronicle visit scope.

OmniSearch result `id` values are target resource IDs, not search-index document
IDs. The server-provided `route_path` is the canonical internal navigation path
for result clicks; frontend result renderers should prefer it over rebuilding
links from IDs, while still rejecting non-internal paths. Search-index producers
must only emit `route_path` values that the destination screen actually honors,
such as opening a detail panel, selecting a tab, applying a filter, or marking
the target row/card.

For list-backed OmniSearch targets, use the registered route plus an honored
target parameter instead of a generic list page. Examples include
`/appointments?tab=sessions&clinic=<clinic_id>`, `/billing/catalog?service=<id>`,
`/billing/invoices/<invoice_id>?payment=<payment_id>`,
`/billing/claims?claim=<claim_id>`, `/inventory/items?location=<location_id>`,
and `/referrals/inbox?referral=<referral_id>`.
If a list cannot load or mark a specific target deterministically, do not index
that source until the destination has a target-aware query or detail fetch. For
example, waitlist search rows are limited to statuses rendered by the appointment
waitlist.

Query keys for authorization-sensitive data must include visibility-changing
scope such as facility, user/profile, feature set, permission version, patient or
ward scope, and query params. Use opaque/sanitized scope values; do not key
patient or ward data only by route name, MRN, patient name, raw URL, or free-text
identifier.

## Recovering an interrupted write

A write can commit before the response fails. A caught request panic before
response creation returns HTTP 500 `request_outcome_unknown` with
`private, no-store` and no retry guidance. Reconcile after a disconnect,
post-dispatch cancellation, unreadable or contradictory success response,
unmatched 401 challenge, or 5xx without a proven
[pre-handler refusal](#admission-and-overload). Treat `*_unconfirmed` as
unresolved even with HTTP 409. Failed staff setup delivery remains unresolved
until account removal is confirmed.

Never replay an uncertain write automatically. Reopen the workflow with
current access under the original account, facility and profile. Reloading
the tab preserves the opaque marker but discards prior review evidence.
Never persist clinical inputs for replay or clear storage to bypass review.

- For a **triage clinic handoff**, select **Check original booking**. Review the
  original appointment before choosing **Acknowledge original booking**.
  The receipt must match the actor, facility, triage, patient, visit,
  request UUID and reviewed input digest. A current booking or a missing
  receipt cannot establish the outcome.
- For a **medication outcome**, refresh the medication administration record and
  review the exact visible dose for that patient and admission. An incomplete
  multi-page load cannot enable review. A prescription hold alone cannot
  confirm a recorded dose outcome.

Reconcile the record and acknowledge the notice before a new non-idempotent
change. Acknowledgment never submits a command or proves rollback. Escalate
unresolved cases to the responsible team. Only a workflow with a reviewed
idempotency protocol can offer explicit replay of the unchanged command
and key. **Retry exact booking** can create the booking if the first
attempt never committed.

## Worker recovery

After a [caught panic](../../backend-rs/crates/hms-observability/README.md#panics),
other worker polls can continue. Check process restarts and job state
separately. A healthy worker cannot confirm an interrupted clinical write.

For [dashboard refreshes](../../backend-rs/crates/hms-worker/README.md#invariants),
an abandoned claim becomes eligible for recovery after its 120-second lease
expires. A recorded transient failure waits 30 seconds. Both paths share a
three-attempt limit. Check failed jobs after exhaustion. Only the current
worker and attempt can publish the snapshot and complete the job together.
If a wait for the snapshot outlasts the lease, the transaction rolls back.
Other job families follow their own recovery rules.

## External I/O And FHIR Rules

FHIR, exports, email, PDF generation, and third-party calls are unsafe external
I/O for request-path design.

- Do not block request threads, dashboards, or hot clinical views on FHIR calls.
- Do not keep a DB transaction open while waiting on any external I/O.
- Queue external work through `hms-worker` where possible.
- Project FHIR data to minimal safe fields before exposing it to clients.
- Treat FHIR errors as external-system failures, not as permission bypasses or
  partial raw payloads to return to clients.

## Performance Contract Rules

Performance evidence must be aggregate and PHI-safe. Do not commit raw response
bodies, raw k6 exports with fixture identifiers, raw URLs with IDs, SQL text,
request bodies, or browser traces that expose patient data.

Acceptance requires either:

- a before/after report from the maintained harness, or
- a documented blocker that explains why evidence cannot be collected yet.

### Warm reads and durable authority

Every protected read, including a conditional cache hit, checks the current
session in the database. A warm request may read the facility network policy
in the same statement. That policy belongs to one request. Never store it in
the user cache or carry it across hydration waits. A live session deadline
can shorten cached authority. Recheck the clock before using the result.

Chronicle must resolve the patient and the caller's current access evidence
before returning cached data or a 304. Emergency access still requires a
valid grant and a successful audit. The laboratory catalog retains ordered
identity locks, a locked policy, a fresh check of entitlements and grants
after the locks and a final deadline check before publication.

The [isolated medium workload](../performance/performance-budget.md#medium-ci-v2)
reports live checks separately from the historical May comparison. A missing
or duplicate session check cannot compensate for another request.

### Request pools and deadlines

After the ordinary session, network and access checks, [heavy reads](../../backend-rs/crates/hms-api/src/services/README.md#database-pool-selection)
use three background connections per process by default. Clinical reads and
writes retain ten and authentication retains five. Database CPU and locks
are still shared. Use the [dedicated aliases](../../backend-rs/crates/hms-api/README.md#request-database-pools)
when enabling transaction pooling. Never change an arbitrary pooled server
session's settings on checkout.

Clinical and authentication statements have a three-second default limit.
Background statements have eight seconds. An [HTTP read deadline](../../backend-rs/crates/hms-api/src/middleware/README.md#read-deadlines)
also bounds the elapsed access, checkout and handler time. Expiry returns
an uncacheable 504. An unavailable access check returns 503 and does not
prove that a session expired. Mutation handlers retain their existing
receipt and reconciliation requirements. A missing commit acknowledgement
must never trigger automatic replay.

### Admission and overload

[HTTP admission](../../backend-rs/crates/hms-api/README.md#http-request-admission)
runs before access checks. Clinical traffic has its own 32 active slots per
process. Operational work defaults to four effective slots after reserving
authentication capacity. Each lane can queue one additional wave for up
to 175 ms. A single authentication connection must be shared. A stalled
body read times out after ten seconds without data. This timer does not
cancel a handler that has already read its input.

Rejection before dispatch returns 503 with `admission_rejected`,
`Retry-After: 1` and `private, no-store`. Count it using the matched route
pattern, status bucket and unknown facility. A request header is never
proof of the facility. For writes, only the exact dispatch-bound denial
can clear that attempt. Preserve earlier uncertainty and require explicit
reconciliation before any retry of a possibly committed command.

### Hospital Edge

[Hospital Edge](../../ops/hospital-edge/README.md) serves a matched release
directly on the clinical LAN. The fresh-install provisioner accepts Outpatient
(`clinic`) or Hospital (`hospital`) on an empty database and creates a single
bootstrap owner. Preserve the facility code and profile across restarts and
restores. Change services through facility settings. Require the matching
facility, edge provisioning marker and explicit on-site policy before serving.
Trust the facility CA only after independent verification. Local DNS, time,
TLS, authorization and the database remain necessary when the ISP is down.

On a pinned same-origin deployment, the anonymous liveness probe can keep
the UI connected to the LAN when the browser reports a WAN outage. It
never establishes on-site access or identity. Do not store clinical responses
or queue commands for replay after reconnecting.

### Static catalog previews

Only the closed `STATIC_CATALOG` schema can persist a catalog preview.
It accepts first-page dimensions for ward and bed structure, appointment
services, laboratory tests, formulary entries and note templates, plus a
known deployment profile label. It rejects arbitrary text, identifiers,
searches, cursor data, clinical values, permissions and options. An opaque
scope digest binds the current owner and network decision to the deployed
build. Validate ownership, generation, expiry and schema again on read.

These values can initialize only a separate, noninteractive loading view.
Never use them to populate actionable rows, select a service, confirm a
write or grant access. Start the protected catalog read independently.
Only a current in-memory validator can enable conditional reuse. No API
body or validator is persisted for a subsequent browser session.

### Browser link quality

The browser uses online state, connection hints and an in-memory moving
average of V2 request time to response headers. The average has no route,
patient or request labels. It never changes network admission, server time,
write permissions, or session validity.

Clinical speculation runs only on a fast link. Non-urgent polling intervals
double on constrained connections, quadruple on poor connections and pause
offline. While online and authorized, the visible Ward Board, My Work
clinical preview and open referral previews keep a maximum 30-second polling
interval even on a slow link. Keep explicit refreshes, WebSocket authorization
and reconnect checks independent of this adjustment. Numeric summaries and
actions must remain available while optional charts wait to mount.

## Compatibility Policy

- Rust V2 HTTP changes are breaking when they remove a field, rename a field,
  change an error mode, change pagination semantics, or weaken access behavior.
  Breaking changes require a coordinated frontend bridge update and contract
  tests in the same change.
- Additive HTTP fields are allowed when they do not expose PHI, do not bloat hot
  list DTOs, and do not require UI callers to change.
- Access-control changes have no grace period when they fix overexposure. A
  change that weakens access is rejected unless an ADR explicitly accepts the
  risk and the security owner signs off.
- Generated-client changes must preserve existing feature API shapes until all
  callers are moved or the removal is documented in the owning feature Module.
- Metric names and labels must remain compatible with the load reporter and ops
  dashboard until both consumers are migrated.
- Migration and env-var changes must update deploy and rollback runbooks before
  they are treated as production-ready.

## Contract Change Checklist

Before changing a contract:

1. Name the caller that depends on it.
2. Name the test that will catch a regression.
3. Update the source-of-truth file or generated artifact.
4. Update the frontend bridge when HTTP shape changes.
5. Update runbooks when deploy/runtime behavior changes.
6. Update ADRs when the decision changes the long-term architecture.

## Patient-aware note-template previews

Patient-aware note-template previews bind an exact immutable revision, protected
patient and explicit encounter UUID or null. The exact POST operation is a
read-only calculation for offsite policy and uncertainty handling; it retains
ordinary Full/documentation/demographics authority through final database time,
without inheriting emergency access or management authority. The response is a
bounded string/one-level string-map patch. Eight literal allowlisted tokens use
server demographics and a disclosed UTC date; missing values remain literal.
There is no expression evaluation, arbitrary override, implicit latest revision
or saved note/command receipt. Applying a reviewed preview and saving a UUID note
remain separate. A current access denial clears both preview and applied draft;
reads never acknowledge an uncertain clinical write.

## Governed referral responses

Referral routing DTOs expose status without specialist notes or recommendations.
Clinical response context, bounded history, exact revision and actor-bound receipt
reads use a separate retained Full/ordinary relationship purpose. Draft,
completion and reasoned amendment are immutable UUID/CAS commands; completion time
and original receipts remain stable after later amendments. The legacy completion
operation returns a typed409 and has no successful write fallback. Appointment
booking and referral scheduling commit atomically with current scheduling proof.

Saved-state review after losing an original RAM request is explicit manual review,
not confirmation of that request. Only actual fresh protected transport reads and
a separate fresh acknowledgment may clear its opaque barrier. Current denial,
authority or context transitions invalidate older proof, including active retries.
Migration024 requires coordinated runtime/schema/ops deployment; earlier runtime
rollback is refused. See the checkpoint17 verification and runtime-schema scope.

## Reviewed admission moves and effective task routing

Placement context, eligible destination search, bounded metadata history, exact
move detail and actor-bound original receipts use an explicit Patient Chronicle
admission purpose. A reviewed UUID command atomically preserves the episode,
advances its physical placement revision, closes/opens placement intervals,
changes bed states, routes every open task and records immutable evidence/audit.
Source ward or section inactivity alone does not block release from an existing
consistent occupied placement; all source ownership, interval, scope and current
authority proofs remain required. Every destination ward/section must be active,
including resources shared with the source. New admission/reservation/activation
also retain their own active ward/section eligibility through commit.

The single routing policy clears open-task assignments. An oversized membership
refuses the whole move. Terminal task evidence and original ward/instruction
provenance remain unchanged; current lists and decisions use service_ward_id.

Existing placement observations expose an unknown prefix. Known interval
occupancy stops at one database snapshot timestamp and reports partial coverage;
unknown attribution and zero-capacity rates remain unavailable rather than zero.
Current active bed capacity and full requested-range rate denominators are
explicit bases. Canonical facility episode totals are absent for ward filters.

Current facility/profile/session/network, Full/demographics, admission authority,
ordinary patient relationship and actual ward scope remain authoritative through
waits and final database time. Open task routing adds real nursing authority.
The UI reviews exact source/destination/membership tokens and does not choose a
destination automatically. Lost-payload saved-state review is manual, single-use
and invalidated by later denial or scope transitions, including during awaits.
Migration025 requires coordinated runtime/schema/ops deployment; old024 rollback
is refused. See checkpoint18 verification for the current acceptance boundary.

Referral consultation commands preserve explicit care context:

- One immutable start belongs to the exact patient/referral. New outpatient care
  requires an explicit existing-visit or no-visit choice. Reusing an admission
  retains its exact encounter, visit, encounter type and admission chronology.
- Selected waiting/called/in-triage/triaged/in-consultation/on-hold visits may
  transition to consultation after explicit review. This transition does not
  assert that triage finished. Checkout-ready or terminal visits cannot be
  revived through a new encounter or generic consultation start.
- Scheduled referrals require an eligible exact local appointment and retain its
  bounded status/time/clinic/practitioner snapshot. There is no implicit check-in
  or inferred appointment. Accepted referrals with a stored booking are
  inconsistent and must be resolved before first start.
- UUID receipts preserve the original reviewed command and resulting link.
  Current link state does not prove an uncertain earlier request's outcome.
  Start capability grants neither clinical-documentation view nor note editing.
- An encounter bound to an admission or consultation keeps its original care
  identity after closure. A recorded non-null admission visit cannot be replaced
  while attaching a first encounter. First attachment must match that visit.
- Restricted-record intake overrides remain intake decisions. They do not grant
  historical Chronicle access. A limited preparation surface must rely on its
  own protected context, keep the chart hidden and obtain current authority for
  each command. An immutable original start actor may supply historical ordinary
  relationship evidence under independently current clinical read grants.

## Organization-unit maintenance

Organization create, rename, retire and reactivate are original-actor UUID
commands with typed canonical reviewed input. Later commands compare an exact
unit version. Facility, identity, code, type, parent and creation time remain
immutable; exact-state no-ops preserve unit version/timestamps while recording
their own immutable receipt. Ordinary directory responses cannot confirm an
uncertain command. Only the exact current original actor/request receipt can
establish review, with separate acknowledgment of any persisted recovery notice.

Both active-state transitions refuse recorded child units, positions or scoped
permission references, including inactive/history rows. This prevents silently
restoring legacy scoped authority. New reference publication retains the actual
active same-facility unit/parent. No cascade, physical deletion, reparenting,
membership, leadership or coverage capability is implied by this slice.

Writes and original receipts require current AdminAuthorityManage and Admin,
with retained privileged session, password and network proof and final database
time. Ordinary bounded directory reads keep their existing read authority.
Migration027 requires coordinated runtime/schema/ops deployment; supported
rollback to026 is refused after027 commits. See checkpoint20 verification and
the runtime-schema compatibility scope for exact acceptance limits.

## Storage-location maintenance

Location create, rename, retire and reactivate are exact original-actor UUID
commands. Later commands review an exact version; facility, id, code, type,
temperature zone and creation time stay permanent. Exact-state no-ops preserve
location version/timestamps and record an immutable receipt. Name correction may
preserve a used location. Both state transitions in this slice refuse every
operational reference, including zero stock and terminal history. This is an
unused-maintenance capability; it does not implement used-location closeout.

Actual reference publication retains an active same-facility location inside its
own transaction across13 edges in10 tables. Unchanged historical links remain
available for evidence and closure. InventoryView protects administration reads;
InventoryManage, Inventory feature, fresh
credential proof and retained facility/session/network authority protect commands
and original receipts through final database time. Admin role is not substituted
for existing inventory policy.

Directory/detail/stock reads cannot confirm an unknown command. Exact
actor-bound original receipts may establish review; a separate acknowledgment
clears a persisted recovery notice. A retained error handle alone cannot clear
it. Actual response leases must survive receipt validation without a later
denial, cancellation, scope transition or uncertainty-identity change. No raw
command body survives reload. Migration028 requires coordinated runtime/schema/ops
deployment; supported rollback to027 is refused after028 commits.

## Password-only sign-in and same-session credential confirmation

In the current release, all staff use their own password, including administrators.
Passkey setup, challenge, recovery-code and management routes are disabled.
POST /auth/reauthenticate accepts only current_password for a live session.
It shares the existing durable login attempt and crypto admission budget.
Exact password bytes are verified outside the database transaction; finalization
retains current account/session/version/profile/factor and original authority
proof. Original database admission time becomes monotonic password proof, with
an atomic assurance_version increment and minimal own-session audit. Refresh
cookie/material, family and idle/absolute horizons remain unchanged. No factor
evidence is manufactured. Older JWTs retain their older credential freshness.

The exact own-auth network exception grants no business-write authority and
does not relax mandatory password change. Authorization still checks the exact
facility, current permissions and the 15-minute password window on protected
operations. Controlled-stock approval requires a distinct named witness with
verification after preparation. Migration 081 records witness_verified_at and
the audit event identifies the verification method.
Token/session validity and optional workflow continuity are distinct checks:
ordinary continuity requires unchanged factor evidence, while a genuine expired
evidence downgrade may require fresh review. Invalid session, revision or
strengthened factor claims must fail closed. Staged current network proof is
still required to retain workflow continuity. Credential response failure never
authorizes automatic business replay.

A retained original write handle clears only against still-current actual
saved-record proof. Actor-bound original note amendment receipts use their exact
request UUID, protected patient/note, action and reconstructed original command
fingerprint across the different read/write route families. Later denial,
cancellation, scope activation, active retry, changed uncertainty identity or
storage failure invalidates that proof. No clinical body is persisted by the
opaque recovery ledger.


## Appointment service maintenance

Scheduling services retain permanent facility, UUID, code and creation identity.
The bounded administration directory and detail require AppointmentView with
current Appointments and demographics visibility. Reviewed creation, metadata,
retirement/reactivation and original command receipts use AppointmentManage,
the existing fresh credential policy and retained session/facility/network
authority through the final database clock. Ordinary credential confirmation
does not invent Admin authority or an enrolled factor.

Commands use exact original-actor request UUIDs, strict intent digests, expected
versions and immutable original receipts. No-ops preserve versions and update
time. Directory/detail reads cannot acknowledge an unknown write; the exact
original receipt remains recoverable after a later lifecycle change. New name,
code and duration input is validated without rewriting historical blank labels
or positive int32 durations above the current new-input limit.

New references retain active same-facility service proof across appointment,
series, session/template owner and allowed-service publication. An active future
template generator prevents retirement. Finite existing sessions and bookings
remain evidence and retain reschedule, arrival and cancellation. Actual retained
parent membership is serialized with generation; malformed legacy redundant
facility edges cannot silently become unrestricted new-publication authority.
Facility session owners must be absent or match the actual session facility.
Historical closure retains its existing path. Missing-only default provisioning
preserves configured General UUID, metadata and retired status.

The UI uses the generated contract, scoped bounded queries and a separate exact
selected-service read. Current denied/error catalog evidence clears new booking
choices; merely restoring one detail cannot revive them. The grouped booking
workflow retains its real original request UUID for explicit receipt recovery.
Older single/waitlist contracts are not represented as UUID-complete workflows.
The shared SearchBar forwards its actual input ref, standard identity and ARIA
attributes so the real shadcn form label/control relationship reaches the input.
Migration 029 requires coordinated runtime/schema/ops deployment; runtime 028 or
earlier is not a supported rollback after 029 commits.
The application UI also needs the existing explicit
`system.deployment_capabilities.view` permission to resolve enabled modules.
Scheduling commands do not grant that prerequisite or any additional authority.
That ordinary capability read does not assign an admin role. Optional inbox,
notification and dashboard reads require their own current permission and
feature. Unavailable data stays unavailable until a fresh authorized read;
restoring clock readiness alone cannot revive an earlier result.

The notification bell reads `GET /api/v2/appointments/upcoming` with the
same appointment and demographic grants as the schedule. The server binds
facility and practitioner to the authenticated request. A confirmed booking
is stored as `scheduled`. Only bookings starting strictly after the database
statement time qualify. The response contains that time as `as_of`, the exact
`total`, and at most five appointments ordered by `starts_at` then `id`.
The bell adds the separate recipient-scoped unread Inbox count. Opening an
appointment does not mark any Inbox message read or change the booking.

Service preparation can be cancelled before submission, including after its
success lease expires. Actual writes retain the existing close/re-entry lock.
A current GET denial can conceal its own review through a transport-owned,
error-identity witness bound to exact committed authority values and raw
transport ownership in private memory. It grants no read, write, receipt or
acknowledgment authority; stale, cancelled, copied or forged errors cannot use it.

Authentication proof and session deadlines use raw database observations with
conservative monotonic elapsed time. Cached context clones refresh their
observation through the existing current-session probe without renewing stored
cache TTL. A proof absent or future at hydration cannot mature in the cache.
Issuer JWT lifetime remains independently bounded by the signed iat/exp and the
existing min(floor(password proof), issuer iat) mint rule. Observational response
clock fields grant no authority. Ordinary confirmation returns only its own
transaction's admission, published password proof, session and assurance revision;
it cannot claim a later concurrent confirmation as its own result.

The frontend admits clock budgets only through actual current transport response
provenance, subtracts monotonic elapsed time and restores a persisted session only
after a real refresh. Clinical requests pause while current session/network
evidence is unavailable. UI instance retention across a verified refresh compares
observable proof and authority only. The current DTO cannot establish equality of
same-second high-resolution predecessor password proofs after session-local
assurance reset. Strict transport, query, write and acknowledgment scopes rotate;
the UI retention decision grants no business authority or automatic replay.

## Inventory item governance

Ordinary medication/supply item creation, current catalog correction and unused
item lifecycle use exact original-actor request UUIDs, strict reviewed input,
logical catalog versions and immutable original receipts. InventoryView governs
the bounded administration directory/detail/history. InventoryManage governs
commands and own receipts, with the existing ordinary credential policy and
retained facility/session/profile/network/feature authority through
the final database clock. Neither operation grants an admin role or factor.

Current metadata and history are distinct. A supported past/today correction
updates current metadata at publication and appends its own immutable revision.
Same-day and out-of-order reviewed dates are supported. A new UUID recording an
identical projection still appends a revision/audit without changing the catalog
version. Exact UUID replay returns the original actor's result before applying
later CAS or eligibility to a new command. Lifecycle no-ops preserve current
state/version while recording one original command/audit. Supplier timestamps
are separate from the catalog CAS token.

Legacy dated rows retain their exact original intervals. New writes do not close
or normalize those rows. History has separately tagged legacy dated records and
governed corrections, ordered by recording time/source rank/UUID, including ties
across tables. General history exposes reason presence, without actor or private
reason text. Only an actor's original receipt includes its reviewed input and
actor attribution. Imported future intervals remain historical evidence; future
activation and true as-of projection are separate work.

Permanent item identity, facility, category, classification and creation time
are retained. New or changed text is bounded and validated; unchanged raw legacy
blank/long/spaced values remain available for correcting another field. Unknown
and controlled classifications remain readable in the governed administration
projection; their unit/lifecycle operations are unavailable. Unit/lifecycle
changes require an ordinary item with no retained operational reference in any
of ten direct stock/clinical/template/requisition families, including zero or
terminal records and malformed redundant facility edges. Pure catalog history
does not itself make an item used. No quantity conversion or stock rewrite is
implied by metadata correction.

New/changed references retain an exact active local item before publication.
Unchanged historical links retain their existing closeout rules. Item and source
locks, sorted code/request try-reservations, immutable evidence and final current
authority prevent partial publication; refusal is separate from an unknown
transport result. Missing-only item-to-supplier link initialization binds a
canonical supplier UUID after the seed loops and preserves configured item links
and catalog state. At checkpoint24 the baseline supplier-row UPSERT remained
a separate preservation gap. Checkpoint26B adds missing-only supplier-row
provisioning that preserves configured metadata, availability, provenance and
times; this does not replace or broaden the accepted item-link guarantee.

Transfer request metadata has a strict exact raw expected_unit and stores the
reviewed requested_unit. Existing legacy rows retain NULL when the unit was not
recorded. Item/location proof, insert, readback/codec, audit and final authority
share one transaction. This command creates a request only; it does not move
stock or implement completion, conversion or UUID replay. Its existing onsite
InventoryManage policy does not acquire the catalog's fresh-credential gate.

The frontend uses generated methods, scoped bounded queries and explicit exact
review. Current denial/error conceals stale protected choices. Ordinary current
directory/detail/history reads cannot resolve an uncertain catalog write. Only
its exact original actor/input/fingerprint receipt can establish that result.
Existing UUID-null or ambiguous legacy uncertainty stays unresolved; a new
catalog UUID cannot acknowledge another family. The unkeyed transfer workflow
retains the existing uncertainty barrier, has no automatic retry or fabricated
receipt, captures the reviewed unit before awaiting and locks dismissal during
actual dispatch. The actual list and form read audiences are separate purposes.

Migration030 is a coordinated breaking write/runtime epoch. Matching API,
worker, migrator, actual OpenAPI/SDK and ops protocol are required. Runtime029
or earlier is not a supported rollback after030 commits. Old artifacts are not
assumed to recognize future migrations merely because readiness can succeed.


## Inventory category governance

Current metadata, direct-parent links, and unused lifecycle commands at epoch 031
retain ordinary `InventoryView` read proof and separately authorized management
commands/original receipts. Parent links imply no inherited item membership.

## Inventory supplier governance

Supplier administration exposes bounded directory, current contact/address
correction, unused lifecycle, scalar history, and original-actor command
receipts alongside the compatible eight-field contact list. Ordinary reads retain
current `InventoryView`, Inventory feature, facility/profile/session/network,
and final-time proof without a management or fresh-credential requirement.
Commands and own receipts retain current management and ordinary credential
proof. A current read is not an acknowledgment of an unknown command.

Nullable choices and unchanged raw historical values remain exact. A no-op keeps
the supplier revision/time while still recording its original receipt/audit. New
item pointers retain an active local supplier; any retained item reference blocks
lifecycle changes. Purchase-order supplier text is not rewritten. Own search
projection changes share the command transaction; cached Omni labels may lag
until turnover/refetch. Missing-only supplier provisioning and the existing
missing-only item link remain distinct guarantees. Schema 032 is a coordinated
breaking epoch requiring matching binaries and the deployment quiesce fence.

## Optional guided-onboarding transport

The active compiled Rust API has no guided-onboarding producer. Optional
startup reads/actions must reject unsupported transport before legacy fetch,
detach unavailable observers, preserve cancellation, and mask retained legacy
state. Held callbacks recheck transport before navigation or mutation.

## Laboratory catalog availability

Laboratory catalog governance exposes bounded directories, detail, scalar
history, and original-actor UUID receipts for existing facility test and panel
availability. The metadata purpose requires current catalog management and
Laboratory authority without patient, ordering, verification, or deployment-administrator
authority. Clinical catalog operations retain their separate purpose. Current
transport leases, cancellation, scoped keys, and current denial handling bind
the BoardUI workspace; detail/history cannot acknowledge an uncertain command.
Recovery requires the exact current original-actor receipt, with no automatic
POST retry.

Migration 033 retains complete source selection, current authority, and final-time
proof. Configured defaults and memberships remain preserved; unavailable required
seed definitions cause a whole optional laboratory journey to skip. Retained demo
clinical evidence refuses reset.

### Patient workspace boundaries

The Rust V2 UI requires Patients and Encounters, demographics and full clinical
visibility, and both `patient.demographics.view` and `clinical_documentation.view`
to open or print Chronicle. A bedside workspace or clinical staff assignment
is required. An administrator also needs separate clinical management authority.
Patient-specific relationship, emergency grant and current network checks stay
on the server. A selected workspace never grants write access. The selected
encounter-list admission link wins over a thin same-ID active-context object.
An unresolved or denied startup cannot rewrite the requested visit.

Patient detail and current contexts require the same Patients feature and
demographic access as the registry. Stock permissions alone do not establish
registry access. The operational projection withholds triage acuity from
users without full clinical read authority. Contact, consent and insurance
reads retain their own checks.

Provision stock-only users with the Inventory feature, `inventory.view` and
`inventory.manage` as needed. Their patient visibility is empty. The stock
workspace needs no Patients, dashboards, notifications, pharmacy or controlled
register access. Inventory directories, movements and procurement work without
patient grants. Stock history replaces dispensing notes with the fixed reason
`pharmacy_dispense`. Dispensing and controlled workflows retain separate checks.
The workspace label does not remove existing grants. When converting an older
account, remove unrelated permissions, features and visibility, check inherited
authority and invalidate its previous sessions.

Laboratory order detail can include `patient_context` for authorized laboratory
or full clinical readers. It includes the most recent verified result strictly
before the order for each exact ordered test on that patient at that facility.
Order lists and mutation responses omit this context. Clinical indication text
belongs to the order. Reading linked problems requires separate clinical access.

The dispensing safety request supplies the selected `prescription_id` to the
existing pharmacy context endpoint. Only the matching patient's dispensing
or discharge order can supply order-specific details. The response separates
active and held medication statuses, reports truncation of either bounded list,
and omits problems, clinical notes, unrelated laboratory data and charges.
Missing allergy data and an empty list are distinct states.

### Patient Chronicle, 16 December 2026

The startup response carries identity on `patient` and current visit details
on `active_context.encounter` and `active_context.admission`. The canonical
lists are `summaries.problems`, `summaries.allergies`, `summaries.medications`,
`summaries.labs` and `summaries.vitals`. The first vital is the most recent
measurement. An empty active medication list remains empty even when the
separate prescription history contains records. Notes, encounters, care team,
permissions and access source retain their separate meanings.

Both timeline endpoints expose `id`, `type` and `occurred_at` on the entry.
Nested clinical data keeps its own field names. Cursor ordering is unchanged.
The UI derives legacy view fields in memory. On a ready, authorized connection,
an explicit Chronicle link can warm route code and the private startup
validator after 65 ms of pointer or keyboard intent. The prefetch uses
the scoped startup transport key and abortable adapter. Its only retained
query value is a short-lived completion flag. Drafts or unsettled writes
block speculative data reads. A denial still revokes affected access.

The mounted reader adds its own observation identity and always makes
a fresh authorized request. A speculative response cannot admit a patient,
set server time, acknowledge a write, or count as recovery evidence. A
conditional match still requires current patient access. Paginated worklists
can retain an inert prior page only with the same mounted access proof and
compatible filters. Never carry these rows across logout, a denial, profile
or facility changes, or an unconfirmed network decision.

Roll out the compatible frontend first and refresh older open tabs before
switching the API. Older clients require a redundant lab list. The updated
reader accepts both releases and validates every supplied ordered lab
definition before admitting the response. Roll back the API first if needed.

Startup and timeline pages share a newest-first projection ordered by
`(occurred_at, entry_id)`. Original notes use creation time. Each immutable
amendment has its own version ID and time. Only full access can return shortened
previews, authors and amendment reasons. Complete text and comparisons require
protected detail and version reads.

Verified or corrected results use the recorded verification time when present.
Order, collection and entry times keep their distinct meanings. Tests without
a result remain identifiable by order and test. Missing times remain absent.
Encounter scope preserves patient-wide problems and allergies.

Dedicated Ward Round writes now return `ward_round_retired` for authorized,
well-formed requests. Historical reads and original receipts remain protected.
See [retirement and deployment checks](../v2/ward-round-retirement.md).

### Patient Chronicle observation rounds

`POST /api/v2/patients/{patient_id}/clinical/observation-rounds` accepts a shared
`measured_at`, optional encounter and visit IDs, and one to twelve distinct
`readings` with `entry_type`, `value` and optional `unit`. The server checks the
same patient, care context and write authority as individual chart entries.
It assigns one UUID and inserts the full set atomically. A second request
creates a separate round even at the same time. An unconfirmed response
requires reviewing the chart before another submission.

Each returned chart entry includes `observation_round_id`. The same field
appears in Chronicle vital summaries and in timeline `data`. Pagination
continues to use individual event IDs and times. Group readings after
deduplicating loaded pages. Historical readings with no round ID stay
separate. The existing single-entry endpoint assigns a new round to each
write. A nursing vitals submission retains its admission access checks and
writes the ward record and Chronicle readings in one transaction. The ward
record ID is the shared observation round ID.

`POST /api/v2/nursing/vitals` accepts up to seven optional
`additional_observations` alongside at least one core nursing measurement.
The write receipt confirms these readings. Ward list responses stay compact.
Read the observations back through Chronicle. The extra types are weight (kg),
height (cm), blood glucose (mmol/L or mg/dL), pain score (0–10, unit /10),
clinician-recorded NEWS2, oxygen support and flow (L/min). Flow requires a
supplemental oxygen device or support type in the same round. No support
is inferred when the field is absent.

Chronicle startup returns up to five readings per core type and the most recent
measurement per additional type in `summaries.vitals`, newest first. The bar
only compares consecutive numeric readings with matching measurement units
and care context. Blood pressure keeps its systolic and diastolic series.
BMI is derived only from weight in kg and height in cm with the same round ID.
The bar shows no inferred NEWS2 score and makes no treatment recommendations.
