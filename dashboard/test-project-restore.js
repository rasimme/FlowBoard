'use strict';

/**
 * T-555: a project that was deleted and restored has its tasks as before, whatever their
 * status, and what was archived or deleted before stays that way. Over HTTP, with a server of
 * its own and a second project that is not touched; also after a restart, after a write that
 * failed in between, and for a project that an earlier version deleted. Its name, group and
 * place in the list are there again, too (T-558).
 *
 * Run: node test-project-restore.js
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-restore-'));
let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`  not ok - ${name}\n     ${error.stack.split('\n').slice(0, 14).join('\n     ')}`);
  }
}

const P = '/projects/alpha';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function client({ api }) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const remove = async (name = 'alpha') => {
    await ok('PUT', `/projects/${name}`, { archived: true });
    return ok('DELETE', `/projects/${name}?confirm=${name}&hardDelete=true`);
  };
  const restore = (name = 'alpha') => ok('POST', `/projects/${name}/restore`);
  // Everything the board shows of a task. Tasks deleted one by one are not in it (T-568).
  const state = async (name = 'alpha') => {
    const { tasks } = await ok('GET', `/projects/${name}/tasks?includeArchived=true`);
    return Object.fromEntries(tasks.sort((a, b) => a.id.localeCompare(b.id)).map(task => [task.id, task]));
  };
  return { ok, remove, restore, state };
}

/** One task of every kind. Returns their ids. */
async function fill({ ok }, name = 'alpha') {
  await ok('POST', '/projects', { name });
  const url = `/projects/${name}/tasks`;
  const make = async (title, fields = {}) => (await ok('POST', url, { title, description: 'x', status: 'open', ...fields })).task.id;
  const ids = {};
  for (const status of ['backlog', 'open', 'done']) ids[status] = await make(`Is ${status}`, { status });
  ids.claimed = await make('Claimed');
  await ok('POST', `${url}/${ids.claimed}/claim`, { agent: 'worker', lease: 600 });
  await ok('POST', `${url}/${ids.claimed}/checkpoint`, { agent: 'worker', message: 'Half', progress: 40 });
  ids.review = await make('In review');
  await ok('POST', `${url}/${ids.review}/claim`, { agent: 'other' });
  await ok('POST', `${url}/${ids.review}/complete`, { agent: 'other' });
  ids.released = await make('Released');
  await ok('POST', `${url}/${ids.released}/claim`, { agent: 'other' });
  await ok('POST', `${url}/${ids.released}/release`, { agent: 'other' });
  ids.blocked = await make('Blocked', { workState: 'blocked', workStateDetails: { reason: 'Waits' }, tags: ['a'], priority: 'high' });
  ids.parent = await make('Parent', { spec: '# Spec' });
  ids.children = [];
  for (const status of ['open', 'done', 'backlog']) ids.children.push(await make(`Child ${status}`, { status, parentId: ids.parent }));
  ids.held = await make('Held parent');
  await ok('POST', `${url}/${ids.held}/claim`, { agent: 'third', lease: 600 });
  ids.children.push(await make('Child of a held parent', { parentId: ids.held }));
  ids.trashed = await make('In the trash');
  await ok('PUT', `${url}/${ids.trashed}`, { trashedAt: new Date().toISOString() });
  ids.archived = await make('Archived', { status: 'done' });
  await ok('PUT', `${url}/${ids.archived}`, { status: 'archived' });
  ids.archivedParent = await make('Archived parent', { status: 'done' });
  ids.archivedChild = await make('Its child', { status: 'done', parentId: ids.archivedParent });
  await ok('PUT', `${url}/${ids.archivedParent}`, { status: 'archived' });
  ids.gone = await make('Deleted by itself');
  await ok('DELETE', `${url}/${ids.gone}`);
  return ids;
}

/** How often somebody was told that a task is done. */
function announced({ cacheDbPath }) {
  const db = new Database(cacheDbPath, { readonly: true });
  try { return db.prepare('SELECT COUNT(*) AS n FROM hook_outbox').all()[0].n; } finally { db.close(); }
}

