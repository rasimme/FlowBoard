# ADR-0046: Host allowlist for loopback admission

## Status
Accepted (2026-12-19, T-539)

## Date
2026-12-19

## Source
- Task: **T-539** ("DNS-rebinding read exposure", ClawHub AIG scan of `flowboard-plugin@5.4.2`, MCP07, medium).
- Code: `dashboard/host-allowlist.js` (`createHostGuard`, `createCrossSiteReadGuard`), the first middleware in the `--- Middleware stack ---` block of `dashboard/server.js`, `dashboard/test-host-allowlist.js`.
- Builds on ADR-0029 (local-first single-operator boundary) and ADR-0033 (admission is not attribution).

## Context
ADR-0029 makes the loopback socket the trust boundary: a request from
`127.0.0.1`/`::1` is the operator and needs no credential, so local agents,
the project-context hook and `curl` work without setup. ADR-0033 keeps that
admission separate from human attribution. Both stay correct.

The socket peer is not the whole story for a browser. With DNS rebinding a
hostile page re-points its own host name (for example `evil.example`) at
`127.0.0.1` after the page has loaded. The operator's browser then sends
*same-origin* requests for `http://evil.example:18700/api/...` over a loopback
socket. CORS does not apply (same origin), the mutating-request Origin check
already refuses writes (the Origin is `http://evil.example:18700`), but
nothing checked reads: `/api/status`, the project list, task lists and file
contents including `?includeHidden=true` were readable by that page.

The one signal the attacker cannot choose is the name: the browser sends the
rebound name in `Host`.

## Decision
1. **Answer only for host names the operator owns.** A middleware mounted
   before everything else (auth, static UI, API) compares the `Host` header
   with an allowlist and answers anything else with `421 Misdirected Request`
   and a minimal JSON body (`HOST_NOT_ALLOWED`), no data. Loopback admission
   itself is unchanged and stays credential-free.
2. **What is allowed.**
   - Loopback names: `localhost`, strict IPv4 literals in `127.0.0.0/8`,
     `[::1]` (and bare `::1`), **on any port**. A local reverse proxy or the
     Vite dev proxy may forward with its own port, and the port is not
     something a rebinding attack controls.
   - **Any IP literal.** Rebinding needs a DNS name; a literal address in
     `Host` means the browser really addressed that address. Whether a LAN
     peer is admitted remains the auth middleware's decision.
   - The host names of `DASHBOARD_ORIGIN` (tunnel / Telegram Mini App public
     URL), `FLOWBOARD_BASE_URL`, `FLOWBOARD_API`, and `LOCAL_HOSTNAME` — names
     the operator already configured for this dashboard — on any port.
   - `FLOWBOARD_ALLOWED_HOSTS`: comma-separated exact names, optionally
     `name:port` (then only that port). No wildcards; invalid entries are
     ignored with a startup warning that counts them without echoing values.
   - Comparison is exact and case-insensitive. Ambiguous numeric names
     (`127.1`, `0x7f.0.0.1`) and malformed authorities are refused.
3. **Missing `Host`.** Browsers always send `Host`, so an HTTP/1.0 request
   without it is answered only when the socket peer is loopback and the
   request has no browser marker (`Origin`, `Sec-Fetch-*`); otherwise 421.
4. **Logging.** Each refused host is logged once (sanitized, max 80
   characters, no client address), with a hint to `FLOWBOARD_ALLOWED_HOSTS`;
   after 50 distinct hosts further ones are suppressed until restart.
5. **Fetch-Metadata for reads.** `/api/` GET/HEAD requests with
   `Sec-Fetch-Site: cross-site` are refused (`403 CROSS_SITE_READ`) unless
   they are CORS requests from an origin the CORS policy already trusts.
   `same-origin`, `same-site`, `none` and absent pass. Top-level navigation to
   the UI is not affected.
6. **Mutations.** The Origin check now covers every method other than
   GET/HEAD/OPTIONS instead of a fixed list.

## Consequences
- Closes the rebinding read path without adding credentials for local agents;
  the single-operator model of ADR-0029 is unchanged.
- All shipped callers already use loopback names: the plugin adapter and
  Gateway passthrough (`http://localhost:<port>` from
  `dashboard/flowboard-url.cjs`), the project-context hook, `setup.mjs` health
  checks (`127.0.0.1`), the install trigger and canaries, and the E2E tests.
  Through the tunnel, `cloudflared` forwards the public host name, which is
  allowed via `DASHBOARD_ORIGIN`.
- **Upgrade impact:** anyone who reaches the dashboard through a custom name
  that is not loopback, an IP literal, or one of the configured URLs (a
  Tailscale/MagicDNS name, an `/etc/hosts` alias, a proxy that rewrites `Host`,
  a plugin `dashboardBaseUrl` with a custom name) must add it to
  `FLOWBOARD_ALLOWED_HOSTS`. `setup.mjs --update` carries the variable and
  prints the hint.
- Allowing loopback names on any port means a different local web server on
  another port that forwards with `Host: localhost:<its port>` is admitted —
  that server is already inside the loopback boundary of ADR-0029.

## Alternatives considered
- **Mandatory credential for loopback callers.** Removes the risk entirely but
  breaks the credential-free local agent model the owner chose to keep.
- **Pin the dashboard's own listening port.** Breaks local reverse proxies and
  the Vite dev proxy for no gain; rebinding cannot pick the name.
- **`Sec-Fetch-Site` alone.** A rebound page is same-origin, so Fetch-Metadata
  cannot detect it; it is kept only as defense in depth for cross-site reads.
- **403 instead of 421.** 421 tells a correct client that it addressed the
  wrong server, which is what happened, and is distinct from auth refusals.
