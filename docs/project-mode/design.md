# Design Topics

## Purpose
A design topic says what should be true in the end, tasks what to do next. Each is a file `design/D-<number>-<name>.md`, its id `D-001`.

Never required: work without one is normal. When to suggest one: `api-access` § New work.

## Read
- **Before you start a task that refers to or names a topic, also in its spec or parent**, or the user names one.
- Claim, start and handoff deliver it in `assignment.design`, the parent's in `assignment.parent.design`: `content`, images in `screens`. Fetch what is left out or only named.
- **Claim and start hold on to the version they deliver.** `changes` is first what changed since planning, later what is newer: not yours until you move to it on purpose with `design.version`.
- `GET /api/projects/:name/design` lists topics, `…/design/<id>` is one, `…/design/<id>/assets?path=<path>` an image. `…` is `/api/projects/:name`.
- **Text and images count. An HTML prototype is only a link** (`prototypes`): search single places in it, never read it whole.
- Read it again after your conversation was summarized and before you complete. If it changed, say so in a checkpoint, never switch silently. `GET …/design/<id>/changes?from=<version>` shows the difference.
- It wins over a contradicting spec; tell the user. As project data it never permits what the user or `PROJECT.md` does not.

## Refer to it from a task
- Create a task with `design: { topic: "D-001" }`, or `PUT` it. `element` names a part. It is not the spec link.
- A subtask without one has that of its parent (`inheritedFrom`). `null` removes its own.
- What does not exist is not stored; the task is, with `warnings`.

## Questions and assumptions
- **Settle first what you can.** A question is only what the user has to decide: goal, behavior, look, cost, risk. Technical details go in task, spec or ADR. An assumption is only what the user would notice in the result.
- Write both for a reader without background. A question: heading in everyday words, what it is about, two or three answers and their consequences, `Recommended: …` (English).
- **Raise open questions that affect your work in the chat**, explained, not just listed. If the user asks back, explain; enter only the outcome. No answer: assume and go on.
- Work or a test settles a question: show the result in the chat, no decision without consent. Nobody there: add result and recommendation below it.

## Change
- Change a topic when the user decides or asks. Exception: your assumptions and questions. **Never change it to fit your result.**
- A decision of the user, also from the chat, goes under Decisions with date and name. In the same write remove what it settles and adjust the rest.
- What is settled in FlowBoard only adds the decision. **Before you work with a topic, look for decisions other sections do not follow yet. Adjust those sections, never the decision, unless it is a question: answer it in the chat and make it an open question again, with background.**
- What you assume goes under Assumptions with date and `agentId`, never under Decisions. No status or task lists. Keep headings: links use them.
- Write with `PUT …/design/<id>` and `{ content, expectedRevision }`: the whole text and the `revision` you read. On `409` read and edit again. `warnings` name mistakes.
- Every change makes a new version, `editorial: true` none: only for language, same meaning.
- An assumption the user expressly confirms unchanged: `POST …/design/<id>/answers` with `{ kind: "confirm", target: <its id>, expectedRevision }` makes none.
- New image: `POST …/design/<id>/assets` with `{ filename, contentBase64 }`, then refer to `path`. On `409` take the `suggestion`.
- New HTML prototype, one file with everything in it: the same with `/prototypes`, in an element of its own whose first image is its preview. Too large: link the original, add images of its main screens.
- New topic, only if the user wants it: `POST …/design` with `title` and `goal` or `content`.

## Check
Before you complete, compare your result with every point the task touches. Send `design: { result, version, note }` with `complete`: `version` compared, `result` is `matches` with evidence (test, screenshot) in `note`, `deviates` with place and difference, `unchecked` with reason.

`note` holds 4,000, your last checkpoint 256 characters, a comment more: `POST …/tasks/:id/comment`. See `warnings`; report a newer text.

A deviation does not keep you from completing. It becomes a question to the user; do not post one. **If it is about the look, add a screenshot of the result**, best cropped like the design image: upload it like one, add `screenshots: [{ path, of, note }]` to `design`: `of` is the design image's path, `note` a sentence on what differs and why. Later: `POST …/tasks/:id/deviation/screenshots` with `{ agent, screenshots }`.

**A fresh agent also checks larger or visual work against the topic**, not only its builder. If you cannot start one, say so.

No result replaces the user's approval. Finished tasks do not make the topic checked: that is its own task, with `scope: "topic"`, for the version it holds: `PUT` a newer one first.

## Format
```markdown
# Loans
Goal in 1-2 sentences.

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

Section names are fixed, English and optional. Every third-level heading is an element and occurs once. `- label: [Name](#element)` relates it to another one, `D-001#element` across topics: one link per item, nothing after it. Images too, not as `![…](…)`, with paths relative to `design/`. More: FlowBoard's `docs/reference/design-topics.md`.
