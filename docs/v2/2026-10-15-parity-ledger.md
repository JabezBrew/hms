# Python to Rust and UI feature parity

Updated 2026-12-10. Scope covers all phases after the
phase-one release. This ledger extends `v2-cutover-scope.md`. The dated records
below describe the source and evidence at each checkpoint. Use the December 10
follow-ups for changes to those statuses. Python supplies the behavior reference.
Rust access and PHI contracts govern the active implementation.

## Acceptance rule

A workflow is complete only after its active Rust route, authorization,
persistence/lifecycle, generated frontend adapter, reachable UI, failure states,
and meaningful regression checks exist. Existing equivalent Rust workflows do
not need another Python-shaped endpoint. A route, disabled screen, mock, empty
array, or passing build alone does not establish parity. External integrations
also need configured sandbox validation before they can be described as working.

## Phase 2: clinical list correctness and usable existing contracts

| Workflow | Source evidence | Gap / acceptance | Status |
| --- | --- | --- | --- |
| Patient/admission MAR | Python `apps/nursing/views.py`; Rust `services/ward/mar.rs`; UI `nursingQueriesV2Bridge.js` | Facility-page client filtering can omit a patient's doses. Server patient/admission/time/status filtering, bounded cursors, access checks, pagination beyond 100 unrelated records. | implemented; local acceptance in phase-two verification |
| Explicit prescription stock link | Python pharmacy dispensing inventory linkage; Rust `clinical.rs` and `pharmacy.rs`; `AddPrescriptionSlideOver` | Backend accepts stock UUID but UI supplies none. Minimal active facility medication catalog, explicit selection, no fuzzy name-to-stock mapping, no inventory permission expansion. | implemented; local acceptance in phase-two verification |
| Security Settings | Python `users/mfa_views.py`; Rust `routes/auth.rs`; UI `auth.js`, `useSettingsQueries.js` | Real passkey status/enrollment/assertion test and recovery-code generation are hidden behind unsupported placeholders/wrong aliases. Expose existing contracts with cancellation, current-password guard, ephemeral code display. Enrollment is not second-factor login or fresh-proof enforcement. | implemented; local acceptance in phase-two verification |
| Existing item catalog correction | Rust `inventory/catalog.rs::apply_catalog_edit`; UI `ItemDetailPage` | Connect audited effective-dated code/name/unit correction. Do not enable unsupported whole-item CRUD or promise future activation without a projector. | implemented; local acceptance in phase-two verification |
| Emergency access | Rust `services/patients.rs` break-glass; UI `useChronicleBreakGlassAccess.js` | Dedicated category, fresh reauthentication, two-hour expiry, bounded grants, revoke/end, authoritative remount and invalidation UX. | implemented; second-checkpoint acceptance |
| Other scoped nursing lists | UI `nursingQueriesV2Bridge.js` fluid/treatment/alert/handoff methods; corresponding ward services | Same first-page filtering risk. Add server scopes and complete aggregate semantics rather than summing truncated rows. | ninth checkpoint adds task/vital/monitoring scopes; tenth checkpoint adds fluid live authority, selected-admission context and atomic ward-round producers; frozen local acceptance passed |

## Phase 3: clinical lifecycle and documentation depth

| Workflow | Python behavior reference | Required Rust / UI work | Status |
| --- | --- | --- | --- |
| MAR nonadministration / PRN | `nursing/models.py` medication outcomes; `nursing/views.py` | Missed/refused/held actor/reason/notes and single-dose PRN provenance; retain source prescription locking and immutable administration history. Compatibility dialog drops outcome fields; active grid lacks these choices. | outcomes and source-linked PRN implemented; third/fourth checkpoint acceptance |
| Patient treatment / supply | `nursing/models.py` treatment entries; `pharmacy/services.py` | Actual generated courses, complete ordered/dispensed/administered evidence, local stop and explicit repeat schedule demand. Never infer physical bedside stock or supply days from incompatible quantities. Ward stock requisitions are separate. | selected-admission generated-course context, bounded history, complete counts, local stop, reviewed next windows and immutable receipts implemented in thirteenth checkpoint; frozen local acceptance passed (738 Rust, 2,291 frontend and 69 native HTTP checks); full pharmacy allocation and rendered/live evidence remain separate |
| Fluid corrections and facility thresholds | `nursing/models.py`; `core/views.py` fluid settings | Audited corrections, categories/notes, effective facility thresholds and monitoring integration; server complete totals. | implemented; fifth checkpoint acceptance plus tenth checkpoint live-authority and selected-admission hardening; tenth local acceptance passed; browser/staging pending |
| Clinical handover | `nursing/models.py` shift handoff | Patient narrative/context CRUD and correction history; Rust ward/recipient/shift header alone is partial. Python has no delivery or recipient-acknowledgment contract. | inpatient Chronicle narrative, amendments, immutable history and void implemented in eighth checkpoint; outpatient scope remains queued |
| Prescribing documentation and renewal | `clinical_notes/models.py`, `views.py` renewal action | Persist supported instructions/reason, explicit replacement/renewal provenance with no source-course resurrection. | implemented; seventh checkpoint, including shared PRN safety history; see verification boundaries |
| Note/template governance | `clinical_notes/views.py` revision/review/publish/render/duplicate | Versioned schema and visibility, review/publish lifecycle, safe render and historical preservation. | strict immutable commands, pinned revisions, scoped history/CAS/receipts and Chronicle/catalog UI implemented; fifteenth adds immutable template history and reviewed facility-shared copies, sixteenth adds bounded patient-aware preview/apply through existing reviewed UUID saves; combined frozen local acceptance passed (842 Rust, 2,432 frontend and 107 native HTTP checks); optional review/publication, private sharing and browser/staging remain separate |
| Referral consultation handover | `referrals/views.py` consultation and response draft | Direct consultation/context handoff and real draft-response editing. Preserve exact patient/referral and immutable completion evidence. | seventeenth checkpoint implements protected Chronicle draft/completion/amendment, immutable history/receipts, exact recovery and atomic appointment scheduling; frozen local acceptance passed (868 Rust, 2,532 frontend,151 ops and138 native HTTP checks); consultation encounter engine and rendered/live evidence remain separate |
| Referral consultation encounter | Python referral consultation handoff; active Rust consultation services | Explicit outpatient/no-visit/selected-visit or exact active-admission reuse, current patient confirmation, immutable appointment/source evidence, original UUID recovery and independent Chronicle/note authority. | nineteenth checkpoint frozen local acceptance:957 backend tests after two documented fixture-target repairs, prior2,732 frontend full suite plus299 final affected tests/seven independent controls,161 ops and111 assertions over actual HTTP with persisted exact care links/notes/receipts; rendered/live evidence remains separate; see phase-nineteen verification |
| Admission advisory tasks | `admissions/models.py`, `views.py` | Advisory create, complete and acknowledge-unresolved lifecycle without reintroducing manual discharge-clearance bypasses. Python has no separate reopen action. Existing source-driven discharge blockers remain authoritative. | core eight-type nonblocking checklist, terminal evidence/receipts, Chronicle UI and case-close retirement implemented in eleventh checkpoint; role inbox/assignment remains queued; eleventh frozen local acceptance passed; browser/staging pending |
| Atomic ward-round workflow | `clinical_notes` ward-round actions; Rust ward-round routes | Complete reviewed draft, source-aware atomic commit, immutable original receipts, real artifacts, selected admission and retained uncertain-write UI. | implemented in tenth checkpoint; frozen local acceptance passed; later history selection and broader prescribing remain separate |
| Ward transfer | `wards/views.py::request_transfer`, `wards/models.py::WardTransfer` | Python performs an immediate transfer with source/destination allocation logs; it has no separate acceptance/cancellation state machine. Implement an explicitly reviewed atomic move, destination eligibility, conserved occupancy, care-context continuity, immutable evidence and Chronicle UI under the active Rust admission model. Existing beds/staff assignments are separate. | eighteenth checkpoint implements reviewed same-episode moves, effective task routing and honest placement history/analytics; frozen local acceptance passes (914 Rust,2,631 frontend,156 ops,52 native checks and400 warm protected requests), including92 fixture/seed controls and actual contention/recovery regressions; rendered/live acceptance remains open |

