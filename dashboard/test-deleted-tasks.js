'use strict';

/**
 * T-568: a deleted task stays deleted after a restart: it is not listed as archived, does not
 * come back with its parent or by a PUT, and does not count for a design topic. A task that
 * FlowBoard 5.4.3 moved to another project does not refer to a topic of that project. What an
 * earlier version left behind is not hidden where it is not certain.
 *
 * Run: node test-deleted-tasks.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-deleted-tasks-'));
let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n     ${e.stack.split('\n').slice(0, 12).join('\n     ')}`); }
}

function board({ api }, project) {
  const tasks = `/projects/${project}/tasks`;
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  return {
    ok,
    tasks,
    add: async (title, more) => (await ok('POST', tasks, { title, description: 'x', status: 'open', ...more })).task.id,
    put: async (id, body) => (await ok('PUT', `${tasks}/${id}`, body)).task,
    remove: (id, mode) => ok('DELETE', `${tasks}/${id}${mode ? `?mode=${mode}` : ''}`, mode && { confirmation: 'delete-task-cascade' }),
    read: async id => (await api('GET', `${tasks}/${id}`)).body.task ?? null,
    ids: async () => (await ok('GET', `${tasks}?includeArchived=true`)).tasks.map(({ id }) => id).sort(),
    topic: async (id = 'D-001') => (await ok('GET', `/projects/${project}/design`)).topics.find(topic => topic.id === id),
  };
}

/** Run `fn` on a server, which begins with what the one before left in `kept`. */
async function serve(kept, fn, whileDown = () => {}) {
  await withIsolatedDashboard(async (server) => {
    await fn(server);
    fs.rmSync(kept, { recursive: true, force: true });
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  }, {
    prefix: 'flowboard-deleted-tasks-',
    prepare: (paths) => {
      if (fs.existsSync(kept)) fs.cpSync(kept, paths.tempRoot, { recursive: true });
      const [events, cache] = [paths.dbPath, paths.cacheDbPath].map(file => new Database(file));
      try { whileDown({ events, cache }); } finally { events.close(); cache.close(); }
    },
  });
}

/** Task in the database by title, with the metadata of FlowBoard. */
const stored = (cache, title) => cache.prepare('SELECT task_id, project, status, metadata FROM tasks_current WHERE title = ?').all(title)
  .map(({ metadata, ...row }) => ({ ...row, flowboard: JSON.parse(metadata).flowboard }))[0];

/** Write metadata as every version does: one event with the old and the new value. */
function writeMetadata({ events, cache }, task, changes) {
  const change = { field: 'metadata', old_value: { flowboard: task.flowboard }, new_value: { flowboard: { ...task.flowboard, ...changes } } };
  events.prepare('INSERT INTO events (event_id, task_id, type, data) VALUES (?, ?, ?, ?)').run(`e-${Math.random()}`, task.task_id, 'task_updated', JSON.stringify(change));
  cache.prepare('UPDATE tasks_current SET metadata = ? WHERE task_id = ?').run(JSON.stringify(change.new_value), task.task_id);
}

/** What moving a task did up to 5.4.3: another project and id, and all the rest goes along. */
function legacyMove({ events, cache }, title, toProject, id) {
  const task = stored(cache, title);
  events.prepare('INSERT INTO events (event_id, task_id, type, data) VALUES (?, ?, ?, ?)')
    .run(`e-${Math.random()}`, task.task_id, 'task_moved', JSON.stringify({ from_project: task.project, to_project: toProject }));
  cache.prepare('UPDATE tasks_current SET project = ? WHERE task_id = ?').run(toProject, task.task_id);
  writeMetadata({ events, cache }, task, { id, movedFrom: `${task.project}:${task.flowboard.id}` });
}

