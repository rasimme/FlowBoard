# Project Files

## Purpose

Defines the standard file structure and conventions for FlowBoard projects. Each project lives at `~/.openclaw/projects/<name>/`.

## File Split

| File | Purpose | Character |
|------|---------|-----------|
| `PROJECT.md` | Stable project map: goal, scope, background, repo/files, durable constraints | Slim, task-neutral |
| `SESSIONS.md` | Historical session log | Append-only timeline; not current truth |
| `DECISIONS.md` | Durable decisions for the whole project; those on one design topic are in the topic | Why-records, rarely deleted |
| `design/D-*.md` | Design topics: what the result should be (see `design`) | Kept current, optional |
| `canvas.json` | Legacy spatial-idea store — canvas state is DB-backed since T-344 (ADR-0025); file exists only in unmigrated projects or as `.pre-db.bak` backup | API-managed, never hand-edited (see canvas-and-notes.md) |

## Which file takes what

| Content | Place |
|---------|-------|
| What an area should be in the end: behavior, limits, screens, parts | Design topic, `design/D-<number>-<name>.md` |
| How one task is done and when it is finished | The task's spec, in `specs/` |
| Reference material: research, architecture and implementation notes | `context/` |
| A decision on one topic | That topic, under Decisions |
| A decision for the whole project | `DECISIONS.md` |
| Stable facts and rules everyone needs from the start | `PROJECT.md` |
| An architecture decision on a code base that keeps ADRs | An ADR in the code repo |

- Record a decision once and refer to it from the other places.
- Where a spec contradicts the topic of its task, the topic wins; tell the user.
- Topics are optional. Without a topic for it, a decision goes to `DECISIONS.md`.
- **Topic or spec?** If it is still open what several tasks should lead to, a topic comes first if the user wants one (`api-access` § New work). How one task is done goes in its spec, with or without a topic. Specify writes specs and tasks, never a topic.

## The files

### PROJECT.md

Stable project knowledge. Should be readable in isolation and explain what the project is, without describing current task state. Contains:

- Project goal / one-liner
- Git repo reference (if applicable)
- Tech stack summary
- Stable constraints, scope, background, and important project files
- **Project-specific development rules** — a `## Development rules` section is the
  canonical home for how to develop *this* project (branch/commit flow, build &
  test gate, where shared-file changes go, what must never be committed, deploy
  steps). Because runtime injection and `GET /api/projects/:name/files/PROJECT.md`
  (JSON `content`, or the compatibility bootstrap) deliver `PROJECT.md`, these rules reach anyone working on the project without living in
  the repo's public agent file. The scaffold seeds the section stub.
- Injected context carries `PROJECT.md` inside a delimited untrusted-data block;
  headings that look like FlowBoard's own context headers are neutralized there.
  A file that does not fit (OpenClaw's bootstrap limit, at most 20,000
  characters for the whole document) loses whole sections, rule sections
  (development, Git, security, release, deployment, approval, safety) last, and
  the missing ones are named.
  Keep the file short and its sections small; read the full file via
  `files/PROJECT.md` when the injected copy says it is incomplete. The
  compatibility bootstrap carries up to 12,000 characters of it, also in whole
  sections (with `?rules=full`: the first 12,000 characters).
- A project bundle import keeps the bundle's `PROJECT.md` as
  `context/imported-PROJECT.md` unless the import explicitly opts in
  (`importProjectMd=true`); review it before moving content into `PROJECT.md`.

**Not for:** current task focus, next implementation steps, claims, priorities, status labels, session history, decision rationale, task lists, specs.

Operational work lives in FlowBoard/HZL tasks. Fetch current state live via `POST /api/workflows/start` to resume/claim work or `GET /api/projects/:name/tasks` to inspect it. Injected context, bootstrap snapshots, and conversation history are not current task truth; `PROJECT.md` is stable project knowledge, not current work.

### SESSIONS.md

Historical log of work sessions. Each entry records:
- Date and agent
- What was done
- Key outcomes or blockers

Append-only. Old entries are not edited. `SESSIONS.md` may mention tasks historically, but it must not be used as the current task source of truth.

**When and how to write:** see `agent-bridge` § Session end.

### DECISIONS.md

Durable reasoning records for the whole project. Decisions on one design topic are in that topic. Each entry answers:
- What was decided
- Why (trade-offs, alternatives considered)
- When

Decisions persist across sessions. They're the "institutional memory" of the project.

**When to write:** append an entry immediately when a durable architecture, design or scope decision is made that no design topic covers — don't batch them for session end. Use a dated heading (`### YYYY-MM-DD — <title>`) with `**Decision:**` / `**Reasoning:**` / `**Alternatives:**` lines. Routine implementation choices that are obvious from the code don't belong here. The file API does not write `DECISIONS.md`: edit the file in the project directory.

