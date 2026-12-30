# Agent Bridge & Task Execution

## Purpose

How agents work on FlowBoard tasks: the workflow-first protocol, the assignment, claim and lease rules, delegation.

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

Open questions show on the project overview and are answered with
`{ kind: "answer", questionId: <comment id> }`; read the task's comments when you
continue. One open question per decision. A question about what a design topic should say goes into the topic instead (`design`).

## Task Execution Protocol

The protocol is **soft and global**: a convention enforced by the API, not a scheduler.

### Workflow-First Path

1. **Start or resume work**
   `POST /api/workflows/start` with `{ agent, project, lease?, resumePolicy?, sessionKey? }`.
   This resumes your in-progress task or claims the next eligible open/backlog task. A task of yours that got subtasks is handled as a held parent (below). `alternates` names other eligible tasks briefly (`id`, `title`, `status`, `priority`); read one with `GET …/tasks/:id`.
   OpenClaw agents send this run's `sessionKey` when they take a task over, with `start` or `claim`: it binds that session to the project, so no separate activation is needed, and FlowBoard notes it as the conversation that works on the task. `start` then resumes the tasks of this conversation first; without one it takes over your running task from another conversation. Agents without a session key omit it.
2. **Checkpoint progress**
   `POST /api/projects/:name/tasks/:id/checkpoint` with `{ agent, message, progress?, sessionKey? }`. From another conversation, a checkpoint or `complete` with its `sessionKey` moves the task there.
3. **Finish or transfer**
   `POST /api/projects/:name/tasks/:id/complete` sends the task to review, where it waits for the user (Approval, below). To create follow-on or child work see Hand over and delegate.

Use `claim` for one specific task: a handoff package, a task the user names, or one you just created for the current request. Do not list tasks and pick one yourself where `start` does it.

### The assignment

`claim`, `workflows/start` and the handoff deliver the same `assignment`: `title`, `description` and `spec`, and for a subtask the same three of its parent in `parent`. `design` is the topic the task refers to, or `null`: load `design` before you work with it. Work from it.

- A spec over 10,000 characters is cut. The note in place names the URL of the whole file (`fullTextUrl`): read it.
- A missing description or spec blocks nothing. `mayBelongToAnotherTask: true` means: check that the spec fits before you follow it.
- **Re-read it after your conversation was summarized, and again before you complete the task:**
  `GET /api/projects/:name/tasks/:id/handoff?format=json` returns the current version in `assignment`, has no side effect and works in every status. Claiming your running task again returns it too and renews the lease. This includes the design topic: `design.content` is the version your task holds on to, `design.changes` what is newer.
- `sentBack` is there after the user rejected a deviation from a design topic: `topic` and `reason`. Work from it, also if the task refers to another topic now.
- It holds no comments or checkpoints: read `GET …/tasks/:id/comments` and `…/checkpoints` when you claim or resume. Comments are steering signals, not chat.

### Lifecycle

```
open/backlog → [start/claim] → in-progress → [checkpoint]* → [complete] → review → [approve: the user] → done
                                           → [release] → open or backlog, as before the claim
review → [reject] → in-progress
```

A rejected task is still yours: `start` resumes and claims it again. Claim before you checkpoint it.

### Behavioral Rules

For request bodies and status codes see `api-access` § Coordination.

