# Challenged-network performance checks, Phase 1

Measured locally on 16 December 2026 on one ARM64 Mac with Docker Desktop.
All fixtures were synthetic. Timings describe only these local conditions.
The active clinical performance gate remains **incomplete**. There was no
configured role-seeded API or Prometheus target for the maintained k6 run.
Consequently no clinical route p95/p99, SQL counts, pool waits or clinical
response-size comparison can be inferred here. No API schema changed.

## 1A. Configuration and shell validation

Two frontend images were built with identical facility settings. For each
image, one persistent loopback HTTP connection fetched the shell and any
blocking configuration script, with gzip accepted. After five warmups, 100
iterations per version had zero HTTP failures.

| Measure | Before | After |
| --- | ---: | ---: |
| Requests for HTML and configuration | 2 | 1 |
| Encoded body bytes, excluding headers | 1,983 | 1,848 |
| Combined retrieval p50 / p95 / p99, ms | 2.404 / 6.302 / 7.528 | 0.878 / 3.106 / 4.975 |
| Explicit matching validator | 304, 0 bytes | 304, 0 bytes |

Other tests were active, so the reliable comparison is the eliminated request.
Both servers supported explicit ETags. Removing no-store allows ordinary
revalidation. All eight merged Compose settings matched the frozen inline and
compatibility versions across initial start and restart. The connected browser
displayed the configured sign-in screen.

## 1B. Reloading the public shell

The pre-change worker installed zero entries. The new build cached the
canonical HTML and 18 public assets (407,827 bytes estimated with gzip and
raw WOFF2, before runtime substitution). The built-worker test found 0/11
then 11/11 startup assets available with fetch disabled and zero unexpected
cache keys. Registration now starts at load instead of after a 12 s timer.

A connected browser used Playwright locators to time reload through visible
Sign In. The original page failed with its own Nginx stopped. The initial
1.5 s network-first experiment took 523–1,562 ms on three delayed reloads.
The final worker allows 60 ms for fresh same-origin settings before falling
back to the public shell, then revalidates in the background.

| Final test | Successful | Median | Max (also nearest-rank p95/p99) |
| --- | ---: | ---: | ---: |
| Nginx stopped, previously loaded origin | 10/10 | 52 ms | 112 ms |
| 400 ms delay plus 400 kbit/s per response | 10/10 | 116 ms | 140 ms |

These are small-sample wall times including browser-control overhead.
The delayed server simulates latency and per-response bandwidth, without
radio loss, a shared bandwidth cap or CPU throttling. The shell cannot sign
in or read clinical records offline. The worker refuses to persist a shell
with nonstandard API or WebSocket endpoints. An upstream access challenge
may prevent credentialless precaching. Authenticated navigation must remain
usable without a worker.

## 1C. Startup transfer and static compression

Measured one build per variant with the same local Node installation.
Each initial script, stylesheet and module preload counts once, excluding
the HTML, fonts and later imports. Values vary slightly with build metadata
and chunk hashes. The additional budgets are 175 KiB gzip and 150 KiB Brotli.
The previous entry limits still apply. The 1E rebuild measured 162.58 KiB
gzip and 138.47 KiB Brotli.

| Measure, bytes unless noted | Before | After |
| --- | ---: | ---: |
| Unique initial JS and CSS resources | 8 | 8 |
| Raw total | 850,988 | 642,834 |
| Gzip level 9 | 230,985 | 166,494 |
| Brotli quality 11 | 191,975 | 141,688 |
| Core vendor chunk, gzip | 114,651 | 51,194 |
| Preloaded WOFF2 | 163,304 | 113,452 |
| Precache estimate including HTML and fonts | 407,827 | 293,526 |
| Precompressed files on local Node 24 | 0 | 1,824 |

The two sans fonts are preloaded. Removing the 49,852-byte serif preload
does not preclude fetching it when a heading needs it. Route-only Radix code
can load separately. No circular chunk warnings appeared. The built-worker
probe served all 10 initial JS, CSS and font assets from cache and found no
unexpected keys. The connected browser opened sign-in and password reset
without initialization errors.

After chunk splitting, ten reloads with Nginx stopped reached Sign In in
72 ms median and 181 ms maximum. On the delayed fixture, two early repeat
navigations took 3,240 and 2,477 ms before fast reloads began. The next
eight took 94–111 ms. A separate ten warm reloads took 107 ms median and
134 ms maximum. The 200 ms goal holds here only after successful install.
A first visit or a reload during installation can still be slow.

Nginx and the tunnel Caddy proxy each served an exact byte match for the
same prebuilt gzip script with one encoding. Only gzip is served statically
here. Brotli is a build artifact and zstd generation depends on Node support.
The production Docker frontend build also passed. The generated runtime
configuration has no compressed template variant.

## 1D. Database and origin transport

Compared effective Oracle Compose commands on a fresh disposable, networkless
PostgreSQL 16 Alpine instance per configuration. Both ran on one Docker CPU
with checksums enabled and the same tmpfs cap. Each used pgbench scale 1,
simple updates (`-N`), two clients, a 200-transaction warmup, and three
2,000-transaction runs with seeds 41–43. Each run began after a checkpoint.
Latency uses the pooled nearest ranks. WAL is the sum of insert-position
differences. No clinical tables or existing volumes were opened.

| Measure | Before | After |
| --- | ---: | ---: |
| Memory limit / shared buffers, MiB | 1,200 / 256 | 3,072 / 512 |
| Active WAL compression / I/O timing | off / off | zstd / on |
| Transactions / errors | 6,000 / 0 | 6,000 / 0 |
| WAL bytes | 34,664,384 | 4,872,920 |
| Median transactions/s | 5,716.15 | 5,247.73 |
| p50 / p95 / p99, ms | 0.276 / 0.310 / 0.345 | 0.277 / 0.341 / 0.377 |

