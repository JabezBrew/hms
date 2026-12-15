# hms-db

Status: active
Owner: Database/Backend Engineering
Last reviewed: 2026-11-04
Scope: SQLx repositories, transactions, migrations support, and DB contracts.

## Purpose

`hms-db` owns database access for Rust V2. API services ask repository
interfaces for workflow projections; handlers should not run SQL directly.

## Repository Map

| File/module | Product area |
| --- | --- |
| `admin.rs` | organization, authority, permissions, staff/practitioners |
| `auth.rs` | auth/session persistence |
| `auth/assurance.rs` | bounded restricted grants, verified exact-session factor proof, key/recovery management, immutable operator retirement and ephemeral cleanup |
| `billing.rs` | billing, receipts, cash sessions, NHIS |
| `care.rs` | appointments, clinics, visits, triage, encounters |
| `clinical.rs` | clinical notes, problems, allergies, prescriptions, charts |
| `consent.rs` | consent grants |
| `dashboard.rs` | dashboard snapshots, notifications, realtime projections |
| `events.rs` | persisted event/job support |
| `facilities.rs` | facility lookup and deployment shape |
| `inventory/` | catalog, stock control, procurement, pharmacy, controlled substances |
| `laboratory.rs` | laboratory catalog/orders/specimens/results |
| `ops.rs` | ops dashboard DB snapshots |
| `patients.rs` | patient registry, context, Chronicle, break-glass |
| `referrals.rs` | referrals and clinic waitlist |
| `scheduling.rs` | scheduling services, sessions, templates, availability |
| `search.rs` | omni-search projections |
| `ward/` | ward admin, admissions, bed management, discharges, handoff, MAR, nursing tasks, monitoring, ward stock |
| `ward/admission_advisories.rs` | current-ward follow-up, immutable terminal decisions and closure retirement |
| `ward_rounds.rs` | ward-round persistence |
| `ward_rounds/governed.rs` | proof-bearing complete-draft CAS, atomic commit and immutable Ward Round request receipts |

## Infrastructure Files

- `pool.rs`: pool creation and pool helpers.
- `transactions.rs`: transaction helpers.
- `migrate.rs`: migration support.
- `provision.rs`: baseline/demo/performance provisioning.
- `codec.rs`: DB encoding/decoding helpers.
- `test_support.rs`: test database support.

### Migration admission (checkpoint 28, awaiting execution)

`migrate::run` wraps SQLx's migration-lock seam. It acquires a dedicated
connection marked `close_on_drop`, opens a bounded read-only transaction, takes
the existing SQLx advisory lock and evaluates the existing committed-layout
policy before SQLx can create history or apply a migration. The transaction
commits while retaining that session lock through SQLx's original per-migration
transactions. SQLx still owns dirty/unknown history, checksum checks and normal
success unlock. Failure and cancellation close the dedicated session rather
than returning a potentially locked connection to the pool.

