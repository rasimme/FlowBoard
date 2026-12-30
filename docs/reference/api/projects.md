# Projects Endpoints

Project CRUD + the bootstrap and rules endpoints used by external agents to fetch context. HZL is always enabled in current FlowBoard releases.

## `GET /api/projects`

Lists every project with task counts and derived activity. Per-agent active-project state is not included here — read `/api/agents` or `/api/status?agentId=<id>` for that (ADR-0003).

**Response 200:**

```json
{
  "ok": true,
  "projects": [
    {
      "name": "flowboard", "displayName": "FlowBoard", "archived": false, "group": null, "order": 0,
      "taskCounts": {"backlog": 12, "in-progress": 3, "review": 4, "done": 80},
      "activity": {
        "active": true,
        "lastActivityAt": "2026-11-17T13:16:19.226Z",
        "claims": 1,
        "sessions": 2,
        "agents": ["claude-code", "dev-agent"]
      }
    }
  ]
}
```

`activity` (T-529, [ADR-0044](../../adr/0044-project-activity-from-live-claims-and-recent-bindings.md)) is derived on the server:

- `active` — `true` when an agent holds a live claim in the project (task `in-progress`, claimed, lease not expired) or a session binding or agent-wide binding points at it and was seen within `FLOWBOARD_PROJECT_ACTIVITY_WINDOW_MINUTES` (default 30). Archived projects are never active.
- `lastActivityAt` — newest claim time, last checkpoint or binding `last_seen` over those sources; `null` when inactive.
- `claims` — number of live claims; `sessions` — number of recent bindings (session-scoped plus agent-wide).
- `agents` — agent ids behind those claims and bindings, deduplicated and sorted.

The dashboard uses it for the sidebar activity dot and to pick the start project. The same objects appear in the dashboard snapshot (`GET /api/dashboard/snapshot/v1`).

## `POST /api/projects`

Create a new project.

**Body:**

```json
{
  "name": "myproject",
  "displayName": "My Project",
  "group": "personal",
  "taskDiscipline": "standard"
}
```

`taskDiscipline` is optional (`list`, `standard`, or `development`; an unknown
value normalizes to the default `list`). When omitted, the server derives an
initial value from `name`/`displayName`/`description`/`group`: a keyword
match for coding-shaped terms (repo, backend, api, deploy, …) suggests
`development`, a match for docs/coordination-shaped terms (docs, research,
mission, multi-agent, …) suggests `standard`, and anything else defaults to
`list`. This is a one-time starting point, not a lock — change it later via
`GET|PUT /api/projects/:name/task-discipline` (see [tasks.md](tasks.md)).

**Response 201:** `{"project": {<created project>}, "warnings"?: [...]}`
**400** validation error. **409** duplicate name. **501** if HZL is not enabled. **503** `VERSIONS_UNAVAILABLE` if design topic versions stored under that name cannot be set aside; nothing is created.

## `GET /api/projects/drift`

Read-only operator listing of names that exist in the `flowboard_projects` metadata table or as a `projects/<name>/` filesystem dir but have no canonical HZL `project_created` event. An empty array means the system is consistent. This endpoint follows FlowBoard's normal auth model: loopback is trusted for the single-operator local deployment, and exposed deployments should use Telegram/JWT auth with `AUTH_ALWAYS=true`. See [ADR-0017](../../adr/0017-project-drift-and-heal.md) for the architectural context.

**Response 200:** `{"drift": [{"name": "<slug>", "sources": ["metadata"|"filesystem", ...]}, ...]}`

Hidden dirs (`.trash`, `.hzl`), tombstoned names, and dirs without a `PROJECT.md` marker are filtered out so the response only contains actionable items.

## `POST /api/projects/:name/heal`

Idempotent recovery: backfill the missing HZL `project_created` event (and, when needed, the missing metadata row) for a project that exists at the filesystem or metadata layer but is invisible to `GET /api/projects` because the canonical event is missing.

Unlike `POST /api/projects`, heal never throws `DUPLICATE` for already-present filesystem/metadata state — that is precisely the case it exists to repair. It explicitly does **not** scaffold `PROJECT.md`/`SESSIONS.md`/`DECISIONS.md` and does **not** overwrite an existing `display_name`.

**Body (all optional):**

```json
{
  "displayName": "My Project",
  "description": "..."
}
```

