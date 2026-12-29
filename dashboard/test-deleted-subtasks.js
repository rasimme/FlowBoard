'use strict';

/**
 * T-551: a deleted subtask does not make its parent a parent again after a restart.
 * Archived subtasks of an archived parent are listed and restored as before.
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
const inTests = { prefix: 'flowboard-deleted-subtasks-' };

async function run() {
  let dir = null;
  const ids = {};
  try {
    await withIsolatedDashboard(async ({ api, dbPath }) => {
      dir = path.dirname(dbPath);
      const add = async body => (await api('POST', tasks, { status: 'open', ...body })).body.task.id;
      await api('POST', '/projects', { name: 'demo' });
      ids.former = await add({ title: 'Its only subtask is deleted', priority: 'high' });
      ids.gone = await add({ title: 'Deleted', parentId: ids.former });
      ids.parent = await add({ title: 'One of two is deleted' });
      ids.stays = await add({ title: 'Stays', parentId: ids.parent });
      ids.other = await add({ title: 'Deleted too', parentId: ids.parent });
      ids.archived = await add({ title: 'Archived with its subtask' });
      ids.below = await add({ title: 'Below', parentId: ids.archived });
      for (const id of [ids.gone, ids.other]) assert.equal((await api('DELETE', `${tasks}/${id}`)).status, 200);
      await api('PUT', `${tasks}/${ids.below}`, { status: 'done' });
      const { status, body } = await api('PUT', `${tasks}/${ids.archived}`, { status: 'archived' });
      assert.equal(status, 200);
      assert.deepEqual(body.task.subtaskIds, [ids.below]);
    }, { ...inTests, keepTemp: true });

    await withIsolatedDashboard(async ({ api }) => {
      const claim = (id, agent) => api('POST', `${tasks}/${id}/claim`, { agent });
      const release = (id, agent) => api('POST', `${tasks}/${id}/release`, { agent });
      const read = async id => (await api('GET', `${tasks}/${id}`)).body.task;

      await check('after claim and release the task has no subtasks', async () => {
        assert.equal((await claim(ids.former, 'one')).status, 200);
        assert.equal((await release(ids.former, 'one')).status, 200);
        assert.deepEqual((await read(ids.former)).subtaskIds, []);
      });
      await check('another agent can claim it', async () => {
        assert.equal((await claim(ids.former, 'two')).status, 200);
        assert.equal((await release(ids.former, 'two')).status, 200);
      });
      await check('workflows/start hands it out', async () => {
        const { status, body } = await api('POST', '/workflows/start', { agent: 'three', project: 'demo' });
        assert.equal(status, 200);
        assert.equal(body.claimed?.id, ids.former);
        await release(ids.former, 'three');
      });
      await check('it can be deleted without a mode', async () => {
        assert.equal((await api('DELETE', `${tasks}/${ids.former}`)).status, 200);
      });
      await check('a parent keeps the subtask that is left', async () => {
        const { body } = await api('PUT', `${tasks}/${ids.parent}`, { title: 'One is left' });
        assert.deepEqual(body.task.subtaskIds, [ids.stays]);
        assert.equal((await claim(ids.parent, 'one')).status, 409);
      });
      await check('an archived subtask is listed below its archived parent, and restored with it', async () => {
        const { body: { tasks: all } } = await api('GET', `${tasks}?includeArchived=true`);
        assert.deepEqual(all.find(({ id }) => id === ids.archived).subtaskIds, [ids.below]);
        const edited = await api('PUT', `${tasks}/${ids.archived}`, { status: 'archived', title: 'Still archived' });
        assert.deepEqual(edited.body.task.subtaskIds, [ids.below]);
        const { body } = await api('PUT', `${tasks}/${ids.archived}`, { status: 'open' });
        assert.deepEqual(body.task.subtaskIds, [ids.below]);
        assert.equal((await read(ids.below)).status, 'done');
      });
    }, {
      ...inTests,
      prepare: ({ tempRoot }) => {
        for (const name of fs.readdirSync(dir).filter(file => /^flowboard(-cache)?\.db/.test(file))) fs.copyFileSync(path.join(dir, name), path.join(tempRoot, name));
      },
    });
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