- **Held parent** (a task that got subtasks while you held it): it stays yours while your claim stands. `workflows/start` resumes your other running task first. Else, while the parent's `workState` is `working`, it claims its next open subtask, or returns the parent itself and names the other open tasks in `alternates`. A paused, waiting or blocked parent lets start claim the next eligible task and comes back only when there is none. `heldParents` lists the parents you still have a claim on. Claiming your held parent again returns its current assignment and renews the lease; nothing is claimed anew, and a held parent never makes start fail.
- **Nothing to do on a parent yourself** (the subtasks are with others): set `workState: paused` on it (`PUT /api/projects/:name/tasks/:id`), and start moves on. Do not complete a parent while subtasks are open; it goes to review when the last one finishes.
- **Released parent**: it is no longer yours, and start does not bring it back. One sent back from review, with every subtask in `review` or `done`, goes to its previous worker, also if it was paused; that agent completes it without claiming it again.
- **Claim**: one agent at a time. `409` while another agent's lease runs; after it expired, claiming takes the task over (`start` never hands out another agent's running task). `403` if routed to another agent. Task dependencies are not enforced.
- **Claim before you work**: FlowBoard refuses `checkpoint` and `complete` on a task you have not claimed with `409 NOT_CLAIMED`. The refusal contains the claim call in `hint` and your refused checkpoint in `rejected`: claim, then resend it unchanged. Routing a task to you is not a claim. A parent task (one with subtasks) cannot be newly claimed, so orchestrators checkpoint it without a claim.
- **Checkpoint**: only the claiming agent. `progress` (integer 0–100) is stored with the checkpoint. A checkpoint on your own claim renews the lease to 20 minutes from now, also after it expired. After `complete` you can still add a closing checkpoint.
- **Checkpoint on commit (OpenClaw)**: a successful `git commit` whose subject contains the id of a task you hold (e.g. `(T-123)`) records a checkpoint automatically when the plugin option `commitCheckpoints` is on. Put the task id in commit subjects. This does not replace a closing checkpoint or `complete`.
- **Complete**: only the claiming agent. The task goes to `review`, never to `done`. If it has a design topic, send the result of your comparison with it (`design` § Check). `checksDue` in the answer says that the whole topic is to be compared now: do it, or have a fresh agent do it.
- **Release**: clears claim and lease and returns the task to `open` or `backlog`, also a held parent. Use it when you give the task up; for a blocked task set `workState` instead.
- **Route**: soft-assigns to an agent. The target still has to claim.
- **Approval**: `review` waits for the user. Call `/approve` or `/reject` only when the user, or a reviewer they named, decided so; never approve your own work, and do not set it to `done` with `PUT` either. Use `adminOverride` only when the user asks for it.
- **Work state**: set `workState: working` again when you continue. Claim, complete and release do not reset it, and `start` never hands out a `blocked` task that is `open` or `backlog`.

### Session end (shutdown contract)

When a working session ends — on project deactivation, or before you hand off after a substantial block of work — append one short `SESSIONS.md` entry:

```
POST /api/projects/:name/sessions
{ "agent": "<your-agent-id>", "summary": "what was done, key outcomes/blockers, next step", "title": "<optional short title>" }
```

One entry per session, not per task. The server adds a dated heading, newest first. Besides setting tasks to review, this is all you must write at shutdown; durable decisions go to `DECISIONS.md` when they are made, decisions on a design topic into the topic (`design`).

## Handoff Context

### Delegating FlowBoard Task Work

When you spawn or delegate another agent for FlowBoard work, do not write its prompt from memory. Fetch the handoff package:

`GET /api/projects/:name/tasks/:id/handoff?agentId=<target-agent-id>`

It returns Markdown with the marker `flowboard-handoff-contract: v1`: the official spawn preamble, with the assignment, checkpoints, comments, API calls and this startup contract (`?format=json` returns the context as data):

1. activate/check the project with `PUT /api/status { project, agentId, sessionKey }`, using your own session key (leave it out only if your runtime has none)
2. fetch bootstrap and lazy-load required rules
3. claim the exact task
4. write a first checkpoint
5. only then inspect or edit repository files
6. when complete, set the task to review and deactivate the project context of your own session only (`sessionKey`); persistent workers stay active only when the handoff or user explicitly says so

If you hold the task yourself, release it before another agent id claims it, or delegate a subtask.

Git and external actions follow the project's `## Agent Git Policy` / `## Git Policy` section in `PROJECT.md`. Without one, the package forbids commit, push, release, publish and external delivery unless the user explicitly asked for that action in the current task.

A short-lived task agent releases its own session after completion. Do not delete its agent row:

```json
PUT /api/status
{ "project": null, "agentId": "<target-agent-id>", "sessionKey": "<your-session-key>" }
```

Never send this without `sessionKey`: it would drop the agent-wide project that other sessions of the same agent id rely on. Without a session key, skip this step.

## Hand over and delegate

Both calls do not check who calls them: use them only for a task you hold. An `opId` makes a retry safe until the server restarts.

- `POST /api/workflows/handoff` `{ project, fromTaskId, title, agent? }`: the in-progress source goes to review and a follow-on task is created in `open`, routed to `agent`. Recent checkpoints of the source become a comment on it.
- `POST /api/workflows/delegate` `{ project, fromTaskId, title, agent?, pauseParent?, checkpoint?, noDepends? }`: creates a subtask of `fromTaskId`, so you then hold a parent (above). `noDepends: true` creates a top-level task instead. No dependency is added (`dependencyAdded` is `false`), and nothing enforces an order. **When every subtask is in review or done, the parent goes to review by itself and your claim ends**, also if paused: finish your own work on it before that, or give it its own subtask.

The new task has only a title. Add `description` or a spec before its agent claims it (`api-access`).

## Stuck Detection & Compliance

`GET /api/tasks/stuck` lists stale, lease-expired and routed-but-unclaimed tasks and refused unclaimed writes. See `compliance`.
