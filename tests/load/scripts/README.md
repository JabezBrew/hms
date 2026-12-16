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
| `*.test.mjs` | CLI, scenario and reporting tests using synthetic data. |

## Invariants

- Keep reports PHI-safe and aggregate.
- Do not commit raw URLs with patient identifiers.
- A load profile or seed label alone cannot establish a baseline.
