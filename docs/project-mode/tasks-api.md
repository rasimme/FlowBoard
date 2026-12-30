# Tasks API

## Purpose

Reference for FlowBoard's task API. All task changes go through it — never write HZL state directly. Tasks live in HZL (event-sourced SQLite), not in per-project files.

## New work

Before you create tasks for new work, suggest once to settle the design first and derive the tasks from it, also if the user asked for tasks. Do so only if all of this holds:

- You are talking with the user. A cron run, a subagent or an agent that took over a planned task suggests nothing, creates no topic and does not wait.
- The work needs two or more tasks, and it is open how the result should look or behave: you would have to ask the user or assume it.
- No design topic covers it (`GET /projects/:name/design`), and no main task of this work says `No design topic`.

Suggest nothing for a bug fix, a single task or maintenance without a visible change (updates, refactoring), nor if the user described the result exactly, expressly wants tasks without a design first, or started Specify.

- **Yes:** load `design`, write the topic with the user, propose its tasks and create them once the user agrees.
- **No, or the user goes on without it:** create the tasks right away, under one main task with `No design topic (<user>, <date>)` in its `description`. That holds for all of this work, also for later agents.
- **A topic covers it already:** use that one (`design`).

A topic is never required, and nothing waits for one. Create one only if the user wants it.

## Task Model

These are the names the API returns. The project is the `:name` in the path.

| Field | Notes |
|-------|-------|
| `id` | FlowBoard id (`T-042`, subtask `T-042-1`), the only id a path accepts; unknown is `404` |
| `title` | Max 128 chars |
| `status` | `backlog`, `open`, `in-progress`, `review`, `done`, `archived` (see [Kanban concept](../concepts/kanban.md)) |
| `priority` | `low`, `medium`, `high` |
| `description` | Max 16KB |
| `specFile` | The linked spec |
| `design` | The design topic the task refers to: `{ topic, version, element?, pinned, inheritedFrom? }` or `null` (see `design`). `pinned`: an agent took the task over with this version. Not the spec link |
| `designCheck` | The result on that topic the task was completed with: `{ topic, version, result, scope, agent, at }`, `null` while it is open or without a topic |
| `parentId`, `subtaskIds` | One level of nesting |
| `progress` | Parents only: `{ done, inProgress, total }` |
| `agent`, `claimedAt`, `leaseUntil` | A claim is live while `claimedAt` is set; `agent` stays afterwards as history |
| `routedAgent` | Soft assignment |
| `workState` | `working`, `waiting`, `blocked`, `paused` |
| `workStateDetails` | `reason`, `waitingFor`, `responsible`, `checkAgainAt` (ISO-8601 with timezone, offset within ±14:00; it only schedules a re-check), `setAt` (set by the server); absent values are `null`. `responsible` is not a claim |
| `tags` | Max 100; `milestone:<name>` feeds the milestones widget |
| `links`, `dependsOn` | Read-only here; dependencies are not enforced |
| `trashedAt` | Set while in the trash |
| `staleAfterMinutes` | Stale threshold for this task, overrides `STALE_THRESHOLD_MINUTES` |

A task listed as `T-007.dup_<suffix>` shares its stored id with another one. Adding a subtask to it or linking a spec answers `409 DUPLICATE_TASK_ID`; move or re-parent it to give it an id of its own.

Titles and descriptions are UTF-8 in their natural spelling: do not transliterate them to ASCII (`files` § Content Encoding).

## Endpoints

Base: `http://localhost:18700/api`

Write requests with a body must send `Content-Type: application/json` (`415 CONTENT_TYPE_REQUIRED` otherwise). A body over 100 KB is `413`; context uploads and the spec `PUT` take more.

