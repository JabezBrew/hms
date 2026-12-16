# Phase 4 query budgets and recovery checks

## Medium query budgets

The isolated **medium-ci-v2** gate passed. The same post-change traffic
failed three May limits, down from eight. Five routes now meet their
original limits. Both comparisons keep the live session check and the
transactional laboratory checks.

The [before run](../../tests/load/evidence/rust-v2-medium-ci-2026-12-16-query-before.json)
used `d84134f08`. The [passing medium run](../../tests/load/baselines/rust-v2-medium-ci-v2-2026-12-16.json)
uses the revised server. Both ran on the same ARM64 Mac through the
[isolated k6 command](../../tests/load/README.md#medium-scale-ci), with
fresh PostgreSQL fixtures of 2,500 patients and 8,000 notes, seven
distinct accounts and 100 workflows per role. All 3,798 checks passed
in each run. Neither recorded HTTP or workflow errors, slow SQL on the
measured routes or a dashboard refresh write. The dashboard recorded 100
timed successes in each run. The session endpoint had 350 timed reads
and seven account verifications.

### Measured work

The nine groups below cover 2,357 server requests. Across those groups
instrumented query events fell **26.3%** (5,706 → 4,206) and successful
SQLx checkouts fell **37.3%** (5,906 → 3,706). A checkout can serve
multiple statements in a transaction. The old instrumentation also missed
some statements. These totals do not measure all database round trips
or the cost of acquiring locks.

| Surface | Requests | Query events | Checkouts | Before p95 / p99 (ms) | After p95 / p99 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Auth/me | 357 | 357 → 357 | 357 → 357 | 4.19 / 11.97 | 3.92 / 5.58 |
| Patient list | 300 | 604 → 304 | 604 → 304 | 5.17 / 7.35 | 3.54 / 4.61 |
| Patient chronicle | 100 | 340 → 240 | 540 → 240 | 21.00 / 42.45 | 16.44 / 21.36 |
| Omni search | 100 | 202 → 102 | 202 → 102 | 4.84 / 58.39 | 4.43 / 45.61 |
| Ward board | 100 | 201 → 101 | 201 → 101 | 5.52 / 21.45 | 3.64 / 5.09 |
| Dashboard snapshot | 100 | 201 → 101 | 201 → 101 | 7.48 / 22.75 | 4.54 / 5.49 |
| Laboratory routes | 400 | 2,000 → 1,300 | 1,200 → 800 | 16.25 / 21.56 | 16.01 / 20.24 |
| Inventory/pharmacy routes | 400 | 801 → 701 | 1,101 → 701 | 8.80 / 19.42 | 5.50 / 8.32 |
| Billing routes | 500 | 1,000 → 1,000 | 1,500 → 1,000 | 7.73 / 18.05 | 5.42 / 8.18 |

The largest route checkout p99 fell from 9.98 to 4.53 ms. The largest
payload p99 stayed at 32,604 bytes. The main pool had five of six
connections idle in both final snapshots. The auth pool had five of
five idle before and four of five after. These samples do not establish
peak utilization. Loopback timings can vary with local load. The run
does not measure browser latency, WAN conditions or staging capacity.

An [independent repeat](../../tests/load/evidence/rust-v2-medium-ci-v2-2026-12-16-repeat.json)
with exact counts for all named lab checks reproduced every query total,
all 3,706 checkouts and both verdicts. The shared policy lock occurred
400 times across the catalog and three nursing routes. Dashboard p99
was 6.17 ms and Chronicle p99 was 21.17 ms. Patient list p99 reached
8.48 ms on repeat, above the initial 7.35 ms despite the lower query
count. One pair of runs cannot establish a consistent latency improvement.

### Which limits changed

| Query budget | Before | After | May limit | May result after |
| --- | ---: | ---: | ---: | --- |
| Patient list | 2.0133 | 1.0133 | 2 | Pass |
| Chronicle | 3.40 | 2.40 | 3 | Pass |
| Omni search | 2.02 | 1.02 | 2 | Pass |
| Ward board | 2.01 | 1.01 | 2 | Pass |
| Inventory and pharmacy | 2.0025 | 1.7525 | 2 | Pass |
| Warm session | 1 | 1 | 0 | Fail |
| Laboratory | 5 | 3.25 | 2 | Fail |
| Session version lookups across the run | 3,797 | 3,797 | 0 | Fail |

All values except the final row are query events per server request.
The [May artifact](../../tests/load/baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json)
is unchanged. The [medium contract](performance-budget.md#medium-ci-v2)
changes only the three incompatible budgets. Its per-response checks
found zero mismatches. Exactly 3,797 protected requests completed one
live session probe each. Readiness was anonymous.

### Why the counts fell

- Warm protected requests read the current facility policy in the session
  query. No policy enters the cache. Cold callers wait before checking
  live versions. Missing or invalid evidence, revocation, shorter session
  deadlines and malformed configured network ranges have dedicated tests.
- Chronicle reads the patient, workflow relationship and active emergency
  grant together. Authorization and any required audit precede data reuse.
  A request that outlasts its emergency grant cannot return a cached
  validator, startup data, timeline or print summary. The ordinary k6
  workflow does not exercise emergency audit writes.
- The laboratory catalog locks the facility, user and session in that
  order in one statement. Policy locking remains separate. A fresh
  statement evaluates feature entitlement, effective permissions and the
  deadline after waiting. The final deadline check remains. Each of 100
  catalog requests recorded seven operations. The three other laboratory
  routes recorded 200 each over 100 requests. Unconfigured policies and
  offsite reauthentication can require more work outside this fixture.
- The counters now include the specimen page, laboratory timeout setup,
  three inventory reads and five billing reads. For example, billing
  saved 500 checkouts while its recorded events stayed flat. The old
  counters omitted one data read per request. Counts of shared proof
  operations are process totals. Lock and revocation tests check their
  behavior under contention.

### Verification

The final [guarded focused run](../../backend-rs/TESTING.md#running-suites)
passed 1,232 Rust checks with none ignored. This includes access,
telemetry, clinical, operations, patient, ward, laboratory, inventory,
billing and repository tests. The opted-in k6 test ran separately.
Formatting, test planning and 72 Node load tests passed. The frontend
passed 5,453 Vitest checks, 30 Slow 3G harness checks, two proxy privacy
checks, lint, production build, bundle limits and generated client checks.
All 1,064 ops tests and seven Compose validations passed.
The normal Cargo floor remained 80 GiB. Only isolated tests used 70 GiB.

An initial build compiled while the lab proof was still shared with
unrelated clinical workflows and before billing telemetry was complete.
We restored the original non-care proof, retained the original query
assertions there and installed checkout telemetry before fixtures opened
their pools. The final suite ran against unchanged Rust sources. The
ops rerun used the host's normal file creation mask inside private test
directories. Lint reported 69 warnings, and existing React test and
compiler warnings remain.

The macOS launch policy refused the required elevated browser command.
The exact 400 ms RTT, 400 Kbps in each direction and 4× CPU slowdown
measurement remains open. Node harness checks cannot establish that
browser budget.

## Hospital Edge follow-up

A local comparison on an ARM64 Mac ran the same 40
[startup cases](../../ops/tests/test_hospital_edge_start.py) twice, changing
only [the startup wrapper](../../ops/hospital-edge/start.py). The tests used
the real deployment lease in a temporary directory and simulated Docker
and HTTPS responses. The wrapper at `d84134f08` passed 27 cases. The
revised wrapper passed all 40.

| Condition | Cases | Earlier wrapper | Revised wrapper |
| --- | ---: | --- | --- |
| Exited container with an unknown or missing service label | 2 | Started writers | Refused startup |
| Policy retry with a stopped API, worker, frontend or proxy | 4 | Ran policy and started writers | Refused retry and accepted plain restart |
| CA volume lookup failed, ambiguous match, wrong ownership, retained data, unreadable volume or missing proof | 6 | Ran policy and started writers | Refused retry |
| Owned, empty CA volume at first policy retry | 1 | Continued without checking contents | Verified empty and continued |
| Remaining controls, including an absent CA volume on first retry | 27 | Passed | Passed |

The revised wrapper stopped all 12 unsafe simulations before calling the policy
command or starting writers. The thirteenth difference was missing proof
on a valid retry. A separate check ran the exact empty-volume probe under
BusyBox in the cached Caddy image with networking disabled. It accepted
an empty directory and refused five file names including hidden and
newline-only entries, a directory, a broken symlink and a missing `ls`.
Removed containers and a lost or emptied CA volume can still resemble
first setup. Confirm the original interruption against the independent
[installation record](../../ops/hospital-edge/README.md#maintenance-and-recovery)
before retrying.

**Local API and persistence.** The [trusted-proxy test](../../backend-rs/crates/hms-api/tests/access_contracts/edge_lan_contract.rs)
logged in over the synthetic loopback fixture, then applied the facility
policy. Onsite requests read the registry, Chronicle and Ward board.
An onsite edit appeared on a warm read. Moving the same session offsite
resulted in two 403 responses, one for a read and one for an attempted
overwrite. The session refreshed through the onsite proxy after the test
recreated the API router. The original edit was still present. The test
did not restart a physical device or exercise a WAN outage.

**Full-schema restore.** The [opt-in migrator test](../../backend-rs/crates/hms-migrator/tests/provision_edge.rs)
provisioned one installation, configured a deny policy and registered a
synthetic patient. It used the local PostgreSQL 15 container's dump and
restore tools over a private pipe into a second isolated database. The
restored database passed the runtime schema check. Owner credentials,
the provisioning audit event, facility policy, registration and policy
replay receipt survived. This test did not encrypt the stream. The two
separate drills below exercised encryption.

**Encrypted capture and recovery.** Two new runs exercised the current
[backup command](../../ops/hospital-edge/backup.py) against separate
PostgreSQL 16 Alpine fixtures on tmpfs with networking disabled and no
published ports. Each had one facility and 4,096 synthetic rows. The
harness directed Compose to its own temporary project and restic 0.20.0
to a local repository. Both runs used age 1.4.0.

| Recipient | Dump bytes | Ciphertext bytes | Rows restored exactly | Total drill time |
| --- | ---: | ---: | ---: | ---: |
| Hybrid post-quantum | 247,126 | 248,833 | 4,096 | 19.83 s |
| X25519 | 247,126 | 247,374 | 4,096 | 12.30 s |

Each run refused capture for an inactive facility. An unavailable repository
left the ciphertext queued. Retry succeeded, a second sync skipped the
completed file, and a full restic data check and independent retrieval
confirmed byte-identical ciphertext. A wrong key, a changed final byte and
a truncated archive each failed decryption. Each valid archive restored
in one transaction into an empty database. No partial files remained.
Times include setup and cleanup, with one run per key type. These small
encrypted fixtures do not establish full HMS recovery time or R2/S3 behavior.

**Transport and release scope.** All five opt-in
[TLS checks](../../ops/tests/test_hospital_edge_tls.py) passed. A separate
probe ran the current Caddyfile with a synthetic upstream in one
network-isolated Caddy 2.11.3 container. Before and after a proxy process
restart, HTTP/1.1, HTTP/2 and HTTP/3 each returned 200 with the enrolled
CA, refused an untrusted root, returned 403 to an offsite source despite
a forged forwarding header, hid all three private routes with 404 and
rejected a mismatched Host with 421. The CA certificate remained identical.

The source archive for `d84134f08` passed verification at schema 078, and
all four cached Linux ARM64 infrastructure images passed layer checks.
The cached application images reached only schema 076. No matched offline
release ran. The [site drill](../../ops/hospital-edge/README.md#acceptance-drill)
still requires an authenticated matching bundle, cold startup and encrypted
full-database recovery, enrolled workstations and real authenticators,
local delivery, DNS and firewall checks, UDP fallback, clinical and realtime
workflows during a physical WAN outage, and facility LAN RTT under load.

### Edge verification

The focused guarded run passed 344 Rust checks, including the opt-in
database restore. Formatting and test planning passed. The ops suite
passed 1,079 tests with zero skips, including runtime TLS and proxy
checks. All seven Compose configurations passed. These figures include
15 additional startup cases.

Other work changed the shared frontend and Compose inputs during testing.
The independent verification used a source archive of `69de3bc0a` plus
the Edge changes. All 2,244 frontend input fingerprints were stable.
The archive passed the same 1,079 ops tests, seven Compose checks,
5,453 Vitest tests, 30 Slow 3G harness tests and two proxy tests. Lint
reported 69 warnings. The build, bundle limits and client check passed.
The first shared frontend run had 12 failures across five files. A
focused rerun after further edits passed all 76 tests in those files.
The frozen result covers the Phase 4 changes only.
