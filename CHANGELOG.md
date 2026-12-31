# Changelog

### Unreleased

- **“Choose another file” in the import dialog is not missed any more.** Pressing it while the name was being edited moved it aside, and the click could go nowhere. It stands at the left now and stays there.
- **One color for what counts (D-006).** Main buttons, progress and the status of a task have the accent color everywhere; before, the parts of a design topic and the view beside a chat had blue, green and white ones of their own, and a bar on the board three.
  - **Status:** steps of the accent, and a form for each: an empty ring is open, one with a point in progress, half full in review, full done. So it can be told without colors, on the board, in the task panel, on design topics and beside a chat.
  - **Blocked** has the lock and the word in the subtasks of the task panel, in the tasks of a design topic and beside a chat as well, not only on the board.
  - **Letters on the accent** are black or white, whichever can be read, and black on our red. With white on red, buttons were hard to read.
  - **Green** says only that a design topic is approved. Low priority, successful messages, the signs of files and GitHub widgets are quiet. Warnings and errors keep their colors.
  - **Plan tasks** is grey while the topic waits for **Looks good**, and can be used all the same.
- **FlowBoard inside OpenClaw follows the theme completely (D-006).** Status, progress and buttons take the colors of the theme you chose, light, dark or made by you, also when you change it while FlowBoard is open. In the browser and in Telegram FlowBoard stays red.
- **The page inside OpenClaw has all the room (D-006).** The empty margin around it is gone. The header of OpenClaw stays free, and so do its buttons at the top left while its navigation is closed, which lay over the page before.
- **The tab Design stands in the middle of a wide screen (D-006).** The list of topics and the page of a topic stuck to the left edge there, while the board and the overview are centered. The list has the edges of the board now. Nothing changes in a narrow window and on a phone.
- **The agents above the board show the progress of their tasks (T-580).** In the list of an agent with several tasks every bar stood at 0 %, whatever the agent had reported, because the task list did not carry the number. It says the same as the task panel now, on the phone too, and there is no bar where nobody has reported progress. For a main task both count its finished subtasks. **API:** a task has `checkpointProgress`, the number of its last checkpoint that has one, or `null`.
- **FlowBoard beside a chat (T-577-2).** In the side panel of an OpenClaw conversation, **FlowBoard** shows what that conversation is about right now: what waits for you in it and its project, otherwise the task the agent works on, with its progress, last report and next tasks, otherwise its design topic. Questions, deviations and assumptions, the approval of a topic and that of single tasks are answered right there, with the words and rules of the tab **Design**; one tap saves only what was in sight. With several things it says **1 of 2** and you can page. Above the conversation a small sign says **FlowBoard · 1 waiting** and opens the view, which never opens by itself (opening needs OpenClaw 2026.10.1 or newer; before that the sign only says what there is). A task a subagent takes over shows up in the conversation that started the subagent. It replaces the panel **FlowBoard task** and the widget **FlowBoard: needs me**, which are gone, with the contract query `tasks.needing-me`. **Upgrading:** A widget **FlowBoard: needs me** that is pinned to a dashboard stays there, and OpenClaw shows “Widget from disabled plugin flowboard” in its place, with **Delete**. Nothing else is wrong and the plugin is not disabled: delete the widget there. A side panel that had **FlowBoard task** open shows the new view. Reload open tabs of the Control UI after the update. **API:** `GET /api/session-tasks` has `topic`, `families`, `designStamp` and an `ETag`, its tasks have `lastReport`, and `binding` can be `topic`; new `PUT /api/session-context` notes who started the conversation of a subagent or an ACP run, or which topic a conversation is about; the project has to have that topic. Calls and agents without a session key work as before. **Downgrading:** earlier versions ignore the new table `flowboard_conversations`.
- **A design topic can be finished (T-576).** A topic stayed **Building** for good, because nobody was ever told to compare the result with the whole of it.
  - **States:** **Built, not checked** once all its tasks are finished or in review. **Checked, waiting for you** after an agent has compared the result. **Done**, in green, after your approval.
  - **Looks good**, on the page of the topic and on the widget **Design**, approves the topic and its tasks in review. They are named before. Tasks that are open, in progress, blocked or in the trash are never approved, and neither is a main task with a part that is not finished.
  - **Something is off** sends a task back to work with your words.
  - Only what you have seen is approved. If a task or the comparison changed since, nothing is, and you see how it is now.
  - You can approve without a comparison; then that is said. If nobody compares a topic for half an hour after it was built, it waits for you all the same, unless none of its tasks was ever finished.
  - You can take the approval back. That changes no task.
  - **What overtakes it:** a change of the content, new work, and an open task that is linked later. A correction of the language, a confirmed assumption and archiving a task do not.
  - **Changed rule:** a deviation you accept yourself (**Update design**) needs no new comparison. Once none is open and nothing else was changed, a checked topic stays checked and an approved one stays done. Before, every acceptance made it **Changed since last check**.
  - Tasks in review have a mark of their own on the cards.
  - **For agents:** the answer to `complete` has `checksDue` if this was the last open task of a topic, and so has `PUT` if that one was archived. `POST …/design/:topicId/check` takes the outcome without a task; `scope: "topic"` works as before.
  - **API:** `POST …/design/:topicId/approval` (with `expectedWork`, the `work.seen` that was looked at) and `…/approval/withdraw`, the answer `rework`, and `approval` and `work` on every topic.
  - **Upgrading:** `state` of a topic has the new values `built` and `done`. `building` now means that a task is not finished. `checked` includes a comparison that deviates. Neither `checked` nor `done` counts any more once somebody has worked on a task since. Topics that were built long ago and never compared are offered for approval. Exports do not contain comparisons and approvals and say so.
