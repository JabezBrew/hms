# HMS backend performance across hospital workflows

Rust had a lower median response time on **109 of 109 paired reads across 25 domains** and completed all 12 verified write workflows faster at the median. Both the mix of workflows and the size of the registry affected how much traffic each backend could serve. At 150 requests/s the Rust release served the full offered load at 8.8 ms p99. Django delivered 132.45 correct responses/s at 1.08 s p99. Both implementations stayed within the 200 ms budget on the lighter domain-balanced mix at that rate.

## Throughput and time at the 99th percentile

Each backend cell shows **correct responses per second / p99 including queueing**. Queueing starts at the intended arrival. Goodput includes time to drain the queue. The first six rows use the median of three eight-second rounds per backend and rate. The larger registry row uses one 60-second round per backend.

| Workload | Offered requests/s | Django | Rust |
| --- | --- | --- | --- |
| domain-balanced reads | 60 | 60.0 / 60.7 ms | 60.1 / 12.9 ms |
| domain-balanced reads | 150 | 149.0 / 129.3 ms | 150.0 / 8.5 ms |
| role-weighted reads | 60 | 60.0 / 76.5 ms | 60.1 / 12.0 ms |
| role-weighted reads | 150 | 132.45 / 1,077.3 ms | 150.1 / 8.8 ms |
| 90% reads / 10% writes | 60 | 60.0 / 179.5 ms | 60.1 / 11.1 ms |
| 90% reads / 10% writes | 150 | 148.4 / 187.5 ms | 150.0 / 7.8 ms |
| Larger registry, six reads | 150 | 95.7 / 33.77 s | 150.0 / 7.6 ms |

Across the short rounds both backends eventually answered every scheduled request correctly. For 90% reads and 10% writes at 150 requests/s, Django's individual p99 values spanned 108–1,368 ms. Rust's spanned 7.6–7.9 ms. Each backend committed all 504 acknowledged lab orders, referrals and invoices across the six mixed rounds. At 60 requests/s, both clinical-read results were within the 200 ms budget.

- The domain-balanced mix gave 18 domains equal weight. Empty lists and mismatched response envelopes were excluded from load generation. The role-weighted mix used the repository's synthetic traffic weights of 35% nursing, 25% doctors, 15% reception, 8% laboratory, 7% pharmacy, 7% billing and 3% administration. One authorized synthetic operator served each backend. The draws represent workflow frequencies, with no measurement of real staff traffic.
- The mixed read/write test used eight reads including Chronicle, ward board and inventory, and three writes. Each app ran its own worker. The API container's CPU measurement includes any worker sharing that container in this phase.
- The larger registry test added **10,000 patient identities and 10,000 linked orders to each database**, verified by a join. It exercised the patient registry, lab orders, Chronicle timeline, ward board, billing catalog and dispensing queue with equal weights. Both backends returned all 9,000 correct responses. After dispatch, HTTP p99 was 260 ms for Django and 6.1 ms for Rust. At 150 arrivals/s Django accumulated a client-side backlog and needed about 34 seconds after the arrival window to finish. Rust finished within the 60-second window. The scaled trial used one run per backend in a fixed order.
- In the separate clinical ramp, Django passed 100/s at 142 ms p99 and missed at 150/s. Rust passed 250/s at 5.0 ms and missed at 400/s with 208 ms. A step required every result to validate, at least 95% of the offered rate and p99 below 200 ms. The tested steps bracket capacity for this setup. Each step ran once.

## Where the difference comes from

At 150 offered clinical reads/s, Django used **13.93 ms of API CPU and 21.51 SQL calls per request**, versus **0.67 ms and 6.05 SQL calls** for Rust. With two vCPUs, 150 requests/s at Django's measured CPU demand requires about 2.1 CPU-seconds per second. That is consistent with the observed queue. The clinical mix also produced different queries and response payloads. These figures measure the cost of the two shipped implementations together with their frameworks, queries and data representations.

Of the 109 isolated reads, 22 returned the same nonzero page count. Across those reads, the median of the Django-to-Rust median-latency ratios was **14.8×**. Other cases included 21 pairs of empty lists and 12 lists with results on just one side. These cases are flagged individually in the [read measurements](workflow-reads.csv). A matching page size still permits different response fields and database work.

| Read | Page rows, Django / Rust | Django p50, ms | Rust p50, ms |
| --- | --- | --- | --- |
| Patient registry | 20 / 20 | 11.04 | 0.74 |
| Encounter list | 20 / 20 | 39.79 | 0.96 |
| Chronicle timeline | 20 / 20 | 36.48 | 1.69 |
| Admission queue | 13 / 13 | 59.66 | 0.99 |
| Discharge queue | 7 / 7 | 15.78 | 1.08 |
| Nursing vitals | 20 / 20 | 21.56 | 1.49 |
| Pharmacy dispensing queue | 4 / 4 | 15.61 | 1.68 |
| Lab order list | 20 / 20 | 26.45 | 1.82 |
| Invoices | 20 / 20 | 15.67 | 0.95 |
| Ward board | 5 / 8 | 16.00 | 0.78 |

Times are milliseconds at the median. The page column shows Django / Rust. Each arm made three rounds of 100 timed requests per read after warmup. The matched admissions and discharges used the larger registry fixture. In Django the discharge cases included the billing-clearance tasks required for the trial operator to see them. The dispensing queues held four pending supplies each. The native smoke seeders target 50 patients but produce different facility data, including unequal ward sizes. Chronicle and ward-board payloads also differ.

## Writes, real-time delivery and service startup

