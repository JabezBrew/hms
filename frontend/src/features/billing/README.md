# billing feature

Status: active
Owner: Frontend/Billing Workflow
Last reviewed: 2026-06-01
Scope: billing dashboard, invoices, payments, catalog, cash sessions, insurance, NHIS.

## Routes

- `/billing`
- `/billing/invoices`
- `/billing/invoices/new`
- `/billing/invoices/:id`
- `/billing/payments`
- `/billing/catalog`
- `/billing/psp`
- `/billing/cash-sessions`
- `/billing/claims`
- `/billing/nhis`
- `/billing/nhis/mappings`
- `/billing/insurance`
- `/billing/discharges`

Discharge billing shows open patient balances and uncertain claims during
and after discharge. A matching admission takes priority. For bills without
an admission, the encounter identifies the stay. A visit match applies only
when the stay has no encounter. Finance sees each currency separately.
Insurer-only balances stay with claims. Clinical discharge can proceed.
The payment shortcut opens the exact invoice when one GHS invoice carries
the patient share and no GHS invoice needs review.

Payment closes the task automatically. Staff with admission and billing
management rights can approve an exception with a current sign-in proof and
a reason. The invoice stays payable. Changes to the reviewed bills, claims
or discharge cancellation history require a fresh review.

## Backend Contracts

- `/api/v2/billing/*`
- `/api/v2/nhis/*`

## Invariants

- Invoice finalization, voids, reversals, and refunds are backend-authoritative.
- High-risk financial actions require proper permission and reauth behavior.
- Do not duplicate ledger calculations in UI code.

## Cash session review

Rust V2 billing managers can open the exact closed balance in Cash Sessions and
record a single review with their current privileged sign-in proof. The review
retains its own actor, time, optional note and cash snapshot. It does not update
the closeout or payment ledger. After an unconfirmed save, the same reviewer
can check the exact original request or retry the unchanged command.

## NHIS mapping creation

Rust V2 users with explicit `nhis.claim.manage` permission can add a dated NHIS
service mapping from `/billing/nhis/mappings`. The dialog searches and pages the
active billable-service catalog, sends only the supported create fields, and
shows the persisted mapping version. Mapping edits, inactive-status toggles and
file import remain guarded because those contracts are not implemented. A lost
save response requires reviewing the refreshed mapping list before another
attempt; no automatic create retry runs.

Payer-specific mappings are stored for review and are not automatically applied
to new claims. Claims currently snapshot generic mappings only, because invoice
and claim creation do not carry explicit payer provenance. The UI states this
boundary; it does not infer a payer from patient insurance records.

## NHIS selected-claim batches

Rust V2 users with `nhis.claim.manage` can explicitly select draft or ready
claims from the current cursor page and save a draft batch. Page/filter changes
clear selection; selection is bounded to 100 claims of one currency and is
revalidated by the backend against current status and existing batch membership.
The confirmation displays the persisted batch, not a submission or AR settlement.
Pending writes cannot be repeated or dismissed; an uncertain result requires
reviewing refreshed batches and claims. Unsupported lint, file remittance import,
and ZIP downloads remain hidden in Rust V2.

## NHIS export records

Rust V2 batch actions save internal export metadata only. Users with
`nhis.claim.manage` explicitly confirm a draft batch before recording its saved
summary and checksum. The backend rechecks ready member claims and the stored
count, currency and total under ordered locks. Export records keep claim states
unchanged; they are neither NHIS submission nor a generated download. Reopening
an exported batch loads its immutable saved record without another audit event
or timestamp change. Submitted and remitted batches cannot be exported again.

The UI shows persisted response values and retains confirmation when list
refresh fails. Pending requests cannot be repeated or dismissed; an unknown
result requires reviewing refreshed records. History labels these as records
and does not invent a ready job, download expiry or file.
