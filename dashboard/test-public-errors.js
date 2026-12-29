'use strict';

/**
 * T-541 (B13): what a caller is told of an error, and how many Specify sessions there can be.
 * Messages of FlowBoard are for the caller. Those of Node, the file system and the database
 * name paths, statements or code, and only the log has them.
 *
 * Run: node test-public-errors.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { publicMessage } = require('./public-error.js');
const sessions = require('./specify-sessions.js');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); } catch (error) { failures.push(name); console.log(`  not ok - ${name}\n     ${error.stack}`); }
}
const thrown = (fn) => { try { fn(); } catch (error) { return error; } throw new Error('nothing was thrown'); };
const GENERIC = /^FlowBoard could not process the request, see the log of the dashboard$/;

async function main() {
  console.log('# What may be told');
  const db = new Database(':memory:');
  const errors = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.map(arg => arg?.message ?? String(arg)).join(' '));
  const internal = {
    'a missing file': thrown(() => fs.readFileSync('/nowhere/private-name')),
    'a mistake in the code': thrown(() => null.secretField),
    'the database': thrown(() => db.prepare('SELECT secret_column FROM nothing')),
    'an argument Node refuses': thrown(() => fs.readFileSync({})),
    'text that is no JSON': thrown(() => JSON.parse('private text')),
    'no error at all': undefined,
  };
  const told = Object.fromEntries(Object.entries(internal).map(([name, error]) => [name, publicMessage(error)]));
  const own = {
    'its own message': new Error('Task not found: T-9'),
    'its own with a code': Object.assign(new Error('Only the owning agent "a" can complete'), { code: 'NOT_OWNER' }),
    'a locked database': Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY', name: 'SqliteError' }),
  };
  const count = logged.length;
  const toldOwn = Object.values(own).map(error => publicMessage(error));
  const countOwn = logged.length - count;
  console.error = errors;
  for (const [name, message] of Object.entries(told)) await check(`${name}: only in the log`, () => (name === 'a missing file' ? assert.equal(message, 'ENOENT during open') : assert.match(message, GENERIC)));
  await check('the log has the cause', () => {
    assert.equal(count, Object.keys(internal).length);
    assert.match(logged[0], /private-name/);
  });
  await check('messages of FlowBoard, and that the database is locked, are passed on', () => {
    assert.deepEqual(toldOwn, Object.values(own).map(error => error.message));
    assert.equal(countOwn, 0);
  });

  await withIsolatedDashboard(async ({ base, api, projectsDir, tempRoot, readLogs }) => {
    console.log('# Over HTTP');
    await api('POST', '/projects', { name: 'demo' });
    const { body: { task: { id } } } = await api('POST', '/projects/demo/tasks', { title: 'Task' });
    const empty = async url => (await fetch(`${base}/api/projects/demo/tasks/${id}${url}`, { method: 'POST' })).json();
    for (const action of ['claim', 'release', 'complete', 'checkpoint', 'comment', 'route']) {
      await check(`/${action} without a body names no code`, async () => assert.match((await empty(`/${action}`)).error, GENERIC));
    }
    await check('a Specify session with a wrong list neither', async () => {
      const { status, body } = await api('POST', '/specify/sessions', { project: 'demo', agentId: 'worker', sourceNoteIds: 5 });
      assert.equal(status, 400);
      assert.match(body.error, GENERIC);
    });
    await check('a project whose folder cannot be moved: the warning names no path', async () => {
      await api('POST', '/projects', { name: 'gone' });
      await api('PUT', '/projects/gone', { archived: true });
      fs.writeFileSync(path.join(projectsDir, '.trash'), 'in the way');
      const { status, body } = await api('DELETE', '/projects/gone?hardDelete=true&confirm=gone', { confirmation: 'gone' });
      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(body.warnings.length > 0, JSON.stringify(body));
      assert.ok(!JSON.stringify(body).includes(tempRoot), JSON.stringify(body));
      assert.ok(readLogs().includes(path.join(projectsDir, '.trash')), 'the log names it');
    });
    await check('messages that say what to do are as before', async () => {
      assert.deepEqual((await api('POST', `/projects/demo/tasks/T-99/claim`, { agent: 'worker' })).body.error, 'Task not found: T-99');
      assert.match((await api('POST', `/projects/demo/tasks/${id}/reject`, {})).body.error, /reason is required/);
    });

    console.log('# Specify sessions over HTTP');
    await check('one too many is refused with 429, and an ended one makes room', async () => {
      const open = agentId => api('POST', '/specify/sessions', { project: 'demo', agentId });
      const created = [];
      for (let i = 0; i < sessions.MAX_SESSIONS; i += 1) created.push((await open(`worker-${i}`)).body.session?.id);
      assert.ok(created.every(Boolean));
      const refused = await open('one-more');
      assert.deepEqual([refused.status, refused.body.code], [429, 'SPECIFY_TOO_MANY_SESSIONS']);
      await api('POST', `/specify/sessions/${created[7]}/abort`);
      assert.equal((await open('one-more')).status, 201);
      assert.equal((await api('GET', `/specify/sessions/${created[7]}`)).status, 404);
      assert.equal((await api('GET', `/specify/sessions/${created[8]}`)).status, 200);
    });
  }, { prefix: 'flowboard-public-errors-' });

  console.log('# Which session goes');
  await check('of the finished ones the one that rested longest, never one at work', () => {
    const ids = Array.from({ length: sessions.MAX_SESSIONS }, (_, i) => sessions.createSession({ project: 'p', agentId: `a-${i}` }).id);
    sessions.abortSession(ids[5]);
    sessions.updateSession(ids[3], { status: 'analyzing' });
    sessions.abortSession(ids[3]);
    sessions.updateSession(ids[3], { sourceDescription: 'looked at again' });
    sessions.createSession({ project: 'p', agentId: 'new-1' });
    assert.deepEqual([sessions.getSession(ids[5]), sessions.getSession(ids[3])?.status, sessions.listSessions().length], [null, 'aborted', sessions.MAX_SESSIONS]);
    sessions.createSession({ project: 'p', agentId: 'new-2' });
    assert.equal(sessions.getSession(ids[3]), null);
    assert.throws(() => sessions.createSession({ project: 'p', agentId: 'new-3' }), { code: 'SPECIFY_TOO_MANY_SESSIONS' });
    assert.ok(sessions.getSession(ids[0]));
  });
}

main().then(() => {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}, (error) => {
  console.error(error);
  process.exit(1);
});
