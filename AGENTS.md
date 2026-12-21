# HMS Agent Guidelines

This is the single canonical agent instruction file for HMS.

Build HMS as a secure, performant hospital management system. Treat PHI as
toxic waste and p99 latency as a clinical safety concern.

## Start Here

Before changing the repo, read these in order:

1. `AGENTS.md`
2. `CONTEXT.md`
3. `docs/README.md`
4. The README for the area you will touch
5. `docs/contracts/README.md` when changing APIs, access, realtime, persistence,
   frontend adapters, performance, migrations, or deploy behavior

Use `frontend/CHRONICLE_DESIGN_SYSTEM.md` for clinical UI work.
Use `docs/v2/rust-v2-backend-spec.md` for active backend architecture.
Use `ops/free-testing/README.md` and `ops/free-testing/PREBUILT_RELEASES.md` for
current Oracle ARM64 staging/testing deployment behavior.

## Work Rules

- Do not edit code unless the user asks for an implementation, fix, or document
  change. If the user is asking a question, answer from inspected context.
- When implementing, choose the robust, secure, performant solution. Do not add
  speculative features.
- Keep changes surgical. Do not refactor unrelated code.
- Delete retired features and replaced designs completely. When removing or
  replacing a feature, component, style, token, route, adapter, or workflow,
  remove the obsolete code, CSS, exports, tests, and docs rather than leaving
  dead code, commented-out blocks, or unused fallbacks behind "just in case."
  Rely on Git history if anything needs to be recovered later. Only keep a
  temporary compatibility shim when an active migration or external contract
  explicitly requires it.
- Do not revert user or unrelated work.
- Do not commit unless the user explicitly asks for a commit.
- After a feature or fix, run relevant tests. For high-risk changes, also run
  adversarial security/performance review where available.
- Never commit secrets, private env files, PHI, raw patient URLs, request
  bodies, credentials, tokens, or production dumps.

## Active Architecture

- Active backend: `backend-rs/`.
- Active backend API: `backend-rs/crates/hms-api/`.
- Active backend persistence: `backend-rs/crates/hms-db/` and
  `backend-rs/migrations/`.
- Active worker/migrator: `backend-rs/crates/hms-worker/` and
  `backend-rs/crates/hms-migrator/`.
- Active frontend: `frontend/`.
- Legacy Django backend: `backend/`, for explicit legacy maintenance, parity
  research, or historical comparison only.

When Django guidance conflicts with Rust V2 guidance, Rust V2 wins.

Translate legacy concepts during active work:

- `apps/core/security.py` -> `hms-access`
- DRF serializers -> explicit Rust DTOs
- Django ORM query hygiene -> SQL/query-plan hygiene
- Celery tasks -> `hms-worker` jobs
- Django migrations -> `hms-migrator` and `backend-rs/migrations/`

## Backend Rules

- Request flow is `routes/*` -> `handlers/*` -> `services/*` ->
  `hms-access` -> `hms-db`, with `hms-domain` owning typed product language.
- Keep routes as URL mounts only.
- Keep handlers thin: extract HTTP shape, call services, map responses.
- Put workflow orchestration in `services/*`.
- Keep SQL in `hms-db`, not handlers.
- `AppState` is a runtime adapter/facade, not a workflow module.
- Reuse `hms-access::RequestContext` for facility, session, profile,
  permission, feature, patient visibility, offsite, and reauth facts.
- Reuse `hms-api/src/cursor_list.rs` for bounded cursor-list behavior.
- Tests should cross the same interface production callers use.

## Frontend Rules

- Feature code belongs in `frontend/src/features/<domain>/`.
- `frontend/src/pages/*` is a compatibility area for thin wrappers and global
  denied/unavailable pages. Do not put product workflow logic there.
- Shared primitives belong in `frontend/src/shared/` or
  `frontend/src/components/ui/`.
- Use `frontend/src/components/ui/SlideOver.jsx` for right-hand workflow
  panels across HMS. Keep positioning, layering, and navigation clearance in
  the shared surface. Do not build feature-local fixed slide-overs.
- Use `frontend/src/components/ui/TimelineWindow.jsx` for every new Patient
  Chronicle reference window, including notes, vitals and lab trends. Pass
  a static `kind` and the source `entryId` so several references can stay
  open independently. Follow `frontend/src/components/chronicle/README.md`.
  Do not build feature-local dialogs, portals or positioning for these
  references. Keep blocking safety confirmations in `AlertDialog`.
- Routes live in `frontend/src/app/routes/*` and use `component`, `roles`,
  `layout`, `title`, `breadcrumbs`, and optional `sidebar`/`props`.
