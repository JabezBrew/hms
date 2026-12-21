# Rust V2 demo data

## Local clinical walkthroughs

Use the five fictional [clinical cases](../../backend-rs/crates/hms-db/src/provision/clinical/)
for routine local demos and UX checks. The same records populate Patient
Chronicle, the registry, ward census, laboratory, appointment and billing
views. Counts reflect the small cohort. There is no separate dashboard dataset.

| Case | What to try |
| --- | --- |
| Medical inpatient | Compare the previous hypertension visit with the current respiratory admission, compare serial blood counts, liver and renal profiles, examine oxygen trends, read the chest film interpretation in the medical note and check antibiotic administrations. |
| Surgical inpatient | Follow the hernia clinic assessment through repair, recovery observations, analgesia and outstanding nursing review. |
| Diabetes | Compare three visits, HbA1c results and medication tolerance. A future fasting sample is still awaiting collection. |
| Antenatal | Compare gestational age, midwife observations, repeat blood pressure, urinalysis and the follow-up plan. |
| Paediatric | Follow oral rehydration from triage to reassessment and discharge with the caregiver. |

**Provision once per fresh local Hospital database.** Bind both the local
frontend proxy and API to `127.0.0.1`. Supply the direct loopback PostgreSQL
`HMS_DATABASE_URL` and bootstrap admin credentials privately. Use the current
migrator binary built under the [Cargo guard](../../ops/CARGO_BUDGET.md).

```sh
HMS_ENV=development HMS_DEPLOYMENT_PROFILE=hospital HMS_DEMO_SEED_PROFILE=clinical \
  "$HMS_SHARED_TARGET/debug/hms-migrator"
```

Here `HMS_SHARED_TARGET` points to the existing shared target. With an explicit
development environment and Hospital profile, `HMS_SEED_DEMO_DATA=true` also
selects these cases when no profile is specified. An explicit profile takes
precedence. Leave seeding off during normal API restarts to keep edits.
For a clean replay, provision a new empty local database and switch the local
API to it after verification. The migrator refuses an existing facility.
Never truncate the evidence tables. Keep the previous database for rollback
until the replacement is verified.

The clinical migrator requires a loopback database and publishes no network
policy. With `HMS_ENV=development`, `test` or `staging`, network restrictions
are off until an administrator publishes a policy in Settings → Network access
or an operator uses `configure-network`. Existing policies remain in effect.
Production still requires operator setup.

When resetting, retain the separately authorised local clinician account and
its existing permissions. Keep the administrator separate. Verify the
clinician through the frontend proxy before switching databases. The
`/api/v2/auth/network-access` response on a fresh demo must show `unrestricted`, version 0 and `read_only`
false. On all five charts check `can_add_note`, `can_prescribe` and
`can_order_labs`. A successful timeline read alone does not establish write
access. Exercise real saves on a disposable copy to preserve the cases.

The JSON files are compiled into the migrator. Edit the source case and rebuild
to change a scenario. Each encounter starts a specified number of hours before
seeding. Note rows contain minute offset, author role, title and body.
Observations contain minute offset, systolic and diastolic pressure, pulse,
respiratory rate, oxygen saturation and temperature in Celsius. One order
groups tests of the same specimen type. Scalar results use the catalog unit.
A null result leaves the order uncollected.

In the medical inpatient’s Chronicle, use **Recent Labs → History** and
**Compare** on any blood count, liver profile or Urea and Electrolytes report.
Each has three draws covering the outpatient baseline, admission and day two.
The clinical and volume generators both write one report per catalog test.
Each reading carries its own unit. The blood count includes red cell and
platelet indices plus absolute and percentage white cell differentials
(20 readings). Liver Function Tests include nine readings and Urea and
Electrolytes include eight, including creatinine, calcium and phosphate.

The billing example covers outpatient consultation
fees only. The fictional chart content is for software tests, with no clinical
decision support implied.

The 35 staff actors have individual identities and professional profiles.
The seeder discards the random password and grants them no permissions.
Use separately authorised local accounts for interactive testing. Patient
and encounter UUIDs are fresh on each run so old links cannot open a new case.
Run the `hms-migrator` integration test `clinical_demo` through the
[isolated test runner](../../backend-rs/TESTING.md) to check a replay.

