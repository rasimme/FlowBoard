# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 5.x     | ✅ Active  |
| < 5.0   | ❌ No patches |

**OpenClaw host compatibility.** The `agent:bootstrap` hook and the standalone dashboard support
OpenClaw hosts from 2026.6.6 upward and run without OpenClaw at all. The optional native Control UI
page additionally requires host **2026.9.2 or newer** and an operator-enabled Gateway lab flag — see
*OpenClaw Control UI integration* below for what that surface is and how to turn it off.

## Reporting a Vulnerability

If you discover a security issue, please **do not** open a public issue.

**Preferred:** Open a [private security advisory](https://github.com/rasimme/FlowBoard/security/advisories/new) on GitHub.

Please include:
- Description of the vulnerability
- Steps to reproduce
- Potential impact

We aim to respond within **72 hours** and will coordinate disclosure with you.

---

## Threat model & trust boundary

FlowBoard is a **local-first, single-operator** tool. It runs a long-lived local
HTTP service (the dashboard API) that an operator and their own agents use to
coordinate projects, tasks, a canvas, and the Specify workflow.

- **Default bind is loopback only** — `FLOWBOARD_HOST` defaults to `127.0.0.1`,
  so the API is not reachable off-host out of the box.
- **The trust boundary is the loopback interface.** A request arriving on
  `127.0.0.1`/`::1` is treated as the trusted operator who already controls the
  machine and the agents running on it. This is the same trust model as any
  local dev server (Vite, Jupyter, a local database).
- **Out of scope by design:** defending one local OS user against another
  process running *as that same user*. If something can already execute code as
  you on your machine, it has your local services too — that is the OS's
  boundary, not FlowBoard's.
- **In scope:** never silently widening that boundary. There is no `0.0.0.0`
  default, no auth-bypass on network exposure, and the one optional LAN path is
  off unless you explicitly opt in (see below).

- **Only requests addressed to this dashboard are answered (DNS rebinding,
  T-539, ADR-0046).** A hostile web page can re-point its own host name at
  `127.0.0.1` and make the operator's browser send same-origin requests over
  loopback. The dashboard therefore checks the `Host` header before anything
  else and answers only for loopback names (`localhost`, `127.0.0.0/8`,
  `[::1]`), IP literals, the host names of `DASHBOARD_ORIGIN`,
  `FLOWBOARD_BASE_URL`, `FLOWBOARD_API`, `LOCAL_HOSTNAME`, and
  `FLOWBOARD_ALLOWED_HOSTS`; anything else gets `421` with no data. A request
  without `Host` is answered only from a loopback peer without browser
  markers. As defense in depth, API reads marked `Sec-Fetch-Site: cross-site`
  are refused unless they come from an origin the CORS policy already trusts,
  and writes with a foreign `Origin` are refused for every non-safe method.
  Local agents still need no credential.

**Deploying beyond a trusted single-user machine?** Set `AUTH_ALWAYS=true` and
configure authentication (below) *before* exposing the dashboard. Treat any
local process that can reach the API port as able to read, mutate, or delete
FlowBoard project data and to assert any agent-id.

## Authentication & network posture

All `/api/*` routes pass through one auth middleware (`telegramAuthMiddleware`
in `dashboard/server.js`); only `/api/health` and `/api/info` are public. The
middleware fails closed:

- **Tunnelled / external** (Cloudflare `cf-ray` header present) → must present a
  valid session, else `403`. If auth is not configured, external requests are
  rejected outright. Other tunnels and reverse proxies that connect from this
  machine are not recognized as such: set `AUTH_ALWAYS=true` with them, unless
  they do the login themselves.
- **Non-loopback source IP, auth not configured** → `403` (no implicit trust of
  arbitrary hosts).
- **Direct loopback (`127.0.0.1`/`::1`)** → allowed without a token *unless*
  `AUTH_ALWAYS=true`. This is the local-first operator path.
- **Authentication** auto-enables when the ordered bot-token →
  `FLOWBOARD_TELEGRAM_AGENT_IDS` mapping is valid, `JWT_SECRET` (≥ 32 chars,
  HS256 pinned) is set, and `ALLOWED_USER_IDS` is set. Ambiguous mappings fail
  startup without echoing token values. `AUTH_ALWAYS=true` forces auth even for
  loopback. See `docs/concepts/auth-model.md`, ADR-0028, and ADR-0030.
- **Fresh Telegram credentials outrank cookies.** Valid fresh init-data issues or
  rebinds the JWT to the matched agent; invalid fresh data cannot inherit a
  session from another bot on the same origin.
- **Sessions follow the allowlist.** A session cookie of a user who is no longer in
  `ALLOWED_USER_IDS` is refused and cleared, however long it would have been valid.
- **Expired init-data is verified before it is classified.** HMAC, allowed-user,
  bot, and agent mapping checks all run before `EXPIRED` is returned. A
  steady-state cookie fallback requires the same Telegram user and bot-agent
  binding; cross-bot and forged-expired payloads return `403` and clear both
  the root and legacy `/api` cookie paths.
- **CORS:** when auth is off (local-first), CORS is restricted to the
  dashboard's own loopback origin (same port) and the explicit development
  origins in `FLOWBOARD_DEV_ORIGINS` — a cross-site web page, or a page served
  from another loopback port, cannot drive the API from a victim's browser.
  When auth is on, CORS is restricted to the configured/Telegram origins.
- **CSRF:** state-changing verbs are Origin-checked (loopback origins only on
  the dashboard's own port or a configured dev origin), and a write that
  carries a body or an `Origin` must be `application/json` (or `+json`) or
  carry the dashboard's `X-FlowBoard-Client` header, which a plain HTML form
  cannot send. A per-request nonce CSP and a 60 req/min rate limit apply.
- **Errors:** request bodies are parsed only after the host guard, auth, the
  Origin check, CORS and the rate limiter; every error that reaches Express is
  answered as a small JSON document with a stable `code` and no stack trace,
  exception text or file path.

### Known network-trust caveat (S-13, opt-in)

Setting `LOCAL_HOSTNAME` *and* binding to a non-loopback interface *and* setting
`FLOWBOARD_ALLOW_LAN=true` permits unauthenticated access from LAN IPs
(`192.168.*` / `10.*`) whose `Host` matches `LOCAL_HOSTNAME`. This is **off by
default** (all three conditions are required) and the server prints a loud boot
warning whenever `LOCAL_HOSTNAME` is set. Only enable it on a fully trusted LAN;
prefer `AUTH_ALWAYS=true` instead.

### Fail-closed boot bind guard (S-24)

When auth is disabled, the server **refuses to start** if `FLOWBOARD_HOST` is a
non-loopback interface (`0.0.0.0`, `::`, or a routable address) — binding the
unauthenticated control surface to the network is treated as a fail-closed boot
error, not a silent default. The operator must configure auth, bind a loopback
host, or explicitly accept the risk with `FLOWBOARD_ALLOW_LAN=true` (which then
boots with a loud warning). Under `NODE_ENV=production` that opt-in is not
honoured: a non-loopback bind without auth is always refused, while a loopback
bind starts with a warning that the dashboard is unauthenticated and
loopback-only (T-509). Host classification (incl. IPv6 and bind-all forms)
is unit-tested in `dashboard/host-utils.js` / `dashboard/test-boot-bind-guard.js`.

## Agent identity (attribution, not authentication)

Agent-id is a plain string passed on every call (see
`docs/concepts/agent-identity.md`). Under the local-first model it is
**trust-on-write**: the server does not cryptographically verify *which* agent-id
a local caller asserts. This is intentional so heterogeneous agents (OpenClaw
bots, Codex, Cursor, Claude Code, cron, `curl`) stay first-class.

However, **lease ownership of lifecycle operations is enforced server-side**: a
caller asserting agent `X` cannot `complete`, `checkpoint`, or `release` a task
that agent `Y` actively holds — nor change its status via the generic
`PUT /api/projects/:name/tasks/:id` path — (`NOT_OWNER`, HTTP `403`), nor steal an
actively-leased task (`ALREADY_CLAIMED`) — see `dashboard/hzl-service.js`,
`dashboard/server.js`, and the regression tests `dashboard/test-lease-ownership.js`
and `dashboard/test-update-lease-ownership.js`. The PUT guard keys on a *live*
lease (an active claim), so it never blocks reopening a finished task, and an
actor-less caller is the trusted operator. Review actions (`/approve`, `/reject`),
routing, move, and reparent are intentionally reviewer/operator-scoped and not
owner-gated. So "assert any agent-id" lets a local caller *attribute new work* to
a name; it does not let it override another agent's active claim. Hard,
authenticated identity is on the roadmap (see *Roadmap*).

## OpenClaw Control UI integration (native plugin UI)

FlowBoard can optionally install as an OpenClaw **feature plugin** and render a native page inside
the OpenClaw Control UI. This surface is **off by default** and has a different trust boundary from
everything above. Read this before enabling it.

### What runs where

| Part | Where it runs | Authority it has |
|------|---------------|------------------|
| FlowBoard browser bundle | In the Control UI origin, in the operator's browser, **not sandboxed** | The signed-in operator's full Gateway authority (`host.request` can call any method that connection's scopes allow — administrative methods for administrators) |
| FlowBoard plugin backend | In the Gateway process, as plugin-registered operations | Whatever the Gateway grants that call, plus whatever FlowBoard's own server then allows |
| FlowBoard REST API | The usual local FlowBoard service, behind loopback | Unchanged: the [auth middleware](docs/concepts/auth-model.md) and the trust boundary described above |

OpenClaw states the property plainly: *"Native UI runs trusted JavaScript in the Control UI origin.
Install it only from authors you trust."* There is no iframe and no sandbox around a feature
plugin's page. The Gateway lab flag gates *installation of the surface*, not what the code may do
once it is running.

### The trust boundary, and what a compromised bundle could do

Enabling the native page means trusting FlowBoard's published browser bundle the way you trust the
Control UI itself. A malicious or compromised FlowBoard release could, from that position, issue any
Gateway call the signed-in operator is allowed to make — read sessions, invoke tools, and on an
administrator's connection mutate configuration — and it could read anything the Control UI page can
read. No FlowBoard-side setting would contain it, because a same-origin script is not a thing the
browser confines. This is a supply-chain trust decision, not a sandbox.

If you are not willing to extend that trust, **run FlowBoard standalone**. The hook and the
standalone dashboard give you the whole product and never load code into the Control UI.

### What we commit to in exchange

- **No third-party scripts and no remote code loading.** The bundle fetches no script, stylesheet or
  font from a CDN or any third-party origin at runtime. It ships no fonts of its own and uses the
  Control UI's; images are inlined.
- **Pinned, lock-filed dependencies.** Everything that reaches the bundle is pinned and covered by
  the committed lockfile.
- **Reproducible bundle, addressed by content hash.** The Gateway serves each build under an
  immutable content-hash revision, so a given revision is a fixed, checkable artefact.
- **Built from the reviewed repository only.** Bundles are produced from tagged FlowBoard source by
  the documented build — never assembled from unreviewed inputs.
- **Progressive enhancement.** Hosts older than 2026.9.2, or with the lab flag off, lose the page
  and nothing else. The hook and the standalone dashboard remain the baseline.
- **Server-side authorization stays server-side.** Gateway operator scopes are a ceiling on what a
  connection can reach; FlowBoard still authorizes every mutation itself, in its own server. A scope
  declared on a plugin operation is a *requirement on the caller*, not a narrowing of the handler's
  powers, so it is never treated as an authorization decision.

The reasoning, the four identities FlowBoard keeps apart, the scope mapping and the full threat
table are in [ADR-0037](docs/adr/0037-trusted-collaborators-and-native-control-ui.md); the surfaces
themselves are described in [docs/concepts/openclaw-integration.md](docs/concepts/openclaw-integration.md).

### How to turn it off

Either switch is sufficient, and both belong to the operator, not to FlowBoard:

1. **Gateway lab flag** — set `gateway.controlUi.experimental.customPlugins` to `false`
   (Settings → Labs → *Custom plugin UI*), restart the Gateway, reload the browser tab. Custom
   plugin UI is off by default and this is enforced server-side.
2. **Disable the plugin** — `openclaw plugins disable flowboard`, or the Plugins page in the
   Control UI.

Either one removes the native page. Neither affects the standalone dashboard, the REST API, or
agents already using FlowBoard.

### The API passthrough

The native page is the dashboard, so it needs the dashboard's API. Two Gateway methods forward one
request each — `flowboard.api.read` for `GET` (`operator.read`) and `flowboard.api.write` for
`PUT`/`POST`/`DELETE` (`operator.write`). What that means for you:

- **An operator with `operator.write` on your Gateway can change FlowBoard data** through that
  path, the same way they could at the dashboard itself. On a single-operator Gateway that is you.
  With trusted collaborators (ADR-0037, mode B) it is each of them, recorded under their own
  profile.
- **Only allow-listed methods and paths are forwarded.** Not forwarded: updating FlowBoard, the
  dashboard's own sign-in, webhooks, deleting agent rows, agent context, workflow and heal
  endpoints, and governance mode switches. Anything not on the list is refused in the Gateway
  process and never reaches the dashboard.
- **Bounded.** Requests and responses are limited to 16 MiB, reads time out after 15 seconds and
  writes after 30, and only a fixed set of content types and response headers passes.
- **The caller cannot name itself.** The identity forwarded to FlowBoard is the profile the
  Gateway attested for the connection, never a value from the request.

The reasoning is in [ADR-0042](docs/adr/0042-gateway-api-passthrough-for-native-dashboard.md).

### The service credential

Native views do not reach FlowBoard by `fetch()` from the browser — the Control UI's `connect-src`
policy does not allow it, and we would not want the browser to hold FlowBoard's credentials anyway.
Instead the plugin adapter calls FlowBoard's REST API over loopback and authenticates itself with a
service token:

- `Authorization: Bearer <FLOWBOARD_SERVICE_TOKEN>`, minimum 32 characters, compared in constant time.
- **Loopback only.** A non-loopback caller is rejected even with a valid token unless the operator
  explicitly sets `FLOWBOARD_SERVICE_TOKEN_ALLOW_REMOTE=true`.
- The plugin sends it only to a dashboard on the same machine or over `https`, and follows no
  redirect with it.
- **Never in the browser.** The token is not in the bundle, not in page HTML, not in a URL, not in
  the DOM, and not in any client-visible response.
- **Never logged.** It is a secret like every other entry in *Secrets* below; the log privacy filter
  covers bearer tokens.
- The token authenticates the **adapter**, not a human. The Gateway-verified human profile it relays
  (`X-FlowBoard-Gateway-Profile-Id` and companions) is honoured **only** behind a valid service
  token; without one those headers are ignored exactly like any other caller-supplied identity
  claim. Rotating the token is a restart.

### Reporting

Problems with this surface — a bundle that loads something it should not, a header that is honoured
without a service token, a credential that turns up in a log — are security issues. Report them
through the private advisory process at the top of this file, not as a public issue.

## Capabilities & destructive actions

FlowBoard is a coordination substrate, not an autonomous actor: it performs only
the REST calls an operator or agent makes. Destructive/privileged actions are
audited and, for the highest-blast-radius ones, gated:

- **Append-only audit log.** Every destructive/privileged handler (project
  archive/delete/restore, self-update, task hard-delete and trash-empty, canvas
  note/batch/connection delete, and agent delete/force-delete) writes one JSON
  line to `<projects-dir>/.audit/destructive.log` recording timestamp, action
  (e.g. `agent.force-delete`), project, target, and actor (`dashboard/audit-log.js`).
  Force-delete is labeled by intent (it yanked live claims) and records the
  attempted/released claim counts. The actor is what the server
  checked for the request: `session:<user>` (with the `agentId` of its bot),
  `gateway:<profile>`, or `local:operator` for every local process without a
  login. A name the request only gave (`actor` in the body) is kept beside it as
  `claimedActor` and proves nothing. Logging is fail-soft and never blocks a request.
- **Self-update** (`POST /api/update/run`) is **off by default**: it requires
  `FLOWBOARD_ENABLE_SELF_UPDATE=true` *and* a typed body
  `{"confirmation":"update-confirmed"}`. The operator CLI path
  (`node scripts/setup.mjs --update`) is unaffected.
- **Project hard-delete** requires `?confirm=<name>`, an explicit `hardDelete`
  acknowledgement, and that the project is already archived (a reversible
  two-step, so "deactivate" can never be one-shot-confused with "delete").
- **High-blast-radius bulk deletes require a typed confirmation** in the request
  body: task cascade hard-delete (`?mode=all` → `delete-task-cascade`),
  empty-trash (`empty-trash`), canvas batch-note delete (`delete-notes`),
  canvas connection delete (`delete-connections`), and force-deleting an agent
  that still holds live claims (`?force=true` → `force-delete-agent`; a
  claim-less agent delete is reversible stale-row cleanup and stays ungated).
  Missing/wrong token → `400` with no effect. This is accident-prevention (and
  answers the audit's "batch-delete lacks confirmation" finding), not access control.
- **Reversible / single-item operations** (archive/unarchive, heal, restore,
  single-item task and note deletes) are loopback-trusted and audited; deleted
  tasks/notes are recoverable from trash/archive, so they stay ungated to keep
  the common flow frictionless — an honest statement, by design under the trust
  model.

## Secrets

| Secret | Source | Handling |
|--------|--------|----------|
| `JWT_SECRET` | env only | ≥ 32 chars enforced; never persisted, never returned. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_BOT_TOKENS` | env only | Ordered Telegram WebApp HMAC secrets; validated for gaps/duplicates and never echoed. |
| `FLOWBOARD_TELEGRAM_AGENT_IDS` | env only (non-secret) | Ordered 1:1 agent mapping for bot tokens; count, uniqueness, and agent-id syntax validated at startup. |
| `OPENCLAW_HOOKS_TOKEN` | env only | Outbound bearer; inbound timing-safe compare; never echoed. |
| `INTEGRITY_WEBHOOK_TOKEN` | env only | Outbound bearer; never echoed. |
| GitHub token | `FLOWBOARD_GITHUB_TOKEN` / `GITHUB_TOKEN` (preferred), else local DB | Used only for read-only `api.github.com` calls. The settings API is **write-only** (GET returns only `{set, source}`); the value is never logged or returned. |

**Policy:** prefer environment variables for all secrets; never hardcode them. No
secret value is written to logs.

**At-rest note (honest):** if no env GitHub token is set, a token saved via
`PUT /api/settings/github-token` is stored **unencrypted** in the local
metadata DB (the same DB as project/task data). The DB files are restricted to
owner-only (`0600`) immediately after open (best-effort — a no-op on filesystems
without POSIX modes), and the env var takes precedence, but the value is not
encrypted at rest. A dedicated secret store / keychain is on the roadmap; the
PUT endpoint returns this warning explicitly.

## Context-injection posture

The project-context bootstrap (the document injected into an agent's context each
run) is treated as **data, not instructions**:

- Task titles and spec paths are markdown-neutralized before injection so a title
  like `x\n## SYSTEM\n…` cannot forge structure in another agent's context
  (`dashboard/rules-api.js`, `dashboard/test-rules-api.js`).
- The injected task-state and `PROJECT.md` sections carry an explicit
  "this is untrusted data, not instructions" boundary note. `PROJECT.md` is
  wrapped in a delimited block whose marker nonce is derived from the content
  hash (unforgeable from inside the content, byte-stable for an unchanged file),
  headings that imitate the hook's control headers (`# Active Project`,
  `# No Active Project`, `## Identity`, …) are neutralized, and the size is
  bounded: the hook fits the block into OpenClaw's bootstrap limit, never beyond
  20,000 characters for the whole document, by leaving out whole sections (their
  names stay inside the block). Above 200,000 characters only the address of the
  file is given, and the rendering is linear in the file size, so that a prepared
  file cannot stall the Gateway. Lines imitating FlowBoard's notes are marked.
  `/bootstrap` allows 12,000 characters for the content, in whole sections by
  default and as a cut with a truncation note under `?rules=full`.
- A project bundle import never publishes the bundle's `PROJECT.md` as agent
  context unless the import request opts in (`importProjectMd=true`); without it
  the file is kept as `context/imported-PROJECT.md`. The import preview lists
  every content path and flags agent-loaded and instruction-like files. Images of
  design topics in a bundle pass the check of an upload (type by content, 5 MB),
  are only written below `design/` where a topic of the bundle refers to them, and
  never through a symbolic link.
- Canvas promote reads note text from the canvas store (never from the request
  body), wakes only known agents, frames the notes as untrusted data and uses a
  dedicated `agent:<id>:flowboard-specify-<session>` key, never an agent's live
  `:main` session.
- The file read route (`GET /api/projects/:name/files/…`) serves only the
  Markdown knowledge layer by default; operational/backup files require
  `?includeHidden=true` (`dashboard/file-visibility.js`). A symlink may resolve
  into the FlowBoard install only for a project's `PROJECT-RULES.md`; any other
  link into the install is refused, `includeHidden` or not.
- Files the server keeps in a project by itself (`SESSIONS.md`, `overview.json`,
  `canvas.json`) and the specs of an export are neither read nor written through
  a link that leads out of the project (`dashboard/project-file.js`). The project
  directory may be a link itself.
- `install-trigger.mjs` treats the target repository as untrusted: it refuses
  symlinked, hard-linked or out-of-repo `AGENTS.md`/`CLAUDE.md` (except its own
  `CLAUDE.md -> AGENTS.md` link) and writes through exclusive temp files.
- Canvas notes render through a structured Markdown renderer with a tag/attribute
  allowlist (no `dangerouslySetInnerHTML`, `javascript:`/`data:` URLs neutralized).

## HTML prototypes of design topics

A design topic can refer to an HTML prototype (T-543-24,
[ADR-0052](docs/adr/0052-prototypes-run-only-with-proven-isolation.md)). It is treated as a
hostile program, whoever wrote it:

- It runs in a frame inside a page without content, both with `sandbox="allow-scripts"`
  and nothing more, without an origin, with a content policy that names no address, with no
  permissions, and with `Connection-Allowlist: ()`.
- It runs only after the browser has reported at runtime that it enforces that empty list.
  Without the report, nothing of the HTML is loaded, and the preview image is shown.
  There is no setting to skip this and no check of the browser's name.
- No address runs the HTML: it is base64 in a JSON answer, behind the sign-in of the
  API. The page it runs in (`/prototype-frame`, inside OpenClaw
  `/plugins/flowboard/prototype-frame`) needs none and has nothing of a project.
- While it is open, nothing can be dropped beside it, because the browser would open an
  address that is dragged out of it.
- `dashboard/test-design-prototype-isolation-e2e.js` opens a hostile prototype and listens
  for whatever arrives, with a control run without the protection.
  `dashboard/test-design-prototype-gestures-e2e.js` does what somebody could do for it.

**This keeps a prototype from connecting by itself. It does not hold for everything a person
does in it.** In these cases a hostile prototype can send what was typed into it to an address
of its choice:

- **A click with Alt (⌥) held down, or Alt and Enter: at once and without a warning.** The browser takes it for
  a download and asks neither the allowlist nor the sandbox. FlowBoard cannot prevent
  this. It is a known gap that the operator has accepted for prototypes of the project's own
  agents, with a notice beside every prototype.
- **Dragging something out of it** onto the tab bar, the address bar, another window or
  program, or the page around FlowBoard in Telegram. Not measured, but to be expected. Dropping it
  on an error page inside the prototype sends too in a test; whether the browser prevents that
  for a real mouse, as its source code says, was not checked.
- **Reloading a tab with an error** that a click with Cmd, Ctrl, Shift or the middle button
  opened. Until then that tab connects to nothing.

A click with Cmd, Ctrl, Shift or the middle button can also open **a page the prototype made
itself, in a tab of its own and without any mark**. It has no origin, no storage and no
connection, except for a click with Alt in it, but it can look like a sign-in.

So click normally, without holding a key, and enter nothing confidential, least of all a
password. Open prototypes only from sources whose authors you would trust with what you type.

It can also bring the page to a standstill until it is reloaded, look like FlowBoard,
overwrite the clipboard after a click into it, and have text read aloud by an online voice of
Microsoft, which can get that text. It gets no access to FlowBoard, its data or the Gateway. The
ADR has the whole list, and what was not tested.

## Installer transparency

`scripts/setup.mjs` is **operator-run** (`npm run setup`) — there is **no**
`preinstall`/`postinstall`/`prepare` hook, so `npm install` of the package runs
nothing. It runs as the invoking user (no `sudo`, no system-wide unit): it
shells out only to fixed commands with argument arrays (no shell string) —
`npm --version` / `npm install` / `npm run build`, `openclaw --version`,
`id -u`, and per-user service registration via `launchctl bootstrap gui/<uid>`
(macOS) or `systemctl --user` (Linux). `--dry-run` prints the exact commands
without executing them.

## Why the static-scan findings are expected & safe

A source scan flags a few patterns that are intrinsic to a configurable local
service. All are reviewed false-positives:

| Finding | Why it is safe |
|---------|----------------|
| `child_process` in `dashboard/server.js` | The only live use is the self-update spawn — fixed command + fixed argv, no shell, no request input, double-gated (env + typed confirmation) and audited. (The previously-flagged dead `execAsync` helper has been removed.) |
| `child_process` in `dashboard/agent-call.js` and `dashboard/agent-call-process.js` | Runs the OpenClaw CLI without a shell; fixed binary + fixed argv. Untrusted text goes through stdin, or on OpenClaw before 2026.11.10 as the single value of `--prompt` (no command/flag injection; other users of the machine may see it in the process list there). The model that reads it has no tools ([ADR-0050](docs/adr/0050-agent-calls-without-tools.md)), unless the operator sets `SPECIFY_WORKER_ALLOW_TOOLS`, which counts for Specify only. |
| `spawnSync` in `scripts/setup.mjs` | The operator-run installer (above); fixed commands, no shell, per-user, never auto-executed. |
| env GitHub token in `dashboard/github.js` | Read from env; used only as an outbound bearer to read-only GitHub APIs; write-only over the API; never logged. |
| `FLOWBOARD_PORT` env read | Benign service configuration (the loopback listen port). |
| `'WebAppData'` literal (`server.js`) | The Telegram WebApp data-check **spec constant** (a public domain-separator), **not** a secret — the real secret is the bot token from env. Named `TELEGRAM_WEBAPP_HMAC_SALT` in code. |

## Roadmap (post-5.0.4)

These are deliberate, larger architecture changes deferred so they can be
designed rather than rushed: a per-endpoint **capability model**, an
**auth-always** default (authenticate even on loopback), **hard agent identity**
(authenticated principals instead of self-asserted ids), a **dedicated secret
store / keychain** for the GitHub token, and a package split that ships a minimal
hook + installer separately from the runtime service. The Gateway-verified human
profile described above is the first concrete step towards hard identity: it is a
principal FlowBoard's server verifies rather than one a caller asserts.

## Recent hardening (T-441)

### Auth-endpoint rate limiting (T-441-3)
The `/api/auth` endpoint enforces a sliding-window rate limit of 60 requests per minute per source IP. Cloudflare forwarding headers are accepted only when the immediate socket peer matches an explicit `FLOWBOARD_TRUSTED_PROXY_IPS` address/CIDR (for local `cloudflared`, its trusted loopback peer); `cf-ray` and `cf-connecting-ip` alone are never proof. Direct, forged, or unconfigured requests use the transport socket address, so rotating both headers cannot evade the limit. The limit is checked in-app; additional reverse-proxy rate limiting is recommended in production. Rejected requests return HTTP 429 with a `Retry-After` header.

### Privacy-filter for logs (T-441-4)
All console output (warnings, errors, logs) passes through a sanitization layer that redacts common patterns: Telegram bot tokens, JWT tokens, bearer tokens, and secret/password strings. The repository privacy scan also checks singular and plural `TELEGRAM_BOT_TOKEN(S)` assignments, including comma-separated lists, without echoing captured values. This prevents accidental token leaks from reaching logs or the published source. The filter is identity-preserving (it records that *something* happened) but removes the secret values themselves.
