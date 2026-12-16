# Challenged-network performance checks, Phase 3

Measurements taken on 16 December 2026 on an ARM64 Mac with Docker Desktop.
The starting commit is `f89fc28b4`. All fixtures used synthetic data.
Results here describe local workflows. Only the first comparison measures
live socket delivery from PostgreSQL. The frontend checks use mounted React hooks
with controlled adapters in jsdom and a connected browser. They exclude
production load, WAN variability and real-device paint time.

## 3A. Committed updates over WebSockets

In `bf4303acf`, compare the retained three-second sampler against the
verified direct listener in the same implementation. Two concurrent
loopback clients used the browser WebSocket subprotocol against the real
Rust API and isolated PostgreSQL. After connection and a 500 ms settling
period, count revision queries during 6.5 seconds of idle time. Exclude
one warm-up pair. For each stream, time ten commits staggered across the
three-second cycle, from commit return through frame receipt. With ten
observations, nearest-rank p95 and p99 both equal the maximum.

| Stream | Mean ms before → after | Median ms | p95 and p99 ms | Under 50 ms | Idle revision queries |
| --- | ---: | ---: | ---: | ---: | ---: |
| Notifications | 1,493.97 → 14.52 | 1,485.72 → 14.14 | 2,843.83 → 19.57 | 0 → 10 | 2 → 0 |
| Dashboard | 1,491.84 → 11.87 | 1,483.17 → 11.30 | 2,839.18 → 15.45 | 0 → 10 | 2 → 0 |

Both modes performed 20 active revision reads and sent 8,350 bytes of
message bodies across the two channels. No delivery errors occurred.
Authorization reads continue on delivery and at 15-second heartbeats.
These times exclude UI rendering. Ward and laboratory tests check
correctness separately. The comparison does not measure their latency.

One listener wakes bounded, authorized projections. Its database channel
contains only facility-level metadata. Missing or failed direct connections
use the sampler. Detection of a silent failure depends on TCP. The ward
digest covers the next 100 open tasks per service ward. Later tasks and
changes caused solely by time still need an HTTP refresh.

**Release prerequisite.** Migration `202612160078` introduces a schema
fence. Follow the [migration instructions](../../backend-rs/migrations/README.md)
and [deployment checks](../../ops/free-testing/PREBUILT_RELEASES.md)
for a coordinated rollout with a recoverable backup. Do not restart an
epoch 077 runtime on the upgraded schema. Configure only a direct
PostgreSQL listener connection, never a transaction-pooling endpoint.

## 3B. Authorized cache updates

The frontend before this change was identical to the Phase 2 baseline.
Each arm mounted real query observers and handlers, simulated the socket,
adapter responses and clock, synchronized once, then sent one update per
category. Counts exclude initial data loads and scheduled polling.

| Update | Exact follow-up reads | Incomplete follow-up reads |
| --- | ---: | ---: |
| Ward task with open drawer | 1 → 0 | 1 → 2 |
| Ward queue | 1 → 0 | 1 → 1 |
| Dashboard freshness | 1 → 0 | 1 → 1 |
| Lab summary with open detail | 2 → 1 | 2 → 2 |
| **All four** | **5 → 1** | **5 → 6** |

Exact events reduced query invalidation calls from three to one. Incomplete
events increased them from three to four. A lab status cannot establish
specimen or result details, so the open detail still refreshes. An incomplete
ward event now refreshes both board and open drawer. Dashboard totals and
handover times retain their original HTTP timestamps. The opt-in ward stream
also performs a bounded, actor-authorized snapshot read per socket when
the revision changes. The table counts client reads. SQL costs are separate.
See the [patch policy](realtime-delta-optimistic-ui-policy.md).

## 3C. Intent and clinical navigation

Mounted the directory, navigated through React Router and timed the first
committed observation of a currently authorized Chronicle record. The probe
used a synthetic doctor, warm route modules, a new QueryClient and target
per trial, the V2 adapter and a simulated 21,088-byte response in ten chunks.
Each cell gives the median and nearest-rank p95 in milliseconds across
ten trials while other suites ran. At this sample size p95 and p99 both
equal the maximum. This measures the record hook, excluding
page paint, route download and time spent hovering before the click.

