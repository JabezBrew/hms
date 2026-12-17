# frontend/e2e

Status: active
Owner: Frontend QA
Last reviewed: 2026-06-01
Scope: Playwright end-to-end tests.

## Tests

| File | Role |
| --- | --- |
| `smoke.spec.js` | general frontend smoke coverage. |
| `rust-v2-routes.spec.js` | Rust V2 route smoke coverage. |

## Runtime Contract

- Playwright test root is `frontend/e2e/`.
- Default base URL is `http://127.0.0.1:4173`.
- Override the target with `PLAYWRIGHT_BASE_URL` when testing an already-running
  local or staging frontend.
- CI retries once and writes the HTML report to `frontend/playwright-report/`.
- Failure screenshots, traces, and videos are enabled by config and must remain
  PHI-safe.

## Invariants

- E2E tests must not store PHI in screenshots, traces, or logs.
- Prefer route-template and synthetic fixture references in reports.
- Test credentials belong in environment/config, not committed files.
- Smoke tests should prove the Rust V2 route shell and generated API bridge are
  wired, not scrape production clinical data.

## Facility journeys

Run from the repository root with Docker PostgreSQL, the project's Chromium
installation and the [configured shared Rust target](../../backend-rs/TESTING.md).
Leave `HMS_TEST_DATABASE_URL` unset. The runner creates and drops a separate
local database for each profile. On this Mac, use the approved browser runner
for the final step.

```bash
HMS_CARGO_TARGET="${HMS_CARGO_TARGET:-$(git config --get hms.cargoTarget)}" &&
python3 scripts/test-rust.py --target-dir "$HMS_CARGO_TARGET" -- \
  -p hms-api --test facility_journeys -p hms-migrator --test provision_edge &&
npm --prefix frontend run build &&
python3 "$HOME/.codex/bin/browser-test.py" -- \
  python3 scripts/test-facility-browser.py --target-dir "$HMS_CARGO_TARGET"
```

The isolated Rust tests build the debug binaries under the shared target
using the [Cargo budget](../../ops/CARGO_BUDGET.md). The browser runner uses
those binaries and the freshly built frontend on loopback. It runs both
profiles sequentially and ignores `PLAYWRIGHT_BASE_URL`. Pass
`--profile clinic` or `--profile hospital` to diagnose one path.

The clinic and hospital have different non-default site codes. Chromium uses
a temporary profile and checks the sign-in and recovery requests, the site
returned by the server and the absence of a site selector after refresh.
For an API built with `--features hms-api/mfa`, add `--mfa` to the browser
runner to require passkey enrollment and assertion with a virtual authenticator.

The browser fixture supplies an assigned synthetic patient and clinical
visibility for the test operator. The Rust HTTP journeys exercise role
separation, staff onboarding, checkout, discharge and bed release. Both
runners use isolated test accounts.

## Run

```bash
cd frontend
npm run e2e
```

Against a running target:

```bash
cd frontend
PLAYWRIGHT_BASE_URL=http://127.0.0.1:4173 npm run e2e
```
