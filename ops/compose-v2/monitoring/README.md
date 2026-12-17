# ops/compose-v2/monitoring

Status: optional Rust V2 Compose monitoring
Owner: Operations/Performance Engineering
Last reviewed: 2026-12-17
Scope: single-VM Compose Prometheus configuration.

## File Map

| File | Owns |
| --- | --- |
| `prometheus.yml` | Prometheus scrape config for the single-VM Compose profile. |

## Invariants

- This configuration supports the single-VM Compose monitoring profile.
- Oracle staging disables monitoring sidecars.
- Metrics must remain private and PHI-safe.
