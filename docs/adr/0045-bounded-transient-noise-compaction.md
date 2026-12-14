# ADR-0045: Bounded exception to the append-only events table — offline compaction of transient monitor noise and no-op rewrites

## Status
Accepted

## Date
2026-12-14

## Source
- `dashboard/hzl-service.js` — `evaluateStuckIndicators()` / `reevaluateStuckIndicator()` (material-change rule)
- `dashboard/hzl-compaction.js` — shared classification and compaction primitives
- `dashboard/scripts/hzl-maintenance.mjs` — offline maintenance CLI
- `dashboard/test-hzl-db-growth.js`, `dashboard/test-hzl-maintenance.js` — regression and CLI contracts
- ADR-0007 / ADR-0008 (HZL event store, single writer), ADR-0018 (integrity watermark), ADR-0031 (transient stuck indicator)

## Context

The `events` table is append-only; the `events_no_update` and `events_no_delete` triggers enforce this at the SQL layer, and ADR-0018 detects file-level rollback with a watermark of `MAX(id)` and `COUNT(*)`.

The transient stuck indicator (ADR-0031) is stored inside the task's FlowBoard metadata. It carries two volatile fields: `updatedAt` (the time of the last monitor sweep) and `message` (derived text such as `no checkpoint for 42min`). The monitor compared the freshly built indicator with the stored one by serialized equality, so both fields made every sweep look like a change. Every sweep (every few minutes) therefore appended one `task_updated` event with the **complete** old and new metadata object for every stuck task. A long-running installation accumulated more than a million such events — several gigabytes — although none of them carried information: each one only restates the previous state with a newer timestamp and a larger minute counter.

A second, smaller pattern exists: `metadata` updates whose old and new value are identical. They were produced by normalization paths that re-wrote unchanged metadata (their writer is fixed separately) and carry no information either.

Fixing the writers stops the growth, but the existing noise stays forever under a strict append-only rule. Restoring the database from a pre-growth backup is not an option because the noise is interleaved with real history.

## Decision

1. **Writer rule.** The monitor persists the stuck indicator only when it changes *materially*, i.e. when it differs after removing `updatedAt` and `message`. The in-memory read model still receives the fresh indicator, so the API and UI show the current message. Notification backoff writes are unaffected; they are already bounded by their persisted, exponentially growing window.

2. **Bounded compaction exception.** An offline maintenance tool may delete events from the `events` table under all of these conditions, and no others:
   - The event is a `task_updated` event for the field `metadata`.
   - Either its `old_value` and `new_value` both contain a stuck indicator and differ **only** in `flowboard.stuckIndicator.updatedAt` and/or `flowboard.stuckIndicator.message` (deep, key-order-insensitive comparison), **or** `old_value` and `new_value` are deeply identical (a no-op rewrite, e.g. a boot-time normalization that re-wrote unchanged metadata). Identical rewrites are included by default; `--skip-identical` limits a run to the stuck-indicator pattern.
   - It is not the latest `metadata` event of its task. The latest event carries the projected metadata and is always kept. Consequently a task's last projection-affecting event is never deleted, and `MAX(id)` never changes.
   - Every deleted event has first been written to a gzip'ed JSONL archive in the `BackupService.exportEvents` line format, and the archive has been re-read and verified (line count and event ids) before the deletion starts.
   - A full file backup of the events and cache DB (including `-wal`/`-shm`) exists and passed `PRAGMA integrity_check` (or `quick_check` when requested).
   - The service is stopped. The tool holds an exclusive SQLite lock for the whole run and refuses to start (exit code 3) when any other connection is open.
   - The deletion runs in one transaction: the `events_no_delete` trigger is dropped, the rows are deleted, the trigger is recreated from its exact original SQL from `sqlite_master`, and the recreated SQL is verified. Any failure rolls back everything, including the trigger drop.

3. **Projections.** Removing these events does not change any projection: each removed event's metadata is fully replaced by a later kept `metadata` event of the same task, which also rewrites `updated_at` and `last_event_id`. Event ids are never renumbered, so projection cursors (`projection_state.last_event_id`) stay valid. The cache DB is therefore **not** deleted (it also holds non-rebuildable state such as the hook outbox and settings). The tool can prove equivalence for a concrete database with `--verify-against <backup>`, which rebuilds all projections from both files into temporary caches and compares them row by row.

4. **Integrity watermark.** Compaction lowers `COUNT(*)` on purpose. Before deleting anything the tool runs the ADR-0018 comparison and aborts when a regression is already present, so a compaction can never mask a real rollback. After the deletion it stores the new watermark and records `integrity.last_compaction` (time, counts, archive file name) in `hzl_local_meta`. The next boot therefore sees no regression.

## Consequences

- The append-only invariant stays the default and stays enforced by triggers. The only sanctioned exception is the documented, archived, offline compaction of the two patterns above; a new noise pattern needs a new ADR, not an extension of the tool.
- Removed events remain recoverable from the archive (`BackupService.importEvents` uses `INSERT OR IGNORE` by `event_id`) and from the file backup.
- History readers that walk raw events no longer see the removed noise events.
- `--checkpoint-only` (WAL truncate, VACUUM only when idle and the freelist exceeds a threshold) is safe to schedule regularly; compaction is a deliberate operator action.

## Alternatives considered

- **Keep everything, only fix the writer.** Stops the growth but leaves gigabytes of noise that slow every full scan, rebuild and backup forever.
- **Rewrite the history into a new events table.** Equivalent result with much higher risk (event ids, triggers, cursors) and no archive of what changed.
- **Delete the cache DB to force a rebuild.** Unnecessary (projections are unchanged) and destructive for the non-rebuildable cache tables.
