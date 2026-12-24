'use strict';

// T-545 — a move does not create duplicate task ids, and duplicates that exist
// never stop the start or hide a task.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Database = require('libsql');
const { spawn } = require('node:child_process');
const { isolatedEnvironment, reservePort, ROOT } = require('./test-support/server-harness.js');

let pass = 0;
const failures = [];

function ok(condition, message) {
  if (condition) {
    pass++;
    console.log(`  ok - ${message}`);
  } else {
    failures.push(message);
    console.log(`  not ok - ${message}`);
  }
}

const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

/** An isolated dashboard that can be stopped, edited on disk and started again. */
async function withDashboard(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-duplicate-ids-'));
  const paths = {
    workspace: path.join(root, 'workspace'),
    projectsDir: path.join(root, 'projects'),
    dbPath: path.join(root, 'flowboard.db'),
    policyDir: path.join(root, 'policy'),
  };
  for (const dir of [path.join(paths.workspace, 'projects'), paths.projectsDir, paths.policyDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const cacheDbPath = path.join(root, 'flowboard-cache.db');
  const faultFile = path.join(root, 'armed');
  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  let child = null;
  let exited = null;
  let logs = '';
  const running = () => child && child.exitCode === null && child.signalCode === null;

  const stop = async () => {
    if (!running()) return;
    const force = setTimeout(() => child.kill('SIGKILL'), 2000);
    child.kill('SIGTERM');
    await exited;
    clearTimeout(force);
  };
  const start = async () => {
    logs = '';
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: isolatedEnvironment(process.env, paths, port, {
        NODE_OPTIONS: `--import ${preload}`,
        FLOWBOARD_TEST_FAULT_FILE: faultFile,
      }),
    });
    exited = new Promise(resolve => child.once('close', (code, signal) => resolve(signal || code)));
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(300) })).ok) return;
      } catch { /* not up yet */ }
      if (!running()) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`isolated dashboard did not become ready: ${logs.split('\n').find(l => /failed|Error/.test(l)) || logs.slice(-400)}`);
  };

  const api = async (method, requestPath, body) => {
    const response = await fetch(`${base}/api${requestPath}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };

  const query = (file, fnDb, options) => {
    const db = new Database(file, options);
    try { return fnDb(db); } finally { db.close(); }
  };
  // What the database holds, independent of the ids the API shows.
  const stored = project => query(cacheDbPath, db => db.prepare(
    'SELECT task_id, title, status, parent_id, metadata FROM tasks_current WHERE project = ? ORDER BY task_id'
  ).all(project), { readonly: true }).map(row => ({ ...row, ...JSON.parse(row.metadata).flowboard }));
  const eventCount = () => query(paths.dbPath, db => db.prepare('SELECT COUNT(*) AS n FROM events').get().n);
  const snapshot = (...projects) => JSON.stringify([eventCount(), projects.map(p => stored(p).map(t => [t.task_id, t.metadata, t.parent_id]))]);

  const helpers = {
    ...paths,
    api,
    stored,
    snapshot,
    logs: () => logs,
    /** Put a stored id on a task, as data written by an earlier version has it. */
    setStored(project, title, changes) {
      query(cacheDbPath, db => {
        for (const [key, value] of Object.entries(changes)) {
          db.prepare(`UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.${key}', ?) WHERE project = ? AND title = ?`)
            .run(value, project, title);
        }
      });
    },
    async restart(whileDown) {
      await stop();
      const result = whileDown?.();
      await start();
      return result;
    },
    async crashDuring(fault, request) {
      fs.writeFileSync(faultFile, fault);
      await request().catch(() => null);
      let timer;
      const how = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve('alive'), 5000); })]);
      clearTimeout(timer);
      return how === 'SIGKILL';
    },
    async projects(...names) {
      for (const name of names) {
        const r = await api('POST', '/projects', { name });
        if (r.status >= 300) throw new Error(`create project ${name}: ${r.status}`);
      }
    },
    async create(project, body) {
      const r = await api('POST', `/projects/${project}/tasks`, body);
      if (!r.body?.task) throw new Error(`create task in ${project}: ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.task;
    },
    async get(project, id) { return (await api('GET', `/projects/${project}/tasks/${id}`)).body?.task; },
    async list(project) { return (await api('GET', `/projects/${project}/tasks?includeArchived=true`)).body.tasks; },
    move: (project, id, toProject) => api('POST', `/projects/${project}/tasks/${id}/move`, { toProject }),
    remove: (project, id) => api('DELETE', `/projects/${project}/tasks/${id}`),
  };

  try {
    await start();
    await fn(helpers);
  } finally {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const unique = values => new Set(values).size === values.length;
const byTitle = (tasks, title) => tasks.find(t => t.title === title);
const reported = (logs, project, id) => logs.split('\n').some(line =>
  line.includes('DUPLICATE') && line.includes(`"${project}"`) && line.includes(` ${id} `));

// Every stored task is listed once, under an id of its own, and every subtask
// names a parent that is listed too.
async function allFindable(d, project) {
  const tasks = await d.list(project);
  const ids = tasks.map(t => t.id);
  const single = await Promise.all(tasks.map(t => d.get(project, t.id)));
  return tasks.length === d.stored(project).length && unique(ids)
    && tasks.every(t => !t.parentId || ids.includes(t.parentId))
    && single.every((t, i) => t?.title === tasks[i].title);
}

async function moveRenumbersEverything(d) {
  console.log('# (1) a move gives deleted and archived subtasks ids of their own');
  await d.projects('src', 'dst');
  const resident = await d.create('dst', { title: 'Resident' });
  await d.create('dst', { title: 'Resident sub', parentId: resident.id });
  const main = await d.create('src', { title: 'Main' });
  const gone = await d.create('src', { title: 'Deleted sub', parentId: main.id });
  await d.create('src', { title: 'Live sub', parentId: main.id });
  await d.remove('src', gone.id);

  // No restart in between: the deleted subtask is only known to the database.
  const r = await d.move('src', main.id, 'dst');
  const moved = r.body?.task?.id;
  const after = d.stored('dst');
  const deleted = byTitle(after, 'Deleted sub');
  ok(r.status === 200 && d.stored('src').length === 0, `the task and all its subtasks move (status ${r.status})`);
  ok(unique(after.map(t => t.id)), `ids in the target are unique (${after.map(t => t.id).sort().join(' ')})`);
  ok(deleted?.id.startsWith(`${moved}-`) && deleted.parentId === moved,
    'the deleted subtask gets a new id under the moved task');
  ok(deleted?.status === 'archived' && !byTitle((await d.api('GET', '/projects/dst/tasks')).body.tasks, 'Deleted sub'),
    'and stays deleted');
  const next = await d.create('dst', { title: 'Added later', parentId: moved });
  ok(unique(d.stored('dst').map(t => t.id)) && next.id !== deleted?.id, 'a later subtask does not reuse its id');

  await d.restart();
  ok(!d.logs().includes('DUPLICATE') && await allFindable(d, 'dst'), 'after a restart every task is listed, no duplicate is reported');

  // Archived together with their parent, then moved.
  await d.projects('arc-src', 'arc-dst');
  const old = await d.create('arc-src', { title: 'Old' });
  const child = await d.create('arc-src', { title: 'Old sub', parentId: old.id });
  for (const status of ['review', 'done']) await d.api('PUT', `/projects/arc-src/tasks/${child.id}`, { status, adminOverride: true, reason: 'test' });
  await d.api('PUT', `/projects/arc-src/tasks/${old.id}`, { status: 'archived', adminOverride: true, reason: 'test' });
  await d.create('arc-dst', { title: 'Other' });
  const archived = (await d.move('arc-src', old.id, 'arc-dst')).body?.task?.id;
  const sub = byTitle(d.stored('arc-dst'), 'Old sub');
  ok(sub?.status === 'archived' && sub.id === `${archived}-1` && d.stored('arc-src').length === 0,
    'an archived subtask moves with a new id');

  // A subtask id that already exists in the target, left there without a parent.
  await d.projects('stray-src', 'stray-dst');
  await d.create('stray-dst', { title: 'First' });
  await d.create('stray-dst', { title: 'Stray' });
  await d.restart(() => d.setStored('stray-dst', 'Stray', { id: 'T-002-1' }));
  const parent = await d.create('stray-src', { title: 'Parent' });
  await d.create('stray-src', { title: 'Sub', parentId: parent.id });
  await d.move('stray-src', parent.id, 'stray-dst');
  ok(unique(d.stored('stray-dst').map(t => t.id)), 'a subtask id the target already uses is skipped');
}

async function startsWithDuplicates(d) {
  console.log('# (2) existing duplicates are reported, listed and do not stop the start');
  await d.projects('both', 'live', 'mixed', 'family', 'away', 'out', 'nest');

  const a = await d.create('both', { title: 'Archived A' });
  const b = await d.create('both', { title: 'Archived B' });
  await d.remove('both', a.id);
  await d.remove('both', b.id);

  const resident = await d.create('live', { title: 'Resident', spec: 'resident spec' });
  await d.create('live', { title: 'Second' });
  await d.create('live', { title: 'Third' });

  const dead = await d.create('mixed', { title: 'Dead' });
  await d.create('mixed', { title: 'Alive' });
  await d.remove('mixed', dead.id);

  const p1 = await d.create('family', { title: 'P1' });
  await d.create('family', { title: 'S1', parentId: p1.id });
  const p2 = await d.create('family', { title: 'P2' });
  await d.create('family', { title: 'S2', parentId: p2.id });

  await d.create('away', { title: 'Stays first', spec: 'first' });
  await d.create('away', { title: 'Stays second' });

  await d.create('nest', { title: 'Keeps' });
  await d.create('nest', { title: 'Nested' });

  const all = ['both', 'live', 'mixed', 'family', 'away', 'nest'];
  const before = await d.restart(() => {
    d.setStored('both', 'Archived B', { id: a.id });
    d.setStored('live', 'Second', { id: resident.id });
    d.setStored('live', 'Third', { id: resident.id });
    d.setStored('mixed', 'Alive', { id: dead.id });
    d.setStored('family', 'P2', { id: p1.id });
    d.setStored('family', 'S2', { id: `${p1.id}-1`, parentId: p1.id });
    d.setStored('away', 'Stays second', { id: 'T-001' });
    d.setStored('nest', 'Nested', { id: 'T-001' });
    return d.snapshot(...all);
  });
  ok(true, 'the dashboard starts with duplicates, archived ones included');
  ok(d.snapshot(...all) === before, 'the start rewrites no stored data');
  ok(all.every(project => reported(d.logs(), project, 'T-001')) && reported(d.logs(), 'family', 'T-001-1'),
    'every duplicate is reported with project and id');
  for (const project of all) ok(await allFindable(d, project), `${project}: every task is listed under an id of its own`);

  const live = await d.list('live');
  ok(byTitle(live, 'Resident')?.id === 'T-001' && (await d.get('live', 'T-001')).specFile === resident.specFile
    && live.filter(t => t.specFile).length === 1, 'the first task keeps the id and its spec');
  ok(byTitle(await d.list('mixed'), 'Alive')?.id === 'T-001', 'an active task keeps the id over a deleted one');
  const family = await d.list('family');
  ok(byTitle(family, 'S1')?.parentId === byTitle(family, 'P1')?.id && byTitle(family, 'S2')?.parentId === byTitle(family, 'P2')?.id
    && byTitle(family, 'P1')?.subtaskIds.join() === byTitle(family, 'S1')?.id
    && byTitle(family, 'P2')?.subtaskIds.join() === byTitle(family, 'S2')?.id,
    'each subtask stays under its own parent');

  console.log('# (2b) a task listed as a duplicate can be worked on');
  const second = byTitle(live, 'Second').id;
  const third = byTitle(live, 'Third').id;
  let r = await d.api('PUT', `/projects/live/tasks/${second}`, { priority: 'high' });
  ok(r.status === 200 && r.body.task.id === second && byTitle(d.stored('live'), 'Second').id === 'T-001',
    'it can be edited and the stored id is not replaced by the listed one');

  const refused = async (label, request) => {
    const kept = d.snapshot('live');
    const files = fs.readdirSync(path.join(d.projectsDir, 'live', 'specs')).join();
    const res = await request();
    ok(res.status === 409 && res.body?.code === 'DUPLICATE_TASK_ID' && d.snapshot('live') === kept
      && fs.readdirSync(path.join(d.projectsDir, 'live', 'specs')).join() === files,
      `${label} is refused and changes nothing (status ${res.status})`);
  };
  const other = await d.create('live', { title: 'Unrelated' });
  await refused('a subtask under it', () => d.api('POST', '/projects/live/tasks', { title: 'x', parentId: second }));
  await refused('re-parenting under it', () => d.api('POST', `/projects/live/tasks/${other.id}/parent`, { parentId: second }));
  await refused('linking a spec to it', () => d.api('PUT', `/projects/live/tasks/${second}`, { specFile: resident.specFile, priority: 'low' }));
  await refused('a new spec for it', () => d.api('POST', `/projects/live/specs/${second}`, {}));

  const statuses = [];
  for (const [action, body] of [['claim', {}], ['checkpoint', { message: 'working' }], ['complete', {}]]) {
    r = await d.api('POST', `/projects/live/tasks/${second}/${action}`, { agent: 'tester', ...body });
    statuses.push(r.status);
  }
  ok(statuses.every(s => s === 200) && (await d.get('live', second)).status === 'review'
    && byTitle(d.stored('live'), 'Second').status === 'review' && byTitle(d.stored('live'), 'Resident').status !== 'review',
    `it can be claimed and completed without touching the first task (${statuses.join(' ')})`);

  r = await d.api('GET', '/projects/live/export');
  ok(r.status === 200, `the project can still be exported (status ${r.status})`);

  await d.remove('live', third);
  ok(fs.existsSync(path.join(d.projectsDir, 'live', resident.specFile))
    && (await d.get('live', 'T-001')).specFile === resident.specFile, 'deleting it leaves the first task and its spec alone');

  r = await d.move('live', second, 'out');
  ok(r.status === 200 && r.body.task.id === 'T-001' && !r.body.task.specFile && byTitle(d.stored('out'), 'Second')?.id === 'T-001',
    'moving it gives it an ordinary id');

  const nested = byTitle(await d.list('nest'), 'Nested').id;
  r = await d.api('POST', `/projects/nest/tasks/${nested}/parent`, { parentId: 'T-001' });
  ok(r.status === 200 && r.body.task.id === 'T-001-1' && byTitle(d.stored('nest'), 'Nested').id === 'T-001-1'
    && byTitle(d.stored('nest'), 'Keeps').id === 'T-001', 're-parenting it gives it an ordinary id');

  // The first task leaves; the id is still taken by the one that stays.
  await d.move('away', 'T-001', 'out');
  const fresh = await d.create('away', { title: 'Fresh' });
  ok(fresh.id !== 'T-001', 'a new task does not get a duplicated id');

  await d.restart();
  ok(!reported(d.logs(), 'away', 'T-001') && byTitle(await d.list('away'), 'Stays second')?.id === 'T-001',
    'once only one task has the id, it is listed under it again');

  // A deleted duplicate subtask moves along; its stored id belongs to another task.
  const holder = byTitle(await d.list('family'), 'S1');
  await d.api('POST', `/projects/family/specs/${holder.id}`, { content: 'holder spec' });
  const spec = (await d.get('family', holder.id)).specFile;
  const list = await d.list('family');
  await d.remove('family', byTitle(list, 'S2').id);
  await d.move('family', byTitle(list, 'P2').id, 'out');
  const kept = await d.get('family', holder.id);
  ok(kept?.title === 'S1' && kept.specFile === spec && fs.existsSync(path.join(d.projectsDir, 'family', spec)),
    'moving the parent of a deleted duplicate leaves the task with that id and its spec in place');
  ok(unique(d.stored('out').map(t => t.id)) && d.stored('family').length === 2, 'and the deleted one gets an id of its own');
}

async function survivesHardCrash(d, fault, label) {
  console.log(`# (3) hard crash in the middle of a move: ${label}`);
  const name = fault.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const src = `${name}-src`;
  const dst = `${name}-dst`;
  await d.projects(src, dst);
  // The moved tasks are older than the resident ones: age alone must not decide.
  const main = await d.create(src, { title: 'Moved', spec: 'moved spec' });
  await d.create(src, { title: 'Moved sub 1', parentId: main.id });
  await d.create(src, { title: 'Moved sub 2', parentId: main.id });
  const resident = await d.create(dst, { title: 'Resident', spec: 'resident spec' });
  await d.create(dst, { title: 'Resident sub', parentId: resident.id });

  ok(await d.crashDuring(fault, () => d.move(src, main.id, dst)), 'the process is killed mid-move');
  const before = d.snapshot(src, dst);
  await d.restart();
  ok(d.snapshot(src, dst) === before, 'the start rewrites no stored data');
  ok(await allFindable(d, src) && await allFindable(d, dst) && d.stored(src).length + d.stored(dst).length === 5,
    'every task is listed');
  const tasks = await d.list(dst);
  const moved = byTitle(tasks, 'Moved');
  ok(byTitle(tasks, 'Resident')?.id === resident.id && byTitle(tasks, 'Resident sub')?.id === `${resident.id}-1`
    && (await d.get(dst, resident.id)).specFile === resident.specFile, 'the resident tasks keep ids and spec');
  ok(moved && ['Moved sub 1', 'Moved sub 2'].every(title => byTitle(tasks, title)?.parentId === moved.id),
    'the moved subtasks are listed under the moved task');
}

(async () => {
  console.log('# Duplicate task ids (T-545)');
  const scenarios = [
    moveRenumbersEverything,
    startsWithDuplicates,
    d => survivesHardCrash(d, 'crash:moveWithSubtasks', 'before any new id'),
    d => survivesHardCrash(d, 'crash:metadata:2', 'after the main task has its new id'),
  ];
  for (const scenario of scenarios) {
    try {
      await withDashboard(scenario);
    } catch (err) {
      failures.push(err.message);
      console.log(`  not ok - ${err.stack || err.message}`);
    }
  }
  if (failures.length === 0) {
    console.log(`\n✅ All ${pass} checks passed`);
  } else {
    console.log(`\n❌ ${failures.length} failed, ${pass} passed`);
    failures.forEach(f => console.log(`  - ${f}`));
  }
  process.exit(failures.length ? 1 : 0);
})();
