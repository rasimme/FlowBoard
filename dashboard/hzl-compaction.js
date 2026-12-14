'use strict';

/**
 * HZL transient-noise compaction (ADR-0045).
 *
 * The HZL `events` table is append-only (ADR-0007/0008). Before T-531 the
 * stuck-task monitor re-persisted the complete FlowBoard metadata object on
 * every sweep because the transient stuck indicator carries two volatile
 * fields — `updatedAt` (the sweep time) and `message` (a derived text such
 * as "no checkpoint for 42min"). Each sweep therefore appended one full
 * `task_updated`/`metadata` event per stuck task, which made the events DB
 * grow by gigabytes without carrying any information.
 *
 * This module holds the shared, pure classification used by
 *   - the live monitor write path (hzl-service.js): persist an indicator only
 *     when it changed materially, and
 *   - the offline maintenance CLI (scripts/hzl-maintenance.mjs): identify the
 *     historical noise events that may be archived and removed.
 *
 * Plus the database-level compaction primitives, kept here (not in the CLI)
 * so they are testable against throwaway databases.
 */

const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');

/** Indicator fields that change on every sweep without carrying state. */
const STUCK_INDICATOR_VOLATILE_FIELDS = Object.freeze(['updatedAt', 'message']);

function _isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Key-order-insensitive deep equality for JSON values. */
function deepEqualJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqualJson(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a).filter(k => a[k] !== undefined);
  const kb = Object.keys(b).filter(k => b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqualJson(a[k], b[k])) return false;
  }
  return true;
}

/** The indicator without its volatile fields (null for a missing indicator). */
function materialStuckIndicator(indicator) {
  if (!_isPlainObject(indicator)) return null;
  const out = { ...indicator };
  for (const field of STUCK_INDICATOR_VOLATILE_FIELDS) delete out[field];
  return out;
}

/**
 * True when two indicators describe the same incident state, i.e. they only
 * differ in volatile fields. Used by the monitor to skip no-op writes.
 */
function stuckIndicatorMateriallyEqual(a, b) {
  return deepEqualJson(materialStuckIndicator(a), materialStuckIndicator(b));
}

function _stripVolatileFromMetadata(metadata) {
  const indicator = metadata?.flowboard?.stuckIndicator;
  if (!_isPlainObject(indicator)) return metadata;
  return {
    ...metadata,
    flowboard: { ...metadata.flowboard, stuckIndicator: materialStuckIndicator(indicator) },
  };
}

/**
 * Classify one `task_updated` event payload (`data`) as transient indicator
 * noise: a `metadata` update whose old and new value carry a stuck indicator
 * on both sides and differ ONLY in the indicator's volatile fields.
 *
 * Fully identical old/new values are deliberately NOT classified as noise —
 * the compaction exception is limited to the documented pattern.
 */
function isTransientIndicatorNoise(data) {
  if (!_isPlainObject(data) || data.field !== 'metadata') return false;
  const oldValue = data.old_value;
  const newValue = data.new_value;
  if (!_isPlainObject(oldValue) || !_isPlainObject(newValue)) return false;
  if (!_isPlainObject(oldValue.flowboard?.stuckIndicator)) return false;
  if (!_isPlainObject(newValue.flowboard?.stuckIndicator)) return false;
  if (deepEqualJson(oldValue, newValue)) return false;
  return deepEqualJson(_stripVolatileFromMetadata(oldValue), _stripVolatileFromMetadata(newValue));
}

// ---------------------------------------------------------------------------
// Database primitives (better-sqlite3 / libsql compatible handles)
// ---------------------------------------------------------------------------

const DELETE_TRIGGER = 'events_no_delete';

// SQL prefilter: the volatile paths removed on both sides compare equal as
// minified JSON text. Cheap, and it can only produce false negatives (key
// order differences), never false positives; every candidate is re-verified
// in JS with isTransientIndicatorNoise().
const CANDIDATE_SQL = `
  SELECT id, task_id, data FROM events
  WHERE id > ? AND type = 'task_updated'
    AND json_extract(data, '$.field') = 'metadata'
    AND json_type(data, '$.old_value.flowboard.stuckIndicator') = 'object'
    AND json_type(data, '$.new_value.flowboard.stuckIndicator') = 'object'
    AND json_remove(json_extract(data, '$.old_value'),
          '$.flowboard.stuckIndicator.updatedAt', '$.flowboard.stuckIndicator.message')
      = json_remove(json_extract(data, '$.new_value'),
          '$.flowboard.stuckIndicator.updatedAt', '$.flowboard.stuckIndicator.message')
  ORDER BY id ASC LIMIT ?`;