### Task CRUD

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/projects/:name/tasks` | List. Query: `?status=` (unknown value is 400), `?tag=`, `?includeArchived=true`, `?exceptionReview=`, `?structureReview=`. Includes trashed tasks: skip those with `trashedAt` |
| `GET` | `/projects/:name/tasks/:id` | One task, archived ones too |
| `POST` | `/projects/:name/tasks` | Create |
| `PUT` | `/projects/:name/tasks/:id` | Update |
| `DELETE` | `/projects/:name/tasks/:id` | Delete (below) |

### Create Task

Agents may create tasks directly. For new work see § New work first.

```
POST /projects/:name/tasks
```

| Field | Notes |
|-------|-------|
| `title` | **Required**, max 128 chars |
| `description` | Short context |
| `spec` | Spec markdown, written as `specs/<taskId>-*.md` in the same call. All or nothing |
| `priority` | `low`, `medium` (default), `high`; legacy `critical` becomes `high` |
| `parentId` | Creates a subtask (`T-042-1`), which takes the parent's priority |
| `status` | Default `backlog` |
| `workState`, `workStateDetails`, `staleAfterMinutes` | Optional |
| `tags` | string[] |
| `design` | `{ topic, version?, element? }`, such as `{ "topic": "D-001" }`: the design topic the task is for. Without `version` the current one |

The retired `blocked` is `400`; other fields are ignored. The answer is `{ ok, task }`, with `warnings` if you sent `design`: what could not be used is named there, the task is saved anyway.

**Parent and subtasks in one request:** `{ "parent": { ... }, "subtasks": [ ... ] }` with 1–50 subtasks. Each item takes `title`, `description`, `spec`, `priority`, `status`, `tags` and `design`; a subtask keeps its own priority or inherits the parent's. All or nothing; use it for structured work. A failed spec is `500 SPEC_WRITE_FAILED`; `leftoverTaskIds` names tasks to remove before a retry.

**Subtasks:** one level only. A parent task (with subtasks) cannot be newly claimed — claim subtasks instead. The agent that already holds one can claim it again to get its assignment (`agent-bridge`, held parent). When every subtask is in `review` or `done`, the parent goes to `review`, never to `done`.

### Task discipline and structure review

A project's `taskDiscipline` is `list`, `standard` or `development` (`GET/PUT /projects/:name/task-discipline`). Form never blocks creation. On `standard` and `development` a new task (never a later `PUT`) may get `structureReview { status, reviewer, reviewedAt, reasons }` for `missing_description` or `title_pattern` (a bare verb stub). A later `PUT` that fixes the cause removes the reason. `POST /projects/:name/tasks/:id/structure-review` acknowledges a pending one (no human credential needed; a second call is `409`). `reviewed` is a human's explicit "fine as is": acknowledge only when the user decides so.

Specify is optional (`specify`), and `governance/mode` is not a task-creation gate.

### Update Task

```
PUT /projects/:name/tasks/:id
```

| Field | Notes |
|-------|-------|
| `title`, `description`, `priority` | A parent's new priority applies to its subtasks |
| `expected` | Optional `{ title, description }` you read: `409 TASK_TEXT_CHANGED` if the text is another one by now. Send it when you replace a text |
| `status` | Rules below |
| `workState`, `workStateDetails` | `workStateDetails` replaces the whole object |
| `tags` | Replaces the whole list |
| `specFile` | Link an existing file in `specs/` or `context/`, or `null`. Spec text: see `files` |
| `design` | `{ topic, version?, element? }` replaces the whole reference, `null` removes the task's own. The same topic without `version` keeps the version |
| `trashedAt` | ISO time moves to the trash, `null` restores |
| `agent` | Only `null` (clears it) |
| `order`, `staleAfterMinutes`, `completed` | Board rank; threshold; date, set automatically on `done` |

No claim is needed. Other fields are ignored (`parentId`: use `/parent`), and the retired `blocked` is `400`.

Status rules: `review → done` is `409`, use `/approve`. Leaving `done` for `open`, `backlog`, `in-progress` or `review` is `409` without `adminOverride: true` and a `reason`. Changing a claimed task's status with another `actor` is `403 NOT_OWNER`. `review` and `done` end the claim. `review` waits for the user: never set your own work to `done`, and use `adminOverride` only when the user asks for it.

### Description vs spec

- **`description`** — one paragraph on the task: what it is and why. Most non-trivial tasks should have one.
- **Spec** — the detailed plan (Goal, Done-When checklist, approach) for complex or multi-step work. Pass `spec` on create, or add and change it later (`files` § Spec Index). Never written by hand.

**If you are about to write more than a paragraph into `description`, you are writing a spec.** Nothing marks a missing spec (T-464).

### Delete, trash, archive

- **Archive** (`status: archived`): top-level tasks only, once all subtasks are `done` or `archived`; they are archived with it, and restored with it only.
- **Trash** (`trashedAt`): restorable. Trashing a parent leaves its subtasks where they are.
- **Delete** (`DELETE`): permanent, no undo — only when the user explicitly asks. A parent needs `?mode=keep-children`, or `?mode=all` with body `{ "confirmation": "delete-task-cascade" }`. The task's own spec goes with it; shared specs and `context/` files stay.
- **Empty trash:** permanently deletes every trashed task of the project, also ones you did not trash. No undo — only when the user explicitly asks. `DELETE /projects/:name/tasks/trash` with `{ "confirmation": "empty-trash" }`.

### Coordination

The default protocol is in `agent-bridge`.

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/workflows/start` | `{ agent, project, lease?, resumePolicy?, sessionKey? }` — resume or claim; returns `assignment` |
| `POST` | `/workflows/handoff` | `{ project, fromTaskId, title, agent? }` — source to review, create follow-on |
| `POST` | `/workflows/delegate` | `{ project, fromTaskId, title, agent?, pauseParent?, checkpoint?, noDepends? }` |

