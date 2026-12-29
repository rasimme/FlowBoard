# Auth Model

## What

FlowBoard's auth model is a single middleware on `/api/` that decides per-request: *block, pass, or require credentials*. The decision uses three signals — request origin (loopback / Cloudflare-tunnel / LAN), credentials presented (Telegram init-data or JWT cookie), and configuration state (`AUTH_ENABLED`, `AUTH_ALWAYS`, `LOCAL_HOSTNAME`, `FLOWBOARD_ALLOW_LAN`). There is no user database, no role model, no per-endpoint authorization. Once a request is admitted, every endpoint trusts the caller equally.

The model is designed for a *personal coordination tool* — one operator (the human), zero or more ordered Telegram bot identities (token + server-confirmed FlowBoard agent ID), zero or more other agent identities (per ADR-0003) — running on a single machine, optionally exposed via a Cloudflare Tunnel for mobile access.

## Why

Auth on FlowBoard solves three problems with three different mechanisms, by design.

**Local development should work without ceremony.** Setting up Telegram bots, JWT secrets, and allowed user lists just to poke the API on `localhost` is hostile to dogfooding. The default fail-closed behavior allows `127.0.0.1` requests through unauthenticated when auth is unconfigured. The same holds in production (`NODE_ENV=production`) as long as the server is bound to loopback: it starts with a warning that the dashboard is unauthenticated and loopback-only. What production refuses is a non-loopback bind with auth off (T-509; ADR-0028 as amended).

**Mobile access via Telegram Mini App needs identity.** The dashboard works as a Telegram Mini App: the user opens it inside Telegram, Telegram embeds an HMAC-signed `initData` payload, FlowBoard verifies the HMAC against the bot's secret token and admits the request if the embedded user-id is in `ALLOWED_USER_IDS`. This gives strong identity proof — only Telegram can produce a valid HMAC for a given bot — without FlowBoard running its own auth UI.

**External agents trust each other inside the local operator boundary.** Agents on
the same machine talking to each other (the project-context hook, cron sweepers,
CLI tools) all hit `localhost` and need no credentials. Trust-on-write of the
`agentId` field is acceptable only in this single-operator deployment model —
see ADR-0003 for the explicit reasoning.

The system is *not* designed for multi-tenant deployment, untrusted networks, or hostile environments. It is appropriate for a single operator's machine plus a Cloudflare Tunnel.

## How

The middleware on `/api/` runs this decision tree in order:

```
incoming request (any path, before the /api/ middleware)
  │
  ├─ Host header names this dashboard? (ADR-0046)
  │     no  → 421 HOST_NOT_ALLOWED (no data)
  │
incoming request to /api/<path>
  │
  ├─ GET/HEAD with Sec-Fetch-Site: cross-site from an origin CORS does not trust?
  │     yes → 403 CROSS_SITE_READ
  │
  ├─ path is /api/health or /api/info?
  │     yes → pass (public discovery endpoints)
  │
  ├─ has 'cf-ray' header? (set by Cloudflare edge — request came via tunnel)
  │     yes:
  │        ├─ AUTH_ENABLED?
  │        │     no  → 403 (tunnel access without auth is forbidden)
  │        │     yes → require valid JWT cookie OR valid Telegram init-data
  │        │            (fresh init-data is authoritative; success sets/rebinds cookie)
  │
  ├─ AUTH_ENABLED is false?
  │     yes:
  │        ├─ source IP is loopback (127.0.0.1, ::1)?
  │        │     yes → pass (local dev access)
  │        │     no  → 403
  │
  ├─ AUTH_ENABLED is true, AUTH_ALWAYS is false:
  │     ├─ source IP is loopback?
  │     │     yes → pass (local ops access)
  │     ├─ FLOWBOARD_ALLOW_LAN=true and LOCAL_HOSTNAME bypass:
  │     │   request Host header equals LOCAL_HOSTNAME AND
  │     │   source IP is in private range (192.168.x, 10.x, loopback)?
  │     │     yes → pass (LAN access via friendly hostname)
  │
  └─ require valid JWT cookie OR valid Telegram init-data
       (fresh valid init-data → set/rebind cookie, pass)
       (fresh invalid init-data → reject; never fall back to another bot's cookie)
       (failure → 403)
```

**Three credential paths.**

The first two are pre-decided by environment variables: a request that passes the IP/origin checks is admitted with no credentials. The third path is the credential path itself.