## Phase 4: access administration and trusted runtime

| Workflow | Evidence | Required work | Status |
| --- | --- | --- | --- |
| Grant revocation | Python `organization/views.py`; Rust admin list/create + expiry queries | Append-safe authority/permission/delegation ending, permission-version invalidation and immediate request denial. Socket reauthorization remains a realtime slice. | request lifecycle implemented in third checkpoint; realtime queued |
| Organization lifecycle/membership | Python clinical units/members/coverage; UI `organization.js` | Audited unit updates/activation and hierarchy constraints, scoped membership/coverage; replace empty-array placeholders only when real contracts exist. | twentieth checkpoint implements original-actor UUID/CAS unit create/rename/retire/reactivate, retained references, preserving provisioning and bounded directory UI;34 focused backend/26 schema controls plus final combined1027 Rust/3077 frontend/181 ops checks pass; actual old-client native persistence and400 protected reads pass; membership/leadership/coverage/rosters remain queued |
| Account setup/reset delivery | Rust `state.rs` delivery interfaces / reset request | Trusted reset adapter, bounded asynchronous delivery, no raw-token persistence/logging, account-locked all-link invalidation and stale-proof fencing. Durable retries and actual configured provider delivery still require work. | adapter/lifecycle implemented; external sandbox and durable delivery queued |
| Strong authentication | Python MFA flow; Rust enrollment primitives | Verified second-factor login/recovery and fresh privileged proof; enrollment alone is insufficient. | genuine signed factor login/recovery/step-up, restricted first setup, credential management and privileged workflow protection implemented in twelfth checkpoint; frozen local acceptance passed (689 Rust / 2,202 frontend / 40 native HTTP checks); the earlier isolated fresh-proof rejection remains under diagnostic follow-up; TOTP, physical authenticator/browser and staging evidence remain separate |
| Offsite network policy | Python `core/models.py`; Rust extractor header facts | Trusted-proxy-derived client provenance, CIDR policy, deny/read-only decisions and facility administration. Never trust caller-supplied location headers. Retain the resolved policy through business waits/publication, including first configuration; policy-setting CAS alone does not establish that stronger guarantee. | current-request policy and exact setting publication implemented in sixth checkpoint; medication transactions fenced in thirteenth; fourteenth checkpoint retains policy proof through reviewed clinical and privileged transactions, fixes target-user publication ordering and preserves exact network denials; frozen local acceptance passed (797 Rust, 2,312 frontend and 69 native HTTP checks); other workflow families and browser/staging remain separate |
| Continuous realtime | Python Channels; Rust dashboard upgrade sends initial delta then ends | Persistent bounded fanout, channel visibility, reauthorization/version changes, disconnect/backpressure/reconnect tests; polling remains fallback. | queued |
| Audit investigation | Python `audit/views.py`; Rust admin bounded list | Filter/statistics parity; export only through governed minimal async/download contract, never historical broad PHI CSV. | queued |

The fourteenth checkpoint also repairs cross-facility staff identity projection,
current named-reviewer eligibility, one-time invoice finalization, concurrent
refund conservation, no-op staff state transitions and uncertain-write recovery.
Reviewer attribution does not establish second-person authentication. Mutation
retries are disabled by default; an uncertain response requires explicit saved
state review. See `2026-10-17-phase-fourteen-verification.md` for the full-run plus
corrected-suite acceptance and native evidence. These repairs do not close the
remaining organization, billing catalog, external delivery or realtime backlog.

## Phase 5: billing and inventory completion

