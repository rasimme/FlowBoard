'use strict';

/**
 * T-548: if flowboard-cache.db is gone or empty although flowboard.db has a history,
 * FlowBoard does not show an empty board. It refuses to work, says what is missing and
 * how to get it back, and changes no file. A start without a history is as before.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isolatedEnvironment, withIsolatedDashboard } = require('./test-support/server-harness.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-lost-cache-'));
const tasks = '/projects/demo/tasks';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n${e.stack}`); }
}

const databases = dir => fs.readdirSync(dir).filter(name => /^flowboard(-cache)?\.db/.test(name));
const copy = (from, to, wanted = () => true) => {
  fs.mkdirSync(to, { recursive: true });
  for (const name of databases(from).filter(wanted)) fs.copyFileSync(path.join(from, name), path.join(to, name));
  return to;
};
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const isEvents = name => name.startsWith('flowboard.db');

/** A dashboard with the databases of `from`. What it leaves goes to `keep`. */
function start(from, fn, { keep = null } = {}) {
  return withIsolatedDashboard(async (app) => {
    await fn(app);
    if (keep) copy(app.tempRoot, path.join(root, keep));
  }, { prefix: 'flowboard-lost-cache-run-', prepare: ({ tempRoot }) => { if (from) copy(from, tempRoot); } });
}

async function assertLocked({ api, base, tempRoot, readLogs }, state) {
  for (const [method, url, body] of [
    ['GET', '/projects'], ['GET', tasks], ['GET', '/dashboard/snapshot/v1'], ['GET', '/status?agentId=one'], ['GET', '/health'],
    ['POST', '/projects', { name: 'new' }], ['POST', tasks, { title: 'New' }],
    ['PUT', '/status', { project: 'demo', agentId: 'one' }], ['POST', '/workflows/start', { agent: 'one', project: 'demo' }],
  ]) {
    const answer = await api(method, url, body);
    assert.deepEqual([answer.status, answer.body.code], [503, 'CACHE_DATABASE_LOST'], `${method} ${url}`);
    assert.match(answer.body.error, new RegExp(`flowboard-cache\\.db ${state}.*move all files flowboard\\.db\\* and flowboard-cache\\.db\\*.*to another folder.*restore flowboard\\.db and flowboard-cache\\.db together`, 's'));
    assert.ok(!answer.body.error.includes(tempRoot), 'no paths of the server');
  }
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 503);
  assert.match(await page.text(), new RegExp(`FlowBoard is locked.*flowboard-cache\\.db ${state}`, 's'));
  assert.equal((await api('GET', '/info')).status, 200, 'agents still learn what this is');
  const logs = readLogs();
  for (const part of [path.join(tempRoot, 'flowboard-cache.db'), 'projects and their settings', 'bindings', 'queued hook deliveries', 'same backup']) {
    assert.ok(logs.includes(part), `the log says: ${part}`);
  }
}

