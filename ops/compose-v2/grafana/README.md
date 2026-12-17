# ops/compose-v2/grafana

Status: optional Rust V2 Compose monitoring
Owner: Operations/Performance Engineering
Last reviewed: 2026-12-17
Scope: single-VM Compose Grafana provisioning.

## File Map

| File | Owns |
| --- | --- |
| `provisioning/datasources/prometheus.yml` | Grafana datasource wiring for the Compose Prometheus service. |

## Invariants

- This configuration supports the single-VM Compose monitoring profile.
- Oracle staging disables monitoring sidecars.
- Do not commit datasource credentials.
