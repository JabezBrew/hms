# tests/load/scripts

Status: active
Owner: Performance Engineering
Last reviewed: 2026-12-16
Scope: Rust V2 load-test reporting and regression scripts.

Start with the [medium CI instructions](../README.md#medium-scale-ci).
Run `node --test tests/load/scripts/*.test.mjs` from the repository root for
the script tests alone.

## File Map

| File | Owns |
| --- | --- |
| `ci-medium.sh` | Runs script tests and the isolated Rust API medium workload through the guarded test runner. Keeps the passing aggregate or a separate diagnostic on failure. |
| `run-rust-v2-regression.sh` | Runs k6 and captures metrics on a separately configured target. |
| `report-rust-v2-performance.mjs` | Evaluates k6 and API metrics against regression budgets. |
| `medium-load-evidence.mjs` | Verifies medium seed, accounts, workflow coverage and dashboard measurements. Produces the aggregate for review. |
| `medium-query-evidence.mjs` | Checks fixed protected route volumes, session probes, laboratory operations and dashboard writes. Rechecks the aggregate before CI retains it. |
| `*.test.mjs` | CLI, scenario and reporting tests using synthetic data. |

## Invariants

- Keep reports PHI-safe and aggregate.
- Do not commit raw URLs with patient identifiers.
- A load profile or seed label alone cannot establish a baseline.

The isolated Rust runner selects [medium-ci-v2](../README.md#reading-the-two-query-verdicts).
The reporter evaluates both versioned and May limits on the same counters.
Unversioned invocations keep the historical limits. Neither a v2 aggregate
nor a failed diagnostic can replace the original stress baseline.