async function run() {
  const board = path.join(root, 'board');
  let before = null;
  console.log('# The files of a board with tasks');
  await start(null, async ({ api }) => {
    await api('POST', '/projects', { name: 'demo' });
    const { body: { task: parent } } = await api('POST', tasks, { title: 'Parent', status: 'open' });
    await api('POST', tasks, { title: 'Child', parentId: parent.id });
    await api('POST', `${tasks}/${parent.id}-1/claim`, { agent: 'one' });
    before = (await api('GET', tasks)).body.tasks;
    assert.equal(before.length, 2);
  }, { keep: 'board' });

  const onlyEvents = copy(board, path.join(root, 'only-events'), isEvents);
  await check('without flowboard-cache.db every request is refused, no file is made or changed', () => start(onlyEvents, async (app) => {
    await assertLocked(app, 'is missing');
    assert.ok(databases(app.tempRoot).every(isEvents), 'no new cache');
    assert.equal(digest(app.dbPath), digest(path.join(onlyEvents, 'flowboard.db')));
  }, { keep: 'second' }));
  await check('the second start says the same', () => start(path.join(root, 'second'), app => assertLocked(app, 'is missing')));

  // What an earlier version left after such a start.
  await start(null, async () => {}, { keep: 'fresh' });
  const emptied = copy(path.join(root, 'fresh'), copy(board, path.join(root, 'emptied'), isEvents), name => !isEvents(name));
  await check('a cache without tasks beside events of tasks is noticed too, and stays as it is', () => start(emptied, async (app) => {
    await assertLocked(app, 'has no tasks');
    assert.equal(digest(app.cacheDbPath), digest(path.join(emptied, 'flowboard-cache.db')));
  }));
  const zero = copy(board, path.join(root, 'zero'), isEvents);
  fs.writeFileSync(path.join(zero, 'flowboard-cache.db'), '');
  await check('so is a file of no length', () => start(zero, app => assertLocked(app, 'has no tasks')));

  await check('migrate-tasks.js refuses as well', () => {
    const dir = copy(onlyEvents, path.join(root, 'cli'));
    const paths = { workspace: path.join(dir, 'ws'), projectsDir: path.join(dir, 'projects'), dbPath: path.join(dir, 'flowboard.db'), policyDir: dir };
    fs.mkdirSync(path.join(paths.workspace, 'projects', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(paths.workspace, 'projects', 'demo', 'tasks.json'), '{"tasks":[{"id":"T-001","title":"Old"}]}');
    const { status, stderr } = spawnSync(process.execPath, ['migrate-tasks.js', '--execute'], { cwd: __dirname, env: isolatedEnvironment(process.env, paths, 1), encoding: 'utf8' });
    assert.equal(status, 1);
    assert.match(stderr, /flowboard-cache\.db is missing/);
    assert.equal(fs.existsSync(path.join(dir, 'flowboard-cache.db')), false);
  });

  await check('with both files from the backup everything is back', () => start(board, async ({ api }) => {
    assert.deepEqual((await api('GET', tasks)).body.tasks, before);
  }));

  await check('the way back that is described leaves nothing of the lost board in the restored one', async () => {
    const backup = copy(board, path.join(root, 'backup'));
    for (const name of ['flowboard.db', 'flowboard-cache.db']) { // as hzl-maintenance.mjs makes it: without a -wal
      const db = new DatabaseSync(path.join(backup, name));
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
    }
    assert.deepEqual(databases(backup).filter(name => !name.endsWith('-shm')), ['flowboard-cache.db', 'flowboard.db']);
    await start(backup, async ({ api }) => { for (const title of ['Later', 'Last']) await api('POST', tasks, { title }); }, { keep: 'later' });
    const place = copy(path.join(root, 'later'), path.join(root, 'place'), isEvents);
    assert.ok(fs.statSync(path.join(place, 'flowboard.db-wal')).size > 0, 'the lost board left a -wal');
    await start(place, app => assertLocked(app, 'is missing'));
    for (const name of databases(place)) fs.renameSync(path.join(place, name), path.join(root, `aside-${name}`));
    copy(backup, place);
    await start(place, async ({ api }) => {
      assert.deepEqual((await api('GET', tasks)).body.tasks, before);
      assert.equal((await api('POST', tasks, { title: 'New' })).body.task.id, 'T-002');
    }, { keep: 'restored' });
    const db = new DatabaseSync(path.join(root, 'restored', 'flowboard.db'));
    const titles = db.prepare("SELECT json_extract(data, '$.title') AS title FROM events WHERE type = 'task_created' ORDER BY id").all().map(({ title }) => title);
    db.close();
    assert.deepEqual(titles, ['Parent', 'Child', 'New']);
  });

  console.log('# Nothing is lost');
  await check('the first start works, and the one after it', async () => {
    await start(null, async ({ api }) => assert.deepEqual((await api('GET', '/projects')).body.projects, []), { keep: 'first' });
    await start(path.join(root, 'first'), async ({ api }) => assert.equal((await api('POST', '/projects', { name: 'demo' })).status < 300, true));
  });
  await check('a new board whose cache is missing before anything was made starts', () =>
    start(copy(path.join(root, 'first'), path.join(root, 'first-events'), isEvents), async ({ api }) => assert.equal((await api('GET', '/projects')).status, 200)));
  await check('a board starts whose very first task was interrupted by a crash', async () => {
    // Its event is written, and the cache knows the project but not the task yet.
    const crashed = path.join(root, 'crashed');
    await start(null, async ({ api }) => {
      await api('POST', '/projects', { name: 'demo' });
      await api('POST', tasks, { title: 'First' });
    }, { keep: 'crashed' });
    const db = new DatabaseSync(path.join(crashed, 'flowboard-cache.db'));
    db.exec('DELETE FROM tasks_current');
    db.close();
    await start(crashed, async ({ api }) => assert.equal((await api('GET', tasks)).status, 200));
  });
  await check('a board whose tasks are all deleted for good starts', async () => {
    await start(null, async ({ api }) => {
      await api('POST', '/projects', { name: 'demo' });
      const { body: { task } } = await api('POST', tasks, { title: 'Only one' });
      await api('PUT', `${tasks}/${task.id}`, { trashedAt: new Date().toISOString() });
      assert.deepEqual((await api('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' })).body.removed, [task.id]);
    }, { keep: 'no-tasks' });
    await start(path.join(root, 'no-tasks'), async ({ api }) => assert.deepEqual((await api('GET', tasks)).body.tasks, []));
  });
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
