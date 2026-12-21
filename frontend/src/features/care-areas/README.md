# care-areas feature

Status: active
Owner: Frontend Clinical Workflow Engineering
Last reviewed: 2026-12-21
Scope: scoped patient queues on My Work and Reception.

## Routes

- `/my-work?tab=outpatient` opens a clinic selector and a live waiting room.
- `/my-work?tab=inpatient` opens assigned wards and permitted admission actions.
- `/my-work?tab=emergency` opens the actionable triage queue.

[CareAreaRedirect](pages/CareAreaRedirect.jsx) sends existing
`/care-areas/outpatient`, `/care-areas/inpatient` and `/care-areas/emergency`
links to the matching view. The outpatient link opens the reception waiting
room for receptionists. Preserve an authorized clinic selection. If a requested
clinic is unavailable, ask the user to choose a clinic.

## Backend Contracts

- My Work uses `/api/v2/care-areas/my-work` for a bounded, role/profile/facility
  scoped landing summary. It returns preview rows only; it is not a replacement
  for Patient Directory.
- Outpatient uses `/api/v2/clinics` for clinic metadata and shares its queue
  with `/clinics/:clinicId/waiting-room`. The embedded queue calls
  `/api/v2/visits` with `clinic_id` and `active_only=true`.
- Outpatient intake starts at
  `/patients/find-or-register?intent=outpatient&clinic_id=<clinic_id>` and then
  calls `/api/v2/care-areas/outpatient/intake` with a resolved `patient_id`,
  explicit `clinic_id`, and idempotency key.
- Inpatient uses My Work assignments and loads `/api/v2/wards` for authorized
  admission intake. Ward Board owns the ward patient list.
- Inpatient intake starts at
  `/patients/find-or-register?intent=inpatient&ward_id=<ward_id>` and then calls
  `/api/v2/care-areas/inpatient/intake`. If the patient already has any current
  admission, the workflow routes to Ward Board instead of creating another
  admission case.
- Emergency shares the queue panel with `/triage`. The server scopes the list.
- Emergency walk-in intake starts at
  `/patients/find-or-register?intent=emergency` and then calls
  `/api/v2/care-areas/emergency/intake` with an idempotency key.
- Optional links, such as appointment scheduling, walk-in registration, and
  encounter lists, are shown only when their deployment modules are enabled.

## Screen Roles

- Outpatient is for clinic/session flow: checked-in patients, visit state,
  triage state, assigned clinician, and the next clinical action.
- Inpatient is for ward flow: assigned wards, Ward Board, admissions awaiting a
  bed or activation, and ward-based Chronicle handoff.
- Emergency is for triage flow: acuity, queue state, wait time, assignment,
  location/disposition, and urgent Chronicle entry.
- Patient Directory remains an administrative/global identity lookup and should
  not become the default clinical work queue.

## Invariants

- Only mount the selected, authorized care area's queue. Avoid a full patient
  list fetch to show counts or local filters.
- Outpatient, Inpatient, and Emergency tables must use server-side filters and
  bounded pages. Do not sort/filter partial pages in the browser.
- Keep queue actions reachable at all supported widths, including when clinic
  or ward names wrap.
- Keep patient record status independent of encounter, admission and triage
  status.
- Care-area intake must only use opaque context ids in URLs. Patient identity
  search text, MRNs, names, DOBs, phones, or duplicate-review notes stay in
  request bodies and must not enter URLs or React Query keys.
- Care-area intake idempotency keys must be generated client-side per action;
  the backend persists only key hashes and request fingerprints.
- Deceased, entered-in-error, and superseded patient records are blocked for
  normal intake. Restricted records need an authorized override reason.
- Chronicle links should include `visit=<encounter_id>` only when the row has a
  real encounter id. Raw visit ids are not Chronicle visit-scope ids.
- Ward Board links may include `admission=<admission_case_id>` so Chronicle opens
  in the inpatient context.
- Query keys for care-area summaries must not include names, MRNs, free-text
  clinical identifiers, or raw URLs.
