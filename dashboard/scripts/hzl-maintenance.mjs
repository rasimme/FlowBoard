#!/usr/bin/env node
// hzl-maintenance.mjs — offline maintenance for the HZL events DB (T-531, ADR-0045).
//
// Modes
//   (default)          transient-noise compaction: backup -> archive -> delete -> VACUUM
//                      (stuck-indicator volatile-only updates + identical no-op metadata rewrites)
//   --checkpoint-only  WAL checkpoint (PASSIVE while the DB is in use, TRUNCATE
//                      when idle) and an optional VACUUM when idle and the
//                      freelist exceeds a threshold
//   --verify-against   rebuild projections from two events DBs and compare them
//   --repair-watermark recovery after an interrupted compaction: re-store the
//                      integrity watermark from the archive manifest
//
// Everything is a dry run unless --apply is given.
//
// Compaction must run with the dashboard service STOPPED. The tool takes an
// exclusive SQLite lock on the events DB (and the cache DB) for the whole run
// and refuses to continue when it cannot get it — an open server connection
// holds that lock away.
//
// Usage:
//   node scripts/hzl-maintenance.mjs [--db <path>]                       # dry run
//   node scripts/hzl-maintenance.mjs --db <path> --apply \
//        --backup-dir <dir> --archive-dir <dir>                          # compact
//   node scripts/hzl-maintenance.mjs --checkpoint-only [--apply] [--vacuum-threshold <pct>]
//   node scripts/hzl-maintenance.mjs --db <compacted> --verify-against <original>
//   node scripts/hzl-maintenance.mjs --db <path> --repair-watermark --archive <file> [--apply]
//
// Exit codes: 0 ok, 1 failure (nothing deleted unless stated), 2 usage error,
// 3 database in use (service still running).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const Database = require('libsql');
const compaction = require(path.join(__dirname, '..', 'hzl-compaction.js'));
const integrity = require(path.join(__dirname, '..', 'hzl-integrity.js'));
const { workspaceDir } = require(path.join(__dirname, '..', 'workspace-dir.js'));

const COMPACTION_MARKER_KEY = 'integrity.last_compaction';

class UsageError extends Error {}
class LockedError extends Error {}

function usage() {
  console.log(`Usage: node scripts/hzl-maintenance.mjs [options]

Options:
  --db <path>              events DB (default: $HZL_DB_PATH or
                           $OPENCLAW_WORKSPACE/.hzl/flowboard.db)
  --cache-db <path>        cache DB (default: <db without .db>-cache.db; required
                           when the events DB name does not end in .db)
  --apply                  perform changes (default is a dry run)
  --backup-dir <dir>       required with --apply (compaction): backup target
  --archive-dir <dir>      required with --apply (compaction): JSONL.gz archive target
  --quick-check            verify the backup with PRAGMA quick_check instead of
                           the slower integrity_check
  --skip-vacuum            compaction without the final VACUUM
  --skip-identical         do not compact metadata events whose old and new
                           value are identical (no-op rewrites; compacted
                           by default)
  --checkpoint-only        only checkpoint the WAL (PASSIVE while the DB is in
                           use); TRUNCATE + VACUUM (freelist above
                           --vacuum-threshold) only when the DB is idle
  --vacuum-threshold <pct> freelist share that triggers VACUUM (default 20)
  --verify-against <path>  rebuild projections from --db and <path> into
                           temporary cache DBs and compare them (read-only)
  --repair-watermark       re-store the integrity watermark after an interrupted
                           compaction; needs --archive, checks the archive
                           manifest against the live DB (add --apply to write)
  --archive <file>         archive (.jsonl.gz) written by the interrupted run
  -h, --help               show this help`);
}

