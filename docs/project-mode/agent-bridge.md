# Agent Bridge & Task Execution

## Purpose

How agents interact with FlowBoard tasks at runtime - the workflow-first execution protocol, claim/lease semantics, and handoff behavior for multi-agent and ACP-spawned work.

## Task state of record: FlowBoard

FlowBoard is the state of record for FlowBoard tasks. Do not mirror FlowBoard tasks into the
OpenClaw Workboard — link instead. Never auto-create a Workboard card for a FlowBoard task, and
never treat a card's column as evidence about a task's status: the task's status is whatever
FlowBoard says it is. A Workboard card may carry a link to a FlowBoard task
(`/plugin?plugin=flowboard&id=flowboard&p.project=<name>&p.task=<id>`, or the dashboard URL) and
defers to FlowBoard for everything else. See
[ADR-0038](../adr/0038-workboard-coexistence-flowboard-canonical.md).

## Asking the human (T-307)

When you need a decision or information only the human has, post a typed
comment on the task instead of stalling or guessing:

```
POST /api/projects/:name/tasks/:id/comment
{ "agent": "<you>", "message": "<the question>", "kind": "question" }
```

Open questions surface on the project overview (agent-questions widget)
and are answered with `{ kind: "answer", questionId: <comment id> }` —
the answer lands on the task's activity feed; poll the comments or just
continue when your next session picks the task back up. Don't re-ask:
one open question per decision.

## Task Execution Protocol

The protocol is **soft and global** - it is a convention enforced by the API, not a hard scheduler.

Agents should use the workflow endpoints for normal execution. The primitive endpoints still exist, but they are fallback/debug tools.

### Workflow-First Path

1. **Start or resume work**
   `POST /api/workflows/start` with `{ agent, project, lease?, resumePolicy?, sessionKey? }`.
   This either refreshes/resumes the agent's in-progress task or claims the next eligible open/backlog task. A task of yours that got subtasks is handled as a held parent (below).
   OpenClaw agents send this run's `sessionKey`: a start that holds a task binds that session to the project, so no separate activation is needed to work on a task. Agents without a session key omit it.
2. **Checkpoint progress**
   `POST /api/projects/:name/tasks/:id/checkpoint` with `{ agent, message, progress? }`.
3. **Finish or transfer**
   Use `POST /api/projects/:name/tasks/:id/complete` for normal completion into review.
   Use `POST /api/workflows/handoff` to complete the source and create follow-on work.
   Use `POST /api/workflows/delegate` to create delegated child work and optionally pause the parent.

Manual "list open tasks, choose one, then claim" should only be used when the workflow endpoint is unavailable or the user explicitly needs a custom selection.

### Lifecycle

```
open/backlog → [workflow start] → in-progress → [checkpoint]* → [complete] → review
                                            → [workflow handoff] → review + follow-on open
                                            → [workflow delegate] → child open, parent optionally blocked
                                            → [release] → open
```

### Behavioral Rules

For concrete endpoint shapes and request bodies, see `tasks-api.md` § Coordination Primitives.

- **Workflow start**: Default entry point. Resumes in-progress work for the agent or atomically claims the next eligible task.
- **Held parent** (a task that got subtasks while you held it): it stays yours while your claim stands. `workflows/start` resumes your other running task first. Else, while the parent's `workState` is `working`, it claims its next open subtask, or returns the parent itself and names the other open tasks in `alternates`. A paused, waiting or blocked parent lets start claim the next eligible task and comes back only when there is none. `heldParents` lists the parents you still have a claim on. Claiming your held parent again returns its current assignment and renews the lease; nothing is claimed anew, and a held parent never makes start fail.
- **Nothing to do on a parent yourself** (the subtasks are with others): set `workState: paused` on it (`PUT /api/projects/:name/tasks/:id`), and start moves on. Do not complete a parent while subtasks are open; it goes to review when the last one finishes.
- **Released parent**: it is no longer yours, and start does not bring it back. One sent back from review, with every subtask in `review` or `done`, goes to its previous worker, also if it was paused; that agent completes it without claiming it again.
- **Claim**: Primitive ownership operation. Only one agent at a time. Rejects if already claimed (409) unless lease expired. Rejects if routed to different agent (403). Rejects if dependencies incomplete.
- **Checkpoint on commit (OpenClaw)**: a successful `git commit` whose subject contains the id of a task you hold (e.g. `(T-123)`) records a checkpoint automatically when the plugin option `commitCheckpoints` is on. Put the task id in commit subjects. This does not replace a closing checkpoint or `complete`.
- **Claim before you work**: Claim the task (or get it from `POST /api/workflows/start`) before your first checkpoint. FlowBoard refuses `checkpoint` and `complete` on a task you have not claimed with `409 NOT_CLAIMED`. The refusal contains the exact claim call in `hint` and your refused checkpoint in `rejected`: claim, then resend it unchanged. Routing a task to you is not a claim. Exception: a parent task (one with subtasks) cannot be newly claimed, so orchestrators checkpoint it without a claim.
- **Checkpoint**: Only the claiming agent can checkpoint. Progress (0–100) updates the task. Checkpoints are append-only. A checkpoint on your own claim renews its lease, even after it expired. After `complete` you can still add a closing checkpoint.
- **Complete**: Only the claiming agent. Triggers parent status recalculation for subtasks.
- **Release**: Returns task to `ready`, clears agent and lease. Use when blocked or reassigning.
- **Route**: Soft-assigns to a specific agent. Does NOT auto-claim — target still needs to claim.
- **Comments**: Append-only steering signals, not chat. Agents should read comments when claiming or resuming.

