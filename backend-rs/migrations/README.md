# backend-rs/migrations

Status: active
Owner: Database Engineering
Last reviewed: 2026-06-01
Scope: Rust V2 SQL migrations.

## Purpose

This directory contains the ordered SQL migration history for the active Rust V2
backend.

## Staff workspace selection

Migration `202612210087` adds a nullable, constrained workspace preference
to staff profiles. It maps a limited list of exact clinical job titles for
existing practitioners at the same facility. Other records retain automatic
selection. Staff administrators can correct the selection without changing
the access grants or practitioner profile. Run the matching migrator before
the API and worker. Older runtimes require their exact migration history.

## Built-in monitoring

Migration `202612210086` adds plan intervals and retained transition results,
reserves one open plan per built-in chart and care context, and permits system
definitions without a human publisher. Run the matching migrator before the
updated API and worker. Existing observations and historical authorship remain.

## Migration Groups

| Range | Area |
| --- | --- |
| `202605100001` to `202605100018` | foundation, care, ward/admission/nursing, clinical, lab, inventory/pharmacy, billing/NHIS, admin authority, dashboards/realtime, auth hardening, patient context, features, staff, referrals, consent |
| `202605120001` to `202605130005` | visit filters, referral action fields, patient validation, stock indexes, requisition/lab/triage/inventory/session refinements |
| `202605170001` | omni search |
| `202605190101` to `202605190107` | break-glass, scheduling, discharge blockers, billing controls, inventory workflows, referrals context, passkeys |
| `202605220404` to `202605300002` | dashboard projection refresh, ops permission, scheduling indexes/templates, appointment status, hot-path performance indexes |
| `202606010001` to `202606030012` | auth session deadlines, patient-registry/search indexes, table-filter support, billing read models, audit/search indexes, auth login failure counters |
| `202606040001` to `202606060004` | care-context provenance, ward-board/discharge hot-path indexes, medication fulfillment, ward staffing, and patient identity status hardening |
| `202606080001` | staff onboarding identifier sequence allocation |
| `202610150001` | atomic login admission budgets shared by API instances; additive table, compatible with older API code during rollback |
| `202610160013` | protected prescription documentation, single-successor provenance, immutable command receipts and patient/facility-bound PRN safety groups |

## Invariants

- Migrations must be safe for fresh database provisioning.
- Migration version prefixes must be unique. Reusing a version can partially
  advance Cloud SQL and strand rollback code at schema-history validation.
- Hot-path indexes should be justified by measured query behavior.
- Avoid table-scan-prone patterns such as date functions in predicates.
- Production/demo/performance seed behavior belongs in `hms-migrator` and
  `hms-db::provision`, not ad hoc SQL scripts.

## Verification

Run from `backend-rs/`:

```bash
cargo test -p hms-db --test migrations
cargo test -p hms-db --test provision_demo_seed
```

## Category epoch031

`202610310031_inventory_category_governance.sql` introduces current category CAS,
nullable description/direct parent, immutable UUID receipts, intrinsic parent and
lifecycle guards, indexed administration/history/references and a mandatory
producer-backed item search projection repair. Deploy matching API, worker and
migrator with all writers quiesced and no old-runtime restart. New runtime31
refuses older schemas before provisioning. Accepted runtime030 cannot know a
future031 epoch; its observed startup/write behavior is a separate diagnostic,
not a supported rollback policy. Do not modify accepted030 migration bytes.

## Supplier epoch032

`202611020032_inventory_supplier_governance.sql` adds nullable plain-text address,
current supplier CAS/provenance, immutable command/audit completeness guards,
retained item-source locks, global reference lookup and bounded own-document
publication. Existing supplier text/state/timestamps and malformed retained item
pointers are preserved; unknown provenance stays NULL. Mandatory producer-backed
supplier document repair requires demographics, excludes address and preserves
document identities/unrelated JSON without rewriting other families or orphans.

Deploy matching 032 API/worker/migrator under the quiesce/no-old-restart fence.
The new runtime refuses 031 before provisioning. Actual older 031 behavior on 032 is
a separate diagnostic, not supported rollback. Accepted 031 bytes remain immutable.

## Laboratory epoch033

