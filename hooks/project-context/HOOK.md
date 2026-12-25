---
name: project-context
description: "Live-injects the active-project bootstrap (Identity + rules manifest + static task lookup directive + PROJECT.md) into bootstrapFiles on every agent run"
metadata: { "openclaw": { "emoji": "📋", "events": ["agent:bootstrap"], "requires": { "config": ["workspace.dir"] } } }
---

# Project Context Hook

Injects a `FLOWBOARD.md` entry into OpenClaw's bootstrap-files array
with a freshly built document on every agent run. The single source of
truth is the FlowBoard DB (`flowboard_agents.active_project`), read via
the local API.

## What It Does

1. Listens to `agent:bootstrap` (fires before every agent run; covers
   all session boundaries including `/new`, `/reset`, gateway startup,
   compaction-after, daily reset, idle expiry, and project activation
   via `PUT /api/status`).
2. Derives the canonical `agentId` from the workspace directory name
   (`workspace-<id>` → `<id>`, plain `workspace` → `main`).
3. Resolves the active project from the FlowBoard API (`GET /api/status`),
   passing `&sessionKey=` when the event context supplies one.
   If the API is unreachable, the hook emits projectless context by default.
   Legacy `ACTIVE-PROJECT.md` fallback is opt-in only via
   `FLOWBOARD_ALLOW_ACTIVE_PROJECT_FILE_FALLBACK=true` for explicit migration
   recovery windows. An authoritative `null` from the API means "no project
   active" and never triggers the file fallback.
4. Builds the bootstrap document in memory:
   - `# Active Project: <name>` header, followed by a `Binding:` line
     when the server reports a binding (ADR-0039). The line is the same for both
     layers and says how to ask which one answers, so that a change of the layer
     alone leaves the document as it is. The raw session key is never written into the document.
   - `## Identity` section with the agent's canonical id
   - Rules manifest (lazy-load index — see `dashboard/rules-api.js`)
   - Static Task State directive: fetch tasks live via the workflow or Tasks API;
     history and earlier tool results are stale, and Markdown is never a task source
   - Embedded `PROJECT.md` from `~/.openclaw/projects/<name>/` as task-neutral project knowledge,
     fitted to OpenClaw's bootstrap limit (see **Size**)
5. Puts a `FLOWBOARD.md` entry (path `<workspaceDir>/FLOWBOARD.md`) into
   `event.context.bootstrapFiles`. An entry that already has that name or
   path is replaced; otherwise one is appended. No other entry is touched —
   in particular a workspace's own `BOOTSTRAP.md` is left alone.
6. Agent fetches individual rule sections on demand via
   `GET /api/projects/:name/rules/:section` — rule bodies live in
   `docs/project-mode/*.md`.

## Consumed context fields

From `event.context` (all optional unless noted):

| Field | Use |
|---|---|
| `bootstrapFiles` | **Required.** The mutable array the hook adds `FLOWBOARD.md` to; the hook returns early if it is absent. |
| `workspaceDir` | Canonical `agentId` source (`workspace-<id>` → `<id>`), and the path of the injected entry. |
| `agentId` | Fallback identity when no id can be derived from the workspace; `main` if neither is available (T-168 precedence, unchanged). |
| `sessionKey` | Forwarded to `GET /api/status` as `&sessionKey=` so a session-scoped binding answers this run (ADR-0039). Dropped when empty, non-string, over 256 characters, or containing control characters. It is context, never authorization, and is never rendered into the bootstrap text. |
| `cfg` | Only `bootstrapMaxChars` and `bootstrapTotalMaxChars` are read (see **Size**). |
| `pluginConfig` | Merged over the plugin defaults (`dashboardBaseUrl`, `projectsDir`). |

`sessionId` is not consumed.

## Why agent:bootstrap (and not command:new / command:reset)

Earlier versions of this hook subscribed to `command:new`,
`command:reset`, `gateway:startup`, and `session:compact:after`, and
wrote `BOOTSTRAP.md` to disk. That covered explicit session boundaries
but missed:

- **Daily reset** (default 4:00 local) — creates a new `sessionId`
  without firing `command:new`.
- **Idle expiry** — same, on the next message after the idle window.
- **Project activation via `PUT /api/status`** — pure DB write, no
  command event.

`agent:bootstrap` fires once before every agent run and exposes
`event.context.bootstrapFiles` as a mutable array — exactly the pattern
the bundled `bootstrap-extra-files` hook uses to inject extra files.
Live-injecting from the canonical DB on every run guarantees the
bootstrap matches the current project binding, removes the file-write hot path,
and eliminates the cache↔projection drift class of bugs.

## Why the entry is called FLOWBOARD.md

OpenClaw reserves `BOOTSTRAP.md` for its one-shot onboarding file. Once a
workspace has finished setup, core drops a `BOOTSTRAP.md` entry at
`<workspaceDir>/BOOTSTRAP.md` again *after* the `agent:bootstrap` hooks have
run, and it strips any context file whose basename is `BOOTSTRAP.md` unless
bootstrap mode is `full`. Up to T-501 the hook injected its document under
that name, so the project context never reached the prompt on a set-up
workspace. The hook now uses its own name and never modifies `BOOTSTRAP.md`.
The regression test `dashboard/test-hook-core-bootstrap-filter.mjs` re-runs
both core rules against the injected entry.