### Session end (shutdown contract)

When a working session ends — on project deactivation, or after a substantial block of work before handing off — append one short `SESSIONS.md` entry:

```
POST /api/projects/:name/sessions
{ "agent": "<your-agent-id>", "summary": "what was done, key outcomes/blockers, next step", "title": "<optional short title>" }
```

One entry per session, not per task. The server prepends a dated, newest-first heading (`### YYYY-MM-DD — <title|agent>`); entries are append-only and never edited. This is the only thing an agent must write at shutdown beyond setting its tasks to `review`/`done`. Durable decisions go to `DECISIONS.md` immediately when made, not here. A session-end hook may call this endpoint automatically so the log is captured even when a session ends silently (idle deactivation).

## Handoff Context

The `/handoff` endpoint returns structured context for spawning a coding agent (CC, Codex, etc.): task title, description, spec content, recent checkpoints/comments, and parent context if subtask. Used to construct ACP spawn payloads.

### Delegating FlowBoard Task Work

When you spawn or delegate another agent for FlowBoard project work, do not create a free-form prompt from memory. First fetch the task handoff package:

`GET /api/projects/:name/tasks/:id/handoff?agentId=<target-agent-id>`

The markdown handoff package is the official spawn preamble. It contains the audit marker `flowboard-handoff-contract: v1` and a mandatory startup contract for the spawned agent:

1. activate/check the project with `PUT /api/status { project, agentId, sessionKey }`, using your own session key (leave it out only if your runtime has none)
2. fetch bootstrap and lazy-load required rules
3. claim the exact task
4. write a first checkpoint
5. only then inspect or edit repository files
6. when complete, set the task to review and deactivate the project context of your own session only (`sessionKey`), unless explicitly configured as a persistent worker; without a session key, skip this step

All localhost FlowBoard API calls must use a local-capable tool such as shell/curl/node. Do not use external web-fetch/browser tools for `127.0.0.1` or `localhost`.

Git and external-action behavior is policy-driven. The handoff package first looks for a project-level `## Agent Git Policy` / `## Git Policy` section, then falls back to the conservative default: no `git commit`, `git push`, release, publish, or external delivery commands unless the user explicitly asked for that action in the current task. This keeps FlowBoard safe by default without forcing one installation's workflow onto every project.

Short-lived delegated task agents release the project of their own session after completion:

```json
PUT /api/status
{
  "project": null,
  "agentId": "<target-agent-id>",
  "sessionKey": "<your-session-key>"
}
```

Never send this without `sessionKey`: `project: null` then drops the agent-wide project that other sessions of the same agent id rely on. Do not delete the agent row for normal completion; deactivation preserves attribution/history while removing the agent from the active project context. Persistent orchestrators or long-lived workers may stay active only when the handoff or user explicitly says so.

#### Minimal-Snippet Contract

AGENTS.md snippets stay minimal and only tell agents to consult FlowBoard when a project is active. This rule section and the handoff package carry the delegation details.

