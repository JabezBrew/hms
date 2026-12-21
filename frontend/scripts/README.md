# frontend/scripts

Status: active tooling
Owner: Frontend Platform
Last reviewed: 2026-12-16
Scope: frontend build, API generation, performance, and quality helper scripts.

## Scripts

| Script | Role |
| --- | --- |
| `generate-v2-api-client.mjs` | generates/checks Rust V2 client helpers from `backend-rs/openapi/hms-v2.openapi.json`. |
| `check-bundle-budget.mjs` | enforces frontend bundle budget and initial chunk guardrails. |
| `measure-runtime-perf.mjs` | Playwright probe for authenticated routes or the standalone Slow 3G public shell gate. |
| `probe-clinical-layout.mjs` | Exercises narrow navigation, sticky identity columns, keyboard tabs and visible actions with a local synthetic session. |
| `perf-server.mjs` | Serves production assets and inline same-origin configuration on an ephemeral loopback port. |
| `slow-3g.mjs` | Applies CDP throttles, observes completed transfers and checks shell timing, cache sources and initial byte limits. |
| `sw-transport.mjs` | Measures the worker’s background validation after the cold install. |
| `offline-resilience.mjs` | Verifies actual loss of page and worker connectivity, safe offline returns, cache scope and recovery. |
| `react-doctor-summary.mjs` | summarizes React Doctor output. |
| `react-quality-gate.mjs` | React quality gate and diff mode. |

## Invariants

- Runtime perf output must be PHI-safe.
- API generation should be checked after Rust OpenAPI changes.
- Bundle budget should protect low-end-device experience by keeping heavy chunks
  off initial routes.

## Checking narrow clinical workflows

From `frontend/`, build the current application with `npm run build`. The
probe uses the project Playwright Chromium, an isolated loopback server
and synthetic API responses. No runtime backend or credentials are needed.
On this Mac, use the browser guard with an approved launch.

```bash
python3 "$HOME/.codex/bin/browser-test.py" -- node scripts/probe-clinical-layout.mjs
```

The probe checks the sidebar at 820px, identity and the last column in
Encounters and Patient Directory at 650px, and access to Triage actions at
480px. It checks keyboard activation in Encounters, Laboratory Catalog and
Results, expands an order in a 100-row results fixture, and loads the Rust V2
clinical note template catalog.
The output contains only the last stage, aggregate counters and the outcome.

## Measuring the public shell

Follow the [Slow 3G launch instructions](../README.md#slow-3g-performance-gate).
The gate measures navigation through the first usable public sign-in form.
The email, password and submit controls must be visible and unobstructed.
The probe clicks the empty password reveal control and checks the result
on the next frame. It never submits credentials. Authenticated route timings
remain a separate run of the default probe.

The cold visit starts in an isolated browser context. After the built worker
activates and claims the page, the probe throttles its separate network target
and opens a new tab in the same context. The browser must report Cache Storage
as the source for the repeat document and every initial script, stylesheet,
module preload and session startup dependency. The worker can still
revalidate the document in the background.

Both visits must finish collecting the initial resources even when the form
becomes usable sooner. The report separates the HTML-declared sign-in assets
(`login_bytes`) from the full transfer including those assets and the deferred
session provider (`initial_bytes`). The gate checks the full set of compressed
JS and CSS response bodies against the bundle budget. It counts
runtime configuration requests at dispatch, including failed requests.
Missing evidence, timeouts and threshold violations all fail the command.

The public probe uses the project Chromium and an isolated browser context.
The worker’s separate CDP session must acknowledge the rule. The origin
also paces every response after the uncached worker preflight, including
conditional responses. Report the repeat measurement as combined shaping.
Only aggregate counts, timings and outcomes leave the probe.
