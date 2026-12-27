# Kanban

## What

The Kanban board is FlowBoard's primary work surface — a five-column view (`Backlog`, `Open`, `In Progress`, `Review`, `Done`) where tasks move through their lifecycle. Each task can have subtasks (one level of nesting), can be claimed by an agent (with a lease), carries a canonical work state (`working`, `waiting`, `blocked`, or `paused`) in addition to its lifecycle, can carry a priority (`low`/`medium`/`high`), and can be soft-deleted into a trash bin before permanent removal.

The board is the same view for humans (dashboard UI) and agents (REST API). A drag-and-drop in the UI and a `PUT /api/projects/:name/tasks/:id` body call hit the same lifecycle code path.

## Why

Two tensions shape every decision in this surface.

**Multi-agent collaboration vs. single-board simplicity.** Many agents working the same project need a single, shared canonical view of who is working on what. Per-user boards or per-agent queues would fragment that view. A single shared board with explicit lease ownership (`tasks_current.agent` + `lease_until`) gives every agent and the human the same picture without coordination protocol.

**Visual workflow vs. event-sourced truth.** Kanban as a UX is fundamentally about state and transitions — drag a card, status changes. But the data layer (HZL) is event-sourced; statuses are derived from event history. The Kanban model is the *materialized projection* on top of an immutable event log. That gives lossless audit (every move is a recorded event) without making the UI care about events.

The lifecycle states themselves were chosen for the agent-collaboration use case rather than mirroring traditional Kanban (which often uses `Todo` / `Doing` / `Done`). The five states encode an agent-aware workflow: `Backlog` (planned, not yet ready to start), `Open` (ready to claim), `In Progress` (claimed and being worked), `Review` (work submitted, awaiting acceptance), `Done` (accepted). The split between `In Progress` and `Review` is load-bearing — it's where multi-agent handoff happens (one agent finishes, another reviews).

## How

The board's state model has four orthogonal axes plus a soft-delete pointer.

**Status (one of 6).** `backlog`, `open`, `in-progress`, `review`, `done`, `archived`. The UI shows the first five as columns; `archived` is hidden by default and surfaced only via a toggle. Status transitions are arbitrary in the API (any → any, validated only against the enum), but the UI presents the natural left-to-right flow. Two transitions have side effects:

- → `review` or `done` while claimed: auto-releases the lease (preserves `agent` for attribution but clears `claimed_at` and `lease_until`).
- → `done` from `archived`: explicit unarchive event in the HZL log.

**Priority (one of 3).** `low`, `medium`, `high`. Internally stored as a 0–2 integer in HZL's `priority` column; mapped to the strings on read. Legacy rows stored as `critical` (3) read as `high` and converge to `high` on the next write; the API normalizes a submitted `critical` to `high` and rejects other unknown values (T-246-8). New top-level tasks default to `medium`. New subtasks **inherit the parent's priority** at creation time and cannot diverge later.

**Work state (four values).** `workState` is orthogonal to the lifecycle column: `working`, `waiting`, `blocked`, or `paused`. The detail panel edits it without moving the task between columns. `workStateDetails` carries optional `reason`, `waitingFor`, `responsible`, and `checkAgainAt` context; `setAt` is server-owned. The legacy top-level `blocked` boolean was retired server-side (T-452-7): it is neither accepted nor returned by the API. `working`/Active is the invisible default state (no chip, no label); `waiting`/`blocked`/`paused` render as an icon + label.

In the DetailPanel, the agent (who holds the claim) and the work state are shown as one combined "combo chip" (T-452-1/2/3) rather than two separate controls — clicking either half opens the matching popover (claim actions, or the work-state picker). On subtask cards, a dedicated `BlockedChip` still renders a neutral, lock-icon pill when the canonical state is `blocked`; it reads `workState`, never the retired boolean.

On create/update, any client-supplied `setAt` is ignored (valid or malformed)
and replaced by the server's write timestamp. Reads always expose all five
detail keys, with absent values represented as `null`.