1. **JWT cookie (`flowboard_session`).** Once a request has authenticated, the response sets an `httpOnly`, `secure`, `sameSite=none` cookie with an 8-hour JWT containing the server-confirmed agent ID. This is the steady-state path after the Mini App's init-data ages out. A cookie is not authoritative when fresh init-data is supplied: FlowBoard validates the fresh payload first and rebinds the session if a different configured bot signed it.

2. **Telegram init-data.** Requests from a Mini App send the `x-telegram-init-data` header — Telegram's signed user payload. The middleware HMAC-verifies it against every configured bot token (S-01 timing-safe, with every position evaluated), parses the `user` payload, rejects if the user id is not in `ALLOWED_USER_IDS`, and binds the matched token position to its ordered `FLOWBOARD_TELEGRAM_AGENT_IDS` entry before classifying the timestamp. This ordering means an unsigned or cross-bot stale payload is not mistaken for a verified `EXPIRED` credential. `POST /api/auth` is a strict exchange: supplied init-data always wins over a cookie; invalid, unsupported, future-dated, or expired data rejects and clears the existing cookie. Non-auth API calls may use an already valid cookie only when the verified stale payload has the same Telegram user and bot-agent binding as that cookie; cross-bot and forged-expired data are rejected and cleared. A legacy cookie without a bot-index claim may continue only when its unique server-confirmed agent binding matches. This preserves the eight-hour session contract without letting another bot inherit it.

3. **Hooks token** for `POST /api/hooks/task-complete`. Distinct from user auth — a server-side shared secret in `x-hooks-token` header (`OPENCLAW_HOOKS_TOKEN`). Used by HZL's hook drain service to call back into FlowBoard. Not part of the user middleware.

**Bot identities are validated as one ordered configuration.** Position 1 is `TELEGRAM_BOT_TOKEN`; later positions are `TELEGRAM_BOT_TOKENS` in comma-separated order. To enable auth, `FLOWBOARD_TELEGRAM_AGENT_IDS` must contain exactly one unique, valid FlowBoard agent ID for each position. A missing primary token, an empty list entry, duplicate token/agent ID, invalid agent ID, or count mismatch fails startup when the auth stack is otherwise configured (or an explicit mapping is malformed). A lone token in an unfinished local setup leaves auth disabled, in production too; a non-loopback bind is then refused at boot. Diagnostics report only error codes and list positions, never token values.

**`AUTH_ENABLED` is a derived flag.** It is true if and only if the ordered bot-identity configuration is valid and non-empty, `JWT_SECRET` is set (≥ 32 chars), and `ALLOWED_USER_IDS` is set. Setting only one or two does not partially enable auth — you have the complete set or none. The 32-char minimum on `JWT_SECRET` is enforced at boot (S-03); a weaker secret fails the process startup.

**Policy confirmation has a stricter trust boundary than API admission.** The
loopback and optional LAN bypasses above allow local transport access without
credentials, but they do not establish a verified human principal. Specify
confirmation and governance policy mutations require `req.user` from verified
Telegram init-data or a server-issued session cookie; an anonymous loopback
request remains an agent for those decisions.

**Principal sources, ranked.** Admission (above) decides whether a request is answered at all.
*Which principal* it is answered as is a second, stricter question, and the server resolves it from
the strongest signal it verified **itself** for this request:

| Source | What the server verifies | Resulting principal |
|---|---|---|
| OpenClaw Gateway profile | A valid `FLOWBOARD_SERVICE_TOKEN` bearer on a loopback request from the FlowBoard plugin adapter, carrying `X-FlowBoard-Gateway-Profile-Id` (plus optional name, scopes, agent-id and session-key headers) | `human`, source `openclaw-gateway` |
| Telegram init-data / JWT session | HMAC against a configured bot token, or FlowBoard's own cookie signature (`req.user`) | `human` |
| Loopback admission | Transport only — the request arrived on `127.0.0.1`/`::1` | trusted `operator`; *not* a verified human |
| `agentId` / body or header claims | Nothing | `agent` — descriptive attribution only |

The Gateway row is the only new one, and it is deliberately narrow: those headers mean nothing
without a valid service token, are never read from a browser request, and the token authenticates
the *adapter*, not the person. A service token alone (a CLI or agent call, which carries no profile)
resolves to the trusted operator, not to a human. The contract is fixed in
[ADR-0037](../adr/0037-trusted-collaborators-and-native-control-ui.md) and specified in full in
ADR-0040; the surfaces that use it are described in
[OpenClaw Integration](openclaw-integration.md).

