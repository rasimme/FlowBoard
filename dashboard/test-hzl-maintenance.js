'use strict';

// T-531: offline maintenance CLI (scripts/hzl-maintenance.mjs).
// Builds a real HZL events DB, injects the historical transient-noise pattern
// (metadata events that only differ in stuckIndicator.updatedAt/message),
// and verifies lock refusal, dry run, archive-before-delete, trigger restore,
// integrity watermark handling and projection equivalence.

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const WORKDIR = process.env.T531_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-t531-maint-'));
process.env.OPENCLAW_WORKSPACE = WORKDIR;

const assert = require('node:assert/strict');
const Database = require('libsql');
const hzl = require('./hzl-service.js');
const integrity = require('./hzl-integrity.js');

const CLI = path.join(__dirname, 'scripts', 'hzl-maintenance.mjs');
const PROJECT = 't531m';
const DB = path.join(WORKDIR, 'flowboard.db');
const CACHE = path.join(WORKDIR, 'flowboard-cache.db');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ✅ ${name}`);
}

function cli(args) {
  const env = { ...process.env };
  delete env.HZL_DB_PATH;
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env });
}

function ulidFor(cacheDb, taskId) {
  return cacheDb.prepare(
    "SELECT task_id, metadata FROM tasks_current WHERE json_extract(metadata, '$.flowboard.id') = ?"
  ).get(taskId);
}

function insertMetadataEvent(eventsDb, taskUlid, oldValue, newValue, author = null) {
  eventsDb.prepare(
    'INSERT INTO events (event_id, task_id, type, data, author, timestamp) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    crypto.randomUUID(), taskUlid, 'task_updated',
    JSON.stringify({ field: 'metadata', old_value: oldValue, new_value: newValue }),
    author,
    new Date().toISOString(),
  );
}

/** Emulate the pre-T-531 monitor: N sweeps rewriting only volatile fields. */
function injectNoise(eventsDb, taskUlid, metadata, sweeps, author = null) {
  let current = metadata;
  for (let i = 1; i <= sweeps; i++) {
    const next = JSON.parse(JSON.stringify(current));
    next.flowboard.stuckIndicator.updatedAt = new Date(Date.now() + i * 300000).toISOString();
    next.flowboard.stuckIndicator.message = `no checkpoint for ${15 + i * 5}min`;
    insertMetadataEvent(eventsDb, taskUlid, current, next, author);
    current = next;
  }
  return current;
}


// libsql keeps a connection (and its file lock) alive while any prepared
// statement object is still reachable, even after close(). Parent-side reads
// therefore run in a short-lived child process so they never hold a lock
// that would make the CLI under test see a "running service".
function sql(dbPath, query, { readonly = true, mode = 'all' } = {}) {
  const script = `
    const Database = require(${JSON.stringify(require.resolve('libsql'))});
    const db = new Database(process.argv[1], { readonly: process.argv[3] === '1' });
    try {
      const stmt = db.prepare(process.argv[2]);
      const out = process.argv[4] === 'run' ? stmt.run() : stmt.all();
      process.stdout.write(JSON.stringify({ ok: true, out }));
    } catch (error) { process.stdout.write(JSON.stringify({ ok: false, error: error.message })); }
  `;
  const r = spawnSync(process.execPath, ['-e', script, dbPath, query, readonly ? '1' : '0', mode], { encoding: 'utf8' });
  const parsed = JSON.parse(r.stdout || '{}');
  if (!parsed.ok) throw new Error(parsed.error || r.stderr);
  return parsed.out;
}

function countAt(dbPath) {
  return sql(dbPath, 'SELECT COUNT(*) AS c FROM events')[0].c;
}

function count(db) {
  return db.prepare('SELECT COUNT(*) AS c FROM events').get().c;
}

/**
 * Build the fixture in a child process: the service's cached statements keep
 * its connections alive until the process exits, exactly like a running
 * server. Prints `{ countBefore }` as JSON.
 */
async function buildFixture() {
  await hzl.init(DB);
  hzl.createProject(PROJECT, 'maintenance');
  const eventsDb = hzl.getEventsDb();
  const cacheDb = hzl.getCacheDb();

  const a = hzl.createTask(PROJECT, { title: 'A — noise then checkpoint', status: 'open' });
  const b = hzl.createTask(PROJECT, { title: 'B — noise is latest', status: 'open' });
  for (const t of [a, b]) hzl.claimTask(PROJECT, t.id, { agent: 'main', lease: 60 });
  await new Promise(resolve => setTimeout(resolve, 5));
  hzl.evaluateStuckIndicators({ staleThreshold: 0 });

  const rowA = ulidFor(cacheDb, a.id);
  const rowB = ulidFor(cacheDb, b.id);
  const afterNoiseA = injectNoise(eventsDb, rowA.task_id, JSON.parse(rowA.metadata), 5);
  injectNoise(eventsDb, rowA.task_id, afterNoiseA, 1, 'operator'); // attributed: must be kept
  const metaB = JSON.parse(rowB.metadata);
  insertMetadataEvent(eventsDb, rowB.task_id, metaB, metaB); // identical: kept
  injectNoise(eventsDb, rowB.task_id, metaB, 4); // last one is protected
  await hzl.rebuildCache();
  hzl.addCheckpoint(PROJECT, a.id, { agent: 'main', message: 'recovered' }); // A: non-noise latest

  // Emulate the boot-time integrity baseline of a running server.
  integrity.storeWatermark(cacheDb, integrity.getCurrentWatermark(eventsDb));
  eventsDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  cacheDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  process.stdout.write(`\nFIXTURE ${JSON.stringify({ countBefore: count(eventsDb) })}\n`);
}

async function main() {
  console.log('# HZL maintenance CLI (T-531)');
  const fixture = spawnSync(process.execPath, [__filename], {
    encoding: 'utf8',
    env: { ...process.env, T531_FIXTURE: '1', T531_WORKDIR: WORKDIR },
  });
  const line = (fixture.stdout || '').split('\n').find(l => l.startsWith('FIXTURE '));
  assert.ok(line, `fixture build failed:\n${fixture.stdout}\n${fixture.stderr}`);
  const { countBefore } = JSON.parse(line.slice('FIXTURE '.length));
  const EXPECTED = 5 + 3 + 1; // A noise + B noise (latest protected) + B identical rewrite
  const ORIGINAL = path.join(WORKDIR, 'original.db');
  fs.copyFileSync(DB, ORIGINAL);

  const noIdent = cli(['--db', DB, '--skip-identical']);
  check('--skip-identical limits compaction to stuck-indicator noise', () => {
    assert.equal(noIdent.status, 0, noIdent.stdout + noIdent.stderr);
    assert.match(noIdent.stdout, new RegExp(`removable total:\\s+${EXPECTED - 1} events`));
  });

  const dry = cli(['--db', DB]);
  check('dry run reports the removable noise and changes nothing', () => {
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, new RegExp(`removable total:\\s+${EXPECTED} events`));
    assert.match(dry.stdout, /identical rewrites:\s+1 removable/);
    assert.equal(countAt(DB), countBefore);
  });

  check('--apply without backup/archive dirs is a usage error', () => {
    assert.equal(cli(['--db', DB, '--apply']).status, 2);
  });

  const backupDir = path.join(WORKDIR, 'backup');
  const archiveDir = path.join(WORKDIR, 'archive');
  const apply = cli(['--db', DB, '--apply', '--backup-dir', backupDir, '--archive-dir', archiveDir]);
  check('--apply compacts exactly the transient noise', () => {
    assert.equal(apply.status, 0, apply.stdout + apply.stderr);
    assert.equal(countAt(DB), countBefore - EXPECTED);
  });

  check('backup holds a verified copy of the original DB', () => {
    const [stampDir] = fs.readdirSync(backupDir);
    assert.equal(countAt(path.join(backupDir, stampDir, 'flowboard.db')), countBefore);
    assert.ok(fs.existsSync(path.join(backupDir, stampDir, 'flowboard-cache.db')));
  });

  check('archive is gzip JSONL in BackupService.exportEvents shape', () => {
    const [file] = fs.readdirSync(archiveDir);
    const lines = zlib.gunzipSync(fs.readFileSync(path.join(archiveDir, file))).toString('utf8').trim().split('\n');
    assert.equal(lines.length, EXPECTED);
    const first = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(first).sort(), ['data', 'event_id', 'id', 'schema_version', 'task_id', 'timestamp', 'type']);
    assert.equal(typeof first.id, 'number');
    assert.equal(first.schema_version, 1);
    assert.ok(lines.every(l => !JSON.parse(l).author), 'actor-attributed events are never archived');
    assert.equal(first.type, 'task_updated');
    assert.equal(first.data.field, 'metadata');
  });

  check('manifest records pre counts, max id, deleted count and archive sha256', () => {
    const file = fs.readdirSync(archiveDir).find(f => f.endsWith('.manifest.json'));
    assert.ok(file, 'manifest next to the archive');
    const m = JSON.parse(fs.readFileSync(path.join(archiveDir, file), 'utf8'));
    const archiveFile = fs.readdirSync(archiveDir).find(f => f.endsWith('.jsonl.gz'));
    assert.equal(m.pre.count, countBefore);
    assert.equal(m.deleted, EXPECTED);
    assert.equal(m.post_count, countBefore - EXPECTED);
    assert.equal(m.archive.file, archiveFile);
    assert.equal(m.archive.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(archiveDir, archiveFile))).digest('hex'));
  });

  check('append-only delete trigger is restored', () => {
    const [trig] = sql(DB, "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'events_no_delete'");
    assert.match(trig.sql, /cannot DELETE/);
    assert.throws(() => sql(DB, 'DELETE FROM events WHERE id = (SELECT MIN(id) FROM events)', { readonly: false, mode: 'run' }), /append-only/);
  });

  check('integrity watermark follows the compaction (no false regression)', () => {
    const meta = Object.fromEntries(sql(CACHE, "SELECT key, value FROM hzl_local_meta WHERE key LIKE 'integrity.%'").map(r => [r.key, r.value]));
    const [cur] = sql(DB, 'SELECT MAX(id) AS max_id, COUNT(*) AS count FROM events');
    const stored = { max_id: Number(meta['integrity.events_max_id']), count: Number(meta['integrity.events_count']) };
    assert.equal(integrity.checkRegression(stored, cur), null);
    assert.equal(stored.count, countBefore - EXPECTED);
    assert.equal(JSON.parse(meta['integrity.last_compaction']).deleted, EXPECTED);
  });

  const verify = cli(['--db', DB, '--verify-against', ORIGINAL]);
  check('projections rebuilt from compacted and original DB are identical', () => {
    assert.equal(verify.status, 0, verify.stdout + verify.stderr);
    assert.match(verify.stdout, /tasks_current: \d+ vs \d+ rows — identical/);
    assert.match(verify.stdout, /verify ok/);
  });

  check('--verify-against with a missing path fails clearly and creates nothing', () => {
    const missing = path.join(WORKDIR, 'nope.db');
    const r = cli(['--db', DB, '--verify-against', missing]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /events DB not found/);
    assert.equal(fs.existsSync(missing), false);
    assert.equal(fs.existsSync(`${missing}-wal`), false);
  });

  check('cache path is never derived to the events DB itself', () => {
    const odd = path.join(WORKDIR, 'events.sqlite');
    fs.copyFileSync(DB, odd);
    const r = cli(['--db', odd, '--apply', '--backup-dir', path.join(WORKDIR, 'b1'), '--archive-dir', path.join(WORKDIR, 'a1')]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /--cache-db/);
    assert.equal(fs.existsSync(path.join(WORKDIR, 'b1')), false);
  });

  // Interrupted run: the delete committed but the watermark write never
  // happened (stored watermark still carries the pre-compaction counts).
  const archiveFile = path.join(archiveDir, fs.readdirSync(archiveDir).find(f => f.endsWith('.jsonl.gz')));
  const [curWm] = sql(DB, 'SELECT MAX(id) AS max_id, COUNT(*) AS count FROM events');
  sql(CACHE, `INSERT OR REPLACE INTO hzl_local_meta (key, value) VALUES ('integrity.events_count', '${countBefore}')`, { readonly: false, mode: 'run' });
  const stale = cli(['--db', DB, '--apply', '--backup-dir', path.join(WORKDIR, 'b2'), '--archive-dir', path.join(WORKDIR, 'a2')]);
  check('a rerun refuses while the watermark shows the interrupted-compaction regression', () => {
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /integrity regression already present/);
  });

  check('--repair-watermark rejects a tampered archive manifest', () => {
    const tmp = path.join(WORKDIR, 'tampered');
    fs.mkdirSync(tmp);
    const copy = path.join(tmp, path.basename(archiveFile));
    fs.copyFileSync(archiveFile, copy);
    const m = JSON.parse(fs.readFileSync(`${archiveFile}.manifest.json`, 'utf8'));
    m.archive.sha256 = '0'.repeat(64);
    fs.writeFileSync(`${copy}.manifest.json`, JSON.stringify(m));
    const r = cli(['--db', DB, '--repair-watermark', '--archive', copy]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sha256/);
  });

  check('--repair-watermark without --apply only checks', () => {
    const r = cli(['--db', DB, '--repair-watermark', '--archive', archiveFile]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /checks ok/);
    const [c] = sql(CACHE, "SELECT value FROM hzl_local_meta WHERE key = 'integrity.events_count'");
    assert.equal(Number(c.value), countBefore, 'watermark untouched');
  });

  check('--repair-watermark --apply restores the watermark and a rerun works', () => {
    const r = cli(['--db', DB, '--repair-watermark', '--archive', archiveFile, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const [c] = sql(CACHE, "SELECT value FROM hzl_local_meta WHERE key = 'integrity.events_count'");
    assert.equal(Number(c.value), curWm.count);
    const [m] = sql(CACHE, "SELECT value FROM hzl_local_meta WHERE key = 'integrity.events_max_id'");
    assert.equal(Number(m.value), curWm.max_id);
    assert.equal(JSON.parse(sql(CACHE, "SELECT value FROM hzl_local_meta WHERE key = 'integrity.last_compaction'")[0].value).repaired, true);
    const rerun = cli(['--db', DB]);
    assert.equal(rerun.status, 0);
  });

  check('--repair-watermark refuses against an uncompacted DB (count/archive mismatch)', () => {
    const copyDir = path.join(WORKDIR, 'uncompacted');
    fs.mkdirSync(copyDir);
    fs.copyFileSync(ORIGINAL, path.join(copyDir, 'flowboard.db'));
    fs.copyFileSync(CACHE, path.join(copyDir, 'flowboard-cache.db'));
    const r = cli(['--db', path.join(copyDir, 'flowboard.db'), '--repair-watermark', '--archive', archiveFile]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /pre-compaction|still exist/);
  });

  const again = cli(['--db', DB]);
  check('a second dry run finds nothing left to compact', () => {
    assert.match(again.stdout, /removable total:\s+0 events/);
  });

  const cp = cli(['--db', DB, '--checkpoint-only', '--apply', '--vacuum-threshold', '0']);
  check('--checkpoint-only truncates the WAL and vacuums when the DB is idle', () => {
    assert.equal(cp.status, 0, cp.stdout + cp.stderr);
    assert.match(cp.stdout, /wal_checkpoint\(TRUNCATE\)/);
  });

  // A connection held open by another process (the running server) blocks --apply.
  const holder = new Database(DB);
  holder.prepare('SELECT COUNT(*) AS c FROM events').get();
  const inUse = cli(['--db', DB, '--checkpoint-only', '--apply']);
  check('--checkpoint-only while the DB is in use uses PASSIVE, never TRUNCATE', () => {
    assert.equal(inUse.status, 0, inUse.stdout + inUse.stderr);
    assert.match(inUse.stdout, /wal_checkpoint\(PASSIVE\)/);
    assert.doesNotMatch(inUse.stdout, /TRUNCATE/);
  });
  const busy = cli(['--db', DB, '--apply', '--backup-dir', path.join(WORKDIR, 'b0'), '--archive-dir', path.join(WORKDIR, 'a0')]);
  check('--apply refuses while another connection holds the DB (exit 3)', () => {
    assert.equal(busy.status, 3, busy.stdout + busy.stderr);
    assert.match(busy.stderr, /Stop the dashboard service/);
    assert.equal(fs.existsSync(path.join(WORKDIR, 'b0')), false, 'no backup started');
  });
  holder.close();

  console.log(`\n${passed} passed`);
}

if (process.env.T531_FIXTURE) {
  buildFixture()
    .then(() => process.exit(0))
    .catch(error => { console.error(error); process.exit(1); });
} else main()
  .then(() => { fs.rmSync(WORKDIR, { recursive: true, force: true }); process.exit(0); })
  .catch(error => { console.error(error); process.exit(1); });