A task may also carry one transient structured stuck indicator. In the DetailPanel it renders as a single merged **attention banner** (T-452-8, `AttentionWarning.jsx`) in the header — facts-only, one dismiss ("x"), no action buttons of its own (Waiting/Blocked/Paused already live in the combo chip, and a redundant "Retry" would just duplicate the scheduler's own re-evaluation). An indicator whose only reason is `waiting` or `blocked` renders no banner, because the chip says it already (T-543-29); `checkAgainAt` then stands in a quiet line. It is updated in place by monitoring, not a comment or historical resolution entry. `detectedAt` identifies the start of the current incident and remains stable across re-evaluations. The dismiss action is wired to the backend's explicit `POST` action descriptors for the exact project/task routes `/api/projects/{project}/tasks/{id}/stuck-indicator/{clear|retry}`; those non-destructive actions return a complete canonical task. The UI never synthesizes a work-state PUT or dismisses the indicator only in local state. During a rolling backend integration, missing or generic descriptors deliberately leave the banner hidden.

**Claim / lease (three fields).** `agent` is the holder; `claimed_at` is when the claim happened; `lease_until` is when the claim expires (default 30 minutes from claim). Once `lease_until` passes, the task is *stale* and can be reclaimed by anyone (the original `agent` field is preserved until a successful re-claim happens). Checkpoints (`POST .../checkpoint`) reset the lease timer.

**Routed agent (independent of claim).** `routedAgent` is a *pre-assignment* — a hint that this task is intended for a specific agent. While set, only that agent can claim. Routing is set via `POST .../route` and is independent of the current claim holder. Use case: the UI assigns a task to `dev-botti` before it's `Open`; when `dev-botti` later opens its session, only it can pick up the work.

**Subtasks (one level only).** A task with `parentId` set is a subtask. The server rejects creating a subtask under a subtask — the depth is hard-capped at one. The motivation: the natural graph for FlowBoard work is *epic → tasks*, not arbitrary trees. Three levels deep means no one knows where to look.

Subtask IDs follow the parent: `T-128-1`, `T-128-2`, etc. Subtask numbering is per-parent; numbering gaps from deletions are not reused. Parent's status is *recalculated* on every subtask status change (T-299): while any subtask still has work left (`open`/`backlog`/`in-progress`), the parent is `in-progress` (promoted from `open`/`backlog` as soon as one subtask starts); once **every** subtask is `review` or `done`, the parent transitions to `review`. The parent never auto-completes — `review` → `done` is the human approve action.

**Soft-delete (`trashedAt`).** Deleting a task sets `trashedAt` to an ISO timestamp; the task disappears from the board but the row stays in the DB. A separate `DELETE /api/projects/:name/tasks/trash` empties the trash permanently. This is the only destructive operation that requires no confirmation prompt — the soft-delete step *is* the confirmation.

## Consequences

- **Optimistic UI with server reconciliation.** A drag-and-drop in the UI immediately updates the local state and fires the API call; on failure, the UI reverts and shows a toast. Same pattern for status changes via the picker. The API is the source of truth, the UI is the projection.
- **Lease expiry is silent.** A claimed task whose lease passed is *de facto* released — anyone can claim. The original holder is not notified. This avoids the multi-agent deadlock where one stuck agent blocks everyone else; the trade-off is that a long-running task without checkpoints can be lost mid-work. The convention is: any agent doing work longer than ~20 minutes should checkpoint regularly.
- **Status-without-claim is allowed.** A task can be in `In Progress` with no `agent` set (e.g. after auto-release on lease expiry). The UI shows this as an "abandoned" card and offers either re-claim or move-to-Review.
- **Subtask completion rolls up.** Completing the last subtask transitions the parent to `Review`, not `Done` — accepting the work is still an explicit step. This catches the failure mode where one subtask was missed but its sibling-completion silently completes the parent.
- **`Done` is not the end.** Tasks in `Done` can be moved back to any earlier state (re-opening), or moved to `Archived` (hidden but preserved), or soft-deleted (`trashedAt`). The HZL event log captures every transition, so the audit trail survives all of these.
- **Multi-agent visibility is structural.** The UI's per-task agent chip and the active-agents bar both read from `tasks_current.agent` and `flowboard_agents` directly. There is no separate "presence" or "online" signal — *who is holding a lease* is the presence signal. An idle agent has no claims, so they're not visible on the board until they pick something up. The active-agents bar (project-local, above the board) lists one row per claiming agent with the claimed task's title, its subtask progress, and a lease-health dot (`current`/`stale`/`expired`, shared logic with the per-card indicators); a popover per row lists every claim that agent holds, each with its own relative-time-since-checkpoint.
- **Archived ≠ Trashed.** Archived is "this work is done and irrelevant for current planning, but I want it in the record." Trashed is "this should not have existed, hide it pending purge." Both preserve the row; only Trash → Empty removes it.

## Code

- `dashboard/hzl-service.js` — task lifecycle: `createTask`, `updateTask`, `claimTask`, `releaseTask`, `completeTask`, `addCheckpoint`, `routeTask`, `archiveTask`, `purgeTrash`. The 6-status enum lives in `VALID_STATUSES`; `FB_TO_HZL` / `HZL_TO_FB` map between FlowBoard's UI vocabulary and HZL's internal status names.
- `dashboard/src/pages/TasksView.jsx` — the board view. `STATUS_KEYS` defines the column order (`backlog`, `open`, `in-progress`, `review`, `done`); `STATUS_LABELS` is the UI vocabulary.
- `dashboard/src/components/DetailPanel.jsx` — per-task drawer with lifecycle/status and work-state pickers, claim/release controls, comment thread, checkpoints, and the attention banner. `WaitsFor.jsx` with `src/utils/waitsFor.mjs` shows the tasks named in `waitingFor`.
- `dashboard/src/components/AgentChip.jsx`, `PriorityPill.jsx` — visual primitives for the per-task metadata. `ClaimStateLine.jsx` (agent half) and `WorkStateChip.jsx`/`WorkStatePopover.jsx` (state half) make up the DetailPanel combo chip; `BlockedChip.jsx` is the card-level equivalent for subtasks; `AttentionWarning.jsx` renders the merged banner; `ActiveAgentsBar.jsx` renders the per-project claim list above the board.
- `dashboard/server.js` — endpoints under `/api/projects/:name/tasks/...` and `/api/projects/:name/tasks/:id/...`.
- HZL backend (external dependency `hzl-core`) — the event store and projection engine. `tasks_current` is its materialized view.

## See also

- [Multi-Agent Model](multi-agent-model.md) — what `tasks_current.agent` means in the cross-cutting picture, and how claims interact with `flowboard_agents`
- [HZL Event Sourcing](hzl-event-sourcing.md) — the event store and `tasks_current` materialization (planned, T-200-4)
- [Tasks API reference](../reference/api/tasks.md) — endpoint shapes for everything described here
- T-199-1 (backlog) — foundation ADR for the HZL Task-Bridge that anchors this surface
