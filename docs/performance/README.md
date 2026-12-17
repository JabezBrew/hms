# docs/performance

Status: active
Owner: Performance Engineering
Last reviewed: 2026-12-17
Scope: HMS performance budgets, measurement records, and frontend/backend latency policies.

## File Map

| File | Owns |
| --- | --- |
| `performance-budget.md` | p99/p95 budgets and acceptance gates. |
| `rust-v2-performance-baseline.md` | Rust V2 baseline evidence and known results. |
| [Challenged networks, Phase 1](2026-12-16-challenged-networks-phase-1.md) | Shell, transfer, PostgreSQL and socket measurements with remaining acceptance gaps. |
| [Challenged networks, Phase 2](2026-12-16-challenged-networks-phase-2.md) | Conditional reads, session boot, Chronicle, transaction pooling and optional Redis measurements. |
| [Challenged networks, Phase 3](2026-12-16-challenged-networks-phase-3.md) | Realtime, conditional navigation, catalog storage, adaptive polling and rendering measurements. |
| [Challenged networks, Phase 4](2026-12-16-challenged-networks-phase-4.md) | Database isolation, overload protection, Hospital Edge and startup and load gates. |
| [Phase 4 query budgets and recovery](2026-12-16-phase-4-query-budgets.md) | Matched read measurements, the separate medium gate and the remaining May failures. |
| [Recovery and slow connections after Phase 4](2026-12-16-resilience-follow-up.md) | Regression checks for interrupted writes, freshness, overload, WAL and reconnect behavior. |
| [Read latency after the sign-in fix](2026-12-17-sign-in-p99.md) | Twelve paired medium benchmarks, the same-build latency spike and live session checks. |
| `2026-05-25-performance-coverage.md` | performance coverage report. |
| `2026-05-30-rust-v2-slow-sql-followup.md` | slow SQL follow-up evidence. |
| `ops-dashboard.md` | ops dashboard performance signal map. |
| `realtime-delta-optimistic-ui-policy.md` | realtime delta and optimistic UI policy. |

## Invariants

- Measure before optimizing.
- Keep evidence aggregate and PHI-safe.
- Separate app/backend latency from edge/proxy/public-path latency before
  blaming code.
- Hot clinical routes should protect p99 latency as a safety requirement.
