# Work the Kanban board

The board is the operational heart of a project. Tasks flow left to right through five columns: **backlog → open → in-progress → review → done**.

## Move and reorder tasks

- **Change status:** drag a card to another column, or change it from the card's detail panel.
- **Reorder within a column:** drag a card up or down. The order sticks while you're in the **Custom** sort mode.
- **Sort modes:** the column toolbar offers **Custom** (your manual order), **Newest first**, and **Oldest first**. The choice is remembered. Recently moved cards float to the top of their column until you re-sort.

## Subtasks

Break a task into subtasks (one level deep — a subtask can't have its own subtasks). Each subtask shows progress, and **the parent's status is recalculated automatically** as subtasks move; a parent never auto-completes — it waits for review like any other task.

## Claim, checkpoint, review

- **Claim** a task to take ownership (this adds a lease and moves it to *in-progress*). The panel claims under the agent id of the page, or as `human` without one, and offers **Release** for both.
- Write **checkpoints** as you progress — short notes, optionally with a progress percentage.
- **Complete** sends the task to **review**. A human (or another reviewer) then **approves** it to *done* or **rejects** it back. Owners don't approve their own work.
- Set the task's **work state** separately from its lifecycle status: *Active* (the default — no chip shown), *Waiting*, *Blocked*, or *Paused*. Waiting/blocked/paused states can include a reason, who/what is next, a responsible person, and a check-again time. The server owns the `setAt` timestamp; client-supplied values are ignored. The detail panel shows the claiming agent and the work state together as one combined chip — click either half to open claim actions or the state picker. A blocked subtask also shows a small lock-icon pill on its card.
- If a task waits for other tasks and their numbers are all that is written there, such as `T-012, T-015`, the detail panel shows one line, **Waits for 2 tasks**. Select it to see each with its name and status, and select one to open it. The line also says how many are done. One in the trash, one this project does not have and one of another project (`other-project/T-012`) are named as such. If the text says more than numbers, it stays as it was written, and unfolds the tasks it names.
- If monitoring finds something you cannot see in the header anyway, such as an agent without a sign of life or a time to check again that has passed, the detail panel shows one **attention banner** in its header, including its detected time. That a task is waiting or blocked is no reason of its own: its chip says so. If a time for the next check is set for such a task, it stands in a quiet line. The banner is updated in place rather than added as a comment, and dismissing it ("x") clears the underlying signal server-side — it reappears on its own if the condition persists.
- A task you move back to *Open* or *Backlog* while an agent holds it stays with that agent until its lease is over. **Release** in the panel frees it at once.
- The **active agents** bar above the board shows who currently holds a claim, the task they're on, its progress, and a lease-health indicator; open a row's popover to see every claim that agent holds.

## Text you have not saved

A title or description you changed in the detail panel and have not saved keeps the panel open: closing it, `Esc`, another task, the spec, archiving, moving and deleting wait until you **Save** or **Cancel**, and a message says so. Leaving the title field saves the title. If a description cannot be saved, it is in the field again.

If the panel goes anyway, the text stays with its task and is in the field again when you open that. This is so when you go back in the browser to another project, open another area of OpenClaw, load the page again, or close the panel before FlowBoard has refused to save. **Save** or **Cancel** ends it; for a title these are `Enter` and `Esc` in its field, and a title that is in the field again also has a **Cancel** button below it. No number of other drafts displaces it. The text is kept in this browser tab only, so the browser asks before you close it.

A title you started for a **New Task** stays with its project in this tab: the form is open with it when you come back, until you create the task or give it up with **Cancel** or `Esc`.

If somebody else has changed the title or description in between, FlowBoard replaces nothing. The panel shows what it says now below your text: **Overwrite with my text**, or **Overwrite with my title**, replaces it, **Cancel** gives yours up. `Enter` and leaving the title field do not replace a title of somebody else.

A task that gets another parent, or moves to another project, gets another number. If that happens while you have text for it, FlowBoard says so when you save, or when the panel is closed, and the text is with the task under its new number. FlowBoard knows the former number until it is restarted.

## Trash, restore, archive

- **Trash** a task to soft-delete it — an **Undo** toast appears immediately, and trashed tasks collect in the **Trash** panel where you can restore them or **Empty Trash** to clear them. A task in the panel comes back with the subtasks that were deleted with it, a subtask deleted alone has a row of its own. Undo brings back everything that delete moved, with a task also the subtasks you deleted with it. Undo is about the project you are in: when you open another one it goes away, and the task stays in the trash of its own project.
- **Archive** a task (or restore it) from the card or its detail panel when you want it off the board without deleting it.

## See also

- [Search and filter tasks](search-and-filter.md)
- [Customize the project overview](customize-overview.md)