/** When each task was finished, as the database has it: not part of any answer. */
function whenDone({ cacheDbPath }) {
  const db = new Database(cacheDbPath, { readonly: true });
  try { return db.prepare('SELECT task_id, terminal_at FROM tasks_current ORDER BY task_id').all(); } finally { db.close(); }
}

// An archived subtask shows a few milliseconds less until the next start; not about restoring.
const settled = (state, { archivedChild }) => ({ ...state, [archivedChild]: { ...state[archivedChild], enteredStatusAt: null } });
const without = (state, ...ids) => Object.fromEntries(Object.entries(state).filter(([id]) => !ids.includes(id)));

async function currentVersion() {
  const kept = path.join(root, 'kept');
  let before;
  let ids;
  let beta;
  await withIsolatedDashboard(async (server) => {
    const { ok, remove, restore, state } = client(server);
    ids = await fill({ ok });
    await fill({ ok }, 'beta');
    beta = await state('beta');
    before = await state();
    const hooks = announced(server);
    const ended = whenDone(server);
    assert.ok(ended.filter(({ terminal_at: at }) => at).length > 2);
    await wait(1100); // or a time that is written anew would look like the old one
    await check('every task is as before: status, claim, parent, trash, spec, dates', async () => {
      const { archivedTaskCount } = await remove();
      assert.equal(archivedTaskCount, 10, 'top-level tasks that were not archived');
      const answer = await restore();
      assert.equal(answer.warnings, undefined);
      assert.equal(answer.restoredTaskCount, 14);
      assert.deepEqual(await state(), before);
      assert.deepEqual(whenDone(server), ended);
    });
    await check('again and again, also with a change in between', async () => {
      await remove();
      await restore();
      await ok('PUT', `${P}/tasks/${ids.open}`, { status: 'archived' }).catch(() => {});
      await ok('PUT', `${P}/tasks/${ids.backlog}`, { status: 'open' });
      const changed = await state();
      assert.equal(changed[ids.open].status, 'archived');
      await remove();
      await restore();
      assert.deepEqual(await state(), changed);
      await ok('PUT', `${P}/tasks/${ids.open}`, { status: 'open' });
      await ok('PUT', `${P}/tasks/${ids.backlog}`, { status: 'backlog' });
      before = await state();
    });
    await check('claims go on, new ids are free, nobody is told that something was finished', async () => {
      await ok('POST', `${P}/tasks/${ids.claimed}/checkpoint`, { agent: 'worker', message: 'Goes on' });
      const refused = await server.api('POST', `${P}/tasks/${ids.claimed}/claim`, { agent: 'thief' });
      assert.equal(refused.status, 409);
      const { task } = await ok('POST', `${P}/tasks`, { title: 'New', description: 'x' });
      assert.equal(before[task.id], undefined);
      assert.equal(announced(server), hooks);
      before = await state();
    });
    await check('the other project is as it was', async () => assert.deepEqual(await state('beta'), beta));
    await remove();
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  });
  const from = { prepare: ({ tempRoot }) => { fs.cpSync(kept, tempRoot, { recursive: true }); } };
  await withIsolatedDashboard(async (server) => {
    const { restore, state } = client(server);
    await check('the same if the server was started again in between', async () => {
      await restore();
      assert.deepEqual(settled(await state(), ids), settled(before, ids));
      assert.deepEqual(settled(await state('beta'), ids), settled(beta, ids));
    });
    fs.rmSync(kept, { recursive: true });
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  }, from);
  await withIsolatedDashboard(async (server) => {
    await check('and after one more start', async () => assert.deepEqual(settled(await client(server).state(), ids), settled(before, ids)));
  }, from);
}

