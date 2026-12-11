# hms-db/tests

Status: active
Owner: Database/Backend Engineering
Last reviewed: 2026-11-04
Scope: SQLx repository contract tests.

## Purpose

These tests prove repository behavior for admin, auth, billing, care, clinical
context, consent, dashboard, inventory, laboratory, migrations, ops, patients,
referrals, search, ward, and ward rounds.

## Invariants

- Tests should cross repository interfaces used by production services.
- Fixtures must be synthetic and PHI-safe.
- Hot-path tests should prove bounded list behavior, deterministic sort, and
  facility scope.

## Run

```bash
cargo test -p hms-db
```

Laboratory 033 controls exercise actual repositories, intrinsic source guards,
scalar publication witnesses and observed INSERT/source gates. Workflow tests
retain their business guards; isolated schema-fault tests intentionally fault and
restore exact layout seams. Completed originals are not manufactured to satisfy
replay assertions.

The unchanged original 17 regression tests compiled against accepted 032 and
reported 14 meaningful failures with 3 passes; the implementation then passed all 17.
A complete final workspace run passes 1,245 Rust tests across 170 summaries with no
failures, ignored, measured or filtered tests. Focused reruns are supporting
evidence and are not added again to that unique full-run count. Complete frontend
and ops component checks also pass: final V10 has 4,010 tests across 402 files,
with the actual 549-operation generated client. Route/admission/initial-loading
focused controls are included subsets, not additional unique tests.
The 618 ops cases and 25 separately executed canonical storage-guard cases total
643 nonoverlapping checks. Use the [Cargo storage policy](../../../../ops/CARGO_BUDGET.md)
without reducing any required suite. Actual Cargo admission and original-six
runner adoption remain separate pending gates.

Final native attempt 17 and protected timing pass, with 326 catalog and 80 Ward
browser checks. Selected visuals were inspected; exact cleanup removed only the
three owned databases and conserved all 63 unrelated entries. It measures the known one-owner
`laboratory.catalog.manage` baseline delta before asserting retained demo-refusal conservation. The optional nested
order result remains NULL, and historical ordered-definition snapshots and normal
migrator live-layout admission before all writes are later checkpoint 28 proposals.
Source-confirmed self-verification, aggregate completion and malformed result/order
ownership repairs also remain uncompiled/unrun checkpoint 28 work.
These documentation changes supplement the tested source maps separately. See
[scope](../../../../docs/v2/2026-11-04-laboratory-catalog-governance-scope.md) and
[verification](../../../../docs/v2/2026-11-04-checkpoint-27-verification.md).

## Phase 28 source proposal (uncompiled and unaccepted)

### Ordered-definition controls

`laboratory_ordered_definition` exercises actual repository and intrinsic SQL
interfaces: source-before-publication locks, exact current capture time/fields,
forged input, partial batch rollback, invisible duplicate busy refusal, both BEFORE
trigger orders, inactive hostile no-ops, all-link retention, cancellation and real
033-to034 unknown-history upgrade. Historical fixtures use a filtered real
migrator and valid raw033 SQL; new-column readers never run against033. Current
034 strengthens the former033 link-delete allowance. The original033 source/log
and old binary upgrade control remain separate historical evidence.

`schema_compatibility::laboratory_ordered_definition` intentionally faults and
restores isolated layout/history/function/trigger seams to prove admission refusal;
these tests are not a claim of owner-DDL tamper resistance. Original raw drift/wire
regressions remain unchanged acceptance inputs. Public producer/native lifecycle
proofs and 1-vs-100 reads/typical-vs-500 binding measurements are separate release
gates; focused repository tests do not replace them.

### Pre-write migration admission controls (awaiting execution)

The existing `schema_compatibility` target includes
`schema_compatibility/migration_admission.rs`. It calls the actual shared
`migrate::run` interface against isolated Docker databases. Controls cover a
disabled 033 predecessor guard, a partial 034 function before history exists,
coherent fresh/023–034 upgrades, SQLx's unchanged early-checksum rejection, an
observed real advisory-lock waiter rechecking the changed predecessor, and
cancellation followed by server-session disappearance and independent lock
acquisition. Only counts and digests cross the database conservation boundary.
A lock timeout is distinguished from a live-layout refusal and cannot pass the
revalidation witness. Existing schema faults and history controls are retained.

Additional waiter controls establish actual connection defaults of repeatable
read and serializable before entering both the common migrator and the public
read-only probe. They observe an advisory waiter, commit a predecessor fault
under the prior owner's lock and require a layout-phase refusal after ownership
passes. The original default-isolation migration waiter remains unchanged.
Another control blocks the first real 034 `ALTER` with an owned `ACCESS SHARE`
lock, observes its exact `AccessExclusiveLock` waiter, and checks a competing
advisory try-lock against SQLx's actual held key. It then releases the blocker
and requires a successful upgrade. A paired cancellation control keeps the
external blocker held through backend disappearance and independent advisory
acquisition, then compares exact pre-034 state. These are required acceptance
witnesses, not a claim that sending Terminate proves backend cancellation.

The coordinator's actual catalog-db V3 run reproduced the post-ownership failure:
54 tests passed and this cancellation control failed because the owned backend
remained blocked. Its evidence is retained. The next source candidate enables
and verifies one-second PostgreSQL disconnect checks only on the dedicated
migration session before ownership, with no fixture-only setting. The exact
failing assertion, external blocker ordering and deadlines remain unchanged for
the actual rerun; source changes do not relabel the failed run as passing.

API startup controls are registered in the existing `auth_contract` target;
normal CLI predecessor/current-layout controls are in
`hms-migrator/tests/ordered_definition_startup.rs`. They request real baseline,
search or seed work with complete synthetic configuration, prove no publication
on refusal, and pair the refusal with a valid-layout positive control. They are
source-authored and unrun until the coordinator's guarded verification stages.