`202611030033_laboratory_catalog_governance.sql` adds existing-definition
availability CAS/provenance with unknown historical attribution; permanent
identity, complete-source/link/membership guards; immutable originals and own
catalog-only search publication/privacy repair. `lab_panels.membership_generation`
is internal, baseline0/nonnegative and +1 per genuine membership row transition;
it is never an order proof or public input. Current version/time changes also
invalidate ward-round review for material trusted metadata changes.

Keep032 and earlier bytes immutable. Quiesce all writers and deploy matching033
API/worker/migrator; refuse032 startup on the new runtime and do not restart older
binaries against033. Actual old032 future-schema behavior is a separate diagnostic,
not supported rollback. Preserve a verified schema-compatible release/backup.
This isolated draft has not applied the migration or established deploy acceptance.

###034 ordered-definition observations

`202611040034_laboratory_ordered_definition_snapshots.sql` is additive to033. It
retains existing composite identities, makes **all** published links append-only,
and captures only genuine new bindings from the exact retained source. Old links
receive only the unknown/null state. Original rows, entered units, specimens,
clinical times, catalog definitions and completed command/seed receipts are not
rewritten. A scoped disposable result-document repair preserves UUID/unrelated
metadata and refuses foreign ownership; normal rebuild also uses recorded labels.
No previous migration/function body is replaced and no new metadata CRUD or
public publisher is introduced. This guard is not a claim of DDL-owner immunity.

## Realtime projection notifications, epoch 078

`202612160078_realtime_projection_notifications.sql` adds six triggers and a
single function. No stored rows change. The runtime checks the function body,
trigger bindings and migration history. Quiesce writers and upgrade the API,
worker and migrator together. Earlier runtimes reject the new history.

PostgreSQL delivers identical `hms_realtime_v2` hints once per transaction,
facility and projection kind after commit. The transaction number identifies
the write and cannot order concurrent commits. The listener must reread the
current scoped projection and authorize delivery. A hint alone cannot supply
client data or authorize access.

## Controlled-stock reconciliation, epoch 081

Migration `202612170081` renames the controlled-stock witness timestamp
to `witness_verified_at`. The insert trigger still verifies the distinct
witness, reviewed count, underlying entry and confirmation after preparation.

## Facility services and staff assignments, epochs 082 and 083

An installation at epoch 081 applies 082 and then 083. Keep the existing
078 and 081 migration files and their recorded checksums unchanged.

Migration `202612170082` carries the previous nursing-based triage settings
forward once. It preserves facility overrides and staff eligibility where
triage was enabled. Emergency care and inpatient nursing can then change
independently. The service write triggers lock the facility in shared mode
and recheck the active services. A privileged service change takes the
exclusive lock before checking for open work.

When inventory is disabled, the standing stock scheduler can still set
`automatic_retry_at` to exactly one hour after the transaction starts on a
due, active template whose previous cooldown has expired or was never set.
Every other field must stay unchanged. Creating a requisition still requires
inventory access.

Migration `202612170083` links selected service and visibility rights to
their permission assignment. Existing grants start with an empty service
list and no added visibility. The effective access views combine independent
direct grants with currently eligible staff assignments. Revoking or expiring
an assignment leaves other valid sources intact.

Validate these migrations with `schema_compatibility`, `service_shutdown`,
`service_provisioning` and the `standing_templates` cases in `clinical_repository`.

## Chronicle access policy, epoch 084

Migration `202612210084` adds the facility policy for the care relationship
required to read a patient chart. The runtime interprets an absent policy as
**off** at version zero, including on upgrade. Each save supplies an explicit
boolean. The column default in the original migration applies only to inserts
that omit the value. Existing policy rows and staff permissions are unchanged.

Keep a verified backup, pause writers and deploy matching runtime components
together. Once 084 commits, keep earlier writers stopped. Use a compatible
release or a separately approved database restore for recovery. To restore
the care relationship requirement, turn on **Require care team** in
**Settings → Facility services** without rolling back the database.

## Observation rounds, epoch 085

Migration `202612210085` adds a nullable UUID to chart entries. Existing
records keep a null ID because their original submission boundaries are
unknown. The default gives new single readings an independent ID. Batched
observations use one server-generated UUID and enforce one value per type
per round. The index excludes historical rows.

Pause writers, retain a verified backup and deploy the matching migrator,
API, worker and frontend together. After migration, keep older runtimes
stopped. Use a compatible release or a separately approved restore.
