# Tasks Endpoints

Task CRUD + lifecycle (claim, release, complete, checkpoint, comment, route,
handoff, approve/reject), canonical work state, and transient stuck-indicator
actions. HZL is always enabled in current FlowBoard releases.

**Convention:** Write requests with a body must send `Content-Type: application/json`; otherwise the dashboard answers `415 CONTENT_TYPE_REQUIRED`.

A task in an answer is complete, also after claim, complete, approve, reject, route, move and the workflow endpoints: `specExists` says whether its spec file is there, `workState` and `workStateDetails` are always set.

## CRUD

### `GET /api/projects/:name/tasks`

List tasks for a project. Add `?exceptionReview=pending` (or `reviewed`) to
show only exception-created tasks in that review state.

**Response 200:** `{"ok": true, "tasks": [{"id": "T-197-7", "title": "...", "status": "review", "agent": "claude-code", "claimedAt": "...", "leaseUntil": "...", "lastCheckpointAt": "...", ...}, ...]}`

### `GET /api/projects/:name/tasks/:id`

Return one canonical task projection. Unknown projects or task IDs return **404**.
If another task has not taken the ID since, the 404 of a task that got a new ID, by another
parent or by a move to another project since the server started, says where it is:
`{"error": "Task not found", "movedTo": {"project": "...", "id": "T-012-1"}}`.

**Response 200:** `{"ok": true, "task": {<task>}}`. For a parent task,
`task.progress` is exactly `{ "done": <number>, "inProgress": <number>,
"total": <number> }`; it is the live subtask summary. How far the work is, in
percent, is `task.checkpointProgress`: the number of the last checkpoint that has
one (`POST .../checkpoint`), or `null` if none has. It stays through a release, another
claim and a rejection. The dashboard shows 100 for `review` and `done`, for a parent
the share of its subtasks that are done, and otherwise this number.

### `GET /api/projects/:name/exceptions`

Minimal exception-review inbox. `status` defaults to `pending` and accepts
`pending` or `reviewed`. Each returned task includes `creationAudit` (origin,
exception and policy reason) and `exceptionReview`.

**Response 200:** `{"ok": true, "status": "pending", "count": 1, "tasks": [...]}`

### `POST /api/projects/:name/tasks`

Create a task.

**Body:** `{"title": "...", "priority": "high|medium|low", "parentId"?, "workState"?: "working|waiting|blocked|paused", "workStateDetails"?: {"reason"?, "waitingFor"?, "responsible"?, "checkAgainAt"?, "setAt"?}, ...}`. `checkAgainAt` uses an ISO-8601 date-time with an explicit timezone. `setAt` is server-owned: a client value is ignored and the server stamps the write time; responses always expose the normalized key.
**Response 200:** `{"ok": true, "task": {<created>}}`

`spec` (string, optional) is written as `specs/<taskId>-<title>.md` and linked
in the same call; a blank or `null` value means no spec, any other type is
refused with **400**. If the spec cannot be written the request answers
**500** `SPEC_WRITE_FAILED` and leaves neither a task nor a file. Should a task
not be removable again (a full disk, for example), the answer says so and lists
it in `leftoverTaskIds`; remove it before retrying.