`displayName` is only honoured when no metadata row exists yet; an existing row's display name is preserved.

**Response 200:** `{"healed": <bool>, "project": {"name", "displayName", "status"}, "actions": ["hzl_event"|"metadata_row", ...]}`

`healed: false, actions: []` means the project was already fully registered (idempotent no-op).

**400** validation error on slug. **404** project absent at every layer (use `POST /api/projects` to create instead). **501** if HZL is not enabled.

## `PUT /api/projects/:name`

Update metadata: `displayName`, `archived`, `group`, `order`.

**Body:** any subset of those fields.

**Response 200:** `{"project": {<updated>}}`
**400** validation error. **404** project not found. **501** if HZL is not enabled.

## `DELETE /api/projects/:name?confirm=:name`

Hard-delete a project — a deliberately two-step, guarded operation (T-357/T-358):

1. The project must already be **archived** (`PUT { "archived": true }`, reversible). Deleting an active project returns **409** `NOT_ARCHIVED`.
2. `?confirm=<name>` must equal the path parameter, **and** an explicit acknowledgement is required — `?hardDelete=true` (or `{ "hardDelete": true }` in the body). Without it: **400** `HARD_DELETE_NOT_ACKNOWLEDGED`. (The project name alone is trivially known, so it isn't treated as proof of destructive intent — this stops "deactivate" from being one-shot-confused with permanent deletion.)

**Response 200:** `{"ok": true, "archivedTaskCount": <n>, "warnings"?: [...]}`
**400** missing/mismatched `confirm`, or missing `hardDelete` ack. **404** project not found. **409** not archived.

**Side effects:**
- Tombstones the project name; the folder moves to `.trash/<name>-<timestamp>/` — **recoverable** via restore below.
- Every `flowboard_agents` row pointing at this project is cleared (`active_project = null`).
- Until it is restored, every write below the project (`/api/projects/:name/…`) and every `/api/workflows/…` call with its name is a **404** `Project not found` (T-559).
- `warnings` with `archive tasks: …`: the project is deleted, but its tasks could not be archived. They still show up in the search. Restore the project and delete it again.

## `GET /api/projects/deleted`

Lists tombstoned (hard-deleted) projects so the UI can offer restore.

**Response 200:** `{"projects": [{ "name", "deletedAt", ... }]}`

## `POST /api/projects/:name/restore`

Reverses a hard-delete: moves its folder back from `.trash/`, gives its tasks back the status, claim and dates they had, and untombstones the project. A task that was archived or deleted before the project stays that way; a lease went on running. The project itself is active again, with its display name, group, order and settings (T-558); one that FlowBoard 5.4.3 or earlier deleted has its name as display name and no group. A deleted project stays restorable until the `.trash/` directory is cleared manually on disk.

**Response 200:** `{"ok": true, "restoredFrom": "<trash path>", "restoredTaskCount": 12, "warnings"?: [...]}`
**404** the project is not deleted. **503** `TASKS_NOT_RESTORED`: the tasks could not be written, for example because the database is locked. The project is still deleted; send the request again.

A project that FlowBoard 5.4.3 or earlier deleted gets the status of its tasks from their history (T-555), as far as that is certain: tasks that were archived together, right before the project was deleted and after the last task that was deleted by itself. The others stay archived, and `warnings` says how many. One that such a version has already restored is not repaired; its tasks are still there as archived.
**404** no tombstoned project by that name.

## `GET /api/projects/:name/bootstrap`

Returns the start document for a project: active-project header, the rules manifest with when to load which section, task state, and the project's `PROJECT.md`. Used by external agents. The rule texts are not in it; fetch them per section from `/rules/:section` (ADR-0048).

**Query:** `rules=full` (optional) embeds every rule section, for a client that cannot make follow-up requests. Any other value gives the default.

**`PROJECT.md`** stands in a delimited block of untrusted data. By default at most 12,000 characters of it are included, in whole sections: a file that is longer loses sections, rule sections (development, Git, security, release, deployment, approval, safety) last. Each missing section is named where it is missing, and the text above the block gives the count and `GET /api/projects/:name/files/PROJECT.md`, which returns the whole file. Above 200,000 characters or 5,000 sections only that address is given. With `rules=full` the document is as before: the text is cut after 12,000 characters, possibly inside a section, with a note naming the same address.

**Response 200:** `text/markdown` (not JSON).
**503** `{"contextReady": false, "missingSections": [...]}` when `PROJECT.md` or a rule section cannot be read, with or without the parameter.

The hook for OpenClaw-managed agents does *not* call this endpoint — it uses `buildRulesManifest()` directly from `dashboard/rules-api.js`. See ADR-0001, the [Lazy Loading concept](../../concepts/lazy-loading.md).

## `GET /api/projects/:name/rules`

Lists available rule sections.

**Response 200:**

```json
{
  "ok": true,
  "manifest": "<markdown manifest>",
  "sections": [
    { "name": "commands",       "label": "Project commands (activate, deactivate, list)" },
    { "name": "api-access",     "label": "Task API — endpoints, task model, lifecycle" },
    { "name": "hzl",            "label": "HZL backend — event store, lease semantics, multi-agent state" },
    { "name": "canvas",         "label": "Canvas — ideas, spatial notes, promote-to-task" },
    { "name": "files",          "label": "Project file roles — PROJECT.md, context/, design/, specs/" },
    { "name": "design",         "label": "Design topics — what the result should be" },
    { "name": "specify",        "label": "Specify workflow — spec generation lifecycle" },
    { "name": "agent-bridge",   "label": "Agent bridge — claim/checkpoint/complete, handoff, multi-agent" },
    { "name": "error-handling", "label": "Error handling — missing files, inconsistency resolution, migration leftovers" },
    { "name": "key-principles", "label": "Key principles — API-first, DB-canonical, context-loading semantics" },
    { "name": "overview",       "label": "Overview — modular landing page, widget catalog, layout API" },
    { "name": "compliance",     "label": "Compliance — stuck/stale + routed-unclaimed detection, health metrics" }
  ]
}
```

## `GET /api/projects/:name/rules/:section`

Returns a single rule section's markdown.

**Response 200:** `text/markdown` body, the section content.
**404** if the section name is unknown.

Section names are public API; the underlying filenames in `docs/project-mode/` are private and may move (ADR-0005).

## See also

- [Lazy Loading concept](../../concepts/lazy-loading.md)
- [ADR-0001](../../adr/0001-live-inject-bootstrap.md)
- [ADR-0005](../../adr/0005-minimal-trigger-and-lazy-rules.md)

## Overview (T-305)

Per-project modular landing page (Server-Driven UI). The layout lives in
`overview.json` in the project directory and is validated against a trusted
widget registry — agents and the edit-mode UI write the same schema.

### GET /api/overview/widgets
Widget catalog (type, label, description, defaultSize, props) plus the named
presets (`default`, `coding`, `knowledge`, `mission`) and the grid contract
(12 columns, 88px row unit, 12px gutter).

### GET /api/projects/:name/overview
**200** `{ ok, overview }` — the stored config (`source: "file"`), or the
`default` preset (`source: "default"`) when no file exists or the
stored file no longer validates (`invalid` says why). Without a file, the answer for a
project with design topics also has the widget `design-stage` (T-557); nothing is
saved by that, and [ops](#post-apiprojectsnameoverviewops) start from the same layout.

### GET /api/projects/:name/export

Downloads a sanitized v1 project review bundle as a `.flowboard.json` file.
The response is read-only and contains only this project's portable metadata,
all current and archived tasks, linked specs, canvas, overview and selected
knowledge Markdown (`PROJECT.md`, `DECISIONS.md`, safe `context/*.md`, and
the [design topics](#design-topics-in-a-bundle) in `design/`).
Internal HZL identifiers, ownership, claims, leases, routes, sessions,
credentials, backups, hidden files and executables are excluded. Optional file
exclusions are recorded as deterministic `manifest.warnings` entries.

**200** `application/json` attachment with a safe filename. **404** if the
project does not exist. **500** if a canonical project read or linked spec
cannot be completed. Importing the artifact is a separate server-side
operation; this endpoint never mutates project files or task state.

Pass `?includeHistory=true` to opt in to portable task comments and
checkpoints. The default remains history-free. History entries preserve their
task FlowBoard ID, source-visible timestamp, text/message, progress, kind and
safe author label. Question/answer links use portable digest IDs; HZL event
row IDs, ULIDs, sessions, claims and leases are never exported. History is
scanned with the same value-blind secret scanner as canonical task content and
the export fails closed if credential-like content is found.

#### Design topics in a bundle

The texts of [design topics](design.md) are among the Markdown files, below
`design/`. A task has
its own reference as `design: { topic, version, element?, pinned }`; an inherited
one is inherited again after the import. Two optional sections hold the rest:

- `designTopics`: `[{ id, version }]`, the version each topic has.
- `designImages.images`: `[{ path, encoding: "base64", content }]`, the PNG, JPEG
  and WebP images and the [HTML prototypes](design.md#prototypes) the topics refer to,
  and those in `design/assets/D-<number>/` that no text refers to at the moment. Where
  there is not room for all, images go before prototypes.
- `designImages.omitted`: `[{ path, topic?, reason }]`, every image and file of a
  topic that is not in the bundle.

| `reason` | Meaning |
|---|---|
| `MISSING` | The file is not there, or cannot be read. |
| `OUTSIDE` | The reference leads out of `design/`, and not to Markdown in `context/` or `specs/`. |
| `NOT_AN_IMAGE`, `TOO_LARGE` | Its content is none of the three types, or over 5 MB. |
| `NOT_HTML`, `PROTOTYPE_TOO_LARGE` | A prototype that is no HTML in UTF-8, or over the limit for prototypes. |
| `NAME` | A name or folder that bundles do not carry, or another file has that name, apart from upper and lower case. |
| `SENSITIVE` | It contains credential-like text. In a prototype, what is embedded as base64 is not looked at. |
| `NO_ROOM` | With it, the bundle would be over the 72 MB an import accepts. |
| `FILE_TYPE` | Neither an image, a prototype nor Markdown, such as HTML in another place than prototypes. |
| `NO_TOPIC` | Its topic is not in the bundle, or no topic refers to it. |
| `NOT_INTERPRETED` | `path` is the topic itself: its text was not interpreted, so images it refers to outside its own folder are not known. |
| `NOT_IN_BUNDLE` | A Markdown file a topic refers to, such as a spec no task links; `manifest.warnings` can say more. In a preview also an image, if the bundle does not say why it is missing. |

A `path` that looks like a credential is given as `[redacted]`. The texts of
earlier versions, the results of design checks and the approvals of topics are never in
a bundle, not in its history either; what a person answered to such a result stays as a comment. The
screenshots of an open deviation come along as images of the topic, without the
deviation; `manifest.warnings` says so with `DESIGN_DEVIATIONS_LEFT_OUT`, and with
`DESIGN_REVIEWS_LEFT_OUT` how many topics were compared as a whole or approved here. If the
version of a topic is not known at the moment, `manifest.warnings` names the topic
with `DESIGN_VERSION_UNKNOWN`. Reading the topics for an export records a new text
as a version, like every other read. A topic that is changed on disk at that very
moment ends the export with `PROJECT_CHANGED`; ask again.

FlowBoard 5.4.3, which has no design topics, does not know the directory `design/`
and refuses a bundle with topics: **422** with `IMPORT_PATH_FORBIDDEN` for each of
those files, and nothing is imported. It does not say why. The reason is the warning
`DESIGN_NEEDS_TOPIC_SUPPORT` in `manifest.warnings`, which the export dialog of the
exporting version shows.

Of the directory `design/`, a bundle has the files of topics, their images, and the
Markdown files there that a topic links to, as a reference or in its text. A name like
that of a topic on a directory or a symbolic link does not count. Every other file
stays out, also in a project without topics, whose `design/` need not be FlowBoard's.
For Markdown files, `manifest.warnings` says so once with `DESIGN_FILES_LEFT_OUT`:
their number and up to 20 names. Hidden files are not counted, and files of other
types are not mentioned.

### POST /api/projects/:name/export

Explicitly retries a reviewed export when canonical project content contains
credential-like text. This recovery action is accepted only over a direct
loopback socket (tunnel-marked requests are rejected) and requires the exact
typed body confirmation `{ "confirmation": "export-sensitive-project" }`.
The same optional `includeHistory=true` query is supported. The action is
audited as a separate `project.export.sensitive-override` event; optional files
remain subject to the normal exclusion policy. Missing or unreadable linked
specs are never bypassed: the response includes a value-blind `diagnostics`
array with the task ID, relative path and repair action.

### POST /api/projects/import/preview

Previews a portable project review bundle without creating a project or
retaining upload state. v1 accepts only
`application/vnd.flowboard.project+json` (and the optional
`application/octet-stream` transport alias); ZIP/archive media is rejected.
Any non-identity `Content-Encoding` is rejected as well; v1 never decompresses
uploads.
The route uses a bounded raw parser, strict UTF-8 decoding, schema/checksum and
reference validation, path/link metadata checks, collision checks of names that
differ only in case or in how an accent is written, and value-blind
sensitive-content warnings. Files in `Context/` or `Specs/`, however these are written,
belong to `context/` and `specs/`.

The optional `targetName` query parameter is the lowercase destination slug.
An existing, tombstoned, or already-present destination returns a successful
preview with `target.availability: "conflict"` and `canImport: false`. A
malformed body returns **400**, also one nested more than 64 levels deep (`BUNDLE_TOO_DEEP`) or
with more than two million values (`BUNDLE_TOO_MANY_VALUES`), unsupported media **415**, and invalid or
unsafe bundle content **422**. Sensitive-content warnings never contain a
secret value or content snippet. A structurally valid bundle with findings
remains importable: the preview exposes the safe default `redact` mode and the
confirmation-gated `allow` mode instead of misclassifying it as invalid.

**200** returns a structured preview containing the stable `bundleDigest`,
source/provenance, format compatibility, counts, options, redactions,
included/excluded content, manifest warnings, security warnings and target
availability. `fileList` names every content path the import would write
(`section`, `path`, `importAs`, `sizeBytes`) and flags agent-loaded files
(`agentLoaded`, `agentLoadedInSource`) and instruction-like file names
(`instructionLike`); `agentContext` summarizes the PROJECT.md placement. The
optional `importProjectMd=true` query parameter previews the opted-in
placement.

`design` is `null` for a bundle that has nothing to do with design topics, otherwise
`{ topics, images, imageBytes, omitted, warnings, notIncluded }`: the topics with
their versions, how many images and prototypes are imported, everything that is missing by name
(see [above](#design-topics-in-a-bundle)), references of tasks to a topic, version
or element that is not there, and what never travels. Sensitive images are listed
as left out, which is what the recommended mode does; with the optional query parameter
`sensitiveMode=allow` they count as imported, as an unchanged import would do. A bundle made before
FlowBoard had topics is looked at the same way. One that names the version of a topic
(`designTopics`) without its file in `design/` is refused with **422**
`DESIGN_TOPIC_FILE_MISSING`, because the topic would be lost, and so is one with an
image of a topic outside `design/`, or a prototype outside `design/assets/D-<number>/`
(`PATH_INVALID`).

Content outside the import boundary is a **422** preview error
(`IMPORT_PATH_FORBIDDEN`): `files` entries must be Markdown (`.md`) at the root
(`PROJECT.md`, `DECISIONS.md`) or below `context/`, `design/` or `specs/`, and the spec
index (`_index.json`, any case, any section) is server-managed runtime state.
History in which an answer has no question, or precedes its question in replay
order, is reported as `REFERENCE_MISSING` / `REFERENCE_ORDER_INVALID`. So is what
could not be stored: a file in the place of a folder (`PATH_CONFLICT`), a name the
file system does not allow (`PATH_TOO_LONG`), and a title, tag, link, checkpoint or
design reference that is too long for a task (`LIMIT_EXCEEDED`). A body
nested deeper than 64 levels is a **400** `BUNDLE_TOO_DEEP`. Preview is read-only: it does not append HZL events/audits,
write metadata or files, or activate a project.

### POST /api/projects/import?targetName=<slug>

Imports a previously validated JSON review bundle as a new project. The
destination is create-only: registered projects, tombstones, reserved names,
and existing directories are conflicts. A failed journal with the identical
target and bundle digest may be resumed idempotently; a different digest may
not reuse that name while the failed import holds a registered project. A
failed import that never registered the project or created its directory holds
no data: a different bundle may take the name over (the old journal is closed as
`cleaned`), and `POST /api/projects/import/<importId>/cleanup` releases the
name explicitly. Claims, leases, routes, agent ownership and runtime
notifications are never imported.

**PROJECT.md is opt-in.** `PROJECT.md` is injected into every agent bootstrap
for the project, so a bundle's `PROJECT.md` is only published at the project
root when the request sets `importProjectMd=true` (the import dialog's "Use the
bundle's PROJECT.md as project context" checkbox, off by default). Without the
opt-in the file is kept as `context/imported-PROJECT.md` (or
`context/imported-PROJECT-<n>.md` when that path is taken) and the new project
keeps its scaffolded `PROJECT.md`, so the content can be reviewed before it
becomes agent context.

The importer persists a recovery journal before lifecycle/HZL/filesystem
mutation. Non-committed targets stay hidden from the ordinary project list and
project routes. Files and specs are checksum-verified in an owner-private
staging directory before publication; canvas and overview are restored through
their canonical server-owned writers.

When `manifest.options.includeHistory` is true, comments and checkpoints are
written through HZL migration primitives. Destination events and task ULIDs
are fresh; source-visible timestamps and attribution are rendered through
explicit portable source metadata. Import never creates claims, leases,
routes, agent activation, notifications or checkpoint ownership. A stable
portable history ID makes journal resume idempotent and prevents duplicate
entries.

The journal progress contains only bounded provenance (bundle format identity/
version, bundle id, producer metadata, and redaction labels/count). It never
stores bundle content. While an import journal is non-committed, the same
destination is reserved against ordinary `POST /api/projects` creation; a
matching failed import can resume when its lifecycle-start marker permits it.

**Design topics.** Each topic gets the version the bundle names, so that the
references of tasks fit and the next change counts on from there. A version is a
number from 1 to 1,000,000. A reference to a higher version than the topic has is
imported without a version; one to a topic or element that is not there is kept,
as it is when the topic goes missing in a project. Images pass the check of an
[upload](design.md#images) and are only written where a topic of the bundle refers
to them, or to the folder of one in `design/assets/`. An invalid image
refuses the bundle (**422**). The answer contains `design` like the preview, for
what was imported.

When sensitive findings exist, `sensitiveMode=redact` is the default and
replaces only detected values with a stable redaction marker while preserving
the surrounding portable text; an image with a finding is left out. `sensitiveMode=allow` imports unchanged content
only with the exact `X-FlowBoard-Sensitive-Confirmation` header value
`I UNDERSTAND AND WANT TO IMPORT UNCHANGED`. Journal provenance records the
chosen mode and a finding count only — never secret values or snippets.

The raw JSON upload ceiling is 72 MB. v1 has no ZIP/archive transport,
signature verification or bidirectional sync; `bundleDigest` supports
integrity and safe retry matching, not producer authentication. Treat all
imported Markdown and task text as untrusted data. The sensitive-content
scanner is pattern-based and value-blind: it can miss novel encodings and may
flag benign prose, so a preview review remains required.

**201** `{ ok, importId, state: "committed", project, counts }`.
**409** target conflict or concurrent import lock. **415** unsupported media or
compression. **422** invalid/incompatible/sensitive bundle. A caught mutation
failure returns **500** with `{ code, importId, state: "failed", recoverable: true }`.

### GET /api/projects/import/status?targetName=<slug>

Returns safe journal metadata (`importId`, destination, bundle digest, state,
bounded progress counters and error code). No bundle content, task text,
staging paths or credentials are returned.

### GET /api/projects/import/<importId>

Returns one safe recovery journal. An active journal found during startup is
marked `failed` with `IMPORT_INTERRUPTED`; retrying the same digest/target is
safe and idempotent.

### POST /api/projects/import/<importId>/cleanup

Closes the latest failed import of a target as `cleaned` and releases the
target name, but only when that import never registered the project or created
its directory. **200** `{ ok, journal }` (also for an already cleaned journal),
**404** unknown import, **409** `IMPORT_NOT_CLEANABLE` when the failure left a
registered project behind — resume it with the same bundle instead.

### PUT /api/projects/:name/overview
Body is either `{ preset: "default" | "coding" | "knowledge" | "mission" }` (materializes the
preset) or a full config:
`{ version: 1, layout: "grid", widgets: [{ id, type, title?, props?, grid: {x,y,w,h} }] }`.
A `{ layout: "flow", widgets: [...] }` body is also accepted — the server packs the
widgets into the grid for you (no hand-placed coordinates).
**200** `{ ok, overview }` — **400** `{ error, errors[] }` on validation
failure (unknown type, grid overflow, duplicate id, …).

### POST /api/projects/:name/overview/ops
Incremental patch-ops (T-365-2) — refine a layout without rewriting it. Body:
`{ ops: [...] }` of small, coordinate-free operations (add / remove / resize /
reorder a widget). The current layout is loaded, the ops applied and re-packed
into a clean grid, then run through the same trusted validator as a full write.
**200** `{ ok, overview }` — **400** `{ error }` (bad op) or `{ error, errors[] }`
(validation) — **404** project not found — **409** `{ error, code, errors[] }` with
`OVERVIEW_INVALID` if the project has an `overview.json` that cannot be read or is
not valid. It stays as it is: correct it, or replace it with `PUT`.

Both answer **403** `LINK_LEAVES_PROJECT` if `overview.json` is a link that leads out of the
project, as do `POST …/sessions` for `SESSIONS.md` and canvas writes for a `canvas.json` that is not
migrated yet. Reads show the default overview or an empty canvas then.

### GET /api/github/repo-status
Query: `repo=owner/name` (required). Feeds the `repo-status` overview
widget — default branch, CI state (`passing|failing|pending|none` from
check-runs), up to 5 open PRs and the 5 latest commits. Fetched
server-side (a `FLOWBOARD_GITHUB_TOKEN`/`GITHUB_TOKEN` env token never
reaches the client) and cached ~150s per repo.
**200** `{ ok, status }` — **400** invalid repo — **404/502** GitHub errors.

### GET | PUT /api/projects/:name/github
Project-level GitHub binding `{ repo, branch? }` — the one repository all
gh-* widgets on the project's overview share. Connecting a repo or
picking a branch in any GitHub widget writes it here; widget
`props.repo`/`props.branch` remain per-widget overrides. `PUT` with
`{ repo: null }` clears the binding.

### GET /api/github/insight
Query: `repo=owner/name` and `view=pulls|ci|releases|issues` (+ optional
`branch` for `ci`). Feeds the `gh-*` overview widgets — open PRs with
requested reviews, workflow run history, latest release vs unreleased
commits, issue triage. Same server-side token and ~150s cache as
repo-status.
**200** `{ ok, insight }` — **400** invalid input — **404/502** GitHub errors.

### GET | PUT | DELETE /api/settings/github-token
Server-side GitHub token for the gh-* widgets, stored write-only in the
meta DB: `GET` returns only `{ set, source, rejected }` (never the value),
`PUT` `{ token }` stores it (a `FLOWBOARD_GITHUB_TOKEN`/`GITHUB_TOKEN` env
var takes precedence), `DELETE` removes it. Saving or removing clears the
GitHub cache so the change applies immediately. `rejected` is `true` once
GitHub answered `401` to the configured token (expired or revoked); the
`repo-status` and `insight` routes then answer **502** with
`code: "GITHUB_TOKEN_REJECTED"`, and the GitHub widgets offer to replace or
remove the token in place.

### GET /api/projects/:name/stats
Project metrics — the same numbers the `task-stats` overview widget shows,
for agents to query programmatically. **200** `{ ok, stats: { total,
counts: { backlog, open, in-progress, review, done }, blocked,
throughput7d, cycleDays, stuck, generatedAt } }` — counts cover non-archived tasks (subtasks included); `throughput7d` =
completed in the last 7 days (archived-done included); `cycleDays` = mean
created→completed over the most recent 30. These match the task-stats widget exactly.

### GET /api/projects/:name/questions
Query: `limit` (default 20). Open agent questions — comment events with
`kind: "question"` that no `kind: "answer"` comment references via
`questionId`. Answering through the comment endpoint resolves a question,
except a deviation from a design topic, which needs a decision (see
[Design result](tasks.md#design-result));
everything stays append-only on the task's activity feed.
**200** `{ ok, questions: [{ id, taskId, title, author, message, timestamp, design? }] }`.
`design` is there for a deviation from a design topic, see
[Design result](tasks.md#design-result).

### GET /api/projects/:name/activity/daily
Query: `days` (default 14, max 90). Per-day event counts for the project
plus the latest event — feeds the momentum widget; the row feed caps at
200 events, which busy days outgrow.
**200** `{ ok, days: [{ day, count }], latest, total }`

### GET /api/projects/:name/activity

Project-wide activity feed from the HZL event store (newest first) — feeds
the `since-last-visit` and `activity-stream` widgets.
Query: `since?` (ISO timestamp), `limit?` (default 50, max 200).
**200** `{ ok, activity: [{ taskId, title, agent, event, message, timestamp }] }`
