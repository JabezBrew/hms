# ops/tests

Status: active
Owner: Operations Engineering
Last reviewed: 2026-12-17
Scope: operations and deployment configuration tests.

## Test Map

| File | Covers |
| --- | --- |
| `test_backend_tracing_config.py` | backend tracing/observability configuration. |
| `test_caddy_routes.py` | Caddy route behavior. |
| `test_oracle_deploy.py` | Local command flow, dry run and failure handling with simulated hosts. |
| `test_oracle_staging.py` | Remote preflight and staging against synthetic archives in a disposable filesystem. |
| `test_oracle_readonly.py` | Inspection commands against simulated host state. |
| `test_oracle_transport.py` | Private configuration, pinned SSH and upload checks. |
| `test_oracle_actions.py` | Status, verification, diagnostics, backup, cleanup and rollback. |
| `test_prebuilt_*.py` | Artifact integrity, staging, schema fences, Compose, host wrapper and retention. |
| `test_hospital_edge*.py` | Offline delivery, private HTTPS, configuration, startup and backups. |
| `test_monitoring_config.py` | monitoring configuration behavior. |
| `test_compose_deploy_readiness.py` | Compose deployment health/readiness gates. |
| `test_laboratory_ordered_definition_schema_compatibility.py` | proposed034 epoch/predecessor, writer-drain, exact readiness, skip-migration and rollback refusal process fixtures; no actual SQL/layout/runtime acceptance. |
| `test_laboratory_test_definitions_schema_compatibility.py` | 035 prerequisite chain, writer drain, exact readiness, and post-commit refusal to restart 034. |
| `test_current_workflow_schema_compatibility.py` | 036, 042 and 043 exact candidate epochs, missing prerequisites, 043 readiness and post-commit recovery denial. |
| `test_schema_compatibility_deploy.py` | Migration drain ordering, strict compatibility state and incompatible rollback refusal with mocked Docker. |
| `test_prebuilt_deploy_script.py` | Prebuilt-only Oracle releases, pinned backup ordering and refusal while an Oracle migrator is running. |
| `test_deploy_lease.py` | actual local kernel lease inheritance/termination, unsafe-state rejection, competing Compose and Oracle entrypoints, and guarded recovery across a competing Compose attempt. |
| `test_free_testing_deploy.py` | private synthetic env generation, free-testing Compose overrides, Access preflight, explicit public authentication gates, tunnel readiness and local-only behavior. |

## Invariants

- Tests must not require production secrets.
- Keep fixture output PHI-safe.
- Deploy/config tests should distinguish the Oracle synthetic profile,
  Hospital Edge and shared single-VM Compose kit when they differ.
- Static configuration checks do not prove image builds, migrations or a live
  protected domain; those require the runtime checks in each deploy runbook.

Snapshot epoch034 extends the current latest-fixture migration chain only. Keep
historical033/032 migration assertions, and the proxy ownership
journal fixture, byte-exact. Proposed process mocks cannot prove actual migration
layout, intrinsic append-only DELETE/key UPDATE/TRUNCATE guards, genuine old
runtime behavior or a live recovery. Full checkpoint27 acceptance/archive and
final snapshot backend/native/wire/UI/performance/ops checks remain required
before release. A transaction rollback is distinct from runtime rollback.
