# docs/v2

Status: active for Rust V2 planning and cutover decisions
Owner: Backend/Operations Engineering
Last reviewed: 2026-11-04
Scope: Rust V2 backend architecture, seed behavior, cutover scope, and production readiness.

## File Map

| File | Owns |
| --- | --- |
| `rust-v2-backend-spec.md` | Rust V2 backend architecture, request model, access model, performance model, and milestones. |
| `v2-cutover-scope.md` | what is in/out of first Rust V2 cutover. |
| `v2-production-cutover.md` | production readiness gates and environment-independent proof sequence. |
| `rust-v2-demo-seed.md` | demo seed behavior and provisioning expectations. |
| `2026-11-02-inventory-category-governance-scope.md` | category metadata, parent/lifecycle commands, retained read authority, migration031 and search/provisioning limits. |
| `2026-11-02-checkpoint-25-verification.md` | scoped category local/composite, native and browser evidence, visual limits and remaining26 gaps. |
| `2026-11-02-checkpoint-26a-verification.md` | personal-search cache isolation, effective-feature admission, complete workspace run with 1,176 passing tests and actual protected-read/query-plan evidence. |
| `2026-11-03-inventory-supplier-governance-scope.md` | supplier metadata/address, unused lifecycle, original receipts, preserving provisioning, schema032 and privacy/search limits. |
| `2026-11-04-checkpoint-26b-verification.md` | complete1,200 Rust/3,856 frontend/595 ops checks, exact frozen producer/client and finite runtime/visual/cleanup evidence; finite local native/browser/visual/cleanup checks pass |
| `2026-11-03-checkpoint-26c-verification.md` | optional onboarding transport guarding, complete frontend gates and actual authenticated startup/reload with native worker and exact cleanup. |
| [2026-11-04-laboratory-catalog-governance-scope.md](2026-11-04-laboratory-catalog-governance-scope.md) | finite existing-definition availability, separate metadata/clinical purposes, source preservation and the remaining 033 laboratory gaps. |
| [2026-11-04-checkpoint-27-verification.md](2026-11-04-checkpoint-27-verification.md) | complete 1,245 Rust/4,010 frontend/618 ops component checks, 25 separate storage-guard checks (643 ops/guard total), actual 549-operation SDK and finite UI clock/denial followup; fresh native17/timing and 326 catalog/80 Ward browser checks pass, selected visuals inspected and exact three-database cleanup conserves all 63 unrelated entries. |
| `2026-10-15-phase-one-verification.md` | scoped security, worker reliability, clinical UI changes, acceptance evidence, and remaining gaps. |
| `2026-10-15-parity-ledger.md` | expanded Python-to-Rust and UI parity phases, concrete gaps, acceptance rules, and implementation state. |
| `2026-10-15-phase-two-verification.md` | first parity increment and exact staged-source local acceptance. |
| `2026-10-15-phase-two-b-verification.md` | scoped fluid/emergency access, NHIS UI, reset lifecycle and exact-source acceptance. |
| `2026-10-16-phase-eight-verification.md` | explicit scheduled stock units, inpatient narrative handover, clinical visibility and scoped notifications; frozen acceptance evidence. |
| `2026-10-16-phase-eleven-verification.md` | admission follow-up checklist, canonical case-close retirement, session-bound cryptographic ceremonies and exact-source acceptance. |
| `2026-10-17-phase-twelve-verification.md` | verified factor login/recovery, exact-session privileged proof, credential lifecycle, controlled-stock integrity and current acceptance state. |
| `2026-10-17-authentication-policy.md` | password/factor separation, restricted first setup, recovery limits, privileged permission families and workflow continuity. |
| `2026-10-17-session-factor-assurance-scope.md` | durable session assurance, key lifecycle, operator trust, bounded cleanup and migration022 compatibility. |
| `2026-10-17-privileged-workflow-factor-scope.md` | selected privileged clinical writers, current permission/feature checks, typed denials and transactional proof. |
| `2026-10-16-admission-advisory-scope.md` | eight nonblocking case tasks, immutable terminal evidence, current ward/clinical authority and operational closure boundaries. |
| `2026-10-16-webauthn-ceremony-scope.md` | genuine cryptographic regression fixtures, exact-session challenge binding and post-wait clock/atomicity proof; excludes enforced login MFA. |
| `2026-10-16-phase-ten-verification.md` | atomic ward-round draft/commit and clinical artifact evidence, fluid live authority and selected-admission workspace; exact-source acceptance. |
| `2026-10-16-phase-nine-verification.md` | immutable note/template evidence, protected nursing records, selected-admission vital entry and confirmed decisions. |
| `2026-10-16-nursing-record-workspace.md` | scoped task/vital windows, ward-board decisions, uncertainty and clinical context lifetime. |
| `2026-10-16-scheduled-stock-basis-scope.md` | reviewed stock units, physical supply evidence, care-context and authority lifetime contracts. |
| `2026-10-16-patient-handover-scope.md` | inpatient handover, protected immutable revisions, ward scope and exact command recovery. |
| `2026-10-16-clinical-data-visibility-scope.md` | clinical data classes, purpose projections and authoritative UI action flags. |
| `2026-10-16-scoped-clinical-notifications.md` | obsolete-workspace notification suppression and regression evidence. |
| `2026-10-16-phase-seven-verification.md` | prescription documentation/new courses, PRN continuity, scoped nursing and exact-source acceptance. |
| `2026-10-16-prescribing-course-scope.md` | explicit prescription documentation and renewal/replacement contracts, provenance and safety boundaries. |
| `2026-10-16-scoped-nursing-lists.md` | bounded treatment/alert/shift lists, critical preview and guarded immutable acknowledgments/finalization. |
| `2026-10-16-dependency-audit.md` | current npm/OSV advisory scan and active Linux dependency-tree evidence. |
| `2026-10-16-phase-six-verification.md` | trusted-network policy, interrupted-write recovery, proxy privacy and exact-source acceptance. |
| `2026-10-16-trusted-network-policy-scope.md` | trusted socket/proxy provenance, fail-closed facility policy, reviewed writes, and explicit operator bootstrap. |
| `archive/` | historical V2 material kept out of the active path. |

## Invariants

- `backend-rs/` and generated `/api/v2` contracts are the active backend path.
- Use `./deploy` for Oracle synthetic staging. See `ops/README.md` for setup.
- Oracle and Hospital Edge share `ops/compose-v2/`. Follow
  `ops/hospital-edge/README.md` for LAN installations and recovery.
- Django behavior is reference only unless a task explicitly asks for legacy
  maintenance or parity research.
