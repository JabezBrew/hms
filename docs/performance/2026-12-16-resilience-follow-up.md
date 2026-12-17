# Recovery and slow connections after Phase 4

These are local synthetic checks against `5f6024ec7` on 16 December 2026.
They measure recovery behavior and the cost of extra reads. They do not
establish capacity at a hospital or on the Oracle host.

## Interrupted work

The release profile now unwinds Rust panics. The API catches a panic while
polling an admitted handler, returns an uncacheable 500 with an unknown
outcome and frees its permit. The worker separates its polls. Realtime
clients have to rejoin after a failed sampler. The process-wide diagnostic
omits panic payloads and caller-supplied labels. See the
[recovery contract](../contracts/README.md#recovering-an-interrupted-write).

| Matched check | Before | After |
| --- | ---: | ---: |
| HTTP panic, dashboard jobs and worker restart, passing cases | 8/11 | 11/11 |
| Synthetic private marker reached panic output | Yes | No |
| Lock contention stalled the owner past the test deadline | Yes | No |
| Expired claim could publish after waiting for the snapshot | Yes | No |
| Notifications after killing the worker, expiring its lease and restarting it | 1 | 1 |
| Standard Compose Rust services with zero soft and hard core limits | 0/3 | 3/3 |
| Deferred submissions in three offline mutation cases | 3 | 0 |
| Stale submissions during client loading or hashing, including switch away and back | 3 | 0 |
| Inconsistent triage receipts accepted as reviewed | 3 | 0 |

The HTTP panic fixture uses an in-memory effect. Separate PostgreSQL tests
disconnect the writer before commit and close the HTTP connection after
commit. The pre-commit loss left zero bookings, receipts or audit records.
After the lost response the client could recover the original receipt.
The explicit same-command retry left one booking and one audit record.
After access was revoked the receipt could no longer be read. This test
rebuilds app state and its database pools.
Only the worker test kills and restarts a real HMS process. It advances the
lease clock in the database so the test need not sleep for two minutes.

The client requires the exact Rust 401 challenge for the current dispatch
before it can refresh authorization and resubmit a tracked write. A proxy hiding the
request ID, an ambiguous response or a session change while recording a dose
can require manual review. No clinical body is queued for replay.

These tests exercise test-profile binaries. The release configuration also
rejects a build of the observability crate with abort-on-panic. No local
release binary was built. A fatal signal, allocator failure or panic during
unwinding can still terminate the process. A blocked logging sink can delay
panic handling. [Core limits](../../ops/compose-v2/README.md#crash-dump-privacy) require
separate host verification, especially with piped crash collectors.

## Clinical freshness

In a mounted Ward Board with a virtual clock, a new alert appeared just
after a completed request. No socket hint arrived. The counts exclude the
initial load and cover ten visible minutes. The 304s still require authority.

| Scenario | Scheduled reads before → after | Alert delay before → after |
| --- | --- | --- |
| Routine 2G | 5 → 20 | 120 s → 30 s |
| Routine 3G | 10 → 20 | 60 s → 30 s |
| Routine 4G or 2G urgency view | 20 → 20 | 30 s → 30 s |
| 850 ms to headers | 4 → 19 | about 121 s → 31 s |

Nineteen of the twenty 2G reads reused an unchanged representation.
A delivered socket hint updated the mounted summary without waiting for
the timer. Two minutes hidden and another two offline made zero reads.
Reconnecting while hidden made none. Showing the tab made one.

The visible My Work preview went from zero to twenty fallback reads in ten
minutes. The separate Doctor dashboard stayed at five on 2G. The preview
and referral paths supersede a stale in-flight poll and combine later
notifications into a trailing check. A definitive access denial stops
scheduled reads. A drawer can still require manual refresh if a change
outside its task window leaves every summary field unchanged.

## Overload

Only a still-active, nonblank OmniSearch read can use one extra dispatch
after a matching admission rejection. It must retain its authorization,
network proof and active signal. Writes never use this rule. Server
admission and protected session capacity are unchanged.

| Virtual-clock client workload | Before | After |
| --- | ---: | ---: |
| Successful searches across 20 bursts of 32 callers in one tab | 80/640 | 369/640 |
| Terminal 503s | 560 | 271 |
| Search requests including retries | 640 | 929 |
| Successful searches p95 / p99 | 240 / 240 ms | 2,215 / 2,305 ms |
| Successful concurrent session reads | 200/200 | 200/200 |
| Single search behind a 150 ms hold | 100/100 | 100/100 |
| Single search behind a 180 ms hold | 0/100 | 100/100 |

The 150 ms hold finished in 170 ms with one request per search in both
arms. The 180 ms hold exceeded the 175 ms queue deadline. Recovery took
two requests per success, with p99 of 2,185 ms including jitter. Retries reduced
visible rejections but increased latency and load.
Ordinary interactive search usually cancels earlier terms.

The paired Rust test sent requests through real Axum admission with
synthetic 240 ms handlers. It modeled separate clients with individual
budgets. Across 20 rounds, 560 extra requests raised successes from 80 to
451 of 640, leaving 189 final refusals.
Recovered search p95 and p99 were 2,320 and 2,392 ms. All 200 concurrent
session reads per arm finished before the first search permit was released.
Their p99 moved from 25.47 to 26.03 ms. The additional 200 follow-up session
reads overlapped the retry wave, raising p99 from 5.42 to 25.56 ms.
The test does not measure real authentication or SQL time.

## Compression

Oracle still defaults to Zstandard. The new LZ4 option is scoped to that
profile. Private configuration and rendered prebuilt settings must agree.
The [paired WAL trials](../../ops/free-testing/wal/README.md) committed
448,000 synthetic transactions without failure. With indexed writes right
after a checkpoint, median throughput rose from 2,320 to 2,727 transactions
per second and pooled p99 fell from 31.827 to 28.684 ms. WAL grew by 14%.
In the follow-on batch p99 rose from 27.951 to 31.294 ms. Other activity on
the machine and variation between rounds limit attribution.

The mixed-codec crash drill recovered 4,000 of 4,000 rows in both directions
and passed offline checksums. Verify both codecs in the actual database,
restore and rollback images before any switch.

## Slow 3G and reconnect

Three alternating pairs used the same [Chromium probe](../../frontend/README.md#slow-3g-performance-gate)
and fresh profiles. The table gives medians. Each cold run used 400 ms
latency, 400 Kbit/s in each direction and 4× CPU throttling. Timing covers
the interactive empty sign-in form. The public probe sends no credentials.

| Measure | Before | After |
| --- | ---: | ---: |
| Cold form ready | 2,448.5 ms | 2,254.9 ms |
| Repeat form ready | 206.3 ms | 193.0 ms |
| Sign-in code and styles, gzip | 70,500 B | 62,466 B |
| All initial code and styles, gzip | 174,661 B | 175,872 B |
| Last startup file received | 5,852.1 ms | 5,730.2 ms |
| Outage checks passed | 0/3 | 3/3 |
| Offline return to an explicit notice | No notice | 99.1 ms |

The first candidate saved critical bytes but let a seventh deferred file
wait behind fonts on HTTP/1.1. Median startup completion regressed to
7,177 ms. Combining toast and shared UI utilities kept six deferred files
without moving them back ahead of sign-in. No startup file was removed
from the budget. The build stamp changes compressed sizes slightly on
each rebuild. The last build passed the standalone browser command again
at 2,326.4 ms cold, 204.2 ms repeat and 5,768.3 ms for the last file.

Chromium reset a service worker network override across navigation.
The probe now checks the worker directly and also paces origin responses
after the cold load. Background revalidation took 401.8 ms in the final
build. Each repeat and offline return used Cache Storage for the document
and all 11 startup files. The outage closes the listener and live sockets.
The old shell failed the open form, returning tab and signed-out protected
link checks. The new shell disabled entry within 5.7 ms of the offline
event and responded within 38.1 ms of the online event. A separate fresh
API response confirmed network return.

A [separate browser test](../../frontend/scripts/probe-auth-resilience.mjs)
used a synthetic account with API fixtures. Two disconnects hid the
workspace and its portaled search dialog. Reconnection kept them hidden
until approval, restored the controlled search draft and removed them on
denial. There were zero unexpected writes or external requests. An input
held only inside an unmounted portal can reset. These checks do not cover
real hospital links, partial packet loss or live identity providers.

## Verification

The first recovery suite ran through the isolated Cargo guard using the
shared target. All 1,137 tests in 19 targets passed with none ignored.
This included access and authentication, API admission, query authority,
clinical and operations workflows and repositories, telemetry, workers,
and patient and ward contracts. The 70 GiB minimum applied only to
isolated tests. Other builds retain the 80 GiB minimum. Formatting and
the affected-test plan also ran. The plan selected the workspace because
the release profile changed. We used the specification’s focused option
and did not run the entire workspace. A final overlapping run passed 245
tests including search authority and realtime notifications. Its sole
ignored test was the paired wall-clock admission benchmark, which passed
in a separate guarded invocation. The totals overlap and should not be
added together.

| Last change to the tested source | Frontend tests passed | Startup gzip bytes | Startup Brotli bytes | Ops tests passed |
| --- | ---: | ---: | ---: | ---: |
| Frozen source | 5,453 | 174,661 | 150,959 | 1,079 |
| Recovery | 5,503 | 174,892 | 151,176 | 1,082 |
| Freshness | 5,533 | 174,991 | 151,187 | same |
| Overload | 5,571 | 175,363 | 151,645 | same |
| Compression | same | 175,363 | 151,645 | 1,100 |
| Connection loss | 5,589 | 175,880 | 152,028 | same |

The [frozen test counts](2026-12-16-phase-4-query-budgets.md) are prior
results. Subsequent rows use the source after each change. Unchanged
components share results. The freshness and overload checks used separate
source snapshots to avoid conflicts with concurrent work. Each frontend
suite verified stable inputs, lint, the production build and budgets,
generated API client, two proxy privacy checks and all Slow 3G harness tests
(30, increasing to 54). Each ops run included proxy and TLS tests plus
seven Compose and four Edge configuration checks, with no skips.

The final lint check reported 69 warnings. React Doctor reported 12
warnings and zero errors across its diff. It flagged the reconnect
probe’s response check, which asserts status 200 before reading the shell.
Vite warned about mixed dynamic and static imports for the auth clock.
The final React test log had 405 warnings about missing `act` calls and
seven duplicate key warnings. The frozen run had 406 and seven.

The [separate medium query gate](../../tests/load/evidence/rust-v2-medium-ci-v2-2026-12-16-resilience.json) passed again. All 72 load harness tests
passed. Seven synthetic roles completed 100 workflows each against 2,500
patients and 8,000 notes. All 3,798 HTTP checks passed in both runs.
Each of 3,797 protected requests still used exactly one live version query.
The nine monitored surfaces stayed at 2,357 requests, 4,206 query events,
3,706 checkouts and zero slow queries. Dashboard p95 moved from 4.541 to
4.338 ms and p99 from 5.494 to 6.565 ms. One sample per build cannot
establish a speed change. The same three [May budgets](2026-12-16-phase-4-query-budgets.md)
still failed. No authorization checks or budgets were removed.

| Read surface | Before p95 / p99 ms | After p95 / p99 ms |
| --- | ---: | ---: |
| Session | 3.92 / 5.58 | 4.26 / 12.06 |
| Patient list | 3.54 / 4.61 | 3.45 / 5.23 |
| Chronicle | 16.44 / 21.36 | 19.15 / 24.33 |
| OmniSearch | 4.43 / 45.61 | 3.72 / 45.80 |
| Ward Board | 3.64 / 5.09 | 3.53 / 4.93 |
| Dashboard | 4.54 / 5.49 | 4.34 / 6.57 |
| Laboratory | 16.01 / 20.24 | 16.26 / 19.93 |
| Inventory and pharmacy | 5.50 / 8.32 | 5.85 / 8.90 |
| Billing | 5.42 / 8.18 | 5.74 / 7.86 |

The three historical failures are one query per warm session against
a limit of zero, 3.25 laboratory query events per request against two,
and 3,797 live session lookups against zero. The versioned gate requires
the live checks and bounds the laboratory work.