/** T-558: what the project list and the settings say about the project itself. */
async function theProjectItself() {
  const kept = path.join(root, 'project');
  let before;
  const said = async ({ ok, api }) => {
    const { projects } = await ok('GET', '/projects');
    const { activity: _now, ...project } = projects.find(({ name }) => name === 'alpha');
    return { project, github: (await api('GET', `${P}/github`)).body.github ?? null, discipline: (await ok('GET', `${P}/task-discipline`)).discipline };
  };
  const wanted = { displayName: 'Alpha & Söhne', group: 'Shop', order: 3, archived: false, status: 'active' };
  const fits = ({ project }) => assert.deepEqual(Object.fromEntries(Object.keys(wanted).map(key => [key, project[key]])), wanted);
  await withIsolatedDashboard(async (server) => {
    const { ok, remove, restore } = client(server);
    await ok('POST', '/projects', { name: 'alpha' });
    await ok('PUT', P, { displayName: wanted.displayName, group: wanted.group, order: wanted.order });
    await ok('PUT', `${P}/github`, { repo: 'owner/name' });
    await ok('PUT', `${P}/task-discipline`, { discipline: 'development' });
    before = await said({ ok, api: server.api });
    fits(before);
    await check('name, group, order and settings of the project are as before, and it is active', async () => {
      for (let again = 0; again < 2; again += 1) {
        await remove();
        await restore();
        assert.deepEqual(await said({ ok, api: server.api }), before);
      }
    });
    await remove();
    await check('until then it is no project: not in the list, not found, and nothing of it can be changed', async () => {
      assert.deepEqual((await ok('GET', '/projects')).projects, []);
      for (const [method, url, body] of [['GET', `${P}/github`], ['PUT', `${P}/github`, { repo: 'other/one' }], ['PUT', P, { displayName: 'Other' }], ['GET', `${P}/task-discipline`]]) {
        assert.equal((await server.api(method, url, body)).status, 404, `${method} ${url}`);
      }
      assert.equal((await server.api('DELETE', `${P}?confirm=alpha&hardDelete=true`)).status, 409);
      assert.equal((await server.api('PUT', '/status', { agentId: 'worker', project: wanted.displayName })).status, 400, 'nor known by its display name');
    });
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  });
  await withIsolatedDashboard(async (server) => {
    const { ok, restore } = client(server);
    await check('the same after a restart in between', async () => {
      await restore();
      assert.deepEqual(await said({ ok, api: server.api }), before);
    });
  }, { prepare: ({ tempRoot }) => { fs.cpSync(kept, tempRoot, { recursive: true }); } });
  await withIsolatedDashboard(async (server) => {
    const { ok, restore } = client(server);
    await check('one that an earlier version deleted has its name as display name', async () => {
      await restore();
      const { project } = await said({ ok, api: server.api });
      assert.deepEqual([project.displayName, project.group, project.order, project.status], ['alpha', null, null, 'active']);
    });
  }, {
    prepare: ({ tempRoot, cacheDbPath }) => {
      fs.cpSync(kept, tempRoot, { recursive: true });
      const db = new Database(cacheDbPath);
      db.exec("DELETE FROM flowboard_projects WHERE name = 'alpha'"); // all there was to its deletion
      db.close();
    },
  });
}