- **A subtask no longer says that its topic was chosen for it when it was not (D-003).** Once an agent had taken it over, the menu of the line **Design** said “Chosen for this task itself” although the topic came from the parent task. It says now that the parent task has the same topic.
- **Two conversations of one agent see their own tasks (T-577).** A task that is taken over with `sessionKey` (`claim`, `workflows/start`) notes that conversation; a later `checkpoint` or `complete` of the same agent from another one moves it there. It stays while the task is in review and after a rejection, and a release or a new takeover without a key forgets it. What OpenClaw shows beside a chat follows it (T-577-2). **API:** new `GET /api/session-tasks?agentId=&sessionKey=`. The key is in no task answer, event, export or bundle. `workflows/start` with a key continues the tasks of that conversation first, then those of none; a conversation without a task still takes over the running one of the agent. A commit checkpoint from a subagent run no longer sends its session key. Calls without `sessionKey` work as before. **Downgrading:** earlier versions start with the same database and ignore the new table.
- **A new check of a bundle knows what you chose about sensitive content (T-503).** After **Import unchanged** the preview, asked for again with another project name, still answered for the redacted copy and named sensitive images as left out. The import itself always did what was chosen. **API:** `POST /api/projects/import/preview` takes the optional `sensitiveMode=allow`; without it the answer is as before.
- **Only FlowBoard writes the name `… (gateway:<id>)` in the activity of a task (T-507).** It stands for somebody the OpenClaw Gateway has signed in, but any local caller could write it. Now it is written for a caller whose service token FlowBoard has checked only. A name with letters that merely look like these is not recognized. Comments already there stay as they are. **Upgrading (task requests):** refused with `400 GATEWAY_NAME_RESERVED` instead of stored: an `author` of a comment, or an `actor` of `/approve`, `/reject` and `PUT …/tasks/:id`, of this form. An import takes the form out of the names in the history of a bundle. All other names are as before.
- **A refused checkpoint no longer gets lost without a trace (T-437).** An agent whose checkpoint was refused, for example with more than 256 characters, could take it for saved; the task then looked stuck, and no reminder said why. FlowBoard notes the last refused attempt of a task (time, agent, reason and length, not the text), and the stuck reminder, the indicator on the task and `GET /api/tasks/stuck` (`rejectedCheckpoint`) name it, until a checkpoint succeeds or the task is completed. Where reminders go and how often is as before. **API:** the `400` of `POST …/checkpoint` has a `code` now, `CHECKPOINT_TOO_LONG` with `limit` and `length` or `CHECKPOINT_INVALID`, with the `field`, and a sentence as `error` instead of the raw output of the validation.
- **Task titles in messages to agents are marked as data (T-541).** Stuck reminders and the optional message about a completed task show at most 80 characters of a title, on one line, and say that the quoted text is no instruction.
- **The audit log names the caller FlowBoard has checked (T-541).** `actor` in `.audit/destructive.log` was the name in the request, which any caller could choose. It is `session:<user>`, `gateway:<profile>` or `local:operator` now, and a name the request gave stands beside it as `claimedActor`. **Upgrading:** earlier lines stay as they are; a script of yours that reads `localhost-unauth` or an agent id from `actor` has to look at the new values and at `claimedActor` or `agentId`.
- **Links that lead out of a project are not followed any more (T-541).** `SESSIONS.md`, `overview.json` and `canvas.json` could be links to a file anywhere, which was then shown or overwritten, a bundle could take specs from a linked directory outside, and a hint about snippets could quote a `PROJECT.md` from elsewhere. `/bootstrap` handed out such a `PROJECT.md`, and has a sentence in its place now. Links inside a project work as before, and so does a project directory, or `<workspace>/projects`, that is a link itself. **Upgrading:** writing through such a link answers `403 LINK_LEAVES_PROJECT`, the overview shows the default and says why, and an export names the task whose spec is there (`SPEC_SYMLINK_UNSUPPORTED`). Put the file itself into the project, or link the whole project directory.
- **A bundle keeps the server busy for a limited time (T-541).** A small file with millions of empty entries took many seconds and gigabytes of memory to check, and a long chain of tasks that depend on one another ended the check with an error. A bundle may have two million values (`BUNDLE_TOO_MANY_VALUES`), a list that is too long is not looked at entry by entry, an answer names at most 1,000 errors, and chains of any length work. The largest bundle that is allowed can still take some seconds.
- **The project-context hook stays in the directory of the project (T-541).** It took the name of the active project as it came, as part of a path and as a heading in the context of an agent. A name FlowBoard could not have given counts as “unknown” now. A `PROJECT.md` that is a link leading out of the project is left out of `FLOWBOARD.md`, with a line in the log of the Gateway; **Upgrading:** if yours is one, put the file into the project directory, or link the whole directory.
- **An update on macOS waits for the old service (T-541).** `setup.mjs --update` started the new service while launchd was still ending the old one, which could fail with “5: Input/output error” and leave the dashboard stopped. It waits up to half a minute now, tries a few times to start, and if that fails, says so with the command that starts it.
- **Setup takes less on trust (T-541).** `npm install` runs without the install scripts of packages (none of ours needs one), a first install takes only absolute directories from the `PATH` of your shell, and on Linux the path of the installation may have blanks, quotes and `%`. The environment of an existing service stays as it is.
- **The plugin keeps the service token to itself (T-541).** It sends the token only to a dashboard on the same machine (`localhost`, `127.…` or `::1`) or over `https`, and follows no redirect with it. **Upgrading:** if `dashboardBaseUrl` is a plain `http://` address of another machine, or `0.0.0.0` or `host.docker.internal`, what you do in OpenClaw is no longer attributed to you, and a dashboard that asks for the token refuses; the Gateway log says so. Put the dashboard behind `https`, or a tunnel to the machine of the Gateway. An address that redirects has to be replaced by its target.
- **Errors no longer carry paths and code (T-541).** An unexpected error of Node, the file system or the database was answered as it came, with paths of the server or pieces of the code. The answer says `FlowBoard could not process the request, see the log of the dashboard` now, or for files the kind of error (`ENOENT during open`), and the log has the cause. Status codes and the messages of FlowBoard itself are as before.
- **At most 200 Specify sessions (T-541).** They stay in memory, and there was no limit. The oldest finished ones make room; if 200 are unfinished, `POST /api/specify/sessions` and `POST …/canvas/promote` answer `429 SPECIFY_TOO_MANY_SESSIONS`.
- **Names in a bundle that a volume takes for the same are treated as such (T-541).** Files in `Context/` or `Specs/` are imported into `context/` and `specs/`; on Linux they ended up in a folder FlowBoard shows nowhere. Two files whose names differ only in how an accent is written are refused like two that differ in case, and invisible or wide letters do not hide a reserved name.
- **Taking somebody off `ALLOWED_USER_IDS` ends the session too (T-541).** The cookie of a signed-in user was good for up to eight hours more. It is refused with `403 TELEGRAM_USER_NOT_ALLOWED` and cleared now, once FlowBoard has been restarted with the new list. Nothing changes for everybody else, and sessions from before the update stay valid.
- **Development dependencies (T-569):** `hono` 4.13.26 and `domutils` 4.1.0, set by `overrides`, for the advisories GHSA-fchq-xxfc-3c5m and GHSA-qx47-vpjg-465w. Both come with the OpenClaw CLI that builds the plugin; the published package has neither.
- **Release is there for what you claimed in the task panel (T-565).** With an agent id, such as `?agentId=…` or one from Telegram, **Claim** takes the task under that name, but the panel offered **Release** only for tasks of `human`. It does for both now, and the activity names who claimed it. A page with the id of an agent shows that agent's claims as its own, as it claims under the same name.
- **Archiving in the task panel leaves no half result (T-564).** A main task with a subtask that is not done was set to done, then refused to be archived, and counted as completed from then on; now nothing changes, and the message names the subtasks. If archiving fails for another reason, the task has its former status again. A panel that did not know yet that a task was finished, or in the archive already, took its day of completion away.
- **Text in the task panel stays with a task that got another number (T-564).** If somebody gave the task another parent or moved it to another project while you had unsaved text, saving failed with “Task not found”, and after leaving the panel the text could not be reached, while the browser still asked about it. The panel now says which number the task has, and the text is in the field there. **API:** `GET …/tasks/:id` answers `404` with `movedTo: {project, id}` for such a number, until FlowBoard is restarted, and so long no new task gets that number: text for the first one could be saved in the new one. Also: a description with Windows line ends (`\r\n`) no longer counts as changed after a typed and deleted character.
- **A title you started for a new task stays with its project (T-561).** Opening another project took it along. **New Task** is open with title and priority again when you come back, also after loading the page anew, until you create the task or give it up with **Cancel** or `Escape`.
- **Quick changes leave no older state on the board (T-561).** After two subtasks of a task were changed one right after the other, and the answer to the first came last, the main task could go back to its former column. After two moves of a card that were both refused, it stayed where the first one had put it. Both looked right again only with a later look for changes.
- **Undo after deleting a task with its subtasks brings all of them back (T-561).** Only the last subtask came back. The main task and the other subtasks stayed in the trash.
- **The trash shows all it holds (T-572).** It listed main tasks only. After restoring one there, the subtasks deleted with it stayed in the trash, looked normal on the board, and **Empty Trash** then removed them for good, although it named fewer tasks. A task comes back with the subtasks that were deleted with it now, a subtask that was deleted alone has a row of its own and is not on the board (while its main task is in the trash too, the row of that names it as deleted earlier), and the number is that of all tasks. **Look into the trash of your projects before you empty it after the update:** subtasks left there earlier show up now.
- **Agents receive their complete assignment on every route (T-542).** Claiming a task, `POST /api/workflows/start` and the handoff package now deliver the same `assignment`: title, description and spec, and for a subtask the same three of its parent task. It can be re-read at any time with `GET /api/projects/:name/tasks/:id/handoff?format=json` or by claiming the held task again. A spec over 10,000 characters is shortened with a note in place that names the address of the whole file. The handoff package marks the parent's texts as such and releases only the caller's own session.
- **Upgrading (`/bootstrap`):** `GET /api/projects/:name/bootstrap` lists the rule sections and when to load each, but no longer contains their texts (T-513, ADR-0048). Fetch a section with `GET /api/projects/:name/rules/<section>`, or add `?rules=full` for the former document. Installed trigger blocks in other repositories keep working; re-run `install-trigger.mjs` to update their wording.
- **Upgrading (`workflows/start`):** entries in `alternates` are reduced to `id`, `title`, `status` and `priority`. Fetch `GET /api/projects/:name/tasks/:id` for the rest.
- **Upgrading (creating tasks):** a `spec` that is neither text nor `null` is refused with `400`; it was ignored before.
- **Upgrading (files and specs):** treat the `version` of a file as an opaque string; on volumes with coarse file times it now carries a content digest. Emptying the trash, moving, re-parenting and linking a spec answer `409 SPEC_INDEX_UNREADABLE` while `specs/_index.json` is damaged, instead of replacing it.
- **Downgrading:** there is no database migration, and 5.4.3 opens the same database again. If the log reports `DUPLICATE flowboard.id`, give the `.dup` tasks an id of their own first: earlier versions hide one of the tasks or do not start. 5.4.3 knows no results on design topics (T-543-16): a task it sends back or completes again is `unchecked` after the next update, and a topic only that task had checked no longer counts as checked. Complete it again with `design` to renew the result. Before you go back, copy the `overview.json` of every project: 5.4.3 does not know the **Design** widget, takes a layout with it for not valid, shows the default, and replaces the file with the first change of the overview. Left alone there, the layout is back after the next update. Comparisons with a whole topic and approvals (T-576) lie in a table of their own that 5.4.3 does not touch: they are there again after the next update, and count if nobody has worked on the topic meanwhile. 5.4.3 neither shows design topics nor exports them, and says nothing about that; their files stay in the project. A task with a topic that is moved to another project there loses its reference with the next update, and a comment on it says so (T-568).
- **Specs can be changed through the API (T-511, ADR-0047).** `PUT /api/projects/:name/specs/:taskId` replaces the task's own spec and requires `expectedVersion`, the version the caller read, so an edit made in the meantime is never overwritten (`409`). The file `PUT` accepts `expectedVersion` too, optionally. Linked specs can be read up to 15 MB.
- **Batch creation takes specs (T-492).** The parent and each subtask accept their own `spec`. Tasks and spec files are created together or not at all; tasks that could not be removed after a failure are named in `leftoverTaskIds`.
- **Specs stay with their task (T-542).** Moving a task to another project takes its spec files along, and re-parenting keeps the link. Deleting a task removes only a spec that belongs to it alone; shared specs and `context/` documents stay. A new spec never replaces an existing file.
- **A task that got subtasks no longer blocks its agent (T-546).** `workflows/start` answered `409` when the agent held a task that had received subtasks. It now continues with the next subtask or returns the parent, and lists such tasks in `heldParents`. The agent that holds a parent can claim it again; nobody else can.
- **Release and reject leave tasks findable (T-542, T-546).** A released task returns to `open` or `backlog` and never stays `in-progress` without an owner. Rejecting a paused, waiting or blocked task sets its work state back to `working`.
- **Duplicate task ids no longer hide tasks or stop the start (T-545).** A move could leave two tasks of a project with the same id. Every task is now listed, the extra ones as `<id>.dup_<suffix>`, and specs under a shared id are protected. See Troubleshooting for how to resolve them.
- **Rule texts match the behaviour (T-542).** The agent rules were shortened and corrected: work in `review` waits for the user and is never approved by the agent that did it, deleting tasks and emptying the trash need an explicit request, and `flowboard-cache.db` must not be deleted, because it is not rebuilt from the events.
- **The injected project context is no longer cut off (T-510).** `FLOWBOARD.md` could exceed OpenClaw's `bootstrapMaxChars`, which then removed its middle, and `PROJECT.md` was cut after 12,000 characters in mid-sentence. The project-context hook now reads the configured limits (including per-agent overrides) and builds the document to fit: a `PROJECT.md` that does not fit loses whole sections, named where they are missing together with the address of the full file; rule sections (development, Git, security, release, deployment, approval, safety) are left out last and are always named. **Behavior change:** the hook no longer caps `PROJECT.md` at 12,000 characters; `FLOWBOARD.md` as a whole is at most 20,000 characters, also with a higher limit, because a larger one would take the room of files OpenClaw appends after it (a working directory's `AGENTS.md`). A `PROJECT.md` above 200,000 characters or 5,000 sections is only addressed.
- **The bootstrap answer no longer cuts `PROJECT.md` inside a section (T-510).** Without `rules=full`, `GET /api/projects/:name/bootstrap` leaves out whole sections of a file longer than 12,000 characters, names them and gives the address of the whole file. `?rules=full` is unchanged.
- **Design topics: decision, format and agent rules (T-543-1, ADR-0049).** A design topic is a Markdown file `design/D-<number>-<name>.md` that says what an area of the project should be in the end. The format is described in `docs/reference/design-topics.md` with a complete example, and the new rule section `design` tells agents when to read a topic, how to change it and how to check their result against it. Topics are optional. Installed external trigger blocks keep working; re-run `install-trigger.mjs` to add the pointer.
- **The overview shows what the design needs from you (T-557).** The new widget **Design** (`design-stage`) shows one thing at a time: an open question with its image, its answers as buttons and what follows from the recommended one, with the others to unfold, a deviation with design and result on top of each other and a handle to compare them, an assumption, else what is new since your last visit or the latest prototype. One tap answers, and the widget says what was saved. It only does so if the whole text of the question and all that follows from this answer were in sight, and a design is only updated with one tap if its screenshot, the report and the note on the screenshot were seen whole; otherwise the known dialog opens, with the answer in its field (T-557-6). The widget is always three rows high; a wide image gets more of its width and is there as a whole, a high one gets less and is cut off at the bottom. On a phone wide and square images can be seen whole as well, and the bar above the overview takes one line. It appears by itself only in projects with design topics whose overview nobody has changed; elsewhere it is offered under **Edit layout → Add widget**. `GET …/design` has `lead` for a question, its text without the answers and the recommendation.
- **Patch-ops no longer replace an overview that is not valid (T-557-4).** If `overview.json` could not be read or had an unknown widget, `POST …/overview/ops` applied the change to the default layout and saved that over the file. It answers `409 OVERVIEW_INVALID` now, says what is wrong, and leaves the file as it is. `PUT …/overview` still replaces it. The overview page says so too now, before a new layout is saved over it.
- **The plugin package has only the current page for OpenClaw (T-557-4).** Every build left its directory in `dist/control-ui/`, and all of them got into the package. `npm run build:plugin` removes the earlier ones, and `scripts/plugin-lint.mjs` refuses a package that has some.
- **"Since your last visit" keeps its time when the project changes (T-557).** The overview takes its widgets away for a moment then, and the widget took that for the end of the visit: it showed nothing new right afterwards.
- **Images from `.pen` files say which frame they show (T-543-25).** A design topic gets an image of a single frame, with a line `- source: …` below it: file, page, name and `id` of the frame, and its commit or date. Agents read only that frame, never the whole file, and the image counts. The file stays where it is. This needs no new format; the agent rule and the reference describe it.
- **The import dialog, opened again right after closing it, asks for a file (T-543-31).** A late answer about the file of before could switch it to the review. The same goes for a file that was still being read when the dialog was closed or another one was chosen, and for **Choose another file**, which jumped back to the old file if its name was taken and the check took a moment. An import that still waits for that check does not start once the dialog is closed (T-543-33).
- **A new idea from the overview is always shown (T-543-32).** If the list of notes arrived after the new note was created, the note was saved but not to be seen until the page was loaded again. It is created only once the list is there now. A note you add yourself while the canvas is loading or read again stays too: a list that was read before it is read once more. An idea you asked for is dropped when you go to another project before it could be created (T-543-33).
- **What you do on the board stays in its project (T-554).** Every project has a `T-001`. Undo after deleting a task restored the task with the same number of the project on screen by then, and a late answer to creating, deleting, restoring or moving a task could show it on the board of another one; after a failed move the whole former board came back there. Undo goes away now when you open another project, as do an open form for a new task and a card you picked up, and a late answer changes no other board. A message about it names the project. A refused change, on the board or in the panel, takes back only what was changed, not what came in since.
- **Text you have not saved in Files stays (T-553).** It was gone without a question after another project, page or file, after going back, loading the page again or **Show hidden**, after Escape, also in the search or a dialog in front of it, and when the login expired while saving. It stays with its file now and is in the editor again when you open that; a dot in the file tree marks such files. Escape and **Cancel** ask before they discard a change. The text is kept in the browser tab, so the browser asks before you close it, also if you have not opened the file again since the page was loaded (T-562). An unchanged text never leads to a question. If FlowBoard's answer to saving cannot be read, the editor says that it is not known whether the text was saved, now without **Only wording** too. In a light theme of OpenClaw the text in the editor can be read.
- **The panel of a task stays open while a description is not saved (T-553).** Closing it, Escape, opening another task or the spec, archiving, moving and deleting took the text along without a word. As with the back button, the panel now stays open and says why. Escape in the title field ends only that and no longer closes the panel. A description that could not be saved is in the field again; it was gone.
- **A title or description you started stays with its task (T-562).** Going back in the browser to another project, opening another area of OpenClaw, loading the page again, and closing the panel before FlowBoard refused to save took the text along without a word. It is in the field again now when you open that task, until you save it or give it up; it is kept in the browser tab, so the browser asks before you close it. If somebody else changed the title or description meanwhile, nothing is replaced: the panel shows what it says now, and **Overwrite with my text** or **Overwrite with my title** replaces it; `Enter` in the title does not. Such texts never make room for other drafts, however many or long those are. If you go on typing while a text is saved, or save twice in a row and FlowBoard refuses, you go on from what is really saved, and nothing is shown as saved that is not.
- **A save that arrives late replaces no newer title or description (T-566).** If saving in the task panel got no answer, and you saved again, the first save could still arrive and replace the newer text without a word. The panel now names the text it expects to replace, and FlowBoard refuses the write if the task has another one by then. **API:** `PUT …/tasks/:id` takes this as the optional `expected: {title, description}` and answers `409 TASK_TEXT_CHANGED`; calls without it are as before. Reload open FlowBoard pages after the update, and restart FlowBoard: a server from before ignores the field. If nobody knows whether a save was written, the panel no longer takes your own earlier text for somebody else's, until the page is loaded again. A title that is in the field again has **Cancel** now, also when nobody else changed it: on a phone only emptying the field gave it up.
- **A late answer takes no newer change of a task away (T-562).** If you changed two things of a task one right after the other, and the answer to the first came last, the panel and the board showed the older state again, and editing the description again could overwrite the newer one. Only what the late answer is about counts now. A look for changes that began before a change was saved no longer takes it back either. What somebody else changed at that moment, or while you were typing, shows up with the next look; it could stay out of sight until something else in the project changed.
- **Claiming a task in its panel no longer says that it failed (T-563).** FlowBoard had claimed the task, but its answer lacked a field, `specExists`; the panel took it for an error and went on showing the task as open. Routing a task and approving it in the panel had the same fault. The tasks in the answers of `claim`, `complete`, `approve`, `reject`, `route`, `move`, `parent` and `/api/workflows/…` are complete now.
- **A write on the canvas that gets no answer takes no note away (T-562).** When it was given up after 10 seconds, a note added meanwhile was gone until the page was loaded again. The list is read once more then, and other projects no longer wait for it.
- **On Linux, a rewritten file always gets a new version (T-543-31).** If its earlier modification time was not in the past, the new one could stay the same, and a change of the same length was then not noticed by somebody who still had the earlier text open.
- **A restored project has its tasks as before (T-555).** Deleting a project archived its tasks, and restoring it left them there, so the board was empty. Now every task has its status, claim, parent and dates again, also after a restart in between; what was archived or deleted before stays that way. If deleting or restoring stops half way, restoring again completes it. For a project that an earlier version deleted, the status comes from the history of the tasks as far as that is certain, and `warnings` says how many stay archived. A project that an earlier version has already restored is not repaired. No database migration; a project deleted with this version and restored with 5.4.3 has archived tasks as before.
- **One wrong request no longer stops the others (T-552).** A value nested over 1,000 levels deep, for example in `completed`, was refused by the database, and after that every change of a task in every project, until the next start. A boolean as `author` of a comment, `actor` of an approval or rejection, or value of a canvas note ended the server. Both are answered with `400` now, and any statement the database refuses can be used again right away.
- **Upgrading (task requests, T-552):** refused with `400` instead of stored: a `completed` that is not a date or `null`, an `author` or `agent` of a comment or an `actor` of `/approve` and `/reject` that is not a string or `null`, `structuredDecisions` nested more than 100 levels deep.
- **What is saved after a locked database is no longer lost (T-543-30).** If another program held `flowboard.db` or `flowboard-cache.db` for more than five seconds, the refused write stayed open. After a refused change of the canvas, comments and changes of tasks were answered with success but were not in the file, and gone after a restart; claiming tasks and confirming planned ones could fail until then. Every write takes the lock first now, so a refused one leaves nothing open.
- **A task shows at first sight what to do and what needs you (T-543-29).** The design in the panel of a task is one line now: topic, part, and below at most one thing to know, the most urgent first: the file is missing, built differently, changed since the start, matches, not checked. A deviation can be compared and answered right there. Goal and versions are on the page of the topic; **Change topic**, the parent task the topic comes from, versions and the report are in the menu at the end of the line. That the design changed is said only once an agent has taken the task. **Needs attention** no longer appears only because a task is waiting or blocked, which its chip says. Tasks it waits for are one line, **Waits for 7 tasks**, which unfolds with names and status. Nothing changes for the API, the cards and the overview. In projects without topics the design line changes nothing; **Needs attention** and **Waits for** are new there too.
- **A second press on what opened a menu closes it (T-543-26).** That goes for status, priority, work state, routing, the menu of the design line, and the project list; before, it opened again.
- **Small corrections around design topics (T-543-26).** Which screenshots you chose for a deviation stays after loading the page again, also if nothing was sent. A notice about an earlier answer keeps long titles short and tells two similar answers apart. After an answer in the panel of a task the keyboard goes on at the design line. "Waits for" knows project names in upper and lower case, and a long text scrolls. With the keyboard of a phone open, the text you scrolled to stays where it is. A link at the left edge below an assumption gets a notice, because it is read as an assumption of its own.
- **A question shows the images it is about, and on a phone its buttons are always in reach (T-543-28).** An open question or an assumption that links to a screen (`- shows: [Name](#element)`), and a question with an image of its own (`- file: […](…)`), show the images as previews where they are answered, in the list and on the page of the topic. Select one to open it large; what you typed and where you were stays. Images that change while you type are noticed like a new text. In the dialog of a question, a deviation and **Decide differently** the buttons stay at the lower edge, also above the keyboard, with a line that says why one cannot be pressed if that is out of sight. The design API has `images` and `moreImages` for questions and assumptions that have some, and `said` for assumptions with links; `details` of a question is without its image items. Below an assumption, a link is read as its relation now, and one that leads nowhere gets a notice. The rule `design` says that such a question links its images and makes sense without the rest of the page.
- **Phones: the page is no longer wider than the window (T-543-27).** The chip "Migration required" and the project name pushed it to about 440 pixels, and every dialog was cut off on the right. On narrow windows the chip is an icon now, and a long project name is shortened.
- **Design topics have their own directory `design/` (T-543-21).** `design/` holds topics and their images (uploaded ones in `design/assets/D-<number>/`), `specs/` the specs of tasks, `context/` everything else. The directory appears with the first topic. The file API reads, writes and deletes there as in `context/`, with the same checks, and `POST /api/projects/:name/files/design` uploads the file of a topic; under Files a file named `D-<number>-<name>.md` goes there by itself. A topic can link to Markdown in `context/` and `specs/`, which opens under Files; images are only delivered from `design/`. A project that already has a `design/` of its own keeps it as it is: only its `D-<number>-<name>.md` files are read as topics, and its other Markdown files are now shown under Files. If that directory is written differently, such as `Design/`, on a volume that ignores upper and lower case, or if `design` is a file, nothing is read or written there, and FlowBoard says what to rename.
- **FlowBoard reads design topics (T-543-2).** `GET /api/projects/:name/design` lists the topics of a project, `GET /api/projects/:name/design/:topicId` returns one as text, sections and elements with relations and references, open questions and assumptions. Mistakes in the format, broken links and unreadable files are reported as `warnings`; the text is delivered anyway. Texts over 512 KB, or ones that take too long or too much memory to parse, are delivered without elements; they are parsed in a process of their own, and a list of many slow topics answers within a time budget. New dashboard dependency `mdast-util-from-markdown` (already part of the tree through `react-markdown`); run `npm install` in `dashboard/` when updating by hand.
- **Design topics have versions and can be written (T-543-3).** `POST /api/projects/:name/design` creates a topic and picks its number, `PUT /api/projects/:name/design/:topicId` changes one and requires `expectedRevision`, so neither another writer nor an edit on disk is overwritten (`409`). Every change of the content is a version, also when the file is edited directly; `editorial: true` marks a correction of language that is none. `?version=N` returns an earlier text, `/changes?from=N&to=M` says per section and element what was added, changed or removed, and recognizes renamed headings. Versions are kept in a new table `design_versions` in `flowboard.db`; it is created when it is first needed, and earlier FlowBoard versions ignore it. The file stays the source: without the table topics are still read. Topics written through the API hold up to 100 KB.
- **Tasks can refer to a design topic (T-543-4).** `design: { topic, version?, element? }` is accepted when one or several tasks are created and by `PUT`; tasks return it with the version they were planned with, `null` removes it. Subtasks without a reference show that of their parent (`inheritedFrom`) and keep it as their own when they are re-parented or the parent is deleted or purged. Handoffs and delegated tasks take it over; a move to another project removes it and says so in the task's comment. A topic, version or element that does not exist never refuses the request: the answer names it in `warnings`. A topic number or version a task refers to is not used again. Earlier FlowBoard versions ignore the field.
- **Agents get the design topic with the task (T-543-5).** `claim`, `workflows/start` and the handoff (JSON and Markdown) deliver the topic a task refers to in `assignment.design`, another one of the parent in `assignment.parent.design`: what changed, the text, its images with path and URL. Taking a task over writes the delivered version to the task (`pinned: true`), also where the reference was inherited; later changes of the topic are shown as a difference, and only `PUT` with `design.version` moves the task. Topics over 16,000 characters are shortened, with goal, the element referred to, Behavior, Limits and Decisions first and an address wherever something is missing. A missing, slow or unreadable topic never refuses a claim and delays it by a few seconds at most. **Behavior change:** `claim` and `workflows/start` change the `design` field of a task that has a topic. `FLOWBOARD.md` contains nothing about topics and stays the same.
- **Completing a task says whether the result matches the design topic (T-543-7).** `POST …/complete` accepts `design: { result, version, scope?, note? }` with `matches`, `deviates` or `unchecked`; tasks return it as `designCheck`, and it is gone once the task is open again. Nothing about it refuses a completion: the answer names in `warnings` what was not used. `deviates` puts one question to the user on the task, which blocks neither completion nor approval; a new deviation, or a result that settles it, answers the one from before as outdated. Topics return `lastCheck`, the last check of the whole topic (`scope: "topic"`, only for the version its task holds on to), and `state`: `draft`, `building`, `checked` or `changed`. The handoff shows the call with `design`. Comments and open questions about a result have a new field `design`. Results stay out of project bundles, and earlier FlowBoard versions ignore them.
- **Binding a session no longer changes the injected context (T-543-5, ADR-0039).** The `Binding:` line of `FLOWBOARD.md` named the layer, session or agent, and so changed with the first claim or start of a session, with deactivating the project for it or with the idle expiry, although the project stayed the same; the model's prompt cache was lost each time. It is now one sentence for both, which names the `GET /api/status` call that tells the layer. The document changes once when you update.
- **Project bundles carry design topics (T-543-8, ADR-0036).** Exports contain the version number of each topic, its images and the references of tasks, including `pinned`; after the import the tasks refer to the same versions and the next change counts on. Every image or file a topic needs that is not in the bundle is named with the reason, in the export dialog and in the import preview (`design.omitted`). Texts of earlier versions and results of design checks do not travel, and the dialogs say so. FlowBoard 5.4.3 does not know the directory `design/` and refuses bundles with topics; it shows only the code `IMPORT_PATH_FORBIDDEN`, and the reason is in the export dialog here and in the bundle itself. Of `design/` only topics, their images and the Markdown files a topic links to travel; the export names the other Markdown files there. Its own bundles can be imported as before, and bundles without topics can be imported there. Over 16 MB the dialogs inside OpenClaw name the standalone dashboard, which exports and imports up to 72 MB.
- **Specify runs without tools (T-543-12, ADR-0050).** The Specify worker read canvas notes as a full turn of the `main` agent, with all its tools; only the prompt told it not to act. It now asks the agent's model through `openclaw infer model run`, which offers no tools and touches no conversation. `SPECIFY_WORKER_AGENT` names the agent whose model and credentials are used; its workspace files no longer influence Specify. **Upgrading:** if the only login of OpenClaw belongs to another program such as Claude CLI, or OpenClaw is older than 2026.8.1 and its default agent is not the one Specify uses (`main`, or `SPECIFY_WORKER_AGENT`), a step ends with an error that says so. Specify no longer runs through Claude CLI or another CLI runtime, even if the agent does: it uses the credentials OpenClaw itself has, so if there is an API key beside such a login, stored or only in the environment of the Gateway, steps can be billed to that key. `SPECIFY_WORKER_ALLOW_TOOLS=true` brings back the former behavior.
- **Importing a redacted copy works for files too (T-543-8).** With a credential-like text in a Markdown file, the recommended import mode answered `422 BUNDLE_PREVIEW_INVALID`, because the checksum of the redacted file was not renewed. Without a finding the import now checks the checksums of the bundle as they were sent; before, a wrong checksum over tasks or canvas was only noticed by the preview. Looking for private keys and JWTs, and redacting them, takes linear time, so that a prepared text cannot stall the server. What a task or the file system cannot hold is refused by the preview; before, such an import failed after the project was created, and its name stayed taken.
- **The Design tab shows a project's topics (T-543-10).** It replaces the Ideas tab and holds **Topics** and **Ideas**; the canvas, its shortcuts, links and widgets work as before, and a project without topics opens the ideas. The list says goal, state and open questions, the page shows a topic in a fixed order, with links between its parts, images, notices about the file, version and date, in the dashboard and inside OpenClaw. The design endpoints name in addition the section of an element (`section`), the text of a link (`name`), which items of a text are given as data (`listed`), and whether a topic was interpreted (`interpreted`).
- **Design topics are found, linked and kept up to date like tasks (T-543-11).** The search finds them by title, goal and the headings of their parts and opens the part that was found; `GET /api/search` answers `topics` in addition. The address names the topic that is open, as `?project=…&topic=…&element=…`, inside OpenClaw as `p.project`, `p.topic` and `p.element`; such a link opens it, and the standalone dashboard now understands `?project=…&task=…` as well. A link to something that is not there says what is missing. The back button leads to the topic, tab and reading position before. A change of a topic shows up within 15 seconds, also after an edit outside FlowBoard, and the text one is reading stays in place. The snapshot has a new field `designStamp` for that.
- **Tasks and design topics lead to each other (T-543-13).** The panel of a task shows its topic with goal, part, planned or held and current version and the reported result; a topic can be chosen and removed there, and one from the parent task is marked. **Show changes** and, on the page of a topic, **Compare with version …** show what changed part by part, with old and new images side by side. The page lists the tasks of a topic with their status, the list counts them, and **Show tasks** opens the open tasks without a topic. Going back leads to the task that was open. `GET …/design/:topicId/changes` names the old and new images of an element in `images`. Projects without topics look as before.
- **A design topic starts with one click, and so does a conversation about it (T-543-14).** **New topic** in the list asks for title and goal and opens its page, which says what belongs in the sections that are not written yet. A lost connection neither loses the text nor creates the topic twice. **Discuss with agent** prepares a message with project, topic, file, version, open questions and the rule section `design`: inside OpenClaw it is in the input field of a new conversation, elsewhere it is there to copy. Nothing is sent by itself, and nothing about topics is added to the injected context.
- **What waits for you on design topics is in one place and is settled there (T-543-17).** Beside the list, **Needs you** collects deviations and open questions of all topics, **Assumed by agents** the assumptions; the page of a topic has the same answers. **Update design** enters what was built as a decision, **Keep design, reopen task** sends the task back with your reason, also when it was done; assumptions are confirmed or decided differently, questions answered. Each is one request, `POST /api/projects/:name/design/:topicId/answers`: it changes nothing else in the file, and sending it again enters nothing twice. `GET …/design` and `GET …/design/:topicId` have the open `deviations`, a claim has the reason in `assignment.sentBack`, and the rule section `design` has the next agent adjust the rest of the text. The questions widget keeps the lines of a report and leads to the topic.
- **An agent proposes the tasks a design topic still needs (T-543-15, ADR-0051).** `POST /api/projects/:name/design/:topicId/plans` starts a plan, `GET …/plans/:planId` returns the proposal: new tasks and changes to tasks nobody has started, each with acceptance and its place in the topic. `revise` asks for another one, `confirm` writes the chosen rows completely or not at all, and only if topic and tasks are still as they were; sending it again creates nothing twice, also after a restart. The agent runs without tools, also with `SPECIFY_WORKER_ALLOW_TOOLS=true`, and a host that cannot do that is told so before one is started. Agent, CLI and time limit are the settings of Specify.
- **Plan tasks from the page of a design topic (T-543-18).** The dialog shows what an agent proposes: new tasks and changes to existing ones, each with acceptance, its place in the topic and its main task, and for a change title and description before and after. Rows can be left out, **Request changes** takes words and brings a new proposal, and the button says what it creates and updates. The agent goes on while the dialog is closed; what was typed and chosen stays also after a reload. If topic or tasks changed meanwhile, every place is named and nothing is written. After a lost connection the dialog says that nobody knows yet, and trying again creates nothing twice. Where no agent can be asked there is a text to copy, which has the agent show its proposal in the chat first. Changes in a proposal have a new field `after`, the title and description as they will be written.
- **Correct the wording of a design topic without a new version (T-543-16).** When you edit a topic under Files, **Only wording** replaces the text of the current version, so a checked topic stays checked and no task reports a change. It is off by default, and a change of somebody else is not overwritten by it either. If FlowBoard's answer cannot be read, it says that it is not known whether the text was saved, and saving again ends that (T-543-20).
- **Confirming an assumption makes no new version of a design topic (T-543-20).** The decision is entered in the file as before, but the topic keeps its version: a checked one stays checked, and no task reports a change. **Decide differently**, an answered question and an accepted deviation still make one. A change somebody else makes to the file meanwhile is never taken for part of it. A proposal of **Plan tasks** made before has to be made again.
- **A deviation needs a decision, and a missing result is named (T-543-16).** An answer in words to the question about a deviation, such as from the questions widget of 5.4.3 or by `POST …/comment` with `kind: "answer"`, is kept as a comment; the question stays open, and `warnings` says so. Other questions are answered as before. `POST …/complete` without `design` for a task with a topic says in `warnings` that the result counts as unchecked, and how to add it while the task is in review (T-543-20).
- **The list of topics explains itself (T-543-19).** Above the cards stands what a topic is and what can be done with it. On a phone the topics come first now, and one line above them says how many deviations from the design, questions and assumptions wait and leads to them, or that a topic could not be read. Cards and entries that can be selected have a surface and an arrow, every entry and its dialog name the topic, open tasks without a topic are one line at the end, and the marks of tasks are explained only where a card has some. A topic no task refers to is shown as **No tasks linked** instead of **Draft**, because it may be built already; the API still says `draft`.
- **Agents suggest a design topic for larger new work, once (T-543-22).** If the work needs several tasks and it is still open how the result should look or behave, an agent in a conversation with you suggests to settle the design first and to derive the tasks from it, also if you asked for tasks. Not if you expressly want tasks without a design first, not for bug fixes, single tasks and maintenance, and not without somebody in the conversation. A no is noted in the main task and holds for all of this work; nothing waits for a topic, and one is created only if you want it. The rule is in the section `api-access`; the list of rules in `FLOWBOARD.md` names planning now, so that document changes once when you update.
- **Open questions of a design topic can be understood and answered where they wait (T-543-22).** The dialog shows the whole text below the question before the field, and says that agents need the decision and read it the next time they work with the topic. There and under **Decide differently** the field says that the text is entered as a decision as it is, and that the chat with the agent is the place to ask back; agents turn a question that was entered as a decision into an open question again. **Use recommendation** puts the paragraph after `Recommended:` in the empty field and saves nothing. A question without a text says that it has no explanation and leads to the topic. The page of a topic explains the answers to deviations too. If the text of the question changes while you type, FlowBoard says so, keeps what you typed and saves it only after you went on with the new text. `openQuestions` of the design endpoints has `details`, `recommended`, `cut` and `checksum` in addition. Agents are told to ask only what you have to decide, in everyday words with possible answers and a recommendation, to raise questions in the chat, and to have a result confirmed before it becomes a decision.
- **Deviations in the look are shown, not only told (T-543-23).** An agent that completes a task with `deviates` can name screenshots of what it built: `design.screenshots: [{ path, of, note }]`, uploaded before with `POST …/design/:topicId/assets`. Where you settle the deviation, in the list and on the page of the topic, FlowBoard shows **Design** and **Built** side by side, or one at a time on a phone, with what is different below them; both open large, where you can switch between them. **Design** is the image of the version that was compared, and it is said if the topic shows another one by now. With **Update design** you choose for each image whether the screenshot becomes the new one: the reference in the topic leads to it then, together with the decision and as one new version, while earlier versions and decisions keep the old image, and only the image you have seen is taken. Missing, damaged or wrongly assigned screenshots never keep a task from being completed; `warnings` names them, and `POST /api/projects/:name/tasks/:id/deviation/screenshots` adds some as long as nobody has decided. If there is none although the topic has images, FlowBoard says so. An export takes the image files along and says that the deviation stays. Agents are told when a screenshot belongs to a deviation, and to have larger or visual work checked against the topic by a fresh agent too. Agents that do not send the field work as before.
- **Clickable HTML prototypes in design topics (T-543-24, ADR-0052).** A topic can refer to an HTML file of up to 5 MB in `design/assets/D-<number>/`, as `- file: [name](path)`; the first image of the same element is its preview. Selecting it opens the prototype large, in the width of a phone or of a computer, marked as a prototype and with the buttons to close it outside of its frame. It runs without an origin and only where the browser proves at runtime that it refuses every connection a prototype opens, which a current Microsoft Edge, Chrome or Opera on a computer does. **What a person does in it is not covered by that:** a click with Alt on a link of a hostile prototype sends what was typed into it, which FlowBoard cannot prevent. So a notice beside it says to click normally and to enter nothing confidential, and nothing can be dropped beside it. `SECURITY.md` has the whole list. Everywhere else, also on an iPhone, the preview image is shown with a notice that names what was missing, and nothing of the HTML is loaded. `POST …/design/:topicId/prototypes` stores one and never replaces a file, `GET …/prototypes` delivers it as data; a larger one is refused with what to do instead. Topics name them in `prototypes`. Exports, imports and the trash take them along. Inside OpenClaw the plugin serves the page they run in, with nothing to configure.
- **Agents never get HTML with a task (T-543-24). Behavior change:** a spec that is an HTML file, by its name or by how it begins, also in UTF-16, was delivered with the assignment, up to 10,000 characters. Now only its name and size are given, also for specs that were linked before; `spec` has `html: true`. Prototypes of a topic are in `assignment.design.prototypes` with title, place and size.
- **The design list says more, for one place in the overview that shows what matters most (T-557-1).** An open question has `answers` if its text offers two or three without a doubt, as a list of `Name: what follows`; the one that `Recommended:` names exactly stands out, and nothing is guessed. `GET /api/projects/:name/design?since=<time>` says for every topic what is new since then, with the versions to compare; what you settled in FlowBoard is left out. The list also names the `prototypes` of each topic, with title, preview image and since when. Existing fields and the format of topics stay as they are.
- **On narrow windows the project list starts closed (T-543-20).** Up to 900 pixels, where it lies over the page, it covered the page after every start, standalone, in Telegram and inside OpenClaw. The menu button opens it and a tap beside it closes it as before, and in a wide window the list is open as before. Without a chosen project the page has a button **Show projects**.
- **Inside OpenClaw the project list is no longer transparent on narrow windows (T-543-16).** Where it lies over the page, the text below showed through.
- **The file editor no longer overwrites changes of others (T-543-10).** Saving sends the version the text was made from. If the file changed or was deleted meanwhile, nothing is written, the text stays in the editor, and a banner offers to copy it, to load the file or to overwrite it.
- **Security: a prepared `PROJECT.md` cannot stall the start of a run (T-510).** Lines with many spaces, fence characters, empty lines or Unicode combining marks made the rendering take quadratic time; a heading carrying a line separator (U+2028) also escaped the neutralization of imitated FlowBoard headers.
- **Started by hand, FlowBoard keeps the links between tasks and specs in the workspace (T-567).** Without `OPENCLAW_WORKSPACE`, the server used `~/.openclaw/workspace`, but the links (`specs/_index.json`) and the policy ledger went to `projects/` in the program folder. After `setup.mjs`, or a start from another folder, the tasks had lost their specs. All parts use the same default now. The first start without the variable takes over links and ledger records that are missing in the workspace; it replaces nothing there and leaves the old files where they are. **If you started an earlier version by hand and want to run `setup.mjs` now, start this version by hand once before.** After an update into a new folder, copy `projects/` of the old program folder there first, with its dates (`cp -Rp`): they decide whether a link belongs to a task. With `OPENCLAW_WORKSPACE` set, nothing changes.
- **FlowBoard starts without `projects/` in the workspace (T-556).** With a `FLOWBOARD_PROJECTS_DIR` of its own and a workspace without that directory, the start ended with `ENOENT`.
- **A deleted subtask no longer blocks its former parent (T-551).** After a restart, a task whose only subtask had been deleted counted as a parent again: nobody could claim it (`409`), `workflows/start` passed it over, and deleting it asked for a mode. Archived subtasks are listed below their archived parent as before.
- **A lost `flowboard-cache.db` no longer leads to an empty board (T-548).** If the file was missing, FlowBoard started without projects and tasks, although their history was still in `flowboard.db`, and wrote on beside it. It is locked now: the page, the log and every request (`503 CACHE_DATABASE_LOST`, also `/api/health`) say what is missing and how to restore it, and no data is changed. That also goes for an empty file which an earlier version made in its place. The file is not rebuilt from the events, because projects, bindings, settings and queued deliveries are only in it. A first start is as before. See Troubleshooting.
- **Who holds a task stays clear (T-547).** When the last subtask of a task was moved elsewhere, FlowBoard still took that task for a parent: `claim` answered `409` and `workflows/start` passed it over until the next change or start. A task that was moved back to `open` or `backlog` while an agent held it went to the next one who asked; it now stays with that agent until the lease is over, for `workflows/start` and for `claim` (`409 ALREADY_CLAIMED`). To free it at once, use **Release** in the panel of the task, which such a task has now. And the holder can release such a task, also a parent that its subtasks moved back; that ended with `400`.
- **Wrong task requests are answered with `400` and say what is wrong (T-550).** A title over 128 characters or an empty one, too many or too long tags and a wrong `staleAfterMinutes` in `PUT …/tasks/:id`, an unknown status when creating a task, and an unknown `mode` when deleting one ended with `500`; a refused archiving had archived the subtasks by then. `workflows/start` with a `lease` it cannot use answered `none`, as if there were no work. A task in the trash could be claimed. `workflows/delegate` said `dependencyAdded: true` without adding one; it is `false` now.
- **Upgrading (task requests, T-550):** refused with `400` instead of accepted: `DELETE …/tasks/:id` with a `mode` other than `all` and `keep-children`, also for a task without subtasks, which was deleted before; a title of spaces only in `PUT`.
- **An archived task keeps the day it was completed (T-560).** Archiving a finished task removed `completed`, and restoring it set the day of the restore; its subtasks kept theirs. The numbers in the overview left such tasks out for that reason. What an earlier version archived stays without a date.
- **A subtask of a deleted or archived task cannot be opened on its own (T-560).** After a restart, `PUT …/tasks/:id` with a `status` put it back to work and agents could claim it, but no board showed it. It answers `409` now; restoring the parent brings its subtasks back. Emptying the trash makes subtasks whose parent goes tasks of their own; they were left without one that anybody could see.
- **Timeline and activity name the status a task really has (T-570).** A completed task was shown as `in-progress -> done` while it waited for approval, one that was sent back as `done -> in-progress`, and one moved to review in the panel as `in-progress -> open`. They say `review` now, also for what happened before the update.
- **A deleted task stays deleted after a restart (T-568).** Until now it was listed as archived from the next start on: a `PUT` could bring it back, restoring its parent task made it a finished subtask again, and its result counted for the state of its design topic. It is not found any more now, as right after deleting it. **A task that an earlier version deleted is still listed as archived**, because it looks the same there as one that was archived when its project was deleted and restored: put it in the trash and empty that to get rid of it. FlowBoard 5.4.3 lists all deleted tasks as archived again; one you restore, put in the trash or move there is there after the next update too, one you only rename or comment on there is not. A deleted parent whose subtask was opened again there is listed as archived, so that you can restore it.
- **A task that FlowBoard 5.4.3 moved refers to no wrong design topic (T-568).** 5.4.3 takes the reference along, and `D-001` was then the topic of that number in the new project. The first start after the update removes such a reference, as moving does here, and a comment names it with its project.
- **A restored project has its display name, group and place in the list again (T-558).** They were gone after deleting and restoring it, and so were its GitHub repository and its task discipline. A project that an earlier version deleted has its name as display name, as before, because nothing else was kept. FlowBoard 5.4.3 brings them back as well if it restores a project that this version deleted.
- **A deleted project takes no changes until it is restored (T-559).** Comments were still written to its tasks, canvas notes could be changed and deleted, and after a restart tasks could be changed, deleted and moved. Every write below a deleted project is a `404` now, as creating a task already was, and so are `workflows/start`, `handoff` and `delegate` with its name; confirming a Specify proposal creates nothing there. If deleting could not archive the tasks, the warning says that they still show up in the search, and that restoring the project and deleting it again helps.
- **A spec can be settled by hand while two tasks share an id (T-549).** Linking it again with `PUT` and `specFile` was answered with `200`, but the note at the spec and the block on changing it stayed as long as the other task was in the project, also archived, in the trash or deleted. It counts at once now, also after a restart. If the other task is linked to it later, only that counts. For every other task with the id the spec stays protected as before. Projects without shared ids are not affected.
- **What is new on a design topic no longer misses the second of two quick edits (T-570).** Two edits of the file within two minutes are one version, with the time of the first. If you left the overview in between, the second one was never shown as new. The time of the last edit is kept beside the version now, in a new column of `design_versions` that is added when it is first needed; the version and its date stay as they are.