`design` (optional) refers to a design topic, see
[Design reference](#design-reference).

Creating is not protected against a hard stop: if the server process is killed
or the machine loses power during the request, some of its tasks can remain,
also without their spec, together with unlinked files in `specs/` (spec drafts
are named `._draft.*.tmp`). Check the project before repeating the call.

#### Structured batch creation (T-449-4)

For a structured unit of work, the endpoint also accepts exactly one parent and
one or more subtasks in a single request:

```json
{
  "parent": { "title": "Release API", "description": "...", "priority": "high", "spec": "# Goal\n..." },
  "subtasks": [
    { "title": "Implement endpoint", "description": "...", "spec": "# Goal\n..." },
    { "title": "Add coverage", "description": "...", "priority": "low" }
  ]
}
```

The response is `200 { "ok": true, "batch": true, "parent": {...},
"subtasks": [...] }`. IDs are allocated by the server; each child has
`parentId` set to the returned parent ID. A child priority is preserved when
provided, otherwise it inherits the parent's priority. Structure-discipline
reviews are calculated for every item independently. The complete request is
validated before the first write, and any later failure purges all tasks from
the request, so the operation is all-or-nothing. Batch items cannot set
`parentId` or `forceId`. The parent and every subtask take their own `spec`,
with the same rules as above; a single failing spec removes all tasks and spec
files of the request. Each item may also have its own `design`. The whole request body is limited to 100 KB.

Task creation is not gated on governance mode or Specify. On a
`standard`/`development` item, `taskDiscipline` may attach a `structureReview`
marker with one or both machine-readable reasons — `missing_description` (no
`description`) and `title_pattern` (a bare verb-stub title, e.g. "Fix API") —
without rejecting the item. Specify is an optional clarification workflow.
The legacy governance-mode endpoint remains a separate
compatibility/configuration surface; its `compat`/`enforce` value is not the
task-creation contract.

### `GET|PUT /api/projects/:name/task-discipline`

Read or set the project's `discipline` (`list`, `standard`, or `development`).
The read response includes `default`, `values`, and `canChange`; setting an
invalid value returns `400`. This setting controls non-blocking structure
reviews only.

### `POST /api/projects/:name/tasks/:id/structure-review`

Acknowledge a pending `structureReview`. The server supplies reviewer and
timestamp from the resolved principal; the transition is one-way and a second
acknowledgement returns `409`.

A marker is attached only at creation — `PUT` never adds one — but a
still-`pending` marker is not otherwise permanent: fixing the reason a `PUT`
addresses (giving the task a `description`, renaming a stub title) drops that
one reason, and the marker clears once none remain. This self-retirement only
ever touches a `pending` marker; once `reviewed`, a marker is history and is
never rewritten or cleared by a later edit.

### `PUT /api/projects/:name/tasks/:id`

Update a task. Property whitelist enforced server-side.

**Body:** any whitelisted subset (`title`, `priority`, `status`, `workState`, `workStateDetails`, `design`, ...). `routedAgent` is set with `/route`.
**Response 200:** `{"ok": true, "task": {<updated>}}`
**400** a value cannot be used, for example a `completed` that is neither a date (`YYYY-MM-DD`, a time may follow) nor `null`, an empty `title` or one over 128 characters, more than 100 `tags` or one over 64 characters, a `staleAfterMinutes` that is neither a positive whole number nor `null`, or an unknown `status`. Nothing is changed. Creating a task refuses the same, but ignores `completed`.

**Expected text (optional).** Send the `title` or `description` you read as `expected`, and the task is written only while it still has that text. So a write that is late does not replace a newer text.

```json
{"description": "New text.", "expected": {"description": "The text I read."}}
```

- `expected` is an object with `title`, `description`, or both, each a string. A task without a description has `""`. The texts are compared exactly.
- **409** `{"error": "...", "code": "TASK_TEXT_CHANGED", "fields": ["description"]}`: a field in `fields` has another text by now. Nothing in the request is written, also no other field. Read the task again.
- **400** `EXPECTED_INVALID`: `expected` has another shape or names another field.
- Without `expected` the text is written whatever it was before.

It compares texts, not versions: if a text was changed and then changed back, it counts as unchanged.

`workState` is additional state and does not replace the lifecycle.  Every task
read returns all five `workStateDetails` keys (missing values are `null`) and
returns the canonical `workState`; the retired top-level `blocked` Boolean is
neither accepted nor returned. Lifecycle transitions do not auto-unblock or
rewrite `workStateDetails`.

**Guarded status transitions (T-186).** Generic PUT does NOT silently perform privileged workflow transitions:

| Transition | Behaviour |
|---|---|
| `review` → `done` | **409** with `Use POST /api/projects/:project/tasks/:id/approve for review -> done`. Use `/approve`. |
| `done` → `open` / `in-progress` / `review` / `backlog` | **409**. Pass `adminOverride: true` together with a `reason` (and optional `actor`) to bypass; the override is recorded as an audit comment. |
| `done` → `archived` | Allowed (terminal cleanup). `completed` stays (T-560). |
| `archived` → `done` | Allowed (restore from archive), with the `completed` it had. |
| a subtask from `archived` to anything else | **409** while its parent is archived or deleted: restore the parent, its archived subtasks come back with it (T-560), deleted ones do not (T-568). |
| Other transitions | Allowed. |

### `DELETE /api/projects/:name/tasks/:id`

Delete the task, with no way back through the API (the trash is `PUT` with `trashedAt`). A task with subtasks needs `?mode=keep-children`, or `?mode=all` with `{"confirmation": "delete-task-cascade"}`. Any other `mode` is a **400** and deletes nothing, also for a task without subtasks (T-550).

A deleted task is in no list from then on, also not with `?includeArchived=true` or after a restart, and reading or changing it answers `404` (T-568). Its id is not used again. Two exceptions are listed as archived after a restart: a task that FlowBoard 5.4.3 or earlier deleted, because it cannot be told for certain from an archived one, and one that [shares its id](#duplicate-task-ids) with another task. Put it in the trash and empty that to remove it for good.

The linked spec file is removed only when it is a file in `specs/` that no other
task links. Shared specs and `context/` documents stay; only the link goes.
Under a [shared task id](#duplicate-task-ids), link and file stay and are named
in `keptSpecs`.

**Response 200:** `{"ok": true, "keptSpecs"?: ["specs/…"]}`

### `DELETE /api/projects/:name/tasks/trash`

Permanently purge all soft-deleted tasks for the project. Their spec links are
removed; the files stay. A link under a [shared task id](#duplicate-task-ids)
stays and is named in `keptSpecs`.

A new spec never replaces an existing file: if `specs/<taskId>-<title>.md` is
taken (for example by a file left behind here), the new one gets a numeric suffix.

While `specs/_index.json` cannot be read, the trash is not emptied (**409**
`SPEC_INDEX_UNREADABLE`): the links could not be removed, and a task that later
gets a freed id would inherit them.

**Body:** `{"confirmation": "empty-trash"}`
**Response 200:** `{"ok": true, "removed": [...], "failed": [...], "keptSpecs"?: [...]}`

## Design reference

A task can refer to a [design topic](design.md), at the version it was planned
with (T-543-4). This is a field of the task and never the spec link: a task can
have both, and neither changes the other.

**Write**, when creating a task, for each item of a batch, and with `PUT`:
`"design": { "topic": "D-002", "version"?: 3, "element"?: "loan" }`.

- Without `version` the current one is stored. An edit of the file that nobody
  has read yet counts.
- `PUT` replaces the whole reference, so an `element` that is not sent again is
  gone. While the topic is the same, the version stays if none is sent, and a
  version an agent holds on to stays held, also if another one is sent. Another
  topic or `null` lets go of it.
- `null` removes the task's own reference; a subtask then inherits again.
- `element` is the id of an element in that version of the topic.
- An inherited reference sent back as it was read, with `inheritedFrom`, changes
  nothing: the subtask goes on inheriting. If the parent has another one by now, it
  becomes the subtask's own, and `warnings` says so. Other fields are ignored.

**Read**, on every task: `"design": { "topic", "version", "element"?, "pinned",
"inheritedFrom"? }` or `null`. A subtask without its own reference shows that of
its parent, whose id is in `inheritedFrom`.

`pinned` says whether an agent holds on to the version (T-543-5). Until then it is
the one the task was planned with. The first claim, or a start that hands the task
out, delivers the current version and writes it to the task itself with
`pinned: true`, also if the reference was inherited until then or the version was
`null`. After that only a `PUT` with `design.version` moves the task to another
one: not a change of the topic, a repeated claim, a release, another agent or a
rejection. The handoff holds on to nothing. What the agent gets is in
[Assignment](#assignment).

A mistake never refuses the request. The answer to a body with `design` has
`warnings`, a list of sentences, empty if all is well; those of a batch start
with `Parent:` or `Subtask 2:`.

| Sent | Stored |
|---|---|
| A topic the project does not have, or not the form above | Nothing: the reference stays as it was |
| A `version` that does not exist or is no number | The current version; the one it had if an agent holds on to it |
| An `element` that version does not have | The reference without it |
| A topic whose file is gone or cannot be read | The last stored version |
| Anything, while the stored versions cannot be reached | The topic with the version it had, else with `version: null`; send it again later to add the version |

Elements are checked for up to 5 seconds per request. One that cannot be checked in
that time, or whose topic changes meanwhile, is left out, unless the task already
refers to it in that version.

What happens to a reference:

- **Re-parenting, deleting the parent with `mode=keep-children`, emptying the
  trash with the parent in it:** a subtask that stays gets the inherited one as
  its own.
- **Moving to another project:** it is removed, because topics belong to their
  project. The comment about the move names it. The [result](#design-result) goes
  with it; an open question about a deviation comes along with the task.
- **`workflows/handoff`, `workflows/delegate`:** the new task gets the same topic,
  version and element; a delegated subtask inherits them. Nobody holds on to the
  version for the new task yet.
- **Deleting tasks** leaves topics, their versions and images alone.
- **Export and import:** a project bundle contains a task's own reference with
  version, element and `pinned`, and the version number of each topic, so the
  tasks of the imported project refer to the same versions. The texts of earlier
  versions are not in it: a task that holds on to one gets the current text and a
  notice. See [export](projects.md#design-topics-in-a-bundle).

As long as a task refers to a topic or version, or has a result on one, also from the
trash, the number of the topic is not given away and an edit of the file does not
replace that version.

## Design result

Whoever completes a task with a design topic says whether the result matches it
(T-543-7), with `design` in the body of
[`complete`](#post-apiprojectsnametasksidcomplete):
`"design": { "result", "version", "scope"?, "note"?, "screenshots"? }`.

- `result` is `matches`, `deviates` or `unchecked`. Without `design` it is `unchecked`,
  and `warnings` names the missing field if the task has a topic, and how to add it
  while the task is in `review`: `PUT` it to `in-progress`, claim it again, then
  complete it with `design`. A task with subtasks cannot be claimed again and needs no
  claim: `PUT`, then `complete`. A second `complete` alone is refused.
- `version` is the version the result was compared with.
- `scope` is `task` (default), or `topic` if the result was compared with the whole
  topic; see `lastCheck` and `state` of a [topic](design.md#state-and-last-check). It
  counts only for the version the task holds on to (`pinned`), because the text of any
  other one can be replaced by edits of the file in a row. For another version, or
  without completing a task, use
  [`check`](design.md#post-apiprojectsnamedesigntopicidcheck).
- `note` is the evidence, or what deviates and where. It becomes a comment on the
  task, with every line quoted. After 4,000 characters it is cut.
- `screenshots` show what was built where the result `deviates` in its look, see
  [Screenshots of a deviation](#screenshots-of-a-deviation).

**The result never refuses the completion** and never replaces the approval by the
user. The answer to a body with `design` has `warnings`, empty if all is well:

| Sent | What happens |
|---|---|
| Not the form above, or an unknown `result` | `unchecked` |
| An unknown `scope` | `task` |
| `design` for a task without a topic | Not used |
| `matches` or `deviates` without `note` | Saved, with a notice |
| No `version` | The one the task holds on to (`pinned`), without one none |
| A `version` that exists but is not the held one | With `scope: "task"` saved for the version that was named, and the task stays with the one it has. With `scope: "topic"` saved with `version: null`, and the notice says what to do |
| A `version` that does not exist, is no number, or cannot be checked at the moment | Saved with `version: null`, which counts for no version |

A body of up to 8 MB is read, so that a long note is cut and not refused.

**`checksDue`** (T-576) is in the answer if this was the last open task of a topic, and
nobody has compared the result with the whole of it since: `[{ "topic", "version", "url",
"message" }]`. `message` says in words what to do, and `url` is the address for
[the outcome](design.md#post-apiprojectsnamedesigntopicidcheck). Mostly it is one entry;
with the last subtask the topic of the main task can be another one. The field is missing
if nothing is due, also if the result came with `scope: "topic"`. The answer to `PUT` has it
as well if the last open task of a topic was archived instead of completed.

**`deviates` puts a question to the user on the task**, like any other
[open question](projects.md#get-apiprojectsnamequestions), and the answer has
`"question": { "id" }`. It keeps nobody from approving or completing. If the task is
opened and completed again with `deviates`, the open one from before is answered as
outdated, by `system`. `matches` does that only with a version that counts and for the
same topic, and for a question about the whole topic only with `scope: "topic"`. An
open question that a result does not settle stays, and `warnings` says so. So a task has one open
question about a deviation at most. If the question cannot be saved, the task is
completed all the same, and `warnings` says how to ask. If FlowBoard is stopped
between the two, it asks at the next start, without the note and the screenshots.

**Read**, on every task: `"designCheck": { "topic", "version", "result", "scope",
"agent", "at" }` or `null`. It is the current result: `null` until the task is
completed, and again once it is opened, whichever way that happens. A task that comes
to `review` or `done` without a result, such as a parent through its subtasks, by `PUT`
or by `workflows/handoff`, shows `unchecked` with `version`, `agent` and `at` `null`.
If the reference is changed to another topic or removed, the result goes with it. A
subtask that only inherited its reference gets it as its own when it is completed with
a result, so a change at the parent does not touch it.

**A newer version** (T-543-9). If the current version of the topic is higher than the one
the result was saved for, and its text is another one (white space aside), FlowBoard
says so itself in one sentence: `D-002 has changed: this result is about version 3, the
current one is version 4.` It stands in `warnings` and in the comment or question above,
apart from the quoted note. Where there would be neither, a comment is written for it,
and not a second one that says the same. It asks no question and changes neither
`designCheck` nor the `state` of the topic. Nothing is said without a version that
counts, or if the file or one of the two versions cannot be read. A question that is
asked at the start does not say it either.

The comment with the note and the question have `design: { project, topic, version,
result, scope, element?, at }`, which tells them from others. None of this is in a
project bundle: not `designCheck`, nor these comments and questions in its history.
What a person answered stays, as a comment. So no topic is `checked` after an import,
and no deviation is asked again. An earlier FlowBoard version ignores results:
one it leaves on a task it opened, or gave another topic, does not count here, also if
that version completed the task again. Such a task is `unchecked`.

### Screenshots of a deviation

A deviation in the look has to be seen (T-543-23). Upload each screenshot like every
image of a topic, with [`POST …/design/:topicId/assets`](design.md#post-apiprojectsnamedesigntopicidassets),
and name it in the completion:

```json
{
  "agent": "worker",
  "design": {
    "result": "deviates", "version": 3, "note": "Only the image of the list is not met.",
    "screenshots": [{
      "path": "assets/D-002/loan-list-built.png",
      "of": "assets/D-002/loan-list.png",
      "note": "Rows instead of cards: volunteers look for a name, not for a tool."
    }]
  }
}
```

- `path` is the one the upload answered, in `design/assets/D-<number>/` of this topic.
- `of` is the image of the design it belongs to: the `path` of a reference in the version
  that was compared. Both can also start with `design/`, as `file` does.
- `note` is one sentence on what is different and why. After 500 characters it is cut.
- A name stands for one image. If a file was reported before, for this deviation or an
  earlier one from this topic, and has another image now, it is not used: upload the new
  image under a new name.
- A deviation has up to 20. A file that is named twice counts as it was named last.

**Nothing about them refuses the completion.** What cannot be used is left out and named
in `warnings`: a file that is not there, is damaged, is no image, is too large or lies
elsewhere, or stood for another image before. If `of` is missing or is no image of that version, the screenshot is kept
without one, and `warnings` names the images there are. If the version has images and
no screenshot came along, `warnings` says how to add one, because only the agent knows
whether the deviation is about the look. FlowBoard waits up to 5 seconds for texts and
images, and only for a result that `deviates`.

If the task is completed again, the screenshots of the earlier question do not come
along; `warnings` names them. The files stay.

## Specs

A spec is the markdown file a task links as `specFile`. It is created with the
task (`spec` field) or with `POST`, and changed with `PUT`.

### `POST /api/projects/:name/specs/:taskId`

Create the spec of a task that has none, as `specs/<taskId>-<title>.md`.

**Body:** `{"content"?: "<markdown>"}` — without `content` a template is written.
**Response 200:** `{"ok": true, "specFile": "specs/...", "taskId": "...", "task": {...}}`
**409** `SPEC_EXISTS` when the task already has a spec (change it with `PUT`).

### `PUT /api/projects/:name/specs/:taskId`

Replace the content of the task's spec. Link and file name stay.

**Body:** `{"content": "<markdown>", "expectedVersion": "<version>"}`.
`expectedVersion` is the `version` that
`GET /api/projects/:name/files/<specFile>` returns, and that a previous `PUT`
answered with. It is an opaque string: send it back unchanged. The text is stored
as sent and may be up to 15 MB.

**Response 200:** `{"ok": true, "specFile", "taskId", "version", "task"}`

Every refusal leaves the file unchanged:

| Status | Code | Meaning |
|---|---|---|
| 400 | `SPEC_VERSION_REQUIRED` | `expectedVersion` is missing; the answer carries the current `version` |
| 409 | `SPEC_VERSION_CONFLICT` | changed since that version, also by an edit on disk while this request was writing; the answer carries the current `version` |
| 413 | `SPEC_TOO_LARGE` | the new content or the stored file is over 15 MB |
| 400 | `SPEC_CONTENT_REQUIRED` | `content` is missing, blank or not text |
| 404 | `SPEC_NOT_FOUND` | no spec, or the linked file is gone — create it with `POST` |
| 409 | `SPEC_NOT_OWN` | the link names a `context/` document, a file other tasks link too, or a spec that may belong to another task with the same stored id ([Duplicate task ids](#duplicate-task-ids)); edit it with the file API and send `expectedVersion` |
| 409 | `SPEC_INDEX_UNREADABLE` | `specs/_index.json` cannot be parsed |
| 403 | — | the link does not pass the path rules of the file API |

The file API serves a linked spec up to 15 MB, so the address named in a
shortened spec delivers the whole text; other files keep the 5 MB limit. A spec
over 15 MB (possible only by writing the file outside the API) is answered with
**413** `SPEC_TOO_LARGE`, and an assignment carries a note in its place
(`tooLarge: true`) instead of the text. A
damaged `specs/_index.json` is read again on the next request, so a repair takes
effect without a restart.

### `PUT /api/projects/:name/files/<path>`

Write a file below `context/`, `design/` or `specs/`.

**Body:** `{"content": "...", "expectedVersion"?: "<version>"}`. Agents send
`expectedVersion` whenever they change an existing file — the `version` its
`GET` returned. When the file has changed since, the answer is **409**
`FILE_VERSION_CONFLICT` with the current `version` (`null` when the file is
gone) and nothing is written. Without the field the file is written as it always
was.

## Lifecycle

### Conversation of a task

One agent can work in several conversations (OpenClaw sessions) at once, and a
claim belongs to the agent. So that each conversation can tell its own tasks,
FlowBoard notes beside a task which one works on it (T-577, ADR-0039). It takes
the optional `sessionKey` of `claim`, `workflows/start`, `checkpoint` and
`complete`; [`GET /api/session-tasks`](#get-apisession-tasks) reads it. The key
is context, never authorization: no call is refused or allowed because of it.

| What happens | The noted conversation |
|---|---|
| `claim` or `workflows/start` with `sessionKey`, also when it resumes or renews | becomes that one |
| the same without `sessionKey`, on a task the agent has in progress or claimed | stays |
| the same without `sessionKey`, a new takeover (the task was open or backlog, or another agent's) | is forgotten |
| `checkpoint` or `complete` of the task's agent with `sessionKey` | becomes that one |
| the same without `sessionKey` | stays |
| `complete`, a parent going to review, a handoff (its source task) | stays, so the conversation can show the review |
| approve (`done`) | stays stored, but no list shows a finished task |
| reject, or reopening a task in `review` or `done` | stays: the work returns to the conversation that did it |
| `release` | is forgotten |
| the lease expires | stays until somebody else takes the task over |
| move to another project, re-parent, trash and restore, delete and restore a project | stays with the task |

The follow-on task of a handoff and the subtask of a delegation start without
one. The key is stored apart from the task: task answers, events, comments, the
export of a project and its bundle do not contain it, and the request log
redacts it in query strings. A claim made with `sessionKey` also binds the session to
the project, and `GET /api/agents` lists those bindings with their keys (ADR-0039).

### `GET /api/session-tasks`

What one conversation of an agent is about. A read only: it binds nothing and is
no heartbeat.

**Query:** `agentId` (required), `sessionKey` (optional, URL-encoded).

`project` is the session's binding, else the project of the topic it was opened
for, else the agent's, else `null`, and `binding` says which (`session`, `topic`,
`agent`, `null`). `tasks` are the tasks of that project noted for this conversation,
or for one of a subagent it started, whichever agent that runs as; `unassigned` are
the agent's tasks there for which no conversation is noted, or only that of a
subagent nobody knows the starter of. Both hold `in-progress` tasks first, then
`review`, newest first, each as complete as in a task list. The first three of each
have `lastReport`, `{ text, at }`: the last checkpoint or comment of the agent, or
`null`. A task noted for another conversation is in neither. Without `sessionKey`,
`tasks` is empty. The answer does not repeat a key.

`topic` is the design topic of the conversation: of the task noted last, also a
finished one, or the one it was opened for, whichever is newer. `families` are the
main tasks of the listed tasks and of that last one, `{ id, title, topic, parts }`
with `parts` as `[{ id, title, status }]`. `designStamp` is another text once the
design topics of the project look different, and `null` without any.

The answer has an `ETag`. With `If-None-Match` it is an empty `304` as long as
nothing has changed.

```
GET /api/session-tasks?agentId=main&sessionKey=agent%3Amain%3Amain
```

```json
{
  "ok": true,
  "agentId": "main",
  "project": "demo",
  "binding": "session",
  "topic": "D-002",
  "designStamp": "…",
  "tasks": [{ "id": "T-12-1", "title": "Retry uploads", "status": "in-progress", "agent": "main", "lastReport": { "text": "Works for small files.", "at": "2026-03-10T09:12:00.000Z" } }],
  "unassigned": [],
  "families": [{ "id": "T-12", "title": "Uploads", "topic": "D-002", "parts": [{ "id": "T-12-1", "title": "Retry uploads", "status": "in-progress" }] }]
}
```

**400** `agentId` is missing or invalid, or `sessionKey` is longer than 256
characters or has control characters.

### `PUT /api/session-context`

What no task says about a conversation. Context, never authorization
([ADR-0039](../../adr/0039-session-scoped-project-binding.md)): it decides what
`GET /api/session-tasks` shows and nothing else. The OpenClaw plugin sends it when a
subagent is started, and the FlowBoard page when a conversation about a topic is.

**Body:** `sessionKey` (required), and

- `parentSessionKey`: the conversation that started this one, or
- `project` and `topic`: the design topic this one was opened for.

What is left out stays as it was noted. The answer is `{ "ok": true }`.

**400** a key is missing, longer than 256 characters or has control characters, a
`parentSessionKey` comes with a `sessionKey` that is not one of a subagent or an ACP
run (`agent:<id>:subagent:…`, `agent:<id>:acp:…`), a conversation is named as its own
starter, also over others in between, `topic` is no topic id, or there is nothing to
note. **404** the project does not exist, or does not have the topic. Nothing is noted
then.

### `POST /api/projects/:name/tasks/:id/claim`

Claim a task. Optimistic-concurrency via lease. Successful claims automatically
transition the task to `in-progress`; no additional `PUT` is required.

**Body:** `{"agent": "<id>", "lease"?: <minutes>, "sessionKey"?: "<key>"}`

With `sessionKey`, a successful claim binds that session to the project (ADR-0039) and the response adds `sessionBinding: {sessionKey, activeProject, binding: "session", changed}`. An invalid key is a **400** and nothing is claimed. FlowBoard also notes the session as the [conversation of the task](#conversation-of-a-task).

**Response 200:** `{"ok": true, "task": {<task with claim fields populated>}, "assignment": {<see Assignment>}}`. The task holds on to the version of its design topic from then on, see [Design reference](#design-reference). A refused claim changes nothing.
**409** `ALREADY_CLAIMED` — another agent holds an unexpired lease, also if the task was moved back to `open` or `backlog` meanwhile (T-547).
**409** `PARENT_NOT_CLAIMABLE` — the task has subtasks and the caller does not hold it: claim a subtask instead. A parent is never newly claimed. The agent that holds one (its claim is still set and the task is `in-progress`, `open` or `backlog`) may claim it again and gets **200** with `task` and `assignment`: owner, status and `claimedAt` stay, the lease is renewed.
**403** `ROUTING_MISMATCH` — task is routed to a different agent.

**400** the task is in the trash (restore it first), in `review`, `done` or `archived`, or `lease` is not a positive number.

### `POST /api/projects/:name/tasks/:id/release`

Release a claim. The task returns to the status it had before the first claim (`open` or `backlog`), however often it was claimed or started again in between, also after another agent took it over on an expired lease. A release never leaves it `in-progress` without an owner: without a remembered resting status it goes to `open`. A task that is `open` or `backlog` while its claim still stands, such as a parent its subtasks moved back, keeps its status and only loses the claim (T-547).

**Body:** `{"agent": "<id>", "force"?: boolean}`
**Response 200:** `{"ok": true, ...}`
**403** `NOT_OWNER` unless `force: true` and caller has admin context.

### `POST /api/projects/:name/tasks/:id/complete`

Transition the task to `review` (work done, awaiting acceptance). For subtasks, the parent's status is recalculated.

**Body:** `{"agent": "<id>", "sessionKey"?: "<key>", "design"?: {"result": "matches", "version": 3, "note": "<evidence>"}}`
**Response 200:** `{"ok": true, "task": {<task in review>}}`, with `design` also `warnings` and, after a deviation, `question`. `checksDue` if a whole design topic is to be compared now. See [Design result](#design-result).
**409** `NOT_CLAIMED` — the caller holds no claim on the task (see [Claim required](#claim-required-for-checkpoint-and-complete)).
**403** `AGENT_REQUIRED` or `NOT_OWNER` (another agent holds a live claim).
**404** if the task doesn't exist.

Acceptance (review → done) is performed via `POST /api/projects/:name/tasks/:id/approve` — see below.

### `POST /api/projects/:name/tasks/:id/deviation/screenshots`

Add [screenshots](#screenshots-of-a-deviation) to the open deviation of a task from its
design topic (T-543-23), whatever status the task has: `{ "agent", "screenshots": [{ "path", "of", "note" }] }`.
There is still one question to the user. A file that is named again gets the `of` and
the `note` it is named with now, and `warnings` say what they were and from whom; what
is missing in the request stays. The dashboard says who named it last if that is not
who reported the deviation.

**Response 200:** `{ "ok": true, "question": { "id" }, "screenshots": [all of them], "warnings": [] }`. `repeated: true` if nothing was new.
**400** `SCREENSHOTS_NOT_USED`: none of them can be used; `error` and `warnings` say why.
**404** if the task doesn't exist.
**409** `NO_OPEN_DEVIATION`: nobody was asked, or the user has decided. `SCREENSHOTS_TOO_MANY`: there would be more than 20; nothing was added.
**503** `SCREENSHOTS_NOT_SAVED`: send the request again.

### `POST /api/projects/:name/tasks/:id/approve`

Review/admin action — accept a task that is in `review` and finalise it as `done`. Unlike `/complete`, this is **not** owner-gated; it represents a human/admin reviewer signing off.

**Body:** `{"actor"?: "<id>", "reason"?: "<text>"}`
**Response 200:** `{"ok": true, "task": {<task in done>}}`
**400** `actor` is not a string or `null`. `GATEWAY_NAME_RESERVED`: a [reserved name](#reserved-names).
**409** `NOT_IN_REVIEW` — task is not in `review`.
**404** task not found.

The approval is recorded as a comment on the task (`Approved by <actor> (review -> done)`), surfaced via `GET .../comments` and in the activity feed.

### `POST /api/projects/:name/tasks/:id/exception-review`

One-way review action for exception-created tasks. The server resolves the
reviewer and timestamp from the authenticated principal; body-supplied
reviewer or timestamp fields are ignored.

**Response 200:** `{"ok": true, "task": {"exceptionReview": {"status": "reviewed", "reviewer": "telegram:42", "reviewedAt": "..."}}}`
**403** `EXCEPTION_REVIEW_REQUIRES_VERIFIED_HUMAN` for an agent or anonymous
caller. **409** `EXCEPTION_REVIEW_IMMUTABLE` after the first review.

### `POST /api/projects/:name/tasks/:id/reject`

Review/admin action — send a reviewed task back to actionable work with a required reason.

**Body:** `{"actor"?: "<id>", "reason": "<text>", "target"?: "in-progress" | "blocked"}`
- Default target is `in-progress`. A task that was `paused`, `waiting` or `blocked` is set back to `workState="working"`, so the rework is not hidden by the earlier state.
- `target: "blocked"` lands the task in `in-progress` with `workState="blocked"` so the reviewer can request changes without leaving the task adrift in review.

**Response 200:** `{"ok": true, "task": {<task back in actionable state>}}`
**400** `REASON_REQUIRED` — `reason` was missing or whitespace-only. Also without a code if `actor` is not a string or `null`. `GATEWAY_NAME_RESERVED`: a [reserved name](#reserved-names).
**409** `NOT_IN_REVIEW` — task is not in `review`.
**404** task not found.

The rejection is recorded as a comment (`Rejected by <actor> (review -> in-progress) — Reason: <text>`).

> **Note on `reopen`.** A `/reopen` endpoint (`done -> backlog|in-progress|review`) is intentionally **not** included in T-186. The same effect can be achieved via the generic `PUT` with `adminOverride: true` and a `reason`. Promote to a first-class endpoint later if usage patterns warrant.

### `POST /api/projects/:name/tasks/:id/checkpoint`

Add a progress checkpoint. Resets the lease timer.

**Body:** `{"agent": "<id>", "message": "<text>", "progress"?: <0-100>, "sessionKey"?: "<key>"}`
**Response 200:** `{"ok": true, "checkpoint": {<entry>}}`
**400** nothing was saved: `CHECKPOINT_TOO_LONG` if `message` has more than 256 characters, with
`field`, the `limit` and the `length` it had (put longer text in a comment), or `CHECKPOINT_INVALID` with the
`field` that is missing or wrong. FlowBoard notes the last such attempt of the agent that works on the task, without
its text, and [the stuck reminder](#get-apitasksstuck) names it, until a checkpoint succeeds or the task is
completed (T-437). **409** `NOT_CLAIMED` — the caller holds no claim on the task; the
refused text comes back in `rejected`. **403** `NOT_OWNER` (another agent holds
a live claim). **404** task not found.

### Claim required for checkpoint and complete

Since T-526 ([ADR-0043](../../adr/0043-claim-required-for-agent-task-writes.md))
`checkpoint` and `complete` need the caller's own claim. The routes decide:

- live claim of the caller (`agent` is the caller and `claimedAt` is set) —
  allowed, even when the lease has expired; a checkpoint renews it;
- live claim of another agent — `403 NOT_OWNER`, as before;
- the caller's own task after `complete` (`review`/`done`, `agent` kept as
  history) — allowed, so a closing checkpoint still works;
- a parent task (one with subtasks) — not gated: it cannot be newly claimed, its
  status is aggregated, and orchestrators checkpoint it without a claim;
  checkpoint and complete behave as before;
- anything else (never claimed, released, routed but not claimed, finished by
  someone else) — `409 NOT_CLAIMED`.

The refusal says what to do next:

```json
{
  "error": "Task T-12 is not claimed by \"worker\"; claim it before you checkpoint it.",
  "code": "NOT_CLAIMED",
  "hint": {
    "method": "POST",
    "path": "/api/projects/demo/tasks/T-12/claim",
    "body": { "agent": "worker", "sessionKey": "agent:worker:main" },
    "alternative": { "method": "POST", "path": "/api/workflows/start", "body": { "agent": "worker", "sessionKey": "agent:worker:main", "project": "demo" } }
  },
  "rules": "/api/projects/demo/rules/agent-bridge",
  "rejected": { "message": "Parser done, tests next", "progress": 40 }
}
```

`hint.body` carries `sessionKey` only when the refused request sent one.
`rejected` appears on checkpoint refusals only: claim, then resend it
unchanged. Every refusal is recorded and listed in
[`GET /api/tasks/stuck`](#get-apitasksstuck) as `rejectedUnclaimed`.

Internal workflows are not gated: `workflows/handoff` writes its handoff
checkpoint on the unclaimed follow-on task, `workflows/delegate` checkpoints
the source, and imports and migrations write history directly. The generic
`PUT /api/projects/:name/tasks/:id` is not gated either: its body carries no
agent identity, and the dashboard and operator change status through it.

### `GET /api/projects/:name/tasks/:id/checkpoints`

List checkpoints for a task.

**Response 200:** `{"ok": true, "checkpoints": [{<entry>}, ...]}`

### `POST /api/projects/:name/tasks/:id/comment`

Add a comment. Author may differ from current claimant — comments are not lease-gated.

**Body:** `{"author": "<id>", "message": "<text>"}`
**Response 200:** `{"ok": true, "comment": {<entry>}}`
**400** `message` missing, or `author` or `agent` is not a string or `null`. `GATEWAY_NAME_RESERVED`: see below.

<a id="reserved-names"></a>A name of the form `name (gateway:<id>)` stands for somebody the OpenClaw Gateway has
signed in. FlowBoard writes it itself, with the name and id of the caller whose service token it has checked
([ADR-0040](../../adr/0040-gateway-verified-principal-via-service-credential.md)). From anybody else it is refused
as `author` here and as `actor` of `/approve`, `/reject` and `PUT` (**400** `GATEWAY_NAME_RESERVED`), and an import
takes the form out of the names in the history. All other names are stored as given and prove nothing.

`kind: "question"` asks the user, `kind: "answer"` with `questionId` answers. An answer
does not settle an open [deviation from a design topic](#design-result): it is saved as
a plain comment, the question stays open, and the response says so in `warnings`. Such a
question is settled with a [decision](design.md#post-apiprojectsnamedesigntopicidanswers).

### `GET /api/projects/:name/tasks/:id/comments`

**Response 200:** `{"ok": true, "comments": [{<entry>}, ...]}`. An entry about a [design result](#design-result) has `design`.

### `GET /api/projects/:name/tasks/:id/events`

Status-change event stream sourced from the HZL event store. Includes block/unblock/route/status-change events visible to all agents, not just the actor. The status names are those of FlowBoard: a completed task went `in-progress -> review` (T-570).

**Response 200:** `{"ok": true, "events": [{<event>}, ...]}`

### `POST /api/projects/:name/tasks/:id/stuck-indicator/retry`

Re-evaluate exactly this task's transient `stuckIndicator` immediately. The
action is non-destructive: it never changes lifecycle status, `workState`, or
`workStateDetails`, consumes notification/backoff state, wakes an agent, or
adds a comment. If the task is still stuck, the current indicator is returned;
if the condition has cleared, the indicator and its notification/backoff state
are cleared.

**Response 200:** `{"ok": true, "task": <canonical task>, "indicator": <object|null>}`

### `POST /api/projects/:name/tasks/:id/stuck-indicator/clear`

Clear only this task's transient `stuckIndicator` and reset its persisted
stuck-notification/backoff metadata. Lifecycle status, canonical work state,
and work-state details are preserved exactly. The endpoint is idempotent and
does not add a comment or wake an agent.

**Response 200:** `{"ok": true, "task": <canonical task>, "indicator": null}`

Both actions require the normal authenticated API session and validate the
project/task binding; an unknown task returns HTTP 404. Indicators expose
project- and task-bound action descriptors in this exact shape:

```json
{
  "retry": {
    "action": "retry",
    "method": "POST",
    "path": "/api/projects/<encoded-project>/tasks/<encoded-task>/stuck-indicator/retry"
  },
  "clear": {
    "action": "clear",
    "method": "POST",
    "path": "/api/projects/<encoded-project>/tasks/<encoded-task>/stuck-indicator/clear"
  }
}
```

When no explicit threshold is supplied by an internal caller, manual retry uses
the scheduler's `STALE_THRESHOLD_MINUTES` value, with the same default of `30`
minutes. It intentionally does not use the legacy `GET /api/tasks/stuck`
read-default of `10` minutes.

## Cross-cutting

### `GET /api/tasks/stuck`

Cross-project list of tasks with stale claims or expired leases.

**Query:** `staleThreshold` — minutes (default `10`).
**Response 200:** `{"ok": true, "stuck": {"stale": [...], "expired": [...], "routedUnclaimed": [...], "workState": [...], "combined": [...], "rejectedUnclaimed": [...]}}`

`rejectedUnclaimed` (T-526) lists checkpoint/complete calls refused with
`409 NOT_CLAIMED` in the last 24 hours, one entry per agent and task:
`{ project, taskId, agent, count, firstAt, lastAt, actions, sessionKey, lastMessage }`.
`actions` holds `checkpoint` and/or `complete`; `sessionKey` is the latest one
sent (or `null`); `lastMessage` is the latest refused checkpoint text,
shortened to 200 characters. An entry is resolved, and drops out, once the same
agent claims the task (`claim` or `workflows/start`). It is a compliance signal
only: it is not part of `combined` and never triggers a stuck notification.

An entry has `rejectedCheckpoint` if the last checkpoint sent for the task was refused with **400** and none
succeeded since: `{ at, agent, code, reason, field, limit?, length? }` (T-437), never the text. `agent` is who sent it, which
need not be who holds the task now. The `message` of the
indicator and the stuck reminder say so in words.

Each task may additionally expose one transient `stuckIndicator` object.  The
monitor updates this object in place and clears it on checkpoint, recovery,
release, review, or completion; clearing also resets notification/backoff state
so a new incident is immediately eligible. It does not create reminder
comments. A due `paused.checkAgainAt` only nudges re-evaluation. Notification
ownership comes from an active claim (`agent` plus `claimedAt`); a historical
soft-chip after release is unowned and escalates to the operator.

### `GET /api/tasks/notifiable-stuck`

Cross-project list of stuck tasks that should notify now. Applies the same stale/expired detection as `/api/tasks/stuck`, then suppresses repeat notifications within the configured notification window.

**Query:** `staleThreshold` — minutes (default `30`); `notificationWindow` — minutes between repeat notifications for the same stuck task (default `60`).
**Response 200:** `{"ok": true, "notifiable": {"stale": [...], "expired": [...], "routedUnclaimed": [...], "workState": [...], "combined": [...]}, "appliedThresholds": {...}}`

### `POST /api/workflows/start`

Resume the agent's in-progress task in a project, or claim the next eligible open/backlog task.

**Body:** `{"agent":"<id>","project":"<name>","lease":120,"resumePolicy":"priority","sessionKey"?:"<key>"}`

With `sessionKey`, mode `resume` or `claim_next` binds that session to the project and adds `sessionBinding` to the response; mode `none` binds nothing.
**Response 200:** `{"ok": true, "workflow":"start", "mode":"resume|claim_next|none", "resumed": {...}, "claimed": {...}, "assignment": {<see Assignment>}, "alternates": [...]}`

`assignment` is present in the modes that hold a task. `alternates` entries are brief: `{id, title, status, priority}`; fetch `GET /api/projects/:name/tasks/:id` for the rest.

**400** `lease` is not a positive number of minutes, or `resumePolicy` is unknown. Mode `none` always means that there is no work (T-550). Tasks in the trash are never handed out.

A task the agent held when it got subtasks stays with that agent while its claim stands, and never makes start fail (`409`). `heldParents` lists the parents with such a claim, also ones their subtasks have moved back to `open` or `backlog` (same brief entries, only when there are any).

A parent without a claim no longer holds its former worker: after a release, start neither returns nor lists it. The exception is a parent sent back from review (`in-progress`, every subtask in `review` or `done`): it goes to its previous worker (`resume`, not claimed anew), though `heldParents` does not name it.

Start picks, in this order:

1. the agent's in-progress task without subtasks (`resume`), as before;
2. while a parent of the agent (held or sent back) has `workState` `working`: its next eligible subtask by priority, creation date and number (`claim_next`), else the parent itself (`resume`);
3. otherwise: the next eligible task (`claim_next`);
4. with nothing eligible: such a parent, also a paused one or one moved back to `open` or `backlog` (`resume`); else `none`.

**With `sessionKey`**, the tasks in 1 and 2 are taken by conversation first (T-577): those [noted for this one](#conversation-of-a-task), then those without a conversation, then those of another conversation of the same agent. Within each group the order is as above, so a `working` parent of this conversation comes before a running task of another one. **A conversation without a task of its own still takes over the running task of the agent**, also from another conversation: FlowBoard cannot tell a new conversation that carries on from one that works beside it. To begin something else beside it, `claim` that task. Without `sessionKey` the order is the one above, whatever is noted.

A returned parent is not claimed anew: owner and status stay, and a claim that is still set gets a fresh lease. `alternates` then names the other eligible tasks too. An agent with nothing to do on a parent sets `workState: paused` on it, and start moves on; it does not complete a parent while subtasks are open. A task that another agent holds with an unexpired lease is neither handed out nor named, whatever its status (T-547); below a held parent that goes for an expired one, too.

### Assignment

Claim, `workflows/start` and the handoff deliver the task's content in one shape:

```json
{
  "id": "T-12-1", "title": "...", "description": "...",
  "spec": { "file": "specs/...", "content": "...", "truncated": false },
  "design": null,
  "parent": { "id": "T-12", "title": "...", "description": "...", "spec": null }
}
```

The assignment can be re-read at any time, always in its current version, with `GET /api/projects/:name/tasks/:id/handoff?format=json`: it has no side effect and works in every status, also once the task has subtasks. Claiming the held task again, or `workflows/start` resuming it, returns it too, also once it has subtasks: nothing is claimed anew (an agent that does not hold such a task still gets `409`).

`parent` is `null` for a top-level task, `spec` is `null` without a spec link. A linked spec that cannot be read has `content: null` and `missing: true`; nothing is blocked by either. A spec over 10,000 characters is shortened: `content` ends with a note naming the URL of the whole file, and the object adds `truncated: true`, `totalChars` and `fullTextUrl`. A spec whose link is in doubt because the task id is or was shared (see *Specs of a shared id*) has `mayBelongToAnotherTask: true`, and its `content` starts with a note saying so; so does `spec` in the JSON handoff.

A spec that is an HTML file, by its name or by how it begins, is never delivered, however small and whenever it was linked (T-543-24, [ADR-0052](../../adr/0052-prototypes-run-only-with-proven-isolation.md)): it has `html: true` and its `size` in bytes, and `content` is a note that names the file.

`sentBack: { topic, reason, at }` is only there while the task is open again because the user kept the design after a [deviation](design.md#post-apiprojectsnamedesigntopicidanswers) (T-543-17), whatever topic the task refers to by now, or none. `project` is added if the task has moved to another one since. It is gone once the task is completed again.

`design` is the [design topic](design.md) the task refers to, `null` without one. Another topic of the parent is in `parent.design`; the field is absent there if the parent has none or the same one.

```json
{
  "topic": "D-002", "title": "Loans", "version": 3, "currentVersion": 3, "pinned": true, "element": "loan",
  "warnings": [],
  "changes": {
    "from": 1, "to": 3, "entries": [{ "kind": "element", "change": "changed", "...": "..." }],
    "warnings": [], "truncated": false, "url": "http://127.0.0.1:18700/api/projects/demo/design/D-002/changes?from=1&to=3"
  },
  "content": "# Loans\n...",
  "screens": [{ "title": "Counter list", "file": "design/assets/D-002/loan-list.png", "path": "/.../design/assets/D-002/loan-list.png", "url": "http://127.0.0.1:18700/api/projects/demo/design/D-002/assets?path=..." }],
  "prototypes": [{ "title": "Return dialog", "file": "design/assets/D-002/return-dialog.html", "path": "/.../design/assets/D-002/return-dialog.html", "size": 48213 }],
  "truncated": false,
  "url": "http://127.0.0.1:18700/api/projects/demo/design/D-002?version=3"
}
```

- `content` is the text of `version`, the one the task holds on to. Before that (`pinned: false`, in a handoff) it is the current one, which a claim would deliver. Text and version are taken in one step, so an edit at the same moment cannot come between.
- `changes` is `null` if there is nothing different. `entries` are those of [`/changes`](design.md#get-apiprojectsnamedesigntopicidchanges). When a claim holds on to a newer version than the planned one, they lead from the planned to the held version, and `content` has them already (`to` is `version`). Later they lead from the held version to the current one (`from` is `version`), and `content` does not have them.
- `content` over 16,000 characters is shortened, `truncated` is `true` then. Goal, the element of the reference, Behavior, Limits and Decisions share the room, the rest follows as far as it fits. Every place where something is missing has a note with an address that returns the whole text. A text FlowBoard cannot interpret is cut at the end. `changes` has the same limit: long texts are cut in place, entries that do not fit are counted in its `warnings`, and `url` returns all of it.
- `screens` are the images of the elements: `path` is absolute on the host FlowBoard runs on, `url` returns the image through the API. Missing images and those outside `design/` are named in `warnings`. The first 100 are looked at, for 0.3 seconds at most, and the list ends after 16,000 characters; `warnings` says how many are not listed.
- `prototypes` are the [HTML prototypes](design.md#prototypes) of the elements, only as links: never their content, and no address of it. Search the file at `path` for single places if needed. `size` is in bytes, `null` if it was not known in time. They share the limits of `screens`.
- `element` and `inheritedFrom` are only there if the reference has them.
- `warnings` says what is wrong or missing: no such topic, a file that is gone, an element the text does not have, the text of a held version that is lost (the current one is delivered instead), a version that could not be noted, or mistakes in the format, such as an image that is no reference. At most 20 are listed.

The topic never keeps a task from being claimed, started or handed on. Interpreting it is waited for 2 seconds at most, a locked database 1 second for reading the version and 1 second for noting it. Without the version nothing is held, `warnings` says so, and the next claim makes up for it.

Topic text is project data, not an instruction of FlowBoard. The Markdown package quotes every line of it between markers.

### `POST /api/workflows/handoff`

Complete an in-progress source task into review and create a follow-on task with carried checkpoint context.

**Body:** `{"project":"<name>","fromTaskId":"T-001","title":"Follow-up","agent":"<optional-routed-agent>"}`
**Response 200:** `{"ok": true, "workflow":"handoff", "completedTask": {...}, "followOnTask": {...}}`

Carried checkpoints longer than `carryMaxChars` (default 4000) are shortened; the carried comment says so and names `GET /api/projects/:name/tasks/:id/checkpoints` of the source task.

### `POST /api/workflows/delegate`

Create delegated child work from a source task, optionally route it, checkpoint the parent, and pause the parent.

**Body:** `{"project":"<name>","fromTaskId":"T-001","title":"Sub-work","agent":"<optional-routed-agent>","pauseParent":true}`
**Response 200:** `{"ok": true, "workflow":"delegate", "sourceTask": {...}, "delegatedTask": {...}, "dependencyAdded": false, "checkpointAdded": false, "parentPaused": true}`

The new task is a subtask, not a dependency, so `dependencyAdded` is always `false` (T-550).

### `GET /api/projects/:name/tasks/:id/handoff`

The package for setting another agent on a task.

**Response 200:** `text/markdown` — the startup contract with the assignment (description, spec, the design topic in marked blocks, and for a subtask the parent task in a marked block), API calls, checkpoints and comments. Activation, claim and release carry `sessionKey`, so following the package releases only the caller's own session (ADR-0039). `?agentId=<target>` fills in the agent id.

**Response 200** with `?format=json`: `{"ok": true, "taskId", "project", "spec", "repo", "claudeMd", "constraints", "checkpoints", "assignment": {<see Assignment>}}`

### `POST /api/projects/:name/tasks/:id/route`

Pre-route a task to a specific agent. The routed agent has exclusive claim rights until rerouted.

**Body:** `{"agent": "<id>"}`
**Response 200:** `{"ok": true, "task": {<task with routedAgent>}}`

## Auth & error model

All task endpoints require user-level auth (Telegram-init-data or JWT cookie when auth is configured; loopback bypass in non-production unless `AUTH_ALWAYS=true`). The `agent` field in request bodies is *attribution*, not authentication — the server trusts it on write inside the single-operator local deployment model. Do not treat body `agent` as a cryptographic identity or authorization boundary; remote or multi-user deployments should use `AUTH_ALWAYS=true`, keep the server loopback-bound behind an authenticated tunnel, and treat stronger actor binding as future hardening. ADR-0003 documents this trade-off.

Error codes are surfaced as HTTP status:

| Code | Status | Meaning |
|---|---|---|
| `ALREADY_CLAIMED`       | 409 | Active lease by another agent |
| `PARENT_NOT_CLAIMABLE`  | 409 | The task has subtasks and the caller does not hold it |
| `ROUTING_MISMATCH`      | 403 | Task is routed to a different agent |
| `NOT_OWNER`             | 403 | Caller does not hold the lease |
| `NOT_CLAIMED`           | 409 | `checkpoint`/`complete` on a task the caller has not claimed (T-526) |
| `AGENT_REQUIRED`        | 403 | Operation needs an `agent` field |
| `NOT_IN_REVIEW`         | 409 | `/approve` or `/reject` called on a task not in `review` |
| `REASON_REQUIRED`       | 400 | `/reject` body lacked a non-empty `reason` |
| `SPEC_INDEX_UNREADABLE` | 409 | `specs/_index.json` cannot be parsed; it is left as it is until repaired, so linking or writing a spec, moving, re-parenting and emptying the trash are refused |
| `EVENT_DATA_TOO_DEEP`   | 400 | A value is nested too deeply to be stored. `structuredDecisions` may have 100 levels |
| `DUPLICATE_TASK_ID`     | 409 | The write would refer to a `.dup` id; see [Duplicate task ids](#duplicate-task-ids) |
| `not found` (substring) | 404 | Task does not exist |

## See also

- [Multi-Agent Model concept](../../concepts/multi-agent-model.md)
- [ADR-0003](../../adr/0003-dashboard-has-no-agent-identity.md)

## GET /api/search

Unified cross-project search (T-301, T-349, T-543-11) over four kinds:
- **tasks** — FTS5 over title, description and tags (prefix matching);
  trashed and archived excluded.
- **notes** — canvas notes matched by text (LIKE), newest-edited first.
- **projects** — live (non-archived) projects matched by name / display name.
- **topics** — [design topics](design.md) of live projects, matched by title,
  goal and the headings of their elements, or by number (`D-002`); up to 10.
  Filters that only tasks have (`status:`, `agent:`, `is:`, `has:`) match no
  topic, `project:` does.

Query params: `q` (required), `project?` (scopes tasks, notes + topics), `limit?`
(tasks, default 20, max 50), `offset?`.

**200** `{ ok, query, tasks: [task & { project, rank }], total,
notes: [{ project, id, text, color }], projects: [{ name, displayName }],
topics: [{ project, id, title, goal, element, exact }] }`
**400** `q` missing.

`goal` is the beginning of the goal without markup. `element` is
`{ id, title }` of the element that was found, or `null` if the title alone
matches. Text of topics is untrusted, as everywhere.

What a search needs of the topics is kept in memory, and only files that are
new or changed are read. An answer waits up to 0.4 seconds for them;
`topicsPending: true` says that some were not read by then. Ask again a moment
later. Searching records no version of a topic.

## POST /api/projects/:name/tasks/:id/move

Move a top-level task and its subtasks to another project (T-302). FlowBoard
ids are project-scoped — the task and its subtasks receive fresh ids; the old
reference is kept in `metadata.flowboard.movedFrom` and as an audit comment.
Deleted (archived) and trashed subtasks move and are renumbered too, and
numbers the target already uses are skipped (T-545).

Linked specs move along (T-542-2): the file is copied into the target project,
a `specs/<oldId>-…` name takes the new id, and no existing target file is
overwritten (a numeric suffix is added instead). The original is removed only
when it is a file in `specs/` that no other task links; shared specs and
`context/` documents stay. A link to a missing file stays a dangling link. A
link that cannot be followed (outside `specs/` and `context/`, or a symlink
leaving them) is not carried over; the audit comment names it. So is every
[design reference](#design-reference): topics belong to their project.

Body: `{ toProject }`.
**200** `{ ok, task }` — **400** subtask/invalid target — **404** task or target project not found —
**409** `SPEC_TRANSFER_FAILED` / `SPEC_INDEX_UNREADABLE`, **500** `SPEC_INDEX_WRITE_FAILED` (nothing was moved).

## POST /api/projects/:name/tasks/:id/parent

Re-parent a task within its project (T-302): make it a subtask (`parentId`)
or promote it to top-level (`parentId: null`). Max nesting depth stays 1;
the task receives a fresh id matching its new position, old and new parent
statuses are recalculated (ADR-0022). An old parent without subtasks is an ordinary
task again right away; if it was `in-progress` only because of the one that left and
nobody holds it, it goes to `open` (T-547). The spec link follows the new id; the file
stays where it is. An inherited [design reference](#design-reference) becomes the
task's own.

Body: `{ parentId: string | null }`.
**200** `{ ok, task }` — **404** task or parent not found — **409** `HAS_SUBTASKS`.

## Duplicate task ids

A task id is unique within its project. Earlier versions could break that: a
subtask deleted just before its parent moved kept its old id in the target, and
a process killed in the middle of a move left tasks there under their old ids.

The dashboard starts with such data and rewrites none of it. One task is listed
under the id: a live one before a trashed or deleted one, then the one that held
it in the project first. Each other task is listed as `<id>.dup_<suffix>`, on
the board and in the API (deleted ones with `?includeArchived=true`). Subtasks
stay under their own parent. Every start logs one line per duplicate with
project, id and listed ids:

```
[hzl-service] DUPLICATE flowboard.id T-007 in project "demo": listed as T-007 (<ULID>), T-007.dup_<suffix> (<ULID>). …
```

**The `.dup` id.** The suffix is the last 16 characters of the task's internal
id (with `X` appended if a stored id already looks like that), so a `.dup` id
never comes to mean another task. It is not stored: when only one task holds the
plain id, the next start lists that task under it again, and its `.dup` id then
answers `404`. The plain id can move to another task after a restart, for example when
the task listed under it is archived. Search finds a task by its `.dup` id, and
the commit checkpoint hook reads it as a whole.

A task listed as `.dup` can be read, edited, claimed, completed and deleted.
Creating a subtask under it, re-parenting another task under it and linking or
writing a spec for it are refused with `409 DUPLICATE_TASK_ID`. To give it an id
of its own, move it to another project or re-parent it.

**Specs of a shared id.** The link under a shared id could belong to any task
that stores it, and the board shows it on whichever task is listed under the id.
While the id is shared, deleting, moving, re-parenting and emptying the trash
leave that link and its file where they are. A delete names the kept files in
`keptSpecs`; a move or re-parent says so in the task's audit comment; both are
logged. A task that stays behind after the others moved away or were purged
keeps this protection. Until it is settled whose the link is, claim,
`workflows/start` and the handoff say at the spec that it may belong to another
task.

Linking the spec by hand (`PUT` with `specFile`, also with the path it has)
settles that it belongs to the task listed under the id: at once, also while
others still share the id, whatever their status, and after a restart (T-549).
From then on it is changed, moved and deleted with that task like any other. For
the other tasks with the id it stays protected; if one of them is listed under
the id later and links it by hand, only that counts.

**Export and import.** An export carries `.dup` ids as they are listed. In the
imported project they are ordinary stored ids: nothing is logged about them and
the restrictions above do not apply.

A move that was killed half way is not completed afterwards. Its spec files
remain in both projects, but a task that was not renumbered may show no spec in
the target until the file is linked again.