async function deleted() {
  console.log('# 1. deleted, then restarted');
  const kept = path.join(root, 'deleted');
  const ids = {};
  const DAY = { status: 'done' };
  await serve(kept, async (server) => {
    const { ok, add, put, remove, topic } = board(server, 'demo');
    await ok('POST', '/projects', { name: 'demo' });
    await ok('POST', '/projects', { name: 'other' });
    await ok('POST', '/projects/demo/design', { title: 'Loans' });
    ids.checked = await add('Checked the topic', { design: { topic: 'D-001' } });
    await ok('POST', `/projects/demo/tasks/${ids.checked}/claim`, { agent: 'worker' });
    await ok('POST', `/projects/demo/tasks/${ids.checked}/complete`, { agent: 'worker', design: { result: 'matches', version: 1, scope: 'topic' } });
    assert.equal((await topic()).state, 'checked');
    await remove(ids.checked);
    await check('its result does not count for the topic', async () => assert.equal((await topic()).state, 'draft'));

    ids.parent = await add('Parent');
    ids.gone = await add('Gone', { parentId: ids.parent, ...DAY });
    ids.stays = await add('Stays', { parentId: ids.parent, ...DAY });
    await remove(ids.gone);
    await ok('POST', `/projects/demo/tasks/${ids.parent}/approve`, { actor: 'human' }).catch(() => put(ids.parent, DAY));
    await put(ids.parent, { status: 'archived' });

    ids.moving = await add('Moving');
    await remove(await add('Gone before the move', { parentId: ids.moving }));
    ids.moved = (await ok('POST', `/projects/demo/tasks/${ids.moving}/move`, { toProject: 'other' })).task.id;
    ids.all = await add('Deleted with its subtask');
    ids.below = await add('Below', { parentId: ids.all });
    await remove(ids.all, 'all');
    ids.archived = await add('Archived', DAY);
    await put(ids.archived, { status: 'archived' });
    ids.last = await add('Last one');
    await remove(ids.last);
  });
  await serve(kept, async (server) => {
    const { api } = server;
    const { ok, tasks, add, put, read, ids: listed, topic } = board(server, 'demo');
    await check('its result still does not count', async () => assert.deepEqual([(await topic()).state, (await topic()).lastCheck], ['draft', null]));
    await check('only what was archived is listed as archived', async () => {
      assert.deepEqual(await listed(), [ids.archived, ids.parent, ids.stays].sort());
    });
    await check('it is not found, and a PUT does not bring it back', async () => {
      for (const id of [ids.checked, ids.gone, ids.all, ids.below]) {
        assert.equal(await read(id), null, id);
        for (const body of [{ status: 'open' }, { title: 'Back' }]) assert.equal((await api('PUT', `${tasks}/${id}`, body)).status, 404, id);
      }
    });
    await check('restoring the parent brings the archived subtask back and not the deleted one', async () => {
      const restored = await put(ids.parent, { status: 'done' });
      assert.deepEqual(restored.subtaskIds, [ids.stays]);
      assert.equal((await read(ids.stays)).status, 'done');
      assert.equal(await read(ids.gone), null);
    });
    await check('its id is not given to another task', async () => {
      const number = id => Number(id.split('-').pop());
      assert.equal(number(await add('Next')), number(ids.last) + 1);
      assert.equal(number(await add('Next below', { parentId: ids.parent })), number(ids.stays) + 1);
    });
    await check('one that moved along with its parent stays deleted', async () => {
      assert.deepEqual(await board(server, 'other').ids(), [ids.moved]);
    });
    await check('deleting and restoring the project does not bring it back', async () => {
      const before = await listed();
      await ok('PUT', '/projects/demo', { archived: true });
      await ok('DELETE', '/projects/demo?confirm=demo&hardDelete=true');
      assert.equal((await ok('POST', '/projects/demo/restore')).warnings, undefined);
      assert.deepEqual(await listed(), before);
    });
  });
}

async function earlierVersions() {
  console.log('# 2. what an earlier version left or changed');
  const kept = path.join(root, 'earlier');
  const ids = {};
  await serve(kept, async (server) => {
    const { ok, add, remove } = board(server, 'demo');
    await ok('POST', '/projects', { name: 'demo' });
    for (const title of ['Deleted there', 'Restored there', 'In the trash there', 'Moved there']) await remove(ids[title] = await add(title));
  });
  await serve(kept, async (server) => {
    const { read, put } = board(server, 'demo');
    await check('a task that 5.4.3 deleted is listed as archived and can be restored, as before', async () => {
      assert.equal((await read(ids['Deleted there'])).status, 'archived');
      assert.equal((await put(ids['Deleted there'], { status: 'open' })).status, 'open');
    });
    await check('a deleted task that was restored, put in the trash or moved with 5.4.3 is there', async () => {
      assert.equal((await read(ids['Restored there'])).status, 'archived');
      assert.ok((await read(ids['In the trash there'])).trashedAt);
      assert.equal((await read('T-009')).title, 'Moved there');
    });
  }, ({ events, cache }) => {
    const change = (title, changes) => writeMetadata({ events, cache }, stored(cache, title), changes);
    change('Deleted there', { deleted: undefined });
    change('Restored there', { status: 'open', enteredStatusAt: '2027-01-01T10:00:00.000Z' });
    change('Restored there', { status: 'archived', enteredStatusAt: '2027-01-01T11:00:00.000Z' });
    change('In the trash there', { trashedAt: '2027-01-01T11:00:00.000Z' });
    change('Moved there', { id: 'T-009', movedFrom: 'demo:T-004' });
  });
}

