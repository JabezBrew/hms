# Django and Rust laboratory order trial

The [hospital-wide performance comparison](system-results/README.md) extends this trial
to clinical and administrative reads, verified writes, concurrent traffic and background services.

This trial runs an authenticated lab-order list and a clinical cancellation against
the two existing HMS implementations. Both APIs run on the same Apple Silicon Docker
host with two vCPUs and 1 GiB of memory each. Each backend has its own disposable
PostgreSQL 15.15 database with an eight-connection ceiling. The Rust pool uses up to
four connections. Gunicorn uses two workers with two threads each. A shared loopback
proxy fronts both servers. The load generator runs on the host.

## Paired reads

Each cell is the median of three rounds of 500 reads. Scheduled p99 includes time
waiting for a client connection after the scheduled arrival. Goodput counts only
correct responses and includes the time needed to drain the queue.

| Offered reads/s | Backend | Correct reads/s | Scheduled p99 | HTTP p99 | API CPU per read | SQL calls per read |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 60 | Django | 59.91 | 70.1 ms | 65.4 ms | 12.64 ms | 10 |
| 60 | Rust | 60.04 | 12.7 ms | 6.0 ms | 0.96 ms | 3 |
| 150 | Django | 115.43 | 997.1 ms | 182.6 ms | 13.65 ms | 10 |
| 150 | Rust | 150.06 | 6.4 ms | 4.0 ms | 0.57 ms | 3 |

All 6,000 scheduled reads returned the expected 20 IDs in order. Each backend
returned 401 for an anonymous list request, omitted the foreign order while paging
through all 400 local orders and returned 404 for a direct read of the foreign order.
The timed reads alternated between the first two warm pages. Each returned about
12 KiB. The two APIs expose different fields, authorization paths and pagination.

On fresh data, both APIs returned 401 on anonymous cancellation and 404 for
cancelling a foreign order. Removing the doctor's care-team assignment in Django
and the clinician's demographics visibility in Rust caused both same-facility
detail reads and cancellations to fail after restart. Django returned 404 and
Rust returned 403. All 401 orders remained in their original state in each
database. These checks exercised each backend's own patient access model.

At 150 offered reads/s, PostgreSQL reported 4.49 ms of statement execution per
Django read and 1.13 ms per Rust read. SQL call counts include transaction control.
The median sampled peak API-container memory was 275.9 MiB for Django and 6.3 MiB
for Rust. This uses cgroup `memory.current` and excludes the database, proxy and
Redis. Rust had spare capacity at this rate. Django accumulated a queue even though
every read eventually succeeded.

In a fresh run, the driver scheduled arrivals for eight seconds at each step.
Passing required every response to match, goodput of at least 95% of offered load,
and scheduled p99 below the [300 ms laboratory budget](../k6-rust-v2-realistic.js).

| Backend | Highest passing step | Goodput / p99 there | First missed step | Goodput / p99 there |
| --- | ---: | --- | ---: | --- |
| Django | 110/s | 109.4/s · 93.8 ms | 125/s | 113.4/s · 821 ms |
| Rust | 2,200/s | 2,198/s · 11.3 ms | 3,200/s | 2,520/s · 2,139 ms |

These are observations for one warm route on this host, including the client,
proxy and database. Each step was tried once. Deployment traffic, concurrent
writes, larger patient populations and other clinical workflows can change both
thresholds. The hospital's peak traffic and production hardware were unspecified.

## Cancellation and restart

The trial discarded the first reply for an authorized cancellation, inspected
PostgreSQL, retried immediately, restarted the API container and retried again.
Django ran its Celery audit worker during this check. The first request succeeded
on each backend. The cancellation reason and timestamp survived both retries.

| Backend | First / retry / after restart | Durable cancellation audit events attributable to the actor and facility |
| --- | --- | ---: |
| Django | 200 / 400 / 400 | 1 |
| Rust | 200 / 200 / 200 | 0 |

Rust preserved the cancelling user on the order. Repeating the request changed the
order's general update timestamp. Django made the cancellation auditable, but a
caller that lost the initial reply received a rejection on both retries. Neither
implementation satisfied the trial's combined replay and audit requirement. A
second run on fresh data reproduced both outcomes. It also verified the returned
order ID and cancelled status on both successful Rust retries.

