# Go and Rust on the HMS lab-orders list

This local experiment compares the unfiltered, authenticated `GET /api/v2/laboratory/orders` with page size 20. The three implementations share HMS login, network policy, session extraction, and list authorization. Only the benchmark example exposes the worker option.

| Implementation | Path after Rust authorization |
| --- | --- |
| Direct Rust | The production Rust lab-orders handler, service, and SQLx repository |
| Rust worker | A private Unix socket to a separate Rust process using SQLx and the production row decoder |
| Go worker | The same socket protocol to a separate Go process using pgx and Go JSON projection |

The two workers read the same first-page and cursor SQL. The exporter runs the normal Rust query builder in an isolated PostgreSQL session and retrieves its prepared statements. The gateway supplies the authorized facility and viewer. Both workers have a separate local database login with SELECT on the six tables used by the query. Only the HTTP process receives the HMS signing secret.

## December 7, 2026 results

All 16,200 timed requests returned the expected response. Each arm completed 900 requests at each rate in each of three rounds. The table reports the median of the three per-round p99s. The memory and CPU columns are the median sampled peak application RSS and median application CPU per request at 150 requests/s.

| Implementation | p99 at 60 requests/s | p99 at 150 requests/s | App RSS | App CPU per request |
| --- | ---: | ---: | ---: | ---: |
| Direct Rust | 12.82 ms | 11.28 ms | 37.3 MiB | 2.29 ms |
| Rust gateway + Rust worker | 18.56 ms | 19.94 ms | 53.0 MiB | 2.77 ms |
| Rust gateway + Go worker | 15.95 ms | 8.25 ms | 57.4 MiB | 2.12 ms |

At 60 requests/s the Go arm's individual round p99s ranged from 15.34 to 40.62 ms. At 150 requests/s they ranged from 7.78 to 8.62 ms. Including time waiting for a scheduled request to dispatch, median-round p99 at the higher load was 18.41 ms for direct Rust, 60.02 ms for the Rust worker path, and 12.22 ms for the Go worker path. All arms sustained the offered rates. These samples measure two operating points on one machine.

The host was Apple Silicon running macOS 26.6.2, with PostgreSQL 15.15 in Docker. The Rust example used rustc 1.95.0 and the HMS-approved unoptimized development profile without debug symbols or incremental compilation. The Go worker used Go 1.27.1 with its normal optimizations. Each worker had four database connections. Tokio used two runtime threads and Go used `GOMAXPROCS=2`. A release-optimized Rust versus Go comparison on the target Linux host would require a separate run.

| Build observation on this Mac | Result |
| --- | ---: |
| Go cold build with empty module and build caches, local dependency mirror | 10.51 s |
| Go rebuild after changing one error string | 0.43 s |
| Rust rebuild after changing one error string, including guard overhead | 6.14 s |
| Go sampled peak disk during cold build, including temporary objects | 368.44 MiB |
| Go retained build cache plus module cache after unit tests | 217.80 MiB |
| Additional space used in the existing Rust shared target for the example | 284.11 MiB |

The Rust cache was already warm and included the rest of HMS. A cold compilation of that workspace was outside this trial. The measured Mac executables were 14.77 MiB for the dedicated Go reader and 26.18 MiB for the Rust example containing the HTTP gateway, production auth, direct handler, SQL exporter, and optional Rust reader. These executables cover different functionality. A separate Linux ARM64 cross-build produced a 14.27 MiB Go worker. Its architecture was verified locally. Oracle runtime measurements remain open. The Rust warm-build probe restored the original source and verified that rebuilding reproduced the original executable. [Per-round measurements and build records](2026-12-07.json)

## Running the comparison

Use the checkpoint-28 working source containing viewer-aware laboratory verification and ordered lab-definition snapshots (database epoch 034). The measured working source includes unpublished checkpoint-28 changes on top of `4d7008ab7`. The exporter checks for the corresponding statement shape. The results file includes hashes for the measured source, executables, and exported SQL.

This requires a local Unix machine, Python 3.11+, the project's approved Cargo target, Go with the module dependencies available, the PostgreSQL client tools, and a local Docker engine with `postgres:15-alpine` already present. Start from the HMS repository root with `HMS_SHARED_TARGET` set to the absolute path of the existing shared target.

```sh
trial_dir=$(mktemp -d)
python3 scripts/cargo-budget.py --target-dir "$HMS_SHARED_TARGET" -- build -p hms-migrator
python3 scripts/cargo-budget.py --target-dir "$HMS_SHARED_TARGET" -- build -p hms-api --features lab-orders-trial --example lab_orders_trial
python3 -B tests/load/go-lab-orders/build_go.py --binary "$trial_dir/go-worker" --output "$trial_dir/go-build.json"
python3 -B tests/load/go-lab-orders/compare.py \
  --rust "$HMS_SHARED_TARGET/debug/examples/lab_orders_trial" \
  --migrator "$HMS_SHARED_TARGET/debug/hms-migrator" \
  --go "$trial_dir/go-worker" --rounds 3 --requests 900 --rate 60 --second-rate 150 \
  --output "$trial_dir/timing.json"
```

The runner creates a new randomly named Compose project, volume, local port, and synthetic database. It runs the HMS migrator and small performance seed. Each arm uses real password logins and checks unauthenticated access, insufficient permission, foreign-facility login, and an invalid cursor. All 400 visible order IDs, every JSON field, every cursor, and a viewer-owned pending result are checked before timing. A sentinel order from a second facility must stay outside the visible set.

Four HTTP clients alternate between the first and second pages, using persistent connections. Each arm starts in a fresh process per round, performs warmups, and runs at each offered rate. The run order rotates across the three rounds. Every timed response must match the reference. Results include HTTP latency, latency from the scheduled arrival, realized request rate, process CPU, and sampled process RSS. The Python load generator and PostgreSQL/Docker are outside the application memory and CPU figures. Summing RSS across processes can count shared pages more than once.

The trial stops its owned server and workers, drops the synthetic database, and removes its Compose resources. Build measurements use a private Go build cache and module directory. Set `GOPROXY` to an existing local module proxy to repeat the offline build. The resulting executable and aggregate JSON files are retained in the chosen output directory.
