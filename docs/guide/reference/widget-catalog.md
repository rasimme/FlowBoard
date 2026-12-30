# Widget catalog

Every widget you can place on a [project overview](../how-to/customize-overview.md), grouped by the clusters in the add-widget picker. The `type` is what agents use in the layout API (`PUT /api/projects/:name/overview`).

## Needs you

| Widget | `type` | What it shows |
|---|---|---|
| Design | `design-stage` | The one thing of the [design topics](../../reference/design-topics.md) that matters most now: an open question, a deviation, an assumption, a topic to approve, else what is new since your last visit or the latest prototype. Answer right there. |
| Approvals | `approvals` | Tasks in review, waiting for your sign-off. |
| Blocked | `blocked` | Tasks flagged blocked, waiting for a human decision. |
| Agent Questions | `agent-questions` | Open questions agents raised — answer them inline. |
| Since your last visit | `since-last-visit` | What moved while you were away — status changes, checkpoints, comments. |

### Design

The widget shows one thing at a time, always in this order: questions, deviations, assumptions, topics to approve, news, the newest prototype. A topic that is built and that nobody has compared for half an hour is the last thing that waits; if nothing else does, the news come before it. If several wait, **1 of 3** at the top right leads to the next one.

- **Question:** above the buttons stands what follows from the recommended answer. **The other answers** unfolds what follows from the rest, or **What each answer means** if none is recommended. Select one, or **Other…** for your own words. The answer is saved as "Name: what follows" and becomes a decision of the topic. Without [answers to choose from](../../reference/design-topics.md#answers-to-choose-from) there is **Answer**.
- **Assumption:** **Confirm**, or **Decide differently**. As long as a part of a long one is not in sight, the first button is **Read on** and leads there. Once you have begun a decision of your own, only **Go on with your decision** is there.
- **Deviation:** the design and the screenshot of the result lie on top of each other. Drag the handle, or use the arrow keys, Home and End. **Drag to compare** stands on the images until you have seen all of the screenshot. The button in the corner shows both images large. Above the buttons stands what **Update design** does, and **If you keep it** unfolds the rest:
  - **Update design** saves with one tap if you have seen the only screenshot whole: drag the handle to the left once, until the design covers no more than a tenth of it. Before that, with several screenshots, with one that is cut off, missing or replaced, and while one is loading, it opens the dialog known from **Design** instead.
  - **Keep design, reopen task** (**Keep design** if the task is at work again) asks for your reason in that dialog.
  - Without both images there is no handle. The widget shows the one that is there, or only the text, and says why.
- **Topic to approve:** an agent has compared the result with the whole topic, or nobody has for half an hour since it was built. The card says what came out, which tasks **Looks good** approves with it, which ones stay as they are, and what is still open. **Something is off** asks what is wrong and sends a task back to work, see [Finish a topic](../how-to/read-design-topics.md#finish-a-topic). In the half hour before, you find such a topic under **Design**, where you can approve it as well.
- **All of it has to be seen.** One tap saves an answer only if the whole text of the question and all that follows from this answer were in sight. If something is folded, or there is no room for all of it, the button ends with "…": such a tap saves nothing and opens the dialog, with the answer in its field. For **Update design** the same goes for the report and the note on the screenshot, not for lines beside them such as who reported it. **Looks good** needs everything that is said on the card, and opens a dialog with all of it before. If you close the dialog without changing it, nothing was begun, and you can choose another one. Scroll to the end of the text if a small arrow says that there is more, and unfold the other answers; then one tap saves. What you have read stays read until the text is another one or you go to another question. A line at the top of the answers says that there are more above.
- **The image has the room it needs.** The widget is three rows high whatever it shows. A wide image gets more of the width and can be seen whole. A high one gets less and is cut off at the bottom; select it to see all of it. On a phone the image is above the text, in a place that is always as high: a wide, a 4:3 and a square one can be seen whole, a high one is cut off.
- **In a small card** the image gets narrower, and gives way to what follows from the answers if there is no room for both. **Show image** or **Compare images** leads to it then, in a very narrow card a small picture sign. If there is not even room for one button per answer, **Answer…** opens the dialog.
- Afterwards the widget says what was saved. **Next** leads on, so that a second tap never answers the next question.

An answer you have begun, one that could not be saved, and a text that changed meanwhile are finished in the same dialog as under **Design**. If a question is gone before your own answer to it was saved, such as after an answer in another window, the widget names it. If a topic cannot be read, the widget names it and does not say that nothing waits.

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
