# Discovery Endpoints

Public endpoints used to find FlowBoard and self-onboard external agents. No auth required.

## `GET /api/health`

Liveness probe. Returns `{"ok": true}` and nothing else — no version, no uptime, no auth state, no environment info.

**Response 200:** `{"ok": true}`

**Response 503:** `{"ok": false, "error": "…", "code": "CACHE_DATABASE_LOST"}` while FlowBoard is locked because `flowboard-cache.db` is lost ([Troubleshooting](../../guide/how-to/troubleshooting.md#flowboard-is-locked)). Every other endpoint except `/api/info` answers the same then.

## `GET /api/health/integrity`

Boot-time integrity watermark plus the current state of the `events` table. Built for external monitoring tools that want to detect filesystem-level rollbacks of `flowboard.db` (see [ADR-0018](../../adr/0018-hzl-filesystem-rollback-detection.md) for the architecture rationale). No auth.

**Response 200:**

```json
{
  "stored": {
    "max_id": 4932,
    "count": 4889,
    "last_check_at": "2026-05-22T17:31:09.246Z"
  },
  "current": {
    "max_id": 4932,
    "count": 4889,
    "last_event_at": "2026-05-22T17:30:23.070Z"
  },
  "regression": null,
  "boot_check": {
    "stored": null,
    "current": { "max_id": 4932, "count": 4889, "last_event_at": "..." },
    "regression": null,
    "checked_at": "2026-05-22T17:31:09.245Z"
  },
  "strict_mode": false
}
```

- `stored` — watermark persisted on the most recent successful boot, or `null` on the first boot after upgrade.
- `current` — `MAX(id)`, `COUNT(*)`, and `MAX(timestamp)` from the `events` table right now.
- `regression` — `null` when the current values meet or exceed the stored watermark. When the table has shrunk, an object: `{ type: "max_id_regressed" | "count_regressed", before, after, detected_at }`.
- `boot_check` — the snapshot recorded at server startup. Useful for diagnosing whether a regression existed at boot vs developed later (the latter is impossible under normal SQL triggers, but the field is reported for transparency).
- `strict_mode` — `true` when `HZL_INTEGRITY_STRICT=true` is set. In strict mode the service `process.exit(1)`s on regression at boot, so a running service with `strict_mode: true` is by definition regression-free.

Operators wiring this into a monitoring tool: poll on whatever cadence makes sense (every minute is fine — the response is cheap), and alert on `regression !== null`. To reset the baseline after a deliberate restore: `DELETE FROM hzl_local_meta WHERE key LIKE 'integrity.%';` in `flowboard-cache.db`.

If you want a push notification at boot instead of polling, set `INTEGRITY_WEBHOOK_URL` (and optionally `INTEGRITY_WEBHOOK_TOKEN`). On regression the server `POST`s a JSON body to that URL with both a human-readable `text` field and the structured `regression` / `current` / `stored` / `host` fields. See [env-vars.md](../env-vars.md) and [ADR-0018](../../adr/0018-hzl-filesystem-rollback-detection.md) for the full contract.

## `GET /api/info`

Service metadata + the bundled `external-trigger.md` snippet so an external agent can self-onboard with a single curl. No auth.

**Response 200:**

```json
{
  "service": "FlowBoard",
  "version": "<package.json version>",
  "api_base": "http://localhost:<FLOWBOARD_PORT>",
  "endpoints": {
    "health":    "/api/health",
    "info":      "/api/info",
    "agents":    "/api/agents",
    "status":    "/api/status",
    "projects":  "/api/projects",
    "bootstrap": "/api/projects/:name/bootstrap",
    "rules":     "/api/projects/:name/rules/:section",
    "tasks":     "/api/projects/:name/tasks",
    "project_export": "/api/projects/:name/export",
    "project_import_preview": "/api/projects/import/preview",
    "project_import": "/api/projects/import",
    "project_import_status": "/api/projects/import/status?targetName=<slug>"
  },
  "agent_id_convention": "Pick a stable agent-id like 'codex', 'cursor', 'claude-code'. Do not use generated cwd/session names like 'codex-workspace'. Stable external ids are auto-registered in flowboard_agents on first PUT /api/status.",
  "anti_trust_rule": "Always pass agentId on per-agent calls (?agentId= or x-openclaw-agent-id header for GET, body for POST/PUT). Distrust responses where response.agentId differs from yours.",
  "trigger_snippet": "<contents of snippets/external-trigger.md>"
}
```

The `trigger_snippet` field is read fresh from disk per request and rendered with
the currently configured `FLOWBOARD_PORT` — editing `snippets/external-trigger.md`
takes effect without dashboard restart.

### `bundle` — is the served UI built from the sources on disk?

```json
"bundle": {
  "applicable": true,
  "stale": false,
  "reason": "fresh",
  "newestSourceAt": "2026-08-25T15:27:18.913Z",
  "builtAt": "2026-08-25T15:34:31.904Z",
  "staleBySeconds": 0
}
```

`stale: true` means `dashboard/dist` is older than the newest file under
`dashboard/src`: the UI being served does not carry the newest frontend
changes, however green the tests are. Run `npx vite build` in `dashboard/`.
A restart does not help — it replaces the process, not the script an
already-open browser tab is still running.

`applicable: false` means there is nothing to compare and nothing is wrong.
`reason` says which: `no-sources` for a published install (the package ships
runtime files only), `not-built` when the frontend was never built — that case
has its own startup message.

Re-read per request, so a rebuild while the service runs shows up immediately.
The same check runs at startup and logs a warning; it never builds anything
by itself.

### Portable project bundle endpoints

External agents may export a review bundle, submit it to read-only preview,
and then ask the operator to perform a create-only import. The v1 contract is
JSON-only: send `application/vnd.flowboard.project+json` (or the
`application/octet-stream` transport alias) and do not send ZIP/archive data
or compressed content. Only `flowboard.project-bundle` format version `1` is
accepted. A bundle is a review DTO, not a database/disaster-recovery backup.

- `GET /api/projects/:name/export[?includeHistory=true]` returns a sanitized
  deterministic JSON attachment. History is opt-in and adds comments and
  checkpoints only; the default is history-free.
- `POST /api/projects/:name/export[?includeHistory=true]` is a separate,
  audited recovery action for reviewed canonical sensitive content. It is
  direct-loopback-only and requires the typed confirmation
  `{ "confirmation": "export-sensitive-project" }`.
- `POST /api/projects/import/preview?targetName=<slug>` validates without
  writes and reports compatibility, counts, redactions, warnings, security
  findings and target availability. It does not activate a project.
- `POST /api/projects/import?targetName=<slug>` creates a new project through
  the journaled single-writer path. It never merges or overwrites, and it
  never imports claims, leases, agent activation or notifications.
- `GET /api/projects/import/status?targetName=<slug>` and
  `GET /api/projects/import/:importId` expose bounded recovery metadata only;
  they do not return bundle content, task text, staging paths or credentials.

Malformed JSON returns `400`; an upload over 72 MB returns `413`; unsupported
media or content encoding returns `415`; invalid, incompatible or sensitive
content returns `422`; target conflicts and import locks return `409`. A
caught write failure returns a safe failed journal (`500`, with `importId` and
`recoverable`). Secret
warnings are value-blind. Imported Markdown remains untrusted data, v1 has no
cryptographic signature, and the bundle digest is an integrity/retry key, not
producer authentication.

## See also

- [Agent Identity concept](../../concepts/agent-identity.md) — the agent-id convention referenced by `/api/info`
- [ADR-0005](../../adr/0005-minimal-trigger-and-lazy-rules.md) — the snippet served by `/api/info`