| Write | Django p50, ms | Rust p50, ms |
| --- | --- | --- |
| open outpatient encounter | 16.68 | 2.21 |
| create lab order | 21.58 | 1.94 |
| cancel lab order | 21.50 | 1.67 |
| create referral | 15.17 | 1.42 |
| record vital signs | 22.33 | 2.39 |
| add nursing task | 14.16 | 2.50 |
| issue one-line invoice | 26.52 | 1.66 |
| book appointment | 29.70 | 1.40 |

Each isolated write used three rounds of 40 committed requests per backend. The independent PostgreSQL check used returned IDs or a row-count/state-transition delta. Each implementation followed its native validation and side effects. Patient registration took 94.66 ms in Django and 1.63 ms in Rust. Django's registration also establishes outpatient care context, while Rust's timed call creates patient identity. The [write table](workflow-writes.csv) retains this difference.

- **Notification WebSocket**. Across 120 authenticated connections per backend, median time to the first frame was 3.56 ms in Django and 1.93 ms in Rust. Django had the lower p99 at 5.23 ms against 6.13 ms. The Rust release sends an initial delta and closes this channel. Django Channels keeps the subscription open. Long-lived fan-out remains unmeasured.
- **Background work**. Both native workers produced durable results. A Rust dashboard projection took 15.76 seconds in one observation with a 30-second poll interval. A Django Celery audit append took 7.04 ms at the median of 12 jobs, with 3.85 seconds at p95. Their job contents and completion instruments differ, so those timings cannot establish a faster worker.
- **Startup**. A container restart through the first authenticated successful response took a median 2.51 seconds for Django and 1.67 seconds for Rust over three restarts each. Applying each implementation's migration history to an empty database took 51.08 seconds for Django and 0.57 seconds for Rust in one run each. This includes the migration program's startup and each product's own history.

## Coverage and scope

| Backend | HTTP operations inventoried | Unique operations with paired timings | Additional individually timed operations | Remaining operations |
| --- | --- | --- | --- | --- |
| Django | 1,110 | 120 | 37 | 953 |
| Rust | 524 | 120 | 19 | 385 |

The final column includes untimed operations and unsuccessful preflights. Multiple scenarios can exercise the same route. Individual-backend timings have no established counterpart in this trial. The [HTTP inventory](http-coverage.csv) labels each pinned operation. The [domain table](domain-summary.csv) gives the range and median of measured read-latency ratios for each domain, giving each profiled read equal weight. The [checkout delta](rust-checkout-delta.csv) lists 25 additional operations in the working Rust OpenAPI at report time, primarily inventory and laboratory administration. The checkout had 549 operations. The tested Rust release had 524.

Measured domains include Admissions, Audit, Billing, Chronicle, Clinical, Dashboard, Discharge, Encounters, Insurance, Inventory, Laboratory, Notifications, Nursing, Organization, Patients, Pharmacy, Referrals, Scheduling, Search, Session, Staff, System, Triage, Visits, Ward. Additional single-backend reads include selected operations dashboards, patient chart configuration and analytics. External FHIR, email, payment networks, AI inference, sustained realtime delivery, browser rendering, busy multi-facility operation and most administrative mutations have no paired end-to-end measurements. Security equivalence was outside the performance trial.

Both APIs ran on the same Apple Silicon Docker host behind the same loopback Caddy proxy, with two vCPUs, 1 GiB per API and separate PostgreSQL 15.15 databases on a disposable RAM-backed volume. Each database had a ceiling of eight client connections. The Rust API pool used four. Django used Gunicorn with two workers and two threads per worker. Protected reads went through bearer authentication and facility access checks. Django's per-user rate quota was raised to one million requests per hour for the single-operator experiment. Application log output was suppressed in both arms. The host ran one backend's load at a time with twelve client threads for open-loop traffic. SQL-call counts include transaction control.

Rust used release `733d13fd07f6a2bf414b7bdebc13dd9df501f36c`. Django used tracked source tree `58d48ed68c63db3b5fff2ec0c977d4a25afc62ba`, CPython 3.11.18 and Django 4.2.30. All five phases completed resource cleanup with the 70 GiB free-space floor active. The lowest reported sample from those five phases was 75.60 GiB.

## Reproduction

From the repository root, prepare the local images using the [dependency-image instructions](../README.md#reproducing-the-measurements). The host Python needs `cbor2`, `cryptography` and `websocket-client`. The measurements used versions 5.8.0, 46.0.5 and 1.9.0 respectively. Use a fresh directory and run the phases sequentially. Each phase provisions a disposable hospital.

```sh
out=$(mktemp -d)
bench=tests/load/python-rust
py=backend/.venv/bin/python
python3 "$bench/floor.py" 70 -- "$py" -B "$bench/system_benchmark.py" --phase reads --output "$out/reads.json"
python3 "$bench/floor.py" 70 -- "$py" -B "$bench/system_extended.py" --section load surfaces --output "$out/load.json"
python3 "$bench/floor.py" 70 -- "$py" -B "$bench/system_extended.py" --section writes workers realtime --output "$out/actions.json"
python3 "$bench/floor.py" 70 -- "$py" -B "$bench/system_traffic.py" --output "$out/traffic.json"
python3 "$bench/floor.py" 70 -- "$py" -B "$bench/system_scale.py" --output "$out/scale.json"
"$py" -B "$bench/system_report.py" "$out" "$out/report"
```

[Per-round measurements](measurements.json) · [Mixed traffic with CPU and SQL](mixed-load.csv) · [Individual reads](workflow-reads.csv) · [Verified writes](workflow-writes.csv) · [Operation inventory](http-coverage.csv)
