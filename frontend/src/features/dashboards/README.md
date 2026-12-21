# dashboards feature

Status: active
Owner: Frontend/Dashboard Workflow
Last reviewed: 2026-12-21
Scope: role landing, My Work, Reception and administrator overview.

## Routes

- `/` resolves the [authorized home](../../shared/lib/workspaceHome.js).
  If no home is available, the user can choose an available workspace
  from the sidebar or ask an administrator for access.
- `/my-work` opens a permitted [care area](../care-areas/README.md).
  The selected tab and its bounded personal work appear together.
- `/dashboards/inpatient` redirects to `/my-work?tab=inpatient`.
- `/dashboards/reception` opens arrivals, registration and clinic waiting rooms.
- `/dashboards/admin` opens the operational overview.

## Backend Contracts

- `/api/v2/dashboards/*`
- `/api/v2/care-areas/my-work`
- `/api/v2/notifications/*`
- `/api/v2/realtime/*`

## Invariants

- Doctors start in My Work. Nurses start on Ward Board, then Triage or
  My Work in order of availability. Sign-in and recovery share this choice.
- My Work previews are bounded, server-filtered summaries. They must not fetch a
  broad patient directory page and sort/filter it locally.
- My Work links to Patient Directory only for administrative/global lookup.
- Dashboard snapshots must not block on FHIR or external I/O.
- Dashboard route shells should become useful before heavy widget bodies finish.
- Query keys must include role/profile/facility visibility scope.