function parseArgs(argv) {
  const opts = { includeIdentical: true, apply: false, quickCheck: false, skipVacuum: false, checkpointOnly: false, vacuumThreshold: 20 };
  const takeValue = (i, name) => {
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new UsageError(`${name} needs a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--db': opts.db = takeValue(i, arg); i++; break;
      case '--backup-dir': opts.backupDir = takeValue(i, arg); i++; break;
      case '--archive-dir': opts.archiveDir = takeValue(i, arg); i++; break;
      case '--verify-against': opts.verifyAgainst = takeValue(i, arg); i++; break;
      case '--cache-db': opts.cacheDb = takeValue(i, arg); i++; break;
      case '--archive': opts.archive = takeValue(i, arg); i++; break;
      case '--repair-watermark': opts.repairWatermark = true; break;
      case '--vacuum-threshold': {
        const n = Number(takeValue(i, arg)); i++;
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new UsageError('--vacuum-threshold must be 0..100');
        opts.vacuumThreshold = n;
        break;
      }
      case '--apply': opts.apply = true; break;
      case '--quick-check': opts.quickCheck = true; break;
      case '--skip-vacuum': opts.skipVacuum = true; break;
      case '--skip-identical': opts.includeIdentical = false; break;
      case '--checkpoint-only': opts.checkpointOnly = true; break;
      case '-h': case '--help': opts.help = true; break;
      default: throw new UsageError(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.db) {
    opts.db = process.env.HZL_DB_PATH || path.join(workspaceDir(), '.hzl', 'flowboard.db');
  }
  opts.db = path.resolve(opts.db);
  if (opts.cacheDb) opts.cacheDb = path.resolve(opts.cacheDb);
  if (opts.repairWatermark && !opts.archive) throw new UsageError('--repair-watermark needs --archive <file>');
  if (opts.archive && !opts.repairWatermark) throw new UsageError('--archive is only valid with --repair-watermark');
  if (opts.apply && !opts.checkpointOnly && !opts.verifyAgainst && !opts.repairWatermark && (!opts.backupDir || !opts.archiveDir)) {
    throw new UsageError('--apply requires --backup-dir and --archive-dir');
  }
  return opts;
}

const log = (...args) => console.log(...args);
const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function fileSize(p) {
  try { return fs.statSync(p).size; } catch { return 0; }
}

function dbFiles(dbPath) {
  return [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
}

function totalSize(dbPath) {
  return dbFiles(dbPath).reduce((sum, f) => sum + fileSize(f), 0);
}

/**
 * The cache DB belonging to an events DB. An explicit --cache-db wins; the
 * default is derived only from a `*.db` name so it can never resolve to the
 * events DB itself.
 */
function cachePathFor(opts) {
  if (opts.cacheDb) return opts.cacheDb;
  if (!/\.db$/.test(opts.db)) {
    throw new UsageError(`cannot derive the cache DB path from ${opts.db} (name does not end in .db); pass --cache-db <path>`);
  }
  const derived = opts.db.replace(/\.db$/, '-cache.db');
  if (derived === opts.db) throw new UsageError('derived cache DB path equals the events DB; pass --cache-db <path>');
  return derived;
}

/**
 * Open a DB and take an exclusive lock that is held until close(). An open
 * connection of the running server prevents this, so success proves that no
 * other process uses the database for the duration of the run.
 */
function openExclusive(dbPath, { busyMs = 1000 } = {}) {
  const db = new Database(dbPath, { timeout: busyMs / 1000 });
  try {
    db.exec(`PRAGMA busy_timeout = ${busyMs}`);
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE');
    db.exec('COMMIT');
    return db;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    if (/locked|busy/i.test(error.message)) {
      throw new LockedError(`${dbPath} is in use (${error.message}). Stop the dashboard service first.`);
    }
    throw error;
  }
}

function eventStats(db) {
  const row = db.prepare('SELECT COUNT(*) AS count, MAX(id) AS max_id FROM events').get();
  const pages = db.prepare('PRAGMA page_count').get().page_count;
  const freelist = db.prepare('PRAGMA freelist_count').get().freelist_count;
  return { count: row.count, max_id: row.max_id || 0, pages, freelist };
}

function noiseBytes(db, ids) {
  let bytes = 0;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    bytes += db.prepare(`SELECT COALESCE(SUM(length(data)), 0) AS b FROM events WHERE id IN (${chunk.map(() => '?').join(',')})`)
      .get(...chunk).b;
  }
  return bytes;
}

function backupDatabase(dbPath, cachePath, backupRoot, { quickCheck }) {
  const target = path.join(path.resolve(backupRoot), stamp());
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  const copied = [];
  const cacheCopied = [];
  for (const src of [...dbFiles(dbPath), ...(cachePath ? dbFiles(cachePath) : [])]) {
    if (!fs.existsSync(src)) continue;
    const dest = path.join(target, path.basename(src));
    // COPYFILE_FICLONE uses a copy-on-write clone where the filesystem
    // supports it and falls back to a regular copy otherwise.
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE);
    if (fileSize(dest) !== fileSize(src)) throw new Error(`backup size mismatch for ${src}`);
    copied.push(dest);
  }
  const pragma = quickCheck ? 'quick_check' : 'integrity_check';
  const verifyCopy = (file, withEvents) => {
    const db = new Database(file);
    try {
      const rows = db.prepare(`PRAGMA ${pragma}`).all();
      const result = rows.map(r => Object.values(r)[0]).join('; ');
      if (result !== 'ok') throw new Error(`backup ${pragma} failed for ${path.basename(file)}: ${result}`);
      return withEvents ? db.prepare('SELECT COUNT(*) AS c FROM events').get().c : null;
    } finally {
      db.close();
    }
  };
  const events = verifyCopy(path.join(target, path.basename(dbPath)), true);
  let cacheChecked = false;
  if (cachePath && fs.existsSync(cachePath)) {
    verifyCopy(path.join(target, path.basename(cachePath)), false);
    cacheChecked = true;
  }
  return { dir: target, files: copied, check: pragma, events, cacheChecked };
}

/** Watermark + compaction marker in ONE cache-DB transaction. */
function updateWatermark(cacheDb, current, record) {
  cacheDb.exec('BEGIN IMMEDIATE');
  try {
    integrity.storeWatermark(cacheDb, current);
    cacheDb.prepare('INSERT OR REPLACE INTO hzl_local_meta (key, value) VALUES (?, ?)')
      .run(COMPACTION_MARKER_KEY, JSON.stringify(record));
    cacheDb.exec('COMMIT');
  } catch (error) {
    try { cacheDb.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

const manifestPathFor = archivePath => `${archivePath}.manifest.json`;

function checkpointAndVacuum(db, { vacuum }) {
  const cp = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  if (vacuum) {
    db.exec('VACUUM');
    // In WAL mode VACUUM writes the rebuilt pages through the WAL; fold them
    // back so the reported size is the real on-disk footprint.
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  }
  return cp;
}

async function runCompaction(opts) {
  const started = Date.now();
  const cachePath = opts.apply ? cachePathFor(opts) : null;
  const hasCache = !!cachePath && fs.existsSync(cachePath);
  const sizeBefore = totalSize(opts.db);

  // Dry run: plain connection, no lock needed, nothing is written.
  if (!opts.apply) {
    const db = new Database(opts.db, { readonly: true });
    try {
      const before = eventStats(db);
      const noise = compaction.findTransientNoise(db, { includeIdentical: opts.includeIdentical });
      const bytes = noiseBytes(db, noise.ids);
      log(`DRY RUN — ${opts.db}`);
      log(`  size on disk:         ${mb(sizeBefore)}`);
      log(`  events:               ${before.count} (max id ${before.max_id})`);
      log(`  stuck-refresh noise:  ${noise.stuckRefresh} removable (+${noise.protectedLatest} kept as latest metadata event of their task)`);
      log(`  identical rewrites:   ${opts.includeIdentical ? noise.identical : 0} removable${opts.includeIdentical ? '' : ' (--skip-identical)'} (+${noise.protectedIdentical} kept as latest)`);
      log(`  removable total:      ${noise.ids.length} events, ${mb(bytes)} payload`);
      log(`  events after:         ${before.count - noise.ids.length}`);
      log(`  scan time:            ${((Date.now() - started) / 1000).toFixed(1)} s`);
      log('Re-run with --apply --backup-dir <dir> --archive-dir <dir> (service stopped) to compact.');
      return { dryRun: true, before, removable: noise.ids.length, bytes };
    } finally {
      db.close();
    }
  }

  const db = openExclusive(opts.db);
  let cacheDb = null;
  try {
    cacheDb = hasCache ? openExclusive(cachePath) : null;
  } catch (error) {
    db.close();
    throw error;
  }
  try {
    const before = eventStats(db);

    // Never let a compaction mask a real rollback: the stored watermark must
    // agree with the live events table before anything is removed.
    if (cacheDb) {
      const regression = integrity.checkRegression(integrity.getStoredWatermark(cacheDb), integrity.getCurrentWatermark(db));
      if (regression) {
        throw new Error(`integrity regression already present (${regression.type}: ${regression.before} -> ${regression.after}); resolve it before compacting`);
      }
    }

    log(`APPLY — ${opts.db}`);
    if (!cacheDb) {
      log(`  note: no cache DB at ${cachePath} — watermark pre-check and update are skipped; FlowBoard is locked without this file, see docs/project-mode/hzl.md`);
    }
    log('[1/4] backup');
    const backup = backupDatabase(opts.db, cachePath, opts.backupDir, opts);
    if (backup.events !== before.count) throw new Error('backup event count differs from source');
    log(`  ${backup.dir} (${backup.check} ok on events DB${backup.cacheChecked ? ' and cache DB' : ''}, ${backup.events} events)`);

    log('[2/4] scan + archive');
    const noise = compaction.findTransientNoise(db, { includeIdentical: opts.includeIdentical });
    log(`  removable: ${noise.ids.length} of ${before.count} events (stuck-refresh ${noise.stuckRefresh}, identical ${noise.identical})`);
    let archive = null;
    let deleted = { deleted: 0, before: before.count, after: before.count };
    if (noise.ids.length > 0) {
      fs.mkdirSync(path.resolve(opts.archiveDir), { recursive: true, mode: 0o700 });
      const archivePath = path.join(path.resolve(opts.archiveDir), `hzl-transient-noise-${stamp()}.jsonl.gz`);
      const written = await compaction.writeArchive(db, noise.ids, archivePath);
      await compaction.verifyArchive(archivePath, db, noise.ids);
      archive = { path: archivePath, lines: written.lines, bytes: fileSize(archivePath) };
      log(`  archive ${archivePath} (${written.lines} lines verified against the source rows, ${mb(archive.bytes)})`);

      // Manifest written BEFORE the delete: it is what --repair-watermark
      // checks the live DB against if the run dies between the delete and
      // the watermark write.
      const manifestPath = manifestPathFor(archivePath);
      fs.writeFileSync(manifestPath, `${JSON.stringify({
        version: 1,
        created_at: new Date().toISOString(),
        events_db: path.basename(opts.db),
        pre: { count: before.count, max_id: before.max_id },
        deleted: noise.ids.length,
        post_count: before.count - noise.ids.length,
        archive: { file: path.basename(archivePath), lines: written.lines, sha256: await compaction.sha256File(archivePath) },
      }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      log(`  manifest ${manifestPath}`);

      log('[3/4] delete (single transaction, trigger dropped and restored)');
      deleted = compaction.deleteEventsWithTrigger(db, noise.ids, { expectedMaxId: before.max_id });
      if (cacheDb) {
        try {
          updateWatermark(cacheDb, integrity.getCurrentWatermark(db), {
            at: new Date().toISOString(),
            deleted: deleted.deleted,
            before: deleted.before,
            after: deleted.after,
            archive: path.basename(archivePath),
          });
        } catch (error) {
          throw new Error(`events were deleted but the watermark update failed (${error.message}). Recover with: --db ${opts.db} --repair-watermark --archive ${archivePath} --apply`);
        }
      }
      log(`  deleted ${deleted.deleted}; events ${deleted.before} -> ${deleted.after}`);
    }

    log('[4/4] checkpoint' + (opts.skipVacuum ? '' : ' + VACUUM'));
    const vacuumStart = Date.now();
    checkpointAndVacuum(db, { vacuum: !opts.skipVacuum && noise.ids.length > 0 });
    if (cacheDb) checkpointAndVacuum(cacheDb, { vacuum: false });
    const sizeAfter = totalSize(opts.db);
    log(`  size ${mb(sizeBefore)} -> ${mb(sizeAfter)} (vacuum ${((Date.now() - vacuumStart) / 1000).toFixed(1)} s)`);
    log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return { dryRun: false, backup, archive, deleted, sizeBefore, sizeAfter };
  } finally {
    if (cacheDb) cacheDb.close();
    db.close();
  }
}

function runCheckpointOnly(opts) {
  // libsql keeps a connection's file lock until its statements are garbage
  // collected, so this mode uses exactly one connection: exclusive when the
  // DB is idle (VACUUM allowed), shared when the service is running
  // (PASSIVE checkpoint only — never blocks the live server's writers).
  let db;
  let exclusive = false;
  if (opts.apply) {
    try {
      db = openExclusive(opts.db);
      exclusive = true;
    } catch (error) {
      if (!(error instanceof LockedError)) throw error;
    }
  }
  if (!db) {
    // Short busy timeout: never make the live server's writers wait on us.
    db = new Database(opts.db, { timeout: 0.25, readonly: !opts.apply });
    db.exec('PRAGMA busy_timeout = 250');
  }
  try {
    const stats = eventStats(db);
    const freePct = stats.pages ? (stats.freelist / stats.pages) * 100 : 0;
    log(`${opts.apply ? 'CHECKPOINT' : 'DRY RUN'} — ${opts.db}${opts.apply ? (exclusive ? ' (idle)' : ' (in use)') : ''}`);
    log(`  size ${mb(totalSize(opts.db))}, wal ${mb(fileSize(`${opts.db}-wal`))}, freelist ${freePct.toFixed(1)}%`);
    if (!opts.apply) return { dryRun: true, freePct };
    // TRUNCATE blocks writers while it waits for readers and resets the WAL;
    // only do that when nobody else uses the DB. PASSIVE never blocks them.
    const mode = exclusive ? 'TRUNCATE' : 'PASSIVE';
    const cp = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get();
    log(`  wal_checkpoint(${mode}): busy=${cp.busy} log=${cp.log} checkpointed=${cp.checkpointed}`);
    if (freePct <= opts.vacuumThreshold) {
      log(`  freelist ${freePct.toFixed(1)}% <= ${opts.vacuumThreshold}% — no VACUUM`);
      return { dryRun: false, freePct, vacuumed: false };
    }
    if (!exclusive) {
      log('  database in use — VACUUM skipped (stop the service to reclaim the freelist)');
      return { dryRun: false, freePct, vacuumed: false };
    }
    const before = totalSize(opts.db);
    checkpointAndVacuum(db, { vacuum: true });
    log(`  VACUUM ${mb(before)} -> ${mb(totalSize(opts.db))}`);
    return { dryRun: false, freePct, vacuumed: true };
  } finally {
    db.close();
  }
}

/**
 * Recovery after a compaction that died between the delete commit and the
 * watermark write. Nothing is trusted blindly: the archive is checked against
 * its manifest (sha256, line count), the live DB must satisfy
 * count + deleted == pre-compaction count with an unchanged max id, and none
 * of the archived events may still exist.
 */
async function runRepairWatermark(opts) {
  const archivePath = path.resolve(opts.archive);
  const manifestPath = manifestPathFor(archivePath);
  if (!fs.existsSync(archivePath)) throw new Error(`archive not found: ${archivePath}`);
  if (!fs.existsSync(manifestPath)) throw new Error(`manifest not found: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.version !== 1) throw new Error(`unsupported manifest version ${manifest.version}`);
  if (manifest.events_db !== path.basename(opts.db)) {
    throw new Error(`manifest belongs to ${manifest.events_db}, not ${path.basename(opts.db)}`);
  }
  const cachePath = cachePathFor(opts);
  if (!fs.existsSync(cachePath)) throw new Error(`cache DB not found: ${cachePath} — nothing to repair (FlowBoard is locked without this file, see docs/project-mode/hzl.md)`);

  log(`REPAIR WATERMARK ${opts.apply ? '(apply)' : '(check only)'} — ${opts.db}`);
  const sha = await compaction.sha256File(archivePath);
  if (sha !== manifest.archive.sha256) throw new Error('archive sha256 does not match the manifest');

  const db = opts.apply ? openExclusive(opts.db) : new Database(opts.db, { readonly: true, fileMustExist: true });
  let cacheDb = null;
  try {
    cacheDb = opts.apply ? openExclusive(cachePath) : new Database(cachePath, { readonly: true, fileMustExist: true });
    const current = integrity.getCurrentWatermark(db);
    if (current.max_id !== manifest.pre.max_id) {
      throw new Error(`max event id ${current.max_id} differs from the recorded ${manifest.pre.max_id}`);
    }
    if (current.count + manifest.deleted !== manifest.pre.count) {
      throw new Error(`event count ${current.count} + ${manifest.deleted} archived != pre-compaction ${manifest.pre.count}`);
    }
    let lines = 0;
    let stillPresent = 0;
    let batch = [];
    const lookup = db.prepare('SELECT COUNT(*) AS c FROM events WHERE id = ? AND event_id = ?');
    for await (const { parsed } of compaction.readArchive(archivePath)) {
      lines++;
      batch.push(parsed);
      if (batch.length >= 500) {
        for (const e of batch) stillPresent += lookup.get(e.id, e.event_id).c;
        batch = [];
      }
    }
    for (const e of batch) stillPresent += lookup.get(e.id, e.event_id).c;
    if (lines !== manifest.deleted || lines !== manifest.archive.lines) {
      throw new Error(`archive has ${lines} lines, manifest records deleted=${manifest.deleted} archive.lines=${manifest.archive.lines}`);
    }
    if (stillPresent !== 0) throw new Error(`${stillPresent} archived events still exist in the DB — the delete did not commit; no repair needed`);
    const stored = integrity.getStoredWatermark(cacheDb);
    log(`  checks ok: ${current.count} events + ${manifest.deleted} archived = ${manifest.pre.count}, max id ${current.max_id} unchanged`);
    log(`  stored watermark: ${stored ? `${stored.count} events / max id ${stored.max_id}` : 'none'}`);
    if (!opts.apply) {
      log('Re-run with --apply (service stopped) to store the watermark.');
      return { repaired: false };
    }
    updateWatermark(cacheDb, current, {
      at: new Date().toISOString(),
      deleted: manifest.deleted,
      before: manifest.pre.count,
      after: current.count,
      archive: path.basename(archivePath),
      repaired: true,
    });
    log('  watermark stored');
    return { repaired: true };
  } finally {
    if (cacheDb) cacheDb.close();
    db.close();
  }
}

/** Rebuild all projections from a (read-only) events DB into a temp cache. */
async function projectionSnapshot(eventsPath) {
  const { CACHE_SCHEMA_V1 } = await import('hzl-core/db/schema.js');
  const { runCacheMigrations } = await import('hzl-core/db/migrations/index.js');
  const { ProjectionEngine } = await import('hzl-core/projections/engine.js');
  const { rebuildAllProjections } = await import('hzl-core/projections/rebuild.js');
  const projectors = [
    ['tasks-current.js', 'TasksCurrentProjector'],
    ['dependencies.js', 'DependenciesProjector'],
    ['search.js', 'SearchProjector'],
    ['tags.js', 'TagsProjector'],
    ['projects.js', 'ProjectsProjector'],
    ['comments-checkpoints.js', 'CommentsCheckpointsProjector'],
  ];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hzl-verify-'));
  const eventsDb = new Database(eventsPath, { readonly: true, fileMustExist: true });
  const cacheDb = new Database(path.join(tmp, 'cache.db'));
  try {
    runCacheMigrations(cacheDb);
    cacheDb.exec(CACHE_SCHEMA_V1);
    const engine = new ProjectionEngine(cacheDb, eventsDb);
    for (const [file, name] of projectors) {
      const mod = await import(`hzl-core/projections/${file}`);
      engine.register(new mod[name]());
    }
    rebuildAllProjections(cacheDb, engine);
    const dump = (sql) => cacheDb.prepare(sql).all().map(r => JSON.stringify(r));
    return {
      tasks_current: dump(`SELECT task_id, title, project, status, parent_id, description, links, tags, priority,
        due_at, metadata, stale_after_minutes, claimed_at, agent, progress, lease_until, terminal_at,
        created_at, updated_at, last_event_id FROM tasks_current ORDER BY task_id`),
      task_dependencies: dump('SELECT * FROM task_dependencies ORDER BY task_id, depends_on_id'),
      task_tags: dump('SELECT * FROM task_tags ORDER BY task_id, tag'),
      task_comments: dump('SELECT * FROM task_comments ORDER BY event_rowid'),
      task_checkpoints: dump('SELECT * FROM task_checkpoints ORDER BY event_rowid'),
      projects: dump('SELECT name, description, is_protected, created_at FROM projects ORDER BY name'),
    };
  } finally {
    cacheDb.close();
    eventsDb.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function runVerify(opts) {
  const started = Date.now();
  const againstPath = path.resolve(opts.verifyAgainst);
  for (const file of [opts.db, againstPath]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`events DB not found: ${file}`);
  }
  log(`VERIFY projections: ${opts.db} vs ${againstPath}`);
  const a = await projectionSnapshot(opts.db);
  const b = await projectionSnapshot(againstPath);
  let mismatches = 0;
  for (const table of Object.keys(a)) {
    const same = a[table].length === b[table].length && a[table].every((row, i) => row === b[table][i]);
    log(`  ${table}: ${a[table].length} vs ${b[table].length} rows — ${same ? 'identical' : 'DIFFERENT'}`);
    if (!same) mismatches++;
  }
  log(`verify ${mismatches === 0 ? 'ok' : 'FAILED'} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (mismatches) process.exitCode = 1;
  return { mismatches };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) { console.error(error.message); usage(); process.exit(2); }
    throw error;
  }
  if (opts.help) { usage(); return; }
  if (!fs.existsSync(opts.db)) { console.error(`events DB not found: ${opts.db}`); process.exit(2); }
  try {
    if (opts.repairWatermark) await runRepairWatermark(opts);
    else if (opts.verifyAgainst) await runVerify(opts);
    else if (opts.checkpointOnly) runCheckpointOnly(opts);
    else await runCompaction(opts);
  } catch (error) {
    if (error instanceof UsageError) { console.error(error.message); process.exit(2); }
    if (error instanceof LockedError) { console.error(error.message); process.exit(3); }
    console.error(`hzl-maintenance failed: ${error.message}`);
    process.exit(1);
  }
}

main();