| Workflow | Current evidence | Required work | Status |
| --- | --- | --- | --- |
| NHIS mappings/batches/remittance | Rust billing create mappings, selected-claim batch and structured remittance APIs | Mapping versions and selected-claim batches connected with locked eligibility/snapshots and real UI. Export metadata must preserve later states; remittance has no accounting settlement. | mappings/batch creation and internal export record lifecycle implemented; real download/remittance queued |
| Billing catalog/insurance/cash review | Python billing models/views; UI `billing.js` guarded mutations | Persist supported effective catalog/insurance lifecycle and cash review; preserve immutable finalized invoices/reversal ledger. | queued |
| PSP settlement | Python billing provider modules; Rust adapter guarded | Provider scope, credential isolation, idempotent async intake and settlement reconciliation; sandbox evidence required. | queued; external configuration required |
| Inventory item/location administration | Python inventory; Rust governed configuration | Preserve identity, history, current authorization, exact reviewed input and stock/source constraints through native UI. | twenty-first location acceptance retained; twenty-fourth adds ordinary medication/supply creation, UUID/CAS current correction, tagged immutable history and unused-item lifecycle, with all ten retained reference families. Frozen local checks: 1133 Rust, 3611 frontend, 216 ops/four existing opt-in skips, actual524 SDK/native migration+persistence and finite six-image browser coverage. Used/controlled-item lifecycle remains queued; supplier administration is the separately bounded checkpoint26B slice below, and category administration is checkpoint25. |
| Inventory category administration | Python category metadata/direct parent; active Rust031 and shadcn category workspace | Retain identity, current ordinary read proof, parent/source constraints, exact original commands and lifecycle history without moving stock or implying recursive membership. | checkpoint25 finite local/composite, native and 77-check browser slice verified, with scoped ten-image visual review; committed/pushed as81381dd; wider rendered/live acceptance remains separate. See [verification](2026-11-02-checkpoint-25-verification.md). |
| Inventory supplier administration | Python supplier metadata/address; active Rust032 supplier service/repository and BoardUI workspace | Preserve current authority, raw nullable contact/address values, exact reviewed UUID/CAS commands, original receipts, unused item-reference lifecycle and configured defaults. PO text and assignment/procurement remain separate. | finite eight-operation implementation; complete1,200 Rust /3,856 frontend /595 ops checks pass; finite local native/browser/visual/cleanup acceptance passes; see [verification](2026-11-04-checkpoint-26b-verification.md). |
| GRN/procurement/transfers | Python inventory; Rust limited transitions | GRN correction/rejection, requisition conversion and actual transfer stock lifecycle/conservation. | twenty-fourth closes finite request metadata: exact raw expected unit, nullable legacy stamp, atomic insert/readback/audit/final authority, reachable scoped UI and wire-accurate list/cards. No physical move/completion, conversion, new UUID replay or original-command recovery. GRN/procurement/fulfillment remain queued. |
| Standing orders | Rust previously created metadata and generated empty drafts; legacy UI expects recurring items | Versioned recurring-item payload, populated requisitions and conserved stock issue. Scheduled automatic generation remains separate. | explicit templates/approval/full stock issue implemented; automatic scheduler queued |
| Controlled-stock integrity | Rust controlled register/count/movement and active UI adapters | Active local location/witness, coupled physical/register evidence, serialized movement and single-dispatch errors; no inferred opening balance. | twelfth checkpoint fixes eligibility, drift refusal and unsafe frontend retry; governed reconciliation, cryptographic witness attestation and UUID receipts remain queued; frozen local acceptance passed |
| Catalog versions | Rust legacy dated rows and governed current configuration | Preserve old intervals; distinguish recording from current projection and future activation. | twenty-fourth adds immutable correction revisions, bounded tagged history, same-day/out-of-order reviewed dates and exact original receipts; past/today changes apply current metadata at publication. Future legacy rows remain display-only; activation/projector and true as-of reads remain queued. |

Checkpoint 26A closes the finite Omni personal-recent cache/effective-feature
admission slice: 1,176 tests in one complete Rust workspace run and actual
protected HTTP/SQL checks pass. See its
[verification](2026-11-02-checkpoint-26a-verification.md); retained in-flight final
publication and whole-application parity are not implied. Supplier administration
and preserving provisioning (26B) have the actual compiled producer/generated
client, reachable BoardUI workspace and complete local component suites.
Finite local native/browser/visual/cleanup acceptance passes.
The supplier verification records finite runtime/UI/cleanup facts separately;
used-supplier lifecycle, procurement and whole-application parity are not implied. Checkpoint26C repairs the unsupported legacy onboarding
startup transport:3,744 frontend tests,66 browser assertions and40 actual
auth-setup assertions pass. See its [verification](2026-11-03-checkpoint-26c-verification.md).
The Rust guided-onboarding producer remains absent; that feature parity is not
claimed. Attribution of two earlier coarse API500 counts remains unproven.
General item search still
requires explicit rebuild/cache turnover for a local category label rename.
Checkpoint25 closes the stated category slice, not the wider inventory/search
backlog or whole-application parity; see its verification qualifications.

## Phase 6: scheduling, laboratory, configurable charting

| Workflow | Evidence | Required work | Status |
| --- | --- | --- | --- |
| Appointment recurrence | Python appointment generation; Rust `create_appointment_series` repository exists without API | Expose audited series contract/UI with atomic capacity, conflicts, cancellation and exceptions. Normal booking/session templates already work. | explicit real-slot series implemented; fifth checkpoint local regression/HTTP acceptance passed; browser/staging pending; rule expansion and automatic scheduling queued |
| Appointment type/availability administration | Legacy UI guards versus current scheduling contracts | Complete genuine missing administration without duplicating implemented scheduling sessions/exceptions. | twenty-third checkpoint frozen local acceptance: governed original-actor UUID/CAS create/metadata/retire/reactivate, bounded reachable directory, six retained reference families, preserving provisioning and booked-care closure; 1102 backend tests/154 targets, final frontend six gates,196 ops/four opt-in skips and actual native 517 SDK/659 assertions with persisted101 migrations/029 and400 protected reads pass; finite service browser checks pass, broader rendered/live acceptance remains separate |
| Department rosters | Python `organization/views.py` roster generation/import/publish | Staff source, shifts/coverage, publish/override and bounded on-duty projections. Scheduling session templates are not roster parity. | queued |
| Lab catalog management | Python `laboratory/views.py` customize/reset/CRUD; active Rust 033 availability governance and BoardUI workspace | Govern availability of existing definitions separately from definition creation/editing/reset/composition and retained ordered-definition history. Normal lab order through verification already exists. | checkpoint 27 implements the finite nine-operation availability slice; complete 1,245 Rust/4,010 frontend/618 ops checks plus 25 separate storage-guard cases (643 ops/guard total) and actual 549-operation generated client pass. Fresh native17/timing and 326 catalog/80 Ward browser checks pass; selected visuals inspected and exact owned cleanup conserves all 63 unrelated entries. Historical snapshots and the remaining public definition/price/range/TAT features remain queued; see [scope](2026-11-04-laboratory-catalog-governance-scope.md) and [verification](2026-11-04-checkpoint-27-verification.md). |
| Lab self-verification policy | Source-confirmed parity review of current result verification | Reproduce self-entry acceptance and validate the reviewed distinct-verifier rule through actual production interfaces. Normal result verification already exists. | checkpoint 28 source proposal only; regressions and repair remain uncompiled/unrun, with baseline reproduction and correction validation pending; not resolved by checkpoint 27 |
| Lab aggregate result completion | Source-confirmed parity review of result completion | Validate complete required-test and retained-result coverage through actual production interfaces. | checkpoint 28 source proposal only; uncompiled/unrun and not resolved by checkpoint 27 |
| Lab result/order ownership | Source-confirmed malformed retained facility/patient links | Reproduce verification and current-projection behavior, then validate fail-closed ownership and whole-order refusal without partial writes. | reviewed checkpoint 28 source proposal only; genuine baseline and compiled correction evidence pending; not resolved by checkpoint 27 |
| Chart builder and assignments | Python `charts/models.py` templates/fields/assignments/critical entries/trends | Validated versioned schema, assignment lifecycle, safe entries/alerts/trends inside Chronicle. Scalar chart entries alone are partial. | queued |
| Role dashboards / inventory analytics | Existing snapshots plus legacy metrics | Define sourced bounded projections and metric ownership, then implement/test; no fabricated summary data. | queued |