- Use `PageShell`, `PageHeader`, `PageState`, and `usePageMeta` for ordinary
  pages.
- Prefer feature/shared API modules over `frontend/src/lib/api.js`.
- Preserve `AbortSignal` and `AbortError` in list/search API helpers.
- Centralize React Query keys through shared query-key helpers and include
  sanitized authorization scope when visibility changes.

## Clinical Data Placement

Patient clinical data belongs in Patient Chronicle or panels launched from it.
Do not create standalone clinical patient-data pages such as
`/nursing/fluid-balance/:patientId`.

## Security Rules

- Every endpoint that accepts a patient identifier must enforce access before
  returning or mutating data.
- Never log PHI, request bodies, free-text clinical data, names, MRNs, accessions,
  raw patient URLs, tokens, or secrets.
- Use least-privilege DTOs. List endpoints should not return full objects.
- Cache/query keys must use opaque or sanitized scope values only. Never use
  MRNs, names, raw URLs, or free-text clinical identifiers.
- WebSocket subscriptions must authenticate, bind facility/profile scope, and
  authorize every channel join.
- FHIR/export/email/PDF/third-party work is unsafe external I/O. Do not block
  hot request paths on it and do not keep DB transactions open around it.

## Performance Rules

HMS is designed to stay fast on challenged, high-RTT, lossy links and low-end
clinical workstations. Treat every extra round trip, uncached payload, or
blocked clinical query as a regression:

- Clinical hot paths target p99 under 200 ms unless `docs/performance/performance-budget.md`
  specifies otherwise (`medium-ci-v2` is the active medium-scale CI gate).
- List endpoints must be bounded and O(1) queries per page.
- Select only columns needed for list DTOs; never duplicate overlapping slices
  or aliases on the wire (project compatibility shapes in frontend adapters).
- Avoid N+1 queries and per-row existence/count follow-ups.
- Use `[start, end)` timestamp ranges. Do not use `DATE(column)` filters.
- Prefer `EXISTS` or indexed search projections over `distinct()` on join-heavy
  search.
- **Conditional HTTP & hot-read caching:** Use `CachedJsonBytes::into_response_for`
  in `backend-rs/crates/hms-api/src/response.rs` (`private, no-cache`,
  `Vary: Authorization, Accept-Encoding`) for cacheable hot GETs and catalogs.
  Always run full auth, session/permission, network-policy, and resource access
  checks *before* returning `304 Not Modified`. Publish `HotReadCache` entries
  through the `generation` fence so stale reads cannot overwrite mutations, and
  keep frontend `conditionalReads` strictly in RAM and owner-epoch-scoped.
- **DB bulkheads, PgBouncer & admission control:** Route heavy search,
  analytics, and dashboard queries to `background_pool()` (`hms_background`) so
  they never starve clinical hot paths (`hms_clinical` / `hms_auth`). Never
  issue session-level `SET statement_timeout` through PgBouncer transaction
  pooling — timeouts belong on the PgBouncer aliases verified in
  `backend-rs/crates/hms-db/src/pool.rs` or transaction-scoped
  `limit_transaction`. Classify every new `/api/v2` route in
  `backend-rs/crates/hms-api/src/middleware/admission/classify.rs` and
  `backend-rs/crates/hms-api/src/middleware/deadline.rs`.
- **Rust release profile:** Keep `panic = "unwind"` in `backend-rs/Cargo.toml`
  so per-request panic isolation contains handler failures without terminating
  the API or worker process. Avoid `codegen-units = 1` combined with
  `lto = "thin"` unless builder RAM exceeds 8 GiB (single-CGU ThinLTO on
  `hms-api` OOM-kills 8 GiB Docker Desktop ARM64 VMs).
- **Event-driven realtime:** PostgreSQL `LISTEN/NOTIFY` (`hms_realtime_v2`)
  must emit strictly facility-scoped, zero-PHI wakeups (< 512 B) only — never
  patient, clinical, or user data. Re-authorize every WebSocket delivery and
  prefer exact delta patching per `docs/performance/realtime-delta-optimistic-ui-policy.md`.
