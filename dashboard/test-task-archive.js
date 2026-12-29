'use strict';

/**
 * T-560: an archived task keeps the day it was completed, and a subtask of a task that is
 * archived or deleted does not come back without it.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n${e.stack}`); }
}

const tasks = '/projects/demo/tasks';
const inTests = { prefix: 'flowboard-task-archive-' };
const DAY = '2026-01-02';
const databases = dir => fs.readdirSync(dir).filter(file => /^flowboard(-cache)?\.db/.test(file));

function board(api) {
  const ok = async (...request) => {
    const { status, body } = await api(...request);
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };
  return {
    ok,
    add: async (title, more) => (await ok('POST', tasks, { title, status: 'open', ...more })).task.id,
    put: async (id, body) => (await ok('PUT', `${tasks}/${id}`, body)).task,
    read: async id => (await ok('GET', `${tasks}/${id}`)).task,
  };
}

async function run() {
  let dir = null;
  const ids = {};
  try {
    await withIsolatedDashboard(async ({ api, dbPath }) => {
      dir = path.dirname(dbPath);
      const { ok, add, put, read } = board(api);
      await api('POST', '/projects', { name: 'demo' });
      const finished = async (title, more) => {
        const id = await add(title, more);
        await put(id, { status: 'done' });
        assert.equal((await put(id, { completed: DAY })).completed, DAY);
        return id;
      };

      console.log('# The day a task was completed');
      ids.kept = await finished('Archived');
      await check('stays when it is archived', async () => {
        assert.equal((await put(ids.kept, { status: 'archived' })).completed, DAY);
        assert.equal((await read(ids.kept)).completed, DAY);
      });
      await check('and when it is restored', async () => {
        const id = await finished('Restored');
        await put(id, { status: 'archived' });
        assert.equal((await put(id, { status: 'done' })).completed, DAY);
        assert.equal((await read(id)).completed, DAY);
      });
      await check('but not when it goes back to work', async () => {
        for (const [from, override] of [['archived', {}], ['done', { adminOverride: true, reason: 'Not finished' }]]) {
          const id = await finished('Worked on again');
          if (from === 'archived') await put(id, { status: 'archived' });
          assert.equal((await put(id, { status: 'open', ...override })).completed, null, from);
          assert.equal((await read(id)).completed, null, from);
          assert.notEqual((await put(id, { status: 'done' })).completed, DAY, from);
        }
      });
      await check('one that was archived without being finished gets the day it is done', async () => {
        const id = await add('Not finished');
        assert.equal((await put(id, { status: 'archived' })).completed, null);
        assert.match((await put(id, { status: 'done' })).completed, /^\d{4}-\d\d-\d\d$/);
      });

      console.log('# Subtasks of a task that is not there');
      ids.archived = await finished('Archived with its subtask');
      ids.below = await finished('Below', { parentId: ids.archived });
      await put(ids.archived, { status: 'done' });
      await put(ids.archived, { status: 'archived' });
      ids.deleted = await add('Deleted with its subtask');
      ids.gone = await add('Gone', { parentId: ids.deleted });
      await ok('DELETE', `${tasks}/${ids.deleted}?mode=all`, { confirmation: 'delete-task-cascade' });
      ids.trashed = await add('In the trash');
      ids.stays = await add('Stays', { parentId: ids.trashed });
      await put(ids.trashed, { trashedAt: new Date().toISOString() });
      await check('a parent in the trash does not hold its subtasks up', async () => {
        assert.equal((await put(ids.stays, { status: 'in-progress' })).status, 'in-progress');
      });
    }, { ...inTests, keepTemp: true });

    await withIsolatedDashboard(async ({ api }) => {
      const { ok, put, read } = board(api);
      await check('after a restart the day is there', async () => assert.equal((await read(ids.kept)).completed, DAY));
      await check('a deleted one: the subtask is gone with it (T-568)', async () => {
        for (const id of [ids.gone, ids.deleted]) assert.equal((await api('PUT', `${tasks}/${id}`, { status: 'open' })).status, 404);
      });
      await check('an archived one: the subtask is not opened on its own', async () => {
        const before = await read(ids.below);
        for (const status of ['open', 'in-progress', 'done']) {
          const { status: code, body } = await api('PUT', `${tasks}/${ids.below}`, { status, title: 'Changed' });
          assert.equal(code, 409, status);
          assert.ok(body.error.includes(ids.archived), body.error);
        }
        assert.deepEqual(await read(ids.below), before);
        assert.ok(!(await ok('GET', tasks)).tasks.some(task => task.id === ids.below));
      });
      await check('it comes back with its parent, and can be opened then', async () => {
        await put(ids.archived, { status: 'done' });
        const child = await read(ids.below);
        assert.deepEqual([child.status, child.completed], ['done', DAY]);
        assert.equal((await put(ids.below, { status: 'open', adminOverride: true, reason: 'Again' })).status, 'open');
      });
    }, {
      ...inTests,
      prepare: ({ tempRoot }) => { for (const name of databases(dir)) fs.copyFileSync(path.join(dir, name), path.join(tempRoot, name)); },
    });

    await withIsolatedDashboard(async ({ api }) => {
      const { ok, add, put, read } = board(api);
      await api('POST', '/projects', { name: 'demo' });
      const [parent, old] = [await add('Parent'), await add('Old parent')];
      const [open, archived] = [await add('Open', { parentId: parent }), await add('Archived', { parentId: old })];
      await put(archived, { status: 'done' });
      await ok('POST', `${tasks}/${old}/approve`, { actor: 'human' }); // it waits for that once its subtask is done
      await put(old, { status: 'archived' });
      for (const id of [parent, old]) await put(id, { trashedAt: new Date().toISOString() });
      assert.deepEqual((await ok('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' })).removed.sort(), [parent, old].sort());
      await check('emptying the trash makes subtasks that stay tasks of their own', async () => {
        assert.deepEqual([(await read(open)).parentId, (await read(archived)).parentId], [null, null]);
        assert.ok((await ok('GET', tasks)).tasks.some(task => task.id === open && !task.parentId));
        assert.equal((await put(archived, { status: 'done' })).status, 'done');
      });
    }, inTests);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