Checkpoint 27 component acceptance covers existing-definition availability and
its separate current metadata purpose, scoped BoardUI leases/recovery, preserved
Ward originals and complete source-aware new publication. Old drafts require
explicit server re-review via save with a new UUID. Optional seed laboratory
journeys skip wholly unavailable sources; retained demo evidence refuses reset.
The final native attempt separately proves the known one-owner permission baseline
addition before demo-refusal conservation. Native17/timing and 326 catalog/80 Ward
browser checks pass; selected final visuals were inspected and exact cleanup
conserves all 63 unrelated database entries. Documentation supplements remain
separate from the executed component maps. The same phase includes the finite UI clock/denial
followup; its 290 focused cases are a subset of the final 4,010-test full run.
The 18 route, 13 admission-linkage and nine initial-loading controls are also
included subsets. Final V10 adds only a Ward completion Alert class-layout repair;
it does not change the clinical command contract.
Earlier native/timing success does not accept the failed browser attempt. The
shared-target [Cargo guard](../../ops/CARGO_BUDGET.md) has 25 separate canonical
lightweight tests; actual Cargo admission and original-six integration are pending.

Historical ordered-definition snapshots are not implemented by 033. The optional
nested order result summary is NULL pending a selection policy. Public creation,
definition editing/reset, panel composition, price, ranges and TAT remain queued.
Snapshot capture and the normal migrator live-layout check before all writes are
checkpoint 28 proposals, not current 033 or whole-parity guarantees. Linux,
hardware, WAN timing and deployment acceptance remain separate.

Ordinary credential renewal and shared recovery hardening are in checkpoint22
local acceptance. The ordinary route requires the exact existing session and current
server policy; passkey confirmation remains separately authoritative. Combined
checkpoints20–22 pass1027 Rust tests/150 targets,3077 frontend tests/343 suites,
181 ops tests/four existing opt-in skips and both actual native scenarios, each
with400 zero-error protected reads. Earlier frontend-only results are superseded
by the final denial/cancellation/storage and note-recovery compatibility controls.
Rendered/browser/hardware/live deployment and full Python parity remain open. See `2026-10-18-phase-twenty-two-verification.md`.

Checkpoint 23 appointment-service maintenance adds a later, separately frozen
local release. See `2026-10-18-phase-twenty-three-verification.md` for its exact
source-bound gates, preserved negative controls and native evidence. Inventory
item governance remains a subsequent slice; neither checkpoint closes full Python
parity, whole-application rendered acceptance or live deployment.

## Phase 7: governed external integration and release proof

FHIR, MPI/merge, record export, cross-facility exchange, AI assistance and tenant
onboarding have legacy implementations or experiments but remain absent from
Rust. The previous cutover explicitly removed them. The expanded request brings
them into the backlog; it does not supply recipient trust, clinical safety,
residency/retention, credential, identity-proofing or provider contracts. Design
those contracts before adding egress routes. A mock provider or disabled connector
must stay labelled as such. Do not send real patient data or buy resources to
make a parity claim.

Each release requires local backend/frontend/contracts/security checks, rendered
desktop/mobile workflow checks against Rust, commit/push evidence, existing free
synthetic staging backup/rollback anchors, exact deployed source/build identity,
readiness, anonymous denial and authenticated persistence checks. GitHub Actions
remains disabled. Phase-one verification is recorded separately in
`2026-10-15-phase-one-verification.md`.

## December 10 local parity follow-up

| Workflow | Current implementation | Remaining scope |
| --- | --- | --- |
| Triage and appointments | Active triage orders waiting and assigned patients by acuity and then arrival. The Emergency preview retains arrival order. Staff assignment requires an active local account. The appointment waitlist consumes active cursor pages. Series cancellation refuses mixed-patient membership. | Legacy assessment-to-clinic handoff that atomically creates a walk-in appointment. Exact waitlist entry lookup for deep links. Automatic recurrence and query plans at representative queue sizes. |
| Admissions, discharge, handover, and care teams | Placement and Chronicle validate episode ownership. Discharge requires the current pending admission and rechecks source blockers after locking. Inpatient handover uses the recorded ward and admission. Encounter care teams require an active local participant. | Outpatient handover, primary team reassignment across wards, advisory-task inbox and assignment, and exact take-home pharmacy clearance. Independent source writers still need discharge fences. |
| Clinical notes, ward rounds, and observations | Current clinician grants control template catalog entry. Structured note validation rejects ambiguous duplicate sections. Ward history reopens saved artifacts with focus restoration and exact current reads. Scalar vitals retain recorded units. | Optional template publication and private sharing. Governed chart schemas, assignments, critical alerts and trends. |
| Medication administration and stock | Chronicle MAR uses exact patient and admission scope and distinguishes a medication hold from a recorded outcome. Treatment history keeps its cursor on refresh. Pharmacy issue binds fulfillment rows to the same prescription, course, patient and admission. The controlled-stock UI exposes the supported register operations and the information they actually record. | Multi-lot issue, bedside stock evidence, patient-linked controlled dispensing, reviewed count reconciliation, exact original receipts and witness attestation. |
| Laboratory | Epoch 034 preserves ordered definitions and the unknown state of historical bindings. Verification protects distinct reviewers, whole-order eligibility, retained result ownership and completion. Follow-up transactions bind specimens to the same order and patient and preserve cancellation during result entry and verification. Chronicle creates an order once using the selected visit. The availability workspace rechecks access before showing an original receipt. | Phase 29 scalar definition creation and correction have a source proposal. Its UI requires a rebase and epoch 035 requires matching ops integration and tests. Panel composition, prices, ranges, turnaround time and reset remain open. The existing order contract has no indication or clinical notes fields. |
| Referrals and NHIS | Completed referrals reopen the exact Chronicle consultation. Eligible users can review a current appointment slot and submit the atomic referral schedule command. The exact claim read supplies patient-authorized receivables. | Exact scheduling-request receipt. External export, remittance allocation and settlement, and payer evidence. |
| Billing and inventory | Invoice search supports multiple terms. Cash closeout serializes with linked writers and retains the closed balance. Receipt-note transitions validate scope and state. Direct transfer requests reject identical locations. Expiry alerts omit depleted stock and the item filter excludes elapsed batches. | Cash review, insurance catalog lifecycle, requisition conversion, receipt-line corrections, stock posting, direct physical transfers, automatic standing orders, and future catalog projection. |
| Organization, audit, and realtime | Organization and staff directories apply filters before paging. Rust keeps legacy-only roster and leadership screens unavailable. Audit applies exact actor and resource-type filters. Rust dashboards and the referral bell use scoped reads without legacy sockets. | Effective unit membership, leadership, coverage and rosters. Audit statistics and governed export. Persistent realtime with recipient authorization, live revocation and backpressure tests. |
| Session and access lifecycle | Existing Rust paths enforce current session, profile, facility, feature and purpose. The covered privileged actions have WebAuthn and live proof contracts. Synthetic webhook tests cover bounded reset delivery and link invalidation. | Real authenticator and configured account delivery, durable delivery retries and broader offsite proof coverage across workflow families. |
| External workflows and release | Rust keeps explicit local consent separate from record sharing. Share and Receive stay unavailable in Rust. | FHIR, MPI and merge, record export, exchange, AI, tenant onboarding, payment providers and account delivery require approved provider and data contracts with sandbox evidence. Native34 and staging, rollback, deployment and hardware acceptance remain open. |

