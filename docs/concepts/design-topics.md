# Design Topics

## What it is

A design topic describes what one area of a project should be in the end: why it exists, how it behaves, its limits, screens, parts and decisions. It is a Markdown file `context/D-<number>-<name>.md` in the project. The design says what should be true, tasks say what to do next for it.

**State:** the decision, the format and the agent rules exist, and FlowBoard reads topics: the [design endpoints](../reference/api/design.md) return their elements, relations and notices. They also create and change topics, keep every version and show what changed between two of them. Images can be uploaded and are shown in the file view. A task can [refer to a topic](../reference/api/tasks.md#design-reference), and the agent that takes it over gets the topic with the [assignment](../reference/api/tasks.md#assignment). Whoever completes the task [reports](../reference/api/tasks.md#design-result) whether the result matches the topic; a deviation becomes a question to the user, and a topic counts as checked once a task has checked the whole of it. The dashboard shows topics [under Design](../guide/how-to/read-design-topics.md), as a list and as a page to read, with the tasks that refer to them, and each task shows its topic.

## Why it exists

Without a fixed place, the intended result is spread over chats, tasks, specs and loose files. Agents drift away from it in long work, and nobody can check at the end whether the result fits. A topic outlives the single task and gives people and agents the same text to compare against.

## What it is not

- **Not a spec.** A spec belongs to one task and says how that task is done. A topic covers an area that many tasks work on, and stays.
- **Not `PROJECT.md`.** That is the short map of the project every agent gets at the start. A topic is read when the work touches it.
- **Not `DECISIONS.md`.** That holds decisions for the whole project. Decisions on one topic are in the topic.
- **Not an ADR.** Architecture decisions on a code base stay in its repository. A topic can link to them.
- **Not a progress report.** It holds no status and no task list.
- **Not a canvas note.** Notes are loose ideas in the database, a topic is agreed text in a file.
- **Not a requirement.** Projects and tasks without a topic are normal, and nothing blocks because one is missing or malformed.

## How it works

- The file is the source; the database only keeps versions ([ADR-0049](../adr/0049-design-topics-are-files.md)). They lie in a plain table in `flowboard.db`, like the canvas and for the same reason ([ADR-0025](../adr/0025-canvas-state-in-db.md)): they cannot be rebuilt from the task events and are not part of them.
- Reading a topic compares the file with the latest version and records a new text. File and database are read in one step, so simultaneous requests record an edit once.
- Writing records an unread edit on disk first, then the new text, and only then replaces the file. So whatever fails, no saved text is missing; after a crash in between, a text that never reached the file can be one version too many. If the versions cannot be reached, reading goes on and writing is refused.
- Images lie beside the topics in `context/`, only images a topic refers to are delivered, and each version keeps their checksums in a table of its own, so a replaced or removed image is noticed.
- A task refers to a topic with its own field `design`, stored with the task like its other fields: topic, version and, if wanted, an element. Subtasks inherit it. Where a subtask would lose the parent it inherits from, the reference becomes its own first.
- Claim and start deliver the topic and write the delivered version to the task (`pinned`). Reading the text, its version and writing it happen in one synchronous step after the claim; only then is the text interpreted, with a time budget. The task is written with both databases locked first, so it is held completely or not at all. A failure becomes a notice and never refuses the claim.
- The result of a completed task is stored with it, in the same event as the new status, so it can neither refuse the completion nor outlive a reopening. Its note is a comment, or for a deviation a question on the way every question to the user goes; both are written after the task is completed, and a failure becomes a notice. If the process ends in between, the question is asked after the next start, without the note.
- How far a topic is (`state`, `lastCheck`) is worked out from the tasks in memory for each request and never stored. A checked version is held like one a task refers to: an edit of the file does not replace it.
- A [project bundle](project-review-bundles.md) carries topics, their version numbers, images and the references of tasks. The import enters the numbers before the files are there. They come from outside, so they are limited, are written only for the new project, and never replace a version that exists.
- Nothing about topics is in the text FlowBoard injects at the start of a run (`FLOWBOARD.md`): a change there would invalidate the model's prompt cache. Agents get topics only as answers to their own requests.
- Headings of the third level are elements, labelled links between them are relations. See the [format](../reference/design-topics.md) with a complete [example](../reference/design-topic-example/context/D-002-loans.md).
- The dashboard shows what the endpoints say and does not read the Markdown again: sections, elements, relations and references come as data, and `listed` says which items of a text they are, so that nothing appears twice. The text itself goes through the same renderer as every Markdown preview: HTML in it is shown as the text it is and never run, script addresses are taken out, and no image is loaded from it. A text nested more than 100 levels deep, or one the renderer fails on, is shown as it is written: drawing it could end the browser tab. Images come through the API, so they also appear inside OpenClaw.
- Design and Ideas share one tab. Its id is still `ideas`, because links, widgets and saved state use it. Which of the two is open, and which topic, is in `design` of the app state; `openDesign` changes it.
- The topic on screen is in the address, as `project`, `topic` and `element`; inside OpenClaw the host has them as `p.<name>` in its URL. One module reads and writes both. Opening, changing or leaving a topic is a step of the browser's history; what else was on screen at each step, and the reading position, is kept in memory beside it. Other tabs are not in the address and make no step. Another project is no step either, but an address that names a project always names the one on screen, and a task only in it. Standalone, `history.state` holds the id of each step. The Control UI does not let a page keep one: if two steps with the same address are equally near, such as a tab before and after a topic, FlowBoard takes the earlier one, so *forward* can lead to the other tab there.
- The dashboard notices a change by `designStamp` in its [snapshot](../reference/api/dashboard.md): a digest of names, sizes and times of the files, and of what tasks say about topics. While topics are on screen it asks at least every 10 seconds, and reads list or page again only when the stamp is another one. Reading never changes the stamp, so a view cannot keep itself busy.
- After a change the first text in sight that is still there stays at its place. The browsers' own scroll anchoring does not do that when text is added inside the same part, and some have none.
- Which tasks a topic has, and how many are done, in progress and open, is counted in the dashboard from the tasks it has anyway, by the `design` the server gives each of them. So list, page and board always agree, and a change of a task shows without asking for the topics again. Tasks that inherit a topic count too. Archived ones do not, because a task can be archived in any status and nothing says whether it was done; the page still lists them. Those in the trash are left out.
- The panel of a task calls no version the current one before the server has said so: what is known from before is shown meanwhile without that word. A result only looks good if it matches the current version. A choice of a topic is not optimistic, because version, element and inheritance are for the server to decide; what it did not use is shown.
- What changed comes from `/changes`, part by part. The browser only finds the lines and words in the two texts, and shows them as they are written: rendered, a link that leads elsewhere now would look the same. FlowBoard has only the files as they are now, so an image that was replaced is named instead of shown as the old one.
- The task in the panel and the board without topics are not in the address. They are kept beside the step of the history, so going back leads to them too. A panel with a title or description that is not saved stays open meanwhile, unless another project is shown; the links of its design section do not leave it then either. An address that names a task does so only while it is open.
- A new topic is created by `POST …/design` with title and goal, nothing else. A goal typed there stays Markdown if FlowBoard reads all of it as the goal and without a notice; otherwise all of it is escaped and shown as it was typed. A title needs a letter or a digit, because the format makes the id of the heading and the file name from it. The request has no key of its own: if its answer gets lost, the dashboard looks for a new topic with that title and goal before it sends again, also after a reload. One gap remains: if the server handles the lost request only after that look, there are two topics. So the dialog says that nobody knows yet, not that nothing was created.
- What was typed as a new topic or a comment and not sent is kept in the storage of the browser tab, per project and task, until it is sent or cancelled, at most 30 drafts. It has to outlast the page, which **Discuss with agent** can leave.
- What belongs in a section that is not written yet is said by the page of a draft, never by the file: an agent would read it as the design.
- **Discuss with agent** passes the context on as a message the human completes and sends, not as a change of what is injected at the start. The text is made from a new answer of the API, not from what the page shows. Titles come from the file and are untrusted: they are quoted, on one line, without control and direction characters, and credentials in known forms are left out. The text names the server as `api_base` of `GET /api/info` does, without a login. How the text gets into a conversation is in [OpenClaw Integration](openclaw-integration.md#conversations-about-a-design-topic-t-543-14).
- The [search](smart-search.md) knows titles, goals and element headings from memory and reads only files that changed.
- Agents learn from the `design` rule section when to read a topic, how to change one and how to check their result against it. The rules manifest, `/api/status` and the external trigger lead there.

## Consequences

- A topic can be written in every editor, and works without a Git repository or an OpenClaw installation.
- A running task never moves to a new version silently. Whoever reads its assignment sees the difference first and the text it was started with after it.
- A deviation from a topic is a question to the user, not something an agent settles by changing the topic. It blocks nothing, and no result replaces the approval by the user.

## Where the code lives

- `docs/project-mode/design.md` — the rule section, registered in `dashboard/rules-api.js`.
- `dashboard/design-format.mjs` — the format as pure functions, without file access.
- `dashboard/design-files.js` — finds the files and reads them safely.
- `dashboard/design-reader.js` — reads topics and earlier versions, and checks links and references.
- `dashboard/design-versions.js` — the table, and the rules for a new version and its number. `NO_TASK_REFERENCES` names what it asks about the references of tasks.
- `dashboard/design-writer.js` — creates and changes topics.
- `dashboard/design-references.js` — the reference on a task: its form, what a request may ask for, and the index the versions use. `hzl-service.js` stores it with the task.
- `dashboard/design-assignment.js` — takes the topic of a task and holds on to its version; `design-shorten.mjs` fits long texts and differences into the limit, `design-handoff.js` quotes them in the handoff package.
- `dashboard/design-feedback.js` — the result on the topic when a task is completed, its note and question, and the state of a topic.
- `dashboard/design-images.js` — what an image is, upload, delivery and checksums.
- `dashboard/project-bundle-design.js` — topics in project bundles.
- `dashboard/design-changes.mjs` — what changed between two versions, as a pure function.
- `dashboard/design-parse-host.js`, `design-parse-process.mjs` — parse in a process of their own, with a time and memory budget.
- `dashboard/design-search.js` — topics in the search. `design-stamp.js` — the stamp that says something changed.
- `dashboard/design-routes.js` — the endpoints.
- `dashboard/src/pages/DesignView.jsx` — the area in the dashboard; list, page and their parts are in `src/components/design/`, what follows from the data without a browser in `src/utils/designTopics.mjs`. `KeepPlace.jsx` there keeps the reading position, `src/hooks/useDesignData.js` reads again after a change.
- `dashboard/src/components/design/TaskDesign.jsx` — the topic in the panel of a task, with `TopicPicker.jsx` to choose one; `TopicTasks.jsx` the tasks on the page of a topic, `TaskMarks.jsx` the numbers in the list, `WithoutTopicBar.jsx` the board without topics; `ChangesDialog.jsx` and `TextChange.jsx` what changed. Their words and numbers are in `src/utils/designTasks.mjs`, the difference of two texts in `src/utils/textDiff.mjs`.
- `dashboard/src/components/design/NewTopicDialog.jsx` with `src/utils/newTopic.mjs` — a new topic; `DiscussTopic.jsx` with `src/utils/topicDiscussion.mjs` (the text) and `src/utils/agentChat.js` (the conversations of a host) — a conversation about one. `src/state/drafts.mjs` keeps what was typed.
- `dashboard/src/components/PageLinks.jsx` — links and the back button, with `src/utils/pageLink.mjs` (parameters), `src/utils/pageAddress.js` (address of the browser or of a host) and `src/state/pageHistory.mjs` (where one was). To open a topic from anywhere, call `showTopic` of the dashboard context.
- `dashboard/test-design-format.js` checks format, example and rule against each other; `test-design-topics.js`, `test-design-api.js` and `test-design-limits.js` check the reading; `test-design-versions.js`, `test-design-write.js` and `test-design-changes.js` check versions, writing and changes; `test-design-images.js` and `test-design-images-e2e.js` check the images; `test-design-references.js` checks the reference on a task; `test-design-assignment.js` checks what an agent gets, `test-design-feedback.js` what it reports and `test-design-start-context.mjs` that the injected context stays the same; `test-design-view.mjs`, `test-design-area-e2e.js` and `test-design-deep-text-e2e.js` check the area in the dashboard; `test-design-search.js` checks search and stamp, `test-page-links.mjs` and `test-design-reach-e2e.js` links, the back button and changes while reading; `test-design-tasks.mjs` and `test-design-tasks-e2e.js` check how tasks and topics refer to each other; `test-design-discuss.mjs` and `test-design-new-topic-e2e.js` check new topics and conversations about them; `test-project-bundle-design.js` checks export and import, `test-project-bundle-feedback.js` that results stay behind.
- Related: [Project File Structure](project-file-structure.md), [Lazy Loading](lazy-loading.md).