**Loopback admission only applies to requests addressed to this dashboard (ADR-0046).** A browser can be tricked into sending loopback requests by DNS rebinding: a hostile page re-points its own name at `127.0.0.1`, and its requests then arrive on the loopback socket as same-origin requests, carrying the attacker's name in `Host`. A guard mounted before the auth middleware, the static UI and every API route answers only for loopback names (`localhost`, `127.0.0.0/8`, `[::1]`, any port), IP literals (rebinding needs a DNS name), the host names of `DASHBOARD_ORIGIN` (the tunnel), `FLOWBOARD_BASE_URL`, `FLOWBOARD_API` and `LOCAL_HOSTNAME`, and the exact names in `FLOWBOARD_ALLOWED_HOSTS`; everything else gets `421 HOST_NOT_ALLOWED` without data. A request without `Host` (HTTP/1.0) passes only from a loopback peer without browser markers. This keeps the credential-free loopback model: what changed is that the browser can no longer launder a foreign site through it. Fetch-Metadata adds a second layer for reads: a GET/HEAD marked `Sec-Fetch-Site: cross-site` is refused unless it is a CORS request from an origin the CORS policy already trusts.

**`AUTH_ALWAYS` overrides the loopback bypass.** Default false: loopback always passes. Setting `AUTH_ALWAYS=true` removes the loopback shortcut so even local requests must authenticate. Use case: exposing the dashboard via a non-Cloudflare tunnel where the operator wants every request authenticated.

**`LOCAL_HOSTNAME` enables LAN bypass only by explicit opt-in.** Setting
`LOCAL_HOSTNAME=flowboard.lan` is not enough: `FLOWBOARD_ALLOW_LAN=true` is also
required. When auth is otherwise enabled, both settings allow requests where
`Host: flowboard.lan` is sent and the source IP is in `192.168.0.0/16`,
`10.0.0.0/8`, or loopback to bypass Telegram auth. This is a deliberately
narrow bypass for trusted home-LAN access via a friendly hostname. **Only
effective when the server binds a non-loopback interface** — the default
`FLOWBOARD_HOST=127.0.0.1` makes the bypass unreachable from LAN clients.
Prefer `AUTH_ALWAYS=true` when exposing the dashboard beyond loopback.

**Cloudflare Tunnel auth routing uses `cf-ray`, but the header is not proof.** The tunnel client (`cloudflared`) connects from `127.0.0.1`, so source IP cannot distinguish "local" from "tunneled-in." A `cf-ray` marker therefore flips the middleware from "loopback bypass eligible" to "must authenticate"; a forged marker only makes the request stricter. For rate-limit identity, FlowBoard accepts `cf-connecting-ip` only when the socket peer matches an explicit `FLOWBOARD_TRUSTED_PROXY_IPS` address/CIDR. Direct or unconfigured requests always use the transport socket address, so rotating either Cloudflare header cannot evade the limiter. Configure the local cloudflared loopback peer to retain per-client tunnel buckets; leaving the setting empty is fail-safe but aggregates tunnel traffic by proxy socket.

**Failed auth is typed and secret-safe.** Every failed credential check returns a stable code (for example `TELEGRAM_BOT_NOT_SUPPORTED`, `TELEGRAM_INIT_DATA_EXPIRED`, or `TELEGRAM_USER_NOT_ALLOWED`) and writes that code with `cf-connecting-ip` (or `req.ip`) and a timestamp. A rejected session clears both the current root-path cookie and the legacy `/api`-path cookie; in particular, an agentless legacy cookie cannot survive an `INVALID_SESSION` response. Neither response nor log contains bot-token values. There is no automatic exponential backoff or IP block; Express-rate-limit middleware is configured globally on `/api/` for general DOS protection and `/api/auth` has an additional 60-request sliding window.

## Consequences

- **Localhost is trusted by default.** A process running on the same machine as the dashboard can hit any endpoint without credentials. The project-context hook, cron jobs, and ad-hoc `curl` from the terminal all rely on this. The trade-off is that any local process — *any* — can act as any agent. This is acceptable for a single-operator machine and would not be acceptable for multi-tenant.
- **`agentId` is attribution, not identity.** Auth admits the request; the
  `agentId` in request bodies, headers, and query parameters routes per-agent
  state and records *who the caller says is doing what*. There is no check that
  an authenticated user is allowed to act as `agentId=X`. ADR-0003 documents
  this explicitly. This is an accepted local-first trade-off, not a
  cryptographic identity boundary; remote/multi-user deployments should use
  `AUTH_ALWAYS=true`, keep the server loopback-bound behind an authenticated
  tunnel, and treat full agent-identity binding as future hardening.