## Generated volume profiles

The Rust V2 production-style clinical seed is selected with
`HMS_DEMO_SEED_PROFILE` and is separate from `HMS_PERF_SEED_SCALE`. It is
deterministic, demo-owned by `DEMO-*` patient/invoice/claim prefixes and fixed
UUID ranges, and blocked when `HMS_ENV=production`.

Profiles:

| Profile | Patients | Years | Purpose |
| --- | ---: | ---: | --- |
| `smoke` | 50 | 1 | Fast production-style sanity dataset; guarantees all legacy archetypes are present, then continues weighted generation. |
| `staging` | 150 | 1 | Staging-scale dataset with active ward-round patients. |
| `small` | 500 | 2 | Bounded hundreds-scale dataset for volume checks. |
| `medium` | 2,000 | 3 | Richer clinical workflow dataset for staging-scale product validation. |
| `large` | 10,000 | 5 | Large rich clinical workflow dataset modeled after the legacy production seeder. Use the performance seed only for synthetic load shape. |

After migration017, a facility with saved demo note-version evidence rejects
reseed with `demo_seed_existing_clinical_evidence` before deleting any graph.
Initial seeding remains supported on an empty isolated fixture database. Use a
new isolated fixture for another seed; saved notes, authorship and care-context
links are retained. Normal API startup must leave the seed profile disabled on
an already populated database.

Clinical seeding runs atomically: if a reseed fails, the previous demo-owned
graph remains in place instead of leaving a partially rebuilt facility. Treat
`large` as an intentional staging validation run on suitably provisioned
database capacity, not the routine load-test path; use `HMS_PERF_SEED_SCALE`
only for high-volume synthetic performance datasets.

The port covers the legacy production seeder's facility operating graph for the
active facility: nine departments, six department clinics, deterministic clinic
sessions, the nine-ward Ghanaian hospital catalog, and the legacy staff mix of
35 inactive staff users per facility (12 doctors, 16 nurses, 3 lab scientists, 2
pharmacists, and 2 receptionists). Doctor and nurse users receive practitioner
profiles, and patient journeys reference those staff actors rather than the
admin/owner user. The admin/owner keeps assigned patient context so existing
admin login and demo-patient access remain intact after reseeds.

The patient graph covers all legacy production archetypes with the same
production-seeder weights: `healthy_adult`, `hypertensive`, `diabetic`,
`chronic_complex`, `respiratory`, `surgical`, `maternity`, `pediatric`, and
`infectious`. Production-sized profiles can create multiple historical
admissions for high acuity archetypes; at most one seeded admission per patient
remains active. Outpatient and inpatient billing journeys use separate
deterministic sequence slots so invoice, receipt, claim, and invoice-line
identifiers remain stable and collision-free as history depth grows.

Journey mapping:

- Outpatient journeys create appointments linked to department clinic sessions,
  visits, encounters, encounter care team assignments, signed encounter-linked
  clinical notes, vitals/chart entries, prescriptions, lab
  orders/specimens/results, invoices, payments, and NHIS claims where
  appropriate. Receptionists check patients in and issue bills; doctors see
  patients, write notes, order labs, and prescribe; nurses record vitals; lab
  scientists collect and verify lab results.
- Inpatient journeys create admission cases, inpatient encounters, nursing
  tasks, medication administrations, treatment sheets, discharge cases where
  appropriate, active admissions, committed/draft ward rounds, ward-round
  actions, and ward-round artifact links. Attending doctors, ward nurses,
  pharmacists, and lab scientists are assigned from the seeded staff graph.
- Inpatient nursing operations also create numeric inpatient vitals,
  monitoring events, nursing alerts, fluid balance entries, ward stock requests,
  and shift handoffs so ward, nursing, and operational surfaces have realistic
  activity texture.
- Rust V2 stores care context on `clinical_notes`, `chart_entries`, new
  prescriptions, lab orders, admission/discharge cases, and billing rows through
  optional encounter/visit/admission fields. Older rows that predate those
  columns may still rely on deterministic encounter timing and patient journey
  sequence until they are backfilled.
