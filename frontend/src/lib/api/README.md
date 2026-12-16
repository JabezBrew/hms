# frontend/src/lib/api

Status: active compatibility layer
Owner: Frontend/Backend Integration
Last reviewed: 2026-06-01
Scope: API adapter layer and generated Rust V2 client runtime.

## Purpose

This directory keeps existing frontend API import surfaces stable while routing
Rust V2 mode through generated `/api/v2` helpers.

## Areas

| Path | Purpose |
| --- | --- |
| `v2/generated/client.js` | generated Rust V2 client. Do not hand edit. |
| `v2/client.js` | V2 client wrapper/runtime behavior. |
| `v2/session.js` | session/auth integration helpers. |
| `v2/networkAccessGuard.js` | boundary-scoped network write preflight and original-authority retry checks. |
| `v2/writeUncertainty.js` | bounded opaque recovery markers, exact supported-command retry and explicit manual-review gate. |
| `v2/errors.js` | V2 error mapping. |
| `*.js` | compatibility adapters by product area. |
| `__tests__/v2-*-bridge.test.js` | generated-client/adapter contract coverage. |

## Invariants

- Generated files are produced by `frontend/scripts/generate-v2-api-client.mjs`.
- Feature adapters should preserve UI-facing shapes while using Rust V2 in V2
  mode.
- List/search helpers preserve `AbortSignal` and `AbortError`.
- Do not fetch all pages to filter client-side.
- Keep PHI out of query keys and browser events, while still including
  authorization-sensitive scope.
- Network preflight exceptions match exact methods and route templates in
  `hms-api/src/middleware/network.rs`. A token rotation publishes only sanitized
  scope changes; protected retries await a current decision for the originating
  authority. Refresh responses cannot silently change the bound principal.
- Dispatched workflow writes retain opaque uncertainty across unmount/reload.
  Typed mutation adapters call `markWriteResponseUncertain(response)` when a
  well-formed envelope fails domain validation, and
  `acknowledgeWriteResponse(response)` only after a validated receipt. Metadata is
  nonenumerable and never includes the original request body. Recovery reads are
  best-effort bookkeeping and must not prevent authorized clinical reads.
- For a tracked write, the transport sends a fresh opaque `X-Request-ID`
  when `crypto.randomUUID` is available and the caller supplied no ID.
  A 503 can reject that dispatch only when the requested URL, response header,
  error body and cache and retry headers match the API's exact pre-handler
  `admission_rejected` or `access_check_unavailable` response. If a proxy
  changes the response or a caller supplies its own ID, retain uncertainty.
  A refused retry leaves the earlier attempt unresolved. Neither response
  triggers automatic replay of a write.

## Interrupted workflow writes

Clinical mutations run session and network checks at submission, even
when the browser reports an offline connection. The default query client
does not hold mutations for reconnect. Tracked writes refuse redirects.
A tracked write can enter the same-authority refresh flow only after an
HTTP 401 from the requested URL with no redirect. The exact JSON
`authentication_required` envelope and `X-Request-ID` response header
must both carry the transport-issued ID. Missing, duplicate or
contradictory fields leave the write pending for review.

To review an interrupted triage booking, match the original actor, request,
patient, visit and input digest to the receipt. Medication review requires
the matching visible dose on a successfully loaded page or complete
schedule. Staff explicitly acknowledge recovery.

## OmniSearch overload recovery

Only an active, nonblank OmniSearch term qualifies for overload recovery.
Its exact POST operation is a read in both network guards. The dialog
disables query retries, passes the cancellation signal and detaches obsolete
terms before debouncing a replacement. Loading recent patients with an
empty term does not opt in.

The client verifies the request ID, URL, response body and headers for
`503 admission_rejected` with `Retry-After: 1`. It waits 1,000–1,999 ms
without holding a server slot. The tab allows four concurrent recovery
reads and never queues for retry capacity. Hidden or offline tabs and
waits exceeding 2,500 ms from the refusal keep the original failure.
The user can still retry manually. Other clients have independent limits.

One extra dispatch is shared with the normal 401 refresh path. Both
dispatches use the same search input and signal. A retry requires a
current session, unchanged network and original authorization scope.
The client checks these conditions again before returning the result.
The normal server read deadline still applies to each dispatch.

The client model exercises one active term and a burst of 32 concurrent
callers in one tab. It uses the actual adapter with synthetic service
times and excludes browser, network and SQL latency. From `frontend/`, run

```bash
HMS_BURST_REPORT=candidate npm run test:run -- --reporter=default src/lib/api/__tests__/v2-overload-burst.test.js
```

To repeat the comparison, copy the same test into a separate checkout
of `5f6024ec7` and set `HMS_BURST_REPORT=baseline`.

## Verification

```bash
cd frontend
npm run api:v2:generate:check
npm run test:run -- src/lib/api
```