| Headers + body | Intent | Before median / p95 | After median / p95 |
| --- | --- | ---: | ---: |
| 70 + 180 ms | Immediate click | 260.1 / 265.9 | 258.6 / 265.4 |
| 70 + 180 ms | 20 ms hover | 259.9 / 266.1 | 260.2 / 267.2 |
| 70 + 180 ms | 95 ms hover | 260.1 / 265.2 | 260.1 / 273.1 |
| 70 + 180 ms | 195 ms hover | 260.1 / 265.8 | 260.2 / 273.4 |
| 70 + 180 ms | 410 ms hover | 258.4 / 267.9 | 79.2 / 91.9 |
| 70 + 180 ms | 410 ms focus then Enter | 259.5 / 266.1 | 77.8 / 140.9 |
| 35 + 60 ms | Immediate click | 104.3 / 120.1 | 105.4 / 115.1 |
| 35 + 60 ms | 410 ms hover | 104.6 / 108.8 | 43.1 / 45.2 |
| 35 + 60 ms | 410 ms focus then Enter | 103.4 / 108.4 | 42.9 / 50.6 |

The first six series used 60 → 100 GET dispatches. Of the 40 speculative
requests, 20 were aborted and 20 enabled a conditional 304 on mount.
Simulated body bytes rose from 1,265,280 to 1,324,322 (+4.7%), including
59,042 bytes from canceled streams. Each of the 60 navigations performed a
fresh mounted read. The 50 ms target requires a sufficiently short round trip
even after a complete warm-up. Three separate abandoned hovers at 120 ms
aborted all three reads before any body bytes arrived. A server can still
incur work before cancellation.

Brief focus, Save Data, 2G and revocation during the dwell produced no
speculation. All three revocations during a read aborted it, and all three
denials after warm-up withheld the record. The 65 ms dwell and two-request
cap apply to explicit eligible links, including queues and ward records.
Drawer and multipage workflows remain on demand. The shared transport key
never confers the separate observation proof that a mounted reader needs.

Across three matched page changes in the directory, triage and Ward Board,
the previous authorized page remained visible in 1/3 → 3/3 cases.
Blank transitions fell from two to zero, with six adapter reads in both
arms. Previous rows are marked as updating and cannot be acted on.
Unrelated scopes, incompatible filters and denials cannot reuse the page.

### Connected browser check

The connected in-app browser ran both the 3B and 3C sources with the real
directory and record hook, warm modules, synthetic input, simulated response
headers and a streamed body. Each of four runs passed 49 trials, 196 total.
The following times cover the same post-click record boundary as the
jsdom test. They exclude chart paint. No live server was contacted.

| Headers + body | Action | Before median / p95 ms | After median / p95 ms |
| --- | --- | ---: | ---: |
| 70 + 180 ms | Immediate | 257.8 / 258.8 | 258.0 / 259.5 |
| 70 + 180 ms | 95 ms hover | 258.7 / 259.0 | 258.2 / 260.0 |
| 70 + 180 ms | 410 ms hover | 258.4 / 260.2 | 78.2 / 79.1 |
| 70 + 180 ms | 410 ms focus | 258.1 / 260.1 | 78.0 / 78.9 |
| 35 + 60 ms | Immediate | 104.6 / 105.8 | 104.8 / 106.2 |
| 35 + 60 ms | 95 ms hover | 105.3 / 106.1 | 105.4 / 105.7 |
| 35 + 60 ms | 410 ms hover | 105.5 / 106.1 | 45.0 / 45.4 |
| 35 + 60 ms | 410 ms focus | 105.3 / 106.3 | 45.3 / 45.7 |

In each profile the 40 timed cases used 40 → 70 requests with 10 aborted
warm-ups, 20 mounted 304s and 843,520 body bytes in either arm. Each profile
also tested three early exits, three exits after dispatch and three denials.
All denied records stayed hidden. On the faster link, the three 120 ms
departures canceled after 21,087 simulated bytes had already arrived.

## 3D. Catalog previews

Compared with 3C using mounted query hooks, a fresh client and transport,
a serialized test adapter and a 400 ms controlled response. Each preview
was measured on 20 reloads. Correct previews by 80 ms rose from 0/60 to
60/60. Only loading dimensions and the deployment profile label can appear
early. The independent authorized request still supplies clinical choices.

