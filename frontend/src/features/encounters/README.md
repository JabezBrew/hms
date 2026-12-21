# encounters feature

Status: active
Owner: Frontend/Encounter Workflow
Last reviewed: 2026-06-06
Scope: encounter lists, creation, editing, details and handoff to Chronicle.

## Routes

- `/encounters`
- `/encounters/new`
- `/encounters/:id`
- `/encounters/:id/edit`
- `/encounters/:id/workspace`

## Backend Contracts

- `/api/v2/encounters`
- `/api/v2/encounters/:id/*`

## Invariants

- The workspace compatibility link resolves a fresh authorized encounter and
  opens its visit in Patient Chronicle for review. Only the clinical-notes link
  requests a composer, and only for an in-progress visit.
- Notes, review of systems and prescriptions belong in Chronicle.
- Encounter lists must be server-paginated and cancellable.
- Encounter list tabs and type filters must be capability-scoped before
  sending list queries. Do not let `/encounters?tab=emergency`,
  `/encounters?tab=triage`, or `All Encounters` request emergency/triage rows
  unless `emergency_encounters` is enabled. In Rust V2, the emergency and
  triage tabs also require staff access to emergency care and encounters,
  demographics visibility and `encounter.view`. Creating or editing those
  types requires `encounter.manage`. Keep the original type when editing
  becomes unavailable. Historical encounter details retain their own rules.