Both admission and the public locked compatibility probe explicitly select
`READ COMMITTED READ ONLY` before their first query. An inherited repeatable-read
or serializable default must not retain the snapshot established by SQLx's
`current_database()` query before an advisory-lock wait. This changes only these
read-only transactions, not the session default or SQLx migration transactions.
SQLx's client-close path alone did not stop the backend during the actual owned
blocked-DDL cancellation control. Before admission/ownership the dedicated
disposable migration session now sets `client_connection_check_interval=1000ms`
and verifies the effective millisecond setting under a three-second setup bound;
inability to establish it refuses migration before history or DDL. This is a
session setting retained through apply, not a global, database or application
pool change. PostgreSQL's supported kernel polling detects reported socket
closure; it is not a general network-partition deadline without appropriate
TCP/keepalive prerequisites. See the
[PostgreSQL 18 connection documentation](https://www.postgresql.org/docs/18/runtime-config-connection.html#GUC-CLIENT-CONNECTION-CHECK-INTERVAL).
The unchanged post-ownership cancellation witness must still confirm backend
disappearance and advisory release while its external blocker remains held.
The corrected source has not yet been run or accepted.

Fresh epoch 0 and coherent supported epochs 023–035 remain valid inputs. This
does not add history-prefix/count requirements, an outer transaction around all
migrations, or protection against a privileged owner rewriting DDL. The same
transaction-scoped evaluator serves the existing read-only compatibility probe;
the probe continues to unlock before its own transaction commits.

The migration route must be operator-reviewed direct or session-affine and target
the intended database. A generic `PgPool`, URL hostname or port cannot establish
those properties. The supported Compose migrator uses its direct database route;
API auto-migration is optional and requires a separately configured dedicated
endpoint. Existing Compose API defaults keep auto-migration disabled.

The new `schema_compatibility::migration_admission` controls exercise the real
shared entrypoint, live advisory-lock waits, no-write refusals, supported upgrades
and cancellation/error cleanup. These source changes and controls have not yet
completed acceptance: the prior candidate compiled and reproduced the owned
cancellation failure. The current disconnect-check correction awaits its actual
rerun; earlier checkpoint 27 passes do not accept this delta.

## Invariants

- Hot lists are bounded and deterministic.
- Facility scope belongs in repository predicates.
- Facility-scoped identifiers such as staff Employee IDs are allocated inside
  repository transactions, not in frontend code or handlers.
- Forced staff reset tokens are inserted inactive and activated only inside the
  finalization transaction that revokes sessions and writes audit evidence.
- Avoid N+1 query patterns.
- Avoid `DATE(column)` filters; use `[start, end)` ranges.
- Keep transaction scopes short.
- Repository tests should prove the same interface production services call.

## Tests

`tests/` contains repository contracts for admin, auth, billing, care,
clinical context, consent, dashboard, inventory, laboratory, migrations, ops,
patients, referrals, search, ward, and ward rounds.

Run from `backend-rs/`:

```bash
cargo test -p hms-db
```

## Reviewed medication stock basis

`clinical/stock_basis.rs` owns explicit scheduled inventory units, immutable unit
validation, active admission fences, checked quantity multiplication and shared
actor-deadline checks. Migration016 preserves unknown legacy evidence; reviewed
replacement courses provide the supported recovery. See
[scope and compatibility](../../../docs/v2/2026-10-16-scheduled-stock-basis-scope.md).
Focused tests are `scheduled_stock_basis`, `medication_lifecycle`, `prn_doses`,
`mar_outcomes`, and `prescription_courses`; inventory/standing suites cover shared
stock writers.

## Historical Ward Round evidence

Protected historical reads use `ward_rounds/governed.rs`. All HTTP writes
are retired. Keep earlier repository writers only for historical fixtures.
Migration019 preserves immutable command results and reviewed source snapshots.
See the [retirement checks](../../../docs/v2/ward-round-retirement.md).

## Admission follow-up

`ward/admission_advisories.rs` owns proof-bearing nonblocking case follow-up and
immutable actor-bound command recovery. Migration020 preserves separate manual
and canonical closure outcomes; cancellation/discharge retire Pending children
inside the existing parent transaction. See the
[scope and compatibility](../../../docs/v2/2026-10-16-admission-advisory-scope.md)
and focused `admission_advisories` repository tests.

## Clinical note evidence

`clinical/note_records.rs` and `clinical/note_templates.rs` own guarded UUID
commands, immutable note/template revisions and lean paged history/catalog reads.
Migration017 preserves unknown legacy authors and owners instead of inferring
provenance. Public API writers use these proof-bearing repositories; older plain
helpers are limited to trusted fixture/provisioning compatibility. See the
[note evidence scope](../../../docs/v2/2026-10-16-clinical-note-evidence-scope.md).

## Patient Chronicle timeline

Startup and subsequent pages use the same SQL in `clinical.rs`, with a
descending `(occurred_at, entry_id)` cursor. An explicit encounter link takes
precedence over a visit link. Patient-wide allergies and problems remain
visible in a focused encounter. The startup picker retains up to 50 encounters
including the linked active admission. Unfiltered history pages cover older
encounters as well.

- Original notes use their creation time and note ID. Each amendment uses
  the immutable version's creation time and ID. Follow `data.note_id` to
  the source. The Notes filter includes both. Only full clinical readers get
  excerpts, amendment reasons and predecessor links. Read full text through
  the authorized note or exact version endpoint.
- The Labs filter includes a pending row for each ordered test without a
  result on an open order. Each result keeps its own specimen and test IDs.
  Use the verified timestamp when reported and the entry timestamp otherwise.
  Collection time comes only from the matching specimen. Access to preliminary
  values requires laboratory list permission, including for search.

The API derives projection flags from the caller's authorization. Both flags
default to false for direct repository callers.

## Laboratory catalog epoch 033

`laboratory_catalog/` owns ordinary no-patient catalog proof, bounded current
directories/details/history and fresh UUID/CAS availability commands/own originals.
`laboratory/catalog_source.rs` retains complete active/local requested sets under
sorted panel shared gates and test SHARE locks. `laboratory/governed.rs` retains
existing CareActor clinical purposes and canonical visit/encounter context through
order publication/readback. Existing-order collection/results/verification do not
require current catalog availability.

Migration033 enforces permanent source identity, observed version/time transitions,
all-writer membership phantoms and exact existing-link no-op tuple retention.
Trusted definition maintenance clears unknown actor attribution and increments
version; it is not a public editor or a historical definition snapshot. Optional
seed lab journeys preserve original accepted graphs and skip wholly unavailable
exact defaults, recording scalar skipped counts. Missing-only defaults preserve
configured/inactive/empty/custom sources. Search repair touches catalog sources
only and retains the clinical demographics purpose.

Executed controls include `laboratory_catalog_governance`,
`laboratory_catalog_provision`, `ward_round_commands`, intrinsic source-publication
controls and the 033 schema faults. The unchanged original 17 regression tests first
compiled against accepted 032, producing 14 meaningful failures and 3 passes; all 17
then passed against the implementation. One complete final Rust workspace run
passes 1,245 tests across 170 summaries, with zero failures or ignored cases.
The compiled 549-operation contract and generated client include nine new catalog
operations. The final frontend suite passes 4,010 tests in 402 files. Operations passes 618
cases, with 25 separate canonical storage-guard cases; 643 is their combined
nonoverlapping count, not a single suite. Fresh native17/timing and 326 catalog/80
Ward browser checks pass; selected visuals were inspected and exact owned cleanup
conserves all 63 unrelated database inventory entries.

Completed Ward Round originals retain their original shape/digest. Earlier drafts are now read-only. Baseline
provisioning preserves configured sources. In the retained upgrade fixture, its
known first 033 change is one bootstrap-owner `laboratory.catalog.manage`
permission grant; native attempt 17 records that delta separately, then proves
demo-refusal conservation.
Retained demo evidence still refuses reset, and unavailable exact sources cause a
whole optional seed laboratory journey to skip rather than a partial publication.

Epoch 033 does not retain historical ordered-definition snapshots. The optional
nested order result summary remains NULL; public result detail is separate and a
selection policy for multiple specimens is queued. Snapshot capture and normal
migrator live-layout admission before all writes remain checkpoint 28 proposals.
See the [scope](../../../docs/v2/2026-11-04-laboratory-catalog-governance-scope.md)
and [verification](../../../docs/v2/2026-11-04-checkpoint-27-verification.md).
Source-confirmed self-verification, aggregate completion and malformed result/order
facility-patient ownership gaps remain checkpoint 28 work. Reviewed source-only
repairs and regressions await compilation, genuine baseline reproduction and
correction validation. They are not resolved by availability governance. Final documentation supplements
are separate from the tested component maps.

## Phase 28 source proposal (uncompiled and unaccepted)

### Ordered laboratory definition retention

Epoch034 adds inline observations on the existing `(order_id,test_id)` binding.
Its additive guard retains order, exact existing tuple and current source in that
order, using NOWAIT and a per-binding try gate for invisible duplicate publication.
An existing no-op copies its original fields before active eligibility and discards
hostile EXCLUDED input. A genuine new link derives fields/version from the retained
active local test and samples the actual database clock. It accepts no chosen
snapshot. The same guard refuses all link deletion/key changes and statement
TRUNCATE, including parent cascade. Transaction rollback remains supported.

A shared SQL projection supplies current order/result, both Chronicle SQL paths
and normal result-index rebuild. Results join the optional exact link through a
matching local order **and patient**; a missing/corrupt link yields explicit unknown
history without hiding the result. Current same-facility labels are only a fallback
for unknown history. Captured aliases/search use recorded fields; entered result
unit remains unchanged. No per-row revision lookup or catalog-edit clinical fanout
is introduced. The migration's scoped result-document repair retains document UUID
and unrelated metadata and refuses mismatched source/facility/patient ownership.
Existing cached reads/indexes require normal turnover; no cross-process eviction
guarantee is added. New intrinsic source reads add bounded write work that needs
real publication/load measurements before release.
