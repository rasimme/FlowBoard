# Stuck-Task Detection & Notifications

## What it is

A background check that finds tasks which have quietly stalled and nudges someone about them, without spamming the same task repeatedly.

## Why it exists

In a multi-agent board, work can stall silently: an agent claims a task and stops checkpointing, a lease expires, or a task is routed to an agent that never claims it. Nothing is "wrong" enough to error, but the work is stuck. A periodic check turns that invisible stall into an explicit signal.

## How it works

- **What counts as stuck** (from `getStuckTasks()`): `in-progress` with no checkpoint past a staleness threshold (per-task `staleAfterMinutes` overrides the global default), an **expired lease**, **routed-but-not-claimed** (a handoff-contract violation — see [agent bridge](../project-mode/agent-bridge.md)), or an actionable `waiting`/`blocked` state. A due `paused.checkAgainAt` is a nudge/re-evaluation signal; it never changes the task state.
- **Two views, one source:** the API endpoint `GET /api/tasks/stuck` returns *all* currently-stuck tasks (for dashboards). The scheduler calls `getNotifiableStuckTasks()` every ~5 minutes — the same set passed through **notification guards** so a task isn't re-notified every cycle — exposed as `GET /api/tasks/notifiable-stuck`.
- **Delivery** goes out through the OpenClaw gateway. Notification routing distinguishes **waking the actively-claiming agent** (so it can resume its own task) from **notifying a human operator** — the two are deliberately separable, so an agent can be re-prodded even when no operator channel is configured. The historical `agent` soft chip is never an owner; routing requires `claimedAt`.

- **A refused checkpoint is named (T-437).** An agent can take a checkpoint for done that was refused with `400`, for example because it was too long. The server keeps one note per task (time, reason, length, never the text) beside the events, in `hzl_local_meta` of the cache database. The reminder, the indicator and `GET /api/tasks/stuck` carry it, until a checkpoint succeeds or the task is completed. Attempts of agents that do not work on the task are not noted here.

## Consequences

- Stalls surface as a notification and in the overview `stall-detection` ("Momentum") widget instead of going unnoticed.
- Tuning is per-task (`staleAfterMinutes`) or global; the guard window prevents notification storms.

## Where the code lives

- `dashboard/hzl-service.js` — `getStuckTasks()` and `getNotifiableStuckTasks()` (guard-filtered).
- `dashboard/server.js` — `GET /api/tasks/stuck`, `GET /api/tasks/notifiable-stuck`.
- `dashboard/rejected-checkpoint.js` — what makes a checkpoint invalid, and the note about it.
- Tests: `dashboard/test-compliance-detection.js`, `dashboard/test-stuck-notifications.js`, `dashboard/test-rejected-checkpoint.js`.

## Canonical work state and transient indicators (T-443)

The task lifecycle remains `open → in-progress → review → done`.  It is
augmented by the canonical `workState` value `working`, `waiting`, `blocked`,
or `paused`, persisted in `metadata.flowboard.workState`.  The companion
`workStateDetails` object is returned with the stable keys `reason`,
`waitingFor`, `responsible`, `checkAgainAt`, and `setAt`; absent values are
`null`. The retired top-level `blocked` Boolean is not part of the API; use
`workState: "blocked"` for the canonical blocked state. Existing stored
Boolean values are migrated to the canonical state and removed.

`setAt` is server-owned. A client-supplied value is ignored on create/update,
including malformed values, and the server stamps the canonical write time;
legacy read normalization may preserve an existing stored timestamp.

Stuck monitoring persists one structured `stuckIndicator` in the same task
metadata.  Re-evaluation updates that key in place and never appends reminder
comments.  Checkpoints, recovery/work-state edits, release, review, and
completion clear the indicator; a future `checkAgainAt` only schedules a
re-evaluation and cannot change lifecycle, ownership, or work state.

Delivery is deduplicated per task with persisted notification timestamps and a
capped exponential backoff. Only the configured `FLOWBOARD_WAKE_AGENT` is
bundled into the safe `/hooks/wake` channel; other OpenClaw or external owners
receive pull-based board/status attention, and unowned work is bundled into one
operator escalation on the dedicated non-live session key. Clearing an
indicator also resets its notification/backoff state, so a new incident is
immediately eligible.

`checkAgainAt` writes require an ISO-8601 date-time with an explicit timezone.
Offsets are limited to ±14:00, with minute `00` at the ±14 boundary; invalid
values return HTTP 400 and never change the task.

The dashboard may use the explicit non-destructive actions returned in
`stuckIndicator.actions`: `POST
/api/projects/:name/tasks/:id/stuck-indicator/retry` performs an immediate
task-scoped re-evaluation, while `POST
/api/projects/:name/tasks/:id/stuck-indicator/clear` clears only the transient
indicator and resets its notification/backoff metadata. Neither action changes
lifecycle, `workState`, or `workStateDetails`, appends a comment, or wakes an
agent. The descriptors are encoded and bound to the exact project and task;
clients must not invent a generic PUT fallback.

## Integration and coverage

The work-state contract is tested at each boundary and then through the
integrated dashboard:

- `dashboard/test-work-state.js` covers pure-state normalization and datetime
  validation.
- `dashboard/test-work-state-backend.js` covers persistence, legacy read
  repair, migration, lifecycle clearing, notification/backoff deduplication,
  ownership routing, action descriptors, and the scheduler-threshold manual
  retry rule.
- `dashboard/test-work-state-api.js` covers canonical task responses, atomic
  contradiction rejection, project/task-bound Retry and Clear routes, and
  legacy writes over HTTP.
- `dashboard/test-work-state.mjs` covers the frontend contract boundary;
  `dashboard/test-work-state-e2e.js` proves the picker and living indicator in
  the rendered browser UI without synthesizing a lifecycle update.

The merge gate runs all backend and frontend work-state tests from the single
`dashboard/package.json` `test` script. The backend scheduler and manual Retry
share `STALE_THRESHOLD_MINUTES` (default `30`), while the general stuck-list
read endpoint retains its documented legacy default of `10` for compatibility.
