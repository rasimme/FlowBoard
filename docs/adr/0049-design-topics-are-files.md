# ADR-0049: Design topics are files, the database only keeps their versions

## Status
Accepted (2026-12-24, T-543-1)

## Date
2026-12-24

## Source
- Task: **T-543-1** (decision and format, first part of the design area T-543).
- Format: `docs/reference/design-topics.md`, `docs/project-mode/design.md`, `dashboard/test-design-format.js`.

## Context
What a project should be in the end has no fixed place in FlowBoard. It is spread
over chats, tasks, specs and loose files. In long work agents drift away from the
goal, and nobody can check at the end whether the result fits. A spec does not
fill the gap: it belongs to one task and is finished with it.

## Decision
1. **The file is the source.** A design topic is a Markdown file
   `design/D-<number>-<name>.md` in the project. The dashboard, a map and agents
   all read this one file, and editing it by hand is a normal way to change it.
   Topics have a directory of their own, so that all a topic consists of, text and
   images, lies together and can be backed up, exported and deleted together
   (T-543-21). `specs/` stays for the specs of tasks, `context/` for everything else.
2. **The database only keeps versions.** It stores earlier texts of a topic, so
   that a task can say which one it was built from. The current text is never only
   there: if the versions are missing, the topic can still be read.
3. **A task has its own reference to a topic.** It names topic, version and, if
   wanted, an element. It is never the spec link: a task can have both, and a spec
   belongs to one task while many tasks share a topic.
4. **A topic is never required.** A missing topic, a broken reference or a mistake
   in the format never blocks a task. Mistakes are shown, not refused. Projects
   and tasks without a topic are normal.
5. **A topic says what should be, not how far it is.** Progress comes from tasks
   and checks and is never written into the file.

Images of a topic are files too, in `design/` as well (T-543-6), uploaded ones in
`design/assets/D-<number>/`. They are
never replaced; a new state gets a new name. The database keeps only a checksum
per version and image, to notice a replaced or removed one. The images themselves
are not copied there.

A task keeps the version it was started with (T-543-5). Claiming it delivers the
current text and notes its version on the task; from then on only an explicit
change of the reference moves it. Topics reach agents in the answers to their own
requests, never in the context FlowBoard injects, so that the model's prompt cache
stays valid.

Whoever completes a task says whether the result matches the topic (T-543-7). The
result belongs to the task and is gone once the task is open again. How far a topic
is follows from tasks and results at the moment of the request and is stored nowhere.
A deviation is a question to the user; it blocks neither completion nor approval.
If the topic says something newer than the version the result is about, FlowBoard
notes that on the task itself instead of relying on the agent to report it.

A deviation in the look comes with screenshots of what was built (T-543-23). They are
files in `design/assets/D-<number>/` like every uploaded image, and the task only names
them. If the user accepts the result, a screenshot can become the image of the design:
the reference in the file leads to it then, in one write with the decision. That is
the only change of an image FlowBoard makes itself, always on a person's choice, and it
follows the rule above: a new state is a new file, and the old one stays for the
versions that show it and for the decisions that refer to it.

Agents suggest a topic for larger new work whose result is still open, once, and
only in a conversation with the user (T-543-22). They create one only if the user
wants it. Point 4 stays as it is: a no holds for all of this work, and nothing waits
for a topic.

This record sets the direction. Reading, versions and the task reference are
built in separate steps; the `design` rule section describes only what works.

## Consequences
- Topics work without FlowBoard running, in every editor, with or without a Git
  repository, and are part of an ordinary file backup.
- FlowBoard has to notice edits made outside its API and cope with text that does
  not follow the format.
- Element ids come from headings, so renaming a heading breaks links to it. This
  is reported, not prevented.
- Decisions on one topic are kept in the topic. `DECISIONS.md` stays for the whole
  project, and architecture decisions on a code base stay in its ADRs.

## Alternatives considered
- **Topics in `context/`.** Rejected: they would lie among reference material, and
  their images among its files, so that nothing says what belongs to a topic.
- **The database as the source.** Rejected: agents and people would need FlowBoard
  to read or change a topic, and text and file could contradict each other.
- **HTML as the source.** Rejected: it shows a design well, but differences between
  two versions are hard to read, agents spend more on it, and it can carry scripts.
  HTML prototypes can be referred to from a topic, see [ADR-0052](0052-prototypes-run-only-with-proven-isolation.md).
- **Extending the canvas tables.** Rejected: the canvas holds loose notes with
  positions (ADR-0025). Topics need continuous text, versions and a file agents can
  read. A map can be generated from the topics instead.
