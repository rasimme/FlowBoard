# Environment Variables

All environment variables read by the FlowBoard server (`dashboard/server.js`), the project-context hook (`hooks/project-context/handler.js`), and the tooling (`snippets-doctor.js`, `install-trigger.mjs`, `migrate-tasks.js`, `hzl-service.js`). No secrets in this file. Mechanically asserted complete by `dashboard/test-docs-drift.js`.

## Networking

| Variable | Default | Component | Purpose |
|---|---|---|---|
| `FLOWBOARD_PORT` | `18700` | server, hook | TCP port the dashboard binds to. Hook reads it to call the local API. The default was `18790` before T-495 ([ADR-0041](../adr/0041-default-dashboard-port-18700.md)); that port is the OpenClaw Gateway port + 1, which the MCP Apps sandbox listener claims. `setup.mjs --update` pins `18790` into an existing service that never set this variable, so an update does not move a running install. |
| `PORT` | `18700` | hzl-service | **Legacy fallback** in `hzl-service.js` for the on-complete hook callback URL. `FLOWBOARD_PORT` takes precedence. Kept for backwards compatibility with environments that pre-date the rename; new deployments should set `FLOWBOARD_PORT` only. |
| `FLOWBOARD_HOST` | `127.0.0.1` | server | Bind address. Loopback-only by default. |
| `FLOWBOARD_BASE_URL` | `http://localhost:<FLOWBOARD_PORT>` | server, hook, install-trigger | Full dashboard API base URL. Takes precedence over `FLOWBOARD_API` and port-only defaults for discovery snippets and the project-context hook. |
| `FLOWBOARD_API` | `http://localhost:18700` | hook, install-trigger, tests | Legacy/full base URL consumers use to reach the dashboard. `FLOWBOARD_BASE_URL` takes precedence for new deployments; `/api/info` ignores this legacy variable and only advertises `FLOWBOARD_BASE_URL` or the runtime port. |
| `FLOWBOARD_GITHUB_TOKEN` | empty | github | GitHub token for the gh-* overview widgets (private repos, higher rate limit). Takes precedence over `GITHUB_TOKEN` and over a token stored via `PUT /api/settings/github-token`. |
| `GITHUB_TOKEN` | empty | github | Fallback GitHub token (same purpose, conventional name). |
| `OPENCLAW_GATEWAY_PORT` (alias `GATEWAY_PORT`) | `18789` | server | Port of the OpenClaw gateway used for outbound wake events. |
| `OPENCLAW_GATEWAY_URL` (alias `GATEWAY_URL`) | `http://127.0.0.1:18789` | server | Full gateway URL; takes precedence over the port-only form. |

## Storage paths

| Variable | Default | Component | Purpose |
|---|---|---|---|
| `OPENCLAW_WORKSPACE` | `~/.openclaw/workspace` | server, hzl-service, migrate-tasks | Workspace root used to locate the HZL DB, the task–spec links (`projects/<name>/specs/_index.json`) and legacy `ACTIVE-PROJECT.md`. Up to 5.4.3 the links and the policy ledger were in `projects/` of the program folder when this was unset; the first start without the variable takes over what is missing in the workspace and leaves the old files where they are (T-567). |
| `OPENCLAW_HOME` | `~/.openclaw` | snippets-doctor | Base directory for OpenClaw workspaces (used by the doctor to scan). |
| `FLOWBOARD_PROJECTS_DIR` | `~/.openclaw/projects` | server, hook | Where per-project files (`PROJECT.md`, `tasks.json`, `specs/`) live. |
| `FLOWBOARD_REPO` | `~/repos/FlowBoard` | hook | Path to the FlowBoard repo, used by the hook to load `dashboard/rules-api.js`. |
| `HZL_DB_PATH` | `<workspace>/.hzl/flowboard.db` | server | SQLite path for the HZL event store. |

## Feature flags

