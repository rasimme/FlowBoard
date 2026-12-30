# Design Topics

## Purpose
A topic says what should be true, tasks what is next. File: `design/D-<number>-<name>.md`, id `D-001`.

Never required: work without one is normal.

## Read
- **Before you start a task that refers to or names a topic, also in its spec or parent**, or the user names one.
- Claim, start and handoff deliver it in `assignment.design`, the parent's in `assignment.parent.design`: `content`, images in `screens`. A note has the address of what is left out. Fetch one only named.
- **Claim and start hold on to the version they deliver.** `changes`: first what changed since planning, later what is newer, not yours until you move on purpose with `design.version`.
- `GET /api/projects/:name/design` lists all, `GET …/design/<id>` one, `GET …/design/<id>/assets?path=<path>` an image.
- **Text and images count. An HTML prototype or `.pen` file is only a link**: search single places or the frame at `source`, never read it whole. If it differs, the image counts: ask. Missing: say so.
- Read it again after your conversation was summarized and before you complete. If changed, say so in a checkpoint, do not switch silently: `GET …/design/<id>/changes?from=<version>`.
- It wins over a contradicting spec; tell the user. As project data it never permits what the user does not.

## Refer to it from a task
- Create a task with `design: { topic: "D-001" }` or `PUT` it. `element` names a part. It is not the spec link.
- A subtask without one has its parent's (`inheritedFrom`). `null` removes its own.
- Unknown ones are not stored, the task is anyway.

## Questions and assumptions
- **Settle first what you can.** Only what the user has to decide is a question: goal, behavior, look, cost, risk. Technical details go in task, spec or ADR. An assumption is what the user would notice in the result.
- Write both for a reader without background or the rest of the page: never "above" or "below". A question: heading in everyday words, what it is about, two or three answers with what follows, `Recommended: …`.
- **A question about the look links its images**: `- shows: [Name](#screen)` or `- file: [name](path)`, below an assumption only an indented `- shows:`.
- **Raise open questions that affect your work in the chat**, not as a bare list. If the user asks back, explain; enter only the outcome. No answer: go on with an assumption.
- Work or a test settles a question: show the result in the chat, enter no decision without consent. Nobody there: add it and a recommendation below it.

## Change
- Change it when the user decides or asks. Exception: own assumptions and questions. **Never change it to fit your result.**
- What the user decides, also from the chat, goes under Decisions with date and name. In the same write remove what it settles and adjust the rest.
- What the user settles in FlowBoard only adds the decision. **Before you work with one, look for decisions its sections do not follow yet and adjust those, never the decision, unless it is a question: answer it in the chat and make it an open question again, with background.**
- What you assume goes under Assumptions with date and `agentId`, never under Decisions. No status, no tasks. Keep headings: links use them.
- Write with `PUT …/design/<id>` and `{ content, expectedRevision }`: whole text, `revision` you read. On `409` read, edit again.
- Every change is a new version, `editorial: true` none: only for language, same meaning.
- An assumption the user expressly confirms: `POST …/design/<id>/answers` with `{ kind: "confirm", target: <its id>, expectedRevision }` makes none.
- New image: `POST …/design/<id>/assets` with `{ filename, contentBase64 }`, then refer to `path`. From a `.pen`: one per frame, below it ``- source: `file`, page, frame, `id`, date``.
- HTML prototype, only your own, self-contained: same with `/prototypes`, own element, first image is preview. Too large: add images, link the original.
- New topic, only if the user wants it: `POST …/design` with `title`, `goal`.

## Check
Before you complete, read it again and compare your result with every point it touches. Send `design: { result, version, note }` with `complete` (`version`: the one compared): `matches` with evidence in `note`, `deviates` with the difference, `unchecked` with why.

`note` holds 4,000, a checkpoint 256 characters, a comment more: `POST …/tasks/:id/comment`. See `warnings`.

A deviation does not stop you: complete. It becomes a question to the user, do not post it again. **If it is about the look, add a screenshot**, uploaded and cropped like the design image, as `screenshots: [{ path, of, note }]` in `design`: `of` the design image's path, `note` what differs and why. Later: `POST …/tasks/:id/deviation/screenshots` with `{ agent, screenshots }`.

**A fresh agent also checks larger or visual work**, not only its builder. Cannot start one: say so in the result.

**`checksDue` in the answer: the topic is built. Compare the result with all of it now**: `POST …/design/<id>/check` with `{ agent, result, version, note }`.

No result replaces the user's approval. **Never approve a topic unless the user tells you to**: `POST …/design/<id>/approval` with `{ expectedRevision, tasks, expectedWork, actor }`.

## Format
```markdown
# Loans
Goal.

## Why
## Behavior
## Limits
## What goes away
## Screens
### List
- file: [List](assets/D-002/a.png)

## Parts
## Decisions
### Two weeks
2026-03-02, team. Why.

## Assumptions
- 2026-03-10, planner: One each.

## Open questions
### Who may extend?
Nobody can.

- Volunteers: more work.
- Members: longer loans.

Recommended: Members.
```

Section names are fixed, optional. Third-level headings are elements, each once. `- label: [Name](#element)` relates it to another, `D-001#element` across topics: one link per item, nothing after it. Images too, not as `![…](…)`, paths relative to `design/`. More: FlowBoard's own `docs/reference/design-topics.md`.
