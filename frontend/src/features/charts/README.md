# charts feature

Status: active
Owner: Frontend/Clinical Documentation
Last reviewed: 2026-06-01
Scope: chart templates, chart builder, and chart-entry UI support.

## Routes

- `/charts/templates`
- `/charts/builder`
- `/charts/builder/:id`

## Rust V2 contracts

- `/api/v2/clinical/configured-chart-templates` serves the facility directory and publishes versions against the reviewed current version. Six legacy starter definitions are available for explicit facility publication.
- `/api/v2/patients/:patient_id/clinical/configured-charts` serves patient assignments, observations, and bounded numeric trends. The Monitoring charts workspace opens from Patient Chronicle and uses the selected patient, visit, admission, or explicit all-history scope.
- Each assignment pins a published schema. The server verifies observation types, evaluates bounded sums and differences, and retains critical field keys. A critical observation on an admission-assigned chart opens the corresponding inpatient nursing alert in the same transaction.
- `/api/v2/patients/:patient_id/clinical/chart-entries` continues to serve scalar vital-sign entries. Legacy chart records require an explicit import path.

## Invariants

- Chart data attached to a patient belongs inside Patient Chronicle workflows.
- Template management can be standalone, but patient chart entries must preserve
  patient-access enforcement.
- Heavy chart rendering should be lazy/deferred.
