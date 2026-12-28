# Modular Project Overview

The per-project landing page is a **server-driven widget grid**: a JSON
config (`overview.json` in the project directory) describes which widgets
sit where, and a trusted registry decides what may render. Humans edit it
visually (drag/resize), agents edit it through the same REST API they use
for tasks — one schema, two audiences.

## Why it exists

FlowBoard's model is "I come back — what needs me?". A fixed dashboard
can't answer that for every project: a repo-heavy project needs CI and
PRs up top, a thinking-heavy project needs documents and notes, a
multi-agent project needs the review lane first. The overview makes the
landing page itself a project artifact that both the human and the
project's agents can shape.

## The pieces

- **Config** — `overview.json`: `{ version: 1, layout: "grid", widgets:
  [{ id, type, title?, props?, grid: { x, y, w, h } }] }` on a 12-column
  grid (88px rows, 12px gutters, max 40 widgets). `GET/PUT
  /api/projects/:name/overview`; invalid configs are rejected with
  errors, unknown widget *types* in a stored file are skipped on render
  (forward compatibility, ADR-0023).
- **Trusted registry** — the catalog exists three times in lockstep:
  server (`overview.js` `WIDGET_TYPES`), client
  (`src/components/overview/registry.js`) and the agent rule section
  (`docs/project-mode/overview.md`). A drift test
  (`test-overview-registry-drift.js`) fails the build when they diverge.
- **Renderer** — one component serves view and edit
  (`src/pages/OverviewView.jsx`): view mode is a fluid CSS grid, edit
  mode is react-grid-layout with the same cards (visual parity).
  Container queries adapt every widget from w=2 to w=12; reading
  surfaces cap at 1500px so ultrawide monitors don't stretch them.
- **Presets** — `PUT { preset: "default" | "coding" | "knowledge" |
  "mission" }` materializes a curated layout; the picker previews them
  as generated schematics.

## The catalog (27 types)

Grouped the way the picker groups them:

- **Needs you** — `design-stage` (see below), `blocked`, `approvals`, `agent-questions` (open
  `kind: "question"` comments, answerable inline), `since-last-visit`.
- **Live** — `current-focus`, `active-agents`, `activity-stream`,
  `timeline`, `stall-detection` (momentum over a per-day aggregate,
  `GET /api/projects/:name/activity/daily`).
- **Direction** — `next-up`, `project-goals`, `task-stats`,
  `milestones`, `kanban-mini`.
- **GitHub** — `repo-status`, `gh-pulls`, `gh-ci`, `gh-releases`,
  `gh-issues`; all resolve the **project-level binding**
  (`GET/PUT /api/projects/:name/github`, one repo + branch per project,
  set once in any of them) with `props.repo`/`props.branch` as
  per-widget overrides. Server-side fetch with a ~150s cache serves
  stale data through rate limits; an optional token (stored write-only
  via `PUT /api/settings/github-token`, env vars take precedence)
  unlocks private repos and the higher rate limit.
- **Knowledge & actions** — `recent-decisions`, `context-index`,
  `file-viewer` (renders one markdown file, picked in the widget),
  `quick-drop`, `notes` (context/NOTES.md with inline markdown editor),
  `links`, `quick-links`.

Universal props: `title` renames a card, `emphasis` lifts it visually
out of the equal-weight grid — agents use it to mark what needs the
human first.

## The design on the overview

`design-stage` shows the one thing of the design topics that matters most
now. It has no logic of its own: what waits, in which order and what is
said about it comes from `src/utils/designStage.mjs`, answers go through
`designAnswers.mjs` and the dialog of the tab **Design**, so drafts,
failed and outdated answers behave the same in both places.

- **Offered, not imposed.** `readOverview` says `source: "default"` as long
  as there is no `overview.json`. Only then, and only with a topic in
  `design/`, `withStage` puts the widget into the answer of
  `GET …/overview`. Nothing is saved; patch-ops start from the same layout.
  A file that is there but cannot be read, or is not valid, counts as
  customized: the default is only shown in its place, and patch-ops answer
  `409` and leave the file as it is.
