'use strict';

// T-533: metadata writes must not append events that change nothing, the
// legacy `flowboard.blocked` key must be removable through the deep merge,
// and the events/cache connections must cap the WAL size.

const os = require('node:os');
const path = require('node:path');

// T-460: hzl-service resolves its project/spec/audit dirs from
// OPENCLAW_WORKSPACE at require-time; point it at a scratch dir first.
process.env.OPENCLAW_WORKSPACE = path.join(os.tmpdir(), 'flowboard-test-workspace-hzl-metadata-noop');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const hzl = require('./hzl-service.js');
const { workStateMetadata } = require('./work-state.js');

function eventCount() {
  return hzl.getEventsDb().prepare('SELECT COUNT(*) AS c FROM events').get().c;
}

function rawMetadata(taskId) {
  const row = hzl.getCacheDb().prepare(
    "SELECT metadata FROM tasks_current WHERE json_extract(metadata, '$.flowboard.id') = ?"
  ).get(taskId);
  return row ? JSON.parse(row.metadata) : null;
}

function injectCacheMetadata(taskId, metadata) {
  hzl.getCacheDb().prepare(
    "UPDATE tasks_current SET metadata = ? WHERE json_extract(metadata, '$.flowboard.id') = ?"
  ).run(JSON.stringify(metadata), taskId);
}

function pragma(db, name) {
  const row = db.prepare(`PRAGMA ${name}`).get();
  return row ? Object.values(row)[0] : undefined;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-t533-'));
  const dbFile = path.join(dir, 'flowboard.db');
  let passed = 0;
  const ok = (msg) => { passed++; console.log(`  ✅ ${msg}`); };
  try {
    // --- workStateMetadata marks the retired key for removal -------------
    const marked = workStateMetadata({ blocked: true, title: 'x' }, { workState: 'blocked', workStateDetails: {} });
    assert.equal(Object.prototype.hasOwnProperty.call(marked, 'blocked'), true);
    assert.equal(marked.blocked, undefined);
    assert.equal(JSON.stringify(marked).includes('blocked"'), true, 'workState value remains');
    assert.equal('blocked' in JSON.parse(JSON.stringify({ ...marked, workState: 'w' })), false);
    const clean = workStateMetadata({ title: 'x' }, { workState: 'working', workStateDetails: {} });
    assert.equal(Object.prototype.hasOwnProperty.call(clean, 'blocked'), false,
      'no removal marker when the legacy key was never there');
    ok('workStateMetadata emits a removal marker only for an existing legacy key');

    await hzl.init(dbFile);
    hzl.createProject('t533');

    // --- journal_size_limit ---------------------------------------------
    assert.equal(pragma(hzl.getEventsDb(), 'journal_size_limit'), 64 * 1024 * 1024);
    assert.equal(pragma(hzl.getCacheDb(), 'journal_size_limit'), 64 * 1024 * 1024);
    ok('events and cache connections cap the WAL at 64 MB');

    // --- no-op guard ------------------------------------------------------
    const task = hzl.createTask('t533', { title: 'noop', status: 'open', description: 'same' });
    const before = eventCount();
    hzl.updateTask('t533', task.id, { description: 'same' });
    hzl.updateTask('t533', task.id, { description: 'same' });
    assert.equal(eventCount(), before, 'unchanged update appends no event');
    ok('an update that changes nothing appends no event');

    hzl.updateTask('t533', task.id, { description: 'changed' });
    const afterChange = eventCount();
    assert.ok(afterChange > before, 'a real change still appends');
    assert.equal(hzl.getTask('t533', task.id).description, 'changed');
    hzl.updateTask('t533', task.id, { description: 'changed' });
    assert.equal(eventCount(), afterChange, 'repeating the change is a no-op');
    ok('a real change still appends exactly once');

    // --- legacy `blocked` key is removed once, then stays quiet ----------
    const legacy = hzl.createTask('t533', { title: 'legacy-blocked', status: 'open' });
    const legacyMeta = rawMetadata(legacy.id);
    // Simulate a pre-T-443 projection row: legacy boolean next to the
    // canonical fields (the shape 2,302 production tasks still carry).
    injectCacheMetadata(legacy.id, {
      ...legacyMeta,
      flowboard: { ...legacyMeta.flowboard, blocked: false },
    });
    assert.equal(Object.prototype.hasOwnProperty.call(rawMetadata(legacy.id).flowboard, 'blocked'), true);

    const beforeRemoval = eventCount();
    const first = hzl.migrateLegacyBlockedBoolean();
    assert.ok(first.migrated >= 1, 'legacy key is rewritten once');
    assert.equal(eventCount(), beforeRemoval + 1, 'exactly one removal event');
    assert.equal(Object.prototype.hasOwnProperty.call(rawMetadata(legacy.id).flowboard, 'blocked'), false,
      'removal reaches the projection');
    const lastEvent = hzl.getEventsDb().prepare(
      'SELECT data FROM events ORDER BY id DESC LIMIT 1'
    ).get();
    const lastData = JSON.parse(lastEvent.data);
    assert.equal('blocked' in lastData.new_value.flowboard, false, 'stored new_value has no blocked key');
    assert.equal('blocked' in lastData.old_value.flowboard, true, 'stored old_value keeps history');
    ok('the legacy blocked key is removed with one event');

    const second = hzl.migrateLegacyBlockedBoolean();
    assert.equal(second.migrated || 0, 0, 'nothing left to migrate');
    const beforeRebuild = eventCount();
    await hzl.rebuildCache();
    hzl.listTasks('t533');
    await hzl.rebuildCache();
    hzl.listTasks('t533');
    assert.equal(eventCount(), beforeRebuild, 'cache rebuild + reads append no event');
    assert.equal(Object.prototype.hasOwnProperty.call(rawMetadata(legacy.id).flowboard, 'blocked'), false,
      'removal survives a full replay');
    ok('rebuilds and reads after the cleanup append nothing');

    // --- other namespaces survive the merge ------------------------------
    const ns = hzl.createTask('t533', { title: 'namespaces', status: 'open' });
    const nsMeta = rawMetadata(ns.id);
    injectCacheMetadata(ns.id, { ...nsMeta, integrations: { keep: { deep: true } } });
    hzl.updateTask('t533', ns.id, { description: 'touch' });
    assert.deepEqual(rawMetadata(ns.id).integrations, { keep: { deep: true } });
    ok('unrelated namespaces are preserved by the merge');

    console.log(`\n${passed} checks passed`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('  ❌', err && err.stack ? err.stack : err);
  process.exit(1);
});