- **Frontend boot, SW & challenged-network UX:** Keep runtime config inlined
  into `frontend/index.html` at container startup (never re-introduce a
  render-blocking `/runtime-config.js` script tag). Keep
  `frontend/public/hms-static-sw.js` strictly non-PHI (never intercept or cache
  `/api/*` or authenticated payloads) and keep initial transfer within
  `frontend/scripts/check-bundle-budget.mjs` (`175 KiB` gzip / `150 KiB` Brotli
  including `modulepreload` and startup assets, with ECharts/zrender lazy).
  Virtualize large lists, debounce/abort server searches, gate speculative
  prefetching behind `useIntentPrefetch` + `useNetworkProfile`, store only
  non-PHI loading geometry in `cockpit-cache.js`, and keep Ward Board fallback
  polling at 30 s (backed by 0-byte `304`s) rather than delaying clinical alerts.

## Deployment And Ops

- Current active deployment is Oracle Cloud Always Free Ubuntu ARM64 +
  Cloudflare Tunnel (`staging.thehms.systems`), accessed by the operator over
  Tailscale SSH. Use `ops/free-testing/PREBUILT_RELEASES.md` for routine
  offline Mac-built ARM64 prebuilt releases and `ops/free-testing/README.md`
  for host/tunnel reference.
- Use `./deploy --dry-run` for local release planning. Only run `./deploy`
  when an Oracle release is explicitly requested.
- `ops/compose-v2/` is the reusable Rust V2 single-VM Compose kit used by the
  Oracle profile and generic client VPS shapes.
- Hospital Edge has a separate offline installation and recovery workflow in
  `ops/hospital-edge/`. Keep it separate from Oracle staging.
- Never commit private Tailscale hostnames/IPs, SSH config, or private env files.
- Verify real remote commit, public `/api/v2/health/ready`, `/build-info.json`,
  container state, and rollback anchors after deploys.
- When checking live config, inspect only redacted host/port facts. Never print
  credentials, DB names, dumps, request bodies, MRNs, or patient identifiers.

## Tests

### Local Cargo storage policy

Only the coordinator launches heavy Cargo checks. Run every HMS Cargo
build/check/test/run/clippy command through `python3 scripts/cargo-budget.py
--target-dir <existing-absolute-shared-target> -- <cargo-subcommand> ...`;
see `ops/CARGO_BUDGET.md`. Direct builds and per-worktree targets are forbidden.
Do not recreate the removed primary `backend-rs/target`, copy targets, or manually
clean shared artifacts. The guard handles old test executables under disk pressure.
The Cargo commands below name the required suites; preserve
their semantics/matrix while invoking them through the guard. Non-building
format/inspection commands such as `cargo fmt --all --check` and
`cargo metadata --offline --locked --no-deps` may run directly. No global Cargo
configuration or shell changes are required.

Backend:

```bash
docker compose up -d postgres redis
cd backend-rs
cargo fmt --all --check
cargo test --workspace
cargo run -p hms-api --bin hms-openapi -- openapi/hms-v2.openapi.json
```

Rust tests use the Docker Compose Postgres/Redis services by default. Keep
the local Docker database password in your private shell environment when
Postgres client tools require it; do not commit or print DB passwords. The
`hms-db` test support should create and drop isolated `hms_v2_test_*` databases
inside the Docker Postgres instance with `createdb`/`dropdb`. Do not rely on a
machine-local temporary Postgres cluster or Homebrew `initdb` path for HMS Rust
verification.

For the full local suite, run `python3 scripts/test-rust.py --target-dir
<existing-absolute-shared-target> -- --workspace --no-fail-fast` from the
repository root. It runs both template preparation and tests through the Cargo
guard. Ordinary Hospital fixtures clone the run's freshly migrated and seeded
template. Migration, upgrade and custom-provisioning tests retain their
explicit starting states. See `backend-rs/TESTING.md` for focused runs.

For local Rust development, start with `./test-dev` from the repository root.
It selects the affected tests from Git changes. Use `./test-dev --plan` to
inspect the selection. Configure the existing shared target once as described
in `backend-rs/TESTING.md`. Use the full runner for release verification.

Focused backend suites:

```bash
cargo test -p hms-access
cargo test -p hms-db admission -- --nocapture
cargo test -p hms-db inventory -- --nocapture
cargo test -p hms-db billing -- --nocapture
cargo test -p hms-db laboratory -- --nocapture
cargo test -p hms-api --test auth_contract --test patients_contract --test ward_contract
```

Frontend:

```bash
cd frontend
npm run lint
npm run test:run
npm run perf:ci
npm run api:v2:generate:check
npm run test:proxy-privacy
```

Legacy Django tests only when explicitly working on legacy behavior:

```bash
cd backend
source .venv/bin/activate
pytest -n auto
```

## Debugging

Do not guess at causes. Inspect the code, logs, config, tests, and runtime state
needed to identify the actual cause, then provide a robust fix.