### v5.4.3 (2026-12-19) — DNS rebinding protection and audit fixes

- **Security: the dashboard only answers requests addressed to it (T-539, ADR-0046).** The dashboard admits loopback requests without a credential so local agents, the project-context hook and `curl` need no setup (ADR-0029). A web page could abuse that through DNS rebinding: it re-points its own host name at `127.0.0.1`, and the operator's browser then sends same-origin requests over loopback, so the page could read `/api/status`, the project list, task lists and project files including hidden ones (`?includeHidden=true`). Writes were already refused by the Origin check. Reported by the ClawHub scan of `flowboard-plugin@5.4.2` (MCP07). A guard now runs before auth, the static UI and every API route and answers `421 HOST_NOT_ALLOWED` without data unless the `Host` header names this dashboard: `localhost`, `127.0.0.0/8` and `[::1]` on any port, any IP address (rebinding needs a DNS name), the host names of `DASHBOARD_ORIGIN` (the tunnel / Telegram Mini App URL), `FLOWBOARD_BASE_URL`, `FLOWBOARD_API` and `LOCAL_HOSTNAME`, and the exact names in the new `FLOWBOARD_ALLOWED_HOSTS` (comma list, optionally `name:port`). A request without `Host` (HTTP/1.0) passes only from a loopback peer without browser headers. Each refused host is logged once. As a second layer, API reads that a browser marks `Sec-Fetch-Site: cross-site` are refused unless they come from an origin the CORS policy already trusts, and the Origin check for writes now covers every method other than GET, HEAD and OPTIONS. Local agents still need no credential; the plugin adapter, Gateway passthrough, hook, `setup.mjs` health check, install trigger and canaries all use `localhost`/`127.0.0.1` and are unaffected.
- **Upgrading:** if you reach the dashboard through any other name (a Tailscale/MagicDNS name, an `/etc/hosts` alias, a reverse proxy that sends its own `Host`, or a plugin `dashboardBaseUrl` with a custom name), add it before or right after updating: `FLOWBOARD_ALLOWED_HOSTS=<name> node scripts/setup.mjs --update --override-env FLOWBOARD_ALLOWED_HOSTS`. `setup.mjs --update` keeps the variable and prints this hint while it is unset. Tunnel access through `DASHBOARD_ORIGIN` needs no change.
- **Upgrading (browser apps on another local port):** a local reverse proxy or dev server on another loopback port now gets `403 Origin not allowed` on writes. Set `FLOWBOARD_DEV_ORIGINS` to its origin (see Troubleshooting). Operators who restrict `hooks.allowedSessionKeyPrefixes` must allow `agent:<id>:flowboard-specify-` for canvas promote.
- **Security: the external-agent installer refuses linked instruction files (T-540).** `install-trigger.mjs` followed symlinks in the target repository, so a cloned repo whose `AGENTS.md` or `CLAUDE.md` pointed outside the repo could make it copy or overwrite the link target. It now checks every entry with `lstat` before reading, backing up or writing, accepts only regular, singly linked files directly inside the repository (plus its own `CLAUDE.md -> AGENTS.md` link), writes through an exclusive temp file and `rename`, creates backups exclusively, and otherwise exits with code 3 and a message naming the file.
- **Security: imported `PROJECT.md` is not agent context unless you opt in (T-540).** A bundle import replaced the new project's `PROJECT.md`, which the project-context hook injects into every agent run, and the preview showed only counts. The preview now lists every file the import writes with its destination and flags agent-loaded and instruction-like files. The bundle's `PROJECT.md` is published at the project root only with `importProjectMd=true` (the new, unchecked-by-default checkbox in the import dialog); otherwise it lands in `context/imported-PROJECT.md`. **Behavior change:** scripted imports that relied on `PROJECT.md` being replaced must add `importProjectMd=true`.
- **Security: `PROJECT.md` is bounded and delimited in the injected context (T-540).** The hook (and `GET /api/projects/:name/bootstrap`) wraps `PROJECT.md` in a block with a content-derived marker nonce, neutralizes headings that imitate the hook's own control headers (`# Active Project`, `# No Active Project`, `## Identity`, `## Task State`, …), and caps the content at 12,000 characters with a truncation note that points to `GET /api/projects/<name>/files/PROJECT.md`. `FLOWBOARD.md` stays byte-identical for an unchanged `PROJECT.md`, so the prompt cache (T-512) is unaffected; it changes once when you update, and a `PROJECT.md` over 12,000 characters is now truncated in the injected context.
- **Security: canvas promote never wakes an agent's main session (T-540).** `POST /api/projects/:name/canvas/promote` with an `agentId` sent request-body note text to the agent's live `agent:<id>:main` session. It now reads note text, colour and connections from the canvas store by note id (unknown ids: `400 NOTE_NOT_FOUND`), accepts only known agents (`FLOWBOARD_MANAGED_AGENT_IDS`, `FLOWBOARD_KNOWN_AGENT_IDS`, agents FlowBoard has seen, or an OpenClaw `workspace-<id>` next to the configured workspace; otherwise `400 AGENT_UNKNOWN`), frames the notes as untrusted data and uses a dedicated `agent:<id>:flowboard-specify-<session>` key. The Specify worker prompt marks its input as untrusted too.
- **Security: errors are JSON without stack traces (T-540).** A final error handler answers every error with `{ error, code }`; malformed or oversized bodies are `400 BODY_INVALID_JSON` / `413 BODY_TOO_LARGE`, a deeply nested import bundle is `400 BUNDLE_TOO_DEEP`, and other failures are a generic `500 INTERNAL_ERROR`. Request bodies are parsed only after the host guard, auth, the Origin check, CORS and the rate limiter. `setup.mjs` does not force `NODE_ENV=production`, because production mode also refuses an auth-off LAN bind that `FLOWBOARD_ALLOW_LAN=true` permits today.
- **Security: CSRF and CORS are tied to the dashboard's own origin (T-540).** A loopback origin counts as local only on the dashboard's own port or when listed in the new `FLOWBOARD_DEV_ORIGINS` (default outside production: the Vite dev server on port 5173). A write that carries a body or an `Origin` must be JSON or carry the dashboard's `X-FlowBoard-Client` header (`415 CONTENT_TYPE_REQUIRED`); bundle import keeps its own media types. **Behavior change:** a browser app on another local port that wrote to the API needs `FLOWBOARD_DEV_ORIGINS`.
- **Security: smaller hardening from the same audit (T-540).**
  - `GET /api/status` no longer creates an agent row for an unknown agent id; it refreshes the heartbeat of known agents only.
  - Repeated `GET …/export` calls write one audit entry per project, caller and variant every 10 minutes instead of one per call; sensitive exports are always audited.
  - The file read route resolves a symlink into the FlowBoard install only for a project's `PROJECT-RULES.md`.
  - `GET /api/snippets/status` reports paths relative to `$OPENCLAW_HOME` and omits the `AGENTS.md` diff excerpts and `PROJECT.md` snippets for callers that are not direct loopback.
  - The Gateway passthrough allow-list matches case-insensitively like Express routing, so excluded routes stay excluded in any letter case.
  - The bundle import refuses `_index.json` in any section and non-Markdown files, and the preview reports answer-before-question history instead of failing the import after the project was created.
  - A failed import that left no project behind no longer reserves its name: another bundle can take the name over, and the new `POST /api/projects/import/:importId/cleanup` releases it. Import errors without a code report `PROJECT_IMPORT_FAILED` instead of `"undefined"`.
  - Project restore takes only exact `<name>-<timestamp>` snapshots from `.trash`, so restoring `foo` no longer picks up a deleted `foo-2026` project.
  - Specify `/confirm` records a verified human confirmation only when `governance.verifyHumanConfirmation` accepts it; otherwise the confirmation is recorded as an agent confirmation (per ADR-0035 it is provenance, not a gate). Body-supplied worker results (`/answer` with `action` `proposal`, `question` or `error`) can no longer replace a dashboard-human session's state from another principal (`403 SPECIFY_SESSION_OWNER_MISMATCH`).

