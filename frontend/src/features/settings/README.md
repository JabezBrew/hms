# settings feature

Status: active
Owner: Frontend/User Settings
Last reviewed: 2026-10-16
Scope: profile, security, preferences, session, password, and feature entitlement settings.

## Routes

- `/settings` and `/settings/profile` both open Profile directly.
- `/settings/security`
- `/settings/preferences`
- `/settings/feature-entitlements` opens Facility services in Rust V2. Legacy
  installations keep their feature entitlement editor at the same address.
- `/settings/network-access`
- `/settings/scheduled-booking`
- `/settings/fluid-monitoring`

## Backend Contracts

- `/api/v2/auth/me`
- `/api/v2/auth/password`
- `/api/v2/auth/sessions/*`
- `/api/v2/auth/reauthenticate`
- `/api/v2/admin/features/*`
- `GET` and `PUT /api/v2/admin/chronicle-access`
- `/api/v2/auth/network-access`
- `/api/v2/admin/network-policy` and `/preview`

## Invariants

- Security settings must not weaken backend session/auth enforcement.
- Feature entitlement edits are admin-only.
- Facility services requires the current facility, an active administration
  feature, and explicit feature management permission. A confirmed change
  updates one service through the existing admin API. The server coordinates
  admissions, wards and nursing. NHIS enables billing and pharmacy enables inventory.
  Emergency care can be enabled independently of inpatient care. Triage
  requires the facility's emergency and encounters features plus the staff
  member's emergency feature, nursing task permission and demographics access.
  The editor verifies updated services before reporting success. Staff access,
  ward setup and bed setup remain separate, with links for authorized users.
- Session lists and device labels must avoid PHI.
- Patient chart access appears in Facility services for administrators who can
  manage both services and staff authority. The switch changes the facility's
  care relationship requirement for opening active charts. The server returns
  off until the facility saves a choice. Staff still need
  permission and clinical visibility. Changes require onsite access, current
  credentials and an explicit save against the reviewed version. Check the
  current setting after a write and never automatically repeat a failed save.
- Appearance supports light, dark, and the device preference, persists locally,
  and responds to device changes while the device option is selected.
- The Settings workspace uses the registered routes as its tabs. Only the
  selected page mounts. The current session controls facility tab visibility.
- Rust network policy uses a fresh authoritative current-request decision,
  explicit canonical network review, current-connection lockout protection and
  versioned idempotent publication. Operator bootstrap and trusted proxies stay
  outside the browser. Staff confirm their current password to publish changes.
