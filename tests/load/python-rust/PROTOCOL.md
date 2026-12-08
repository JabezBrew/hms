# Paired backend trial

Use disposable PostgreSQL data and Redis. Give each HTTP server two virtual CPUs and 1 GiB.
Use production HTTP servers and real bearer sessions. Send load to one arm at a time. Keep the
load client outside the HTTP container. Keep authorized synthetic orders with identical
UUIDs 1 through 400, a foreign order with UUID 401 and page size 20. Verify the whole
authorized set without duplicates, anonymous read denial and foreign detail denial.
Check every timed response against the expected ordered IDs on the first two pages.
Retain per-arm payload size. Record any differences in response fields, auth or queries.

Offer 60 and 150 requests/second over three alternating rounds after warmup, then
increase the offered rate until either p99 including client queueing reaches 300 ms,
errors occur, or achieved throughput falls below 95% of offered load. Report each
arm separately. Use a fresh fixture and eight seconds of scheduled arrivals per step
for the capacity measurement. Retain the shorter 150-request probes as diagnostics.
These rates are exploratory. The deployment peak is unknown.

Use an authorized clinical order cancellation for the state change. Record its
database state and audit evidence before and after a request whose HTTP response the
client discards. Repeat the request immediately, restart the API, repeat it again, and record
the status, final state and number of new cancellation audit events. A fully
replayable write must preserve the initial successful outcome and produce one
durable state change and one attributable audit event. Report unsupported behavior.

For the agent-work exercise, assign the two backend read/fixture adapters in parallel
and switch agents for the write adapters. The adapters for both stacks use Python.
Measure language-specific work with two separate standard-library exercises. Freeze the
acceptance cases before dispatch, have one agent implement each language, then switch
languages for the second exercise. Record first-submission correctness, dispatch to
file creation and compile-and-test time. These exercises cover small pieces of business
logic. Production feature delivery remains unmeasured.

For a backend integration exercise, freeze schema cases on both stacks before
dispatch. Have each agent write a reversible catalog-name constraint for one stack,
then switch stacks for a facility-scoped catalog-code constraint. Record dispatch
to a reviewed submission passing the PostgreSQL cases, rollback, authorization and
pagination regression checks. Keep the migration proposals in this trial directory.
