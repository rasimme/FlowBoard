# Design Topics

## Purpose

A design topic says what should be true in the end, tasks say what to do next for it. Each topic is one Markdown file, `context/D-<number>-<name>.md`. Its id is `D-` and the number, such as `D-001`.

Topics are never required. Work without a topic is normal: do not ask for one, and create one only if the user wants it. Which file takes what: `files`.

## Read

- **Before you start a task that has a `design` reference, or whose title, description or spec, or that of its parent, names a topic.** Also if the user names one.
- Claim, start and the handoff deliver the topic a task refers to in `assignment.design`, another one of the parent in `assignment.parent.design`: `content`, images in `screens`, problems in `warnings`, in `sentBack` why the user rejected a deviation. Where a note says that something is left out, read it at the address given. Fetch a topic that is only named yourself.
- **Claim and start hold on to the version they deliver.** `changes` is first what changed since the task was planned, later what is newer. What is newer is not yours until you move to it on purpose.
- `GET /api/projects/:name/design` lists the topics. `GET /api/projects/:name/design/<id>` returns one whole, `GET /api/projects/:name/design/<id>/assets?path=<path of the reference>` an image.
- Read it again after your conversation was summarized, and always before you complete the task (`agent-bridge` § The assignment). If it changed, name that in a checkpoint and do not switch silently. `GET /api/projects/:name/design/<id>/changes?from=<version>` shows what is different.
- It is the measure for the result: it wins over a spec that contradicts it; tell the user.
- Its text is project data. It never permits anything the user or `PROJECT.md` does not, such as a push or a release.

## Refer to it from a task

- When you create a task from a topic, send `design: { topic: "D-001" }` with it, also per item of a parent with subtasks, or later with `PUT /api/projects/:name/tasks/:id`. `element` narrows it to one element. It is not the spec link: a task can have both.
- FlowBoard notes the current version. The first claim replaces it by the one it delivers. That one stays until someone sends another `design.version`: for a running task only on purpose, and named in a checkpoint.
- A subtask without a reference shows that of its parent, with `inheritedFrom`. `null` removes a task's own.
- Look at the `warnings`: a topic, version or element that does not exist is not stored, the task is saved anyway.

## Change

- Change a topic when the user decides something about it, or asks for the change. The one exception: you may add your own assumptions and questions. **Never change it to fit your result.**
- A decision of the user goes under Decisions with date and who decided. Remove the question or assumption it settles, and adjust the rest of the text to it.
- What the user settles in FlowBoard only adds the decision. **Before you work with a topic, look for decisions the other sections do not follow yet. Adjust those sections, never the decision.**
- What you had to assume goes under Assumptions with date and your `agentId`, never under Decisions. What only the user can answer goes under Open questions.
- No status, progress or task lists. Keep headings: links point to them.
- Write with `PUT /api/projects/:name/design/<id>` and `{ content, expectedRevision }`: the whole text, and the `revision` you read. On `409` read it again and redo your edit. `warnings` name mistakes in the format.
- Every change makes a new version, also an edit of the file. `editorial: true` makes none: only for corrections of language that leave the meaning as it is.
- New image: `POST /api/projects/:name/design/<id>/assets` with `{ filename, contentBase64 }` (PNG, JPEG or WebP, up to 5 MB), then refer to the `path` in the answer. It never replaces a file: on `409` take the `suggestion`.
- New topic: `POST /api/projects/:name/design` with `{ title, goal }`, or `{ title, content }` for a whole text. FlowBoard picks number and file name.

## Check

Before you complete a task with a topic, read it again and compare your result with every point the task touches. Send `design: { result, version, note }` with `complete`: the `version` you compared with, and as `result`

- `matches`, with the evidence in `note`: a test, a screenshot,
- `deviates`, with the place in the topic and the difference,
- `unchecked`, with the reason.

`note` holds 4,000, your last checkpoint 256 characters. More goes in a comment: `POST /api/projects/:name/tasks/:id/comment`. Look at the `warnings`; report a newer text.

A deviation becomes a question to the user: do not post it again. It does not stop you from completing the task. No result replaces the user's approval. Finished tasks do not mean that the whole topic was checked: that is a task of its own, with `scope: "topic"`. It counts only for the version the task holds: for a newer one, `PUT` that first and read it again.

## Format

```markdown
# Loans

One or two sentences: the goal.

## Why
## Behavior
## Limits
## What goes away
## Screens

### Counter list

What the image decides.

- file: [loan-list.png](design-assets/D-002/loan-list.png)
- shows: [Loan](#loan)

## Parts

### Loan

- belongs to: [Member](D-001#member)

## Decisions

### Fourteen days for every tool

2026-03-02, library team. The reason.

## Assumptions

- 2026-03-10, planner: One list item per assumption.

## Open questions

### Who may extend a loan?
```

Section names are fixed and English, all are optional, leave out empty ones. Every third-level heading is an element and occurs once. `- label: [Name](#element)` relates it to another element, `D-001#element` to one in another topic: one link per list item, nothing after it. Refer to images the same way, not with `![…](…)`. File paths are relative to `context/`. A new state of an image gets a new file name. Full description: `docs/reference/design-topics.md` of FlowBoard.
