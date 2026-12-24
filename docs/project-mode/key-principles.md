# Key Principles

## Purpose

The load-bearing invariants behind Project Mode. If a behavior contradicts one of these, the behavior is wrong.

## Principles

### 1. Active project = context loading, not access control

Activating a project determines what context the agent fetches from the bootstrap endpoint or receives via runtime injection. It does **not** restrict:
- reading files in other projects
- creating tasks in other projects
- ad-hoc cross-project work

Only switch the active project when the main focus of work actually changes.

### 2. Canonical state is DB-backed

Project registry (`flowboard_projects`) and per-agent active-project state (`flowboard_agents`) live in FlowBoard's DB-backed runtime. Legacy files (`ACTIVE-PROJECT.md`, `_index.md`, `SESSION-STATE.md`) are stale compatibility artifacts when present and must not override API state.

### 3. API-first for mutations

FlowBoard server owns all operational project/task mutations. Use the API for:
- project creation, activation, deactivation
- task CRUD, claim, checkpoint, complete, release
- spec and canvas changes (`files`, `canvas`)

Never edit state files directly. `POST /api/projects` is the canonical creation path — never `mkdir` + hand-scaffolded files.

Operational task truth comes from HZL through the Tasks API. Do not derive current work, claims, review state, priorities, or next steps from project Markdown.

### 4. Lazy-load capability docs

Injected run context carries the rules manifest and stable project knowledge; do not fetch status/bootstrap again when it is present. Without injection, fetch scoped status, the rules manifest, and `files/PROJECT.md` (JSON `content`). `/bootstrap` lists the rules without their texts. Only `/bootstrap?rules=full` bundles them all, a large fallback for a client that cannot make follow-up requests. Detailed operational docs (`tasks-api.md`, `canvas-and-notes.md`, `agent-bridge.md`, `hzl.md`, `specify-workflow.md`, `project-files.md`, `design.md`) are requested on demand via `GET /api/projects/{project}/rules/{section}`. Read deeper detail only when the task actually needs it.

The installed `AGENTS.md` snippet is only a minimal trigger. Do not put workflow, API schema, identity policy, HTTP parsing, or retry details into the snippet. Those contracts live in rule sections and are protected by snippet-doctor tests.

Before changing snippets, bootstrap injection, rule loading, or agent-runtime contracts, read ADR-0005, `docs/concepts/lazy-loading.md`, and the relevant task spec/ADR first. Then add or update a regression test for the decision you are relying on.

### 5. File roles do not bleed

| File | Role |
|------|------|
| `PROJECT.md` | Stable project map: goal, scope, background, repos/files, durable constraints |
| `SESSIONS.md` | Historical session log (append-only; not current truth) |
| `DECISIONS.md` | Decisions for the whole project (durable why-records); those on one design topic are in the topic |
| `context/D-*.md` | Design topics: what the result should be, across tasks (`design`) |
| Other `context/*.md` | Detailed operational docs, lazy-loaded on demand |
| `specs/*.md` | Task/feature specs, linked from tasks |

Keep these roles strict. See `files` for the full conventions.
