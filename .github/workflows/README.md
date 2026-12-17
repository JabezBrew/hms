# CI policy and local validation

Status: GitHub Actions disabled
Owner: Engineering
Last reviewed: 2026-12-16
Scope: repository automation policy and local validation.

GitHub Actions is disabled in the repository settings to avoid consuming the
account's Actions allowance. The CI, CodeQL and dependency-review workflow
files have been removed. No replacement CI provider is configured yet.

Run the relevant local checks before pushing or deploying changes. Follow
[`AGENTS.md`](../../AGENTS.md) for the maintained backend, frontend and database
verification commands, and [`ops/tests/README.md`](../../ops/tests/README.md)
for deployment checks. Automated CodeQL and dependency-review runs are no
longer provided by this repository.

An operator runs `./deploy` from the repository root to release a verified
local commit to Oracle staging. A Git push does not deploy HMS. See the
[operations runbooks](../../ops/README.md) for setup and the separate
Hospital Edge procedure.

To restore Actions later, review the workflows from Git history, select the
required checks and budget, and explicitly re-enable Actions in repository
settings. Adding a workflow file alone will not re-enable repository Actions.

## Performance gates

Run these checks on a local or dedicated test runner. Neither requires
enabling GitHub Actions.

- In `frontend/`, `npm run perf:ci:slow-3g` combines unit tests, the production
  build, bundle budgets and a Chromium cold and repeat visit. Follow the
  [browser setup and launch instructions](../../frontend/README.md#slow-3g-performance-gate).
  The existing `npm run perf:ci` checks the build and bundle budgets only.
- For the Rust V2 API, follow the [medium-scale CI procedure](../../tests/load/README.md#medium-scale-ci)
  with an isolated synthetic seed and role-specific accounts.
