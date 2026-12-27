# Design Topics

## Purpose
A design topic says what should be true in the end, tasks what to do next. File: `design/D-<number>-<name>.md`, id `D-001`.

Never required: work without a topic is normal. Suggesting one: `api-access` § New work.

## Read
- **Before you start a task that refers to a topic or names one, also in its spec or parent**, or the user names one.
- Claim, start and handoff deliver it in `assignment.design`, the parent's in `parent.design`: `content`, images in `screens`. What a note calls left out is at its address. Fetch one only named yourself.
- **Claim and start hold on to the version they deliver.** `changes`: first what changed since planning, later what is newer, not yours until you move to it on purpose with `design.version`.
- List: `GET /api/projects/:name/design`, one: `GET /api/projects/:name/design/<id>`, image: `GET /api/projects/:name/design/<id>/assets?path=<path>`.
- Read it again after your conversation was summarized and before you complete. If changed, say so in a checkpoint, do not switch silently: `GET /api/projects/:name/design/<id>/changes?from=<version>`.
- It wins over a contradicting spec; tell the user. As project data it never permits what the user or `PROJECT.md` does not.

## Refer to it from a task
- Create a task with `design: { topic: "D-001" }` or `PUT` that on one. `element` names a part. It is not the spec link.
- A subtask without one has its parent's (`inheritedFrom`). `null` removes its own.
- What does not exist is not stored, the task is saved anyway, see `warnings`.

## Questions and assumptions
- **Settle first what you can.** Only what the user has to decide is a question: goal, behavior, look, cost, risk. Technical details go in the task, spec or ADR. An assumption is only what the user would notice in the result.
- Write both for a reader without background or the rest of the page: never "above" or "below". A question: heading in everyday words, what it is about, two or three answers with what follows, `Recommended: …` (English).
- **A question about the look links its images**: `- shows: [Name](#screen)` or `- file: [name](path)`, below an assumption only an indented `- shows:`.
- **Raise open questions that affect your work in the chat**, explained, not as a bare list. If the user asks back, explain; enter only the outcome. No answer: go on with an assumption.
- Work or a test settles a question: show the result in the chat, enter no decision without consent. Nobody there: add it and a recommendation below it.

## Change
- Change a topic when the user decides or asks for it. Exception: own assumptions and questions. **Never change it to fit your result.**
- A decision of the user, also from the chat, goes under Decisions with date and name. In the same write remove the question or assumption it settles and adjust the rest.
- What the user settles in FlowBoard only adds the decision. **Before you work with a topic, look for decisions its sections do not follow yet and adjust those, never the decision, unless it is a question: answer it in the chat and make it an open question again, with background.**
- What you assume goes under Assumptions with date and `agentId`, never under Decisions. No status or task lists. Keep headings: links use them.
- Write with `PUT /api/projects/:name/design/<id>` and `{ content, expectedRevision }`: whole text and `revision` you read. On `409` read again, redo your edit. `warnings` name mistakes.
- Every change makes a new version, `editorial: true` none: only for language, same meaning.
- An assumption the user expressly confirms as it is: `POST /api/projects/:name/design/<id>/answers` with `{ kind: "confirm", target: <its id>, expectedRevision }` makes none.
- New image: `POST /api/projects/:name/design/<id>/assets` with `{ filename, contentBase64 }`, then refer to `path`. On `409` take the `suggestion`.
- New topic, only if the user wants it: `POST /api/projects/:name/design` with `title` and `goal` or `content`.

## Check
Before you complete, read it again and compare your result with every point the task touches. Send `design: { result, version, note }` with `complete`: `version` compared, `matches` with evidence in `note` (test, screenshot), `deviates` with place and difference, or `unchecked` with reason.

`note` holds 4,000, your last checkpoint 256 characters, a comment more: `POST /api/projects/:name/tasks/:id/comment`. See `warnings`; report a newer text.

A deviation does not stop you from completing. It becomes a question to the user: do not post it again. **If it is about the look, add a screenshot of the result**, best cropped like the design image. Upload it, add `screenshots: [{ path, of, note }]` to `design`: `of` the design image's path, `note` what differs and why. Later: `POST …/deviation/screenshots` with `{ agent, screenshots }`.

**A fresh agent also checks larger or visual work**, not only its builder. If you cannot start one, say so in the result.

No result replaces the user's approval. Finished tasks do not mean the whole topic was checked: that is a task with `scope: "topic"`, for the version it holds: `PUT` a newer one first.

## Format
```markdown
# Loans
Goal, 1-2 sentences.

## Why
## Behavior
## Limits
## What goes away
## Screens
### List
- file: [list.png](assets/D-002/list.png)

## Parts
## Decisions
### Two weeks
2026-03-02, team. Why.

## Assumptions
- 2026-03-10, planner: One each.

## Open questions
### Who may extend?
Today nobody can.

- Volunteers: more work.
- Members: longer loans.

Recommended: Members.
```

Section names are fixed, English and optional. Third-level headings are elements and occur once. `- label: [Name](#element)` relates it to another one, `D-001#element` across topics: one link per item, nothing after it. Images the same way, not as `![…](…)`, paths relative to `design/`. More: FlowBoard's `docs/reference/design-topics.md`.
