# Troubleshooting

Common issues and how to resolve them. If something here doesn't match what you see, check the [README](../../../README.md) and [concepts](../../concepts/).

## The agent doesn't pick up project context

FlowBoard delivers context through the `project-context` hook. Verify it's registered:

```bash
openclaw hooks info project-context
# Expect: ✓ Ready, source openclaw-managed, subscribed to agent:bootstrap
```

If it's missing, re-run the install step in the [install guide](../install.md#2-register-the-hook-with-openclaw). Use the context already supplied to your own run when it contains `# Active Project:` or `# No Active Project` plus `## Identity`; do not fetch status/bootstrap again. When that context is absent, check status with this run's session key if known, then fetch `/api/projects/<project>/rules` and `/api/projects/<project>/files/PROJECT.md` (JSON `content`). The full bootstrap remains a large compatibility fallback. External-agent triggers retain their bootstrap startup path until their separate migration.

## “Context not ready”

An agent should wait for `contextReady === true` before fetching context, polling briefly (a few attempts, ~500 ms apart) and then reporting a blocker rather than guessing. A persistent failure usually means the server can't read the project's files or the HZL store — check the dashboard health and the server logs.

## “FlowBoard is locked”

`flowboard-cache.db` is missing or was made anew, although `flowboard.db` has the
history of your board. Earlier versions showed an empty board then. FlowBoard now
refuses every request with `503 CACHE_DATABASE_LOST`, also `/api/health`, and
changes no data. The log names both files.

The file is not rebuilt, because the events do not have everything: projects and
their settings, agent and session bindings, a stored GitHub token, queued hook
deliveries, and a part of the state of the tasks are only in it. To get the board
back:

1. Stop FlowBoard and move all files that are there now to another folder:
   `flowboard.db` and `flowboard-cache.db`, each with its `-wal` and `-shm` file.
   None may stay. SQLite mixes a `-wal` file left behind into the restored data,
   and FlowBoard gives task ids twice then.
2. Restore `flowboard.db` and `flowboard-cache.db` together, from the same backup,
   each with its `-wal` file if the backup has one. Changes made after that backup
   are not in it.
3. Start FlowBoard again.

Without a backup, keep `flowboard.db` with its `-wal` file: together they have the
whole history of the tasks. To begin an empty board, move all of these files to
another folder. If an earlier version was used after the loss and new tasks were
made with it, FlowBoard cannot notice the loss any more: the old board is missing
without a message, and the same steps bring it back, without the new tasks. If you moved the database yourself,
check that `HZL_DB_PATH` and `OPENCLAW_WORKSPACE` point to the place of both files.

## The dashboard still shows the old version after updating

The running service serves the last build. Apply the update (rebuild + restart) — see [Update FlowBoard](update-flowboard.md).

FlowBoard also checks whether the served dashboard bundle is older than the
installed source. If the page shows a warning that the UI bundle is behind,
the source update succeeded but the running build did not: rebuild the
dashboard and restart the service. Reload the page after the service is back.
If the warning remains, verify that you updated and rebuilt the same FlowBoard
installation that the running service uses.

## Setup says `--update` requires an existing standard service

`--update` is deliberately separate from first install so a typo cannot create
a new service with new defaults. Run `node scripts/setup.mjs` once to create the
standard service. Use `--update` only after that. Custom supervisors are not
rewritten by setup.

## The dashboard does not start automatically

On macOS, verify that the standard launchd job is loaded:

```bash
launchctl print gui/$(id -u)/ai.openclaw.flowboard-dashboard
```

This direct operator command can display the job environment, including
secrets; do not paste its raw output into tickets or chat. Setup itself discards
all `launchctl print` output and reports only success/failure. The plist keeps
both `RunAtLoad` and `KeepAlive`. Its owner-only log is
`~/Library/Logs/FlowBoard/flowboard-dashboard.log`; setup no longer points
launchd at a shared `/tmp` file. On Linux, verify and restart the user unit:

```bash
systemctl --user is-enabled flowboard-dashboard
systemctl --user restart flowboard-dashboard
systemctl --user status flowboard-dashboard
journalctl --user -u flowboard-dashboard.service -n 100 --no-pager
```

`setup.mjs` checks the loaded/enabled state and then polls
`http://127.0.0.1:<FLOWBOARD_PORT>/api/health`. It does not print service
environment values; inspect configuration locally with appropriate care.

## Remote access returns 401 / a sign-in error

On localhost the dashboard is trusted and open. Over a tunnel or LAN it
**fails closed** unless authentication is fully configured:
`TELEGRAM_BOT_TOKEN`, the exact ordered `FLOWBOARD_TELEGRAM_AGENT_IDS` mapping,
`JWT_SECRET`, `ALLOWED_USER_IDS`, and `DASHBOARD_ORIGIN` must all be set (see
the [Remote access](remote-access.md)
guide). Additional tokens in `TELEGRAM_BOT_TOKENS` need additional agent IDs
at the same positions. A missing value means no one is allowed in.
For ngrok, Tailscale, or another non-Cloudflare tunnel, set `AUTH_ALWAYS=true`:
those proxies do not provide FlowBoard's `cf-ray` routing marker, so the
loopback shortcut must be disabled explicitly.

Startup errors such as `TELEGRAM_AGENT_MAPPING_COUNT`,
`TELEGRAM_AGENT_MAPPING_DUPLICATE`, or `TELEGRAM_AGENT_ID_INVALID` identify the
configuration field and list position without printing bot tokens. During a
Mini App exchange, `TELEGRAM_BOT_NOT_SUPPORTED` means no configured bot signed
the supplied fresh init-data; `TELEGRAM_INIT_DATA_EXPIRED` means the Mini App
must be reopened. Fresh init-data is checked before a cookie: invalid or
cross-bot data cannot inherit another bot's session, and FlowBoard clears both
session-cookie paths on rejected `/api/auth` exchanges.

