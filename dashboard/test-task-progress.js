'use strict';

/**
 * T-580: how far a task is stands in the task list, as its last checkpoint with a number
 * says, also after another claim, after being sent back and after a restart. The agents
 * above the board and the task panel show it by one rule.
 *
 * Run: node test-task-progress.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-task-progress-'));
process.env.OPENCLAW_WORKSPACE = tmp;
delete process.env.FLOWBOARD_PROJECTS_DIR;
const hzl = require('./hzl-service.js');

const DB = path.join(tmp, 'flowboard.db');
let passed = 0;
let failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); } catch (error) { failed += 1; console.log(`  not ok - ${name}\n${error.stack}`); }
}

const listed = id => hzl.listTasks('demo').find(task => task.id === id).checkpointProgress;
const lastReported = id => hzl.getCheckpoints('demo', id).map(({ progress }) => progress).filter(value => value !== null).at(-1) ?? null;
// The list says what the checkpoints say, now and after a restart.
async function says(id, expected) {
  assert.deepEqual([listed(id), lastReported(id)], [expected, expected]);
  await hzl.init(DB);
  assert.equal(listed(id), expected, 'after a restart');
}

(async () => {
  await hzl.init(DB);
  hzl.createProject('demo', 'x');
  const add = (title, extra = {}) => hzl.createTask('demo', { title, status: 'open', ...extra }).id;
  const claimed = (title, agent = 'one') => { const id = add(title); hzl.claimTask('demo', id, { agent }); return id; };
  const report = (id, progress, agent = 'one') => hzl.addCheckpoint('demo', id, { agent, message: 'step', ...(progress === undefined ? {} : { progress }) });

  await check('nobody reported: null, not 0', async () => {
    const id = claimed('Silent');
    await says(id, null);
    report(id);
    await says(id, null);
  });
  await check('the last checkpoint with a number counts, also 0 and one followed by a text', async () => {
    const id = claimed('Reported');
    report(id, 0);
    await says(id, 0);
    report(id, 60);
    report(id, 45);
    report(id);
    await says(id, 45);
  });
  await check('a refused checkpoint changes nothing', async () => {
    const id = claimed('Refused');
    report(id, 30);
    assert.throws(() => report(id, 101));
    assert.throws(() => report(id, 90, 'stranger'));
    await says(id, 30);
  });
  await check('released and claimed by another agent: it stays until that one reports', async () => {
    const id = claimed('Handed over');
    report(id, 70);
    hzl.releaseTask('demo', id, { agent: 'one' });
    await says(id, 70);
    hzl.claimTask('demo', id, { agent: 'two' });
    await says(id, 70);
    report(id, 10, 'two');
    await says(id, 10);
  });
  await check('sent back from review, and opened again after done: the reported number, not 100', async () => {
    const id = claimed('Sent back');
    report(id, 80);
    hzl.updateTask('demo', id, { status: 'review' });
    hzl.rejectTask('demo', id, { reason: 'not yet' });
    await says(id, 80);
    hzl.updateTask('demo', id, { status: 'review' });
    hzl.updateTask('demo', id, { status: 'done' });
    hzl.updateTask('demo', id, { status: 'open' });
    await says(id, 80);
  });
  await check('imported checkpoints count as well', async () => {
    const id = add('Imported');
    hzl.addImportedCheckpoint('demo', id, { message: 'before', progress: 55, sourceId: 's1', sourceTimestamp: '2026-01-01T00:00:00.000Z' });
    await says(id, 55);
  });
  await check('the list asks the database for no task', () => {
    const db = hzl.getEventsDb();
    const { prepare } = db;
    const asked = [];
    db.prepare = function (sql) { asked.push(sql); return prepare.call(this, sql); };
    try { hzl.listTasks('demo'); } finally { delete db.prepare; }
    assert.deepEqual(asked, []);
  });

  const { taskProgress } = await import('./src/utils/taskProgress.mjs');
  await check('what is shown: review and done are 100, the parts of a main task count, nothing reported is null', () => {
    const shown = (task, expected) => assert.equal(taskProgress(task), expected, JSON.stringify(task));
    shown({ status: 'in-progress', checkpointProgress: 42 }, 42);
    shown({ status: 'in-progress', checkpointProgress: 0 }, 0);
    shown({ status: 'in-progress', checkpointProgress: null }, null);
    shown({ status: 'in-progress' }, null);
    shown(null, null);
    shown({ status: 'review', checkpointProgress: 42 }, 100);
    shown({ status: 'done', checkpointProgress: null }, 100);
    shown({ status: 'in-progress', progress: { done: 1, inProgress: 1, total: 4 }, checkpointProgress: 90 }, 25);
    shown({ status: 'in-progress', progress: { done: 0, inProgress: 0, total: 0 }, checkpointProgress: 90 }, 90);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