/**
 * Classify a `metadata` update whose old and new value are deeply identical
 * (a no-op rewrite). Opt-in for compaction via `includeIdentical`.
 */
function isIdenticalMetadataRewrite(data) {
  if (!_isPlainObject(data) || data.field !== 'metadata') return false;
  if (!_isPlainObject(data.old_value) || !_isPlainObject(data.new_value)) return false;
  return deepEqualJson(data.old_value, data.new_value);
}

const IDENTICAL_SQL = `
  SELECT id, task_id, data FROM events
  WHERE id > ? AND type = 'task_updated'
    AND json_extract(data, '$.field') = 'metadata'
    AND json_extract(data, '$.old_value') = json_extract(data, '$.new_value')
  ORDER BY id ASC LIMIT ?`;

/**
 * Find the ids of all removable noise events. Never returns the latest
 * metadata event of a task (it carries the current projected metadata).
 * `includeIdentical` additionally selects deeply identical old/new
 * metadata rewrites (no-op events).
 */
function findTransientNoise(eventsDb, { batchSize = 5000, onProgress, includeIdentical = false } = {}) {
  const latestByTask = new Map();
  for (const row of eventsDb.prepare(`
      SELECT task_id, MAX(id) AS max_id FROM events
      WHERE type = 'task_updated' AND json_extract(data, '$.field') = 'metadata'
      GROUP BY task_id`).all()) {
    latestByTask.set(row.task_id, row.max_id);
  }
  const stmt = eventsDb.prepare(CANDIDATE_SQL);
  const ids = [];
  let candidates = 0;
  let protectedLatest = 0;
  let protectedIdentical = 0;
  let lastId = 0;
  for (;;) {
    const rows = stmt.all(lastId, batchSize);
    if (rows.length === 0) break;
    for (const row of rows) {
      lastId = row.id;
      candidates++;
      let data;
      try { data = JSON.parse(row.data); } catch { continue; }
      if (!isTransientIndicatorNoise(data)) continue;
      if (latestByTask.get(row.task_id) === row.id) { protectedLatest++; continue; }
      ids.push(row.id);
    }
    if (onProgress) onProgress({ scannedUpTo: lastId, candidates, matched: ids.length });
  }
  let identical = 0;
  if (includeIdentical) {
    const identicalStmt = eventsDb.prepare(IDENTICAL_SQL);
    lastId = 0;
    for (;;) {
      const rows = identicalStmt.all(lastId, batchSize);
      if (rows.length === 0) break;
      for (const row of rows) {
        lastId = row.id;
        let data;
        try { data = JSON.parse(row.data); } catch { continue; }
        if (!isIdenticalMetadataRewrite(data)) continue;
        if (latestByTask.get(row.task_id) === row.id) { protectedIdentical++; continue; }
        ids.push(row.id);
        identical++;
      }
    }
    ids.sort((a, b) => a - b);
  }
  return {
    ids,
    candidates,
    stuckRefresh: ids.length - identical,
    identical,
    protectedLatest,
    protectedIdentical,
    metadataTasks: latestByTask.size,
  };
}

/** Serialize one events row exactly like hzl-core BackupService.exportEvents. */
function exportEventLine(row) {
  return JSON.stringify({
    event_id: row.event_id,
    task_id: row.task_id,
    type: row.type,
    data: JSON.parse(row.data),
    author: row.author ?? undefined,
    agent_id: row.agent_id ?? undefined,
    session_id: row.session_id ?? undefined,
    correlation_id: row.correlation_id ?? undefined,
    causation_id: row.causation_id ?? undefined,
    timestamp: row.timestamp,
  });
}