### Local evidence

- The isolated Rust workspace passed 1,362 tests across 75 result groups, with
  zero failures or ignored tests. The frozen run includes schema admission,
  the corrected authorization and lifecycle fixtures, and doctests. Workspace
  formatting still flags existing import order in two repository test files.
- Compiled OpenAPI reproduced byte for byte with 453 paths and 550 operations.
  The generated frontend client passed its drift check.
- All 4,457 frontend tests across 435 files passed. Lint, build, React Doctor
  and the bundle budget passed. React Doctor reported seven warnings. Startup
  compressed entry assets measured 68.34 KB against the project’s 90 KB budget.
- Guarded Chromium passed 42 synthetic checks across BoardUI directories,
  Chronicle dialogs, MAR, laboratory review, and triage. A separate walkthrough
  used the compiled frontend and API with an isolated PostgreSQL database.
  It verified readiness, anonymous denial, sign-in, and rendering a protected
  triage record. The test removed its database after verifying fixture ownership.
- The operations suite passed 652 cases. A separate run passed all four opt-in
  runtime proxy cases and the 12 cases in the same module. The Cargo and test
  runner guard suite passed 65 cases with local process inspection enabled.

## December 10 system implementation follow-up

The earlier verification above applies to its original source snapshot. The
following rows track subsequent implementation and the acceptance each workflow
still needs. Synthetic PostgreSQL and browser runs use disposable fixtures.

| Workflow | Subsequent implementation | Remaining scope |
| --- | --- | --- |
| Scheduling and triage | Assessment-to-clinic handoff books an exact reviewed slot, links the visit and retains the original receipt for recovery after reload. Referrals retain original scheduling receipts. Finite daily, weekly and monthly recurrence uses actual slots and shares booking-conflict checks with single bookings and rescheduling. Waitlist deep links read the exact active entry under current facility and patient access. | Unattended recurring booking authority after the reviewer's session ends and representative queue-load validation. |
| Admission continuity | Patient Chronicle supports outpatient handover for the exact selected encounter. Advisory tasks support reviewed assignment and a scoped team inbox. Take-home pharmacy clearance requires matching inventory movements for the reviewed quantity of each discharge-linked prescription. The issuing pharmacist can recover the original take-home issue after reload. Medical discharge uses submission by the actual author, with a pinned note revision and immutable evidence for the exact discharge and encounter. Independent encounter- or visit-linked invoices serialize with completion of an already-requested discharge. | Primary clinical team reassignment across wards, discharge fencing for other independent writers, and retrospective evidence for clearance that predates retained records. |
| Notes, monitoring and bedside pharmacy | Notes support private draft templates and administrator review with current visibility on nested details and receipts. Chronicle supports versioned chart schemas, pinned assignments, typed observations, critical alerts and trends. Chart publication and reviewed multi-lot bedside pharmacy issue have exact original-actor recovery. | Legacy chart history with attributable schemas, interrupted-write recovery for other chart actions, and patient-linked controlled dispensing. |
| Laboratory | Governed test definition creation and scalar correction retain ordered revisions. Panel membership changes require complete reviewed input. Laboratory catalog administration supports panel creation, panel renaming and positive whole-hour turnaround estimates or explicit Unknown. Orders retain optional clinical notes and return them only on authorized exact detail reads. Staff can reject a specimen for a recorded reason and collect a replacement. Existing results remain available, and the rejected specimen cannot receive a new result. | Governed prices, result ranges, complete default reset and selected panel provenance. |
| Claims and cash | NHIS records submission references and internal remittance allocations with current privileged proof and original command receipts. Closed cash sessions support an immutable reviewed balance. Service prices support reviewed effective dates and preserve the price used by issued invoices. Authorized cashiers can record reviewed drawer movements on the open session they started. The close uses the ledger and retains the recorded balance. | Actual payer file exchange, payer settlement contract, and insurance catalog lifecycle. |
| Inventory | Physical transfer dispatch, custody and receipt conserve exact lots. Exceptions isolate discrepancies and require independent verification before eligible stock returns to the source. Controlled-stock reconciliation requires an independent named witness with fresh passkey proof. Standing templates generate bounded reviewable requests automatically. Governed procurement links requisitions, orders, receipt correction or rejection, and posting. Expiry analytics uses authorized stock counts with server filters and cursor pagination. | Broader used-item and catalog version projection, partial purchase deliveries and corrections after posting, physical controlled-stock count discrepancy disposition, and cost-based valuation and consumption reports. |
| Staffing, audit and realtime | Department rosters support reviewed draft creation, publication, overrides and current-duty reads, including effective team membership, rotation plans and reviewed CSV imports. A reviewed cancellation releases a stale team draft's slot for rebuilding and retains original evidence. Audit has facility-scoped statistics and validates filters before querying. Dashboard and recipient connections support continuous updates and current revocation. Ward and laboratory streams use exact channel scope. | Emergency amendments to published team coverage, effective leadership and clinical authority lifecycle, governed audit export, role analytics, and broader sustained reconnect/load acceptance. |
| Identity, exchange and operations | Local consent records have explicit expiration and strict evidence. Local patient supersession serializes reciprocal requests. Runtime startup checks ordered migrations and reviewed critical database layout. | Real authenticator and durable account delivery, shared MPI, clinical export/exchange, FHIR, AI, tenant onboarding, payment-provider integration, and exact artifact, staging and rollback acceptance. |