| Variable | Default | Purpose |
|---|---|---|
| ~~HZL_ENABLED~~ | ~~unset (off)~~ | **Removed in T-129-1.** HZL is always enabled now. |
| `HZL_INTEGRITY_STRICT` | unset (off) | Boot-time integrity check (see ADR-0018). When unset, a watermark regression is logged as a loud WARN and the service continues. When `true`, the service `process.exit(1)`s on regression — for setups that prefer hard fail-fast over silent operation on a rolled-back DB. To reset the baseline after a legitimate restore, clear the watermark manually: `DELETE FROM hzl_local_meta WHERE key LIKE 'integrity.%';` |
| `INTEGRITY_WEBHOOK_URL` | empty | Optional. On integrity regression at boot, the server `POST`s a JSON body to this URL: `{ message, regression, current, stored, host }`. The `message` field matches the OpenClaw gateway `/hooks/agent` contract; the structured fields ride alongside for monitoring tools. Empty disables the push channel — the stderr WARN block and `GET /api/health/integrity` remain the only signal. Adopters running Slack / Discord / PagerDuty wire a small relay (those surfaces expect `text` / `content` / `payload.summary` respectively). |
| `INTEGRITY_WEBHOOK_TOKEN` | empty | Bearer token sent with `Authorization: Bearer <token>` on the `INTEGRITY_WEBHOOK_URL` `POST`. Empty = unauthenticated request. |
| `AUTH_ALWAYS` | unset (off) | Forces auth middleware on every request (otherwise the loopback bypass applies, in any `NODE_ENV`). |
| `FLOWBOARD_ALLOW_LAN` | unset (off) | S-13 opt-in. When auth is enabled, `LOCAL_HOSTNAME` is set, and the server is bound to a non-loopback interface, this must be `true` to allow unauthenticated LAN clients (192.168.*/10.*) through the auth middleware. Default-off: setting `LOCAL_HOSTNAME` alone no longer enables the LAN bypass. Only enable on a fully trusted LAN; prefer `AUTH_ALWAYS=true`. |
| `FLOWBOARD_ALLOW_ACTIVE_PROJECT_FILE_FALLBACK` | unset (off) | Hook-only migration escape hatch. Set to `true` only during explicit legacy recovery if the FlowBoard API is unreachable and `ACTIVE-PROJECT.md` must be read once. Normal installs must leave this off so stale files cannot resurrect old project state during bootstrap or compaction. |

## Specify worker (T-262)

