# frontend/src/app

Status: active
Owner: Frontend Platform
Last reviewed: 2026-12-16
Scope: application shells, boot flow, route rendering, startup guards, and route preloading.

## Owns

| File/area | Purpose |
| --- | --- |
| `LoginEntry.jsx`, `AuthSurface.jsx` | public sign-in controls while `../startup.js` loads the session provider. |
| `AuthenticatedApp.jsx` | main authenticated application shell. |
| `PublicAuthApp.jsx`, `PublicAuthLoader.jsx` | unauthenticated/public auth surface. |
| `PasswordChangeRequiredApp.jsx` | forced password-change shell. |
| `OpsDashboardApp.jsx` | ops dashboard shell. |
| `AppStartupServices.jsx` | startup services and app readiness behavior. |
| `RuntimeErrorGuard.jsx`, `AppFailureState.jsx` | runtime failure handling. |
| `RouteChunkWarmup.jsx`, `preloadCriticalRoute.js` | route chunk preload/warmup. |
| `routes/featureRoutes.js` | imports and composes feature route modules. |
| `routes/renderRoutes.jsx` | renders validated route metadata. |
| `routes/routeTypes.js` | route metadata schema and validation. |

## Invariants

- Feature routes must be defined through `src/features/*/routes.js` and composed
  in `routes/featureRoutes.js`.
- Route metadata carries layout, title, roles, breadcrumbs, and feature gates.
- App shell readiness should not wait for heavy route bodies when a shell can be
  safely shown first.
- The Rust shell first checks the authoritative network decision. Clinical
  routes, search and startup services stay unmounted while access is unconfirmed
  or denied. Network-policy administration has a stable nonclinical recovery
  workspace so normal credential rotation cannot discard a pending policy.
- Runtime errors should fail to controlled states without leaking PHI.

## Sign-in startup

On an ordinary `/login` visit with no stored identity, the application mounts
the shared sign-in fields as soon as React and their styles are available.
The existing provider and router start downloading immediately. The form
keeps focus, validation and password visibility while they load. Submitting
early waits for the mounted provider and uses its normal action exactly once.
Leaving the page, a new saved identity, an offline event or a failed
download retires that pending submission. A disconnected sign-in page
clears credentials and shows a reconnect notice. Hospital Edge can
continue to sign in over its local network during a WAN outage.
Login grants, forced password change and clinical access remain under
their existing guards.

The build resolves the fixed sign-in and update control classes from the
shared UI primitives. The class merger stays in the deferred session
graph and still counts towards the transfer budget.

A stored identity, an operations host or another path follows the regular
provider flow. Focusing a credential field on a fast link can warm authenticated
code. An idle form does not load the authenticated route tree. Public sign-in
readiness is separate from authentication and from protected layout readiness.

`../index.css` contains global rules, preflight and the public utilities.
`../workspace.css` loads the application utilities with the same theme.
The service worker precaches both styles and both static dependency graphs.
The bundle gate counts the union of their JavaScript and CSS, including
module preloads and the immediate session import. The separate precache
limit also counts the HTML template and designated local fonts.

## Tests

- `routes/renderRoutes.test.jsx`
- `routes/routeTypes.test.jsx`
- `__tests__/RuntimeErrorGuard.test.jsx`
- `__tests__/LoginEntry.test.jsx`
- `__tests__/sessionBoot.test.js`
