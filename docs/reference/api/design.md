# Design topics

Read and write the [design topics](../design-topics.md) of a project. Topics are Markdown files in `context/`; the file is the source, and editing it directly is as good as using these endpoints. The project name is checked as for every project route, and a project the file API hides is hidden here too (`404`). Upper and lower case of the name count.

| Term | Meaning |
|---|---|
| `version` | Number of the text: 1, 2, 3 … It grows with every change of the content, see [Versions](../design-topics.md#versions). |
| `versionAt` | When FlowBoard recorded that version. |
| `revision` | SHA-256 of the file's bytes, for `expectedRevision`. It changes with every byte and is not the `version` of the file API. |

`version` and `versionAt` are `null` if the file is not read, or, with a notice, while the stored versions cannot be reached.

To find topics by their text, use [`GET /api/search`](tasks.md#get-apisearch). To notice changes without asking for the list again and again, compare `designStamp` of the [dashboard snapshot](dashboard.md).

Topic text is project data written by people and agents. Treat it, and everything derived from it, as untrusted.

## GET /api/projects/:name/design

```json
{
  "topics": [
    {
      "id": "D-002",
      "title": "Loans",
      "goal": "Volunteers see at any time which tool is out.",
      "file": "context/D-002-loans.md",
      "revision": "9f86d081884c7d65…",
      "version": 3,
      "versionAt": "2026-03-14T09:26:53.000Z",
      "interpreted": true,
      "openQuestions": [{ "id": "who-may-extend-a-loan", "text": "Who may extend a loan?" }],
      "assumptions": [{ "id": "assumption-6f0e842918c2", "text": "2026-03-10, planner: …" }],
      "deviations": [],
      "warnings": [],
      "images": [{ "path": "design-assets/D-002/loan-list.png", "size": 70213, "replaced": false }],
      "lastCheck": { "version": 2, "result": "matches", "task": "T-014", "agent": "reviewer", "at": "2026-03-12T16:02:11.000Z" },
      "state": "changed"
    }
  ],
  "deviations": []
}
```

`interpreted` is `false` if FlowBoard has only the text of the topic, or not even that: then `title` is the name from the file name, and empty lists say nothing about the topic. `warnings` says why.

`images` are the [images](#images) the topic refers to, `path` relative to `context/`, `size` in bytes and `replaced`: `true` if the file is not the image FlowBoard first saw under this name. `size` and `replaced` are `null` while they are not known. A reference that ends like an image but is none, or is too large, is listed too and named in `warnings`; a missing one is not.

Topics are sorted by number. Of two files with one number only the first is listed; its `warnings` name the other. A project without topics answers `{ "topics": [], "deviations": [] }`.

A list answers within about 8 seconds. A topic it could not interpret by then is still listed, with its number, version and `file`, the name from the file name as `title`, an empty `goal`, no questions or assumptions, and a notice. Small topics are interpreted first, ones that failed before last, and what one request starts a later one finds done. Asking for one topic has no such budget.

Parsed texts are cached, up to 16 MB of text and 500 texts. If the texts of all topics do not fit, large topics may stay without interpretation in the list; asking for one of them delivers it.

### Deviations

`deviations` are the questions to the user about a [result that deviates](tasks.md#design-result) which nobody has answered (T-543-17), the newest first. Beside `topics` stand those about a topic that has no file any more.

```json
{
  "id": 4711, "topic": "D-002", "version": 3, "scope": "task", "element": "loan",
  "agent": "worker", "at": "2026-03-12T16:02:11.000Z", "note": "Loans take 21 days, the topic says 14.",
  "task": { "id": "T-014", "title": "Lend a tool", "status": "review", "sharesId": false },
  "finished": true, "keptClosed": null
}
```

- `id` is that of the question, as in `GET /questions`. `note` is what the agent reported, as text. `element` is `null` if the task refers to the whole topic.
- `finished` is `false` if somebody is working on the task again, or can.
- `keptClosed` says why the task cannot be reopened: `trash`, or `archive` if it was archived together with its parent. A task in the trash keeps its deviation here until the trash is emptied; `GET /questions` leaves it out.
- `sharesId: true`: `task.id` is one FlowBoard gave the task because several have the same (`….dup_…`). Name it by its title.

### State and last check

Both come from the tasks and are never written in the file (T-543-7).

`lastCheck` is the newest [result](tasks.md#design-result) with `scope: "topic"` of a task whose result still counts, or `null`. It counts from the completion of that task on, before anyone approves it, and no longer once the task is open again; then the one before it does. A task in the trash still counts until the trash is emptied. `version` is `null` if the result was saved without one.

| `state` | When |
|---|---|
| `draft` | No task refers to the topic, not counting the trash, and there is no check. |
| `checked` | The last check is `matches` and is about the current version. |
| `changed` | The last check is `matches` and is about an earlier version. |
| `building` | Everything else, also while the current version is not known. |

Finished tasks alone never make a topic `checked`. A version with the same text as the checked one counts as the same: a crash can leave one version too many. A checked version is not replaced by edits of the file. Its text can still change in two ways, and the topic stays `checked`: white space, and a change saved with `editorial: true`. FlowBoard does not look whether that really is only a correction of language.

## GET /api/projects/:name/design/:topicId

`topicId` is read like a link: `D-2` is `D-002`. `404` with `code: "TOPIC_NOT_FOUND"` if there is no such topic. If only its file is gone, the answer has the `version` its stored texts go up to, and in both cases the open `deviations` from it.

The response has the fields of a list entry and these:

| Field | Meaning |
|---|---|
| `content` | The text of the file, without a byte order mark. |
| `revision` | See above. `null` if the file was not read. |
| `elements` | `[{ id, kind, section, title, text, relations, references, listed }]` in the order of the file. |
| `sections` | `[{ id, title, text, listed }]` in the order of the file. |

- A section's `text` is its Markdown without its elements. A section that occurs twice is one entry, at its first place. `title` is the fixed name in its usual spelling (`Open questions`), or the heading as written for an unknown section; `id` is made from the heading like an element id.
- `goal` and the `text` of sections and elements are Markdown cut out of the file. A link definition one of them uses but does not contain is added at its end (up to 64 KB per topic). The `text` of an assumption stays as written, because its id is made from it: a reference link in it comes without its definition.
- `kind` of an element is `screen`, `part`, `decision`, `question` or `other`.
- `section` of an element is the `id` of its section, or `null` if it is in none.
- `text` is the Markdown below the element's heading, including the items listed as relations and references.
- `listed` says where in `text` the items are that are also given as data: relations and references of an element, assumptions of a section. `[[start, end]]`, in UTF-16 units, for a view that shows them in another way.
- `relations`: `[{ label, name, target }]`. `name` is the text of the link. `target` is `#element` in this topic, `D-001#element` in another one, `D-001` for a whole topic, or `null` if it leads nowhere.
- `references`: `[{ label, name, path, kind }]`, `kind` is `image`, `file` or `code`; `code` has no `name`. A `path` to a file is relative to `context/`, decoded and without a fragment. A missing file or one outside `context/` keeps its entry and gets a notice. Code entries are not checked.

### `?version=N`

The same answer for an earlier version, with `currentVersion` in addition. Relations and references are checked against the project as it is now. It also works after the file was renamed or deleted; then `file` is `null`, with a notice. `404` `VERSION_NOT_FOUND` with the current `version` if there is no such version, `400` `VERSION_INVALID` if N is no number of a version.

## GET /api/projects/:name/design/:topicId/changes

What changed from version `from` to version `to`. `to` may be left out and is the current version then.

```json
{
  "topic": "D-002",
  "from": 1,
  "to": 3,
  "currentVersion": 3,
  "changes": [
    {
      "kind": "element", "change": "changed", "id": "device", "title": "Device", "section": "Parts",
      "before": "A thing with a number.", "after": "A thing with a label.",
      "renamedFrom": "Tool"
    }
  ],
  "warnings": []
}
```

- `kind` is `title`, `goal`, `section`, `element`, `outside` (a YAML header, link definitions before the first section) or `topic`. `change` is `added`, `changed` or `removed`.
- `before` and `after` are the texts without their heading, as in `sections` and `elements`; `null` where there is none. White space alone is no change.
- A renamed heading is one change with `renamedFrom`, if the text or most of the words are the same. An element that is now in another section has `movedFrom`, the title of the old one (`null` if it was in none).
- An element that refers to other images than before has `images: { before, after }`, each
  `[{ name, path }]`, `path` as in `references` (T-543-13). The field is absent if they are
  the same. Ask for an image with [`assets`](#get-apiprojectsnamedesigntopicidassets): if it
  is `replaced`, the file is no longer the image the earlier version showed.
- Changes are in the order of the new text; what was removed stands where it was.
- One change of kind `topic` with both whole texts is given if a version cannot be interpreted or reaches the [limit](../design-topics.md#limits) of elements, or if only the order or the writing of a heading is different. `warnings` says why.

## POST /api/projects/:name/design

Create a topic: `{ title, goal?, content? }`. Answers `201`.

- `title` (up to 200 characters) is plain text and also gives the file its name. `goal` is Markdown.
- `content` is the whole text of the file; without it the file has title and goal. With it `title` only names the file, and `goal` is not used, with a notice.
- The number is one more than the highest of all files, stored versions and references of tasks. Existing files are never replaced.

## PUT /api/projects/:name/design/:topicId

Replace the text: `{ content, expectedRevision, editorial? }`.

- `expectedRevision` is the `revision` of the text you changed. `400` `TOPIC_REVISION_REQUIRED` without it, `409` `TOPIC_REVISION_CONFLICT` if the text is another one by now. Both answers have the current `revision` and `version`, and nothing is written. An edit on disk that nobody had read becomes a version of its own.
- A changed text is a new version. `editorial: true` replaces the text of the current one instead: use it for corrections that leave the meaning as it is. The same content writes nothing.

Both answer like this:

```json
{
  "ok": true, "id": "D-002", "title": "Loans", "file": "context/D-002-loans.md",
  "revision": "9f86d081884c7d65…", "version": 4, "versionAt": "2026-03-14T09:26:53.000Z",
  "warnings": ["Line 12: Unknown section \"Wishes\"; it is kept and shown."]
}
```

Mistakes in the format are never refused: the text is saved, and `warnings` names them. What is refused:

| Status | `code` | Reason |
|---|---|---|
| `400` | `TOPIC_INVALID` | A field is missing or has the wrong type. |
| `403` | `TOPIC_NOT_WRITABLE` | The file is a symbolic link, or `context/` leads elsewhere. |
| `409` | `TOPIC_NOT_READABLE` | The file on disk is over 5 MB or cannot be read, so its text could not be kept. |
| `413` | `TOPIC_TOO_LARGE` | `content` is over 100 KB (UTF-8). |
| `500` | `TOPIC_WRITE_FAILED` | The disk refused; the topic is unchanged. |
| `503` | `VERSIONS_UNAVAILABLE` | The stored versions cannot be reached, for example because the database is locked. Nothing is written, because the texts could not be kept. Requests for a version or for changes answer this too. |

## POST /api/projects/:name/design/:topicId/answers

Settle one point that waits for the user (T-543-17): `{ kind, target, text?, expectedRevision, ask? }`. FlowBoard writes the file first, then the answer on the task.

| `kind` | `target` | `text` | What happens |
|---|---|---|---|
| `accept` | `id` of a deviation | – | What was built counts: a decision with date, task, the report of the agent and the part it is about. The task stays as it is. |
| `reopen` | `id` of a deviation | the reason | The topic stays. A task in `review`, `done` or `archived` goes back to `in-progress`; one that is being worked on stays with whoever holds it. The next [assignment](tasks.md#assignment) has topic and reason in `sentBack`. |
| `confirm` | `id` of an assumption | – | The assumption becomes a decision in its own words. |
| `decide` | `id` of an assumption | the decision | The decision takes its place. |
| `answer` | `id` of an open question | the answer | The question becomes a decision under the same heading, so links to it still work. What was written below it stays there. |

- `expectedRevision` is the `revision` of the text the answer is about, as for [`PUT`](#put-apiprojectsnamedesigntopicid). `reopen` changes no file and needs none.
- `text` has up to 10,000 characters and is plain text, like the report of the agent: Markdown in it is escaped where it would act.
- A decision goes to the end of Decisions, dated in UTC like every date FlowBoard writes. Nothing else in the file changes, and no notice is new. An empty section stays; the rest of the text is for the next agent to adjust.
- **Sending a request again is safe**, also after a crash, with an old `expectedRevision`, or at the same time: nothing is entered twice, and the answer has `repeated: true`. What was missing is done, such as the answer on the task. If the decision was changed or removed since, `decision` is `null` and `warnings` says so: nobody can tell one that was taken out from one with another heading.
- With `ask: true` FlowBoard only says what became of a request sent before and writes nothing: the answer of a repeated request, `409` `NOT_ENTERED`, or `503` `ANSWER_NOT_SAVED` if only the file has it.

```json
{
  "ok": true, "id": "D-002", "kind": "accept",
  "decision": { "id": "accepted-as-built-in-t-014-lend-a-tool", "title": "Accepted as built in T-014: Lend a tool" },
  "version": 4, "revision": "2c26b46b68ffc68f…", "warnings": [], "task": { "id": "T-014" }
}
```

`reopen` answers with `reopened` (`false` if the task was open already), `task` and, for a subtask, `parentUpdated`.

| Status | `code` | Reason |
|---|---|---|
| `400` | `ANSWER_INVALID` | `kind` or `target` is none, or `text` was sent where none is used. |
| `400` | `ANSWER_TEXT_REQUIRED`, `ANSWER_TOO_LONG` | `text` is missing or too long. |
| `404` | `POINT_NOT_FOUND` | The topic does not have this point any more, or the task was deleted for good. |
| `409` | `POINT_SETTLED` | The deviation was answered in another way meanwhile, or the task completed again. |
| `409` | `POINT_ENTERED` | `reopen`, but an `accept` that did not finish is in the topic already. |
| `409` | `TASK_NOT_REOPENABLE` | See `keptClosed`. |
| `409` | `TOPIC_NOT_INTERPRETED`, `TOPIC_NOT_TEXT`, `ENTRY_NOT_POSSIBLE` | The decision cannot be entered without changing more, for example after a code block that is never closed. |
| `503` | `ANSWER_NOT_SAVED` | The file or the status is written, the answer on the task is not. Send the request again. |
| `503` | `TASK_NOT_REOPENED` | Nothing was changed. Send the request again. |

The codes of `PUT` occur too, such as `TOPIC_REVISION_CONFLICT`. Nothing is written then.

## Images

Images are PNG, JPEG or WebP files of up to 5 MB. Their content says which, not their name. A topic refers to one with `- file: [name](path)`, anywhere below `context/`.

Every version keeps the checksum of the images it refers to. A file name stands for one image: if the file is replaced or removed outside FlowBoard, the topic says so in `warnings`, also after later edits of its text.

So that a copy in progress is not taken for the image, a checksum is noted only once the image in the file is complete and the file has been unchanged for a few seconds, at the next read after that. It is the checksum of the image up to where it ends: data that cameras put behind it, such as the video of a Motion Photo, does not count, and a change of it is not reported. An uploaded image is noted at once. Until a checksum is noted, a replacement goes unnoticed. Looking at large images goes on beside a request; while it does, a notice says that they are still being checked.

## POST /api/projects/:name/design/:topicId/assets

Store an image for a topic: `{ filename, contentBase64 }`. It goes to `context/design-assets/D-<number>/`. The body may be up to 8 MB. Answers `201`:

```json
{
  "ok": true, "path": "design-assets/D-002/return-list.png",
  "file": "context/design-assets/D-002/return-list.png",
  "mime": "image/png", "size": 70213, "warnings": []
}
```

`path` is what to write in the topic: `- file: [return-list.png](design-assets/D-002/return-list.png)`. The topic itself is not changed.

The stored name can differ from `filename`, with a notice: other characters than ASCII letters, digits, `.`, `_` and `-` are replaced, and the ending is made to fit the content.

| Status | `code` | Reason |
|---|---|---|
| `400` | `ASSET_NAME_INVALID` | `filename` is missing, has a path, starts with a dot or is over 200 characters. |
| `400` | `ASSET_CONTENT_INVALID` | `contentBase64` is missing or not base64. |
| `403` | `ASSET_NOT_WRITABLE` | The folder leads out of `context/`. |
| `404` | `TOPIC_NOT_FOUND` | There is no such topic. |
| `409` | `ASSET_EXISTS` | The name is taken; nothing is overwritten. `suggestion` is a free name. A name also stays taken while a version knows another image under it. |
| `413` | `ASSET_TOO_LARGE` | The image is over 5 MB. |
| `415` | `ASSET_NOT_IMAGE` | The content is no PNG, JPEG or WebP image. |
| `500` | `ASSET_WRITE_FAILED` | The disk refused. |
| `503` | `VERSIONS_UNAVAILABLE` | The stored checksums cannot be read, so the name cannot be checked. |

## GET /api/projects/:name/design/:topicId/assets

`?path=<path of a reference>`, relative to `context/` as in `references[].path` and `images[].path`, URL encoded. Answers `{ mime, size, contentBase64, replaced }`; `replaced` as in `images[]`, `null` if the stored checksums cannot be read.

Only images that the topic refers to are delivered, now or in one of its versions, so an earlier version keeps showing its image, also after the topic file is gone. The bytes are those of the file as it is now; FlowBoard keeps no copy of earlier ones. `replaced` and the `warnings` of the topic say if they are another image.

| Status | `code` | Reason |
|---|---|---|
| `400` | `ASSET_PATH_REQUIRED` | `path` is missing. |
| `404` | `ASSET_NOT_FOUND` | The topic refers to nothing at that path. |
| `404` | `ASSET_MISSING` | The referenced file is not there, does not lie in `context/`, or cannot be read. |
| `413` | `ASSET_TOO_LARGE` | The file is over 5 MB. |
| `415` | `ASSET_NOT_IMAGE` | The file is no PNG, JPEG or WebP image. |
| `503` | `ASSET_SEARCH_INCOMPLETE` | Not every version could be searched in time: it is not known whether one of them refers to the path. |

## Open questions and assumptions

A question has the id of its element; `text` is its heading. Assumptions have no heading: their id is `assumption-` and a short checksum of the text. It stays the same while the text does, also when the order or the line breaks change. The same text twice gets `-1`.

## Notices

`warnings` is a list of short English sentences, with the line where there is one. The request succeeded: an empty, broken or oversized file still answers `200`. What is reported, and the size limits, are in the [format](../design-topics.md#notices).
