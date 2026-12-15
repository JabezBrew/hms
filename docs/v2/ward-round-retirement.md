# Ward Round retirement

The dedicated workflow is closed. Seven HTTP mutation routes, including draft
save and commit, retain their request shapes for older clients. After normal
patient and write authorization, a valid request returns HTTP 409 with
`ward_round_retired`. The same rule applies to repeated requests. No action is
published and no historical command is replayed. The current browser rejects
these writes before dispatch.

Existing signed records remain on the Chronicle timeline. Current-admission and
exact-detail GETs retain full clinical checks and report read-only permissions.
Only the original actor can retrieve a command receipt within its authorized
patient and facility scope. Receipts retain the facts at original execution.
A receipt grants no new authority.

## Before switching versions

Pause incoming writes on older API instances and allow requests already accepted
to finish. Keep original request references with the authorized operator. If a
response was lost, use the existing protected receipt GET. A missing receipt
alone does not establish whether an earlier write took effect. Reconcile the
actual clinical records before placing an independent order. Do not submit or
convert any saved action automatically.

Run the following aggregate checks on the intended database under the existing
authorized operator account. Repeat after the switch and investigate any drift
before reopening traffic. Counts may differ across facilities. Do not copy
patient data, record identifiers, request references or connection details
into release evidence.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT status, count(*) AS rounds
FROM ward_rounds
GROUP BY status ORDER BY status;

SELECT wr.status AS round_status, a.action_type, a.status AS action_status,
       count(*) AS actions,
       count(a.committed_resource_id) AS linked_resources
FROM ward_rounds wr
JOIN ward_round_actions a ON a.ward_round_id = wr.id
GROUP BY wr.status, a.action_type, a.status
ORDER BY wr.status, a.action_type, a.status;

SELECT wr.status AS round_status, l.resource_type, count(*) AS artifacts
FROM ward_round_artifact_links l
JOIN ward_rounds wr ON wr.id = l.ward_round_id
GROUP BY wr.status, l.resource_type ORDER BY wr.status, l.resource_type;

SELECT command_type, count(*) AS receipts
FROM ward_round_commands
GROUP BY command_type ORDER BY command_type;

COMMIT;
```

## Release checks

- Keep the original rounds, pending actions, signed timestamps, versions,
  artifact links, billing provenance and immutable receipts. No data migration
  or cleanup is needed. A draft cannot source a new invoice.
- Serve the matching API and frontend together. Keep older writable API
  processes stopped, including during rollback. Existing repository helpers
  still reconstruct historical fixtures and must stay out of request and job
  execution paths. The HTTP refusal cannot cancel work already executing in
  an older binary.
- Use a synthetic account and isolated records for checks. Verify stale links
  cannot launch the workflow, all seven actions are refused, and protected reads
  still work for authorized staff. Confirm the same records are denied without
  the necessary clinical permissions.
- Continue documentation, prescriptions, laboratory orders, nursing tasks
  and discharge requests through their ordinary workflows. Retain the Ward
  Board, ward list, nursing task categories and historical note aliases.
