# admin feature

Status: active
Owner: Frontend/Admin Workflow
Last reviewed: 2026-06-01
Scope: admin organization, staff, permission, feature, authority, and audit UI.

## Routes

- `/admin/audit-logs`
- `/admin/access-grants` (Rust V2 managed-grant review and revocation)
- `/admin/organization`
- `/admin/organization/unit-types`
- `/admin/organization/leadership-roles`
- `/admin/organization/duty-roster`
- `/admin/organization/roster-setup`
- `/admin/organization/roster-builder`

## Backend Contracts

- `/api/v2/admin/*`
- `/api/v2/staff/directory`

## Rust duty roster

Roster setup creates department duty types. Roster Builder assigns eligible
practitioners to reviewed draft shifts, publishes selected versions, and changes
published coverage with a reason. Duty Roster reads published shifts that cover
the requested UTC time. Duty coverage uses start-inclusive, end-exclusive
intervals. Drafts stay inside management views.

The Rust roster screens use the current `department_rosters` feature and the
audience-specific unit directory. The server resolves `roster.view` and
`roster.manage` grants, including exact unit-scoped grants. Managing a roster
requires an eligible network connection. Stable command UUIDs and original
receipts protect uncertain changes. A current schedule read cannot confirm an
earlier write. The Django screens retain legacy rotation, import, and generation.

## Invariants

- Admin routes are admin-only unless the route explicitly allows nursing roster
  roles.
- Permission/authority UI must not invent frontend-only access rules.
- Audit log views must avoid PHI leakage in filters, URLs, and logs.

Managed-grant lifecycle details and historical-permission reconciliation are documented in [access/README.md](access/README.md).
