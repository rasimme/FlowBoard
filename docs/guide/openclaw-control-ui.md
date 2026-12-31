# FlowBoard inside OpenClaw (native Control UI page)

FlowBoard can appear as its own page in the OpenClaw **Control UI** — the
Gateway's own web interface — instead of only as a separate dashboard tab. The
page is the FlowBoard dashboard itself, running natively in the Control UI:

- the same **Overview**, **Design**, **Tasks** and **Files** tabs, the project
  list, search, the task detail panel, Specify, export and import;
- the same code as the standalone dashboard, so a feature that works there
  works here;
- the Control UI's look: the page follows the theme you chose in OpenClaw
  (light, dark or custom) and has no header of its own.

Beside a chat, FlowBoard shows [what this conversation is about](#beside-a-chat)
and what waits for you there, and a small sign above the chat says so.

On the page of a design topic, **Discuss with agent** opens a
[new conversation](how-to/read-design-topics.md#discuss-a-topic-with-an-agent)
with a prepared text. This needs an OpenClaw sign-in that may write.

This is an opt-in lab feature of OpenClaw. The standalone dashboard is
unchanged and remains the complete product; the `agent:bootstrap` hook works on
every supported OpenClaw version regardless of what this page does.

## Requirements

| You need | Why |
|---|---|
| OpenClaw **2026.9.2 or newer** | Feature plugins and native Control UI pages do not exist before that. The page is verified on 2026.10.9. |
| The **Custom plugin UI** lab, enabled | OpenClaw does not load plugin-provided browser code unless you turn it on. |
| The Control UI opened over **HTTPS or `http://127.0.0.1:<port>`** | Native plugin assets need a secure context; plain HTTP on a LAN address cannot load them. |
| A running FlowBoard dashboard and the `dashboardBaseUrl` plugin option | The page has no data of its own. The Gateway reads and writes your dashboard on the page's behalf, so it has to know where the dashboard is. |
| `FLOWBOARD_SERVICE_TOKEN` (recommended) | Attributes what you do here to *you* rather than to an anonymous local caller. |

On an older OpenClaw, or with the lab off, nothing breaks: the sidebar entry
simply is not there, FlowBoard keeps running as the hook plus the standalone
dashboard.

## Turn it on

1. In the Control UI, open **Settings → Labs** and enable **Custom plugin UI**.
   The config equivalent is:

   ```json5
   { gateway: { controlUi: { experimental: { customPlugins: true } } } }
   ```

2. Reload the browser tab. From 2026.9.6 the Gateway applies the lab flag
   through live config reload and open pages refresh their plugin views; on
   2026.9.2–2026.9.5, restart the Gateway first.
3. Point FlowBoard at your dashboard and give it the service credential, for
   example:

   ```bash
   openclaw config set plugins.entries.flowboard.config.dashboardBaseUrl http://127.0.0.1:18700
   ```

   Store `serviceToken` as a secret reference rather than inline — it is the
   same value as the dashboard's `FLOWBOARD_SERVICE_TOKEN`. For example, with
   the token in a private JSON file (`chmod 600`, one hard link, owned by the
   Gateway user) such as `{"flowboard": {"serviceToken": "<64 hex chars>"}}`:

   ```json5
   {
     secrets: {
       providers: {
         flowboard: { source: "file", path: "~/.config/flowboard/secrets.json", mode: "json" },
       },
     },
     plugins: {
       entries: {
         flowboard: {
           config: {
             serviceToken: { source: "file", provider: "flowboard", id: "/flowboard/serviceToken" },
           },
         },
       },
     },
   }
   ```

   Any SecretRef source the Gateway supports works (`env`, `file`, `exec`,
   `store`; see OpenClaw's *Secrets* docs). The Gateway resolves the reference
   when it loads the plugin, and `openclaw config get` shows only the
   reference, with its `id` redacted. A plain string of at least 32 characters is still accepted, and
   is what OpenClaw versions before 2026.9 need — they cannot resolve a
   SecretRef, and the native page that uses the token needs 2026.9.2 or newer
   anyway. FlowBoard never sends a reference that reached it unresolved: it
   logs a warning without the reference, and operations fall back to the local
   operator.
4. Give the dashboard service the same token. For the standard per-user
   service (launchd/systemd) created by `setup.mjs`:

   ```bash
   FLOWBOARD_SERVICE_TOKEN=<the serviceToken value> \
     node scripts/setup.mjs --update --override-env FLOWBOARD_SERVICE_TOKEN
   ```

   Generate the token once (`openssl rand -hex 32`) and keep it out of shell
   history, for example by reading it from the file your secret reference
   points at.

   Setup writes it into the owner-only service definition, restarts the
   dashboard, and never prints the token; later `--update` runs keep it. A
   token shorter than 32 characters is reported and ignored by the dashboard.
   With a custom supervisor, set the variable there instead.
5. Open **FlowBoard** in the Control UI sidebar.

## What the page is

The page is the dashboard, so the dashboard's own documentation applies:
[Kanban](../concepts/kanban.md), [Idea Canvas](../concepts/idea-canvas.md),
[Specify](../concepts/specify-workflow.md) and the
[how-to guides](how-to/). What differs inside the Control UI:

- **No FlowBoard header.** The Control UI already has one. Search moves to the
  tab bar; the project list stays on the left. In a
  narrow window it lies over the page and is closed until you open it.
- **The theme is OpenClaw's.** All colours, borders and radii come from the theme
  you chose there, light, dark or made by you: main buttons, progress and the
  status of tasks are in its accent colour, and letters on it stay readable. If you
  choose another theme, FlowBoard follows at once. Only the colours of agents and of
  notes on the canvas are its own. In the browser and in Telegram FlowBoard keeps
  its red.
- **The page has all the room.** It reaches to the edges of the place OpenClaw has
  for pages. OpenClaw's own header stays free, and so do its buttons at the top
  left while its navigation is closed.
- **Data goes through the Gateway.** The browser never talks to the dashboard
  port. Every request travels over the Control UI's own Gateway connection and
  the Gateway forwards it to your dashboard (see
  [ADR-0042](../adr/0042-gateway-api-passthrough-for-native-dashboard.md)).

- **HTML prototypes run here too**, under the same condition as in the standalone
  dashboard (see [Try a prototype](how-to/read-design-topics.md#try-a-prototype)). The
  plugin serves the empty page they run in at `/plugins/flowboard/prototype-frame`,
  without a sign-in and without anything to configure. If a proxy in front of the
  Gateway does not pass that path on, prototypes show their preview image.

### What is not available here

- **Updating FlowBoard.** The self-update action is deliberately not forwarded
  by the Gateway. Update from the standalone dashboard or the command line.
- **Very large exports and imports.** One request or answer through the Gateway
  is limited to 16 MiB. A project bundle above that size, usually one with many
  images of design topics, has to be exported or imported in the standalone
  dashboard, which accepts up to 72 MB. The dialogs say so and name its address.
- **Signing in to the dashboard.** The page uses your Control UI session. The
  dashboard's own sign-in (for example Telegram) plays no role here.

## Deep links

The page's own URL carries what you are looking at:

| Parameter | Meaning |
|---|---|
| `p.project=<project>` | The project to show. |
| `p.task=<id>` | The task to open (needs `p.project`). |
| `p.topic=<id>` | The design topic to open, such as `D-002` (needs `p.project`). |
| `p.element=<id>` | The part of the topic to go to (needs `p.topic`). |

Opening a link with a task selects that project and opens the task's detail
panel, so a link you share and a reload land on the same task. While a design
topic is open, the page puts it into the URL itself, and the back button leads
to where you were. After going back from a topic, the forward button can lead to
the tab you were on before the topic instead of the one after it. A link to
something that is not there says so. The
standalone dashboard understands the same parameters without `p.`:
`?project=my-app&topic=D-002&element=loan`. The view beside a chat uses the
same links.

## Beside a chat

**The view.** In the side panel of a conversation, choose **FlowBoard**. It shows
one thing: what this conversation is about right now.

1. **What waits for you**, first what is about the topic and the tasks of this
   conversation, then the rest of its project: questions, deviations from the
   design, assumptions, topics to approve, and single tasks in review. With more
   than one it says **1 of 2**, and the arrows lead to the others.
2. Otherwise **the task the agent works on here**: how long, how far its main task
   is, the last report, what comes next, and the design topic, small.
3. Otherwise **the design topic** of the conversation: that of its last task, or
   the one it was opened for with **Discuss with agent**.

You answer right there, with the same words and rules as under **Design**. One tap
saves an answer only if its text and what follows from it were in sight. If not,
the button ends with "…" and opens the same dialog as under **Design**. What you
have typed stays, also if something changes meanwhile or you close the panel.
Task, topic and project open on the FlowBoard page with a click.

A task that refers to a topic is approved with the topic. As long as somebody
works on that topic, or its result is compared next, its tasks in review do not
ask for you one by one. If nobody has compared or gone on with a topic of this
conversation for half an hour since it was built, it is offered for approval as the
last thing that waits, and the view says that nobody has compared it. The same goes
for a topic with a task in review whose conversation is not known. It never hides a
task the agent works on, and such topics of the rest of the project wait on the
overview and in the tab **Design** only.

If a task or the comparison changes while you press **Looks good**, nothing is
approved. The view says so and shows how it is now.

**The sign.** Above the conversation stands **FlowBoard · 1 waiting**, or only
**FlowBoard** with a quiet dot if nothing waits. The task in front counts as well
while it is blocked, unless it only waits for other tasks. The sign opens the view. The view never
opens by itself. Without a project in the conversation there is no sign, and the
view says why it is empty. Opening the view from the sign needs OpenClaw
2026.10.1 or newer; before that the sign only says what there is, and you choose
**FlowBoard** in the side panel.

**Whose task is it?** A task belongs to the conversation that took it over, or
that last recorded a checkpoint on it or completed it, so two conversations of
the same agent show their own tasks. If an agent continues work in a conversation
that has no task yet, it takes over the running one, and the task moves there. If a subagent takes a task over, it shows up
in the conversation that started the subagent. Tasks for which no conversation is
known, such as those of an agent that sends no session key, are shown in every
conversation of that agent in the project.

**If you used the "Needs me" widget:** it is gone since this version. A widget
that was pinned to a dashboard stays there, and OpenClaw shows "Widget from
disabled plugin flowboard" in its place. The plugin is not disabled; select
**Delete** in the widget. What waits across projects is on the overview of
the FlowBoard page and in the project list.

## Checkpoints without reminders

Agents forget to record checkpoints. On OpenClaw 2026.9.2 or newer the plugin
helps in two ways, neither of which changes the project context an agent
receives (so the model's prompt cache is unaffected):

- **Checkpoint on commit** (on by default). When an agent runs a successful
  `git commit` whose subject contains the id of a task it holds, such as
  `fix: retry upload (T-123)`, FlowBoard records a checkpoint
  `Commit <sha>: <subject>` on that task. Nothing happens for a task the agent
  does not hold, or in a session that is not bound to the task's project. Turn
  it off with:

  ```bash
  openclaw config set plugins.entries.flowboard.config.commitCheckpoints false
  ```

- **Reminder before finishing** (off by default). When an agent is about to
  finish while one of its claims has had no checkpoint for longer than the
  stale threshold, it is asked for one more pass to record a checkpoint, or to
  complete or release the task. This happens at most once per run and costs
  one extra model pass. The reminder only appears in a session that is bound
  to the task's project — claiming a task binds the session — and never in a
  subagent run, so other sessions of the same agent are left alone. OpenClaw only lets a plugin do this with conversation
  access, so it needs two settings:

  ```bash
  openclaw config set plugins.entries.flowboard.config.finalizeReminder true
  openclaw config set plugins.entries.flowboard.hooks.allowConversationAccess true
  ```

  Without the second setting OpenClaw blocks the hook and logs a warning;
  everything else keeps working. The reminder does not run when you stop a
  run yourself.

Agents outside OpenClaw have no such hooks. For them, and as the backstop for
everyone, stalled claims still show up in the overview and the stall
detection.

## Other things worth knowing

- **Refreshing.** The page refreshes when something changes. While a
  FlowBoard page is open, the plugin checks the project list about every 10
  seconds and the project on screen every 5 seconds, and notifies the page
  only when something actually moved — a task another agent moves appears
  within a few seconds, without a reload. As a safety net the page also
  reloads every 30 seconds while it is visible, and every 10 seconds while
  design topics are on screen, because nobody announces an edit of their
  files.
  Beside a chat, FlowBoard looks for changes every 10 seconds, and every 30 with
  only the sign. If nothing has changed, the answer is empty.
- **Nothing is polled when nobody is watching.** The check runs only while a
  Control UI client has the plugin loaded. What is beside a chat asks for nothing
  while it is hidden or the browser tab is in the background.
- **Permissions.** Reading uses your `operator.read` scope and every write
  uses your `operator.write` scope. FlowBoard applies its own rules on top;
  the Gateway scope is a ceiling, not a FlowBoard role. Every write is
  recorded against your signed-in OpenClaw profile, not against the Gateway.
- **Trust.** Native plugin UI is *not* sandboxed: it runs with your Control UI
  authority. That is why the lab exists and why it is off by default. See
  [SECURITY.md](../../SECURITY.md) and
  [ADR-0037](../adr/0037-trusted-collaborators-and-native-control-ui.md).

## Turn it off

- **Just this page:** disable **Settings → Labs → Custom plugin UI**, then
  reload the tab. The hook and the standalone dashboard keep working.
- **The whole integration:** `openclaw plugins disable flowboard` (or
  `uninstall`). The dashboard is a separate service and keeps running either
  way.

## See also

- [OpenClaw Integration](../concepts/openclaw-integration.md) — how the hook,
  the dashboard and this page fit together
- [Troubleshooting](how-to/troubleshooting.md) — hook not registered, context
  not ready, remote auth
- [Manage projects](how-to/manage-projects.md) — what activating a project does