**The Contract:**
- AGENTS.md trigger is ≤30 lines total
- **Trigger only**: injected-context detection, scoped status fallback, lightweight project-context fetch, rule/task pointers
- **Never embed**: delegation endpoints, workflow details, HTTP protocol, error handling, retry logic
- **All details in rules/**: agent-bridge (task execution), api-access (endpoint reference), error-handling (recovery)
- **Detection**: `snippets-doctor` validates constraint violations at lint/CI time

**Why Minimal:**
- Smaller footprint for agents to parse at startup
- Clear separation: snippets are shallow triggers, rules are deep operational detail
- Safer to iterate rules without agents carrying stale instructions
- Easier to detect contract drift if the snippet grows

### Spawn-Wrapper Utility (T-263)

The `buildSpawnPrompt()` function (in `dashboard/hzl-service.js`) combines a handoff package with custom spawn instructions. Use it when programmatically building prompts for agent delegation:

```js
const hzlService = require('./hzl-service.js');

// Simple: handoff only (no custom instructions)
const spawnPrompt = hzlService.buildSpawnPrompt('flowboard', 'T-262-5');

// With custom task instructions
const spawnPrompt = hzlService.buildSpawnPrompt(
  'flowboard',
  'T-262-5',
  'Implement the session handoff endpoint and add error handling for invalid project names',
  { targetAgentId: 'agent-xyz' }
);
```

The function always returns the handoff package followed by custom instructions (if provided). The handoff contract marker `flowboard-handoff-contract: v1` is always at the start so spawned agents can detect and follow the startup contract.

**Parameters:**
- `project` — project name (e.g., `'flowboard'`)
- `taskId` — task ID (e.g., `'T-262-5'`)
- `customPrompt` — optional spawn instructions; whitespace-only treated as empty (default: `''`)
- `options` — optional: `{ apiBase, targetAgentId, maxSpecSize, ... }`; forwarded to `buildHandoffMarkdown()`

**Returns:** Markdown string with handoff prepended to custom instructions.

## Stuck Detection & Compliance (T-263-4)

The `/tasks/stuck` endpoint returns cross-project tasks that are:
- `in_progress` with no checkpoint beyond a threshold (stale)
- with an expired lease (expired)
- **routed to an agent but not yet claimed** (routed-unclaimed) — indicates handoff contract violation

Separately, `stuck.rejectedUnclaimed` lists checkpoint/complete calls refused
with `NOT_CLAIMED` in the last 24 hours (per agent and task). It is a
compliance signal, not a stuck task, and never triggers a reminder.

See `compliance.md` for detailed compliance monitoring, health metrics, and troubleshooting.

## Multi-Agent Patterns

### Sequential Handoff
Agent A completes task → follow-on task created (via workflow `handoff`) → Agent B claims.

### Delegation
Agent A creates subtask (via workflow `delegate`) → routes to Agent B → optionally pauses parent until subtask completes.

### Steal (Expired Lease)
If Agent A's lease expires, Agent B can claim the task. The original agent loses ownership.

## HZL Workflow Integration

The three hzl-core workflows (`start`, `handoff`, `delegate`) are the normal FlowBoard runtime contract:

- **start**: Find and claim the next task for an agent (with resume logic for interrupted work)
- **handoff**: Complete current task + create follow-on in one atomic operation, carrying checkpoint context
- **delegate**: Create child task + optional dependency + optional parent pause

`handoff` and `delegate` support `opId` for safe retries without double-execution. FlowBoard exposes `start` as a resumable/claim-next operation and keeps primitive endpoints available for explicit edge cases.

## Frontend Runtime Bridge (`appStateBridge`)

Since Phase 6 (T-129), the legacy Vanilla JS runtime (`app.js`) coexists with the React shell via a **bridge boundary** — `dashboard/src/state/appStateBridge.mjs`. This is the *only* module allowed to read or write `window.appState.tasks`, and the only place that owns:

- **`getTasks()` / `setTasks()` / `replaceTasks()`** — task state access from React
- **`getCurrentProject()`** — project context from the legacy runtime
- **`notify()`** — signals React to re-render (dispatches `appstate:change` event or calls `window._notifyReact`)
- **`refreshTasks()`** — fetches current tasks from the API and pushes them into `appState`, then notifies React

**Contract:**

| Access | Owner | Path |
|---|---|---|
| Read `appState.tasks` | React components through `appStateBridge` only | `getTasks()` / `replaceTasks()` / `refreshTasks()` |
| Write `appState.tasks` | `taskMutations` (via `setTasks`) or legacy `app.js` (direct) | `appStateBridge.setTasks()` → `window.appState.tasks = [...]` |
| Trigger React re-render | `appStateBridge.notify()` | `window._notifyReact()` or `CustomEvent('appstate:change')` |
| Read current project | React components through `appStateBridge` only | `getCurrentProject()` |

**Why it exists:**

1. The legacy `app.js` still owns `window.appState` — React cannot mutate it directly.
2. `taskMutations.mjs` is browser-independent — all `window` access goes through the bridge.
3. `notify()` abstracts two notification paths (direct callback + custom event) so React state stays in sync regardless of how the API response arrives.
4. The bridge makes it safe to migrate individual components incrementally — a component never knows whether the task data came from an API call by the legacy runtime or by React itself.

**Code:** `dashboard/src/state/appStateBridge.mjs` — see also [ADR-0019](../adr/0019-frontend-runtime-foundation.md) and [Frontend Runtime concept](../concepts/frontend-runtime.md).