- **External access without Telegram is hard.** The Mini App is the *only* supported client identity outside of loopback. CLI tools running on a different machine can use the API only via Cloudflare Tunnel + a valid Telegram init-data once (then cookie-based). There is no API key, no service account, no per-tool credential.
- **A session ends with the permission of its user, not by itself before that.** An 8-hour JWT cookie is checked for signature, expiry and, on every request, whether its user is still in `ALLOWED_USER_IDS` (T-541). Take a Telegram user id off the list and restart, as for every variable, and the cookie is refused with `403 TELEGRAM_USER_NOT_ALLOWED` and cleared; a browser on the machine itself goes on as the local operator, as without a cookie. A single session of a user who stays allowed cannot be revoked. Rotating `JWT_SECRET` ends *every* session.
- **Production without auth is loopback-only.** Booting in `NODE_ENV=production` without a fully configured auth stack works only on a loopback bind, and logs a warning saying so. A non-loopback bind in production exits the process, even with `FLOWBOARD_ALLOW_LAN=true` — that opt-in only applies outside production. Remote access in production needs the complete ordered bot-identity mapping, JWT secret, and allowed-user list.
- **Cloudflare Tunnel is the canonical remote-access path.** The middleware uses `cf-ray` as a fail-closed auth-routing marker, while `FLOWBOARD_TRUSTED_PROXY_IPS` controls whether forwarded client-IP headers may influence rate limiting. Using a different reverse proxy (ngrok, Tailscale Funnel, vanilla nginx) means the operator should use `AUTH_ALWAYS=true` and leave Cloudflare forwarding trust unset unless that proxy peer is explicitly verified and configured.
- **Hooks-token endpoint is a separate trust boundary.** `POST /api/hooks/task-complete` does *not* go through `telegramAuthMiddleware`. It validates `OPENCLAW_HOOKS_TOKEN` independently with a timing-safe comparison. This separation is intentional — the hook drain service has no Telegram identity and shouldn't need one.

## Code

- `dashboard/telegram-auth.js` — ordered bot-identity configuration and typed Telegram init-data validation.
- `dashboard/host-allowlist.js` — `Host` allowlist (DNS-rebinding guard) and the Fetch-Metadata cross-site read guard (ADR-0046).
- `dashboard/server.js` — auth environment loading, session issue/rebind/clear behavior, middleware mount, `POST /api/auth` exchange, and the independent hooks-token endpoint.
- `dashboard/src/bootstrap.js` — performs the typed exchange before the first dashboard fetch and forwards failures to the application bootstrap/connection state.
- `templates/flowboard-dashboard.service` — example systemd unit; expects auth env vars set per operator.
- `scripts/setup.mjs` — generates the equivalent owner-only macOS LaunchAgent at
  `~/Library/LaunchAgents/ai.openclaw.flowboard-dashboard.plist` and preserves
  its environment on update.
- `~/.openclaw/credentials/` (per ADR-0003 / convention) — where bot tokens live on the operator's machine.

## See also

- [Agent Identity](agent-identity.md) — `agentId` is attribution within the auth boundary, not the auth boundary itself. Note that while *which* agent-id a local caller asserts is trust-on-write, **lease ownership of lifecycle operations is enforced server-side** (`NOT_OWNER` / `ALREADY_CLAIMED`): asserting another agent's id does not let a caller override that agent's active claim.
- [ADR-0003](../adr/0003-dashboard-has-no-agent-identity.md) — the dashboard's no-identity decision is what makes trust-on-write of `agentId` acceptable here
- [Environment Variables](../reference/env-vars.md#authentication) — the auth-related env vars in one table
- [ADR-0030](../adr/0030-multi-bot-identity-and-session-rebinding.md) — ordered bot identities and fresh-initData session rebinding
- [ADR-0037](../adr/0037-trusted-collaborators-and-native-control-ui.md) — trusted collaborators, the four identities, and the Gateway-verified profile as a third principal source
- [OpenClaw Integration](openclaw-integration.md) — where that profile comes from and what the native Control UI page is trusted with
