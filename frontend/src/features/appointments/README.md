# appointments feature

Status: active
Owner: Frontend/Scheduling Workflow
Last reviewed: 2026-10-16
Scope: appointments, availability, schedule slots, and appointment forms.

## Routes

- `/appointments`
- `/appointments/services` (governed Rust service administration; legacy redirects)
- `/appointments/create`
- `/appointments/new`
- `/appointments/:id`
- `/appointments/:id/edit`
- `/appointments/series/:id`
- `/practitioner-availability`
- `/schedules/:id/slots`

## Backend Contracts

- `/api/v2/appointments`
- `/api/v2/appointment-types`
- `/api/v2/scheduling/*`

## Invariants

- Availability must come from backend query params, not client-only filtering.
- Appointment lists must preserve cancellation through `AbortSignal`.
- Overbooking and arrival rules are backend policy.

The active waitlist follows one server page at a time. A linked entry is marked
when it appears on the displayed page. Rust provides no exact waitlist entry read,
so the user can move to the next page when the linked entry is outside the first
page.

## Multiple appointments

The Rust create page supports explicit groups of real session-backed slots with
one atomic booking and a final review. Existing members link to their group;
future-only cancellation retains history and shows the actual saved result.
See [series/README.md](series/README.md) for contracts and regression coverage.
Recurring clinic-session templates create capacity, while typed patient recurrence
patterns remain a separate workflow.

## Bookable service administration

Current view authority can browse bounded active and retired service pages.
Current management authority can review versioned name/duration corrections and
booking availability changes without cancelling booked care. See
[services/README.md](services/README.md) for exact proof, recovery and booking
selection behavior. The Django form remains separate.