| Observation | Before median / p95 ms | After median / p95 ms |
| --- | ---: | ---: |
| Matching ward placeholder count | 424.00 / 439.37 | 11.16 / 26.77 |
| Matching template placeholder count | 425.67 / 439.37 | 11.16 / 26.77 |
| Profile label | 421.82 / 428.08 | 22.01 / 46.46 |
| Actionable ward rows | 424.00 / 439.37 | 423.89 / 449.25 |
| Actionable template choices | 425.67 / 439.37 | 424.25 / 449.25 |
| Live facility code | 421.82 / 428.08 | 427.96 / 449.17 |

Both arms made 100 requests. Early clinical actions and early facility codes
remained zero. The three test records used 0 → 1,791 serialized bytes.
Reloads produced no 304s because validators stay in RAM. Separate remounts
in the same transport produced three conditional matches in each arm.
Scheduling services still use full responses. Stored hints do not authorize
selections or speed up live clinical actions.

The browser check used the production cache module on a fresh, isolated
origin with real IndexedDB. All eight approved variants across six groups
missed cold and matched after reload. All eight missed for a second owner.
Six unsafe writes, including UUID, MRN and unknown-label probes, produced
zero records. Clearing the eight test entries left zero records and eight
misses. This checks actual storage behavior separately from the synthetic
hook timings above.

## 3E. Network adaptation and rendering

A mounted Ward Board query exercised the generated client and V2 transport
against synthetic responses. Exclude the initial read and count dispatches
during ten minutes of foreground time. Use the same client behavior and
timer simulation for 3D and 3E.

| Link and view | Polls before | Polls after | After interval |
| --- | ---: | ---: | ---: |
| 4G, routine | 20 | 20 | 30 s |
| 3G, routine | 20 | 10 | 60 s |
| 2G, routine | 20 | 5 | 120 s |
| 2G, urgent | 20 | 20 | 30 s |
| 4G with 850 ms response headers, routine | 19 | 4 | 120 s |

Routine polling also adapts on dashboards and open referral previews.
Speculation requires a fast connection. Browser hints and one in-memory
moving average of request-to-headers times influence performance only.
That time includes server processing. Network policy remains authoritative.
The delayed-response case returned to the 30-second interval after five
fast manual reads. On 2G and 3G the chart mounted at 600 ms instead of
immediately. The numeric table stayed mounted. When initially offline,
the chart waited for reconnection. Already visible charts stay in place.

### Bounded rendering

These initial mount counts use synthetic lists and jsdom with modeled
viewports. They measure DOM work and exclude latency, device CPU and frame
rate. The Ward Board comparison uses the merged 3D and 3E sources.
Component-specific probes compared their previous implementations with
the corresponding slice changes.

| View | Available | Before | After |
| --- | ---: | ---: | ---: |
| Ward Board, 480 px viewport | 50 | 50 | 11 |
| Ward Board, default page | 25 | 25 | 25 |
| Chronicle timeline, 720 px viewport | 120 | 120 | 11 |
| Other visit headings | 49 | 49 | 20 |
| Lab collected cards | 80 | 80 | 10 |
| Lab verification groups | 80 | 80 | 10 |
| Orders table | 80 | 18 | 18 |
| Pharmacy, one group per patient | 96 | 96 | 6 |
| Pharmacy, one patient | 96 | 96 | 24 |
| Pharmacy, flat | 96 | 96 | 9 |
| Inventory | 96 | 18 | 18 |
| My Patients | 50 | 18 | 18 |

Ward Board descendants fell from 1,724 to 400. Both ends of the page
remained selectable. Chronicle descendants fell from 3,003 to 279.
Revealing the remaining visit headings added no requests. The bounded
picker keeps open panels and keyboard focus. Patient Directory pages
already cap at 25. Screen-only containment leaves print behavior separate.

In the connected browser a synthetic toolbar, template picker and real
timeline showed no horizontal overflow or overlapping entries at 360,
768 and 1,264 px. The first render mounted 6, 7 and 7 of 120 entries
respectively. An expanded note survived scrolling to the middle, the last
entry and back. The 40-entry control rendered all 40. The check exposed
a facility contrast problem and an indicator wrap at 768 px. Both were
corrected and visually verified. The header showed offline and recovered
states with simulated network changes.