### v5.4.2 (2026-12-18) — File API path fix

- **Security: project file writes are authorized on the resolved path (T-538, CWE-22).** `PUT` and `DELETE /api/projects/:name/files/*` checked the editable-area allow-list (`context/`, `specs/`) on the raw route string and then only enforced containment in the project directory. A path that starts with `context/` or `specs/` but contains dot segments (also percent-encoded) therefore resolved to a project control file such as `PROJECT.md`, `AGENTS.md`, `PROJECT-RULES.md` or `canvas.json`, which agents read as instructions; this bypassed the T-355 guard against indirect instruction injection. Reported by the ClawHub scan of `flowboard-plugin@5.4.1`. A single helper, `resolveEditableProjectFile`, now rejects empty, absolute, NUL, backslash and `.`/`..`/empty segments after decoding, resolves through the existing symlink-aware containment check (fail closed), and requires the path relative to the project to start with exactly `context/` or `specs/` and to name a file below it; the nearest existing ancestor must really live in that area, so a symlinked area directory cannot redirect a write either. It guards the file `PUT` and `DELETE`, the context upload, spec scaffolding (`POST /api/projects/:name/specs/:taskId` and Specify), the Specify rollback, and the spec removal on task delete. The task spec link (`PUT /api/projects/:name/tasks/:id` `specFile`) is restricted to existing files in `specs/` or `context/` (normalized, no dot segments, no symlink leaving the area); other targets such as `PROJECT.md` are refused with 400, and `specExists` no longer reports files outside those areas. A link stored by an earlier version that points elsewhere is never deleted with the task. The spec index `specs/_index.json` is server-managed and no longer writable or deletable through the file API (as already in the bundle import). A `PUT` onto an existing directory returns 409 instead of 500, and the editable-area check is repeated after the parent directory is created. The Gateway API passthrough already refused non-canonical and encoded-separator paths; `test-file-path-guard.js` pins both layers. No change to the API for legitimate paths.
- **Install FlowBoard as `clawhub:@rasimme/flowboard-plugin` (T-538).** ClawHub resolves the package only by its owner-scoped name: `openclaw plugins install flowboard-plugin`, as documented for 5.4.1, answers "Package not found on ClawHub". Checked in isolated homes: `clawhub:@rasimme/flowboard-plugin` installs 5.4.1 on OpenClaw 2026.9.6 and 2026.12.15; without the `clawhub:` prefix 2026.12.15 tries ClawHub first but 2026.9.6 looks the name up on npm and fails. The Quick Start, the migration note, the install guide, CONTRIBUTING (live canary), `package.json` `openclaw.install.clawhubSpec` and the release canary default spec and usage now use the owner-scoped name; the canary accepts the spec with or without `clawhub:`. The package name in `package.json` stays `flowboard-plugin` and the plugin id stays `flowboard`.

