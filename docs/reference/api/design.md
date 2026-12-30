# Design topics

Read and write the [design topics](../design-topics.md) of a project. Topics are Markdown files in `design/`; the file is the source, and editing it directly is as good as using these endpoints. The project name is checked as for every project route, and a project the file API hides is hidden here too (`404`). Upper and lower case of the name count.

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
      "file": "design/D-002-loans.md",
      "revision": "9f86d081884c7d65…",
      "version": 3,
      "versionAt": "2026-03-14T09:26:53.000Z",
      "interpreted": true,
      "openQuestions": [{ "id": "who-may-extend-a-loan", "text": "Who may extend a loan?", "details": "Nobody can …", "recommended": "Members too", "answers": [{ "name": "Only volunteers", "text": "they keep …", "recommended": false }, { "name": "Members too", "text": "less work …", "recommended": true }], "cut": false, "checksum": "6f0e842918c2" }],
      "assumptions": [{ "id": "assumption-6f0e842918c2", "text": "2026-03-10, planner: …" }],
      "deviations": [],
      "warnings": [],
      "images": [{ "path": "assets/D-002/loan-list.png", "size": 70213, "replaced": false }],
      "prototypes": [{
        "path": "assets/D-002/return-dialog.html", "size": 48211, "replaced": false, "problem": null,
        "title": "Return dialog", "preview": "assets/D-002/return-dialog.png", "since": "2026-03-14T09:26:53.000Z"
      }],
      "lastCheck": { "version": 2, "result": "matches", "task": "T-014", "agent": "reviewer", "at": "2026-03-12T16:02:11.000Z" },
      "approval": null,
      "state": "changed",
      "work": {
        "seen": "k3VfYyq0b1cE0m9sT7uVxA",
        "review": [{ "id": "T-015", "title": "Print the list" }],
        "open": [],
        "dropped": [],
        "sendBack": [{ "id": "T-015", "title": "Print the list" }, { "id": "T-014", "title": "Lend a tool" }],
        "workedAt": "2026-03-13T11:20:41.000Z"
      }
    }
  ],
  "deviations": []
}
```

`interpreted` is `false` if FlowBoard has only the text of the topic, or not even that: then `title` is the name from the file name, and empty lists say nothing about the topic. `warnings` says why.

`images` are the [images](#images) the topic refers to, `path` relative to `design/`, `size` in bytes and `replaced`: `true` if the file is not the image FlowBoard first saw under this name. `size` and `replaced` are `null` while they are not known, `replaced` also as long as [no checksum](#images) of the image was noted for this version or an earlier one. A reference that ends like an image but is none, or is too large, is listed too and named in `warnings`; a missing one is not.

`prototypes` are the [prototypes](#prototypes) the topic refers to, as for a [single topic](#get-apiprojectsnamedesigntopicid), and in the list also (T-557): `title` of the element that shows it, `preview`, the path of the first image there or `null`, and `since`, when FlowBoard recorded the first version with it. Until its checksum is noted, `since` is the `versionAt` of the topic.

Topics are sorted by number. Of two files with one number only the first is listed; its `warnings` name the other. A project without topics answers `{ "topics": [], "deviations": [] }`.

If the project has something else in the place of `design/`, the answer has `problem: { message, topics }` in addition: a file of that name, or a folder with another spelling, such as `Design/`, on a volume that finds it under both names. Nothing is read or written there, and `topics` is the number of files with the name of a topic in it. `message` says what to rename.

A list answers within about 8 seconds. A topic it could not interpret by then is still listed, with its number, version and `file`, the name from the file name as `title`, an empty `goal`, no questions or assumptions, and a notice. Small topics are interpreted first, ones that failed before last, and what one request starts a later one finds done. Asking for one topic has no such budget.

Parsed texts are cached, up to 16 MB of text and 500 texts. If the texts of all topics do not fit, large topics may stay without interpretation in the list; asking for one of them delivers it.

### `?since=<time>`

With a time such as `2026-03-14T09:26:53.000Z`, every topic has `news` in addition (T-557): what is new on it since then, or `null`. `400` `SINCE_INVALID` if it is no time.

```json
"news": { "isNew": false, "from": 3, "to": 5, "at": "2026-03-14T09:26:53.000Z", "earlier": false }
```

- `isNew` is `true` if FlowBoard has no version of the topic from before; `from` is `null` then. Otherwise ask for [`changes`](#get-apiprojectsnamedesigntopicidchanges) with `from` and `to` to see what is different. `at` is the `versionAt` of `to`, or, if a later edit of the file went into that version, the time of that edit.
- **What the user settled in FlowBoard is no news.** Versions made by [`accept`, `decide` and `answer`](#post-apiprojectsnamedesigntopicidanswers) are left out, and `from` and `to` never have one between them: if there is one, they are the changes after the last such answer, and `earlier: true` says that there were others before it.
- Nobody knows who made any other version. A decision an agent entered after a conversation, a topic the user created, and an edit the user made in the file count as new.
- A version counts from the moment FlowBoard recorded it, so an edit of a file is new once it was read. What makes no version is no news: white space, `editorial: true`, and a confirmed assumption. An edit that went into [the version of an edit](../design-topics.md#versions) from before that time is new (T-570); the comparison is with the version before it, so it also shows what that first edit changed. A text that was changed and changed back is no news either.
- `null` also if the version of the topic is not known at the moment.

### Deviations

`deviations` are the questions to the user about a [result that deviates](tasks.md#design-result) which nobody has answered (T-543-17), the newest first. Beside `topics` stand those about a topic that has no file any more.

```json
{
  "id": 4711, "topic": "D-002", "version": 3, "scope": "task", "element": "loan",
  "agent": "worker", "at": "2026-03-12T16:02:11.000Z", "note": "Loans take 21 days, the topic says 14.",
  "screenshots": [{
    "path": "assets/D-002/loan-list-built.png", "of": "assets/D-002/loan-list.png", "title": "Loan list",
    "note": "Rows instead of cards.", "agent": "worker", "changed": false, "places": ["Loan list", "Loan"], "usable": true
  }],
  "task": { "id": "T-014", "title": "Lend a tool", "status": "review", "sharesId": false },
  "finished": true, "keptClosed": null
}
```

- `id` is that of the question, as in `GET /questions`. `note` is what the agent reported, as text. `element` is `null` if the task refers to the whole topic.
- `screenshots` are those the agent [sent](tasks.md#screenshots-of-a-deviation) (T-543-23), empty if there are none. `path` is what was built, `of` the image of the design in `version`, the one that was compared, and `title` the element it is in there. `of` is `null` if the agent named none or that version does not show it. Without a `version` it is an image of the current text. `agent` named it last, which need not be the one who reported the deviation. `changed` is `true` if the topic does not show `of` any more, `null` if that is not known. `places` are the titles of the elements in which the screenshot would take the place of `of`, `null` like `changed`; decisions are never among them. `usable` says that it can take the place of `of` with [`accept`](#post-apiprojectsnamedesigntopicidanswers).
- `finished` is `false` if somebody is working on the task again, or can.
- `keptClosed` says why the task cannot be reopened: `trash`, or `archive` if it was archived together with its parent. A task in the trash keeps its deviation here until the trash is emptied; `GET /questions` leaves it out.
- `sharesId: true`: `task.id` is one FlowBoard gave the task because several have the same (`….dup_…`). Name it by its title.

### State and last check

How far a topic is follows from its tasks, from the last comparison with the whole topic and from the approval of the user. It is never written in the file (T-543-7, T-576).

| `state` | Shown as | When |
|---|---|---|
| `draft` | No tasks linked | No task refers to the topic, not counting the trash, and no comparison or approval counts. What the topic says may be built already. |
| `building` | Building | A task is in `backlog`, `open` or `in-progress`. |
| `built` | Built, not checked | All tasks are in `review`, `done` or `archived`, and nobody has compared the result with the whole topic since. |
| `checked` | Checked, waiting for you | That was done, whether the result matches or deviates. The user has the next word. |
| `done` | Done | The user has [approved](#post-apiprojectsnamedesigntopicidapproval) the topic. |
| `changed` | Changed since last check, Changed since approval | The topic has another text than the one that was compared or approved, and nobody has worked on a task since. |

**A comparison and an approval are about what there was at that moment.** They count until

- the topic gets a new version with another text. A correction with `editorial: true`, a [confirmed assumption](#post-apiprojectsnamedesigntopicidanswers) and white space are none; FlowBoard does not look whether an `editorial` change really is only one of language. A version with the same text as the one that was compared counts as the same: a crash can leave one version too many. A version that was compared or approved is not replaced by edits of the file.
- somebody works on a task of the topic: one is new, is opened again, is started, or is finished only now. A task that was unfinished already at that moment, and still is as it was, changes nothing. Approving a task is no work, and neither is archiving one, finished or not.
- a task is linked to the topic that is not `done` or `archived`, however old it is: the topic is `building` again, or `built` if the task is in `review`. This goes for comparisons that came through [`check`](#post-apiprojectsnamedesigntopicidcheck) and for approvals. Once the task is approved or archived, or has another topic, it does not matter any more.

**What the user took as built is no change to compare anew.** If all versions since then come from deviations the user [accepted](#post-apiprojectsnamedesigntopicidanswers), and no deviation from the topic is open any more, the comparison and the approval still count: a compared topic is `checked` and waits for the user, an approved one stays `done`. As long as a deviation is open, or with any other change of the content beside it, the topic is `changed`.

While the current version is not known, neither counts.

`lastCheck` is the newest comparison with the whole topic, or `null`. It comes from [`check`](#post-apiprojectsnamedesigntopicidcheck), then `task` is `null` and `note` is there, or from a task that was completed with a [result](tasks.md#design-result) with `scope: "topic"`. That one counts from the completion on and no longer once the task is open again; then the one before it does. A task in the trash still counts until the trash is emptied. `version` is `null` if the result was saved without one.

`approval` is the last approval that was not taken back, `{ version, by, at, compared }`, or `null`. It stays there if it does not count any more; `state` says whether it does. `compared` is `false` if nobody had compared the result with that very state before.

`work` says what an approval would do with the tasks of the topic, `{ id, title }` each:

- `seen`: a short text that is another one once somebody has worked on a task of the topic or has compared it. Send it back as `expectedWork` of an [approval](#post-apiprojectsnamedesigntopicidapproval). Approving a task does not change it. It has no other meaning.
- `review`: it approves these.
- `open`: these stay as they are, with `status` and `blocked`: not finished, `blocked` in review, or a main task in review with a part that is neither finished nor approved with it, such as one that is blocked or belongs to another topic. Then `left` has the ids of those parts. Tasks in the trash, and main tasks that only have a subtask in the topic, are in neither list.
- `dropped`: these were archived without being finished. They keep nobody from an approval.
- `sendBack`: up to 20 finished tasks that can go back to work with [`rework`](#post-apiprojectsnamedesigntopicidanswers), the one finished last first. Main tasks only if there is no other, and none of `dropped`.
- `workedAt`: when somebody last worked on one of the tasks, or put one away unfinished. `null` if that is not known.

## GET /api/projects/:name/design/:topicId

`topicId` is read like a link: `D-2` is `D-002`. `404` with `code: "TOPIC_NOT_FOUND"` if there is no such topic. If only its file is gone, the answer has the `version` its stored texts go up to, and in both cases the open `deviations` from it.

The response has the fields of a list entry and these:

| Field | Meaning |
|---|---|
| `content` | The text of the file, without a byte order mark. |
| `revision` | See above. `null` if the file was not read. |
| `elements` | `[{ id, kind, section, title, text, relations, references, listed }]` in the order of the file. |
| `sections` | `[{ id, title, text, listed }]` in the order of the file. |
| `prototypes` | The [prototypes](#prototypes) the text refers to: `[{ path, size, replaced, problem }]`, the first three as in `images`. `problem` says why one is not shown, such as its size, or is `null`. Never its content. |

- A section's `text` is its Markdown without its elements. A section that occurs twice is one entry, at its first place. `title` is the fixed name in its usual spelling (`Open questions`), or the heading as written for an unknown section; `id` is made from the heading like an element id.
- `goal` and the `text` of sections and elements are Markdown cut out of the file. A link definition one of them uses but does not contain is added at its end (up to 64 KB per topic). The `text` of an assumption stays as written, because its id is made from it: a reference link in it comes without its definition.
- `kind` of an element is `screen`, `part`, `decision`, `question` or `other`.
- `section` of an element is the `id` of its section, or `null` if it is in none.
- `text` is the Markdown below the element's heading, including the items listed as relations and references.
- `listed` says where in `text` the items are that are also given as data: relations and references of an element, assumptions of a section. `[[start, end]]`, in UTF-16 units, for a view that shows them in another way.
- `relations`: `[{ label, name, target }]`. `name` is the text of the link. `target` is `#element` in this topic, `D-001#element` in another one, `D-001` for a whole topic, or `null` if it leads nowhere.
- `references`: `[{ label, name, path, kind }]`, `kind` is `image`, `file` or `code`; `code` has no `name`. A `path` to a file is relative to `design/`, decoded and without a fragment; Markdown in `context/` and `specs/` is `../context/…` and `../specs/…`. A missing file or any other one outside `design/` keeps its entry and gets a notice. Code entries are not checked.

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
  is `replaced`, the file is no longer the image the earlier version showed; `null` says that
  FlowBoard cannot tell.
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
  "ok": true, "id": "D-002", "title": "Loans", "file": "design/D-002-loans.md",
  "revision": "9f86d081884c7d65…", "version": 4, "versionAt": "2026-03-14T09:26:53.000Z",
  "warnings": ["Line 12: Unknown section \"Wishes\"; it is kept and shown."]
}
```

Mistakes in the format are never refused: the text is saved, and `warnings` names them. What is refused:

| Status | `code` | Reason |
|---|---|---|
| `400` | `TOPIC_INVALID` | A field is missing or has the wrong type. |
| `409` | `DESIGN_FOLDER_UNUSABLE` | `design` is a file, or the folder has another spelling, such as `Design/`. |
| `403` | `TOPIC_NOT_WRITABLE` | The file is a symbolic link, or `design/` leads elsewhere. |
| `409` | `TOPIC_NOT_READABLE` | The file on disk is over 5 MB or cannot be read, so its text could not be kept. |
| `413` | `TOPIC_TOO_LARGE` | `content` is over 100 KB (UTF-8). |
| `500` | `TOPIC_WRITE_FAILED` | The disk refused; the topic is unchanged. |
| `503` | `VERSIONS_UNAVAILABLE` | The stored versions cannot be reached, for example because the database is locked. Nothing is written, because the texts could not be kept. Requests for a version or for changes answer this too. |

## POST /api/projects/:name/design/:topicId/answers

Settle one point that waits for the user (T-543-17): `{ kind, target, text?, expectedRevision, images?, ask? }`. FlowBoard writes the file first, then the answer on the task.

| `kind` | `target` | `text` | What happens |
|---|---|---|---|
| `accept` | `id` of a deviation | – | What was built counts: a decision with date, task, the report of the agent and the part it is about. The task stays as it is. |
| `reopen` | `id` of a deviation | the reason | The topic stays. A task in `review`, `done` or `archived` goes back to `in-progress`; one that is being worked on stays with whoever holds it. The next [assignment](tasks.md#assignment) has topic and reason in `sentBack`. |
| `rework` | `id` of a finished task of the topic, such as one of `work.sendBack` | what is off | The user looked at the result and something is wrong, though no agent reported it (T-576). The task goes back to work like with `reopen`, and the next assignment has the words in `sentBack`. In its history stand a deviation from the topic and its answer. Nothing is left that waits for the user. |
| `confirm` | `id` of an assumption | – | The assumption becomes a decision in its own words. The topic keeps its version. |
| `decide` | `id` of an assumption | the decision | The decision takes its place. |
| `answer` | `id` of an open question | the answer | The question becomes a decision under the same heading, so links to it still work. What was written below it stays there. |

- `expectedRevision` is the `revision` of the text the answer is about, as for [`PUT`](#put-apiprojectsnamedesigntopicid). `reopen` and `rework` change no file and need none.
- `accept`, `decide` and `answer` make a new version. After `accept` a topic [can still count as compared or approved](#state-and-last-check). `confirm` makes none (T-543-20): what is wanted stays the same, so a checked topic stays `checked`, and no task reports a change. The text of the current version is replaced, as with `editorial: true`. If somebody else changed the file meanwhile, the request is refused with `409`, and their text is recorded like every edit of the file: as a version of its own, unless the current one is itself an edit of the last two minutes that no task or check holds on to. Then it goes into that one.
- `version` in the answer is the one the decision was entered in, also when a request is sent again later.
- `images`, only for `accept`, puts screenshots of the deviation in the place of images of the design (T-543-23): `[{ of, path, sha256 }]`, the first two as in [`screenshots`](#deviations), every image named once. `sha256` is the one [`assets`](#get-apiprojectsnamedesigntopicidassets) gave with the image that was looked at: no other one is taken. The references to `of` lead to `path` then, in the same write and the same new version as the decision. Those in elements under Decisions stay, because they say what was agreed then. The words of the link stay, unless they are the name of the old file. No image file is changed or deleted, and earlier versions keep showing the old image. Without `images` the references stay as they are.
- `text` has up to 10,000 characters and is plain text, like the report of the agent: Markdown in it is escaped where it would act.
- A decision goes to the end of Decisions, dated in UTC like every date FlowBoard writes. Nothing else in the file changes, and no notice is new. An empty section stays; the rest of the text is for the next agent to adjust.
- **Sending a request again is safe**, also after a crash, with an old `expectedRevision`, or at the same time: nothing is entered twice, and the answer has `repeated: true`. What was missing is done, such as the answer on the task. If the decision was changed or removed since, `decision` is `null` and `warnings` says so: nobody can tell one that was taken out from one with another heading. An `accept` always answers with the `images` that were taken, as `[{ of, path }]`. If they are others than those asked for, for example because somebody accepted it in another window first, the first ones stay, and `warnings` says so.
- With `ask: true` FlowBoard only says what became of a request sent before and writes nothing: the answer of a repeated request, `409` `NOT_ENTERED`, or `503` `ANSWER_NOT_SAVED` if only the file has it.

```json
{
  "ok": true, "id": "D-002", "kind": "accept",
  "decision": { "id": "accepted-as-built-in-t-014-lend-a-tool", "title": "Accepted as built in T-014: Lend a tool" },
  "images": [], "version": 4, "revision": "2c26b46b68ffc68f…", "warnings": [], "task": { "id": "T-014" }
}
```

`reopen` and `rework` answer with `reopened` (`false` if the task was open already), `task` and, for a subtask, `parentUpdated`.

| Status | `code` | Reason |
|---|---|---|
| `400` | `ANSWER_INVALID` | `kind`, `target` or `images` is none, or `text` or `images` were sent where none are used. |
| `400` | `ANSWER_TEXT_REQUIRED`, `ANSWER_TOO_LONG` | `text` is missing or too long. |
| `404` | `POINT_NOT_FOUND` | The topic does not have this point any more, the task was deleted for good, or, for `rework`, does not refer to the topic. |
| `409` | `POINT_SETTLED` | The deviation was answered in another way meanwhile, or the task completed again. |
| `409` | `NOT_ENTERED` | Only with `ask: true`: the request has entered nothing. After a `reopen` that was interrupted, the task can be open already without the reason; `error` says so. |
| `409` | `POINT_ENTERED` | `reopen`, but an `accept` that did not finish is in the topic already. |
| `409` | `TASK_NOT_REOPENABLE` | See `keptClosed`: it is in the trash, or archived together with its main task. |
| `409` | `SCREENSHOT_NOT_USABLE` | `path` is no screenshot of this deviation for `of`, its file is gone, damaged, another one than the agent sent or not the one of `sha256`, or the topic does not show `of` any more, or only in decisions. |
| `409` | `TOPIC_NOT_INTERPRETED`, `TOPIC_NOT_TEXT`, `ENTRY_NOT_POSSIBLE` | The decision cannot be entered without changing more, for example after a code block that is never closed. |
| `503` | `ANSWER_NOT_SAVED` | The file or the status is written, the answer on the task is not. Send the request again. |
| `503` | `TASK_NOT_REOPENED` | Nothing was changed. Send the request again. |

The codes of `PUT` occur too, such as `TOPIC_REVISION_CONFLICT`. Nothing is written then.

## POST /api/projects/:name/design/:topicId/check

An agent has compared the result with the whole topic (T-576): `{ agent, result, version, note?, revision?, task?, screenshots? }`. No task is opened, completed or created for it. Whoever completes the last open task of a topic is asked for it in [`checksDue`](tasks.md#design-result).

- `result` is `matches` or `deviates`. Without a comparison there is nothing to send.
- `version` is the one the result was compared with. An earlier one is saved, and `warnings` says that the topic has changed.
- `note` is the evidence, or what deviates and where, up to 4,000 characters. The dashboard shows it to the user before they approve.
- **`deviates` is a question to the user**, like every [deviation](#deviations), with `scope: "topic"`. It needs a task that can go back to work: `task`, or else the one that was finished last. `screenshots` are as in a [design result](tasks.md#screenshots-of-a-deviation).
- There is one open question about the whole topic at a time. The next comparison answers the one before as outdated, if it deviates as well or matches. Deviations that tasks reported for themselves stay.
- `revision` is needed only if the file was edited while it was this version: several edits in a row are one version. FlowBoard asks for it then.

```json
{
  "ok": true, "id": "D-002", "state": "checked",
  "check": { "version": 3, "result": "matches", "task": null, "agent": "reviewer", "at": "2026-03-14T09:26:53.000Z", "note": "All points, screenshots 1 to 4." },
  "warnings": []
}
```

After a deviation also `question: { id, task }`.

| Status | `code` | Reason |
|---|---|---|
| `400` | `AGENT_INVALID`, `CHECK_INVALID`, `VERSION_INVALID` | `agent`, `result`, `task` or `version` cannot be used; `error` says why. |
| `404` | `TOPIC_NOT_FOUND`, `VERSION_NOT_FOUND` | There is no such topic with a file, or it has no such version. |
| `409` | `TOPIC_REVISION_CONFLICT` | See `revision`. Both answers have the current `revision` of that version. |
| `409` | `TOPIC_HAS_NO_TASK` | It deviates, but no task refers to the topic. |
| `503` | `CHECK_NOT_SAVED`, `VERSIONS_UNAVAILABLE` | Nothing was saved. Send the request again. |

## POST /api/projects/:name/design/:topicId/approval

The user approves the topic: the result is good as it is (T-576). `{ expectedRevision, tasks, expectedWork?, actor? }`. **It is for the user, or for an agent the user has told to**, like [approving a task](tasks.md#post-apiprojectsnametasksidapprove), with the same rules for `actor`.

- `expectedRevision` is the `revision` of the text that was looked at, `tasks` the ids in `work.review` at that moment, `[]` if there are none. So nothing is approved that nobody has seen: if another task came to review since, one went back to work, or the text is another one, nothing happens and the answer is `409`.
- `expectedWork` is `work.seen` at that moment. With it the answer is `409` as well if a task was finished anew, begun, blocked, linked or put away since, or if somebody compared the result again. **Send it whenever a person has looked at the topic.** Without it only text and tasks in review are compared, so a comparison that says something else by now goes unnoticed. The dashboard sends it; it is optional for scripts and for pages from before.
- The tasks in `tasks` are approved one after the other, subtasks before their main task, each with the usual comment. Every other task stays as it is.
- It works without a comparison, and with open questions, assumptions, deviations and unfinished tasks. `warnings` names all of it, and `open` has the points: they still wait for an answer.
- **Sending it again is safe.** If a task cannot be approved, FlowBoard stops there: `503` `APPROVAL_NOT_FINISHED` names the tasks that are `approved` and those that are `left`, and the topic is not approved. The same request goes on from there. If all of it was done already, the answer has `repeated: true`.

```json
{
  "ok": true, "id": "D-002", "version": 3,
  "approval": { "version": 3, "by": "human", "at": "2026-03-14T10:02:00.000Z", "compared": true },
  "approved": ["T-015"],
  "open": { "deviations": [], "questions": [{ "id": "who-may-extend-a-loan", "text": "Who may extend a loan?" }], "assumptions": [] },
  "warnings": ["Still open on D-002: 1 open question. The approval answers none of it."]
}
```

| Status | `code` | Reason |
|---|---|---|
| `400` | `APPROVAL_INVALID`, `TOPIC_REVISION_REQUIRED` | `tasks` or `expectedRevision` is missing, or one of the fields has the wrong type. |
| `400` | `ACTOR_INVALID`, `GATEWAY_NAME_RESERVED` | `actor` is no text, or a [reserved name](tasks.md#reserved-names). |
| `404` | `TOPIC_NOT_FOUND` | There is no such topic, or its file is gone. |
| `409` | `TOPIC_REVISION_CONFLICT`, `APPROVAL_CHANGED` | Text, tasks or comparison are not as they were, or a task in `tasks` does not belong to the topic; `error` says which. The second one has the current `work`. |
| `503` | `APPROVAL_NOT_FINISHED` | See above. |
| `503` | `VERSIONS_UNAVAILABLE` | Nothing was approved. Send the request again. |

## POST /api/projects/:name/design/:topicId/approval/withdraw

Take the last approval back: `{ actor? }`. Answers `{ "ok": true, "id": "D-002", "withdrawn": true }`. **No task changes:** those that were approved with it stay `done`. `409` `NOT_APPROVED` if there is none.

## POST /api/projects/:name/design/:topicId/plans

Have an agent propose tasks for the topic (T-543-15): new ones, and changes to tasks nobody has started. Nothing is created or changed before [`confirm`](#post-apiprojectsnamedesigntopicidplansplanidconfirm). No body. Answers `202` with `{ "planId": "…" }` at once; ask for the plan until its `state` is no longer `working`.

The agent gets the topic, all its tasks with their status, and what changed since the versions they have. It is asked without tools ([ADR-0050](../../adr/0050-agent-calls-without-tools.md)); `SPECIFY_WORKER_ALLOW_TOOLS` does not change that. Which agent answers is set [for Specify](../env-vars.md).

A plan belongs to its project and topic. It is kept in memory: up to 10 per project, where a new one takes the place of the oldest, for 24 hours after its last change, and not beyond a restart. At most 3 agents plan for a project at a time.

| Status | `code` | Reason |
|---|---|---|
| `404` | `TOPIC_NOT_FOUND` | There is no such topic, or its file is gone. |
| `409` | `TOPIC_NOT_READABLE` | The file cannot be read. |
| `429` | `PLANS_BUSY` | Three agents are planning for this project already. |
| `503` | `VERSIONS_UNAVAILABLE` | The stored versions cannot be reached. |

## GET /api/projects/:name/design/:topicId/plans/:planId

```json
{
  "id": "5f1c09ab-…", "topic": "D-002", "state": "ready", "startedAt": "2026-03-14T09:26:53.000Z", "failure": null,
  "proposal": {
    "version": 4,
    "summary": "Version 4 adds one behavior and changes one. The finished tasks stay as they are.",
    "rows": [
      {
        "id": "1.1", "action": "create", "title": "List what is due today",
        "description": "A page with every loan that ends today.", "doneWhen": ["A loan that ends today is listed."],
        "place": { "kind": "element", "id": "return-list", "title": "Return list" },
        "parent": { "task": "T-012", "title": "Returns" }, "notices": []
      },
      {
        "id": "1.2", "action": "update", "title": "Lend a tool for ten days",
        "description": "Lend it at the counter.", "doneWhen": ["The loan ends after ten days."],
        "place": { "kind": "section", "id": "behavior", "title": "Behavior" }, "parent": null, "notices": [],
        "task": { "id": "T-014", "title": "Lend a tool", "status": "open", "version": 3 },
        "before": { "title": "Lend a tool", "description": "Lend it at the counter." },
        "after": { "title": "Lend a tool for ten days", "description": "Lend it at the counter.\n\n## Done when\n\n- The loan ends after ten days." },
        "changes": ["title", "description", "version"]
      }
    ],
    "running": [{ "id": "T-013", "title": "Cards", "status": "in-progress", "agent": "worker", "version": 3, "message": "T-013 is in progress already. It stays on version 3; the next claim delivers the difference, also if worker holds the task and claims it again." }],
    "notices": [{ "kind": "left-out", "message": "A change of T-011 was left out: it is finished (done)." }]
  },
  "result": null
}
```

| `state` | Meaning |
|---|---|
| `working` | The agent is at work since `startedAt`. During a revision `proposal` is still the last one. |
| `ready` | There is a `proposal`. `rows` can be empty: nothing is missing. If `failure` is set, the last revision failed and the proposal before it still counts. |
| `failed` | There is none; `failure` is `{ code, message }`. |
| `confirmed` | `result` is what [`confirm`](#post-apiprojectsnamedesigntopicidplansplanidconfirm) answered. |

- A row creates a task or updates one (`action`). `doneWhen` becomes the section "Done when" at the end of its description; `description` is without it. `before` is the title and the whole description there was, `after` what `confirm` writes in their place.
- `place` is the part of the topic the row follows from; `kind` is `goal`, `section`, `element`, or `null` if the topic has no such part.
- `parent` is the main task of a new one: `{ task, title }` for an existing task, `{ row, title }` for another new row, or `null`.
- `notices` of a row are for whoever chooses, such as that a task has a spec, which is not changed, or that sections below the old "Done when" go with it.
- `running` are tasks somebody works on with an older version. They are never changed, and nobody is told by itself: `claim` delivers the difference, also to the agent that holds the task and claims it again.
- `notices` of the proposal: `request` if the agent got something shortened or not at all, `left-out` for each entry of its answer that was not used, with the reason.

Left out are entries without title, description, acceptance or place, or with more than 128 characters of title, 4,000 of description, 10 statements or 400 characters in one; everything after the 30th; a new task with the title of an existing one; a change of a task that does not belong to this topic, is not in `backlog` or `open`, or is claimed; a main task that is a subtask itself, claimed, in `review`, `done` or `archived`, in the trash, or [shares its id](#deviations). Anything else in the answer is ignored: status, agent, priority and project cannot come from it.

| `failure.code` | Reason |
|---|---|
| `AGENT_NOT_TOOLLESS` | This OpenClaw cannot run an agent without tools. None was started. |
| `AGENT_NOT_CONFIGURED` | The CLI or the credentials for the model are missing. |
| `AGENT_DISABLED` | `SPECIFY_WORKER_DISABLED` is set. |
| `AGENT_TIMED_OUT` | There was no answer in time. |
| `AGENT_REPLY_UNUSABLE` | The answer has not the expected form. |
| `REQUEST_TOO_LARGE` | Topic and tasks do not fit in a request, also shortened. |
| `AGENT_FAILED`, `PLAN_FAILED` | Something else; `message` says what is known. |

`404` `PLAN_LOST` says that FlowBoard was restarted since the plan was started, `404` `PLAN_NOT_FOUND` that it was cancelled, is too old, made room for others or belongs to another topic. In both cases it created nothing: a confirmed plan is found also after a restart.

## POST /api/projects/:name/design/:topicId/plans/:planId/revise

Ask for another proposal: `{ note }`, up to 4,000 characters on what should be different. Answers `202` like starting one. Topic and tasks are read again, so this is also the way on after `PLAN_OUTDATED`. The new rows have other ids.

`400` `NOTE_REQUIRED` or `NOTE_TOO_LONG`, `409` `PLAN_NOT_READY` while the agent is at work, `409` `PLAN_CONFIRMED`, and what starting a plan answers.

## POST /api/projects/:name/design/:topicId/plans/:planId/confirm

Create and change the tasks of the chosen rows: `{ "rows": ["1.1", "1.2"] }`. All of them are written or none.

```json
{
  "ok": true, "version": 4,
  "created": [{ "row": "1.1", "id": "T-012-3", "title": "List what is due today", "task": { "id": "T-012-3" } }],
  "updated": [{ "row": "1.2", "id": "T-014", "title": "Lend a tool for ten days", "task": { "id": "T-014" } }]
}
```

- `task` is the whole task as it is now, `null` if it is gone since.
- New tasks are in `backlog` and refer to the topic in the version of the proposal; a subtask whose main task does so inherits it. They have the priority of their main task, or `medium`. No specs are written.
- Of an existing task only title, description and `design.version` change. A subtask that inherits its reference follows its main task if that is changed too; otherwise it gets a reference of its own. If a main task gets another version, its subtasks that are being worked on or finished keep theirs, as a reference of their own; those nobody has begun follow it.
- **Sending a request again is safe**, also at the same time, after a lost answer or a restart: nothing is created twice, and the answer has `repeated: true`.
- If the process ends while it writes, nothing is there afterwards, or all of it. What remains is in [ADR-0051](../../adr/0051-plans-are-confirmed-in-one-step.md#consequences).

| Status | `code` | Reason |
|---|---|---|
| `400` | `ROWS_INVALID` | `rows` is no list of 1 to 30 different ids. |
| `400` | `ROW_NEEDS_PARENT` | `rows` in the answer are subtasks of a new row that was not chosen. |
| `404` | `PLAN_LOST`, `PLAN_NOT_FOUND` | See above. |
| `409` | `PLAN_NOT_READY` | The agent is at work, or there is no proposal. |
| `409` | `PLAN_CHANGED` | A row is not in the current proposal, for example after a revision in another window. |
| `409` | `PLAN_CONFIRMED` | The plan was confirmed with other rows; `result` is what it made. |
| `409` | `PLAN_OUTDATED` | Topic or tasks are not as they were. `conflicts` says where. |
| `503` | `PLAN_NOT_SAVED` | The database refused, for example because it is locked. Send the request again. |
| `503` | `PLAN_NOT_FINISHED` | It is confirmed and saved, but the tasks cannot be used yet. Send the request again or restart FlowBoard, and do not plan the tasks again. |

Every refusal but the last one means that nothing was written; `PLAN_NOT_SAVED` says so if FlowBoard cannot tell. A conflict has a `message` and one of these forms:

| `kind` | Fields |
|---|---|
| `task` | `row`, `task` and `fields`: what is different, such as `title`, `status`, `agent`, `design`. Empty if the task is gone or cannot be the main task any more. |
| `new-task` | `task`: it was added to the topic since, so the same work could be planned twice. Only if new tasks were chosen. |
| `topic` | `from`, `to` (`null` if the file is gone) and `parts`: `[{ kind, change, id, title, section }]` as in [`changes`](#get-apiprojectsnamedesigntopicidchanges), up to 20. Also after a correction with `editorial: true` or a confirmed assumption, where `from` and `to` are the same version; white space does not count. |

## DELETE /api/projects/:name/design/:topicId/plans/:planId

Cancel a plan: its agent is ended, and an answer that still comes changes nothing. Answers `{ "ok": true }`, also if there is no such plan any more. `409` `PLAN_CONFIRMED` with the `result` if it was confirmed: its tasks stay.

## Images

Images are PNG, JPEG or WebP files of up to 5 MB. Their content says which, not their name. A topic refers to one with `- file: [name](path)`, anywhere below `design/`.

Every version keeps the checksum of the images it refers to. A file name stands for one image: if the file is replaced or removed outside FlowBoard, the topic says so in `warnings`, also after later edits of its text.

So that a copy in progress is not taken for the image, a checksum is noted only once the image in the file is complete and the file has been unchanged for a few seconds, at the next read after that. It is the checksum of the image up to where it ends: data that cameras put behind it, such as the video of a Motion Photo, does not count, and a change of it is not reported. An uploaded image is noted at once. Until a checksum is noted, a replacement goes unnoticed, and `replaced` is `null`; for a version that was superseded before that it stays `null`, because nobody knows which image it showed. Looking at large images goes on beside a request; while it does, a notice says that they are still being checked.

## POST /api/projects/:name/design/:topicId/assets

Store an image for a topic: `{ filename, contentBase64 }`. It goes to `design/assets/D-<number>/`. The body may be up to 8 MB. Answers `201`:

```json
{
  "ok": true, "path": "assets/D-002/return-list.png",
  "file": "design/assets/D-002/return-list.png",
  "mime": "image/png", "size": 70213, "warnings": []
}
```

`path` is what to write in the topic: `- file: [return-list.png](assets/D-002/return-list.png)`. The topic itself is not changed.

The stored name can differ from `filename`, with a notice: other characters than ASCII letters, digits, `.`, `_` and `-` are replaced, and the ending is made to fit the content.

| Status | `code` | Reason |
|---|---|---|
| `400` | `ASSET_NAME_INVALID` | `filename` is missing, has a path, starts with a dot or is over 200 characters. |
| `400` | `ASSET_CONTENT_INVALID` | `contentBase64` is missing or not base64. |
| `409` | `DESIGN_FOLDER_UNUSABLE` | As for [creating a topic](#post-apiprojectsnamedesign). |
| `403` | `ASSET_NOT_WRITABLE` | The folder leads out of `design/`. |
| `404` | `TOPIC_NOT_FOUND` | There is no such topic. |
| `409` | `ASSET_EXISTS` | The name is taken; nothing is overwritten. `suggestion` is a free name. A name also stays taken while a version knows another image under it, or if another one was reported as a [screenshot](tasks.md#screenshots-of-a-deviation) under it. |
| `413` | `ASSET_TOO_LARGE` | The image is over 5 MB. |
| `415` | `ASSET_NOT_IMAGE` | The content is no PNG, JPEG or WebP image. |
| `500` | `ASSET_WRITE_FAILED` | The disk refused. |
| `503` | `VERSIONS_UNAVAILABLE` | The stored checksums cannot be read, so the name cannot be checked. |

## GET /api/projects/:name/design/:topicId/assets

`?path=<path of a reference>`, relative to `design/` as in `references[].path` and `images[].path`, URL encoded. Answers `{ mime, size, contentBase64, sha256, replaced }`; `sha256` is the checksum of the image, up to where it ends, and `replaced` as in `images[]`, for the name as such: `null` if none of the versions has its checksum, or if the stored ones cannot be read.

Only images that the topic refers to are delivered, now or in one of its versions, so an earlier version keeps showing its image, also after the topic file is gone, and the [screenshots](#deviations) of a deviation from it as long as nobody has settled that; `replaced` is `true` then if the file is not the one the agent sent. The bytes are those of the file as it is now; FlowBoard keeps no copy of earlier ones. `replaced` and the `warnings` of the topic say if they are another image.

| Status | `code` | Reason |
|---|---|---|
| `400` | `ASSET_PATH_REQUIRED` | `path` is missing. |
| `404` | `ASSET_NOT_FOUND` | Neither the topic nor an open deviation from it refers to anything at that path. |
| `404` | `ASSET_MISSING` | The referenced file is not there, does not lie in `design/`, or cannot be read. |
| `413` | `ASSET_TOO_LARGE` | The file is over 5 MB. |
| `415` | `ASSET_NOT_IMAGE` | The file is no PNG, JPEG or WebP image. |
| `503` | `ASSET_SEARCH_INCOMPLETE` | Not every version could be searched in time: it is not known whether one of them refers to the path. |

## Prototypes

An HTML prototype (T-543-24) is a file ending in `.html` in `design/assets/D-<number>/`, UTF-8, up to 5 MB. A topic refers to it like to an image, and what is said there about [checksums and replaced files](#images) holds for it too; its checksum is that of the whole file. The [format](../design-topics.md#prototypes) says how it gets a preview image.

**Agents do not need its address.** They get title, place and size with the [assignment](tasks.md#assignment) and search the file for single places. The dashboard uses it to run the prototype in a page of its own, `/prototype-frame`, and only in a browser that proves that it isolates it, see [ADR-0052](../../adr/0052-prototypes-run-only-with-proven-isolation.md). That page has no content and needs no sign-in.

## POST /api/projects/:name/design/:topicId/prototypes

Store a prototype for a topic: `{ filename, contentBase64 }`. Works like [uploading an image](#post-apiprojectsnamedesigntopicidassets), with the same answer and the same refusals: a name that is taken is never written (`409` `ASSET_EXISTS` with a `suggestion`). The body has room for the largest prototype.

| Status | `code` | Reason |
|---|---|---|
| `413` | `PROTOTYPE_TOO_LARGE` | It is over 5 MB. Link the original instead and add images of its most important screens. |
| `415` | `PROTOTYPE_NOT_HTML` | The content is no text in UTF-8 with HTML in it. |

## GET /api/projects/:name/design/:topicId/prototypes

`?path=<path of a reference>`, as for [images](#get-apiprojectsnamedesigntopicidassets). Answers `{ mime, size, contentBase64, sha256, replaced }` as JSON, so that opening the address runs nothing. Only prototypes the topic refers to are delivered, now or in one of its versions. The refusals are those for images, with `PROTOTYPE_TOO_LARGE` and `PROTOTYPE_NOT_HTML` in the place of `ASSET_TOO_LARGE` and `ASSET_NOT_IMAGE`. `assets` never delivers HTML, and this address never an image.

## Open questions and assumptions

A question has the id of its element; `text` is its heading. What somebody has to read before answering comes with it, in the list too, so it always belongs to the `revision` beside it (T-543-22):

- `details` is the Markdown below the heading, without the items that are relations or images. Empty if the question has no explanation.
- `cut` is `true` if there is more than that: `details` holds up to 4,000 characters, and those of all questions of a topic up to 64 KB together. The whole text is in `elements` of the topic.
- `recommended` is what follows `Recommended:` at the start of a paragraph or of an item of a list, as plain text on one line; the first one counts. `null` if there is none, or if the text was cut.
- `answers` are the answers the text offers (T-557), `[{ name, text, recommended }]` as plain text on one line each, for a view that puts them on buttons. The field is there only if [the text leaves no doubt](../design-topics.md#answers-to-choose-from), never if it was cut. At most one has `recommended: true`, and often none.
- `lead` is `details` without the list of these answers and without the recommendation, for a view that shows them in another place (T-557). The field is there only if that is another text.
- `checksum` stands for the whole text, also where it is cut. It changes with the words of this text, not with white space, relations, images or other parts of the topic. A view can tell by it that somebody is answering a text that is not there any more.

Assumptions have no heading: their id is `assumption-` and a short checksum of the text. It stays the same while the text does, also when the order or the line breaks change. The same text twice gets `-1`. If it has [links of its own](../design-topics.md#images-of-a-question-or-an-assumption), `said` is the text without them.

Both name the images they are about (T-543-28): their own and those of the elements they link to, see the [rule](../design-topics.md#images-of-a-question-or-an-assumption). Without any, the fields are missing.

- `images` is `[{ topic, path, title }]`, up to 12, without image data. Ask for each with [`GET …/design/:topicId/assets`](#get-apiprojectsnamedesigntopicidassets), with the `topic` named here: an image can belong to another one. `size` and `replaced` are in `images` of that topic. A file that is not there is named all the same, and asking for it says what is wrong.
- `moreImages` is the number of those that are not listed: over 12, or more than 16 KB of paths and titles in one topic.

The paths belong to the `revision` beside them, like the text. A view that compares them, as it does with `checksum`, notices that somebody answers with other images before them than there are now.

## Notices

`warnings` is a list of short English sentences, with the line where there is one. The request succeeded: an empty, broken or oversized file still answers `200`. What is reported, and the size limits, are in the [format](../design-topics.md#notices).
