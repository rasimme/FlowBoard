# Testing Strategy

## What it is

How FlowBoard verifies itself: one `npm test` gate combining fast unit tests, a real-browser end-to-end harness for UI behavior, and a family of drift tests that keep docs and contracts honest.

## Why it exists

The dashboard has a meaningful client runtime (React over a legacy bridge), a REST surface many agents depend on, and documentation that must track the code. Unit tests alone can't prove what the app *renders*, and prose review can't prove docs still match reality. The gate is the single bar every change clears before it lands on `dev`.

## How it works

- **Real-browser E2E:** `test-support/browser-harness.js` exposes `withDashboard(fn)`, which boots the server and drives a real Edge/Chromium instance against the live DOM. UI behavior is proven by asserting what actually renders, not by mocking. Render tests are named `test-<feature>-e2e.js` and wired into `npm test`. It finds the browser in one place for all tests: Microsoft Edge on macOS, Edge, Chrome or Chromium on Linux, or what `FLOWBOARD_TEST_BROWSER` names. Before a run, build with `npx vite build`, and with `npm run build:plugin` in the repository root for the page inside OpenClaw. If the browser or a build is missing, the last lines of the test say `NOT TESTED`, and with `CI` set it fails.
- **Browser tests in CI:** the job `test` runs `npm test` on the oldest supported host, without a plugin build. It leaves the browser out on purpose (`FLOWBOARD_TEST_BROWSER=none`), and each browser test says so. The job `browser` runs them with `npm run test:browser` in the Edge of the runner, in several parts at once. Nobody keeps a list: a browser test is one that loads the harness, and `test-browser-harness.js` fails if a test is missing in `npm test` or in the parts.
- **Prototypes need an isolating browser:** the `test-design-prototype*-e2e.js` tests ask the browser itself whether it enforces `Connection-Allowlist` ([ADR-0052](../adr/0052-prototypes-run-only-with-proven-isolation.md)). If it does not, they fail and name its version, in CI and elsewhere: nobody could open a prototype in it.
- **Runtime guardrails:** `test-runtime-guardrails.mjs` enforces the frontend architecture invariants (no reintroduced `window.*` globals, one task-state mutation path) from [ADR-0026](../adr/0026-frontend-architecture-invariants.md).
- **Drift tests:** see [Docs-drift enforcement](docs-drift-enforcement.md) — mechanical checks that fail the gate when code and its documentation/registry diverge.
- **The gate:** `cd dashboard && npm test` must be green (suite exit 0) before commit. Browser tests can be timing-flaky; a single failure is re-run in isolation before being treated as real.

### T-443 boundary-to-browser coverage

Canonical work-state changes use a layered contract gate rather than a
frontend-only mock: pure helpers → HZL persistence/monitoring → Express API →
real rendered dashboard. The corresponding checks are
`test-work-state.js`, `test-work-state-backend.js`, `test-work-state-api.js`,
`test-work-state.mjs`, and `test-work-state-e2e.js`; the integrated `test`
script runs all five so the backend Retry/Clear routes and frontend controls
cannot drift apart. The backend manual Retry path is also covered against the
scheduler's `STALE_THRESHOLD_MINUTES`/default-30 threshold contract.

## Consequences

- New UI behavior should add or extend a `*-e2e.js` render test rather than rely on a unit test of a helper.
- The gate is the contract for landing; a red suite blocks the change.

## Where the code lives

- `dashboard/test-support/browser-harness.js` — `withDashboard`, reporter, browser detection.
- `dashboard/test-support/run-browser-tests.js` — `npm run test:browser`, also for one part (`-- --shard=1/3`); reports the time of each test.
- `dashboard/test-*-e2e.js` — render tests (reference: `test-kanban-sort-e2e.js`).
- `dashboard/test-runtime-guardrails.mjs`, the `dashboard/test-*-drift.js` family, and the `test` script in `dashboard/package.json`.
