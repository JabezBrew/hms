# docs/v2

Status: active for Rust V2 planning and cutover decisions
Owner: Backend/Operations Engineering
Last reviewed: 2026-12-17
Scope: Rust V2 backend architecture, seed behavior, cutover scope, runtime schema compatibility, and production readiness.

## File Map

| File | Owns |
| --- | --- |
| `rust-v2-backend-spec.md` | Rust V2 backend architecture, request model, access model, performance model, and milestones. |
| `v2-cutover-scope.md` | what is in/out of Rust V2 cutover. |
| `v2-production-cutover.md` | production readiness gates and environment-independent proof sequence. |
| `rust-v2-demo-seed.md` | demo seed behavior and provisioning expectations. |
| `2026-10-17-runtime-schema-compatibility-scope.md` | runtime schema compatibility fence and coordinated rollout contract. |
| `ward-round-retirement.md` | Ward Round write retirement and read-only historical visibility contract. |

## Invariants

- `backend-rs/` and generated `/api/v2` contracts are the active backend path.
- Use `./deploy` for Oracle synthetic staging. See `ops/README.md` for setup.
- Oracle and Hospital Edge share `ops/compose-v2/`. Follow
  `ops/hospital-edge/README.md` for LAN installations and recovery.
- Django behavior is reference only unless a task explicitly asks for legacy
  maintenance or parity research.