The dashboard distinguishes this from an empty installation: HTTP 401/403 shows
a blocking **Sign-in required** screen instead of `No projects`. Open FlowBoard
from the Telegram bot again to refresh its signed init-data and session cookie,
then use **Retry**. If the error remains, verify the ordered bot mapping,
allowed user ID, and tunnel URL on the server.

During setup/update, a partial remote configuration emits a warning naming only
the missing variables. Existing launchd/systemd auth and custom variables are
merged into the replacement service definition; `JWT_SECRET` is not rotated
unless `--rotate-secret` is passed explicitly. If a shell variable conflicts
with persisted service configuration, update preserves the persisted value.
Use `--override-env NAME` only for a deliberate main-unit change. For systemd
drop-ins and `EnvironmentFile=` sources, edit the owner file instead.

`FLOWBOARD_TRUSTED_PROXY_IPS` is only for rate-limit identity. Set it to the
immediate, exclusively trusted proxy peer (for local `cloudflared`, usually
`127.0.0.1`/`::1`); an unset or invalid value safely falls back to the socket
address. It never grants authentication, and a routable client network must
never be listed.

## Requests answer `421` / `HOST_NOT_ALLOWED`

Since v5.4.3 the dashboard answers only for host names it knows, so a web
page cannot reach it through DNS rebinding. Allowed without configuration:
`localhost`, `127.0.0.1` (any `127.x` address), `[::1]`, any IP address, and
the host names in `DASHBOARD_ORIGIN`, `FLOWBOARD_BASE_URL`, `FLOWBOARD_API`
and `LOCAL_HOSTNAME`. If you open the dashboard (or point the plugin's
`dashboardBaseUrl`) at another name, such as a Tailscale name, an
`/etc/hosts` alias, or a proxy that sends its own `Host`, add that name:

```bash
FLOWBOARD_ALLOWED_HOSTS=flowboard.lan node scripts/setup.mjs --update --override-env FLOWBOARD_ALLOWED_HOSTS
```

The dashboard log names each refused host once (`[host-guard]`). See
[`FLOWBOARD_ALLOWED_HOSTS`](../../reference/env-vars.md).

## A task id ends in `.dup_…`

Two tasks of that project are stored with the same id, left over from an
earlier version. Nothing is lost: one is shown under the id, the others with
a `.dup_…` suffix, and the dashboard log names each case on start
(`DUPLICATE flowboard.id`). Move the `.dup` task to another project (and back,
if you like) or make it a subtask of another task; it then gets an ordinary id.
Details: [Duplicate task ids](../../reference/api/tasks.md#duplicate-task-ids).

## `403 Origin not allowed`

A browser app on another local port (a local reverse proxy or a dev server)
is only trusted as an origin if it is listed. Set `FLOWBOARD_DEV_ORIGINS` to
its origin, for example:

```bash
FLOWBOARD_DEV_ORIGINS=http://localhost:3000 node scripts/setup.mjs --update --override-env FLOWBOARD_DEV_ORIGINS
```

Without it only the dashboard's own port (and, outside production, the Vite
dev server on port 5173) counts as local.

## The dashboard does not start: port already in use

The service log shows `Failed to listen on http://127.0.0.1:<port>: port <port> is already in use`.
If the port is the OpenClaw Gateway port + 1 (`18790` for the default Gateway),
the OpenClaw MCP Apps sandbox listener (`mcp.apps.enabled`) owns it. Fix one of:

- Move FlowBoard: `FLOWBOARD_PORT=18700 node scripts/setup.mjs --update --override-env FLOWBOARD_PORT`, then point the hook at it (`openclaw config set plugins.entries.flowboard.config.dashboardPort 18700`, or unset it to use the default).
- Move the sandbox: `openclaw config set mcp.apps.sandboxPort <free port>` and restart the Gateway.

Any other port: another process (often a second FlowBoard) holds it; stop it or choose a different `FLOWBOARD_PORT`.

## The dashboard is offline or reports a server error

An unreachable service shows **FlowBoard is offline**; an HTTP 5xx or invalid API response shows **Dashboard service error**. A request that does not finish within 10 seconds is aborted and shows **FlowBoard took too long to respond**. Use **Retry** after restoring the connection or service; Retry is also available during the initial loading screen.

If the dashboard had already loaded, FlowBoard keeps the last valid board visible and shows a persistent error banner — a failed poll never replaces projects or tasks with an empty list. Task-only refreshes cannot hide a global projects/agents/status failure.

`No projects` means something different: `/api/projects` completed successfully with HTTP 2xx and returned a schema-valid empty project list.

## Specify says that a step cannot run without tools

Specify asks a model of your OpenClaw without giving it tools, because it reads
notes anyone may have written. The message names what is missing:

- **OpenClaw has no credentials of its own for this model.** The only login
  belongs to another program, for example Claude CLI, which can only run full
  agent turns. Sign in to the provider with `openclaw models auth`, or set
  `SPECIFY_WORKER_AGENT` to an agent whose model has credentials in OpenClaw.
- **This OpenClaw version can run only its default agent without tools.** Update
  OpenClaw to 2026.8.1 or newer, or set `SPECIFY_WORKER_AGENT` to the default agent
  the message names. Specify then uses the model and credentials of that agent.

If neither is possible, `SPECIFY_WORKER_ALLOW_TOOLS=true` brings back full agent
turns. The agent then reads the notes with all its tools, so use it only with
notes you trust.

## See also

- [Getting started](../getting-started.md)
- [Update FlowBoard](update-flowboard.md)
