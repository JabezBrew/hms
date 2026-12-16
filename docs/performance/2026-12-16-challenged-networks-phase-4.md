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

## 4C. Hospital Edge transport and recovery

Each comparison shows direct Compose at `e344b792a` → the integrated
[Hospital Edge overlay](../../ops/hospital-edge/README.md). Both profiles
ran six services, including Caddy 2.11.3, on isolated Docker networks
without published host ports. Both used the same cached Linux ARM64
application images (`63479cebf`, schema 076).
After 15 warm-ups, each endpoint and protocol had 200 sequential requests
per profile on a reused connection. Times use nearest-rank percentiles.

| Measurement | p95 ms | p99 ms |
| --- | ---: | ---: |
| HTTP/1.1 shell | 0.779 → 2.216 | 0.900 → 3.382 |
| HTTP/1.1 readiness | 9.083 → 2.411 | 38.886 → 4.456 |
| HTTP/2 shell | 3.415 → 2.072 | 7.003 → 3.579 |
| HTTP/2 readiness | 3.736 → 1.530 | 4.458 → 1.726 |
| HTTP/3 shell | 2.678 → 1.886 | 4.063 → 4.091 |
| HTTP/3 readiness | 4.065 → 1.227 | 8.646 → 1.908 |
| Bridge ICMP RTT | 0.194 → 0.129 | 0.269 → 0.284 |

All 2,400 timed requests returned 200 with verified TLS. Uncompressed body
sizes stayed at 4,481 bytes for shell HTML and 171 bytes for readiness.
All 200 pings per profile returned. Readiness p99 fell on all three
protocols, while HTTP/1.1 shell p99 rose. Two earlier comparisons showed
opposite directions for HTTP/1.1 shell p99. These timings cannot establish
a consistent speedup or measure clinical latency, query counts or pool waits.

Offsite shell requests with forged forwarding headers changed from 200 to
403 on all three protocols. Both profiles rejected untrusted roots,
preserved the CA across proxy recreation, replayed the policy command,
returned 401 for anonymous account access and hid three private routes.
PostgreSQL shared buffers changed from 256 MB to 2 GB. Redis stayed off.

**Isolated recovery.** Two [backup drills](../../ops/hospital-edge/BACKUPS.md)
used PostgreSQL 16 on tmpfs with networking disabled. Each dump was 247,126
bytes. With age 1.4.0, hybrid post-quantum encryption produced 248,833 bytes
and X25519 produced 247,374. Both runs refused an inactive facility and
a wrong key, retained ciphertext when the repository was unavailable,
retried successfully and skipped duplicate sync. A local restic 0.20.0
repository passed full data checks and returned byte-identical ciphertext.
Both single-transaction restores into empty databases matched all 4,096
synthetic rows exactly.

**Limits.** The cached images predate the frontend LAN checks, edge
provisioner and new API pools. Startup SQL correctly rejected the old
baseline without the edge audit marker. The password check reached setup
only. An earlier schema request failed on both layouts with those images
and the direct API exited after a stack overflow. It was outside the timed
sample. End-to-end verification still requires a matched offline bundle,
startup and recovery of the full HMS database, real passkeys and delivery,
clinical workflows during WAN loss, and physical hardware with local DNS,
firewall and a 1–5 ms facility LAN. Neither R2 nor S3 was exercised.

**Verification.** All 232 guarded Rust checks passed, including tests of
the current migrator on empty and existing databases. All 1,064 ops tests
passed including isolated TLS and proxy checks. The base, local, tunnel
and four Edge configurations passed Compose validation at 8 and 16 GiB
with Redis both disabled and enabled for Edge. Frontend verification
passed 5,434 tests, two proxy tests, lint, React Doctor, build, budgets
and generated client checks. Initial JS and CSS rose from 175,765 to
176,329 gzip bytes and 151,008 to 151,497 Brotli bytes.