### Search dispatches

- Paging twice then searching in the directory and Ward Board went from
  eight requests to six. Both inputs kept focus and canceled superseded
  search requests. The old term no longer triggers a first-page reload.
- A page-two lab search went from two list dispatches to one. New search
  text stays out of route history, so returning no longer restores it.
- Five global-search keystrokes at 160 ms intervals went from four remote
  searches to one. A paste and replacement 120 ms apart went from two
  to one. Local commands still update immediately.
- My Patients filters locally after 250 ms, with one context request in
  either version. Inventory and pharmacy tests cover cancellation and
  selection integrity. Active server-bound searches in the reviewed
  worklists use a 200–300 ms debounce and propagate cancellation.

## Verification and boundaries

Each row counts tests once. Bundle columns show the production entry
and its module preloads in KiB. Limits are 175 gzip and 150 Brotli.

| Slice | Commit | Vitest | Guarded Rust | Ops | Gzip | Brotli |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 3A | `bf4303acf` | 5,141 | 398 + 1 comparison | 913 | 170.41 | 146.37 |
| 3B | `ce1267c8f` | 5,197 | 537 | 914 | 170.43 | 146.44 |
| 3C | `6d06637d1` | 5,274 | 147 | 914 | 170.73 | 146.69 |
| 3D | `d7bc8e2b9` | 5,330 | 147 | 914 | 170.79 | 146.70 |
| 3E | `074b90299` | 5,404 | 147 | 914 | 171.49 | 147.32 |

Each slice ran frontend lint, Vitest, API generation consistency, proxy
privacy, the production build and bundle budgets. All production builds
passed. Initial transfer grew 1.08 KiB gzip and 0.95 KiB Brotli. Lint
reported 69 warnings and no errors per slice. The last React Doctor diff
reported four complexity warnings and one asynchronous update warning.
The catalog effect checks disposal and current ownership after awaiting
storage, before publishing. React Doctor reported no errors.

The first 3C suite failed one clinical note preview test. Its file passed
all 22 tests in isolation and the unchanged full rerun passed all 5,274.
The first failure did not reproduce. Some suites emitted React test
warnings, including updates outside `act`. Neither assertions nor timeouts
were relaxed. After the tablet fix the layout and timeline tests were
rechecked, along with the full suite. The integrated 3E code also passed
the 3B patch scenarios and both 3C navigation profiles again.

Backend verification used Rust formatting, `./test-dev --plan` and the
specification's focused alternative with the existing shared target.
There were no HTTP schema changes. The WebSocket extension is opt-in.
The common selection was equivalent to the following isolated run.

```bash
python3 scripts/test-rust.py --target-dir "$(git config --get hms.cargoTarget)" \
  --min-free-gib 70 -- -p hms-access -p hms-api --lib --bin hms-api \
  --test auth_contract --test patients_contract --test ward_contract \
  --test foundation_contract --no-fail-fast
```

3A added operations, runtime schema, database, migrator, compatibility,
notification, migration and provisioning tests. The comparison ran as a
temporary isolated integration test. 3B added operations, database,
clinical repository, notification and ward tests. The 70 GiB exception
was confined to isolated tests and template setup. The ordinary 80 GiB
guard was unchanged. The full Rust workspace release run remains outside
this focused verification.

All slices validated base Compose, merged Oracle and tunnel configurations
and the complete ops test suite with live local proxy tests enabled.
The repository lacks `ops/free-testing/.env.example`, so the Oracle checks
used generated private synthetic settings. No secrets are included in
this report. No API responses entered the service worker or a persistent
clinical cache. The metrics introduce no new request or patient labels.
Browser checks used the connected in-app browser and synthetic local fixtures.
The escalated macOS shell browser route was unavailable. No automated CLI
browser, real low-end device or staging load result is claimed.

No deployment was performed. The
[Phase 2 doctor query-budget failures](2026-12-16-challenged-networks-phase-2.md#doctor-smoke-comparison)
remain separate and unresolved. These comparisons do not establish production
p99, live role coverage or deployment readiness.