async function takenBack() {
  console.log('# 2b. deleted here, changed with 5.4.3, and taken back here');
  const kept = path.join(root, 'taken-back');
  const ids = {};
  await serve(kept, async (server) => {
    const { ok, add, remove } = board(server, 'demo');
    await ok('POST', '/projects', { name: 'demo' });
    for (const title of ['Out of the trash here', 'Out of the trash there']) await remove(ids[title] = await add(title));
    ids.parent = await add('Deleted parent');
    ids.below = await add('Opened again there', { parentId: ids.parent });
    await remove(ids.parent, 'all');
  });
  const change = ({ events, cache }, title, changes) => writeMetadata({ events, cache }, stored(cache, title), changes);
  await serve(kept, async (server) => {
    const { put } = board(server, 'demo');
    assert.equal((await put(ids['Out of the trash here'], { trashedAt: null })).trashedAt, null);
  }, (dbs) => {
    change(dbs, 'Out of the trash here', { trashedAt: '2027-01-01T11:00:00.000Z' });
    change(dbs, 'Out of the trash there', { trashedAt: '2027-01-01T11:00:00.000Z' });
    change(dbs, 'Out of the trash there', { trashedAt: null });
    change(dbs, 'Opened again there', { status: 'open', enteredStatusAt: '2027-01-01T11:00:00.000Z' });
    dbs.cache.prepare("UPDATE tasks_current SET status = 'ready' WHERE title = 'Opened again there'").run();
  });
  await serve(kept, async (server) => {
    const { read, put } = board(server, 'demo');
    for (const title of ['Out of the trash here', 'Out of the trash there']) {
      await check(`${title}: it is still there after the next start`, async () => assert.equal((await read(ids[title]))?.title, title));
    }
    await check('a subtask at work has its parent, which can be restored', async () => {
      assert.deepEqual([(await read(ids.below)).status, (await read(ids.parent))?.status], ['open', 'archived']);
      assert.equal((await put(ids.parent, { status: 'open' })).status, 'open');
    });
  });
}

async function movedWithReference() {
  console.log('# 3. moved by a version that knows no design topics');
  const kept = path.join(root, 'moved');
  const LOANS = { topic: 'D-001', version: 1, pinned: false };
  let backAndForth;
  await serve(kept, async (server) => {
    const { ok, add } = board(server, 'demo');
    for (const [name, title] of [['demo', 'Loans'], ['other', 'Something else']]) {
      await ok('POST', '/projects', { name });
      await ok('POST', `/projects/${name}/design`, { title });
    }
    const id = await add('Taken along', { design: { topic: 'D-001' } });
    await add('Its subtask', { parentId: id, design: { topic: 'D-001' } });
    await ok('POST', `/projects/demo/tasks/${id}/claim`, { agent: 'worker' }).catch(() => {});
    backAndForth = await add('There and back', { design: { topic: 'D-001' } });
  });
  const theirs = server => board(server, 'other');
  await serve(kept, async (server) => {
    const { read, topic, ok, put, tasks } = theirs(server);
    await check('the task does not refer to the topic of the same name in its new project', async () => {
      assert.deepEqual([(await read('T-001')).design, (await read('T-001-1')).design], [null, null]);
      assert.equal((await topic()).state, 'draft');
    });
    await check('the history says so, once', async () => {
      const { comments } = await ok('GET', `${tasks}/T-001/comments`);
      assert.equal(comments.length, 1);
      assert.match(comments[0].message, /D-001, version 1.*was removed.*"demo"/);
    });
    await check('one that is back in the project of its topic keeps the reference', async () => {
      assert.deepEqual((await board(server, 'demo').read(backAndForth)).design, LOANS);
    });
    await check('it can refer to that topic if somebody wants it', async () => {
      assert.deepEqual((await put('T-001', { design: { topic: 'D-001' } })).design, LOANS);
    });
  }, (dbs) => {
    legacyMove(dbs, 'Taken along', 'other', 'T-001');
    legacyMove(dbs, 'Its subtask', 'other', 'T-001-1');
    legacyMove(dbs, 'There and back', 'other', 'T-002');
    legacyMove(dbs, 'There and back', 'demo', backAndForth);
  });
  await serve(kept, async (server) => {
    const { read, topic, ok, tasks } = theirs(server);
    await check('and keeps that after one more start', async () => {
      assert.deepEqual((await read('T-001')).design, LOANS);
      assert.equal((await topic()).state, 'building');
      assert.equal((await ok('GET', `${tasks}/T-001/comments`)).comments.length, 1);
    });
  });
}

async function run() {
  await deleted();
  await earlierVersions();
  await takenBack();
  await movedWithReference();
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
