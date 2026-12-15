# Read-only Ward Round history

Completed rounds remain in Patient Chronicle. The history dialog requests the
exact record under fresh patient and full clinical authorization. It validates
the patient, round, signed status and read-only permissions before displaying
the narrative, version and artifact links. Access loss hides the record.

There is no editable mode or registered workspace. Old action, mode and
wardRound links return to the ordinary Chronicle. The former standalone and
patient-specific route aliases no longer resolve to a workflow. Existing
nursing task categories and historical note labels remain valid.

See the [retirement inventory](../../../../../../docs/v2/ward-round-retirement.md)
for preserved draft evidence, original request receipts and release sequencing.
Run `npm run test:run -- ward-round/history PatientChroniclePage.v2-workflows`
from the frontend directory to check the history reader and stale entry points.