### v5.4.1 (2026-12-18) — New ClawHub package name

- **FlowBoard is now published on ClawHub as `flowboard-plugin` (T-537).** The ClawHub package `flowboard` is locked to the bundle-plugin family, FlowBoard has been a code plugin since 5.3.0, ClawHub refuses family changes, and a deleted package keeps its name reserved. So 5.4.0 could not be published under the old name; the old listing stays at 5.2.1. Releases from 5.4.1 go to the new package `flowboard-plugin`. Only the package name changes: the plugin id stays `flowboard`, so `plugins.entries.flowboard`, the install directory, `openclaw plugins inspect flowboard` and all data are unchanged. OpenClaw prints `Plugin manifest id "flowboard" differs from npm package name "flowboard-plugin"; using manifest id as the config key.` on install; that is expected. `package.json` `openclaw.install.clawhubSpec`, the Quick Start, the install guide, the release canary (`--clawhub flowboard-plugin@x.y.z`, `FLOWBOARD_CLAWHUB_SPEC`) and `setup.mjs` use the new name. `plugin-lint` and the install canary now require the package name to be the manifest id or `<id>-plugin` and nothing else.
- **Migration for existing users:** run `openclaw plugins install flowboard-plugin` (add `--force` if the host reports the plugin as already installed), then `node scripts/setup.mjs --update`. Config and data stay. See [Install](docs/guide/install.md#moving-from-the-old-flowboard-package). Installs from a checkout or tarball are not affected. No code change in the plugin or the dashboard.

### v5.4.0 (2026-12-18) — Back on ClawHub

- **Session actions are registered through `api.session.controls` (T-536).** OpenClaw 2026.12 removed the root `api.registerSessionAction`, and ClawHub's plugin inspector rejected the package for calling it (`unknown-registration-name`). FlowBoard's refusal wrapper now wraps `session.controls.registerSessionAction`, which the hosts checked have (the 2026.9.6 build pin and 2026.12.12; on 2026.9.x it delegates to the old registrar on the real API, so a handler is wrapped once). The 2026.9.x feature SDK still reads the registrar from the API root; FlowBoard answers that read with the same `session.controls` registrar and never calls the root one itself. A noted refusal replaces the host's failure only when that failure carries the refusal's own message. Refusal codes such as `NOT_OWNER` and `SPECIFY_REQUIRED` now also reach the native page on 2026.12, whose feature SDK answers every handler error with `OPERATION_FAILED`: the refusal is kept for the running session action and replaces that answer. No change to `minHostVersion` or `pluginApi`.
- **Tasks with more than 1000 events keep their later comments, checkpoints and status events (T-534).** hzl-core's `getByTaskId` returns at most 1000 events per call, and the project history export and the Activity Feed status events read it without paging, so everything after the 1000th event of a task silently vanished (6 tasks on one install, up to about 2,600 events). Both now page through the store with the row-id cursor until a short page comes back. No hzl-core change and no change to stored events.
- **Dependency bundle (T-535).** The root build pin stays `openclaw` 2026.9.6, so `openclaw.build.openclawVersion` is unchanged; the manifest's Control UI bundle hash is regenerated with that CLI because the dashboard dependencies changed. Root `overrides` now also pin `minimatch` 11.0.16, `semver` 7.8.6, `ws` 8.23.3, `tar` 8.0.2, `cross-spawn` 7.1.1 and `css-what` 8.1.0, which takes the root `npm audit` to 0 findings. This affects only the dev toolchain; nothing in the published package changes. Dashboard: `express` 5.3.0, `@codemirror/lang-markdown` 6.5.2 and `@codemirror/language` 6.13.1; `npm audit` is clean. CI: `actions/setup-node` 7.2.0. The plugin test fake now provides `session.controls` as OpenClaw 2026.12 expects.
- **Metadata writes that change nothing no longer grow the event store (T-533).** Every task metadata write appended a `task_updated` event with the full old and new value, even when the merged result was identical, and the deep merge could never remove a key. Tasks still carrying the retired `blocked` boolean were therefore rewritten identically on every boot (about 2,300 tasks on one install). A write whose merged metadata equals the stored value now appends nothing, and the retired `blocked` key is removed with one final event per task. The events and cache databases also set `journal_size_limit` to 64 MB, so the WAL shrinks back after a checkpoint instead of staying at its high-water mark. Existing events are untouched; compacting old ones is a separate offline step (T-531).
- **CI installs the packed plugin on OpenClaw 2026.10.9 and on the newest release (T-523).** A new `host-canary` job runs the install canary on both; the `latest` entry does not block a PR. The build pin stays 2026.9.6 (oldest feature host), and root `overrides` lift its vulnerable transitive packages, taking `npm audit` from 11 findings (5 high) to 0. The canary tolerates the info-level "older OpenClaw API" note that 2026.11.x prints for `openclaw/plugin-sdk/tool-plugin`.
- **The sidebar activity dot and the start project work again (T-529, ADR-0044).** Since session-scoped activation (ADR-0039) an activation no longer sets the agent-wide `active_project`, so no project showed the activity dot and the dashboard opened the first project instead of the one being worked on. Activity is now derived on the server: a project is active when an agent holds a live claim there or a session or agent-wide binding to it was seen within the last 30 minutes (`FLOWBOARD_PROJECT_ACTIVITY_WINDOW_MINUTES`). Archived projects never are, and several projects can be active at once. `GET /api/projects` and the dashboard snapshot add `activity: { active, lastActivityAt, claims, sessions, agents }` to every project. The dot reads it and says what it is based on (for example "Active: 2 claims, 1 session"). A fresh dashboard load opens the most recently active project; a project you pick stays selected until you reload. The Active Agents bar and overview widgets also count session bindings seen within the window (`GET /api/agents` marks each session with `active`), and the route popover lists agents with only a session binding. Old bindings are still only removed by the idle TTL, and the agent prompt is unchanged.
- **Checkpoint and complete need a claim (T-526, ADR-0043). Behaviour change for agents that skip the claim.** `POST …/tasks/:id/checkpoint` and `POST …/tasks/:id/complete` used to succeed on a task nobody had claimed, so agents wrote dozens of checkpoints on backlog tasks while every claim-based feature (session binding, commit checkpoints, stale detection) ignored that work. Both now answer `409 NOT_CLAIMED` when the caller holds no claim on the task. The response says how to fix it: `hint` holds the exact claim call (or `POST /api/workflows/start`), `rules` points at `rules/agent-bridge`, and a refused checkpoint comes back in `rejected` so it can be resent unchanged after claiming. An own claim with an expired lease still works and is renewed, a closing checkpoint after `complete` still works, and a live claim of another agent is still `403 NOT_OWNER` (its `code` is now in the body). Parent tasks (tasks with subtasks) cannot be claimed and are not gated, so orchestrators keep checkpointing them. Handoff, delegate, imports and migrations are not affected, and neither is `PUT /tasks/:id`. External agents and scripts that checkpoint without claiming need to claim first.
- **Refused writes are visible (T-526).** Every `NOT_CLAIMED` refusal is recorded (kept 7 days, at most 1000 rows) and `GET /api/tasks/stuck` lists the last 24 hours as `stuck.rejectedUnclaimed`, one entry per agent and task with count, times, actions and the last message. A claim by the same agent clears its entries. They are not part of `combined` and never send a reminder.
- **One more line in the rules manifest (T-526).** "When to load what" now says to claim a task (or use `workflows/start`) before working on, checkpointing or completing it. The line is static, so `FLOWBOARD.md` stays independent of task state and the prompt cache is unaffected.

### v5.3.1 (2026-11-16) — Smaller package

- **The README media no longer ship in the published package.** The demo GIF and screenshots stay in the repository and the README links them by URL. The package is back to about a quarter of the 5.3.0 size; nothing else changed.

### v5.3.0 (2026-11-16) — FlowBoard inside OpenClaw

The React dashboard now runs as a native page in the OpenClaw Control UI, with a "Needs me" widget and a session task panel. Claiming a task binds the session to its project, commits record checkpoints, and the project context no longer breaks the prompt cache.

- **Project context no longer breaks the model's prompt cache on every task change (T-512).** The project-context hook rebuilt `FLOWBOARD.md` on every agent run with the live task counts and the in-progress/review lists. OpenClaw places that file in the stable part of the system prompt, so any task status change by any agent changed the system prompt of every session that had the project active, and the next run re-sent the whole conversation uncached. The hook no longer calls the Tasks API: `FLOWBOARD.md` now carries a fixed *Task State* section that points to `POST /api/workflows/start` and `GET /api/projects/<project>/tasks`, and the document stays byte-identical as long as the active project, its binding, the rules manifest and `PROJECT.md` are unchanged. The hook logs a warning (without content) when the document grows past 18,000 characters, close to OpenClaw's default `bootstrapMaxChars` of 20,000. `GET /api/projects/:name/bootstrap` still includes the task state.
- **Agents use the injected context instead of fetching it again (T-512).** The OpenClaw trigger snippet (contract `v4-injected-context-first`) and `rules/commands` tell an agent whose run already contains the FlowBoard context to skip the passive `/status` and `/bootstrap` calls. Without injected context (subagents, cron), the agent checks status with its session key and reads the rules manifest plus `files/PROJECT.md` instead of the full bootstrap bundle. OpenClaw agents now activate projects for their session by default; agent-wide activation needs an explicit instruction. `snippets-doctor` reports v3 snippets as outdated and can migrate them.
- **Production mode no longer requires Telegram (T-509).** With `NODE_ENV=production` the dashboard refused to start unless Telegram auth (bot token, JWT secret and allowed user ids) was configured, even when it was bound to loopback and nothing else could reach it. A loopback-bound production dashboard without auth now starts and logs one warning that it is unauthenticated and loopback-only; tunnel and LAN requests are still refused. A non-loopback bind without auth is still refused in production, and `FLOWBOARD_ALLOW_LAN=true` does not change that. Installs with auth configured behave exactly as before (ADR-0028, amended).
- **The plugin's `serviceToken` can be a SecretRef (T-508).** `openclaw config validate` rejected `plugins.entries.flowboard.config.serviceToken` given as a secret reference (`must be string`), although the docs said to store it that way. The config schema now takes either a string of at least 32 characters or a SecretRef (`{ source, provider, id }`), and the manifest's existing `configContracts.secretInputs` declaration makes the Gateway resolve the reference before the plugin sees its config, so the value never has to sit in `openclaw.json`. Inline strings keep working, including on OpenClaw 2026.6.6 and 2026.7.x. A reference the Gateway did not resolve is never sent to the dashboard; the plugin logs a warning (without the reference) and operations are attributed to the local operator. See step 3 of [FlowBoard inside OpenClaw](docs/guide/openclaw-control-ui.md) for an example.
- **Setup can configure the OpenClaw feature layer (T-487-7, T-487-10).** `node scripts/setup.mjs --update --override-env FLOWBOARD_SERVICE_TOKEN,FLOWBOARD_FRAME_ANCESTORS` now persists the service token shared with the plugin's `serviceToken` and the origins allowed to frame the dashboard into the standard launchd/systemd service; before, setup refused both names. The token is handled like every other service secret — written only to the owner-only service definition, never printed, and kept by later `--update` runs — and setup warns, without the value, when it is shorter than the 32 characters the dashboard requires.
- **The dashboard's default port is now 18700 (T-495, ADR-0041).** The previous default, 18790, is the OpenClaw Gateway port + 1, which OpenClaw's MCP Apps sandbox listener takes when `mcp.apps.enabled` is on — whichever started second failed. 18700 sits below the whole block of ports OpenClaw derives from its Gateway port. If the port is taken anyway, the dashboard now says which listener owns it and how to fix it (`FLOWBOARD_PORT`, or `mcp.apps.sandboxPort` for the OpenClaw side) instead of a bare `EADDRINUSE`, and it warns at startup when its port equals the Gateway port + 1. **Upgrading:** `setup.mjs --update` keeps an existing install on its current port: a service that sets `FLOWBOARD_PORT` keeps it, and a service that never set it gets `FLOWBOARD_PORT=18790` written in, with a note. Because the project-context hook's default also moved to 18700, setup prints `openclaw config set plugins.entries.flowboard.config.dashboardPort 18790` whenever the dashboard is not on the default; run it unless the Gateway already sets `FLOWBOARD_PORT` or `FLOWBOARD_BASE_URL`. To move to the new default instead, run `FLOWBOARD_PORT=18700 node scripts/setup.mjs --update --override-env FLOWBOARD_PORT` and unset `dashboardPort`. A manually supervised install with no `FLOWBOARD_PORT` moves to 18700 on its next restart unless you add `FLOWBOARD_PORT=18790` first.
- **Project context reaches OpenClaw agents again (T-501).** The project-context hook injected its document under the name `BOOTSTRAP.md`, which OpenClaw reserves for its one-shot onboarding file: on any workspace that has finished setup, OpenClaw removed that entry again after the hooks ran, so the active project, the rules manifest and the live task state never made it into the prompt. The hook now injects the document as `FLOWBOARD.md` and no longer replaces or touches a workspace's own `BOOTSTRAP.md`. On OpenClaw 2026.9 and newer the context appears in main, direct and group sessions; subagent and cron runs only receive OpenClaw's allow-listed files, and subagents keep getting their FlowBoard work through the task handoff package. A new regression test re-runs OpenClaw's filter rules against the injected entry.
- **Opening the Specify stepper no longer blanks the dashboard (T-499).** The stepper was mounted outside the dashboard's state provider, so starting Specify could throw and unmount the whole app. It now opens as a normal dialog.
- **The first click on *Import as new project* imports again (T-497).** Since 5.2.1 the import dialog could swallow that click when the new project name had just been edited: leaving the name field started a fresh name check, and the click arrived while it was running and was silently dropped. Import now waits for the running check, re-checks a name that changed since, and then imports; the project-bundle tests, including the browser test that caught this, now run in the regular test suite.
- **Every supported OpenClaw version is proven before a release, not assumed (T-487-1).** The install canary now reads what the host CLI can actually do out of its own `--help` and adapts, instead of guessing from a version number: it asks for capability consent only where that exists (OpenClaw 2026.8 and newer), uses the runtime inspection and JSON output each host offers, and exercises the re-consent and hot-install paths only where they exist. A new host-matrix runner installs the *same* packed artifact on several OpenClaw versions in one go and prints a pass/fail table, so "FlowBoard supports 2026.6.6 and up" is a checked claim. Verified live on 2026.6.6, 2026.7.1-2 and 2026.9.5.
- **The canary is safe to run next to a working OpenClaw (T-487-1).** Each run gets a throwaway OpenClaw home, and it now pre-creates the exec-approvals file there. Without that, older OpenClaw versions migrate the *real* `~/.openclaw/exec-approvals.json` into the throwaway home on first use and rename the live one — so the canary used to be unsafe on exactly the machines most likely to run it.
- **Release and CI check the generated plugin metadata (T-487-1).** The release gate and a new Node 24 CI job rebuild `openclaw.plugin.json` and the native Control UI bundle and fail if what is committed has drifted, then run the install canary against OpenClaw 2026.9.5 so the feature layer is exercised, not just the hook. The existing Node 22 job keeps proving the 2026.6.6 baseline. FlowBoard keeps shipping source installs — `openclaw plugins pack` would inline the new SDK and break every older host.
- **Session-scoped project context (T-487-2).** A project can now be activated for a single OpenClaw session instead of the whole agent, so two sessions of the same agent no longer overwrite each other's context. `GET`/`PUT /api/status` accept an optional `sessionKey`; resolution is session binding → agent binding → none, and every status response reports which layer answered in `binding`. `PUT { project: null, agentId, sessionKey }` releases just that session back to the agent-level project. Session bindings expire on the existing idle TTL and are then dropped, so context falls back instead of disappearing. `GET /api/agents` gains an additive `sessions` array. Callers that send no `sessionKey` — including all external agents — are unaffected. `sessionKey` is context, never authorization (ADR-0039).
- **Configurable frame-ancestors (T-487-10).** `FLOWBOARD_FRAME_ANCESTORS` lets operators allow-list additional origins to embed the dashboard in an iframe. When set to one or more valid origins, CSP `frame-ancestors` grows to include them and `X-Frame-Options` is omitted (it cannot express more than one allowed ancestor); invalid entries are dropped with a named startup warning instead of crashing the server, and leaving the variable unset keeps both headers byte-identical to today.
- **The FlowBoard dashboard runs natively inside OpenClaw (T-515).** With OpenClaw 2026.9.2 or newer and the *Custom plugin UI* lab enabled, FlowBoard appears as a page in the Control UI sidebar. The page is the dashboard itself — Overview, Ideas, Tasks, Files, search, the task detail panel, Specify, export and import — built from the same code as the standalone app, so there is no second, reduced UI to keep in step. It follows the Control UI's light, dark or custom theme and has no header of its own. See [FlowBoard inside OpenClaw](docs/guide/openclaw-control-ui.md).
- **The page reads and writes through the Gateway, not the dashboard port (T-515-1, ADR-0042).** The browser never talks to FlowBoard directly: two Gateway methods forward one dashboard API request each, reads under `operator.read` and writes under `operator.write`, behind an explicit allow-list of methods and paths. Self-update, the dashboard's own sign-in, webhooks and a few administrative endpoints are deliberately not forwarded. One request is limited to 16 MiB, so a larger project bundle has to be imported in the standalone dashboard.
- **A "Needs me" widget and a task panel next to your sessions (T-515-6).** A session dashboard can show the tasks waiting on you across projects — in review, blocked or stalled — as the widget `flowboard:needs-me`. A session's side panel offers **FlowBoard task**: the tasks that session's agent holds, with description, latest comments and checkpoints, a comment box and the approve action. Both open the task on the FlowBoard page.
- **The page updates when the board does (T-515-8).** While a FlowBoard page is open, the plugin watches the project on screen and tells the page when something moved, so a task another agent changes appears within a few seconds without a reload. Nothing is polled while no Control UI client has the plugin loaded. The standalone dashboard keeps its own refresh.
- **No agent-facing tools were added (T-515).** The plugin's Gateway methods are for the FlowBoard page. Agents keep using FlowBoard's REST API as before, so installing or updating the plugin does not ask the operator to consent to anything new.
- **A GitHub token that stopped working can be replaced in the widget (T-519).** The token field used to appear only while no token was stored, so an expired or revoked token left the GitHub widgets with a fetch error and no way to fix it from the UI. The widgets now say that GitHub rejected the token and let you replace or remove it; a stored token can also be replaced at any time. A token from the environment is reported but has to be changed there.
- **Claiming a task binds the session to its project (T-520).** `POST …/tasks/:id/claim` and `POST /api/workflows/start` accept an optional `sessionKey`; a claim made with it binds that session to the task's project, so an OpenClaw session no longer has to activate a project before working on a task. Explicit activation still exists for work without a task. Callers that send no session key behave as before.
- **Commits record checkpoints, and an agent can be reminded before it finishes (T-521).** On OpenClaw 2026.9.2 or newer, a successful `git commit` whose subject contains the id of a task the agent holds records a checkpoint on that task (plugin option `commitCheckpoints`, on by default). Optionally (`finalizeReminder`, off by default, needs `hooks.allowConversationAccess`), an agent that is about to finish with a stale claim is asked once for one more pass. Neither changes the injected project context, so the prompt cache is unaffected.
- **Shorter README, new demo media (T-524).** The README leads with FlowBoard inside OpenClaw and is down from 733 to 200 lines; install detail, external agents and remote access moved to `docs/guide/`. The demo GIF and screenshots are regenerated from a richer demo project, including the native page, the widget and the task panel.
- **Context files larger than 100 KB can be uploaded and opened (T-516).** The context upload accepts files up to 5 MB, but a global request limit rejected anything above 100 KB before the upload was reached, and the file view refused files above 500 KB. Both now honour the 5 MB limit.
- **The activity chart no longer stalls the dashboard on large boards (T-515-5).** Counting daily activity scanned the whole event history instead of using the time index; on a board with about a million events that took around 25 seconds and blocked every other request meanwhile. It now takes a fraction of a second to a few seconds.
- **Older OpenClaw versions keep working exactly as before (T-487-7).** The native page needs OpenClaw 2026.9.2 or newer with the *Custom plugin UI* lab enabled. On anything older FlowBoard detects that the host cannot offer them and quietly runs as the hook-only plugin it has always been: the project-context hook and the standalone dashboard are unchanged, and the supported minimum stays OpenClaw 2026.6.6. Verified on 2026.6.6, 2026.7.1 and 2026.9.5.
- **Work done from OpenClaw is attributed to the operator who did it (T-487-7, ADR-0040).** A new `FLOWBOARD_SERVICE_TOKEN` shared with the plugin lets the Gateway state which signed-in operator it is acting for; what you do on the native page is recorded against that person instead of an anonymous local caller. The stated identity is only ever read after the token matched on a loopback connection — without it the headers are ignored completely — and a FlowBoard Telegram session still takes precedence. Leaving the token unset changes nothing about how FlowBoard behaves today.

- **OpenClaw 2026.9.6 is verified (T-487-11).** The host matrix now covers 2026.6.6, 2026.7.1-2, 2026.9.5 and 2026.9.6, with captured CLI help for the new version; the plugin builds, validates and installs unchanged on it. On 2026.9.6 the *Custom plugin UI* lab applies without a Gateway restart; the docs now say which versions still need one.
- **The canary no longer probes an old OpenClaw against your real home (T-487-11).** The `--version` and help probes that pick the host CLI now also run in a throwaway home with the exec-approvals stub, like every install step already did, so an older CLI cannot run its legacy migrations against the operator's `~/.openclaw` before the canary has isolated it.

### v5.2.1 (2026-08-28) — Import Safety & Agent UX Polish

- **Import sensitive bundles safely.** Structurally valid bundles with credential-like content now offer precise server-side redaction by default; importing unchanged content requires an explicit confirmation.
- **Make bundle import calmer and clearer.** Import names no longer overwrite active edits, validation waits until the field loses focus, and review feedback is consolidated without hiding security-relevant information.
- **Keep active-agent work visible on every screen.** Desktop overflow exposes only hidden agents and their tasks; mobile uses a compact summary with an actionable, viewport-bound sheet.

### v5.2.0 (2026-08-26) — Project Export & Import

- **Move or copy whole projects with confidence.** Export a project and import it
  into the same or another FlowBoard session using the new **Export project** and
  **Import project** actions.
- **Keep your work together.** Tasks, subtasks, specs, project files, Canvas and
  Overview layouts, comments, and optional checkpoint history are transferred as
  one complete project bundle.
- **Start clean in the new session.** Imported projects do not carry over active
  assignments or expired work locks, so the destination project is ready for
  your team to pick up safely.
- **Preview before importing.** Review what the bundle contains before FlowBoard
  creates the new project.
- **Clear guidance included.** The project-management guide now explains how to
  export, import, and continue working with project bundles.

### v5.1.0 (2026-08-26) — Project Discipline & Collaborative Work State

- **Added project types and non-blocking structure review.** Projects can now be
  configured as List, Standard, or Development from the Overview. FlowBoard
  adapts agent guidance to that choice, flags vague titles or missing
  descriptions for review without blocking creation, and supports atomic parent
  + subtask batches and task + spec creation in one request.
- **Rebuilt work-state UX around one canonical model.** Working, Waiting,
  Blocked, and Paused are now independent from Kanban status. The detail panel
  combines claim and state controls, cards use compact state indicators, stale
  and expired leases share one attention treatment, and transient warnings can
  be dismissed against canonical server state.
- **Expanded multi-agent visibility.** The Active Agents bar and Overview show
  every claim per agent with task titles, progress, relative activity, and lease
  health. Shared claim predicates keep archived or completed work out of active
  views.
- **Made the dashboard more resilient under real traffic.** Snapshot reads,
  conditional ETags, independent rate-limit lanes, visibility-aware polling,
  adaptive Specify backoff, stale-response protection, and explicit offline,
  timeout, authentication, and server-error states prevent background refreshes
  from hiding valid board data or reverting fresh mutations.
- **Improved task and agent APIs.** Added canonical single-task reads, working
  status/tag filters, strict priority and title contracts, Unicode-safe spec
  slugs, correct parent progress shapes, claim-to-in-progress semantics, and
  atomic task/spec persistence. Manual task creation now enforces the upstream
  128-character title limit and returns an actionable 400 instead of a masked
  server error.
- **Hardened local-first governance and authentication.** Task creation no
  longer depends on a Telegram-specific human gate; provenance remains
  server-authoritative, project-scoped policy and review history stay auditable,
  multi-bot Telegram sessions are isolated, trusted-proxy handling is explicit,
  and authentication/rate-limit failures fail closed without leaking secrets.
- **Improved setup, updates, and diagnostics.** Standard service updates preserve
  persisted configuration and secrets, startup reports stale frontend bundles,
  test servers clean up their own project fixtures, listener failures are
  handled explicitly, and documentation now covers Project type, bundle
  freshness, task governance, WorkState, Active Agents, and the updated API.
- **Kept stuck notifications session-safe.** Reminders remain durable board
  state and use non-destructive wake events instead of running agent turns on
  interactive main-session keys.

### v5.0.4 (2026-06-25) — ClawHub Security Hardening

- **Hardened dashboard file and task mutation surfaces.** Project file reads now
  use a Markdown allow-list, destructive handlers write append-only audit
  records, and high-blast delete paths require typed confirmation tokens.
- **Tightened local network and secret handling defaults.** LAN access is now
  opt-in via `FLOWBOARD_ALLOW_LAN`, CORS defaults to loopback-only, and database
  files holding GitHub tokens are created with stricter permissions plus a
  plaintext-at-rest warning.
- **Reduced packaged and scanner-facing surface.** Legacy scanner triggers,
  dead routes, the DesignTest dev view, and non-runtime artifacts stay out of
  the published package; `SECURITY.md` now states the current threat model
  honestly.
- **Validated by release gates and adversarial review.** The hardening range was
  reviewed for bypasses across read allow-lists, confirmations, CORS, audit
  logging, S-13 LAN behavior, and chmod handling before release.
- **Fixed task archive error reporting.** Invalid archive transitions now return
  actionable 400/409 responses instead of a generic 500 while keeping the
  existing archive rules intact.

### v5.0.2 (2026-06-22) — Custom Ports & ClawPack Publishing

- **Fixed AGENTS snippet migration for custom dashboard URLs.** The snippet
  doctor now renders the canonical current block from configured
  `FLOWBOARD_BASE_URL` / `FLOWBOARD_PORT` values, so custom-port installs no
  longer drift back to the default `18790` URL.
- **Published from ClawPack artifacts.** The release gate now packs a `.tgz`,
  validates the source package, and dry-runs publish with the exact packed
  tarball so ClawHub releases do not regress to legacy ZIP artifacts.
- **Documentation polish.** The remote-access README anchor is now explicit, so
  links jump reliably into the collapsed details section.

### v5.0.1 (2026-06-22) — ClawHub Plugin Install Fix

- **Fixed ClawHub plugin installs.** The packaged artifact now carries the
  native OpenClaw extension entry, and the release install canary verifies that
  the plugin imports and registers the `agent:bootstrap` project-context hook.
- **Custom dashboard URLs are wired end-to-end.** `/api/info`, the external
  trigger installer, and the project-context hook now share base-URL resolution
  via `FLOWBOARD_BASE_URL`, `FLOWBOARD_API`, `FLOWBOARD_PORT`, and plugin
  config (`dashboardBaseUrl` / `dashboardPort`).
- **Release gates hardened.** The custom-port smoke now covers installer output,
  docs drift tracks the URL helper, and hook integration tests assert plugin
  dashboard URL config behavior.

### v5.0.0 (2026-06-17) — React Rebuild, Event-Sourced Backend & Multi-Agent Workspaces

FlowBoard v5 is a ground-up rebuild: a full React frontend, an event-sourced
task backend (HZL), first-class multi-agent support, a customizable project
Overview, a reworked Idea Board + Specify workflow, and installation as an
OpenClaw/ClawHub plugin. Upgrading from 4.0.1 runs automatic migrations plus a
few manual steps — see **Breaking changes & upgrade notes** below.

#### Highlights

- **React + Tailwind rebuild** of the entire dashboard — the last vanilla
  surface (the Idea Canvas) is React too; no vanilla runtime remains.
- **Event-sourced task store (HZL)** — tasks live in an embedded, append-only
  SQLite event log with recomputable projections and a full audit trail,
  replacing per-project `tasks.json`.
- **Multi-agent, first-class** — stable per-action agent identity, external
  (non-OpenClaw) agent discovery & self-onboarding, idle auto-deactivation,
  and a full claim/release/handoff/route task lifecycle over REST.
- **Modular Project Overview** — a server-driven widget dashboard composed from
  a trusted registry; arrange it by agent (REST) or via a drag/resize editor.
- **Idea Board + Specify** — a React canvas plus an iterative
  ANALYZE → CLARIFY → GENERATE workflow driven by a stateless OpenClaw CLI
  worker, with complexity tiers and transactional rollback.
- **ClawHub plugin packaging** — the project-context hook ships as a packaged
  plugin (`openclaw plugins install`) with one-command dashboard bring-up.

#### ⚠️ Breaking changes & upgrade notes (4.0.1 → 5.0.0)

- **Task store is HZL-only.** Existing `tasks.json` boards are auto-migrated to
  the SQLite event store on first launch; the legacy dual-mode store and
  `HZL_ENABLED` guards are gone.
- **Project metadata moved to the database** (`flowboard_projects`), replacing
  the `_index.md` registry (migrated automatically at startup).
- **Canvas state moved to the database** (`canvas_notes` / `canvas_connections`).
  This migration is **gated, never automatic** — run it from the in-app update
  window, the migration API, or the headless script; `canvas.json` is renamed to
  `.pre-db.bak` (never deleted) only after a verified import. See *Canvas state
  moved into the DB* below for operator/backup notes.
- **Agent identity overhaul.** The `AGENT_ID` service default is removed; actions
  route by caller-supplied `agentId`. `GET`/`PUT /api/status` now require an
  explicit `agentId` (400 if omitted); the implicit `"main"` default is gone. See
  *Per-Agent API Hardening* below for the migration steps.
- **Workspace files are no longer written or authoritative.** `BOOTSTRAP.md`,
  `ACTIVE-PROJECT.md`, and `PROJECT-RULES.md` are replaced by API-served,
  lazy-loaded bootstrap/rules (`GET /api/projects/:name/bootstrap`,
  `…/rules/:section`). Delete stale files; read state via the API.
- **Agent notification hook payload** field renamed `text` → `message`
  (`/hooks/agent`); update any custom hook payloads.
- **Frontend integration surfaces removed.** `window.appState` is now a
  read-through Proxy over a React-owned store; the command/navigation `window._*`
  bridges and the `__showSpecifyStepper` global no longer exist — use
  `useDashboard()` / `useNavigation()`. All `/api` calls must go through
  `apiFetch`/`apiJson`.
- **Epics require an explicit approve.** A parent reaches `review` only when all
  subtasks are review/done and never auto-completes; `review → done` is a manual
  approve action.
- **Idle auto-deactivation.** Agent project activations expire after a
  configurable idle window (default 48h, `FLOWBOARD_AGENT_IDLE_TTL_HOURS`);
  `GET /api/status` is now the per-run liveness heartbeat (no longer
  side-effect-free). An agent holding a live task claim is never deactivated.
- **Single-writer database** (by convention). Exactly one dashboard process may
  write to the task DB; stop the dashboard before migrating/restoring it.
  Read-only access is fully supported.
- **`PROJECT.md` is now a load-bearing project marker** — directories without it
  are ignored by drift detection; scaffolding tools must write it first.
- **Default landing screen is the Overview** (above the Kanban board).
- **Hook install path changed.** Install via `openclaw plugins install`
  (replaces `install-hooks.sh`); run `snippets-doctor --apply` (byte-identical
  legacy blocks) or `--apply --migrate` (force-replace divergent blocks). The
  long always-on trigger is replaced by a ~20-line minimal trigger.
- **Deployment/security:** `dashboard-data.json` is kept out of the repo; review
  auth/CORS/host-binding config after upgrade. **CI runs on Node 22.**

The detailed, batch-by-batch record of the v5 cycle follows.

#### v5 Release Hardening (T-288)

- **Safer project deletion + restore (T-357, T-358).** Hard-deleting a project
  now needs an explicit `hardDelete` acknowledgement on top of `?confirm=<name>`
  AND the project must be **deactivated (archived) first** — a bare confirm is
  rejected with guidance toward `PUT { archived:true }`. The UI only offers
  "Delete permanently" on already-archived projects. Deleted projects are
  recoverable: a new **Trash** section in the sidebar lists them with a
  **Restore** action (`GET /api/projects/deleted`, `POST /api/projects/:name/restore`).
  Prompted by an accidental hard-delete; the goal is that a project can't be
  deleted by mistake and can always be brought back.

- **Review-followup hardening (T-355).** Fixed a stored XSS in the canvas note
  markdown link renderer (the href is now attribute-escaped; non-http(s) schemes
  are neutralized). Hardened the file endpoints: `PUT` is allow-listed to
  `context/`/`specs/`, and write/delete never follow symlinks while reads cannot
  resolve outside the project/projects/repo roots. The rate limiter no longer
  skips Cloudflare-tunnel traffic, JWT verification is pinned to HS256, and the
  auth middleware was de-duplicated. Functional fixes: global search switches to
  the Tasks tab so the result is revealed; canvas API calls carry auth via
  `apiFetch`; a same-project reparent refreshes the board immediately. The
  context `state` is now an immutable snapshot (meaningful React identity). Plus
  smaller cleanups (task-title trim/bound, memoized note markdown, timer
  cleanup). Remaining architecture cleanup tracked in T-356.

- **Canvas: server-side note auto-placement (T-352).** `POST /canvas/notes`
  without `x`/`y` now drops the note into a collision-free slot near the existing
  cluster (or beside an optional `near` note) instead of stacking at (0,0) —
  agent-friendly. Explicit coordinates are still honored.

- **In-dashboard self-update (T-353).** After `openclaw plugins update flowboard`,
  the SnippetUpgrade panel detects the newer on-disk version and offers a
  one-click rebuild + restart (`setup.mjs --update`; `.env`/data untouched) via
  `GET/POST /api/update/status|run`, then reloads onto the fresh build.

- **Canvas v2 — editing & navigation polish (T-345).** The note sidebar is now
  a real CodeMirror `MarkdownEditor` (syntax-highlighted) instead of a plain
  textarea; a **minimap + zoom controls** (−/%/+/Fit) make pan/zoom
  discoverable; the **viewport persists per project** for the browser session
  (no more starting zoomed-out); deleting uses an **undo toast** instead of a
  confirm modal; Escape clears the connection overlay → sidebar → selection;
  and a double-click reliably opens the editor (rendered markdown on the card
  is display-only, so links/formatted text no longer swallow the gesture —
  links are followed from the sidebar). The canvas DB migration window was
  folded into the existing "Migration required" update window (no separate
  banner).

- **Canvas state moved into the DB — `canvas.json` deprecated (T-344).** Canvas
  notes/connections now live as plain relational tables (`canvas_notes`,
  `canvas_connections`, `canvas_meta`) in the events DB file — last-write-wins,
  deliberately still not event-sourced. ADR-0025 supersedes ADR-0014. The data
  import is user-gated: a dashboard update window (banner → modal → run →
  result, "Later" per browser session) or `GET/POST
  /api/migrations/canvas/status|run` / `scripts/migrate-canvas-to-db.mjs`
  migrates per project (transactional import, count verification), then renames
  `canvas.json` to `canvas.json.pre-db.bak` — the file is never deleted.
  Unmigrated projects keep working unchanged via a per-project dual-read
  switch; new projects are DB-native (no `canvas.json` scaffold). Note IDs now
  come from a monotonic sequence — deleted IDs are no longer reused.
  **Operator notes:** if a `canvas.json` re-appears next to a migrated project
  (e.g. restored from a pre-migration backup), the DB stays authoritative, the
  status endpoint reports a conflict, and a run refuses — inspect the file,
  then delete it or re-import deliberately; never auto-merged. Check your
  backup excludes: jobs skipping `*.db-wal`/`*.db-shm` need a
  `wal_checkpoint` on the events DB before backup (canvas writes now sit in
  that WAL), and `*.bak*` excludes will skip the `.pre-db.bak` safety copies.

- **Canvas is React now — no vanilla runtime left (T-340).** The Idea Canvas
  was ported 1:1 from vanilla ES modules to React: the tuned routing/cluster/
  markdown logic moved verbatim into pure, unit-tested modules
  (`src/utils/canvas*.mjs`), rendering/state/events live in `CanvasView.jsx` +
  `src/components/canvas/`. Behavior, server API and `canvas.json` persistence
  are unchanged; promote opens the Specify stepper via context instead of a
  window bridge. `dashboard/js/` (canvas modules, `utils.js`, `app.js`
  bootstrap) is gone — the bootstrap is now `src/bootstrap.js`, first import of
  the bundle. Covered by ~160 new unit assertions plus a headless browser
  smoke (`test-canvas-browser-smoke.js`). ADR-0024 supersedes ADR-0012.

- **Modular project overview (T-305).** Every project now opens on a
  widget dashboard instead of the Kanban: active agents (claims, lease
  countdown), task stats, next-up, decisions/goals from markdown, quick
  links and a board preview — arranged by `overview.json` on a 12-column
  grid. Agents compose the page through `PUT /api/projects/:name/overview`
  (trusted registry, named presets `agent`/`status`/`context`); humans get
  a drag+resize editor (react-grid-layout) writing the same schema.

- **Parent aggregation honors the review gate.** One aggregation rule
  remains (`recalcParentStatus`): while any subtask still has work left the
  parent stays In Progress; once every subtask is Review or Done the parent
  moves to Review. Parents never auto-complete — Review → Done is the
  approve action. Previously two competing rules could push a parent
  straight to Done, bypassing approval. The subtask-update response now
  reports the parent transition. (T-299)

- **Packaging no longer leaks private data.** The npm `files` allowlist gained
  negations for local plan docs, test residue (project dirs, test-workspaces,
  test files, fixtures) and SQLite WAL/SHM; the privacy scanner now also
  dry-runs `npm pack` and rejects forbidden paths and the bare operator name.
- **Git history scrubbed.** Pre-anonymization screenshots (real project names)
  and the internal SECURITY-REVIEW.md were removed from the entire history;
  the synthetic demo screenshots remain.
- **Version bumped to 5.0.0** across both package.json files, the OpenClaw
  plugin manifest, and the README badge.
- **Fresh install works.** Quick Start now builds the frontend; the server
  warns and serves a build-required page instead of a bare 500 when `dist/`
  is missing, while keeping the API up for headless/CI installs.
- **Docs match v5 promote behavior.** README, the idea-canvas concept, and the
  canvas-and-notes rule no longer claim webhooks are required for promote —
  the dashboard stepper path needs none; only the chat-agent path does.
- **Dependencies clean.** `npm audit` reports zero vulnerabilities (was 2 high
  / 2 moderate). Agent-facing wake-event strings are English.

#### Specify Clarify Loop (T-262)

- **Real iterative clarification for Canvas → Create Task.** The Dashboard
  Specify Stepper now runs a genuine ANALYZE → CLARIFY → GENERATE loop:
  multiple-choice questions with a recommended option and free-text override,
  one at a time, capped (default 4, `SPECIFY_MAX_QUESTIONS`), with skip,
  retry, and a proposal revise loop ("Request changes"). No more static
  fallback proposal in production — a missing worker is a retryable error.
- **OpenClaw-backed Specify worker, zero setup.** Worker steps run as
  synchronous `openclaw agent --json` one-shots against `SPECIFY_WORKER_AGENT`
  (default `main`) in isolated session keys (ADR-0021). FlowBoard owns no
  model credentials; responses are schema-validated server-side.
- **All decomposition tiers persist correctly.** Single task, parent +
  subtasks, individual subtask specs, and multiple parents (role-tagged
  breakdown, own spec per parent). Specs are created through one canonical
  path (`specs/<taskId>-<slug>.md`) shared with the specs API and linked to
  the owning task only. New tasks land in Backlog. Persistence rolls back
  tasks and specs on failure; canvas notes are deleted last and only with
  the (default-on) cleanup checkbox.
- **Post-create flow.** Success screen with created task ids, success toast,
  canvas refresh, and a View-in-Kanban jump that highlights the new task.
- **Dashboard promote needs no hooks token.** The 503 on installations
  without webhook configuration is gone; only the chat-agent path requires
  `OPENCLAW_HOOKS_TOKEN`.
- **Design-system foundation fix.** A scoped base layer restores the two
  preflight guarantees the React components rely on (solid/zero-width border
  defaults, button background reset) — fixes the recurring 3D-bevel contour
  and unreadable raw-button backgrounds. `Modal` gains a `size` prop.
- **Migration hardening.** m004 now skips symlinked or physically identical
  project roots instead of crashing (fixes CI with test-spawned servers).

#### Agent Identity Guardrails (T-206)

- **Stable agent identity validation.** `/api/status`, task claim/release/complete/checkpoint/route, and canvas promote now share one agent-id validator. Known OpenClaw ids and stable external ids still work; placeholders and generated workspace/replay ids are rejected.
- **External agents remain first-class.** Unknown stable lowercase kebab-case ids are accepted and marked as external, so Codex/Cursor/Claude-style tools can still self-onboard without pre-registration.
- **Legacy generated ids stop mutating state.** Existing rows such as `codex-workspace` or `main-workspace` can still appear in agent listings, but rejected ids can no longer activate projects or mutate task state. Canvas promote also rejects a literal `default` agent id; dashboard-originated promotes without an agent id continue to broadcast through the gateway.
- **Task activity authors are less anonymous.** Checkpoint reads now preserve their agent id, UI comments use the authenticated dashboard author, and unowned status events render as `flowboard` instead of the generic `system`.
- **Snippets and docs tightened.** OpenClaw-managed agents must use the bootstrap-provided id; external agents must choose one stable runtime id instead of deriving names from cwd/session state.

#### Legacy Project-State Hardening (T-205)

- **Legacy `ACTIVE-PROJECT.md` fallback is opt-in**. The project-context hook now emits projectless context when the FlowBoard API is unreachable unless `FLOWBOARD_ALLOW_ACTIVE_PROJECT_FILE_FALLBACK=true` is set for an explicit migration recovery window.
- **HZL/API state stays authoritative**. Under HZL, server-side active-project resolution no longer falls back to `ACTIVE-PROJECT.md` when an agent row is missing.
- **Upgrade visibility for stale state files**. The snippets doctor/dashboard now surfaces `SESSION-STATE.md`, `BOOTSTRAP.md`, and `ACTIVE-PROJECT.md` as manual cleanup advisories instead of mutating them automatically.

#### Per-Agent API Hardening (T-177)

**Breaking change for installs that set `OPENCLAW_AGENT_ID` on the dashboard service.**

- **`/api/status` now requires explicit `agentId`** (T-177-2). GET via `?agentId=<id>` query parameter or `x-openclaw-agent-id` header. PUT in request body. Returns `400` without it. Previously, missing-agentId calls silently routed into the service-default agent (whatever `OPENCLAW_AGENT_ID` env var pointed at, or `"main"`), which produced wrong attribution — observed bug: `main` agent reported "Projekt flowboard war aktiv" because it queried `/api/status` without a query parameter and got `dev-botti`'s state.
- **`AGENT_ID` server-default removed** (T-177-3). The dashboard service has no own agent identity. Outbound paths (task-complete notifications, promote webhooks, stale-check broadcasts) route based on the agent that triggered the action, not a static service default.
- **`GET /api/projects` no longer returns `activeProject`** (T-177-3). Multi-agent active state lives on per-agent rows; read `/api/agents` (list with `active_project` per agent) or `/api/status?agentId=<id>` for one. The React UI already used `/api/agents` as the source of truth (Sidebar).
- **External agents are first-class** (T-177-3). Non-OpenClaw runtimes (Codex, Cursor, Claude Code, scripts) can now claim tasks and activate projects under their own agent-id. The `flowboard_agents` row is lazily registered on first `PUT /api/status`. Discovery snippet for project repos lands separately (T-179).

**Migration for existing installs:**

If your dashboard's systemd unit has `Environment=OPENCLAW_AGENT_ID=<something>`, **remove that line** — it was an anti-pattern (bot-specific runtime identity bound to a service). The dashboard now requires no env-defined identity. After the edit:

```bash
systemctl --user daemon-reload
systemctl --user restart flowboard-dashboard
```

If your custom bots/scripts call `/api/status` or `PUT /api/status` without `agentId`, they will now get `400`. Update them to pass `agentId` (recommended) or use `?agentId=<id>` / `x-openclaw-agent-id` header. The bundled snippet (`snippets/AGENTS-trigger.md`) reflects the new contract — re-install with `flowboard plugins install --link` or via the doctor.

The bundled `templates/flowboard-dashboard.service` was already correct (no `OPENCLAW_AGENT_ID`); only fresh installs that copied it manually after editing need attention.

### v4.0.0 (2026-03-05) — Agent-Native Workflows + Idea Canvas
- **Idea Canvas (sticky notes + connections + clusters)** — Visual ideation space with auto-framing for connected notes
- **Canvas → Task Promote (Agent-Assisted)** — Select a note or cluster → send structured payload → agent creates tasks/specs/subtasks and cleans up notes
- **OpenClaw Webhook Session Bridge** — Promote delivery via `POST /hooks/agent` (fast, fire-and-forget, no CLI cold-start)
- **Parent Tasks + Subtasks UX** — Expand/collapse, progress indicator, delete flows support subtasks
- **Unified Delete Modal** — When a task has subtasks and/or a spec, modal shows checkboxes (delete spec, delete subtasks)
- **Mobile/touch hardening** — Fixed regressions around popovers, expand toggles, sort toggle, and canvas toolbar interactions
- **Security + robustness fixes (from review)**
  - XSS hardening in modals (escape user-provided titles)
  - Canvas note text length validation (prevents disk fill)
  - Correct byte-size checks for file writes (`Buffer.byteLength`)
- **Kanban UI fixes** — Priority popover rendered at body level (no clipping) + optimistic update revert on failure
- **Docs refresh** — New README pitch, updated screenshots, extracted `CHANGELOG.md`

### v3.1.0 (2026-02-27) - UX & Mobile Improvements
- **Delete files** - Remove files from `context/` and `specs/` directly in the dashboard
- **Spec pre-fill** - `POST /specs/:taskId` accepts optional content body for programmatic creation
- **Smart session log trimming** - project-context hook keeps only last 2 sessions (smaller context)
- **Shared UI components** - `ICONS` registry and `renderDeleteBtn()` for consistent UI
- **LAN access via custom hostname** - Configurable `LOCAL_HOSTNAME` env var for auth bypass
- **Kanban scroll preservation** - Scroll position kept when switching between tabs
- **Mobile fixes** - Ghost-tap prevention, file explorer rebuild, no-cache HTML header
- **Extended PROJECT.md template** - Scope, Project Files, context/ convention documented
- **env.example template** - Easier setup with documented environment variables

### v3.0.0 (2026-02-22) - Telegram Mini App + Remote Access
- **Telegram Mini App** - Access dashboard from Telegram via secure tunnel
- **Auth middleware** - HMAC-SHA256 initData validation + JWT session cookies
- **User allowlist** - Only configured Telegram user IDs can access
- **AUTH_ALWAYS mode** - Tunnel-agnostic auth (Cloudflare, ngrok, Tailscale, etc.)
- **Security hardening** - Rate limiting, CORS, CSP, X-Frame-Options, auth logging
- **Health endpoint** - `GET /api/health` for monitoring
- **Responsive mobile CSS** - Horizontal kanban scroll, sidebar overlay, touch-friendly cards
- **Mobile file explorer** - Navigation pattern (tree → preview → back button)
- **Telegram WebApp SDK** - Theme sync, viewport handling, haptic feedback
- **Single Source of Truth** - Git repo = live dashboard instance (canvas/ removed)
- **Templates** - Cloudflare config, systemd auth drop-in, .env.example

### v2.5.0 (2026-02-19) - Spec Files & Auto-Refresh
- **Spec file system** - Optional `specs/` folder for complex tasks with template scaffolding
- **Spec UI integration** - Lucide SVG badge on task cards (click to open, hover to create)
- **File auto-refresh** - File explorer auto-updates on create/modify/delete (fingerprint-based polling)
- **Auto-expand directories** - Opening a file via badge auto-expands parent dirs in tree
- **Deleted file handling** - Auto-opens first file when selected file is deleted
- **Priority popover fix** - Correct horizontal layout
- **Design guidelines** - Documented design system reference (Gateway Dashboard alignment)
- **Spec API** - `POST /api/projects/:name/specs/:taskId` for programmatic spec creation

### v2.4.0 (2026-02-15) - Modular Frontend
- **JavaScript module refactoring** - Separated Kanban and File Explorer into clean modules
- **Improved code organization** - utils.js, kanban.js, file-explorer.js
- **Better maintainability** - Clear separation of concerns
- **Enhanced documentation** - Updated architecture diagrams

### v2.3.0 (2026-02-14) - Production Ready
- **API-based project switching** - Dashboard + chat use same endpoint
- **Wake events** - Instant context switching without /new
- **project-context Hook** - Automatic BOOTSTRAP.md generation
- **Webhook integration** - System events to agent
- **End-to-end tested** - Dashboard + chat verified

### v2.2.0 (2026-02-14)
- File Explorer with tab system
- Markdown & JSON preview with syntax highlighting
- Inline file editing
- Context health tracking

### v2.1.1 (2026-02-14)
- Memory-flush integration for session persistence
- SESSION-STATE.md reminder after compaction

### v2.1.0 (2026-02-13)
- Dashboard systemd auto-start service
- Port 18790
- UI polish

### v2.0.0 (2026-02-12)
- Task management system with tasks.json
- Kanban Dashboard with drag & drop
- Task workflow rules
- Auto-task creation

---

## Philosophy

- 🎯 **Simplicity** - No unnecessary complexity
- 💰 **Low cost** - Efficient token usage
- 🔒 **Privacy** - Everything runs locally
- ⚡ **Automatic** - Self-maintaining

---

## License

MIT © 2026
