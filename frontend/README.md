# HMS Frontend

Status: active
Owner: Frontend Engineering
Last reviewed: 2026-12-16
Scope: React/Vite frontend under `frontend/`.

## Purpose

`frontend/` is the active HMS user interface. It renders the clinical and
operational workflows against the Rust V2 `/api/v2` backend through generated
client helpers and feature API adapters.

Use the [Ossal design system](CHRONICLE_DESIGN_SYSTEM.md) for shared styles,
component choices, responsive worklists and Patient Chronicle workflows.

## Runtime Stack

- React 18
- Vite
- React Router
- TanStack Query
- Tailwind CSS
- React Hook Form
- Zod
- lucide-react
- sonner
- Playwright/Vitest for tests

## Source Map

| Path | Owns |
| --- | --- |
| `src/App.jsx` | top-level app entry. |
| `src/app/` | app shells, auth/public boot flow, route chunk warmup, runtime failure states. |
| `src/app/routes/` | route metadata, validation, and rendering. |
| `src/features/` | domain feature modules and route exports. |
| `src/components/` | shared product components, Chronicle components, and UI primitives. |
| `src/shared/` | shared API adapters, query keys, hooks, page shell components, constants, utilities. |
| `src/lib/api/` | compatibility API modules and Rust V2 generated client runtime. |
| `src/hooks/` | cross-feature data hooks and websocket hooks. |
| `src/pages/` | thin legacy route wrappers where still present. |
| `src/contexts/` | read-only, view-mode, and workflow contexts. |
| `scripts/` | generated client, bundle budget, runtime perf, and quality scripts. |
| `e2e/` | Playwright end-to-end tests. |
| `tests/` | frontend test support. |
| `public/runtime-config.js` | runtime config served with frontend assets. |

## Feature Modules

Feature documentation starts at [`src/features/README.md`](src/features/README.md).

Feature code should keep this shape:

```text
src/features/<domain>/
  api/
  hooks/
  components/
  pages/
  routes.js
  index.js optional for feature exports
```

`src/pages/*` should stay as thin compatibility wrappers when still used.

## Data Flow

```text
Route -> feature page -> feature hook -> feature/shared API adapter
      -> src/lib/api/v2 generated client -> /api/v2
```

The UI should not hand-code Rust V2 response shapes that already exist in the
generated client. Feature adapters translate backend envelopes into UI-facing
objects.

## Route State

Durable workflow selections, including page tabs that users expect to survive
refresh, should use safe enum query parameters such as `?tab=critical` instead
of component-only state. Use `src/shared/hooks/useUrlEnumParam.js` for tab-like
state, and keep PHI, names, MRNs, accessions, raw URLs, and free-text clinical
values out of query parameters.

## Safety And Performance Rules

- Patient clinical data belongs in Patient Chronicle or panels launched from it.
- List/search pages must use backend pagination and pass `AbortSignal`.
- Authorization-sensitive query keys include facility/user/profile/feature/
  permission-version scope and query parameters.
- Preserve `AbortError`; do not convert cancelled list requests into generic
  errors.
- Keep PHI out of browser events, query keys, route labels, local storage, and
  screenshots.
- Defer heavy widgets and keep route shells responsive on modest hardware.

## Commands

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Validation:

```bash
npm run lint
npm run test:run
npm run api:v2:generate:check
npm run build
npm run perf:bundle-budget
```

## Slow 3G performance gate

Run `npm run perf:ci:slow-3g` from `frontend/` on a runner with the project's
Playwright Chromium installed. This runs the Node tests, the production build
and bundle budgets, then the browser probe. A failed step exits nonzero.
GitHub Actions remains disabled. Use the approved browser launch route on
managed machines. For local Codex runs on this Mac, inspect the runner first
and invoke it with escalated permission through the shared guard.

```bash
python3 "$HOME/.codex/bin/browser-test.py" -- npm run perf:ci:slow-3g
```

For a previously built `dist/`, the browser step alone is
`npm run perf:slow-3g` (equivalently `npm run perf:runtime -- --network=slow-3g`).
The same launch rules apply. Both `npm run test:slow-3g` (Node tests) and
`npm run perf:ci` (build and bundle budgets) run without launching a browser.

The probe serves the built sign-in shell on an ephemeral loopback port with
inline same-origin configuration, gzip assets and the built service worker.
There is no API proxy or sign-in. A local, bodyless API probe returns a new
sequence number on every success. Chromium simulates 400 ms latency,
400 Kbit/s each way and 4× CPU slowdown. The cold visit must reach shell
readiness within 2,500 ms and the repeat within 800 ms. The repeat must show
service worker Cache Storage hits for the document and initial assets.
Any request for `/runtime-config.js` fails the gate.

Chromium can clear a worker network override when a navigation commits.
The probe checks the worker’s own CDP profile before repeat navigation.
For the repeat and recovery checks the origin also enforces a 400 ms floor
and shares 50,000 response bytes per second across all requests. These are
combined browser and origin measurements. The cold visit uses CDP alone.

During the outage the probe stops the local listener, closes its sockets
and takes the browser offline. It checks the open form, a returning tab
and a signed-out visit to the Ward Board. Each must show the offline
notice without accepting credentials. The Ward Board visit must reach
sign-in without loading protected code. The worker and page must both
lose connectivity. After the origin and browser recover, both sign-in
forms must respond again and the API probe must show a fresh response.
Loss and recovery timings measure the interface reaction to browser
connectivity events. They exclude the independent network checks.

The 175 KiB gzip budget includes unique scripts, stylesheets and module
preloads declared in HTML plus the deferred session startup code and CSS in
the service worker manifest. A fast first interaction cannot hide a later
startup transfer. The build also checks a 150 KiB Brotli budget. HTML, fonts
and optional workflow imports fall outside these two byte budgets. The probe
prints aggregate results. Set `HMS_FRONTEND_PERF_OUT` to a private file path
to retain the JSON report.

### Check a signed-in workspace during reconnect

From a fresh build, run the separate synthetic account check through the
same browser guard. On the managed Mac use the following command.

```bash
python3 "$HOME/.codex/bin/browser-test.py" -- node scripts/probe-auth-resilience.mjs
```

The probe serves static files on loopback and handles API calls in a
temporary browser context with a synthetic account. It verifies that the
workspace and its search dialog disappear during an outage and stay hidden
while a decision is pending. Approval restores the controlled search draft.
A second disconnect followed by denial closes the workspace. The probe
blocks external requests, real writes and service workers. It checks the
frontend boundary only. Verify the backend independently with the access
and clinical contract suites.
