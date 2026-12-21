# Monitoring in Patient Chronicle

The Monitoring charts action opens the selected visit or admission. Staff can
review Chronicle readings without starting a plan. Nurses see due plans first.
An authorised clinician can choose a built-in chart and an interval, including
as needed, and later change the interval, pause, resume or close the plan.
Ward suggestions only affect ordering. They never grant clinical access.

## Recording once

- Vital signs, pain, blood glucose, oxygen therapy and weight use existing
  chart entries. New readings use the same observation rounds as Record vitals.
  The current patient and selected encounter must match. A partial page of
  readings cannot establish that a measurement has never been made.
- Fluid balance uses the admission fluid ledger. Enter intake, feed volumes
  and drain output there. Drain and feeding reviews capture separate findings.
- Wound care, neurological observations, drain review, bowel chart, feeding,
  seizure record, pressure area care and postoperative checks use the
  assignment observation history.
- Displayed intervals describe the selected plan. Due times are review aids
  based on available observations. They do not dispatch clinical alerts.

## Maintenance

Use the stable codes in `backend-rs/crates/hms-domain/src/charting/monitoring.rs`
and the matching catalogue in `configured/monitoring.js`. Never reuse a code
for a different definition. Existing assignments retain their original schema,
observations and command receipts. See `docs/contracts/README.md` for access,
conflict and recovery behaviour.