async function stoppedInBetween() {
  await withIsolatedDashboard(async (server) => {
    const { ok, remove, restore, state } = client(server);
    const ids = await fill({ ok });
    const before = await state();
    // The database refuses one event in the middle.
    const refusing = async (type, id, fn) => {
      const db = new Database(server.dbPath);
      const [{ task_id: ulid }] = db.prepare("SELECT task_id FROM events WHERE type = 'task_created' AND json_extract(data, '$.metadata.flowboard.id') = ?").all(id);
      db.exec(`CREATE TRIGGER stop BEFORE INSERT ON events WHEN NEW.task_id = '${ulid}' AND NEW.type = '${type}' BEGIN SELECT RAISE(ABORT, 'stopped'); END`);
      try { return await fn(); } finally {
        db.exec('DROP TRIGGER stop');
        db.close();
      }
    };
    await check('if the project cannot be marked as deleted, nothing has happened to it', async () => {
      const db = new Database(server.cacheDbPath);
      const statuses = () => db.prepare('SELECT task_id, status FROM tasks_current ORDER BY task_id').all();
      const stored = statuses();
      db.exec("CREATE TRIGGER stop BEFORE INSERT ON flowboard_deleted_projects BEGIN SELECT RAISE(ABORT, 'stopped'); END");
      try {
        await ok('PUT', P, { archived: true });
        assert.equal((await server.api('DELETE', `${P}?confirm=alpha&hardDelete=true`)).status, 500);
        assert.deepEqual(statuses(), stored);
      } finally {
        db.exec('DROP TRIGGER stop');
        db.close();
      }
      await ok('PUT', P, { archived: false });
      assert.deepEqual(await state(), before);
      assert.ok(fs.existsSync(path.join(server.projectsDir, 'alpha', 'PROJECT.md')));
    });
    await check('archiving the tasks fails in the middle: the project is deleted, and restored as it was', async () => {
      const answer = await refusing('task_archived', ids.parent, () => remove());
      assert.match(answer.warnings.join(), /archive tasks/);
      assert.equal((await restore()).restoredTaskCount, 0);
      assert.deepEqual(await state(), before);
    });
    await check('restoring them fails in the middle: still deleted, nothing is half done, the next try restores all', async () => {
      await remove();
      const refused = await refusing('status_changed', ids.parent, () => server.api('POST', `${P}/restore`));
      assert.deepEqual([refused.status, refused.body.code], [503, 'TASKS_NOT_RESTORED']);
      assert.ok((await ok('GET', '/projects/deleted')).projects.some(({ name }) => name === 'alpha'));
      const db = new Database(server.cacheDbPath, { readonly: true });
      assert.deepEqual(db.prepare('SELECT DISTINCT status FROM tasks_current').all().map(({ status }) => status), ['archived']);
      db.close();
      assert.equal((await restore()).restoredTaskCount, 14);
      assert.deepEqual(await state(), before);
    });
  });
}

/** Restored with 5.4.3, which knows no notes, and worked on there: they stay behind. */
async function noteFromBefore() {
  const kept = path.join(root, 'note');
  let id;
  await withIsolatedDashboard(async (server) => {
    const { ok, remove } = client(server);
    await ok('POST', '/projects', { name: 'alpha' });
    id = (await ok('POST', `${P}/tasks`, { title: 'Put away', description: 'x', status: 'open' })).task.id;
    await ok('POST', `${P}/tasks`, { title: 'Stays', description: 'x', status: 'open' });
    await remove();
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  });
  await withIsolatedDashboard(async (server) => {
    const { ok, remove, restore, state } = client(server);
    await check('a note from an earlier deletion does not reopen what the user archived since', async () => {
      const db = new Database(server.cacheDbPath, { readonly: true });
      const noted = () => db.prepare("SELECT count(*) AS n FROM tasks_current WHERE json_extract(metadata, '$.flowboard.deletedWithProject') IS NOT NULL").all()[0].n;
      for (const task of ['T-001', 'T-002']) await ok('PUT', `${P}/tasks/${task}`, { status: 'open' });
      assert.equal(noted(), 2, 'the notes stayed behind, or this checks nothing');
      db.close();
      await ok('PUT', `${P}/tasks/${id}`, { status: 'archived' });
      const before = await state();
      assert.deepEqual(Object.values(before).map(({ status }) => status), ['archived', 'open']);
      await remove();
      assert.equal((await restore()).restoredTaskCount, 1);
      assert.deepEqual(await state(), before);
    });
  }, {
    prepare: ({ tempRoot, cacheDbPath, projectsDir }) => {
      fs.cpSync(kept, tempRoot, { recursive: true });
      const [trashed] = fs.readdirSync(path.join(projectsDir, '.trash'));
      fs.renameSync(path.join(projectsDir, '.trash', trashed), path.join(projectsDir, 'alpha'));
      const db = new Database(cacheDbPath);
      db.exec("DELETE FROM flowboard_deleted_projects");
      db.close();
    },
  });
}

