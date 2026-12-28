# Widget catalog

Every widget you can place on a [project overview](../how-to/customize-overview.md), grouped by the clusters in the add-widget picker. The `type` is what agents use in the layout API (`PUT /api/projects/:name/overview`).

## Needs you

| Widget | `type` | What it shows |
|---|---|---|
| Design | `design-stage` | The one thing of the [design topics](../../reference/design-topics.md) that matters most now: an open question, a deviation, an assumption, else what is new since your last visit or the latest prototype. Answer right there. |
| Approvals | `approvals` | Tasks in review, waiting for your sign-off. |
| Blocked | `blocked` | Tasks flagged blocked, waiting for a human decision. |
| Agent Questions | `agent-questions` | Open questions agents raised — answer them inline. |
| Since your last visit | `since-last-visit` | What moved while you were away — status changes, checkpoints, comments. |

### Design

The widget shows one thing at a time, always in this order: questions, deviations, assumptions, news, the newest prototype. If several wait, **1 of 3** at the top right leads to the next one.

- **Question:** select one of its answers, or **Other…** for your own words. The answer is saved as "Name: what follows" and becomes a decision of the topic. Without [answers to choose from](../../reference/design-topics.md#answers-to-choose-from) there is **Answer**.
- **Assumption:** **Confirm**, or **Decide differently**.
- **Deviation:** **Compare and decide** opens the dialog known from **Design**.
- Afterwards the widget says what was saved. **Next** leads on, so that a second tap never answers the next question.

An answer you have begun, one that could not be saved, and a text that changed meanwhile are finished in the same dialog as under **Design**. If a topic cannot be read, the widget names it and does not say that nothing waits.

The widget appears by itself only where nobody has changed the layout and the project has design topics. A layout of your own is never changed: add the widget with **Edit layout → Add widget → Needs you**.

## Live

| Widget | `type` | What it shows |
|---|---|---|
| Active Agents | `active-agents` | Who's working on what right now — claims, lease countdown, activity pulse. |
| Current Focus | `current-focus` | The claimed tasks, prominent: who's on what, since when. |
| Momentum | `stall-detection` | Friendly stall check — last activity plus a 14-day strip. |
| Activity | `activity-stream` | Latest task events across the project. |
| Timeline | `timeline` | A dated spine over all project activity (tasks, checkpoints, comments). |

## Direction

| Widget | `type` | What it shows |
|---|---|---|
| Milestones | `milestones` | Milestones as definition-of-done checklists (`milestone:<name>` tags). |
| Task Stats | `task-stats` | Status distribution, throughput, average cycle time, a stuck hint. |
| Board Preview | `kanban-mini` | Compact Kanban preview; opens the full board. |
| Next Up | `next-up` | Top open/backlog tasks by priority. |
| Project Goal | `project-goals` | Goal/scope excerpt from `PROJECT.md`. |

## GitHub

One repository binding per project; a token is only needed for private repos. Each widget opts in via `props.repo`.

| Widget | `type` | What it shows |
|---|---|---|
| Repo Status | `repo-status` | GitHub at a glance — default branch, CI state, open PRs, latest commits. |
| CI Runs | `gh-ci` | Workflow run history as a duration trend with pass rate. |
| Issues | `gh-issues` | Issue triage — new, unanswered, age distribution. |
| Pull Requests | `gh-pulls` | PR inbox — ready vs. draft, requested reviews first. |
| Releases | `gh-releases` | Latest release and what's unreleased since. |

## Knowledge & actions

| Widget | `type` | What it shows |
|---|---|---|
| File Viewer | `file-viewer` | Renders one project Markdown file on the overview (`props.path`). |
| Context Index | `context-index` | Files in `context/` — the knowledge agents read first. |
| Notes | `notes` | Scratchpad persisted as `context/NOTES.md`; agents can read and append. |
| Recent Decisions | `recent-decisions` | Latest entries from `DECISIONS.md`. |
| Quick Drop | `quick-drop` | Drop Markdown/text files — they land in `context/`. |
| Quick Actions | `quick-links` | Create a task, idea note, or context file in one click. |
| Links | `links` | Pinned external links (deploys, docs, dashboards) from `props.links`. |

## See also

- [Customize the project overview](../how-to/customize-overview.md)
- [Keyboard shortcuts](keyboard-shortcuts.md)