**Which sessions see it.** On OpenClaw 2026.9 and newer, core re-applies its
per-session allowlists after the hooks: subagent runs keep only `AGENTS.md`
and cron runs keep only `AGENTS.md`, `SOUL.md`, `IDENTITY.md` and `USER.md`.
`FLOWBOARD.md` therefore reaches main, direct and group sessions; subagents
receive their FlowBoard work through the handoff package instead. On older
hosts the allowlists run before the hooks, so every run type sees it.

**Size.** OpenClaw cuts the middle out of a context file that is over its
limit, so the hook builds `FLOWBOARD.md` to fit.

- **Limit.** `bootstrapMaxChars` and `bootstrapTotalMaxChars` are read from
  `event.context.cfg`, resolved as OpenClaw does: the agent's own entry
  (`agents.entries.<id>`, older `agents.list[]`) before `agents.defaults`.
  Without a usable value the documented defaults apply, which are OpenClaw's
  own: **20000** per file, **60000** in total. The files loaded before
  `FLOWBOARD.md` count against the total. Nothing else is read from the config.
- **Reserve.** The document stays 5 percent, at most 500 characters, below the
  effective limit.
- **Ceiling.** `FLOWBOARD.md` is never longer than **20000** characters, also
  when the configured limit is higher. OpenClaw appends some files after it that
  the hook never sees, such as the `AGENTS.md` of a session's working directory;
  a limit raised for one of those must not let `FLOWBOARD.md` grow and take their
  room in the total. 20000 is OpenClaw's own default per file.
- **`USER.md`.** From OpenClaw 2026.8.1 on, at most 4000 characters of it count.
  The hook applies that only when it knows the running version, which the plugin
  registration passes on (`api.runtime.version`). Otherwise, and for
  pre-releases, the file counts in full: the document may then be shorter than
  necessary, never too long.
- **Whole sections.** `PROJECT.md` is injected completely when it fits. Otherwise
  whole sections are left out, never parts of one. A section runs from one
  heading (`#` or underlined) to the next; text before the first heading is a
  section too. Headings inside code blocks, HTML comments and front matter do
  not count. Each missing section is named where it is missing, and the text
  above the untrusted block gives the count and the address of the whole file.
  A file that is one large section is therefore left out completely. An omitted
  heading longer than 300 characters is not repeated above its kept subsections.
- **Names.** Every omitted rule section is named, also inside an omitted section.
  Other missing sections are named up to 40 percent of the limit (at most 3000
  characters of names); below a section that is named, "(with its subsections)"
  stands for them. What exceeds that is only counted ("and 12 more"). If the
  names of the rule sections alone would take half of the space for
  `PROJECT.md`, they are counted like the others.
- **Order.** Rule sections (next point) are left out last;
  otherwise earlier sections are preferred over later ones. A section that is
  too large is skipped, so smaller ones after it can still be included.
- **What counts as a rule section.** A heuristic on the heading text, English and
  German: `git`, `commit`, `branch`, `security`, `privacy`, `secrets`,
  `credentials`, `rules`, `guidelines`, `conventions`, `contributing`,
  `development`/`developer`/`coding`/`dev` followed by `workflow`, `process` or
  `standards`, `release` (not "release notes", "history" or "log"), `deploy`,
  `deployment`, `approval`, `safety`, words containing `freigabe`, words ending
  in `regel(n)` or `richtlinie(n)`, and words starting with `sicherheit` or
  `datenschutz`. Subsections inherit it, except from the document title. A heading that is not recognised is treated like any other
  section; nothing else changes.
- **Very small limits.** When nothing of `PROJECT.md` fits beside the full
  header, the rules manifest and the other header texts shrink to their
  addresses. Below roughly 1000 characters even that does not fit and OpenClaw
  truncates.
- **Very large files.** Above 200,000 characters or 5,000 headings (the latter
  only if the file does not fit anyway) no content and no names are given, only
  the address. The files API serves up to 5 MB.
- **Look-alikes.** A line in `PROJECT.md` that starts like a note of FlowBoard's
  (`[FlowBoard: …`) is marked as file text.
- **Run time.** The hook renders synchronously before every run, so the work is
  linear in the size of the file, also for hostile input.


The hook warns once per process when it leaves sections out, with counts and
limit only, never content.

**Prompt-cache stability.** With unchanged agent id, active project, binding,
rules manifest, limits, and `PROJECT.md`, the document is byte-identical across
runs. Other bootstrap files only matter when the total limit is what binds.
The hook never requests the Tasks API, and task changes cannot change the
bootstrap text. No timestamps or task counters are embedded; there is no
last-good context cache. The `/bootstrap` API remains a separate surface.

## Failure Modes

- **Status API unreachable**: emits the transient `# Active Project: Unknown`
  header and identity, asking the agent to retry without inferring a project.
  `ACTIVE-PROJECT.md` fallback is available only when
  `FLOWBOARD_ALLOW_ACTIVE_PROJECT_FILE_FALLBACK=true` is set for a migration
  recovery window. No last-good cache is used.
- **No active project**: injects the explicit `# No Active Project` header and
  Identity section, including session-scoped activation guidance.
- **Build error**: leaves `bootstrapFiles` untouched (whatever the
  workspace loader found stands), logs a warning. Never throws.

## References

- Spec: `specs/T-168-hook-lifecycle-coverage.md` (T-168-3)
- ADR: `docs/adr/0039-session-scoped-project-binding.md` (session-scoped binding)
- Bundled reference pattern: `src/hooks/bundled/bootstrap-extra-files/handler.ts`
- Type: `WorkspaceBootstrapFile` in `src/agents/workspace.ts`
