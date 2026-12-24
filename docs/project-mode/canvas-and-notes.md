# Canvas & Notes

## Purpose

Reference for the FlowBoard canvas — a per-project spatial workspace for ideas, notes, and connections. Canvas is the primary input surface for the Specify workflow.

## Data Model

Canvas state is stored in DB tables (`canvas_notes`, `canvas_connections`, `canvas_meta` in the events DB file — relational, last-write-wins, not event-sourced; ADR-0025). Always read and write it through the API below, never through files or SQL. The API shape is unchanged from the legacy file era:

```json
{
  "notes": [
    {
      "id": "N-001",
      "text": "User auth flow",
      "x": 100, "y": 200,
      "color": "yellow",
      "size": "small",
      "created": "2026-03-15"
    }
  ],
  "connections": [
    { "from": "N-001", "to": "N-002", "fromPort": "right", "toPort": "left" }
  ]
}
```

Legacy projects that still have a `~/.openclaw/projects/<project>/canvas.json` keep working off that file (per-project dual-read) until the operator runs the gated migration (`GET /api/migrations/canvas/status`, `POST /api/migrations/canvas/run`); the migration renames the file to `canvas.json.pre-db.bak`. New projects are DB-native — no `canvas.json` is created anymore. A literal `canvas.json` re-appearing next to a migrated project is a conflict: the DB stays authoritative, the file is ignored, and resolution is an operator decision (never auto-merge).

### Note Properties

| Field | Type | Notes |
|-------|------|-------|
| `id` | string | `N-001`, assigned by the server |
| `text` | string | Content, max 50KB |
| `x`, `y` | number | Position on canvas |
| `color` | string | Use `grey`, `yellow`, `blue`, `green`, `red` or `teal` |
| `size` | string | Use `small`, `medium` or `large` |
| `created` | date string | Creation date |

### Connection Properties

| Field | Type | Notes |
|-------|------|-------|
| `from`, `to` | string | Note IDs (bidirectional dedup) |
| `fromPort`, `toPort` | string? | Optional port hints |

## API Endpoints

Base: `http://localhost:18700/api`. Notes and connections are read only through `GET /projects/:name/canvas`; creating or updating a note answers `{ ok, note }`.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/projects/:name/canvas` | Read full canvas |
| `POST` | `/projects/:name/canvas/notes` | Create note. Body: `{ text, x?, y?, color?, size?, near? }`. Omit **both** `x` and `y` for collision-free auto-placement near the existing note cluster (or beside `near: <noteId>`) — ideal for agents that just want to drop a note. Explicit coordinates (incl. an explicit `0`) are always honored (T-352). |
| `PUT` | `/projects/:name/canvas/notes/:id` | Update note fields |
| `DELETE` | `/projects/:name/canvas/notes/:id` | Delete single note |
| `DELETE` | `/projects/:name/canvas/notes/batch` | Batch delete. Body: `{ noteIds: [...], confirmation: "delete-notes" }` — typed confirmation required (T-417-23) |
| `POST` | `/projects/:name/canvas/connections` | Create/update connection. Body: `{ from, to, fromPort?, toPort? }` |
| `DELETE` | `/projects/:name/canvas/connections` | Delete connection. Body: `{ from, to, confirmation: "delete-connections" }` — typed confirmation required (T-417-23) |

## Promote (Canvas → Specify)

`POST /projects/:name/canvas/promote` with `{ "notes": ["N-001", "N-002"], "mode": "single", "agentId": "<optional>" }`. Notes are named by id (at most 50); their text and connections are read from the canvas, not from the request.

Without `agentId` this is the dashboard path: a Specify session whose clarification, review and confirmation happen in the Specify Stepper; no webhook configuration needed. With `agentId` the session is routed to that chat-bound agent through the gateway webhook (`OPENCLAW_HOOKS_TOKEN` required, else `503`; unknown ids are `400`). The call answers before the webhook is delivered: if delivery fails, the session stays active until aborted. Do not broadcast promote to arbitrary project-active agents: chat clarification must happen in a user-visible agent chat. A note or agent that already has an active session is `409`.

## Behavior Notes

- Deleting a note auto-cleans orphaned connections
- Batch delete cleans connections for all removed notes
- Self-connections are rejected
- Duplicate connections are idempotent (returns `duplicate: true`)
- An empty canvas reads as `{ "notes": [], "connections": [] }` — no setup call needed
- Note IDs come from a monotonic per-project sequence; deleted IDs are never reused