- **One tap, one answer.** After an answer the widget says what was saved
  and waits for **Next**. What has just come to a place, also another text
  of the same question, takes no tap for half a second.
- **Read before it is saved.** What follows from the recommended answer stands
  right above the buttons, for a deviation that of **Update design**. The rest is
  folded. `useScrolls` measures for each answer which parts of its words were in
  sight, `thenSeen` says whether that was all of them. `aboutSeen` says the same of
  the text above: of the question, or of the report and the note on the screenshot.
  Only parts marked with `data-asked` count there, so a new line beside them asks for
  nothing; whoever scrolls to their end has read them. `tapOf` and `acceptOf` say
  whether a tap on this answer saves or opens the dialog. Without a measure it
  opens the dialog. A layout that was only tried, or measured at an old scroll
  position, counts for nothing; what was read on screen stays read when the size
  changes. The answer that is put in its field then is no draft until
  somebody changes or sends it: `Stage` drops it when the dialog goes.
- **Three rows, whatever is shown.** The height never follows the content, so
  nothing below moves when somebody pages. The width of the image does: `shapeOf`
  gives its shape, of two images that of the higher one, and
  `styles/design-stage.css` makes the place as wide as that needs, between a
  third and 62 percent of the card. The card is shown once the shape is known,
  for news also what changed, or after a second without it. On a phone the
  place is 210 pixels high, and only a high image is cut off in it; in a
  comparison also a little of one that is just higher than wide.
- **The buttons are always in the card.** `useRoom` in `DesignStage.jsx` measures
  that and takes away step by step: space around the words, what the image has
  beyond half of the card, the image, the buttons of the single answers, which
  become one. In a card under 400 pixels the image also goes for the text of a
  question that is cut. At last the title scrolls.
- **Seen is seen.** `StageCompare.jsx` puts the design and the screenshot of a
  deviation on top of each other and reports what was on screen to
  `designAnswers.mjs`, as the comparison under **Design** does. `acceptOf`
  decides whether one tap may update the design; otherwise the button opens
  the dialog. The request is the same in both cases.

## Conventions that ride on tasks

Two overview features deliberately have **no data model of their own**:

- **Milestones** are tasks tagged `milestone:<name>`. The widget renders
  each milestone as a definition-of-done checklist (checkmarks = task
  status), creates milestones by tagging a multi-select of tasks, and
  removing one just removes the tag. One source of truth: the task.
- **Agent questions** are comment events with `kind: "question"`; a
  comment with `kind: "answer"` + `questionId` resolves one. Append-only
  — the pairing *is* the resolution, no flags to mutate. A deviation from a
  design topic is the exception: words alone leave it open, a decision
  under Design settles it.

## Practical consequences

- Agents compose dashboards with plain HTTP — same auth, same endpoints
  the UI uses. "Pin the deploy link and emphasize blocked" is one PUT.
- Layout edits are safe to experiment with: Save persists exactly what
  the editor shows (compaction included), Cancel restores.
- New widget types must land in all three registry places plus the docs,
  or CI fails — drift is structurally impossible to merge.

## Where the code lives

- Server: `dashboard/overview.js` (catalog, presets, validation),
  `dashboard/github.js` (GitHub fetch + cache + token),
  `dashboard/server.js` (endpoints), `dashboard/hzl-service.js`
  (activity aggregates, questions).
- Client: `dashboard/src/pages/OverviewView.jsx` (renderer/editor),
  `dashboard/src/components/overview/` (registry + widget files),
  `dashboard/styles/overview.css`; `DesignStage.jsx`, `StageCompare.jsx` and
  `styles/design-stage.css` for the widget **Design**.
- Tests: `test-overview-api.js`, `test-overview-registry-drift.js`,
  `test-design-stage.mjs`, `test-design-stage-e2e.js`,
  plus the audit harness `dashboard/tools/ov-audit.mjs`.