Automatic lab range selection requires approved clinical thresholds and source
provenance for population, assay, specimen, unit and effective date. A catalog
reset requires actual seeded defaults for each field and definition. Historical
chart entries may preserve raw values, recorded times, author and existing
critical markers when identity and scope can be established. Earlier labels,
units and calculations require a source snapshot for the corresponding revision.

The database startup gate recognizes breaking epoch 060. Epoch 053 changes
whole-team roster publication, 054 changes effective price selection, and 055
changes the interpretation of transfer custody. Epoch 056 adds nullable lab
order notes. Epoch 057 separates live roster claims from immutable shift
history. Epoch 058 changes drawer accounting, epoch 059 fences result entry
for rejected specimens, and epoch 060 preserves case-specific medical summary
submissions. Rolling back across a breaking migration requires restoring a
compatible database and runtime together.

### Verification through migration 057

- The native smoke checked the exact compiled 057 schema epoch. The production
  frontend signed in to the local compiled API and read a synthetic protected
  triage entry. Anonymous reads were denied and the test removed its database.
- Two identical compiled OpenAPI exports contained 538 paths and 650 operations.
  The generated SDK matched the export. All 4,676 frontend tests passed across
  467 files after correcting the asynchronous assertion in the test fixture.
  Lint, build and bundle checks passed. Compressed startup assets were 69.95 KB
  against the project budget of 90 KB.
- All 735 operations tests passed, including all four actual local proxy cases.
  The run left no owned test proxy resources. The roster cancellation browser
  test passed at 320px and 1280px, including keyboard navigation, read-only
  review and separate confirmation. Procurement and cash review passed their
  four synthetic browser scenarios each. The realtime, laboratory review and
  roster team planning browser runs are separate synthetic workflow checks.
- The frozen Rust run reported 1,473 passes and four fixture failures in 84
  result groups. Those fixtures were corrected for the next full run. This
  result is a record of the 057 snapshot and is not final suite acceptance.

### Verification through migration 060

- The native smoke confirmed the exact compiled 060 schema epoch, readiness,
  anonymous denial, ordinary sign-in, and a protected synthetic triage read
  through Chromium. Its disposable database was removed.
- The database check applied migrations 058–060, checked the exact result and
  summary guards, confirmed that disabling a required trigger was refused, and
  removed its disposable database. Separate cash tests verified signed drawer
  arithmetic and preservation of the recorded closed balance.
- Two identical compiled OpenAPI exports contained 543 paths and 656 operations.
  The generated SDK matched. All 4,683 frontend tests passed across 469 files.
  Lint, production build, React Doctor and the bundle budget passed. React
  Doctor reported 10 warnings. Compressed startup assets measured 70.03 KB
  against the 90 KB budget.
- All 747 operations tests passed, including the four actual local proxy tests.
  Cleanup found zero owned test resources. Another 12 guarded Chromium
  scenarios covered cash movement, specimen rejection, and exact medical
  summary submission and receipt recovery at 320px and 1280px.
- The final frozen Rust workspace run passed all 1,480 tests in 85 result
  groups with zero failures or ignored tests. Emergency grant reads use
  PostgreSQL time, and the password-reset and Chronicle cache fixtures use
  the same clock as real requests. The real invoice issuance regression
  verified both lock orders against discharge completion. The suite used
  the existing shared Cargo target with the isolated 70 GiB floor.

### Local implementation through migration 066

| Workflow | Local implementation | Remaining scope |
| --- | --- | --- |
| Published roster amendments | A reviewed emergency replacement changes only the unserved part of the shift. Coverage retains the original publication and historical intervals. PostgreSQL prevents overlapping practitioner coverage across departments. The BoardUI roster retains the original saved receipt. | Representative sustained roster load and facility acceptance. |
| Cross-ward clinical teams | Ward administrators can enable eligible organizational units with fresh privileged proof. A reviewed cross-ward move can change the primary clinical team and preserve the previous assignment. Patient visibility still requires the existing independent clinical relationship. | Backfill requires attributable evidence for historical assignments. |
| Laboratory catalog | Catalog staff can review and retain explicit GHS list prices and sourced test ranges. Billing and result interpretation continue to use their existing sources. | Seeded default resets and automatic range selection depend on approved values and provenance. Selected order panel provenance is a separate change. |
| Insurance records | Scoped billing staff can create, correct, deactivate and reactivate providers, plans and patient-reported policies. Original actor receipts retain reviewed versions and earlier values. | Verified coverage, agreed payer files and actual remittance exchange require payer integration. |
| Audit export | Fresh password and passkey assurance gate a bounded facility export of approved administrative event kinds and UTC timestamps. The result expires after 15 minutes. Lost preparation responses can recover the exact original export. Preparation currently runs in a bounded database transaction. | Asynchronous preparation, clinical record export and delivery to an external recipient require further work. |
| Deferred appointment booking | Every facility starts disabled. An administrator can bind a dedicated non-login scheduler using fresh onsite passkey proof. It revalidates current reviewer authority, patient scope, revocation, expiry and exact approved slot evidence before publishing one atomic appointment group. A reviewer can revoke a staged group. | Representative scheduling cadence and queue load in the intended deployment. |
| Authority appointments | Access Grants supports reviewed creation for administrators with both staff and authority management permissions. It rechecks the chosen staff member and unit after fresh proof. | Standalone leadership configuration and appointment creation for authority-only users without a scoped staff lookup. |

Release fences advance for each migration from 061 through 066. Earlier
runtimes require their own exact workflow migration history. The local upgrade
and restore rehearsal used separate owned PostgreSQL databases and the exact
compiled API, worker and migrator. It verified the 060 backup and 066
checksums, preserved historical roster rows, fenced out the older runtime
against the upgraded database, and recovered 060 in the separate restored
database. It checked readiness and a protected synthetic triage read in both
versions. Both test databases were removed. The production frontend also
signed in and rendered the protected queue against the compiled 066 API.

Two identical compiled OpenAPI exports contained 558 paths and 675 operations.
The generated SDK drift check passed. All 792 Ops tests passed, including four
against an isolated local proxy. The local production build passed its bundle
budget with 70.61 KB of compressed startup assets. Forty-eight targeted
Chromium scenarios passed at 1280, 375 and 320 pixels across the covered
desktop and mobile variants. They exercised exact clinical team moves,
laboratory values and verification focus, roster amendments, audit export and
recovery, insurance management and deferred appointments.

The repository-wide Playwright preflight reached the privileged owner's
passkey setup requirement in the native production preview. The 32 existing
Playwright tests use password-only sign-in helpers and require a synthetic
credential fixture before the full matrix can run.

