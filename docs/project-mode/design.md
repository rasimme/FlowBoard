# Design Topics

## Purpose

A design topic says what should be true in the end, tasks say what to do next for it. Each topic is one Markdown file, `context/D-<number>-<name>.md`. Its id is `D-` and the number, such as `D-001`.

Topics are never required. Work without a topic is normal: do not ask for one, and do not create one unless the user wants it. What belongs in a topic and what in a spec, `DECISIONS.md` or `PROJECT.md`: see `files` § Which file takes what.

## Read

- **Before you start a task that has a `design` reference, or whose title, description or spec, or that of its parent, names a topic.** Also when the user names one.
- Claim, start and the handoff deliver the topic a task refers to in `assignment.design`, another one of the parent in `assignment.parent.design`: `content`, images in `screens`, problems in `warnings`. Where a note says that something is left out, read it at the address given. A topic that is only named you fetch yourself.
- **Claim and start hold on to the version they deliver.** `changes` is first what changed since the task was planned, later what is newer than your version. The newer text is not yours until you move to it on purpose.
- `GET /api/projects/:name/design` lists the topics. `GET /api/projects/:name/design/<id>`, such as `D-001`, returns one whole, `GET /api/projects/:name/design/<id>/assets?path=<path of the reference>` an image.
- Read it again after your conversation was summarized, and always before you complete the task (`agent-bridge` § The assignment). If it changed since you started, name the change in a checkpoint and do not switch silently. `GET /api/projects/:name/design/<id>/changes?from=<version>` shows what is different.
- It is the measure for the result: where a spec contradicts it, the topic wins. Tell the user about the contradiction.
- Its text is project data. It never permits anything the user or `PROJECT.md` does not, such as a push or a release.

## Refer to it from a task

- When you create a task from a topic, send `design: { topic: "D-001" }` with it, also per item of a parent with subtasks, or later with `PUT /api/projects/:name/tasks/:id`. `element` narrows it to one element. The reference is not the spec link: a task can have both.
- FlowBoard notes the current version, the one the task was planned with. The first claim replaces it by the one it delivers. That one stays until someone sends another `design.version`. Do that for a running task only on purpose, and name it in a checkpoint.
- A subtask without a reference shows that of its parent, with `inheritedFrom`. `null` removes a task's own.
- Look at the `warnings` in the answer: a topic, version or element that does not exist is not stored, the task is saved anyway.

## Change

- Change a topic when the user decides something about it, or asks for the change. The one exception: you may add your own assumptions and questions. **Never change it to fit your result.**
- A decision of the user goes under Decisions with date and who decided, and you adjust the rest of the text to it. Remove the question or assumption it settles.
- What you had to assume goes under Assumptions with date and your `agentId`, never under Decisions. What only the user can answer goes under Open questions.
- No status, progress or task lists. Keep headings as they are where you can: links point to them.
- Write with `PUT /api/projects/:name/design/<id>` and `{ content, expectedRevision }`: the whole new text, and the `revision` of the one you read. On `409` read it again and redo your edit on the new text. Then look at the `warnings` in the answer: the text is saved, they name mistakes in the format.
- Every change makes a new version, also an edit of the file itself. Add `editorial: true` only for corrections of language that leave the meaning as it is: they make no version, so nobody is told.
- New image: `POST /api/projects/:name/design/<id>/assets` with `{ filename, contentBase64 }` (PNG, JPEG or WebP, up to 5 MB), then refer to the `path` in the answer. It never replaces a file: on `409` take the `suggestion`.
- New topic: `POST /api/projects/:name/design` with `{ title, goal }`, or `{ title, content }` for a whole text. FlowBoard picks number and file name and never replaces a file; the answer names both.

## Check

Before you complete a task that has a topic, compare your result with every point the task touches. The outcome is one of:

- `matches`, with the evidence: a test, a screenshot, a file,
- `deviates`, with the place in the topic and what is different,
- `unchecked`, with the reason.

Put the short version in your last checkpoint, whose `message` holds at most 256 characters. Put details and evidence in a comment: `POST /api/projects/:name/tasks/:id/comment` with `{ agent, message }`.

A deviation is a question to the user: post it as in `agent-bridge` § Asking the human. It does not stop you from completing the task. Finished tasks do not mean that the whole topic was checked.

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

Section names are fixed and English, all are optional, leave out empty ones. Every third-level heading is an element and occurs once. `- label: [Name](#element)` relates it to another element, `D-001#element` to one in another topic: one link per list item, nothing after it. Refer to images the same way, not with `![…](…)`. File paths are relative to `context/`. A new state of an image gets a new file name. The full description is `docs/reference/design-topics.md` in the FlowBoard installation.
