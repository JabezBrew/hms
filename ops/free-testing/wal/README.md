# PostgreSQL WAL comparison and recovery drill

Use a quiet local Linux Docker engine with cgroup v2, a Unix socket and
`postgres:16-alpine` already available. Each command uses a new networkless
container and an anonymous disk-backed database volume. It publishes no
ports and takes no existing data or private env file. Only latency logs
use tmpfs. Allow space for the fixture, indexes and WAL. The runner stops
its container and verifies removal of the container and anonymous volume.
Check the exit code even if output appeared.

Run from the repository root.

```sh
python3 ops/free-testing/wal/benchmark.py --suite phase1
python3 ops/free-testing/wal/benchmark.py --suite writes
python3 ops/free-testing/wal/benchmark.py --suite replay
```

## Interpreting the comparison

The first two commands emit aggregate JSON lines per trial and summary.
Use `--rounds 8` or `--rounds 12` to repeat the four-round blocks. Each
block randomly assigns codecs to a balanced order. Each occupies each
slot once and follows each other codec once. The default order seed is
20261216. Change it with `--seed`. Each round uses the same pgbench seed
across codecs, starting at 41 for the first measured batch and 1041 for
the second. The fixture is rebuilt and warmed with 200 transactions
before a checkpoint for each codec. Each client has one worker thread.

* `phase1` runs [pgbench](https://www.postgresql.org/docs/16/pgbench.html)
  scale 1 simple updates with two clients and 2,000 transactions per batch.
* `writes` runs four clients and 12,000 transactions per batch. Each transaction
  updates an indexed synthetic appointment and appends an audit row atomically.
  The fixture starts with 140,000 appointments and 60,000 audit rows. It
  approximates database writes and excludes API work and clinical logic.

Both use the Oracle defaults of 1.25 CPUs, 3328 MiB memory, 512 MB shared
buffers and I/O timing enabled. Checksums, synchronous commits, full-page
writes and fsync remain on. The codec applies to the client sessions.
The WAL insert-position delta and image count cover the whole instance.
CPU measurements include PostgreSQL, pgbench and container process overhead.
The second batch follows the first with no scheduled checkpoint. It can
still generate full-page images. The runner checks observed transaction
counts, committed rows, failed transactions and checkpoint stability.
Throughput is the median of trial rates. The p99 uses pooled nearest ranks.
These timings cannot establish clinical latency or production capacity.

## Local results on 16 December 2026

The initial comparison used PostgreSQL 16.15 on an ARM64 Mac with Docker
Desktop and other work running. Four rounds completed 448,000 measured
transactions with zero failures. The [Phase 1 trial](../../../docs/performance/2026-12-16-challenged-networks-phase-1.md)
also changed memory, timing and buffers and used tmpfs. Use the matched
zstd rows here as the baseline.

| Workload | Batch | Codec | Commits | WAL bytes | Median tx/s | p99 ms | CPU µs/tx |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Simple | After checkpoint | off | 8,000 | 48,511,624 | 2,561.84 | 2.327 | 435.2 |
| Simple | After checkpoint | pglz | 8,000 | 10,721,632 | 2,210.96 | 3.264 | 510.0 |
| Simple | After checkpoint | zstd | 8,000 | 7,293,768 | 2,255.58 | 3.249 | 486.6 |
| Simple | After checkpoint | lz4 | 8,000 | 11,492,000 | 2,621.40 | 2.925 | 417.2 |
| Simple | Follow-on | off | 8,000 | 13,629,752 | 2,091.41 | 3.351 | 496.9 |
| Simple | Follow-on | pglz | 8,000 | 3,602,648 | 2,229.32 | 6.597 | 493.9 |
| Simple | Follow-on | zstd | 8,000 | 2,977,472 | 2,511.40 | 2.673 | 434.1 |
| Simple | Follow-on | lz4 | 8,000 | 3,557,448 | 2,832.41 | 2.043 | 398.1 |
| Indexed | After checkpoint | off | 48,000 | 404,118,048 | 2,166.67 | 18.669 | 552.1 |
| Indexed | After checkpoint | pglz | 48,000 | 273,598,600 | 2,106.57 | 37.105 | 577.8 |
| Indexed | After checkpoint | zstd | 48,000 | 237,525,888 | 2,320.26 | 31.827 | 531.0 |
| Indexed | After checkpoint | lz4 | 48,000 | 270,781,912 | 2,726.97 | 28.684 | 471.6 |
| Indexed | Follow-on | off | 48,000 | 140,014,280 | 2,480.95 | 37.729 | 498.4 |
| Indexed | Follow-on | pglz | 48,000 | 139,099,088 | 2,655.22 | 34.633 | 482.6 |
| Indexed | Follow-on | zstd | 48,000 | 139,209,120 | 2,309.63 | 27.951 | 545.7 |
| Indexed | Follow-on | lz4 | 48,000 | 139,083,472 | 2,710.25 | 31.294 | 479.4 |

**Keep zstd by default.** LZ4 produced 57.6% more WAL on the simple
post-checkpoint batch and 14.0% more on indexed writes. It still reduced
WAL by 76.3% and 33.0% respectively compared with compression disabled.
Indexed post-checkpoint throughput rose 17.5% and pooled p99 fell 9.9%.
Paired throughput changes ranged from −23.2% to +36.5%. The indexed
follow-on batch produced few images and similar WAL totals, yet median
throughput rose 17.3% and pooled p99 worsened 12.0%. The timing variation
makes it unsafe to attribute all of the change to the codec. Repeat under
representative load before using the [Oracle override](../README.md#database-and-optional-linux-tuning).

## Recovery drill

The replay command forces immediate shutdown of its own disposable
[PostgreSQL process](https://www.postgresql.org/docs/16/app-pg-ctl.html)
twice. Before each stop it updates different halves of a 4,000-row table
using each codec. It counts the compressed full-page images with
[pg_walinspect](https://www.postgresql.org/docs/16/pgwalinspect.html)
without materializing block data. Each restart checks durable settings,
committed revisions, key counts and payload integrity. The drill ends with
a clean stop and an offline checksum check.

The first recovery used LZ4 after 59 zstd and 53 LZ4 images. The rollback
used zstd after 56 zstd and 55 LZ4 images. Both recovered all 4,000 rows.
The offline checksum check passed and the fixture was removed.
This exercises one local image. It cannot establish that a pinned host
or backup image supports both formats or that an off-host restore works.