Staging and external exchange still require approved configuration,
authenticated acceptance and live evidence.

### Local implementation through migration 067

- Lab orders from the laboratory workflow and ward rounds preserve selected
  panel definitions and exact membership. A bounded shared test dictionary
  avoids repeating UUIDs across overlapping panels. Only authorized exact
  order detail returns this evidence. Prior orders without a retained panel
  snapshot show unknown history.
- The controlled register reads persisted count discrepancies for the exact
  register and pages them before display. Staff see the recorded category,
  severity, reason and status. Discrepancy closure requires a policy for
  review, escalation and any subsequent physical correction.
- Inventory analytics shows posted dispensing quantities with the recorded
  stock unit and facility-scoped cursor pagination. It preserves unknown
  historical units. Financial valuation requires attributable cost and
  currency at receipt and issue.
- Discharge completion and payment reversal share a fence for the exact
  billing episode. Authorized reversals can still run after completion.
  The patient-wide legacy clearance receipt and reuse of historical visit
  identities require separate correction.
- The Rust Admin dashboard shows admitted snapshot metrics under their source
  labels. Missing, stale and denied metrics stay unavailable. Ward capacity
  keeps its separate live read. Additional role metrics require agreed
  definitions and an authoritative source.

The native 060-to-067 upgrade and restore rehearsal passed with exact compiled
artifacts, both old and new API and worker readiness, and safe cleanup. The
067 Ops suite passed all 794 tests. Another five guarded Chromium scenarios
passed for lab panel evidence and controlled register history. The full 067
Rust run found a generated query-parameter classification and a legacy
fixture fingerprint that needed to account for an added optional field. The
next candidate includes both corrections and verifies that the upgrade leaves
historical clinical content and unknown panel selections intact.

### Local implementation through migration 069

- Purchase orders can receive partial deliveries while retaining one receipt
  under review. PostgreSQL credits exact reviewed postings, preserves the
  received stock unit, and prevents reopening accepted receipts or closing
  underfilled orders. Earlier commands remain available through their exact
  original receipts. Paginated delivery history and correction after posting
  remain separate workflows.
- Billing managers can maintain facility categories and correct metadata on
  existing services. The review retains the original actor and exact versions.
  Provisioning preserves reviewed records. The invoice picker offers existing
  service prices, including a recorded zero price. Previously issued invoice
  snapshots keep their original price.
- Configured charts can recover exact assignment, status, and observation
  commands after reload. Recovery requires the original actor, current
  Chronicle access and a matching opaque marker. Existing markers that cannot
  reconstruct the exact original typed input stay unresolved.
- Authority managers can look up eligible active staff with current
  authorization and fresh proof. The lookup returns an opaque user identifier
  and display name, while the full staff directory retains its own permission.
- The exact billing episode fence also covers independent invoice issuance
  that begins before any discharge request exists. It allows an authorized
  invoice after discharge completion.
- Stock receipts retain current inventory authority in the transaction. They
  check its deadline after waiting for the item and storage location and
  before returning any stock conflict or committing. The returned balance
  comes from the same transaction.

The final 069 binaries passed the native 060-to-069 upgrade and restore
rehearsal. The rehearsal recorded their hashes and checked the exact migration
history, protected triage, older-runtime refusal, and recovery of the old
runtime against a separate restored database. The production browser smoke
passed sign-in and a protected triage read against the final compiled API.
All owned rehearsal and browser fixture databases were removed.

An independent stock receipt check ran against the same API hash and exact
069 migration history. With a current grant, a matching unit created one
batch and one movement, and a conflicting unit returned the expected 409.
For each unit, PostgreSQL confirmed that the write was waiting for the item
lock while its grant was current. Releasing the lock after expiration returned
the typed 403 in both cases and left the batch and movement counts unchanged.

OpenAPI exports matched byte for byte and the generated SDK matched all 683
operations across 566 paths. The full frontend suite passed all 4,764 tests
across 485 files. Lint and React Doctor reported zero errors. The production
build passed the bundle budget at 70.77 KB compressed startup transfer. All
798 Ops tests passed, including four against the isolated local proxy.
Twenty-seven additional targeted Chromium scenarios passed for 069 authority
appointments, dispensing and discrepancy history, partial purchasing receipts,
billing metadata and chart receipt recovery.

The last full Rust run that reached all suites recorded 1,506 passing tests
and one stock authorization failure. That failure prompted the fix verified
above. The final guarded reruns stopped at the required 70 GiB free-space
floor, so the full workspace result for the fixed binary remains unverified.
The first 32-case native browser matrix with virtual passkey enrollment and
live session rotation recorded 5 passing and 27 failing workflows. With the
corrected registration, booking, and stock fixtures, a second full native
matrix recorded 15 passing and 17 failing workflows. A third full native
matrix with the staff test sink recorded 22 passing and 10 failing workflows.
Local whole-application browser acceptance remains open.

Five corrected native Chromium workflows passed for patient identity lookup,
registration, profile editing with an exact PATCH and reload, marking the
matching inbox item read, and ward report controls. The profile editor now
loads names and birth dates from the Rust response and sends only identity
fields supported by the update contract. Contact, address, and emergency
contact editing still need a Rust persistence and access contract. The inbox
refresh control now has an accessible name.

The full frontend test run after staff and appointment changes passed all
4,778 tests across 488 files. The calendar month controls have accessible
names and cannot submit the booking form. The suite ran with three workers
and regression fixtures waited for retained write-review evidence to settle.

Focused native Chromium runs verified patient-directory and assigned-patient
navigation to the exact Chronicle, booking, arrival, same-session rescheduling,
organization creation with its reviewed receipt, staff creation and updates,
audit search, rooming, and triage completion. Rescheduling now offers only
currently available choices in the attached session and shows the date in
each choice. Staff setup used an in-memory test sink. Rust staff creation
stopped collecting birth dates, phone numbers, and addresses that its API
does not persist. Permissions continue through the Authority workflow.

The native Ward Board check passed with one exact ward and patient and no
patient search value in the API URL. The Chronicle check confirmed a genuine
403 with the clinical record concealed. The network access guard then replaced
the patient-specific denial, so the browser could not reach the emergency
access review from that denial.

The admission and Chronicle discharge panel now offers a reviewed final
discharge when the exact admission and current source blockers allow it. It
rechecks that state before submission and reads the exact status after an
uncertain response. Fifty-four focused frontend tests passed after integration,
including shared-panel reachability and denied or stale results. The current
nursing release endpoint can replace prior source evidence on another write.
A separate backend candidate preserves first publication, checks the same
admission and ward, and retains authorization through commit. Its guarded Rust
runtime verification and an appropriately scoped nursing read remain open.

