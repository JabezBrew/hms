# Multiple appointment booking

The active Rust booking page exposes **Several appointments** after the patient,
clinic and appointment type have been selected, with `appointment.manage`.
Select 2–50 real session slots within 180 days and review the complete list
before one atomic create. Starting from one slot with regular capacity, the
recurrence preview finds daily, weekly or monthly matches for the same UTC time,
duration, and practitioner. Monthly dates clamp to the final day of a shorter
month and resume the original day in longer months. Each date needs one exact
capacity-backed match. Confirmation creates the finite group in one request.

The dedicated `/api/v2/scheduling/appointment-series` contracts use generated
operations. Each occurrence supplies its session and exact UTC timestamps; the
server derives practitioners from locked sessions and rechecks capacity,
eligibility, blocked times and overbooking reasons. A stable request UUID and
frozen payload support explicit replay and same-actor lookup after an uncertain
response. Writes have no automatic retries. Closing and reopening an uncertain
dialog retains its original request in local memory. Changing patient, clinic,
service or authorization identity discards the draft. No browser storage is used.

An existing member links to `/appointments/series/:id`. Fresh patient-authorized
reads gate membership and actions, including when the query cache contains older
data. Cancellation of future scheduled members requires the reviewed opaque
snapshot token, a reason and a stable request UUID. Its persisted receipt shows
the original server cutoff and actual cancelled/retained counts; it does not
claim that past, arrived or completed members were cancelled. Unknown cancellation
requests retain their exact payload for explicit replay, including across dialog
close/reopen within the page.

`model.test.js` tests bounded explicit occurrence construction.
`series-workflow.test.jsx` covers review, pending guards, unknown outcomes,
authorization/patient changes and fresh-read gates. `series-api.test.js` crosses
the real generated-client fetch boundary, including malformed success and
generic409 uncertainty. Existing single-appointment booking remains separate.
`series-page.test.jsx` exercises the reachable create and group pages through the
real generated client, including saved receipts across failed refreshes. Initial
create confirms the exact selected times; explicit original-request recovery
shows current member times after any legitimate later reschedule.

## Scheduled booking

Facility authority administrators can opt in under **Settings → Scheduled
appointment booking**. Changes require an enrolled passkey and facility network
access. The service identity UUID comes from the deployment operator. The
worker runs only when its configured UUID matches the facility setting.

With the setting enabled, a reviewer with `appointment.manage` can schedule
the exact selected sessions, UTC times and clinician assignments. The reviewer
sets a future attempt time and an expiry no later than the first appointment.
Every selected slot requires regular capacity. Slots remain available while a
plan is staged. The worker revalidates the facility setting, reviewer authority and
exact slots before attempting one atomic booking.

**Scheduled bookings** is available once a patient is selected. It shows the
current reviewer's plans for that patient, including constraints that prevent a
staged plan from running. A staged plan can be revoked through a separate
confirmation. Once booked, the plan links to the appointment group. A lost
schedule response can be retried with its original in-memory UUID and reviewed
payload. After reload, select the same patient and use **Check original
scheduling request** in **Scheduled bookings**. The browser keeps the opaque
request key and salted hashes. The server returns the exact reviewed plan only
to its original reviewer with current appointment and demographic access. Review
the confirmed plan before acknowledging it. Ordinary lists, setting reads and
missing receipts leave the request pending in the write safety barrier.