function* _chunks(list, size) {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

/**
 * Write the given events (ascending id order) as gzip'ed JSONL. Resolves to
 * `{ lines, eventIds }` where eventIds is the ordered event_id list written.
 */
async function writeArchive(eventsDb, ids, archivePath, { chunkSize = 500 } = {}) {
  const out = fs.createWriteStream(archivePath, { flags: 'wx', mode: 0o600 });
  const gzip = zlib.createGzip({ level: 6 });
  const done = new Promise((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    gzip.on('error', reject);
  });
  gzip.pipe(out);
  const eventIds = [];
  for (const chunk of _chunks(ids, chunkSize)) {
    const rows = eventsDb.prepare(`
      SELECT id, event_id, task_id, type, data, author, agent_id, session_id,
             correlation_id, causation_id, timestamp
      FROM events WHERE id IN (${chunk.map(() => '?').join(',')}) ORDER BY id ASC`).all(...chunk);
    if (rows.length !== chunk.length) {
      gzip.destroy();
      throw new Error(`archive: expected ${chunk.length} rows, read ${rows.length}`);
    }
    for (const row of rows) {
      eventIds.push(row.event_id);
      if (!gzip.write(`${exportEventLine(row)}\n`)) {
        await new Promise(resolve => gzip.once('drain', resolve));
      }
    }
  }
  gzip.end();
  await done;
  return { lines: eventIds.length, eventIds };
}

/** Re-read an archive and verify it contains exactly the expected events. */
async function verifyArchive(archivePath, expectedEventIds) {
  const input = fs.createReadStream(archivePath).pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let lines = 0;
  for await (const line of rl) {
    if (!line) continue;
    const parsed = JSON.parse(line);
    if (parsed.event_id !== expectedEventIds[lines]) {
      throw new Error(`archive verification failed at line ${lines + 1}: event_id mismatch`);
    }
    lines++;
  }
  if (lines !== expectedEventIds.length) {
    throw new Error(`archive verification failed: ${lines} lines, expected ${expectedEventIds.length}`);
  }
  return { lines };
}

/**
 * Delete the given events inside ONE transaction: the append-only delete
 * trigger is dropped, the rows are removed, and the trigger is recreated
 * with its exact original SQL. Any failure rolls everything back, including
 * the trigger drop.
 */
function deleteEventsWithTrigger(eventsDb, ids) {
  const trigger = eventsDb.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?"
  ).get(DELETE_TRIGGER);
  if (!trigger?.sql) throw new Error(`append-only trigger ${DELETE_TRIGGER} not found — refusing to compact`);
  const before = eventsDb.prepare('SELECT COUNT(*) AS c FROM events').get().c;
  eventsDb.exec('BEGIN IMMEDIATE');
  try {
    eventsDb.exec('CREATE TEMP TABLE IF NOT EXISTS hzl_compaction_ids (id INTEGER PRIMARY KEY)');
    eventsDb.exec('DELETE FROM temp.hzl_compaction_ids');
    const insert = eventsDb.prepare('INSERT INTO temp.hzl_compaction_ids (id) VALUES (?)');
    for (const id of ids) insert.run(id);
    eventsDb.exec(`DROP TRIGGER ${DELETE_TRIGGER}`);
    const result = eventsDb.prepare('DELETE FROM events WHERE id IN (SELECT id FROM temp.hzl_compaction_ids)').run();
    eventsDb.exec(trigger.sql);
    const restored = eventsDb.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?"
    ).get(DELETE_TRIGGER);
    if (restored?.sql !== trigger.sql) throw new Error('append-only trigger was not restored verbatim');
    const after = eventsDb.prepare('SELECT COUNT(*) AS c FROM events').get().c;
    if (result.changes !== ids.length || before - after !== ids.length) {
      throw new Error(`delete count mismatch: expected ${ids.length}, deleted ${result.changes}`);
    }
    eventsDb.exec('DROP TABLE temp.hzl_compaction_ids');
    eventsDb.exec('COMMIT');
    return { deleted: result.changes, before, after };
  } catch (error) {
    try { eventsDb.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

module.exports = {
  STUCK_INDICATOR_VOLATILE_FIELDS,
  DELETE_TRIGGER,
  deepEqualJson,
  materialStuckIndicator,
  stuckIndicatorMateriallyEqual,
  isTransientIndicatorNoise,
  isIdenticalMetadataRewrite,
  findTransientNoise,
  exportEventLine,
  writeArchive,
  verifyArchive,
  deleteEventsWithTrigger,
};
