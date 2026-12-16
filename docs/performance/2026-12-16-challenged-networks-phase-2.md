# Challenged-network performance checks, Phase 2

Measurements taken on 16 December 2026 on an ARM64 Mac with Docker Desktop.
All data was synthetic. These local comparisons use isolated databases,
HTTP contract fixtures and frontend builds. No representative multi-role
target was configured for the [clinical performance gate](performance-budget.md).
**The local doctor comparison failed the same six database query budgets
before and after Phase 2.** Both k6 runs passed their HTTP and latency
thresholds. See the [doctor smoke comparison](#doctor-smoke-comparison).
These probes cannot establish production latency, throughput or error rates.

The baseline is `cabd51386`. Each slice compares its changes with the
previous commit. The doctor comparison spans all five slices.
The browser probes used production frontend builds.
No staging or production deployment was performed.

## 2A. Private conditional reads

Compared the Phase 1 checkout and Phase 2A using the real Axum router,
current authorization, and an isolated Hospital fixture. Each series had
five warmups and 100 measured reads with a limit of 20. The conditional
client replayed the most recent ETag when available. Bytes are measured
response bodies, excluding headers. Latencies in milliseconds are
nearest-rank observations from request dispatch through reading the body,
without a WAN or TLS hop. Other test activity varied.

| GET series | Before bytes | After bytes | Before p95 / p99 | After p95 / p99 |
| --- | ---: | ---: | ---: | ---: |
| Registry, full | 81,600 | 81,600 | 2.361 / 3.220 | 2.332 / 2.588 |
| Registry, conditional | 81,600 | 0 | 2.543 / 2.907 | 2.331 / 2.803 |
| Chronicle, full | 134,500 | 134,500 | 5.174 / 7.719 | 4.449 / 5.821 |
| Chronicle, conditional | 134,500 | 0 | 6.313 / 7.322 | 4.706 / 5.317 |

Zero errors. Matches rose from 0/200 to 200/200 for these unchanged reads
within the hot cache lifetime. A 304 still costs one round trip and current
access checks. Changes to content, permission-dependent fields, timestamps
or refresh state can legitimately yield a full 200.

The eleven GET contracts cover patient registry and Chronicle, ward board,
dispenses, dashboard, deployment capabilities, ward directory, medication
catalog, note templates, lab test catalog and inventory items. The HTTP tests
exercise denial, revocation, mutations and zero-byte telemetry. A separate
isolated proxy check sent a constant 7,391-byte JSON body through the actual
Oracle Caddyfile. Gzip and zstd yielded 1,054 and 439 bytes respectively,
preserved the weak validator and both returned zero body bytes on revalidation.

The client stores at most 200 entries in memory under opaque keys and
uses the current owner and network decision. Tests reproduced four races
where late or superseded responses could have provided stale evidence.
The fix checks response order and representation revision, including
after asynchronous recovery checks. Missing validators cannot establish
equivalence. No automatic write replay or persisted clinical cache was added.

## 2B. Session boot

One cold visit per build in the connected browser, using a fresh loopback
origin and synthetic session hints. The HTTP/1.1 fixture delayed each
response by 400 ms and paced each gzip stream at 400 kbit/s independently.
Times measure request arrival at the server. This is a delayed-link
experiment. It does not reproduce the DevTools Slow 3G preset or give a
latency distribution.
The synthetic 401 deliberately forces the signed-out path on both builds.

| Measure | Before | After |
| --- | ---: | ---: |
| First script request to refresh POST | 7,478.4 ms | 1,964.5 ms |
| Last initial script sent to refresh POST | 5,589.9 ms | 7.3 ms |
| Non-initial JS requests before refresh | 73 | 0 |
| Separate provider chunk | 1 | 0 |
| Refresh requests | 1 | 1 |
| Initial JS and CSS including modulepreloads, gzip | 167,538 B | 174,513 B |
| Initial JS and CSS including modulepreloads, Brotli | 142,740 B | 149,955 B |
| Additional precached JS outside the initial graph, gzip | 12,047 B | 0 B |

Before, the generated client was never requested on this rejected visit.
After, the generated client, authenticated shell and ward route started
0.2, 0.4 and 2.2 ms after refresh respectively. Downloads can still outlast
the network round trip. The build keeps these three requests ahead of the
shell's transitive dependencies. An intermediate build that only started
dynamic imports in parallel still queued the client and ward for nearly 5 s.

Preflight requires both a readable CSRF hint and the existing local sign-in
metadata. A residual cookie after failed logout cannot restore the previous
user. Only the transport response establishes authority. StrictMode tests
cover single dispatch, clocks, network-gated clinical UI, ownership changes,
failed retirement and cancellation. The preloader caches route definitions,
never individual patient paths.

## 2C. Chronicle startup and timeline

The before and after probes use the same router, isolated provisioning
profiles and 100 measured full JSON responses after five warmups. Conditional
requests are excluded from the full-body comparison.

| Series | Before bytes/read | After bytes/read | Reduction | Before p95 / p99 ms | After p95 / p99 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Minimal chart | 1,345 | 1,028 | 23.6% | 27.513 / 38.055 | 21.386 / 26.657 |
| Populated inpatient | 31,026 | 21,088 | 32.0% | 23.330 / 26.594 | 4.815 / 6.846 |

Across both equally weighted cases, raw startup bodies totaled 3,237,100
bytes before and 2,211,600 after, a 31.7% reduction. This mix does not
estimate the distribution of patient histories in use.

The populated case met the 30–45% goal. The sparse case fell short.
Both populated responses had 20 timeline events, eight encounters, five
notes, five prescriptions, one problem, zero allergies, five active
medications, five labs and five vital measurements. The smaller schema
keeps distinct history and summary windows. The API removed nine startup
fields and three aliases per timeline entry. The print contract is unchanged.

Deploy the compatible reader first and refresh open tabs before switching
the API. Older readers expect a duplicate lab list. The [Chronicle
contract](../contracts/README.md#patient-chronicle-16-december-2026)
describes the coordinated rollout and rollback order.

The minimal chart also produced 100/100 private 304 responses and zero
body bytes on each build. Its revalidation p95/p99 went from 22.487/27.888
to 38.768/52.831 ms. The unchanged registry control's full-read p95/p99
went from 10.064/18.663 to 16.136/22.862 ms. Concurrent local test load
varied, so these observations do not establish a server latency improvement.

**Browser workflow.** A production frontend build used a loopback-only Rust
test server and the real router, login helper and a fresh, isolated synthetic
Hospital clone. A 400 ms refresh hold preceded network confirmation. The
browser rendered 25 directory rows and opened the first inpatient.
The chart marker and timeline had to remain visible across two checks
1.4 seconds apart. These are single observations on each build.

| Directory to chart | Before | After |
| --- | ---: | ---: |
| Refresh POSTs | 1 | 1 |
| Network confirmations | 1 | 1 |
| Startup GETs per click | 2 | 1 |
| Combined raw startup bodies | 62,064 B | 21,095 B |

The click transferred 66.0% fewer startup bytes. The old speculative reader
could not supply the mounted reader's fresh access proof. The new path
warms route code only. The independent HTTP benchmark and browser checks
used different seeded databases, so their response lengths vary slightly.

A test server that rejected the optional invoice search exposed a repeated
remount loop. A capped reproduction reached nine chart requests. After
the fix, one denied invoice search triggered one fresh network check and
the required second authorized chart read. The timeline then stayed visible.
The card keeps a single opaque denial marker for 15 seconds in query memory.
No cached invoice is shown on denial. Tests cover explicit invalidation,
expiry and changed owners.

## 2D. Transaction pooling

Used disposable PostgreSQL 16 and the pinned Bitnami PgBouncer 1.24.1
image in transaction mode. The measured configuration forces eight clients
through two server slots. All eight SQLx clients used both backends. Each
phase runs three pgbench prepared-mode trials of 2,000 transactions after
warmup, then 2,688 transactions through the actual HMS SQLx pool with 144
statement shapes per client. SQLx warm percentiles cover the final 1,536
transactions across those clients. They exclude checkout time.

| Signal | Before | After |
| --- | ---: | ---: |
| PgBouncer active statement cap | 200 implicit | 200 explicit |
| SQLx statements cached per client | 100 | 128 |
| Idle timeout / lifetime in seconds | 600 / 1,800 | 300 / 1,800 |
| Main / auth minimum in staging and production | 0 / 0 | 2 / 1 |
| pgbench p50 / p95 / p99 in ms | 1.399 / 1.477 / 15.780 | 1.415 / 1.476 / 15.039 |
| Median pgbench transactions/s | 4,845.51 | 4,614.16 |
| SQLx warm p50 / p95 / p99 in ms | 3.234 / 5.296 / 7.508 | 3.069 / 4.744 / 5.509 |
| Transaction errors, including duplicate or missing statements | 0 / 8,688 | 0 / 8,688 |

The image wrote the explicit cap into its generated configuration and
reported it through the admin interface. This pins an existing runtime
default. Median pgbench throughput fell 4.8% and SQLx warm p99 fell 26.6%.
These local trials do not establish a throughput gain.

The initial pgbench setup stalled during warmup with two client threads
and both backends waiting for client input inside transactions. Both
measured arms use one thread per client and two server slots.

**Reconnect control.** A separate pool with a three-second proxy idle
timeout ran one read, waited six seconds and attempted two independent
reads. With checkout checks disabled the first post-idle read failed in
both phases. With checks enabled both reads succeeded each time. SQLx
therefore retains its checkout check. No workflow write is retried.

## 2E. Single-VM Redis profile

We chose the optional service for the single-VM deployment. The
single-replica API uses in-process caches. New installations omit
Redis and leave `HMS_REDIS_ADDR` empty. The wrappers preserve
`redis:6379` as an explicit selection of the bundled service. The
[deployment runbook](../../ops/compose-v2/README.md#optional-redis-on-a-single-vm)
covers upgrades, rollback and retiring a previous container. Existing
volumes remain intact. The separately installed monitoring bundle requires
[explicit Redis monitoring](../../monitoring/README.md#optional-redis-monitoring)
where operators depend on those alerts.

| Resolved Compose model | Services before → default → opt-in | DB memory before → default | Total capped memory | Total capped CPUs |
| --- | ---: | ---: | ---: | ---: |
| Direct | 10 → 9 → 10 | 1,200 → 1,456 MiB | 3,504 MiB | 6.00 |
| Oracle local | 8 → 7 → 8 | 3,072 → 3,328 MiB | 4,864 MiB | 5.50 |
| Oracle tunnel | 9 → 8 → 9 | 3,072 → 3,328 MiB | 4,992 MiB | 5.75 |

In every profile the PostgreSQL CPU cap rises from 1.00 to 1.25 by
default. Selecting the bundled Redis through the wrappers restores the
original database defaults. The table sums configured limits and excludes
one uncapped migrator. It does not measure resident memory, CPU consumption
or AOF writes. No running host was changed.

The deployment wrapper also resolved the old and new private settings
against each of the three models. All six checks validated the service
selection, application dependency and database limits.

The readiness contract checks the unconfigured dependency list, the
configured dependency returning 503 when unreachable, continuing liveness
and recovery to 200 when its loopback TCP listener starts. The check covers
reachability only. Prebuilt tests require the active service set, private
selection and infrastructure image pins to agree.

Promtool from the pinned Prometheus 2.54.1 image validated the configuration
and all 16 alert rules in an isolated container. File discovery returned
zero Redis targets with the shipped defaults and one target with the
documented opt-in file.

## Doctor smoke comparison

**The maintained regression reporter failed on both commits.** The
[read-only k6 workflow](../../tests/load/k6-rust-v2-realistic.js) passed
its latency and error thresholds in both runs. HTTP checks passed
332/332 before and 326/326 after, with zero HTTP or application
errors. The reporter found five query-per-request overages and one
authorization-version counter overage in each run. The temporary test
driver propagated the reporter failures. Neither probe is counted in
the passing Rust suites below.

Each build used an isolated Hospital clone with the smoke seed, an ordinary
doctor with existing clinical relationships, the normal login and password
change handlers, and the Rust router on loopback. The maintained smoke
profile ramped to five users over 30 seconds, held for two minutes and
ramped down for 30 seconds. No clinical writes were enabled. The final
build ran first, partly alongside ops tests. Think times and search terms
vary. Each arm used a fresh database and an unoptimized test server.
The single catalog read ran during setup.

| Surface | Requests before → after | p95 / p99 ms before | p95 / p99 ms after | Queries/read before → after | Limit | Estimated p99 payload B before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Session | 19 → 19 | 17.92 / 29.35 | 14.89 / 16.54 | 1.32 → 1.37 | 0 | 4,065 → 4,065 |
| Registry | 47 → 46 | 18.30 / 27.22 | 13.25 / 15.42 | 2.64 → 2.65 | 2 | 25,068 → 25,231 |
| Chronicle | 66 → 65 | 32.20 / 34.67 | 30.83 / 40.28 | 3.73 → 3.75 | 3 | 32,604 → 32,604 |
| Search | 46 → 45 | 27.68 / 32.80 | 22.03 / 28.08 | 2.43 → 2.44 | 2 | 8,087 → 8,104 |
| Lab catalog | 1 → 1 | 14.36 / 14.36 | 14.40 / 14.40 | 12.00 → 12.00 | 2 | 8,151 → 8,151 |

Queries are counter deltas per matching successful request. Response
sizes use the reporter's interpolated histogram estimates. The k6 workflow
does full GETs without conditional validators. The direct router probes
above measure exact raw response lengths. Chronicle's p99 size estimate
remained in the same histogram bucket. Its observed latency p99 rose
from 34.67 to 40.28 ms, while p95 fell from 32.20 to 30.83 ms. Neither
small sample establishes a sustained change.

The [May budget](../../tests/load/baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json)
permits zero version lookups. The reporter counted 325 before and
319 after across the entire run. The
[October access requirement](../v2/2026-10-15-phase-three-verification.md)
added a durable permission-version query on every protected request.
[Warm-cache tests](../../backend-rs/crates/hms-api/tests/access_contracts/auth_clock_contract.rs)
require that probe for current authority and database time. Phase 2 keeps
the probe and the existing budget. The five route overages include other
work, so the version check alone cannot explain all query counts.

The counters cover instrumented operations. They exclude direct SQLx
calls such as some patient-access checks. The HTTP middleware installs
its own recorder, so a surrounding counter in the existing Chronicle
contract test cannot prove the per-request budget. This comparison uses
the middleware's Prometheus deltas.

Code inspection found the same warm request path on both commits.
Session and network-policy checks cost two recorded reads. Chronicle
also reloads the current patient. Cache misses can add a projection read
or request-context hydration. The lab sample includes transaction,
authority and deadline checks around one
[bounded catalog query](../../backend-rs/crates/hms-db/src/laboratory/governed.rs).
It cannot estimate a typical laboratory workload.

At the end of both tests, one of two main connections and both authentication
connections were idle. There were no pool wait histogram samples,
so a wait percentile cannot be established. The reporter found no slow
queries for measured routes. The doctor workflow omits ward board,
dashboard, inventory and billing traffic. A representative multi-role run
and review of query costs against the current access requirements are
still needed.

## Verification and remaining acceptance

All five slices ran frontend lint, Vitest, `api:v2:generate:check`, proxy
privacy, and the production build plus bundle budgets through `perf:ci`.
They also ran Rust formatting, `./test-dev --plan`, guarded isolated
Cargo tests, Compose validation and the complete ops suite with
`HMS_RUN_PROXY_RUNTIME_TESTS=1`. Rows count passing tests from each
slice's main runs. Focused reruns and temporary measurement probes are
excluded unless marked separately.

| Slice | Vitest | Rust | Ops |
| --- | ---: | ---: | ---: |
| 2A (`bdd90fd74`) | 5,107 | 156 + 23 operations cases | 835 |
| 2B (`d0e0d5e7b`) | 5,130 | 137 | 835 |
| 2C (`b35878b63`) | 5,141 | 398 | 835 |
| 2D (`9f9bff648`) | 5,141 | 1,540 workspace | 841 |
| 2E (`e901e0749`) | 5,141 | 140 | 890 |

Lint finished with zero errors and 69 warnings. React Doctor reported no
diagnostics in the 28 changed frontend files it scanned. The project
score was 84/100. The scan used the locally cached tool.

The focused backend selection includes access and API libraries, the API
binary, and auth, patient, ward and foundation contracts. The 2A and 2C
selections add affected product contracts. Tests used the existing shared
target. The 70 GiB floor applies only to the isolated runner and its
template preparation. The ordinary 80 GiB guard remains unchanged.

```bash
python3 scripts/test-rust.py --target-dir "$(git config --get hms.cargoTarget)" \
  --min-free-gib 70 -- --workspace --no-fail-fast
```

During 2A, free space fell below the ordinary OpenAPI guard's 80 GiB floor.
An isolated test compared the HTTP schema with the same generator used
by the binary, and its output supplied the snapshot. In 2C the ordinary
guard admitted the binary. Its output matched the independent HTTP
contract snapshot byte for byte. The frontend generator ran for both.
The operation map did not change.

A fresh full frontend run passed after addressing the 2A response races
and the 2B sign-out regression. The first workspace run found an existing
test that treated date-based migration IDs as consecutive integers.
The corrected test exercises every committed intermediate migration
without changing any production schema gate or migration.

The repository has no `ops/free-testing/.env.example`. Merged Oracle
validation uses generated synthetic private settings, with and without
the tunnel. No private file is included. The required escalated macOS
browser wrapper was unavailable under the session's execution policy.
The CLI Playwright and CDP Slow 3G checks remain open. The connected
browser checks used synthetic data and an isolated runtime, with no
deployment, real patient data or external services.

Revalidation, workflow recovery and sign-in tests cover current ownership,
permission changes, revocation and denial. New storage is restricted to
memory. The static worker caches no API responses. Metrics retain their
existing label sets. Live authenticated requests remain the source
of browser access and server time evidence.
