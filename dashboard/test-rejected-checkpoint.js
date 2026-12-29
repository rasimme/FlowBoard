'use strict';

/**
 * T-437: a refused checkpoint is not lost without a trace. The answer names the limit and the
 * length, the stuck reminder names the attempt, and a checkpoint or completion that succeeds
 * ends that. The refused text itself is nowhere.
 *
 * Run: node test-rejected-checkpoint.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');

const WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-rejected-checkpoint-'));
process.env.OPENCLAW_WORKSPACE = WORKDIR;
fs.mkdirSync(path.join(WORKDIR, 'projects'), { recursive: true });

const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { buildStuckNotifications } = require('./stuck-notify.js');
const hzlService = require('./hzl-service.js');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); } catch (error) { failures.push(name); console.log(`  not ok - ${name}\n     ${error.stack}`); }
}

const SECRET = 'the rollout is done, ';
const LONG = SECRET.repeat(20).slice(0, 300);
const MINUTE = 60000;

async function overHttp() {
  await withIsolatedDashboard(async ({ api, cacheDbPath }) => {
    await api('POST', '/projects', { name: 'demo' });
    const T = '/projects/demo/tasks';
    const claimed = async () => {
      const { body } = await api('POST', T, { title: 'Rollout', status: 'open' });
      assert.equal((await api('POST', `${T}/${body.task.id}/claim`, { agent: 'worker' })).status, 200);
      return body.task.id;
    };
    const send = (id, body) => api('POST', `${T}/${id}/checkpoint`, { agent: 'worker', ...body });
    const entryOf = async id => (await api('GET', '/tasks/stuck?staleThreshold=0')).body.stuck.combined.find(entry => entry.taskId === id);
    const noteOf = async (id) => {
      const entry = await entryOf(id);
      assert.ok(entry, 'the task is reported as stuck');
      return entry.rejectedCheckpoint;
    };

    console.log('# The answer');
    const id = await claimed();
    const before = (await api('GET', `${T}/${id}`)).body.task;
    await check('too long: 400 with limit and length, and nothing is written', async () => {
      const { status, body } = await send(id, { message: LONG });
      assert.deepEqual([status, body.code, body.field, body.limit, body.length], [400, 'CHECKPOINT_TOO_LONG', 'message', 256, 300]);
      assert.match(body.error, /300 characters, at most 256/);
      const { task } = (await api('GET', `${T}/${id}`)).body;
      assert.deepEqual([task.checkpointCount, task.leaseUntil], [before.checkpointCount, before.leaseUntil]);
      assert.deepEqual((await api('GET', `${T}/${id}/checkpoints`)).body.checkpoints, []);
    });
    await check('256 characters are saved, 257 are not', async () => {
      const other = await claimed();
      assert.equal((await send(other, { message: 'x'.repeat(256) })).status, 200);
      assert.equal((await send(other, { message: 'x'.repeat(257) })).body.length, 257);
    });
    for (const [name, body, field, says] of [
      ['no message', {}, 'message', /message is required/],
      ['a message of spaces only', { message: '  \n ' }, 'message', /message is required/],
      ['a message that is no text', { message: { a: 1 } }, 'message', /must be a string/],
      ['progress 101', { message: 'x', progress: 101 }, 'progress', /0 to 100/],
      ['progress null', { message: 'x', progress: null }, 'progress', /0 to 100/],
      ['a sessionKey that is no text', { message: 'x', sessionKey: 5 }, 'sessionKey', /sessionKey must be a string/],
    ]) {
      await check(`${name}: 400, says which field, and is noted`, async () => {
        const other = await claimed();
        const answer = await send(other, body);
        assert.deepEqual([answer.status, answer.body.code, answer.body.field], [400, 'CHECKPOINT_INVALID', field]);
        assert.match(answer.body.error, says);
        assert.equal((await noteOf(other)).field, field);
      });
    }

    console.log('# The note');
    await check('GET /tasks/stuck and the attention of the agent have time, reason and length, not the text', async () => {
      const { at, ...note } = await noteOf(id);
      assert.ok(Math.abs(Date.now() - Date.parse(at)) < MINUTE, at);
      assert.deepEqual(note, { agent: 'worker', code: 'CHECKPOINT_TOO_LONG', reason: 'message too long, 300 of at most 256 characters', field: 'message', limit: 256, length: 300 });
      const db = new Database(cacheDbPath, { readonly: true });
      const kept = db.prepare('SELECT value FROM hzl_local_meta').all().map(row => row.value).join('\n');
      db.close();
      assert.ok(kept.includes('CHECKPOINT_TOO_LONG'), 'the note is on disk, so it outlives a restart');
      assert.ok(!kept.includes(SECRET.trim()));
    });
    await check('what another agent is refused is not noted for the one who works on it', async () => {
      const other = await claimed();
      const { status, body } = await api('POST', `${T}/${other}/checkpoint`, { agent: 'stranger', message: LONG });
      assert.deepEqual([status, body.code], [403, 'NOT_OWNER']);
      assert.equal((await api('POST', `${T}/${other}/checkpoint`, { agent: 'stranger' })).status, 400);
      assert.equal(await noteOf(other), undefined);
    });
    await check('whoever takes the task over learns whose attempt it was', async () => {
      const other = await claimed();
      await send(other, { message: LONG });
      assert.equal((await api('POST', `${T}/${other}/release`, { agent: 'worker' })).status, 200);
      assert.equal((await api('POST', `${T}/${other}/claim`, { agent: 'second' })).status, 200);
      let entry; // listed once a millisecond has passed since the claim
      for (const end = Date.now() + 5000; !(entry = await entryOf(other));) assert.ok(Date.now() < end, 'the task is reported as stuck');
      assert.deepEqual([entry.agent, entry.rejectedCheckpoint.agent], ['second', 'worker']);
    });
    await check('a checkpoint that succeeds clears it', async () => {
      assert.equal((await send(id, { message: 'done' })).status, 200);
      assert.equal(await noteOf(id), undefined);
    });
    for (const [name, finish] of [
      ['completing', other => api('POST', `${T}/${other}/complete`, { agent: 'worker' })],
      ['a move to review', other => api('PUT', `${T}/${other}`, { status: 'review' })],
    ]) {
      await check(`${name} clears it, also if the task is sent back`, async () => {
        const other = await claimed();
        await send(other, { message: LONG });
        assert.ok(await noteOf(other));
        assert.equal((await finish(other)).status, 200);
        assert.equal((await api('POST', `${T}/${other}/reject`, { reason: 'again', target: 'blocked' })).status, 200);
        assert.equal(await noteOf(other), undefined);
      });
    }
  }, { prefix: 'flowboard-rejected-checkpoint-' });
}

async function reminder() {
  console.log('# The reminder');
  await hzlService.init(path.join(WORKDIR, 'flowboard.db'));
  hzlService.createProject('demo', 'x');
  const start = Date.now() + 10000; // full minutes, however long the lines below take
  const add = (agent) => {
    const { id } = hzlService.createTask('demo', { title: `Of ${agent}`, status: 'open' });
    if (agent) hzlService.claimTask('demo', id, { agent, lease: 60 });
    return id;
  };
  const refuse = (id, agent) => {
    try { hzlService.addCheckpoint('demo', id, { agent, message: LONG }); assert.fail('saved'); } catch (error) {
      hzlService.rememberRejectedCheckpoint('demo', id, error, agent);
    }
  };
  const main = add('main');
  const other = add('worker');
  const round = (minutes) => {
    const opts = { staleThreshold: 30, now: start + minutes * MINUTE, notificationWindow: 60 };
    hzlService.evaluateStuckIndicators(opts);
    return buildStuckNotifications(hzlService.getNotifiableStuckTasks({ ...opts, consume: true, updateIndicator: false }), { now: opts.now });
  };
  const text = payloads => payloads.map(({ body }) => body.text || body.message).join('\n');

  refuse(main, 'main');
  refuse(other, 'worker');
  const first = round(45);
  await check('the message to the agent names the refused attempt', () => {
    assert.match(text(first), new RegExp(`${main} .*45min without checkpoint; last checkpoint attempt of main 45min ago was refused: message too long, 300 of at most 256 characters`));
    assert.ok(!text(first).includes(SECRET.trim()));
  });
  await check('so does the indicator, which agents without a message read', () => {
    assert.match(hzlService.getTask('demo', other).stuckIndicator.message, /^no checkpoint for 45min; last checkpoint attempt of worker 45min ago was refused: message too long/);
  });
  await check('the same reminder comes after 1, 2, 4 … hours, at most once a day (since T-443)', () => {
    const sent = [];
    for (let minutes = 50; minutes <= 48 * 60; minutes += 5) if (round(minutes).length) sent.push(minutes - 45);
    assert.deepEqual(sent, [60, 180, 420, 900, 1860]);
  });
  await check('a checkpoint ends it, and a later reminder does not name an old attempt', () => {
    hzlService.addCheckpoint('demo', main, { agent: 'main', message: 'done' });
    const later = text(round(49 * 60));
    assert.match(later, new RegExp(`${main} .*without checkpoint`));
    assert.doesNotMatch(later, /refused/);
  });
}

overHttp().then(reminder).then(() => {
  fs.rmSync(WORKDIR, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}, (error) => {
  console.error(error);
  process.exit(1);
});
