# HZL Backend

## Purpose

How FlowBoard uses HZL (Hazel) as its event-sourced coordination backend. This doc covers the HZL-specific model and multi-agent state surfaces. For endpoint shapes, see `api-access` (aka `tasks-api.md`). For the workflow-first execution protocol, see `agent-bridge`.

## What HZL is

- **Event-sourced SQLite store**, shipped as the `hzl-core` npm package.
- **Canonical truth** for task state, claims, leases, checkpoints, and comments. All task mutations append events; the current task state is a projection over that event log.
- **Scoped by `project`**: each task carries its FlowBoard project name.
- **Append-only**. History is reconstructable by replaying events. Checkpoints and comments are first-class events, not mutable fields.

## Integration boundary

FlowBoard does not try to mirror every HZL capability in the UI. HZL is the runtime/ledger layer; FlowBoard exposes the parts needed for reliable agent work:

- task state projections
- claims and leases
- checkpoints and comments
- stuck/stale signals
- workflow `start`, `handoff`, and `delegate`
- hook drain for completion notifications

Search, backup, pruning, dependency validation, and hook observability are integrated only when they serve a concrete FlowBoard workflow.

## Storage layout

| File | Role |
|------|------|
| `~/.openclaw/workspace/.hzl/flowboard.db` | HZL event store (canonical record), plus the canvas tables |
| `~/.openclaw/workspace/.hzl/flowboard-cache.db` | What FlowBoard reads from: task projections, project registry, agent and session bindings, settings, queued hook deliveries |

**Do not delete `flowboard-cache.db*`.** FlowBoard does not rebuild it from the events. If it is missing or was made anew, FlowBoard is locked: every request answers `503 CACHE_DATABASE_LOST`, and no data is changed.

Then stop the dashboard, tell the user and create nothing: restoring is their decision. All current `flowboard.db*` and `flowboard-cache.db*` files go to another folder first (a `-wal` left behind gets mixed in). Then restore both only as a pair from the same backup; later changes are not in it. An older cache next to a newer `flowboard.db` silently misses changes and hands out task ids twice.

## Lease semantics

- A claim records `agent` + `lease_until` (default 30 minutes).
- **Only the claiming agent** may checkpoint or complete; `release` alone accepts `force: true`.
- **Expired lease → steal allowed.** Another agent may claim the task; the original agent loses ownership.
- `depends_on` is stored, but FlowBoard does not enforce it.

The lease is a soft coordination primitive, not a lock. Read recent checkpoints and comments before resuming long-running work.

## Workflow semantics

`POST /api/workflows/start`, `handoff` and `delegate` are the preferred agent-facing path (`agent-bridge`); claim, release and complete serve UI actions and edge cases. An `opId` sent to `handoff` or `delegate` is remembered until the server restarts.

## Multi-agent state isolation

FlowBoard layers its own metadata tables on top of HZL:

| Table | Purpose |
|-------|---------|
| `flowboard_projects` | Canonical project registry (name, display_name, status, assigned_agents, config) |
| `flowboard_agents`   | Per-agent active-project state (`agent_id`, `active_project`, `activated_at`) |
| `flowboard_session_projects` | Optional session-scoped project binding (`agent_id`, `session_key`, `active_project`, `activated_at`, `last_seen`); falls back to `flowboard_agents` (ADR-0039) |

The `flowboard_agents` table is what makes per-agent project activation work. Two agents activating different projects simultaneously each get their own row and their own per-run live-injected `FLOWBOARD.md` content (the `project-context` hook keys off `agentId` derived from the workspace directory) — without collision on a shared file.

## What does NOT live in HZL

HZL owns coordination state. The following remain filesystem artifacts:

- `PROJECT.md`, `SESSIONS.md`, `DECISIONS.md` — human-readable project docs
- `context/*.md`, `design/D-*.md`, `specs/*.md` — capability docs, design topics and specs

Idea-canvas state is a special case: since T-344 it lives as plain relational tables (`canvas_notes`, `canvas_connections`, `canvas_meta`) in the events DB *file*, but it is **not** event-sourced and **not** derivable from events (ADR-0025). Legacy `canvas.json` files only persist in unmigrated projects and as `.pre-db.bak` backups. The versions of design topics lie in the same file for the same reason (`design_versions`, ADR-0049); the current text of a topic is its file in `design/`.

If you find code treating any of these as derivable from HZL events, that is a bug.

## Operational pointers

- **Migrations**: `dashboard/migrations.js` holds the idempotent migrations m001–m012; they run on server startup. `node dashboard/migrate-tasks.js` is a separate one-shot `tasks.json` import (dry run unless `--execute`; stop the dashboard first). The canvas *data* import is user-gated: `GET /api/migrations/canvas/status`, `POST /api/migrations/canvas/run`.
- **Env flags**: HZL is always enabled (the `HZL_ENABLED` flag was removed in T-129-1); `HZL_DB_PATH` overrides the default database path.
- **Maintenance / DB size** (ADR-0045): `node dashboard/scripts/hzl-maintenance.mjs --db <events DB>` inspects the events DB (dry run by default). Compaction runs with the dashboard service **stopped via your service manager** (for example `launchctl bootout`; killing the process lets a keep-alive policy restart it into a lock crash-loop): `--apply --backup-dir <dir> --archive-dir <dir>` backs up both DB files (including `-wal`/`-shm`) and integrity-checks both copies, archives transient stuck-indicator noise events (no actor attribution) and identical no-op metadata rewrites (`--skip-identical` to keep the latter) as gzip'ed JSONL plus a manifest, deletes them in one transaction (append-only trigger restored), updates the integrity watermark and runs `VACUUM`. Keep a few GB free for the WAL during the delete and keep the backup on other storage than the live volume (copy it off before restarting). The tool refuses (exit 3) while another connection holds the DB. `--verify-against <backup>/<events DB name>` proves the projections are unchanged. If `--apply` did not exit 0 after the delete, run `--repair-watermark --archive <archive> --apply` **before** starting the service (it re-stores the watermark once the manifest checks pass; after the service has appended events its max-id check can no longer pass). After starting the service, check the boot log for `REGRESSION`. **Restore path:** only the file backup (DB + `-wal` + `-shm` of both files, as a pair). The archive is audit-only and must never be re-imported with `BackupService.importEvents` (new ids above the maximum and replay would overwrite current metadata with stale snapshots). `--checkpoint-only --apply` runs a `PASSIVE` checkpoint while the service is running (never blocks its writers) and `TRUNCATE` + `VACUUM` (freelist above `--vacuum-threshold`, default 20 %) only when idle.

## Related

- `api-access` — endpoint reference, task model, lifecycle protocol
- `agent-bridge` — workflow-first execution protocol, checkpoint/complete behavior, handoff, multi-agent patterns
- `key-principles` — why DB is canonical and state files are transitional
