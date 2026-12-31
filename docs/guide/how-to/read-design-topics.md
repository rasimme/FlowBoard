# Read the design of a project

A [design topic](../../concepts/design-topics.md) says what one part of a project should be in the end. Topics are Markdown files; the **Design** tab shows them so that they are easy to read. Next to them, under **Ideas**, is the [canvas](canvas-and-promote.md) for loose notes. A project without topics opens the ideas.

## The list

**Topics** shows a card for each topic with its goal, how many deviations and questions are open, and its state. Select a card to read the topic; on its page you can also [discuss it with an agent](#discuss-a-topic-with-an-agent) and [plan tasks](#plan-tasks). Buttons, underlined words and whatever has an arrow can be selected, everything else is information.

The state of a topic:

| State | Meaning |
|---|---|
| No tasks linked | No task refers to the topic. That says nothing about whether it is built already. |
| Building | Tasks refer to it, and at least one is not finished. A task that is linked later counts as well, also an older one. |
| Built, not checked | All its tasks are finished or in review. Nobody has compared the result with the whole topic yet. |
| Checked, waiting for you | An agent has compared the result with the whole topic. Now [you say](#finish-a-topic) whether it is good. |
| Done | You have approved it. |
| Changed since last check, Changed since approval | The topic was changed after that. |

Marks on the card say how the work stands: one for each task that refers to the topic, done, in review, in progress or open, and a bar with the numbers if there are many. A full one is done, a half full one is in review, one with a point is in progress, and an empty one is open. Archived tasks do not count. The marks are explained above the cards as soon as a card has some.

The line at the end says how many open tasks are without a topic. That is fine for small fixes, and there is nothing to do about it. **Show tasks** shows them on the board; **Back to Design** leads back.

The state comes from tasks, comparisons and your approval, never from the file. Finished tasks alone do not make a topic checked. Topics that wait for you come first, then those that changed.

## Settle what waits for you

Beside the cards stands what waits for you in all topics. On a phone it stands below them, and a line above the cards, **Waiting for you**, says how much there is of each kind. Tap it to get there. If nothing waits, it says so. It also names how many topics could not be read, because something may wait there.

- **Needs you**: results that deviate from the design, the newest first, and open questions.
- **Topics to approve**: they stand under **Needs you** as well. Select one to [finish it](#finish-a-topic) on its page. After those that were compared come topics that have been built for half an hour and that nobody compares.
- **Assumed by agents**: what agents assumed to keep going, until you confirm it or decide differently.

Each entry names its topic. Select it to answer it there. The page of a topic has the same answers: deviations in a box beside the text, questions and assumptions where they stand. A deviation can also be answered [from its task](#the-topic-of-a-task).

| What | Answers |
|---|---|
| An agent built something different | **Update design**: what was built counts. It becomes a decision, with the task, its report and the part it is about. **Keep design, reopen task**: the task goes back to work, also if it was done already. Whoever takes it next gets your reason. |
| An assumption | **Confirm**: it becomes a decision as it stands. **Decide differently**: your decision takes its place. |
| An open question | **Save answer**: question and answer become a decision. |

If an agent built something that looks different, it can send screenshots. FlowBoard then shows **Design** and **Built** side by side, or one at a time where there is little room; select one to open it large, where you can switch between both. Below them stands what is different and why. **Design** is the image of the version the agent compared with. If the topic shows another one by now, FlowBoard says so. If there is no screenshot, it says that too: ask the agent for one if the difference is one you can see. It can add one as long as you have not decided.

Below each pair you choose whether the screenshot becomes the new image of the design. It is chosen beforehand; take the mark away to keep the image there is. **Update design** then enters the decision and the new images together, as one new version. Before that, FlowBoard names the places that get the new image, up to five titles and the number of the others. If a chosen screenshot cannot be shown, or was replaced since the agent sent it, **Update design** waits: select **Try again** at **Built**, or take the mark away to go on without it. The button says what it does: if a screenshot is shown and none is taken, it is called **Update design without screenshot**, and right below it stands which images stay. What you chose or sent once stays chosen, also after closing the dialog or loading the page again. One you have not chosen yourself, and that cannot be taken when you open the deviation, is not chosen beforehand, and neither is another one in its place. If the agent assigns a chosen screenshot to another image meanwhile, take its mark away and choose again. The old image stays: earlier versions keep showing it, and so do decisions, because they say what was agreed then. If another agent than the one who reported the deviation sent a screenshot, that is said below it.

An open question is something agents need you to decide. Select it to read what it is about, which answers there are and what is recommended. If it is about something you can see, its images are above the text: select one to open it large, and close it to be back at the question, with everything you typed. Of more than four images the others are shown on request, of a very long one only the top. An assumption shows its images too. An agent has to link them for that; if a question speaks of images and there are none, select **Open topic** and tell the agent. If the images change while you type, FlowBoard says so and saves nothing until you have gone on with the new ones.

The buttons stay at the lower edge of the dialog, however long the text is, also above the keyboard of a phone. If one cannot be pressed and you do not see why, a line above the buttons says it and leads there. Only **Confirm** and **Decide differently** stand below each assumption, so that you see which one you settle. **Use recommendation** puts the recommended answer in the field, where you can change it; nothing is saved until you select **Save answer**. If the question has no explanation, FlowBoard says so and leads to the topic. Whatever you type there, or under **Decide differently**, is entered as a decision as it is. So if you want to ask something back first, ask your agent in the chat. You can decide there too: it enters the outcome in the topic.

Your answer informs nobody and starts no agent. Agents read it the next time they work with the topic.

Every decision is dated and stands under Decisions in the file. FlowBoard changes nothing else there: the next agent that works with the topic adjusts the rest of the text to it, and so can you.

- **Confirm** changes nothing of what is wanted, so the version stays: a checked topic stays checked, and no task reports a change. Every other answer that is entered makes a new version. A proposal of [**Plan tasks**](#plan-tasks) that was made before has to be made again after each of them, also after **Confirm**.
- A task in the trash, or one that was archived together with its parent, cannot be reopened; **Update design** is left. If the file of the topic is gone, only **Keep design** is left. Emptying the trash removes the deviations of its tasks.
- If somebody works on the task again already, it stays with them and gets your reason.
- If the topic changed while you were answering, FlowBoard saves nothing, shows the new text and keeps what you typed. If the question itself is gone by then, your text is shown under **Needs you** and on the page until you discard it.
- If the connection is lost, the notice names the answer that is open, and **Try again** sends that one once more: nothing is entered twice. If you have chosen or typed something else since, the button is called **Send the earlier answer again**, and what is new does not go along. To give another answer instead, select **Start over**.

The widget **Agent Questions** on the overview shows deviations too, and leads to the topic to settle them.

## Finish a topic

When the last task of a topic is completed, FlowBoard asks the agent to compare the result with the whole topic, for larger or visible work through a fresh agent. The outcome stands on the page of the topic, below its goal, and the topic waits for you. If nobody compares it, and nobody goes on working on it for half an hour, it waits for you all the same, and says that nobody has compared it. It also shows up on the [overview](../reference/widget-catalog.md#design), after everything else that waits.

- **Looks good** approves the topic: it is **Done**, and its tasks in review are approved with it. The page names these tasks before you select it. Tasks that are open, in progress, blocked or in the trash are never approved with it, and neither is a main task that only has a subtask in this topic, or one with a part that stays unfinished, blocked or in review elsewhere. They are named too, if there are some. How many tasks were archived without being finished is said as well.
- **Something is off** asks what is wrong, in your words. A finished task goes back to work with them, and the topic is **Building** again. The task that was finished last is chosen; you can take another one. Tasks that were archived without being finished are not offered. After that the topic is compared anew.
- **Take approval back** is there as long as the topic is done. It changes no task: what was approved with it stays approved.

You can approve a topic without a comparison. Then it says so, before and after. Open questions, deviations and assumptions do not stop you either: they are named, and still wait for your answer afterwards. While somebody works on a task of the topic there is nothing to approve; if tasks are only left for later, you can.

An approval counts for what you have seen. If the content of the topic changes, it says **Changed since approval**, and **Compare with version …** shows what is new. If a new task comes, an older one that is still open is linked, or one goes back to work, the topic is **Building** again. A correction of the language, and an assumption you only confirm, change nothing. Neither does putting a task in the archive.

If you accept what was built differently with **Update design**, you have decided the difference yourself. Once none is open any more and nothing else was changed, the topic does not have to be compared again: it waits for your approval, or stays **Done**.

The page says who approved the topic if somebody gave another name than the dashboard does, and also if nobody said it.

If somebody works on a task, compares the result again or changes the topic while you are looking, nothing is approved. FlowBoard says so and shows how it is now. If not all of it could be done, FlowBoard says which tasks are approved, and that the topic is not: select **Looks good** again to go on. The same helps if the connection is lost: nothing is approved twice.

## The page

The page has a fixed order, whatever the order in the file: Why, Screens, Behavior, Parts, What goes away, Limits, Decisions, Assumptions, Open questions, then sections FlowBoard does not know. What is not written is left out, except on the page of a topic [without tasks](#start-a-topic).

- **Decisions** were made by people. **Assumptions** were made by agents to keep going, and nobody has decided them yet.
- Underlined names lead to that part, also in another topic.
- Select an image to see it large. Images from the internet are named, not loaded.
- An image marked **Prototype** opens a clickable draft, see [below](#try-a-prototype).
- A line **source** below an image says which frame of which `.pen` file it shows, and from when. The image counts; FlowBoard does not notice when the file changes.
- Markdown files of the project, in `design/`, `context/` and `specs/`, open under Files, with a way back. FlowBoard cannot show other HTML files, `.pen` files and places in the code: copy their path and open them in the program they belong to.
- Below the goal are state, version and the date of the version, and then what there is to say about [finishing the topic](#finish-a-topic). **Open file** shows the topic under Files, where you can [edit it](browse-and-edit-files.md#edit).

## Try a prototype

A prototype is an HTML file you can click through. Select its image, or **Open prototype**, and it opens large. **Phone** and **Desktop** change its width without starting it again; if the window is too narrow, it is shown smaller. **Show image** shows the image alone.

**It works in a current Microsoft Edge, Chrome or Opera on a computer.** FlowBoard runs a prototype only where the browser proves that it keeps it from connecting to anything by itself. It gets no access to FlowBoard or your data. Everywhere else, also in Firefox, in Safari and on an iPhone, you see its preview image and a notice, and nothing of the HTML is loaded. The notice ends with what was missing and the browser, such as `(no-report, Firefox 162)`; pass that on if it should have worked. There is no setting for this.

**Click normally, without holding a key, and enter nothing confidential.** It is only a draft, also if it looks like FlowBoard, so never enter a password in it. Some things the browser does for you, and there a prototype made to harm can send what you typed to somebody else:

- a click with ⌥ (Alt) held down, or ⌥ and Enter: at once, and FlowBoard cannot prevent it,
- dragging something out of it onto the tab bar, the address bar, another window or another program, or in Telegram onto the page around FlowBoard. Beside the prototype, in FlowBoard itself, nothing can be dropped,
- reloading a tab with an error that a link in it opened. Close such a tab instead.

A click with Cmd, Ctrl, Shift or the middle button can also open a page of the prototype in a tab of its own. Nothing there says that it is a prototype, and it can look like a sign-in. Close it.

- It remembers nothing, links to other pages do nothing, and forms are not sent. Fonts and images that are not in the file are missing.
- Close it with the button above or below it. The Escape key works as long as you have not clicked into it.
- If it stops responding, or no prototype opens any more, reload the page.
- Prototypes can have up to 5 MB. For a larger one FlowBoard says so: link the original in the text of the topic, and add images of its most important screens.

To add one, ask your agent, or put the HTML file and an image of it in `design/assets/D-<number>/` and refer to both in the same part of the topic, see [the format](../../reference/design-topics.md#prototypes). A new state gets a new file name.

## The tasks of a topic

**Tasks** beside the text lists the tasks that refer to the topic, with their status. An unfinished one that was planned for, or taken with, an earlier version says which. Select a task to open it over the page; closing it leads back to the same place.

## The topic of a task

If a project has topics, the panel of a task has a line **Design**: the name of the topic and, if the task is about one part of it, that part. Select it to open the page, right at the part. Goal, images, decisions and all tasks of the topic are there.

A second line appears only if there is something to know, and only the most urgent:

| Line | Meaning |
|---|---|
| Design file is missing | The file was deleted or renamed. **Last version** opens the text FlowBoard kept. |
| Built differently | An agent reported a deviation. **Compare** shows design and result and has the [answers](#settle-what-waits-for-you). Afterwards it says **already decided**. |
| Design changed since start | The topic has a newer version than the agent took the task with. **See changes** shows the difference. A task nobody has taken yet does not say so: whoever takes it gets the newest version. Neither does one that is done or archived; there **See changes** is in the menu at the end of the line. |
| “…” is no longer in the design | The part the task is about was removed, or its heading was changed. |
| Matches the design | The agent compared the result with the current version. This does not replace your approval. **Matched the design when it was checked** means that the current version is not known, or is another one. |
| Not checked against the design | The task is finished, and nobody compared the result. |

If the topic cannot be read, the line says so and has **Try again**.

The menu at the end of the line has **Change topic**. It gives the task another topic or removes it; the dialog says before what goes with the old one, such as the only check of the whole topic, and which subtasks have their topic from this task. If FlowBoard did not do what you chose, or only with a restriction, it says why. The menu also says whether the topic comes from the parent task, which version the task was planned for or is held at, and what the agent reported and when.

## See what changed

**See changes** in a task leads from its version to the current one, **Compare with version …** on the page of a topic from the version that was checked or approved last. Both show each part that changed: what was removed, what was added, with the words that differ, and of an image the old one beside the new one. If the file of the old image was replaced meanwhile, FlowBoard says so instead of showing the wrong one.

A correction of the language that leaves the meaning as it is needs no new version: tick [**Only wording**](browse-and-edit-files.md#only-wording-correct-the-language-of-a-design-topic) when you save the file under Files.

## Find it, link to it, go back

- The [search](search-and-filter.md) finds topics by title, goal and the headings of their parts, in all projects.
- While a topic is open, the address of the browser names it: `?project=my-app&topic=D-002`. Copy it to share the topic. After you followed a link to a part, it has `&element=<part>` as well and leads there. Inside OpenClaw the address of the page does the same, see [deep links](../openclaw-control-ui.md#deep-links).
- A part is recognized by its heading. If the heading was changed, the link shows the whole topic and says so. If a topic or project is gone, FlowBoard says that too.
- The back button of the browser leads to where you were: to the topic before, at the place where you were reading, or to the tab you came from, with the task that was open there.

## Changes while you read

A change shows up by itself within 15 seconds, also if somebody edits the file in another program. The text you are reading stays where it is, even if something was added above it. A browser tab in the background asks for nothing and is brought up to date when you return to it.

## Notices

FlowBoard shows a topic also if something in the file is not as the [format](../../reference/design-topics.md) says. **Notices about this file** then names it, with the line: a file that is missing, a section with an unknown name, an image that was replaced. Notices block nothing. A file FlowBoard cannot interpret is shown as plain text, with the reason.

If the file of a topic was deleted, its page offers the last version FlowBoard kept.

## Start a topic

Select **New topic** in the list, enter a title and, best, a goal of one or two sentences. FlowBoard picks the number, writes the file and opens the page. Until a task refers to the topic, the page says for each section that is not written yet what belongs there. These explanations are on the page only, never in the file.

If the connection is lost, what you typed stays, and FlowBoard says that nobody knows yet whether the topic was created. Try again: it first looks whether the topic is there. In rare cases, if the first attempt arrives very late, there can still be two; delete one of the files then.

You can also ask your agent for a design topic. For new work that needs several tasks, and where it is still open how the result should look or behave, agents suggest one themselves, once, also if you asked for tasks. They do not if you say that you want tasks without a design first. If you say no, they create the tasks right away and note it in the main task, so that nobody asks again for this work. Or write a Markdown file yourself, name it `D-001-name.md` with the next free number, and upload it on the Files page: with such a name it goes to `design/`.

## Plan tasks

**Plan tasks** on the page of a topic (grey while **Looks good** waits for you there, and usable all the same) has an agent compare the topic with its tasks and propose what is missing. It needs OpenClaw, and the agent works without tools: it can only answer. Nothing is created or changed before you confirm.

The proposal lists new tasks and changes to tasks nobody has started. Each row says what the task is about, when it is done, which part of the topic it follows from and where it belongs. A change shows the title and description before and after. Tasks in progress are named below and stay as they are; an agent that is working on one gets what changed when it claims the task again. Notices say what the agent did not get in full, and what of its answer FlowBoard left out.

- Clear the box of what you do not want. A new subtask goes with its new main task, because it cannot exist without it. The button says what happens, such as **Create 2, update 1**.
- **Request changes** takes your words and brings a new proposal. If the agent fails, your text is back and the proposal before it still counts.
- A proposal often takes less than a minute. **Close** leaves the agent at work, and the button on the page shows how far it is: **Planning…**, then **Show proposal**. **Cancel** ends the agent and throws proposal and text away. If FlowBoard cannot be reached then, a message says that the agent may still be at work; it ends by itself, and no task is created.
- What you typed and chose stays when you close the dialog, open something else or reload the page, as long as the browser tab is open. A proposal ends when FlowBoard is restarted, and after 24 hours.
- If topic or tasks changed after the proposal was made, FlowBoard writes nothing and names every place. **Make a new proposal** goes on from how they are now; until there is one, the old proposal cannot be confirmed.
- If the connection is lost while you confirm, FlowBoard says that nobody knows yet. Try again: nothing is created twice. **Cancel** first finds out what happened.

If no agent can be asked, for example without OpenClaw or with a version that cannot run one without tools, the dialog says why and has a text to copy for your agent. The agent then shows you its proposal in the chat and creates tasks after you agree. Which agent is asked, and how long it may take, is [set for Specify](../../reference/env-vars.md).

## Discuss a topic with an agent

**Discuss with agent** on the page of a topic prepares a message: the project, the topic with its file and current version, the titles of its open questions, and the addresses where the agent reads the topic and the rules for design topics. What you want to discuss you write yourself, at the end.

- Inside OpenClaw a new conversation opens with this text in the input field, with the agent selected there or else the default one. It is never the main session, and nothing is sent until you send it.
- In the standalone dashboard, or if OpenClaw cannot open a conversation, FlowBoard shows the text to copy and says why. If a conversation was created before that, it says so and offers to open it.
- While a task is open over the page, FlowBoard does not leave it: you get the text and the way to the conversation. A comment or a new topic you typed and did not send is still there when you come back, as long as the browser tab is open.

The text has at most 2,000 characters. If there are more open questions than fit, it says how many are missing. FlowBoard has no chat of its own and does not read the conversation.

## See also

- [Design topic format](../../reference/design-topics.md), with a complete example
- [Browse and edit project files](browse-and-edit-files.md)