## Context and Design Directories

`context/` holds reference material such as architecture notes, research and implementation notes. It is **lazy-loaded**: read it when relevant, not on every session start. `design/` holds design topics and their images (see `design`) and is there from the first topic on. Task specs live in `specs/`.

## Content Encoding

Project files are UTF-8 text. Human-readable content keeps the natural
orthography of the user, project and source material: accents, umlauts,
typographic punctuation, CJK characters and other Unicode text are preserved.
FlowBoard does not force any language, and agents must not apply generic
ASCII-only defaults to notes, specs, PROJECT.md, SESSIONS.md, DECISIONS.md or
context Markdown.

ASCII-oriented text is still correct for technical surfaces that require it:
slugs, filenames, URLs, JSON keys, environment variables, code, shell commands
and protocol identifiers. Do not blindly replace `ae`, `oe`, `ue` or `ss` in
existing content; report suspicious transliteration or mojibake first and let a
human or a scoped migration decide the fix.

## File API (read/write)

Agents can read and write project files through the API instead of the shell:

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/projects/:name/files` | List files. `?includeHidden=true` also returns the operational/non-Markdown files that are hidden by default. |
| `GET` | `/api/projects/:name/files/<path>` | Read one file (JSON envelope; text is in `content`). |
| `PUT` | `/api/projects/:name/files/<path>` | Write a file. Body: `{ content, expectedVersion }`. |
| `DELETE` | `/api/projects/:name/files/<path>` | Delete a file. |
| `POST` | `/api/projects/:name/files/context` | Upload a file into `context/`. Body: `{ filename, content }` — `.md` only, **409** on duplicate. |
| `POST` | `/api/projects/:name/files/design` | The same for the file of a design topic, into `design/`. **409** too if the folder has another spelling, such as `Design/`. |

**Write boundary:** `PUT`/`DELETE` only succeed under `context/`, `design/` and `specs/`. Writing anywhere else (e.g. `PROJECT.md`) returns **403** — those files are owned by their conventions, not edited ad hoc. The boundary is checked on the resolved path: a path with `.`/`..` or empty segments (also percent-encoded), a backslash, or a symlink that leaves the area is refused with **403** as well. And **spec files are still never written by hand**: create and change them through `/api/projects/:name/specs/:taskId` (see Spec Index below), not through the file `PUT`. The one exception is a file that route refuses as not the task's own (**409** `SPEC_NOT_OWN`): it is a shared document, so change it with the file `PUT`.

**Changing an existing file:** always send `expectedVersion`, the `version` its `GET` returned (an opaque string — send it back unchanged). If the file changed since, the answer is **409** with the current `version` and nothing is written: read again and redo your edit. A new file needs no `expectedVersion`.

Size limits apply: files are read up to 5 MB (a spec linked to a task up to 15 MB) and a write request (file `PUT`, spec `POST`) may be up to 100 KB, Markdown uploads up to 5 MB and the spec `PUT` up to 15 MB. Larger payloads are rejected (`413`).

## Spec Index

Spec files live under `specs/` and are **never written by hand** — create them
via `POST /api/projects/{project}/specs/{taskId}` (or pass `spec` to the task
create call), which assigns the canonical name `specs/{taskId}-{slug}.md`,
links the file to the task, and updates the index. `POST` takes `{ content? }` (without it a template is written) and answers `409 SPEC_EXISTS` when the task already has a spec. An assignment carries the first 10,000 characters of a spec, then names the whole file. `specs/_index.json` maps
FlowBoard task IDs to spec file paths:
```json
{
  "T-042": "specs/T-042-auth-flow.md",
  "T-043": "specs/T-043-data-model.md"
}
```

### Changing a spec

Read it with `GET /api/projects/{project}/files/<specFile>` — the answer carries
`content` and `version` — then send the whole new text:

```
PUT /api/projects/{project}/specs/{taskId}
{ "content": "<new markdown>", "expectedVersion": "<version you read>" }
```

The link and the file name stay. `expectedVersion` is required: **400** without
it, **409** `SPEC_VERSION_CONFLICT` when the spec changed since you read it.
Both change nothing and name the current `version`. After a conflict, read the
spec again and redo your edit on the new text. A task without a spec answers
**404** — create it with `POST`.

Only the task's own spec is changed this way. A linked `context/` document, or a
file that another task links too, answers **409** `SPEC_NOT_OWN`: it is a shared
document, so edit it with the file API, sending `expectedVersion`.

## Project Registry & State

Project registry and per-agent active-project state are DB-backed (m005+). For endpoints and DB details, see `tasks-api.md` § Project & Agent State.

**Migration note:** `ACTIVE-PROJECT.md` and `_index.md` may still exist as stale local artifacts from older installs. They are never authoritative when the FlowBoard API is available; trust `flowboard_projects` and `flowboard_agents` instead.
