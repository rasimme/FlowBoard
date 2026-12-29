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
   - The event is a `task_updated` event for the field `metadata` and carries no actor attribution: `author`, `agent_id`, `session_id`, `correlation_id` and `causation_id` are all NULL. Actor-attributed events are never deleted.
   - Either its `old_value` and `new_value` both contain a stuck indicator and differ **only** in `flowboard.stuckIndicator.updatedAt` and/or `flowboard.stuckIndicator.message` (deep, key-order-insensitive comparison), **or** `old_value` and `new_value` are deeply identical (a no-op rewrite, e.g. a boot-time normalization that re-wrote unchanged metadata). Identical rewrites are included by default; `--skip-identical` limits a run to the stuck-indicator pattern.
   - It is not the latest `metadata` event of its task. The latest event carries the projected metadata and is always kept. Consequently a task's last projection-affecting event is never deleted, and `MAX(id)` never changes.
   - Every deleted event has first been written to a gzip'ed JSONL audit archive (the `BackupService.exportEvents` line shape plus the original `id` and `schema_version`), and the archive has been re-read and verified line by line against the source rows (id, order and full content) before the deletion starts. A manifest next to the archive (`<archive>.manifest.json`: pre-compaction count and max id, deleted count, archive sha256) is written before the deletion.
   - A full file backup of the events and cache DB (including `-wal`/`-shm`) exists, and both copies passed `PRAGMA integrity_check` (or `quick_check` when requested). The cache copy matters: it holds non-rebuildable `hook_outbox` and `workflow_ops`.
   - The service is stopped. The tool holds an exclusive SQLite lock for the whole run and refuses to start (exit code 3) when any other connection is open.
   - The deletion runs in one transaction: the `events_no_delete` trigger is dropped, the rows are deleted, the trigger is recreated from its exact original SQL from `sqlite_master`, and the recreated SQL is verified. Any failure rolls back everything, including the trigger drop.

3. **Projections.** Removing these events does not change any projection: each removed event's metadata is fully replaced by a later kept `metadata` event of the same task, which also rewrites `updated_at` and `last_event_id`. Event ids are never renumbered, so projection cursors (`projection_state.last_event_id`) stay valid. The cache DB is therefore **not** deleted (it also holds non-rebuildable state such as the hook outbox and settings). The tool can prove equivalence for a concrete database with `--verify-against <backup>`, which rebuilds all projections from both files into temporary caches and compares them row by row.

4. **Integrity watermark.** Compaction lowers `COUNT(*)` on purpose. Before deleting anything the tool runs the ADR-0018 comparison and aborts when a regression is already present, so a compaction can never mask a real rollback. After the deletion it stores the new watermark and records `integrity.last_compaction` (time, counts, archive file name) in `hzl_local_meta`. The next boot therefore sees no regression. The watermark and the marker are written in one cache-DB transaction, and the `max_id` assertion runs inside the delete transaction (a violation rolls the delete back).

   The delete and the watermark write live in two different database files and cannot be one transaction. If the process dies in between, the events are already compacted but the stored watermark still carries the old counts: the next boot would report a regression and a rerun refuses to start. Recovery is `--repair-watermark --archive <archive> [--apply]` (service stopped). It re-stores the watermark only after confirming that the archive matches its manifest (sha256, line count), that the current event count plus the archived count equals the pre-compaction count, that `MAX(id)` is unchanged, and that none of the archived events still exist. Without `--apply` it only performs these checks.

5. **The archive is audit-only, never a restore path.** The file backup (events DB and cache DB with their `-wal`/`-shm` files) is the only restore path. Do **not** re-import the archive with `BackupService.importEvents`: re-imported events receive new ids above the current maximum, and the projection replay would then apply these stale metadata snapshots after the current ones and overwrite current task metadata (a test re-import of 20,000 archived events reverted the status of 347 tasks). To go back, stop the service and restore the backup files as a pair.

## Consequences

- The append-only invariant stays the default and stays enforced by triggers. The only sanctioned exception is the documented, archived, offline compaction of the two patterns above; a new noise pattern needs a new ADR, not an extension of the tool.
- Removed events remain readable in the audit archive; restoring is only possible from the file backup (see Decision 5). Keep the backup until the compacted DB has proven itself, and keep it off the volume that hosts the live DB.
- History readers that walk raw events no longer see the removed noise events.
- `--checkpoint-only` uses a `PASSIVE` checkpoint with a short busy timeout while the DB is in use (it never blocks the server's writers, but may leave the WAL file large) and `TRUNCATE` plus an optional `VACUUM` only when it can take the exclusive lock (service idle). Scheduling it against a running service is therefore low-risk but does not shrink the WAL; compaction and `VACUUM` are deliberate operator actions with the service stopped.

## Operator procedure

1. Run the dry run with an explicit `--db <events DB>` (read-only, service may keep running) and review the counts.
2. Stop the service through your service manager in a way that does not restart it (for example `launchctl bootout` for a launchd job). Do not just kill the process: a keep-alive policy restarts it and it would crash-loop on the lock.
3. Make sure the volume has several GB free: the single delete transaction writes through the WAL, and `VACUUM` needs room for a rebuilt copy.
4. Run `--apply --db <events DB> --backup-dir <dir> --archive-dir <dir>` (pass `--cache-db` if the events DB name does not end in `.db`). If no cache DB exists, the watermark pre-check and update are skipped. FlowBoard is locked without that file, so restore it first (T-548).
5. Copy the backup to different storage before restarting; a copy-on-write clone on the same APFS volume protects against operator error but not against volume loss.
6. Optionally run `--verify-against <backup>/<events DB name>` to prove the projections are unchanged.
7. If `--apply` did not exit 0 after the delete committed, run `--repair-watermark --archive <archive> --apply` (Decision 4) **before** starting the service: once the service appends events, the repair's max-id check can no longer pass.
8. Start the service and check the boot log for `REGRESSION`.

## Alternatives considered

- **Keep everything, only fix the writer.** Stops the growth but leaves gigabytes of noise that slow every full scan, rebuild and backup forever.
- **Rewrite the history into a new events table.** Equivalent result with much higher risk (event ids, triggers, cursors) and no archive of what changed.
- **Delete the cache DB to force a rebuild.** Unnecessary (projections are unchanged) and destructive for the non-rebuildable cache tables.
