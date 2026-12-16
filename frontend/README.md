# HMS Frontend

Status: active
Owner: Frontend Engineering
Last reviewed: 2026-12-16
Scope: React/Vite frontend under `frontend/`.

## Purpose

`frontend/` is the active HMS user interface. It renders the clinical and
operational workflows against the Rust V2 `/api/v2` backend through generated
client helpers and feature API adapters.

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
There is no API proxy or sign-in. Chromium simulates 400 ms latency,
400 Kbit/s each way and 4× CPU slowdown. The cold visit must reach shell
readiness within 2,500 ms and the repeat within 800 ms. The repeat must show
service worker Cache Storage hits for the document and initial assets.
Any request for `/runtime-config.js` fails the gate.

The 175 KiB gzip budget includes unique scripts, stylesheets and module
preloads declared in HTML plus the deferred session startup code and CSS in
the service worker manifest. A fast first interaction cannot hide a later
startup transfer. The build also checks a 150 KiB Brotli budget. HTML, fonts
and optional workflow imports fall outside these two byte budgets. The probe
prints aggregate results. Set `HMS_FRONTEND_PERF_OUT` to a private file path
to retain the JSON report.