/** What deleting a project did up to 5.4.3: one task after the other, without a note, then the tombstone. */
function legacyDelete({ dbPath, projectsDir, tempRoot }, name, { alone = null, pauseBefore = null } = {}) {
  const script = `
    const hzl = require('./hzl-service.js');
    const fbMeta = require('./flowboard-metadata.js');
    const { auditDestructive } = require('./audit-log.js');
    const [name, alone, pauseBefore, dir] = process.argv.slice(1);
    hzl.init(process.env.HZL_DB_PATH).then(() => {
      fbMeta.init(hzl.getCacheDb());
      const remove = (id, mode) => {
        const tasks = hzl.listTasks(name).filter(task => task.id === id || (mode && task.parentId === id)).map(task => hzl.getTaskUlid(name, task.id));
        hzl.deleteTask(name, id, mode);
        for (const ulid of tasks) hzl.getCacheDb().prepare("UPDATE tasks_current SET metadata = json_remove(metadata, '$.flowboard.deleted') WHERE task_id = ?").run(ulid);
      };
      if (alone) {
        remove(alone);
        auditDestructive({ action: 'task.hard-delete', project: name, target: alone }, { dir });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
      for (const task of hzl.listTasks(name, { includeArchived: false })) {
        if (task.parentId) continue;
        if (task.id === pauseBefore) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
        remove(task.id, task.subtaskIds.length ? 'all' : undefined);
      }
      fbMeta.deleteProjectMeta(name);
      process.exit(0);
    });`;
  execFileSync(process.execPath, ['-e', script, name, alone || '', pauseBefore || '', path.join(projectsDir, '.audit')], {
    cwd: __dirname, stdio: 'pipe', env: { PATH: process.env.PATH, HOME: tempRoot, HZL_DB_PATH: dbPath, FLOWBOARD_POLICY_LEDGER_DIR: path.join(tempRoot, 'policy'), OPENCLAW_WORKSPACE: tempRoot, FLOWBOARD_PROJECTS_DIR: projectsDir },
  });
}

async function earlierVersion() {
  const kept = path.join(root, 'legacy');
  let ids;
  let before;
  await withIsolatedDashboard(async (server) => {
    const { ok, state } = client(server);
    ids = await fill({ ok });
    before = await state();
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  });
  const deleted = options => ({
    prepare: (paths) => {
      fs.cpSync(kept, paths.tempRoot, { recursive: true });
      legacyDelete(paths, 'alpha', options);
    },
  });
  await withIsolatedDashboard(async (server) => {
    const { restore, state, remove } = client(server);
    await check('deleted by an earlier version: the status comes from the events, also right after a task was deleted by itself', async () => {
      const answer = await restore();
      assert.equal(answer.restoredTaskCount, 13);
      assert.match(answer.warnings.join(), /\b4 tasks stay archived/);
      const after = await state();
      assert.equal(after[ids.released].status, 'archived');
      assert.deepEqual(settled(without(after, ids.released), ids), settled(without(before, ids.released), ids));
    });
    await check('and from then on like any other project', async () => {
      const changed = await state();
      await remove();
      assert.equal((await restore()).restoredTaskCount, 13);
      assert.deepEqual(await state(), changed);
    });
  }, deleted({ alone: ids.released }));
  await withIsolatedDashboard(async (server) => {
    const { restore, state } = client(server);
    await check('nothing is guessed: what was archived before a pause stays archived', async () => {
      await restore();
      const after = await state();
      const kinds = new Set(Object.keys(before).map(id => (after[id].status === before[id].status ? 'as before' : after[id].status)));
      assert.deepEqual([...kinds].sort(), ['archived', 'as before']);
      assert.equal(after[ids.parent].status, 'open');
    });
  }, deleted({ pauseBefore: ids.parent }));
}

async function main() {
  await currentVersion();
  await theProjectItself();
  await stoppedInBetween();
  await noteFromBefore();
  await earlierVersion();
}

main().then(() => {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exitCode = failures.length ? 1 : 0;
}, (error) => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