This fixture produced 85.9% less WAL with 8.2% lower median throughput and
a 0.032 ms increase in p99. The checkpoints favor full-page compression,
and tmpfs removes most disk cost. Repeat under representative disk and CPU
pressure before inferring a production gain. Confirm a pre-change backup and
WAL-compatible images before deploying. See the
[Compose runbook](../../ops/compose-v2/README.md#database-resources-and-private-diagnostics).

Both Caddyfiles validated. In an isolated container a second Caddy instance
connected over TLS to the direct origin with each upstream protocol forced
in turn. HTTP/1.1 and HTTP/2 returned the expected private metrics denial
(404) in both versions. HTTP/3 timed out before and returned 404 after.
This checks local protocol support. Public UDP reachability, kernel tuning
and live Cloudflare behavior were outside the test. The Oracle origin still
publishes only loopback TCP and keeps both proxy trust boundaries.

## 1E. Rust release settings and connection handling

The pinned Axum 0.7.9 server leaves TCP_NODELAY unset by default. The API now
enables it on accepted sockets before graceful shutdown. A temporary guarded
test compared the default server with the new option on separate loopback
listeners. Both served the same small constant response over HTTP/1.1, using
one persistent peer per listener. A proxy-free reqwest client alternated
the order every round. Timing ran from dispatch through body completion
after 100 warmups per variant.

| Measure | Default | TCP_NODELAY |
| --- | ---: | ---: |
| Measured requests / errors | 2,000 / 0 | 2,000 / 0 |
| TCP connections | 1 | 1 |
| p50 / p95 / p99, µs | 91.92 / 101.42 / 109.96 | 91.92 / 100.96 / 109.04 |

The sub-microsecond p99 difference does not establish a latency improvement.
This isolates the socket option in the test profile. It does not measure
Caddy, WAN behavior, database work or release optimizations.

The workspace previously used Cargo release defaults. It now enables thin
LTO, one codegen unit, symbol stripping and abort on panic. The existing
Dockerfile builds all four binaries with this profile. The guard accepts
these manifest settings and disallows release CLI flags. No release binary
size, link memory, ARM64 throughput or release-mode p99 was measured.
The optional allocator remains unchanged because mimalloc was absent from
both the lockfile and the offline cache.

**Rollout risk.** A release panic can now terminate a whole API or worker
process, bypassing graceful shutdown. Validate restart, interrupted writes,
job recovery and private crash-dump handling with synthetic data before
rollout. An interrupted write may have committed. Reconcile its outcome
before retrying. Test-profile success does not exercise abort semantics.

## Verification and gaps

Counts refer to tests. The Rust column covers the specified focused suites.
Full workspace and release-mode tests remain outside this run.

| Slice | Frontend Vitest | Focused Rust | Ops pytest | Compose profiles |
| --- | ---: | --- | ---: | --- |
| 1A | 5,050 plus marker follow-up | Pass | 831 | Pass |
| 1B | 5,070 | Pass | 831 | Pass |
| 1C | 5,075 | Pass | 831 | Pass |
| 1D | 5,075 | Pass | 835 | Pass |
| 1E | 5,075 | Pass | 835 | Pass |

- Each slice ran frontend lint, Vitest, generated API consistency, two proxy
  privacy tests and `npm run perf:ci` (production build and bundle budgets).
  Lint retained 69 warnings with zero errors. The additional duplicate-marker
  regression passed in the five-case injection suite and subsequent full runs.
  A 1B preview test failed under concurrent load, then passed in isolation
  and on the full rerun. A React Doctor build-script lookup warning was fixed
  by reusing the existing asset set. The follow-up scan reported zero diagnostics.
- Rust formatting and `./test-dev --plan` ran for every slice. On 1A–1D
  the selector found no Rust changes. For 1E the manifest selected the entire
  workspace. Each slice ran the following focused tests through the existing
  shared target, with the approved 70 GiB minimum only for isolated template
  preparation and tests. The ordinary 80 GiB policy is unchanged.

```bash
python3 scripts/test-rust.py --target-dir "$(git config --get hms.cargoTarget)" \
  --min-free-gib 70 -- -p hms-access -p hms-api --lib --bin hms-api \
  --test auth_contract --test patients_contract --test ward_contract
```

- The final focused run reported 123 passes (29 access, 45 API library,
  29 auth, 17 patients and 3 ward) and compiled the API binary test target.
  Locked offline metadata resolved all nine workspace members. An additional
  guard process-timeout test failed during concurrent checks. The complete
  32-test guard suite passed on rerun after the frontend checks finished.
- Compose validation used the base example and a freshly generated synthetic
  env file for the merged Oracle models with and without the tunnel profile.
  The named free-testing example file does not exist. The first ops run used
  a restrictive umask that broke permission fixtures. With the normal test
  umask, 827 passed plus four opt-in live proxy cases verified separately.
  Subsequent full runs included the live proxy tests with
  `HMS_RUN_PROXY_RUNTIME_TESTS=1`. The four new 1D cases check PostgreSQL
  flags, privacy, overrides, memory, Caddy protocols and exposure.
- The session's execution policy rejected the required escalated macOS
  browser wrapper. The CLI Playwright suite and CDP network/CPU controls
  remain unverified. The connected-browser probes covered the public UI only.
  No seeded account was configured for the authenticated browser run.
- No patient response, session material, query string or navigation URL
  was added to the worker cache. Only canonical public resources qualify.
  API authorization, conditional responses, session invalidation, metrics
  labels and proxy trust are unchanged. No clinical cache or release
  deployment is part of these measurements.
