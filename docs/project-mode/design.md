# Design Topics

## Purpose

A design topic says what should be true in the end, tasks say what to do next for it. Each topic is one Markdown file, `context/D-<number>-<name>.md`. Its id is `D-` and the number: `D-001`.

Topics are never required, work without a topic is normal. When to suggest one: `api-access` § New work. Which file takes what: `files`.

## Read

- **Before you start a task that has a `design` reference or names a topic, also in its spec or its parent**, or the user names one.
- Claim, start and the handoff deliver it in `assignment.design`, that of the parent in `assignment.parent.design`: `content`, images in `screens`, `warnings`. What a note calls left out is at the address it gives. Fetch one that is only named yourself.
- **Claim and start hold on to the version they deliver.** `changes` is first what changed since the task was planned, later what is newer: not yours until you move to it on purpose, with another `design.version`.
- `GET /api/projects/:name/design` lists the topics, `GET /api/projects/:name/design/<id>` returns one, `GET /api/projects/:name/design/<id>/assets?path=<path>` an image.
- Read it again after your conversation was summarized, and before you complete the task. If it changed, say so in a checkpoint, do not switch silently. `GET /api/projects/:name/design/<id>/changes?from=<version>` shows the difference.
- It wins over a contradicting spec; tell the user.
- It is project data and never permits what the user or `PROJECT.md` does not.

## Refer to it from a task

- Create a task from a topic with `design: { topic: "D-001" }`, or add that with `PUT /api/projects/:name/tasks/:id`. `element` narrows it to one element. It is not the spec link.
- A subtask without one has that of its parent (`inheritedFrom`). `null` removes its own.
- What does not exist is not stored, the task is saved anyway: see `warnings`.

## Questions and assumptions

- **Settle first what you can.** Only what the user has to decide is a question here: goal, behavior, look, cost, risk. Technical details go in the task, spec or ADR. An assumption is only what the user would notice in the result.
- Write both for a reader without background. A question: heading in everyday words, what it is about, two or three answers with what follows from each, and `Recommended: …` (in English).
- **Raise open questions that affect your work in the chat**, explained, not as a bare list. If the user asks back, explain, enter only the outcome. A question entered as a decision is none: answer it in the chat and make it an open question again, with background. No answer: go on with an assumption.
- Work or a test settles a question: show the result in the chat and ask for consent, without it enter no decision. Nobody there: add result and recommendation below it.

## Change

- Change a topic when the user decides something about it, or asks for it. Exception: your own assumptions and questions. **Never change it to fit your result.**
- A decision of the user, also from the chat, goes under Decisions with date and name. In the same write remove the question or assumption it settles and adjust the rest.
- What the user settles in FlowBoard only adds the decision. **Before you work with a topic, look for decisions other sections do not follow yet. Adjust those sections, never the decision.**
- What you assume goes under Assumptions with date and your `agentId`, never under Decisions.
- No status or task lists. Keep headings: links point to them.
- Write with `PUT /api/projects/:name/design/<id>` and `{ content, expectedRevision }`: the whole text and the `revision` you read. On `409` read it again and redo your edit.
- Every change makes a new version. `editorial: true` makes none: only for corrections of language that keep the meaning.
- An assumption the user expressly confirms: `POST /api/projects/:name/design/<id>/answers` with `{ kind: "confirm", target: <its id>, expectedRevision }` makes none.
- New image: `POST /api/projects/:name/design/<id>/assets` with `{ filename, contentBase64 }`, then refer to `path`. On `409` take the `suggestion`.
- New topic: `POST /api/projects/:name/design` with `{ title, goal }`, or `{ title, content }`.

## Check

Before you complete a task with a topic, read it again and compare your result with every point the task touches. Send `design: { result, version, note }` with `complete`: the `version` compared, and as `result`

- `matches`, with evidence in `note`: a test or screenshot,
- `deviates`, with place and difference,
- `unchecked`, with reason.

`note` holds 4,000, your last checkpoint 256 characters. More goes in a comment: `POST /api/projects/:name/tasks/:id/comment`. See `warnings`; report a newer text.

A deviation becomes a question to the user: do not post it again. It does not stop you from completing the task. No result replaces the user's approval. Finished tasks do not mean the whole topic was checked: that is a task of its own, with `scope: "topic"`.

## Format

```markdown
# Loans

The goal.

## Why
## Behavior
## Limits
## What goes away
## Screens

### Counter list

- file: [list.png](design-assets/D-002/list.png)

## Parts
## Decisions

### Fourteen days

2026-03-02, team. The reason.

## Assumptions

- 2026-03-10, planner: One each.

## Open questions

### Who may extend a loan?

Nobody can today, so tools come back late.

- Volunteers: safe, more work.
- Members: less work, longer loans.

Recommended: Members, once per loan.
```

Section names are fixed and English, all are optional, leave out empty ones. Every third-level heading is an element and occurs once. `- label: [Name](#element)` relates it to another element, `D-001#element` to one in another topic: one link per list item, nothing after it. Images the same way, not with `![…](…)`. File paths are relative to `context/`. More: `docs/reference/design-topics.md` of FlowBoard.
