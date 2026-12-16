# Challenged-network performance checks, Phase 4

On 16 December 2026 the local starting point was `f274ae55f` on an
ARM64 Mac with Docker Desktop. These checks used synthetic data. Each
comparison specifies what changed between arms. Local results cannot
establish staging capacity, facility connectivity or clinical readiness.

## 4A. Protect triage while search waits

A temporary test exercised the Axum router, authenticated requests and
isolated PostgreSQL databases. The control shared four connections for
clinical and background traffic. The treatment split them two and two.
Both kept two authentication connections. This isolates the scheduling
effect at equal capacity. Production defaults are ten clinical, five
authentication and three background connections per API process.

Run 25 rounds in alternating order. Start four uncached OmniSearch calls,
verify every search slot is waiting on the locked projection and then
submit four active triage and four session reads. Release the lock after
250 ms. Each cell uses 100 requests per arm. Times include response body
collection and exclude browser and network latency.

| Operation | p95 ms, shared → split | p99 ms, shared → split | Finished before unlock | Response bytes per arm |
| --- | ---: | ---: | ---: | ---: |
| Active triage | 262.612 → 21.214 | 267.286 → 23.682 | 0 → 100 | 47,000 |
| Current session | 10.302 → 10.827 | 13.726 → 13.741 | 100 → 100 | 182,700 |
| OmniSearch | 277.021 → 273.900 | 277.330 → 281.960 | 0 → 0 | 242,100 |

All 600 requests succeeded. Triage p99 fell by 91% under this forced
contention. The slower search tail and similar authentication times are
included. Shared CPU, locks, authentication and storage can still constrain
all workloads. Background pool isolation does not guarantee a latency bound.

Two local ARM64 PgBouncer runs exercised separate transaction aliases.
Default clinical, authentication and background timeouts were observed at
about 3.19, 3.21 and 8.17 seconds including process overhead. A second run
used limits of 9, 4 and 4 connections with 425, 425 and 2,800 ms deadlines.
The disconnected background statement was absent by 190 and 140 ms in
the two checks. These are individual observations. A proxy can delay
disconnect detection. See [pool settings](../../backend-rs/crates/hms-api/README.md#request-database-pools)
and [read deadlines](../../backend-rs/crates/hms-api/src/middleware/README.md#read-deadlines).

The first contract run found that the three-second SQL limit preempted
deliberate multi-second authority expiry checks. Only those fixtures use
an eight-second test budget to reach the original assertions. Separate
contracts exercise actual cancellation, retry after a read deadline,
serving readiness and ambiguous commit handling.

**Verification.** The expanded guarded suite passed 941 checks and found
one remaining expiry fixture. The follow-up passed that case and three
rechecked isolation safeguards, for 942 distinct checks including the
temporary paired probe. Formatting and test planning succeeded. The frontend
passed 5,404 tests, lint, production build, bundle budgets, client generation
check and two proxy privacy tests. Initial JS and CSS stayed at 175,610
gzip bytes and 151,008 Brotli bytes. All 945 ops tests and base, local and
tunnel Compose validations passed after fixing the retained-release fixtures.

## 4B. Admission under a burst

A temporary Axum probe switched the actual admission middleware off and on.
Controlled handlers shared a five-permit semaphore, standing in for a
contended resource. In each of 20 rounds, dispatch 32 searches before ten
authentication reads. Hold searches for 240 ms. Authentication needs one
slot for a nominal millisecond. This measures admission behavior, excluding
real SQL, network, login and browser work.

| Result | Without admission | With admission |
| --- | ---: | ---: |
| Successful authentication requests | 200 / 200 | 200 / 200 |
| Authentication p95 / p99 ms | 247.350 / 247.401 | 22.721 / 23.016 |
| Successful searches | 640 / 640 | 80 / 640 |
| Successful search p95 / p99 ms | 242.765 / 242.793 | 244.102 / 244.244 |
| Immediate overload responses | 0 | 480 |
| Overload responses after waiting | 0 | 80 |
| Successful requests per second | 169.89 | 57.60 |
| Unexpected errors | 0 | 0 |

Four operational requests ran and four could queue per burst. An overflow
response took 0.088 ms at p99. Queued rejections took 177.763 ms at p99
against the 175 ms timer, including scheduling. These responses are 503
with one second of retry guidance. A rejected write cannot be replayed
automatically. The protection trades operational throughput for predictable
clinical access. Database locks, CPU and the underlying network are shared.
With only one authentication connection the API cannot reserve a separate
slot. A client sending intermittent bytes can hold an active upload until
the normal size limit. See [admission settings](../../backend-rs/crates/hms-api/README.md#http-request-admission).

The API builds one immutable OpenAPI response on a dedicated stack and
serves its bytes on demand. This addresses a schema-generation stack failure
seen with older ARM64 images during edge testing. The artifact and public
HTTP schema are unchanged.

**Verification.** All 330 guarded Rust checks passed, including the
temporary burst comparison, response parity with the checked-in schema,
the stalled login and a 512 KiB body delivered over 12 seconds. The
frontend passed 5,426 tests, lint, build, budgets, client generation
check and both privacy tests. Initial JS and CSS changed from 175,610
to 175,765 gzip bytes, with Brotli unchanged at 151,008 bytes. All
948 ops tests and the three Compose configurations passed.