Django's cancellation handler also formats the order number, staff name and
free-text reason into an application log message. This source observation is
separate from the durable audit check. Application log output was disabled in the
trial. [Django cancellation handler](../../../backend/apps/laboratory/views.py)

## Agent exercise

Two agents made the same two reversible schema changes in disposable copies of
each backend. They switched stacks after the first change. One change rejected
blank catalog names. The other enforced per-facility uniqueness for catalog codes
after trimming spaces and folding case. The Django agent used migration operations
and the Rust-backend agent used its PostgreSQL migration format. The release image
embeds its migrations, so the runner applied the proposed Rust SQL directly inside
a database transaction. Django used its migration executor.

| Change | Django, dispatch to reviewed and passing | Rust backend, dispatch to reviewed and passing |
| --- | ---: | ---: |
| Reject blank catalog names | 31.62 s | 29.17 s |
| Enforce facility-scoped code uniqueness | 36.58 s | 26.76 s |

All four first submissions passed review and the frozen checks without revision.
For each backend, the checks covered 12 insert/update cases on names, 10 on codes,
application and rollback, plus the authenticated read and access controls after
each migration and each reversal. The figures include dispatch skew, coordinator
review and test startup. They measure these two small schema changes. The Rust
side used SQL, so these times do not measure Rust compilation or typing speed.
The [reviewed migrations](schema-submissions) and [test runner](schema_exercise.py)
are included for replay.

Two agents implemented the same page-limit parser in different languages, then
switched languages to implement the same order-transition rules. Each first
submission passed all 15 prewritten cases for its task, totaling 30 checks per
language. The table separates dispatch-to-file time from compile-and-test time.

| Task | Python submission | Rust submission | Python check | Rust compile and check |
| --- | ---: | ---: | ---: | ---: |
| Page limit | 18.06 s | 13.46 s | 0.020 s | 2.333 s |
| Order transition | 22.89 s | 18.14 s | 0.019 s | 0.794 s |

There was one submission per cell and dispatch order varied by a few seconds.
Neither task required a database migration, a framework integration or a code
review. The exercise cannot resolve a team productivity difference.

## Reproducing the measurements

Use the release image tagged `hms-prebuilt-rust:733d13fd07f6a2bf414b7bdebc13dd9df501f36c`
with its matching migrator. It predates the current Rust working tree. The Django
source used for this trial is the tracked `backend/` tree at
`58d48ed68c63db3b5fff2ec0c977d4a25afc62ba`. It ran on CPython 3.11.18,
Django 4.2.30 and Gunicorn 25.0.0. The Django source and trial files are mounted
read-only. Record image IDs and dependency versions when reproducing these results,
since Docker base tags can change.

Run from the repository root with local images for PostgreSQL 15 Alpine, Redis 7
Alpine and Caddy 2 Alpine. Build the dependency image using a directory containing
only the Python requirements. The guard checks free space on the checkout filesystem
every half second. Run the commands in sequence so the disposable networks do
not overlap. Each run requires a new output path.

```sh
trial_deps=$(mktemp -d)
cp backend/requirements.txt "$trial_deps/"
python3 -B tests/load/python-rust/floor.py 70 -- docker build \
  -f tests/load/python-rust/Dockerfile -t hms-python-rust-trial:deps-20261208 "$trial_deps"
python3 -B tests/load/python-rust/floor.py 70 -- python3 -B tests/load/python-rust/compare.py \
  --output "$trial_deps/paired.json"
python3 -B tests/load/python-rust/floor.py 70 -- python3 -B tests/load/python-rust/compare.py \
  --phase capacity --output "$trial_deps/capacity.json"
python3 -B tests/load/python-rust/floor.py 70 -- python3 -B tests/load/python-rust/compare.py \
  --phase access --output "$trial_deps/access.json"
python3 -B tests/load/python-rust/floor.py 70 -- python3 -B tests/load/python-rust/schema_exercise.py \
  --submissions tests/load/python-rust/schema-submissions --output "$trial_deps/schema.json"
```

Each run generates temporary credentials and uses only synthetic patients. The runs
remove their Compose containers, networks and volumes and verify the cleanup.
The lowest observed free space across the paired run, capacity run, schema
exercise and access run was 75.91 GiB with the 70 GiB floor. The trial used a
prebuilt Rust release and required no Cargo build or change to the Cargo guard.
The raw aggregate evidence is in [2026-12-08.json](2026-12-08.json).