Shared purchase delivery history is prepared in separate Rust and UI patches.
The exact SQL passed against the canonical schema with upgraded, draft,
rejected, and newly posted lots. It preserved unknown legacy evidence and
verified paging, exact units and dates, and facility isolation. Eight focused
UI tests passed with the candidate contract, including concealing cached lots
while offline. The Rust route and generated SDK remain pending guarded
integration.

### Local implementation after the previous checkpoint

| Workflow | Source and verification |
| --- | --- |
| Chronicle emergency access | A typed Chronicle patient denial now reaches the emergency review without invalidating otherwise current network proof. Guarded Chromium against the 069 Rust API verified the denial, concealed content, review challenge, and grant and revoke. |
| Nursing release | Ward Board now links the exact selected discharge to Patient Chronicle. The release form rechecks the current admission and ward before first publication. An uncertain write requires matching retained actor, ward, and both narratives. Twenty-three focused frontend tests passed. The new Rust route and generated client await current-build verification. |
| Purchase delivery history | The source now mounts the exact, non-cacheable posted-delivery route and the purchase workspace links to it. Existing PostgreSQL proof covers upgraded and modern receipt lots, stable paging, and isolation. Eight focused frontend tests passed. Current native route verification is pending. |
| Patient contact and consent | The Rust source adds versioned, patient-exact contact updates and actor-scoped consent receipts. Profile and Chronicle expose these workflows. Contact and consent frontend matrices passed, with 47 and 73 tests respectively. Exact PostgreSQL catalog checks passed through epochs 070–072 and rejected three independent drift mutations. Current native HTTP execution is pending. |
| Admission, billing, and clinical notes | Guarded Chromium against the 069 Rust API passed admission activation, retention of the reviewed discharge summary, finalization, and bed cleanup. It also passed invoice creation and bank transfer as well as retaining the selected encounter-note template revision. Current source adds explicit cashier-owned drawer selection, validates NHIS export membership, and corrects receipt balance display. |
| Inventory, laboratory, and realtime | Transfer receipt review shows exact dispatched lot evidence and rechecks its source before receipt. Ward Board and the selected laboratory order use exact scoped realtime hints, retaining bounded HTTP refresh. Native result entry identifies the selected specimen and starts from the actual collection state. Guarded Chromium against the 069 API passed exact specimen receipt, result entry, verification by a separate authorized reviewer, and persisted readback. Sustained reconnect and multi-replica acceptance remain open. |
| Administrative lifecycle and operations | Expired audit results are cleaned up in bounded batches while original audit events are retained. A disposable PostgreSQL check covered concurrent lock skipping, retention, and index selection. Password reset stores its token hash and request event atomically. Local archive-swap failure handling passed 121 Ops fixtures, including failures after runtime quiescence. |
| Deferred booking and payment recovery | The original authorized reviewer can re-read an exact scheduled booking by request UUID after reload. Payment submission can retain an original receipt against an exact UUID and reuse it after the drawer closes. Receipt lookups require current authorization. A missing or mismatched receipt leaves the original command unresolved. The Rust contracts and generated-client integration await the current build. |
| Recorded clinical transitions | Chart discontinuation retains the optional reviewed reason and exact actor and time. Discharge cancellation appends immutable evidence for each genuine cancellation. Cancellation and finalization compare reviewed cancellation and placement revisions against the locked case and admission. Prior cancellations without retained evidence remain unknown. PostgreSQL accepted epochs 073–075 and rejected each disabled integrity guard. The later Ops matrix passed all 107 tests. |
| Waitlist and inpatient routing | Promoting a clinic waitlist entry now persists the appointment, manual history, waitlist link and audit in one transaction. The former native inpatient dashboard alias opens the authorized, ward-scoped Inpatient care area or My Work. Guarded Chromium against the 069 stack passed the role dashboard check and the ordinary nurse’s My Work journey into Ward Board and Chronicle. The Rust waitlist contract awaits the guarded run. |

The current workspace Cargo run and official OpenAPI export were both refused at
preflight. The shared target had no eligible artifacts to reclaim and the volume
had 68.34 GiB available. The isolated suite requires 70 GiB and generation requires
80 GiB. The compiled 069 stack used for focused Chromium verification predates
these Rust changes. The SDK therefore remains at the prior generated contract.

The final full frontend run passed 4,928 tests in 506 files. The production
frontend build, lint with warnings, Rust formatting, and whitespace checks
passed. Seven focused Chromium journeys passed against isolated synthetic data
and the compiled 069 API. These cover Chronicle emergency access, invoice and
bank transfer, note revision retention, admission and discharge, laboratory
verification, role dashboards, and the ordinary nurse’s handover path.

### Open scope after the local implementation

| Area | Remaining work and dependency |
| --- | --- |
| Clinical evidence | Historical chart schemas, prior primary-team assignments and earlier discharge clearance need attributable source records. Laboratory resets need reviewed defaults, and automatic range selection needs approved assay, specimen, unit, population and effective-date evidence. |
| Inventory and financial evidence | Current-build HTTP acceptance is open for posted delivery history. Authorized compensation needs retained physical custody evidence. Controlled count disposition and patient-linked controlled dispensing need their own approval and witness rules. Valuation depends on captured costs and currencies. |
| Audit and identity | Asynchronous audit preparation needs an agreed revocation and network-presence rule. Clinical record export, shared MPI, trusted first-administrator onboarding, and durable account delivery need approved recipient, identity, retention and credential contracts. |
| Referral routing and discharge finance | Migration 076 adds named-clinician, department and service destinations. Inbox, Sent, and acceptance use the recorded destination and current exact-unit authority. Historic free-text rows retain their provenance. The billing workspace uses linked admission invoices and separates patient balances, insurer receivables and draft claims by currency. Clinical discharge keeps its safety blockers and leaves financial follow-up to billing. Current native API verification and generated-contract export remain open. |
| External integration | FHIR and cross-facility exchange, payer file acceptance and external reconciliation, and payment-provider intake and settlement require configured counterparts and representative acceptance evidence. |
| Release and runtime | Authenticated staging and rollback acceptance, representative clinician interaction latency, and sustained realtime reconnect and queue load still require their own evidence. |

The facility-workflow update passed 4,932 frontend tests across 506 files, the
frontend production build, and 39 schema compatibility fixtures. Disposable
PostgreSQL verified migration 076, its rollback fence, named and shared recipient
resolution, tenant isolation, and exact admission billing balances. The Cargo
storage guard refused the Rust workspace run and OpenAPI generation before
compilation. Current-build HTTP and generated-client verification remain open.