| Variable | Default | Purpose |
|---|---|---|
| `SPECIFY_WORKER_AGENT` | `main` | OpenClaw agent whose model and credentials answer Specify steps and [plan tasks](api/design.md#post-apiprojectsnamedesigntopicidplans) from a design topic. The agent's tools, workspace files and conversations are not used, nor is a CLI runtime such as Claude CLI (ADR-0050): the provider is asked with the credentials OpenClaw itself has, and an API key stored there or only in the environment of the Gateway can be billed. OpenClaw before 2026.8.1 can use only its own default agent; name it here if it is not `main`. |
| `SPECIFY_WORKER_TIMEOUT` | `90`, `180` for planning tasks | Per-step worker timeout in seconds; if set, it counts for planning tasks too. The OpenClaw CLI and everything it started are ended 15s after that. OpenClaw itself gives up on a model after about two minutes (newer versions: without new output), whatever is set here. |
| `SPECIFY_WORKER_ALLOW_TOOLS` | unset (off) | Set to `true` to run Specify steps as full `openclaw agent` turns, as before ADR-0050. The agent then reads untrusted notes with **all its tools**; only the prompt tells it not to act. For hosts where a run without tools is not possible, for example when the only login belongs to Claude CLI. Logged at startup. Planning tasks from a design topic never uses tools, whatever is set here (ADR-0051). |
| `SPECIFY_MAX_QUESTIONS` | `4` | Clarification question budget per Specify session (hard cap, server-enforced). Raise cautiously — beyond ~5 questions answer quality drops; prefer the proposal revise loop for complex topics. |
| `SPECIFY_OPENCLAW_CLI` | `openclaw` | Path to the OpenClaw CLI binary used by the worker adapter and for planning tasks. |
| `SPECIFY_WORKER_DISABLED` | unset (off) | Set to `true` to skip registering the OpenClaw CLI worker adapter at startup. Without an adapter, Specify sessions return a recoverable error (or the fallback proposal where allowed). No agent is asked to plan tasks either. |
| `SPECIFY_ALLOW_FALLBACK` | unset (off) | Dev/test opt-in: when no worker adapter is configured, serve the static single-task fallback proposal instead of an error. Also implied by `NODE_ENV=test`. Never enable in production — the fallback skips clarification entirely. |
| `SPECIFY_WORKER_MOCK` | unset | Test-only (`NODE_ENV=test`): path to a module exporting a scripted worker adapter, injected at startup. Used by `test-specify-clarify-regression.js`. |

## Authentication

| Variable | Default | Purpose |
|---|---|---|
| `JWT_SECRET` | empty | HMAC secret for issuing/verifying JWTs at `/api/auth`. Empty = auth disabled. |
| `ALLOWED_USER_IDS` | empty | Comma-separated Telegram user IDs allowed to authenticate. |
| `TELEGRAM_BOT_TOKEN` | empty | Primary bot token for Telegram-init-data verification (ordered position 1). Required before any additional token. |
| `TELEGRAM_BOT_TOKENS` | empty | Additional bot tokens, comma-separated (ordered positions 2+). Empty entries and duplicate tokens are startup errors. |
| `FLOWBOARD_TELEGRAM_AGENT_IDS` | empty | Required to enable auth: ordered 1:1 mapping for every configured token, primary agent first and then one per `TELEGRAM_BOT_TOKENS` entry. With the other auth prerequisites present, a missing/count-mismatched mapping stops startup; gaps, duplicates, and invalid agent IDs are always rejected without logging token values. |
| `FLOWBOARD_TRUSTED_PROXY_IPS` | empty | Comma-separated IP addresses or CIDRs for immediate proxy/tunnel peers whose `cf-ray` + `cf-connecting-ip` pair may be used for rate-limit identity. For local `cloudflared`, configure its loopback peer (`127.0.0.1,::1`) only when that listener is trusted; empty or invalid entries fail safe to the transport socket IP. |
| `FLOWBOARD_RATE_LIMIT_READ` | `300` requests/minute | Dashboard/API read-lane token rate. |
| `FLOWBOARD_RATE_LIMIT_CHECKPOINT` | `120` requests/minute | Agent checkpoint-lane token rate, isolated from reads and other mutations. |
| `FLOWBOARD_RATE_LIMIT_MUTATION` | `60` requests/minute | General API mutation-lane token rate. |
| `FLOWBOARD_RATE_LIMIT_AUTH` | `10` requests/minute | Auth-exchange lane token rate. Invalid or non-positive values use the default. |
| `FLOWBOARD_RATE_LIMIT_BURST` | `30` tokens | Additional bounded burst capacity applied independently to each lane/principal bucket. |
| `DASHBOARD_ORIGIN` | empty | Allowed CORS origin for browser clients (your public tunnel / Mini App URL). Its host name is also on the host allowlist (see `FLOWBOARD_ALLOWED_HOSTS`). |
| `OPENCLAW_HOOKS_TOKEN` (alias `HOOKS_TOKEN`) | empty | Shared secret required on `POST /api/hooks/task-complete`. Empty disables the endpoint. |
| `NODE_ENV` | unset | `production` with auth unconfigured: a loopback bind starts and warns that the dashboard is unauthenticated and loopback-only; a non-loopback bind fails closed at boot (`FATAL`), even with `FLOWBOARD_ALLOW_LAN=true`. Production also turns off the default request log (see `LOG_REQUESTS`). |

The three ordered lists form one bot-identity configuration. For example,
`TELEGRAM_BOT_TOKEN=<PRIMARY>`, `TELEGRAM_BOT_TOKENS=<SECOND>,<THIRD>`, and
`FLOWBOARD_TELEGRAM_AGENT_IDS=main,dev-agent,design-agent` map each signing bot
to the server-confirmed agent ID at the same position. Values shown here are
placeholders; keep real tokens in the service environment or credential store.

`POST /api/auth` treats supplied fresh Telegram init-data as authoritative even
when a session cookie exists. A valid payload reissues/rebinds the cookie to the
matched agent. Invalid, unsupported-bot, future-dated, or expired exchange data
returns a typed error and clears the old cookie rather than inheriting another
bot's session. Steady-state non-auth API calls may keep using an established
cookie after their originally valid WebApp init-data ages beyond five minutes.

## Embedding

| Variable | Default | Purpose |
|---|---|---|
| `FLOWBOARD_FRAME_ANCESTORS` | empty | Comma-separated list of additional origins allowed to embed the dashboard in an iframe (e.g. `http://127.0.0.1:18860,https://portal.example.net`). The native OpenClaw Control UI page does not frame the dashboard and does not need this. Each entry must be an absolute `http:`/`https:` origin — no path, query, or credentials; invalid entries are ignored with a startup warning that names them, never a crash. When at least one valid origin is configured, it is appended to the CSP `frame-ancestors` directive and `X-Frame-Options` is omitted (it cannot express more than one allowed ancestor; CSP `frame-ancestors` takes precedence in modern browsers). Unset or all-invalid: both headers are unchanged from the `'self' https://web.telegram.org` default. Only add origins you control. Persist it in the standard service with `setup.mjs --update --override-env FLOWBOARD_FRAME_ANCESTORS`. |

## OpenClaw Gateway facade

The OpenClaw plugin runs in the Gateway process and calls this dashboard over
loopback HTTP on the operator's behalf. See
[ADR-0040](../adr/0040-gateway-verified-principal-via-service-credential.md).

| Variable | Default | Purpose |
|---|---|---|
| `FLOWBOARD_SERVICE_TOKEN` | empty | Shared service credential between this dashboard and the OpenClaw FlowBoard plugin (`plugins.entries.flowboard.config.serviceToken`, ideally a SecretRef). At least 32 characters — generate with `openssl rand -hex 32`. A request presenting it as `Authorization: Bearer <token>` from a loopback peer is admitted even under `AUTH_ALWAYS=true`, and **only then** are the `X-FlowBoard-Gateway-Profile-Id` / `-Profile-Name` / `-Scopes` / `-Agent-Id` / `-Session-Key` headers read, so a task created from the Control UI is attributed to the Gateway-verified operator instead of the anonymous local operator. A token that is set but shorter than 32 characters is **ignored** with a named startup warning; unset leaves the facade attributing everything to `local:operator`. Treat it like a password: it lets its holder act as that operator. Persist it in the standard service with `FLOWBOARD_SERVICE_TOKEN=… node scripts/setup.mjs --update --override-env FLOWBOARD_SERVICE_TOKEN`; setup never prints the value and warns (by name) when it is too short. |
| `FLOWBOARD_SERVICE_TOKEN_ALLOW_REMOTE` | `false` | `true` accepts `FLOWBOARD_SERVICE_TOKEN` from non-loopback peers and through a Cloudflare tunnel, and logs a startup warning. Only for a Gateway behind a trusted TLS front-end; the plugin sends the token only to this machine or over `https`; a leaked token then acts as the operator from anywhere. Leave unset for the normal same-host install. |

## Telemetry

| Variable | Default | Purpose |
|---|---|---|
| `FLOWBOARD_HOOK_TELEMETRY` | unset | Hook only. `1` enables the per-run success log line; error logs stay ungated. |
| `FLOWBOARD_RULES_TELEMETRY` | unset | Server only. `1` enables per-request logging of the rules endpoints. |
| `LOG_REQUESTS` | unset | `true` logs every HTTP request. Implicitly enabled when `DEBUG` is set or `NODE_ENV !== 'production'`. |
| `DEBUG` | unset | Any truthy value enables verbose logging. |

## Operational

| Variable | Default | Purpose |
|---|---|---|
| `FLOWBOARD_MANAGED_AGENT_IDS` | empty | Comma-separated local OpenClaw-managed agent ids for this installation. Exact ids are accepted as managed identities; near-collision variants such as `<id>-main` are rejected so managed agents do not silently fork into phantom external identities. |
| `FLOWBOARD_KNOWN_AGENT_IDS` | empty | Comma-separated extra stable agent ids to classify as known without near-collision protection. Prefer `FLOWBOARD_MANAGED_AGENT_IDS` for OpenClaw-managed local agents. |
| `STALE_THRESHOLD_MINUTES` | `30` | Minutes of idle before a claimed task is considered stale by the cron sweeper. |
| `NOTIFICATION_WINDOW_MINUTES` | `60` | Minimum minutes between repeat stuck-task notifications for the same task in the cron sweeper. |
| `FLOWBOARD_NOTIFY_ON_COMPLETE` | `false` | When `true`, FlowBoard posts a `/hooks/wake` system event to the gateway each time a task is completed (non-destructive; no agent turn). Off by default — completions are visible in the dashboard and do not need to wake or notify anyone. |
| `FLOWBOARD_WAKE_AGENT` | `main` | Gateway default agent id nudged via `/hooks/wake` when its own actively claimed tasks go stuck. Only this agent is push-reachable session-safely; all other active owners are reminded through the transient board indicator + `/api/status` `attention`, while unowned incidents escalate to the operator. Replaces the removed FLOWBOARD_STUCK_WAKE_CHANNEL (T-434): stuck notifications never run `/hooks/agent` turns against live `agent:<x>:main` session keys anymore, because the gateway force-rolls the targeted key and wipes that conversation. |
| `FLOWBOARD_OPENCLAW_AGENT_IDS` | `main,claude-code,codex,cursor,cron-nightly` | Comma-separated OpenClaw agent ids used to classify stuck-task owners. Only `FLOWBOARD_WAKE_AGENT` is push-wake reachable; other classified owners use pull-based board attention. |
| `FLOWBOARD_NOTIFICATION_CHANNEL` | `telegram` | OpenClaw delivery channel used by FlowBoard agent notifications when posting to `/hooks/agent`. Required when multiple gateway channels are configured. |
| `FLOWBOARD_NOTIFICATION_TARGET` | empty | Delivery target / gateway session key for FlowBoard agent + stuck-task notifications (e.g. a Telegram chat id). If unset and exactly one `ALLOWED_USER_IDS` entry exists with `FLOWBOARD_NOTIFICATION_CHANNEL=telegram`, that id is used. |
| `FLOWBOARD_NOTIFICATION_TO` | empty | Legacy alias / recipient override for `FLOWBOARD_NOTIFICATION_TARGET`. |
| `STUCK_NOTIFICATION_CHANNEL` | `telegram` | Legacy alias for `FLOWBOARD_NOTIFICATION_CHANNEL`, kept for existing stuck-task notification deployments. |
| `FLOWBOARD_PROJECT_ACTIVITY_WINDOW_MINUTES` | `30` | Minutes a session or agent-wide project binding counts as active after its last heartbeat (`last_seen`). Drives `activity` in `GET /api/projects` and the dashboard snapshot (sidebar dot, start project). Live claims count regardless. Positive numbers only; anything else falls back to the default. Display only: bindings are not deleted (ADR-0044). |
| `FLOWBOARD_AGENT_IDLE_TTL_HOURS` | `48` | Hours an agent can be idle before its `active_project` is auto-cleared on read (`GET /api/agents`). An agent holding an active task claim is never auto-deactivated, and `GET`/`PUT /api/status` refresh the agent's heartbeat. Set very high to effectively disable. |
| `FLOWBOARD_ALLOWED_HOSTS` | empty | Server only (T-539, [ADR-0046](../adr/0046-host-allowlist-for-loopback-admission.md)). Comma-separated extra host names the dashboard answers for, e.g. `flowboard.lan,mybox.tailnet.example:8443`. Exact names, case-insensitive; `name:port` matches only that port, a bare name any port; no scheme, path, or wildcard (invalid entries are ignored with a startup warning). Always allowed without it: `localhost`, `127.0.0.0/8`, `[::1]` (any port), any IP literal, and the host names of `DASHBOARD_ORIGIN`, `FLOWBOARD_BASE_URL`, `FLOWBOARD_API` and `LOCAL_HOSTNAME`. Any other `Host` gets `421 HOST_NOT_ALLOWED` with no data (DNS-rebinding protection). Needed when you reach the dashboard through another name (MagicDNS, `/etc/hosts` alias, a proxy that sets its own `Host`, a plugin `dashboardBaseUrl` with a custom name). Persist it with `FLOWBOARD_ALLOWED_HOSTS=… node scripts/setup.mjs --update --override-env FLOWBOARD_ALLOWED_HOSTS`. |
| `FLOWBOARD_DEV_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` outside `NODE_ENV=production`, empty in production | Server only (T-540). Comma-separated exact browser origins (scheme, host, port) trusted like the dashboard's own loopback origin for writes and credentialed CORS, e.g. the Vite dev server. A loopback origin on any other port is a different web app and is refused (`403 Origin not allowed`, no CORS). Set it to an empty value to trust only the dashboard's own port. |
| `LOCAL_HOSTNAME` | empty | Hostname the dashboard advertises in `/api/info` for self-discovery from outside loopback; with `FLOWBOARD_ALLOW_LAN=true` and a non-loopback bind, an exact matching private-LAN `Host` can use the explicit LAN bypass. |
| `FLOWBOARD_ENABLE_SELF_UPDATE` | `false` | Server only. When `true`, enables the in-dashboard self-update via `POST /api/update/run` (which requires typed confirmation from the UI). Defaults to disabled for safety; operators should explicitly set this to allow published installs to self-update. The CLI path (`node scripts/setup.mjs --update`) remains available regardless. See README § Updates (T-417-6). |
| `FLOWBOARD_ENABLE_DASHBOARD_SNAPSHOT` | `true` | Server and dashboard UI. Set to `false` and restart FlowBoard to manually roll back the T-445 snapshot lane; the dashboard uses the pre-T-445 independent reads until the flag is restored. The snapshot endpoint returns `503 DASHBOARD_SNAPSHOT_DISABLED` while disabled. |
| `FLOWBOARD_UPDATE_DRY` | unset | When set, `POST /api/update/run` returns 202 without spawning `setup.mjs --update` (no rebuild/restart). Used by tests for the in-dashboard self-update flow (T-353). |

## Tests

| Variable | Default | Purpose |
|---|---|---|
| `FLOWBOARD_TEST_BROWSER` | first of Microsoft Edge, Chrome and Chromium found in its usual place (macOS: Edge) | Path of the browser the tests use. `none` leaves the browser tests out on purpose, as the CI job without a plugin build does. |
| `CI` | unset | Set by CI services. A browser test that cannot run is then a failure instead of a notice. |

## Hook-only

| Variable | Default | Purpose |
|---|---|---|
| `FLOWBOARD_HOOK_TELEMETRY` | unset | See Telemetry. |
| `FLOWBOARD_REPO` | `~/repos/FlowBoard` | See Storage paths. |
| `FLOWBOARD_PORT` | `18700` | Hook reads this to construct the local API URL. |
| `FLOWBOARD_PROJECTS_DIR` | `~/.openclaw/projects` | See Storage paths. |
| `FLOWBOARD_ALLOW_ACTIVE_PROJECT_FILE_FALLBACK` | unset | See Feature flags. |
| `FLOWBOARD_HOOK_FETCH_TIMEOUT_MS` | `2000` | Per-attempt timeout (ms) for the hook's calls to the local FlowBoard API. |
| `FLOWBOARD_HOOK_FETCH_RETRIES` | `2` | Extra retries (after the first attempt) on a transient API failure (connection refused during a KeepAlive restart, or a 5xx). Backoff: 150/400/800 ms. Rides out brief server restarts so a transient miss does not surface as a failed tool call. |

## Node defaults

| Variable | Source | Purpose |
|---|---|---|
| `HOME` | shell | Used to compute default storage paths. Always set on a real Linux session. |

## Deprecated

| Variable | Status | Notes |
|---|---|---|
| `OPENCLAW_AGENT_ID` | Deprecated 2026-04-30 (ADR-0003) | The server no longer routes by this value. The variable still appears in the startup log for diagnostics; setting it has no functional effect. Operators should remove it from systemd unit files. |

## See also

- [ADR-0003](../adr/0003-dashboard-has-no-agent-identity.md) — why `OPENCLAW_AGENT_ID` was removed from routing
- [ADR-0004](../adr/0004-disk-bootstrap-is-non-authoritative.md) — `FLOWBOARD_HOOK_TELEMETRY` rationale
