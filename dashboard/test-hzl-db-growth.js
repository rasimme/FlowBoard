'use strict';

// T-531 regression coverage: the stuck-task monitor must not append a full
// metadata event on every sweep. Only a material indicator change (reason,
// incident start, owner, work state, ...) is persisted; the volatile
// `updatedAt` and the derived `message` stay fresh in the cache only.

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-t531-growth-'));
process.env.OPENCLAW_WORKSPACE = WORKDIR;

const assert = require('node:assert/strict');
const Database = require('libsql');
const hzl = require('./hzl-service.js');
const compaction = require('./hzl-compaction.js');

const PROJECT = 't531';
const MIN = 60 * 1000;

function ulidFor(cacheDb, taskId) {
  return cacheDb.prepare(
    "SELECT task_id FROM tasks_current WHERE json_extract(metadata, '$.flowboard.id') = ?"
  ).get(taskId).task_id;
}

function rawMetadata(cacheDb, taskId) {
  const row = cacheDb.prepare(
    "SELECT metadata FROM tasks_current WHERE json_extract(metadata, '$.flowboard.id') = ?"
  ).get(taskId);
  return JSON.parse(row.metadata);
}

function metadataEvents(eventsDb, ulid) {
  return eventsDb.prepare(
    "SELECT COUNT(*) AS c FROM events WHERE task_id = ? AND type = 'task_updated' AND json_extract(data, '$.field') = 'metadata'"
  ).get(ulid).c;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ✅ ${name}`);
}

async function main() {
  console.log('# HZL DB growth — stuck indicator persistence (T-531)');

  // --- pure classification -------------------------------------------------
  const base = { active: true, reason: 'stale', detectedAt: 'a', since: 'b', owner: 'main' };
  check('volatile-only indicator change is materially equal', () => {
    assert.equal(compaction.stuckIndicatorMateriallyEqual(
      { ...base, message: 'no checkpoint for 15min', updatedAt: '2026-01-01T00:00:00.000Z' },
      { ...base, message: 'no checkpoint for 20min', updatedAt: '2026-01-01T00:05:00.000Z' },
    ), true);
  });
  check('reason / incident changes are material', () => {
    assert.equal(compaction.stuckIndicatorMateriallyEqual(base, { ...base, reason: 'expired' }), false);
    assert.equal(compaction.stuckIndicatorMateriallyEqual(base, { ...base, detectedAt: 'c' }), false);
    assert.equal(compaction.stuckIndicatorMateriallyEqual(null, base), false);
  });
  check('key order does not matter for material equality', () => {
    const reordered = Object.fromEntries(Object.entries(base).reverse());
    assert.equal(compaction.stuckIndicatorMateriallyEqual(base, reordered), true);
  });
  check('noise classifier accepts only volatile indicator diffs', () => {
    const meta = (indicator, extra = {}) => ({ flowboard: { id: 'T-1', status: 'in-progress', stuckIndicator: indicator, ...extra } });
    const a = { ...base, message: 'm1', updatedAt: 'u1' };
    const b = { ...base, message: 'm2', updatedAt: 'u2' };
    assert.equal(compaction.isTransientIndicatorNoise({ field: 'metadata', old_value: meta(a), new_value: meta(b) }), true);
    assert.equal(compaction.isTransientIndicatorNoise({ field: 'metadata', old_value: meta(a), new_value: meta(a) }), false, 'identical is not noise');
    assert.equal(compaction.isTransientIndicatorNoise({ field: 'metadata', old_value: meta(a), new_value: meta({ ...b, reason: 'expired' }) }), false);
    assert.equal(compaction.isTransientIndicatorNoise({ field: 'metadata', old_value: meta(a), new_value: meta(b, { status: 'review' }) }), false);
    assert.equal(compaction.isTransientIndicatorNoise({ field: 'metadata', old_value: meta(null), new_value: meta(b) }), false);
    assert.equal(compaction.isTransientIndicatorNoise({ field: 'title', old_value: meta(a), new_value: meta(b) }), false);
  });

  check('actor-attributed events are never classified for removal', () => {
    for (const column of ['author', 'agent_id', 'session_id', 'correlation_id', 'causation_id']) {
      assert.equal(compaction.hasActorAttribution({ [column]: 'x' }), true, column);
    }
    assert.equal(compaction.hasActorAttribution({ author: null, agent_id: null, session_id: undefined, correlation_id: null, causation_id: null }), false);
  });
  check('findTransientNoise skips attributed rows (SQL and JS)', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, task_id TEXT, type TEXT, data TEXT,
      schema_version INTEGER DEFAULT 1, author TEXT, agent_id TEXT, session_id TEXT, correlation_id TEXT, causation_id TEXT, timestamp TEXT)`);
    const ind = (m, u) => ({ flowboard: { id: 'T-1', stuckIndicator: { reason: 'stale', message: m, updatedAt: u } } });
    const ins = db.prepare('INSERT INTO events (event_id, task_id, type, data, author, agent_id, session_id, correlation_id, causation_id) VALUES (?,?,?,?,?,?,?,?,?)');
    const data = JSON.stringify({ field: 'metadata', old_value: ind('a', '1'), new_value: ind('b', '2') });
    ins.run('plain', 't1', 'task_updated', data, null, null, null, null, null);
    ins.run('author', 't1', 'task_updated', data, 'x', null, null, null, null);
    ins.run('agent', 't1', 'task_updated', data, null, 'x', null, null, null);
    ins.run('session', 't1', 'task_updated', data, null, null, 'x', null, null);
    ins.run('corr', 't1', 'task_updated', data, null, null, null, 'x', null);
    ins.run('cause', 't1', 'task_updated', data, null, null, null, null, 'x');
    const same = JSON.stringify({ field: 'metadata', old_value: ind('a', '1'), new_value: ind('a', '1') });
    ins.run('same-plain', 't1', 'task_updated', same, null, null, null, null, null);
    ins.run('same-author', 't1', 'task_updated', same, 'x', null, null, null, null);
    ins.run('latest', 't1', 'task_updated', data, null, null, null, null, null); // protected as latest
    const r = compaction.findTransientNoise(db, { includeIdentical: true });
    assert.deepEqual(r.ids, [1, 7]);
    db.close();
  });
  await (async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, task_id TEXT, type TEXT, data TEXT,
      schema_version INTEGER DEFAULT 1, author TEXT, agent_id TEXT, session_id TEXT, correlation_id TEXT, causation_id TEXT, timestamp TEXT)`);
    for (let i = 0; i < 3; i++) db.prepare("INSERT INTO events (event_id, task_id, type, data, timestamp) VALUES (?, 't', 'x', ?, 'ts')").run(`e${i}`, JSON.stringify({ n: i }));
    const file = path.join(WORKDIR, 'verify.jsonl.gz');
    const written = await compaction.writeArchive(db, [1, 2, 3], file);
    assert.deepEqual(await compaction.verifyArchive(file, db, [1, 2, 3]), { lines: 3 });
    db.prepare("UPDATE events SET data = '{\"n\":99}' WHERE id = 2").run();
    await assert.rejects(compaction.verifyArchive(file, db, [1, 2, 3]), /content mismatch/);
    await assert.rejects(compaction.verifyArchive(file, db, [1, 2]), /id mismatch/);
    db.close();
    passed++;
    console.log(`  ✅ verifyArchive compares payload, not only ids (${written.lines} lines)`);
  })();

  // --- live monitor write path ---------------------------------------------
  await hzl.init(path.join(WORKDIR, 'flowboard.db'));
  hzl.createProject(PROJECT, 'db growth regression');
  const cacheDb = hzl.getCacheDb();
  const eventsDb = hzl.getEventsDb();

  const task = hzl.createTask(PROJECT, { title: 'stuck forever', status: 'open' });
  hzl.claimTask(PROJECT, task.id, { agent: 'main', lease: 60 });
  const t0 = Date.now();
  const meta = rawMetadata(cacheDb, task.id);
  meta.flowboard.lastCheckpointAt = new Date(t0).toISOString();
  cacheDb.prepare(
    "UPDATE tasks_current SET metadata = ? WHERE json_extract(metadata, '$.flowboard.id') = ?"
  ).run(JSON.stringify(meta), task.id);
  await hzl.rebuildCache();
  const ulid = ulidFor(cacheDb, task.id);
  const at = minutes => new Date(t0 + minutes * MIN).toISOString();

  const start = metadataEvents(eventsDb, ulid);
  const SWEEPS = 10;
  for (let i = 0; i < SWEEPS; i++) {
    const result = hzl.evaluateStuckIndicators({ staleThreshold: 10, now: at(15 + i * 5) });
    assert.equal(result.indicators.find(x => x.taskId === task.id)?.reason, 'stale');
  }
  check(`${SWEEPS} sweeps of an unchanged stuck task append exactly 1 event`, () => {
    assert.equal(metadataEvents(eventsDb, ulid) - start, 1);
  });
  check('cache/API keeps the fresh message and updatedAt', () => {
    const live = hzl.getTask(PROJECT, task.id).stuckIndicator;
    assert.equal(live.message, `no checkpoint for ${15 + (SWEEPS - 1) * 5}min`);
    assert.equal(live.updatedAt, at(15 + (SWEEPS - 1) * 5));
  });
  check('persisted indicator keeps the first message (not rewritten per sweep)', () => {
    assert.equal(rawMetadata(cacheDb, task.id).flowboard.stuckIndicator.message, 'no checkpoint for 15min');
  });

  await hzl.rebuildCache();
  hzl.evaluateStuckIndicators({ staleThreshold: 10, now: at(70) });
  check('a cache rebuild (service restart) does not re-persist an unchanged incident', () => {
    assert.equal(metadataEvents(eventsDb, ulid) - start, 1);
    assert.equal(hzl.getTask(PROJECT, task.id).stuckIndicator.message, 'no checkpoint for 70min');
  });

  for (let i = 0; i < 3; i++) {
    hzl.reevaluateStuckIndicator(PROJECT, task.id, { staleThreshold: 10, now: at(71 + i) });
  }
  check('reevaluateStuckIndicator (retry action) does not persist volatile changes', () => {
    assert.equal(metadataEvents(eventsDb, ulid) - start, 1);
    assert.equal(hzl.getTask(PROJECT, task.id).stuckIndicator.message, 'no checkpoint for 73min');
  });

  // A real reason change (stale -> expired lease) must still persist.
  hzl.evaluateStuckIndicators({ staleThreshold: 99999, now: at(120) });
  check('a material reason change persists exactly one new event', () => {
    assert.equal(metadataEvents(eventsDb, ulid) - start, 2);
    assert.equal(rawMetadata(cacheDb, task.id).flowboard.stuckIndicator.reason, 'expired');
  });
  for (let i = 1; i <= 5; i++) hzl.evaluateStuckIndicators({ staleThreshold: 99999, now: at(120 + i * 5) });
  check('the new incident is again stable across sweeps', () => {
    assert.equal(metadataEvents(eventsDb, ulid) - start, 2);
  });

  // Notification backoff is persisted per notification, not per sweep.
  const beforeNotify = metadataEvents(eventsDb, ulid);
  for (let i = 0; i < 6; i++) {
    hzl.getNotifiableStuckTasks({ consume: true, staleThreshold: 99999, notificationWindow: 60, now: at(150 + i * 5) });
  }
  check('notification backoff writes once per notification window, not per sweep', () => {
    assert.equal(metadataEvents(eventsDb, ulid) - beforeNotify, 1);
  });

  // The live monitor never produces events the compactor would classify as noise.
  check('no transient-noise events are produced by the fixed monitor', () => {
    assert.equal(compaction.findTransientNoise(eventsDb).ids.length, 0);
  });

  console.log(`\n${passed} passed`);
}

main()
  .then(() => { fs.rmSync(WORKDIR, { recursive: true, force: true }); process.exit(0); })
  .catch(error => { console.error(error); process.exit(1); });