Paths below start with `/projects/:name/tasks/:id`.

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `…/claim` | `{ agent, lease?, sessionKey? }` (`lease` in minutes, default 30). Sets `in-progress`, returns `task` and `assignment`. `409` another agent's lease runs, `403` routed elsewhere, `400` not claimable (`review`, `done`, in the trash) |
| `GET` | `…/handoff` | Markdown package for spawning; `?format=json` returns `assignment` and context |
| `POST` | `…/checkpoint` | `{ agent, message, progress?, sessionKey? }`. `message` holds at most 256 characters (`400` with `limit` and `length`: nothing was saved, send it again shorter); longer text goes in a comment |
| `POST` | `…/complete` | `{ agent, sessionKey?, design? }` — to `review`. `design`: `{ result, version, scope?, note? }`, for a task with a design topic (`design` § Check). `checksDue` in the answer: compare the whole topic now |
| `POST` | `…/release` | `{ agent, force? }` — back to `open` or `backlog` |
| `POST` | `…/comment` | `{ agent, message, kind?, questionId? }` (`author` instead of `agent` for people) |
| `POST` | `…/route` | `{ agent }`; empty clears |
| `POST` | `…/approve` | `{ actor?, reason? }` — `review → done`. Only on the user's or their reviewer's decision, never your own work |
| `POST` | `…/reject` | `{ actor?, reason, target? }` — same rule as `approve`; `reason` required; `target` `in-progress` (default) or `blocked`. `409` unless in `review` |
| `POST` | `…/move` | `{ toProject }` — top-level task with subtasks; new ids, specs move along, `design` references are removed |
| `POST` | `…/parent` | `{ parentId }` (`null` detaches); new id |
| `GET` | `…/checkpoints`, `…/comments`, `…/events` | History |
| `POST` | `…/stuck-indicator/retry`, `…/stuck-indicator/clear` | Re-evaluate or clear the stuck signal (use these, not a `PUT`); lifecycle and work state stay |

`GET /tasks/stuck?staleThreshold=` covers all projects (`compliance`).

Rules:
- Only the claiming agent may checkpoint or complete (`403 NOT_OWNER`); `release` alone accepts `force: true`.
- `checkpoint` and `complete` on an unclaimed task are `409 NOT_CLAIMED`; the body names the claim call (`hint`), the rules section (`rules`) and echoes a refused checkpoint (`rejected`). Parent tasks, `handoff`, `delegate` and `PUT` are not gated (T-526, ADR-0043).
- An expired lease lets another agent claim the task.
- The stuck signal (`stuckIndicator`) is cleared by checkpoints, work-state edits, release, review and completion. It never changes status or work state.

## Project & Agent State

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/projects` | The only way to create a project |
| `GET` | `/projects` | List projects with task counts |
| `GET` | `/status` | `?agentId=` plus optional `&sessionKey=` |
| `PUT` | `/status` | `{ project, agentId }` plus optional `sessionKey` |
| `GET` | `/agents` | Agents, their active projects and session bindings |

Active project is context loading, not access control. It is stored per agent; an optional `sessionKey` (the OpenClaw session key of the run) adds a binding for one session (ADR-0039):

- `GET` resolves **session → agent → null**, returns `binding` (`session`, `agent` or `null`) and echoes `sessionKey`.
- `PUT` with `sessionKey` writes only that session's binding; `project: null` removes it, and the agent-level project applies again.
- A successful `claim`, or a `start` that holds a task, binds the session and reports `sessionBinding`. `checkpoint` and `complete` only refresh an existing binding. None of these changes the agent-level project.
- `sessionKey` is at most 256 characters without control characters (`400`). It is **context, never authorization**. Without it everything works agent-wide.
- Session bindings expire after the idle TTL, like agent activations; the agent-level project then applies.

Agent ids are stable, lowercase kebab-case, at most 64 characters; placeholders and workspace or replay ids are `400`.

A new project gets `PROJECT.md`, `SESSIONS.md`, `DECISIONS.md`, `context/` and `specs/`; creating it does not activate it.
