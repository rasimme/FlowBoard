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
  const scanFile = path.join(root, 'scans');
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
        FLOWBOARD_TEST_SCAN_TRACE: scanFile,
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
    base,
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
    /** Rows as no API call writes them, for data damaged elsewhere. */
    sql: (statement, ...values) => query(cacheDbPath, db => db.prepare(statement).run(...values)),
    async restart(whileDown) {
      await stop();
      const result = whileDown?.();
      await start();
      return result;
    },
    /** The next call that reaches this point fails; see the fault preload. */
    arm: fault => fs.writeFileSync(faultFile, fault),
    spec: (project, rel) => fs.existsSync(path.join(paths.projectsDir, project, rel)),
    links(project) {
      // The service reads the index from the workspace; the harness keeps that apart.
      try {
        return JSON.parse(fs.readFileSync(path.join(paths.workspace, 'projects', project, 'specs', '_index.json'), 'utf8'));
      } catch { return {}; }
    },
    async comments(project, id) { return JSON.stringify((await api('GET', `/projects/${project}/tasks/${id}/comments`)).body); },
    archive: (project, id) => api('PUT', `/projects/${project}/tasks/${id}`, { status: 'archived', adminOverride: true, reason: 'test' }),
    trash: (project, id) => api('PUT', `/projects/${project}/tasks/${id}`, { trashedAt: new Date().toISOString() }),
    emptyTrash: project => api('DELETE', `/projects/${project}/tasks/trash`, { confirmation: 'empty-trash' }),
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
    /** Sends a request and counts the queries that read through the tasks table. */
    async counted(request) {
      fs.writeFileSync(scanFile, '');
      const r = await request();
      return { r, scans: fs.readFileSync(scanFile, 'utf8').split('\n').filter(Boolean).length };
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
  const listed = (await d.list('dst')).map(t => t.title);
  ok(!d.logs().includes('DUPLICATE') && !listed.includes('Deleted sub') && listed.length === d.stored('dst').length - 1,
    'after a restart every other task is listed, no duplicate is reported');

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

async function storedIdsAreReadOnce(d) {
  console.log('# (6) shared ids are asked for once, however many tasks an operation takes');
  await d.projects('few', 'many', 'sink');
  const run = async (project, count) => {
    for (let i = 0; i < count; i++) {
      const gone = await d.create(project, { title: `Gone ${i}`, ...(i % 2 ? { spec: 'x' } : {}) });
      await d.trash(project, gone.id);
    }
    const emptied = await d.counted(() => d.emptyTrash(project));
    const family = async title => {
      const main = await d.create(project, { title, spec: 'main' });
      for (let i = 0; i < count; i++) await d.create(project, { title: `${title} ${i}`, parentId: main.id, spec: 'sub' });
      return main;
    };
    const mover = await family('Mover');
    const moved = await d.counted(() => d.move(project, mover.id, 'sink'));
    const doomed = await family('Doomed');
    const cascade = await d.counted(() => d.api('DELETE', `/projects/${project}/tasks/${doomed.id}?mode=all`, { confirmation: 'delete-task-cascade' }));
    return { emptied, moved, cascade };
  };
  const few = await run('few', 2);
  const many = await run('many', 8);
  for (const [name, label] of [['emptied', 'emptying the trash'], ['moved', 'moving'], ['cascade', 'deleting with subtasks']]) {
    ok(few[name].r.status === 200 && many[name].r.status === 200 && few[name].scans > 0 && many[name].scans === few[name].scans,
      `${label} reads through the tasks as often for 8 as for 2 (${few[name].scans} and ${many[name].scans})`);
  }
}

// Is the spec of an assignment marked as possibly another task's, and does the
// text say so where it stands?
const flagged = spec => spec?.mayBelongToAnotherTask === true && spec.content.startsWith('[FlowBoard: this spec may belong to another task');

async function assignmentsSayWhenASpecIsInDoubt(d) {
  console.log('# (7) claim, start and handoff say at the spec when it may be another task\'s');
  const told = await twins(d, 'told');
  const clean = await twins(d, 'clean');
  const left = await twins(d, 'left');
  const kin = await twins(d, 'kin');
  const sub = await d.create('kin', { title: 'Sub', parentId: kin.id, spec: 'own spec' });
  await d.projects('sink');
  await d.restart(() => {
    share(d, 'told', told);
    share(d, 'left', left);
    share(d, 'kin', kin);
  });
  // The task with the spec leaves; the other one shows its spec.
  await d.archive('told', told.id);
  await d.move('left', left.id, 'sink');
  await d.restart();

  const claim = async (project, id) => (await d.api('POST', `/projects/${project}/tasks/${id}/claim`, { agent: `agent-${project}` })).body?.assignment;
  const start = async project => (await d.api('POST', '/workflows/start', { agent: `agent-${project}`, project })).body?.assignment;
  const handoff = async (project, id) => (await d.api('GET', `/projects/${project}/tasks/${id}/handoff?format=json`)).body;
  const markdown = async (project, id) => (await fetch(`${d.base}/api/projects/${project}/tasks/${id}/handoff`)).text();

  const id = await listed(d, 'told', 'Second');
  const claimed = await claim('told', id);
  ok(id === told.id && flagged(claimed?.spec) && claimed.spec.content.endsWith('told spec'), 'claim says it above the spec text');
  const started = await start('told');
  ok(started?.id === id && flagged(started.spec), 'start says it too');
  const json = await handoff('told', id);
  ok(flagged(json.assignment?.spec) && json.spec === json.assignment.spec.content, 'the handoff says it in both spec fields');
  ok((await markdown('told', id)).includes(json.assignment?.spec?.content || '<missing>'), 'and in the markdown package');

  ok(flagged((await handoff('left', await listed(d, 'left', 'Second'))).assignment?.spec),
    'a task that is alone with a formerly shared id is told as well');

  const child = await claim('kin', sub.id);
  ok(flagged(child?.parent?.spec) && child.spec.content === 'own spec' && !('mayBelongToAnotherTask' in child.spec),
    'a subtask is told about its parent\'s spec, not about its own');

  const plain = await claim('clean', clean.id);
  ok(plain?.spec?.content === 'clean spec' && !('mayBelongToAnotherTask' in plain.spec),
    'without a shared id the spec is delivered as it is');

  // Once one task is left, linking the spec again settles whose it is.
  const alone = await listed(d, 'left', 'Second');
  await d.api('PUT', `/projects/left/tasks/${alone}`, { specFile: left.specFile });
  const settled = (await handoff('left', alone)).assignment?.spec;
  ok(settled?.content === 'left spec' && !('mayBelongToAnotherTask' in settled), 'linking the spec again removes the note');
}

// Two tasks of a project with one stored id: the first one has the spec.
async function twins(d, project) {
  await d.projects(project);
  const first = await d.create(project, { title: 'First', spec: `${project} spec` });
  await d.create(project, { title: 'Second' });
  return first;
}
const share = (d, project, first) => d.setStored(project, 'Second', { id: first.id });
const listed = async (d, project, title) => byTitle(await d.list(project), title)?.id;

async function sharedIdsKeepSpecs(d) {
  console.log('# (4) while an id is shared, delete and move leave spec files and links alone');
  const names = ['arch', 'archmove', 'bin', 'emptied', 'undone', 'gone', 'under', 'confirm', 'now', 'mark'];
  const first = {};
  for (const name of names) first[name] = await twins(d, name);
  await d.projects('sink', 'casc');

  // A subtask id shared with a task outside the family that is deleted.
  const parent = await d.create('casc', { title: 'Parent', spec: 'parent spec' });
  const sub = await d.create('casc', { title: 'Sub', parentId: parent.id, spec: 'sub spec' });
  await d.create('casc', { title: 'Elsewhere' });

  await d.restart(() => {
    for (const name of names) share(d, name, first[name]);
    d.setStored('casc', 'Elsewhere', { id: sub.id });
  });
  const kept = name => d.spec(name, first[name].specFile) && d.links(name)[first[name].id] === first[name].specFile;

  // Status changes, then a restart: the second task now holds the plain id.
  await d.archive('arch', first.arch.id);
  await d.archive('archmove', first.archmove.id);
  await d.trash('bin', first.bin.id);
  await d.trash('emptied', first.emptied.id);
  const dupBefore = await listed(d, 'undone', 'Second');
  d.arm('moveWithSubtasks');
  let r = await d.move('undone', first.undone.id, 'sink');
  ok(r.status >= 400, `a move is taken back (status ${r.status})`);
  await d.restart();
  ok(await listed(d, 'undone', 'First') === first.undone.id && await listed(d, 'undone', 'Second') === dupBefore,
    'a move that was taken back does not swap the ids');

  r = await d.remove('arch', await listed(d, 'arch', 'Second'));
  ok(r.status === 200 && kept('arch') && r.body.keptSpecs?.join() === first.arch.specFile,
    'archived, restart, delete: file and link stay and the answer names them');

  const second = await listed(d, 'archmove', 'Second');
  r = await d.move('archmove', second, 'sink');
  ok(r.status === 200 && kept('archmove') && !r.body.task.specFile
    && (await d.comments('sink', r.body.task.id)).includes(first.archmove.specFile),
  'archived, restart, move: the spec stays behind and the comment says so');

  r = await d.remove('bin', await listed(d, 'bin', 'Second'));
  ok(r.status === 200 && kept('bin'), 'in the trash, restart, delete: file and link stay');

  r = await d.emptyTrash('emptied');
  ok(r.status === 200 && kept('emptied'), 'emptying the trash keeps the link of a shared id');
  await d.restart();
  await d.remove('emptied', await listed(d, 'emptied', 'Second'));
  ok(kept('emptied'), 'and the task that stayed does not take the file with it later');

  await d.remove('undone', await listed(d, 'undone', 'Second'));
  ok(kept('undone'), 'move taken back, restart, delete: file and link stay');

  // The task with the spec leaves while the id is shared.
  r = await d.move('gone', first.gone.id, 'sink');
  ok(r.status === 200 && kept('gone') && !r.body.task.specFile, 'moving the first task leaves file and link');
  await d.restart();
  await d.remove('gone', await listed(d, 'gone', 'Second'));
  ok(kept('gone'), 'the task left behind, alone with the id now, does not delete that file');

  const target = await d.create('under', { title: 'Target' });
  r = await d.api('POST', `/projects/under/tasks/${first.under.id}/parent`, { parentId: target.id });
  ok(r.status === 200 && kept('under') && !r.body.task.specFile, 're-parenting leaves the link of a shared id where it is');

  r = await d.api('DELETE', `/projects/casc/tasks/${parent.id}?mode=all`, { confirmation: 'delete-task-cascade' });
  ok(r.status === 200 && d.spec('casc', sub.specFile) && d.links('casc')[sub.id] === sub.specFile
    && !d.spec('casc', parent.specFile), 'cascade delete: only the spec under the shared id stays');

  // No restart between trashing and emptying: the link is decided while all
  // holders still exist.
  await d.trash('now', first.now.id);
  r = await d.emptyTrash('now');
  ok(r.status === 200 && kept('now') && r.body.keptSpecs?.join() === first.now.specFile,
    'emptying the trash right away keeps the link of a shared id');
  await d.restart();
  await d.remove('now', await listed(d, 'now', 'Second'));
  ok(kept('now'), 'and the task that stayed does not delete that file');

  // Re-parenting one holder leaves the other alone with the id: it is marked.
  const above = await d.create('mark', { title: 'Above' });
  r = await d.api('POST', `/projects/mark/tasks/${first.mark.id}/parent`, { parentId: above.id });
  ok(r.status === 200 && byTitle(d.stored('mark'), 'Second').sharedId === first.mark.id,
    're-parenting marks the task that stays with the id');
  await d.restart();
  await d.remove('mark', await listed(d, 'mark', 'Second'));
  ok(kept('mark'), 'so it does not delete the spec of the re-parented task later');

  // Once one task is left, linking its spec again settles whose it is.
  await d.move('confirm', await listed(d, 'confirm', 'Second'), 'sink');
  r = await d.api('PUT', `/projects/confirm/tasks/${first.confirm.id}`, { specFile: first.confirm.specFile });
  await d.remove('confirm', first.confirm.id);
  ok(r.status === 200 && !d.spec('confirm', first.confirm.specFile), 'after linking it again the spec is deleted with its task');
}

async function sharedIdsAndSpecRoutes(d) {
  console.log('# (4b) a shared id also holds back the spec update, and a damaged index stops emptying the trash');
  const first = { edit: await twins(d, 'edit'), damaged: await twins(d, 'damaged') };
  await d.projects('sink');
  await d.restart(() => { for (const name of Object.keys(first)) share(d, name, first[name]); });

  // After a status change and a restart the second task holds the plain id and shows the first one's spec.
  await d.archive('edit', first.edit.id);
  await d.restart();
  const id = await listed(d, 'edit', 'Second');
  const { specFile } = first.edit;
  const read = async () => (await d.api('GET', `/projects/edit/files/${specFile}`)).body;
  const before = await read();
  const update = (taskId, version) => d.api('PUT', `/projects/edit/specs/${taskId}`, { content: 'rewritten', expectedVersion: version });
  let r = await update(id, before.version);
  ok(id === first.edit.id && r.status === 409 && r.body.code === 'SPEC_NOT_OWN' && (await read()).content === before.content,
    `a spec that may belong to another task is not rewritten (status ${r.status})`);
  ok(/share/.test(r.body.error) && r.body.error.includes('expectedVersion'), 'the answer says why and names the way that remains');

  // The other task leaves, the link is confirmed: now it is this task's own spec.
  await d.move('edit', await listed(d, 'edit', 'First'), 'sink');
  await d.api('PUT', `/projects/edit/tasks/${id}`, { specFile });
  r = await update(id, (await read()).version);
  ok(r.status === 200 && (await read()).content === 'rewritten', `once that is settled the update works (status ${r.status})`);

  // An unreadable index: nothing is removed and no mark is written. After the repair the shared link stays.
  await d.trash('damaged', first.damaged.id);
  const indexFile = path.join(d.workspace, 'projects', 'damaged', 'specs', '_index.json');
  const index = fs.readFileSync(indexFile, 'utf8');
  fs.writeFileSync(indexFile, '{ damaged');
  const untouched = d.snapshot('damaged');
  r = await d.emptyTrash('damaged');
  ok(r.status === 409 && r.body.code === 'SPEC_INDEX_UNREADABLE' && d.snapshot('damaged') === untouched,
    `an unreadable index stops emptying the trash before anything changes (status ${r.status})`);
  fs.writeFileSync(indexFile, index);
  r = await d.emptyTrash('damaged');
  ok(r.status === 200 && d.spec('damaged', first.damaged.specFile) && d.links('damaged')[first.damaged.id] === first.damaged.specFile
    && r.body.keptSpecs?.join() === first.damaged.specFile, 'after the repair the link of the shared id still stays');
}

async function confirmedByHand(d) {
  console.log('# (4d) linking the spec again settles whose it is, also while the id is shared (T-549)');
  const names = ['active', 'stored', 'trashed', 'removed', 'later', 'taken', 'unlinked', 'foreign', 'freed'];
  const first = {};
  for (const name of names) first[name] = await twins(d, name);
  await d.projects('plain', 'sink');
  const plain = await d.create('plain', { title: 'Alone', spec: 'plain spec' });
  await d.restart(() => { for (const name of names) share(d, name, first[name]); });
  const link = (name, id = first[name].id, specFile = first[name].specFile) => d.api('PUT', `/projects/${name}/tasks/${id}`, { specFile });
  const spec = async (name, id = first[name].id) => (await d.api('GET', `/projects/${name}/tasks/${id}/handoff?format=json`)).body.assignment.spec;
  const update = async (name) => {
    const { version } = (await d.api('GET', `/projects/${name}/files/${first[name].specFile}`)).body;
    return (await d.api('PUT', `/projects/${name}/specs/${first[name].id}`, { content: 'rewritten', expectedVersion: version })).status;
  };
  const there = name => d.spec(name, first[name].specFile) && d.links(name)[first[name].id] === first[name].specFile;

  // The other task is active, archived, in the trash or deleted.
  const other = async name => listed(d, name, 'Second');
  await d.archive('stored', await other('stored'));
  await d.trash('trashed', await other('trashed'));
  await d.remove('removed', await other('removed'));
  for (const name of ['active', 'stored', 'trashed', 'removed']) {
    ok(flagged(await spec(name)) && await update(name) === 409, `${name}: before, the spec is in doubt and cannot be changed`);
    const { status } = await link(name);
    ok(status === 200 && !flagged(await spec(name)) && await update(name) === 200, 'linked again, it is this task\'s own at once');
  }
  await d.restart();
  ok(!flagged(await spec('active')) && await update('active') === 200, 'and stays that after a restart');

  // The second task gets the plain id, which shows it the spec of the first.
  await link('later');
  await d.archive('later', first.later.id);
  await d.restart();
  ok(await other('later') === first.later.id && flagged(await spec('later')) && await update('later') === 409,
    'if the other task is listed under the id later, the spec is in doubt there');
  await d.remove('later', first.later.id);
  ok(there('later'), 'and is not deleted with it');

  await link('taken');
  await d.archive('taken', first.taken.id);
  await d.restart();
  await link('taken');
  ok(!flagged(await spec('taken')), 'until it is linked there as well');
  const owners = d.stored('taken').filter(t => t.specOwner).map(t => t.title);
  ok(owners.join() === 'Second', `then only that counts (${owners})`);
  await d.archive('taken', first.taken.id);
  await d.api('PUT', `/projects/taken/tasks/${await listed(d, 'taken', 'First')}`, { status: 'open' });
  await d.restart();
  ok(await listed(d, 'taken', 'First') === first.taken.id && flagged(await spec('taken')), 'and the first task has lost it');
  await d.remove('taken', first.taken.id);
  ok(there('taken'), 'so the spec is not deleted with the first one');

  // An earlier version lists the other task under the id, and it gets a spec of its own there.
  await link('foreign');
  await d.restart(() => {
    fs.writeFileSync(path.join(d.projectsDir, 'foreign', 'specs', 'theirs.md'), 'theirs');
    fs.writeFileSync(path.join(d.workspace, 'projects', 'foreign', 'specs', '_index.json'), JSON.stringify({ [first.foreign.id]: 'specs/theirs.md' }));
  });
  ok(flagged(await spec('foreign')), 'a confirmation is about one file: another one under the id is in doubt');
  await d.remove('foreign', first.foreign.id);
  ok(d.spec('foreign', 'specs/theirs.md') && d.links('foreign')[first.foreign.id] === 'specs/theirs.md', 'and is not deleted with the task');

  // A deleted task with a shared id is listed. Moving it, as the log says, makes it a task again.
  await d.remove('freed', await other('freed'));
  await d.restart();
  const freed = (await d.move('freed', await other('freed'), 'sink')).body?.task;
  await d.restart();
  ok(freed && (await d.get('sink', freed.id))?.title === 'Second', 'one that was moved out of a shared id is there after a restart');

  // Its own spec goes where the task goes; the other one does not get it.
  const moved = (await d.move('active', first.active.id, 'sink')).body.task;
  ok(moved.specFile && d.spec('sink', moved.specFile) && !d.spec('active', first.active.specFile), 'moving takes the confirmed spec along');
  await link('unlinked');
  await link('unlinked', first.unlinked.id, null);
  ok(d.stored('unlinked').every(t => !t.specOwner), 'without a link nothing is confirmed');

  await link('plain', plain.id, plain.specFile);
  ok(d.stored('plain').every(t => !('specOwner' in t) && !('sharedId' in t)), 'a project without shared ids gets no entries for it');
}

async function straySubtaskTakesNothingAlong(d) {
  console.log('# (4c) a subtask held in another project does not take the spec of a task with the same id along');
  await d.projects('home', 'away', 'goal');
  const parent = await d.create('home', { title: 'Parent' });
  const owner = await d.create('home', { title: 'Owner', parentId: parent.id, spec: 'owner spec' });
  await d.create('home', { title: 'Stray', parentId: parent.id });
  await d.restart(() => {
    d.setStored('home', 'Owner', { parentId: null });
    d.sql("UPDATE tasks_current SET parent_id = NULL WHERE project = 'home' AND title = 'Owner'");
    d.setStored('home', 'Stray', { id: owner.id });
    d.sql("UPDATE tasks_current SET project = 'away' WHERE project = 'home' AND title = 'Stray'");
  });

  const r = await d.move('home', parent.id, 'goal');
  ok(r.status === 200 && d.spec('home', owner.specFile) && d.links('home')[owner.id] === owner.specFile,
    `file and link stay with their task (status ${r.status})`);
  ok((await d.get('home', owner.id))?.title === 'Owner', 'and that task stays listed without a restart');
  const goal = await d.list('goal');
  ok(byTitle(goal, 'Stray') && goal.every(t => !t.specFile), 'the subtask moved along, without a spec that is not its own');
}

async function listedIdsStayWithTheirTask(d) {
  console.log('# (5) a listed id never comes to mean another task');
  await d.projects('three', 'filed', 'sink', 'real', 'order', 'sub', 'reserve', 'reserve-dst');
  for (const project of ['three', 'filed', 'real', 'order']) {
    for (const title of ['A', 'B', 'C']) await d.create(project, { title });
  }
  const p1 = await d.create('sub', { title: 'P1' });
  const p2 = await d.create('sub', { title: 'P2' });
  await d.create('sub', { title: 'S2', parentId: p2.id });

  await d.restart(() => {
    for (const project of ['three', 'filed']) for (const title of ['B', 'C']) d.setStored(project, title, { id: 'T-001' });
    d.setStored('real', 'B', { id: 'T-001' });
    // What an import of an exported duplicate stores: an id that looks listed.
    d.setStored('real', 'C', { id: `T-001.dup_${byTitle(d.stored('real'), 'B').task_id.slice(-16)}` });
    d.setStored('order', 'B', { id: 'T-001' });
    d.setStored('order', 'A', { trashedAt: new Date().toISOString() });
    d.setStored('sub', 'P2', { id: p1.id });
    d.setStored('sub', 'S2', { parentId: p1.id });
  });

  const b = await listed(d, 'three', 'B');
  const c = await listed(d, 'three', 'C');
  ok(b === `T-001.dup_${byTitle(d.stored('three'), 'B').task_id.slice(-16)}` && c !== b,
    `a listed id is made from the task's own internal id (${b})`);

  const real = byTitle(d.stored('real'), 'C').id;
  ok(await listed(d, 'real', 'C') === real && await listed(d, 'real', 'B') === `${real}X` && await allFindable(d, 'real'),
    'a stored id that looks listed stays with its task');
  ok(await listed(d, 'order', 'B') === 'T-001' && await allFindable(d, 'order'), 'a live task keeps the id over a trashed one');

  // The first task leaves or is archived, then a restart.
  const filedB = await listed(d, 'filed', 'B');
  await d.move('three', 'T-001', 'sink');
  await d.archive('filed', 'T-001');
  await d.restart();
  const stale = [['three', b], ['filed', filedB]];
  for (const [project, id] of stale) {
    const before = d.snapshot(project);
    const task = `/projects/${project}/tasks/${id}`;
    const calls = [
      ['GET', task], ['PUT', task, { priority: 'low' }], ['DELETE', task],
      ['POST', `${task}/comment`, { message: 'x', author: 'tester' }],
      ['POST', `${task}/claim`, { agent: 'tester' }],
      ['POST', `${task}/checkpoint`, { agent: 'tester', message: 'x' }],
      ['POST', `${task}/complete`, { agent: 'tester' }],
      ['POST', `${task}/move`, { toProject: 'sink' }],
      ['POST', `${task}/parent`, { parentId: null }],
      ['GET', `${task}/comments`], ['GET', `${task}/checkpoints`],
      ['POST', `${task}/release`, { agent: 'tester' }], ['POST', `${task}/route`, { agent: 'tester' }],
    ];
    const statuses = [];
    for (const call of calls) statuses.push((await d.api(...call)).status);
    ok(statuses.every(s => s === 404) && d.snapshot(project) === before,
      `${project}: an id that is no longer listed answers 404 and changes nothing (${statuses.join(' ')})`);
  }
  ok(await listed(d, 'three', 'C') === c && (await d.get('three', c)).title === 'C', 'the other listed id still means its task');

  const search = async q => (await d.api('GET', `/search?q=${encodeURIComponent(q)}`)).body.tasks.map(t => `${t.project}/${t.title}`);
  ok((await search(c)).join() === 'three/C' && (await search(c.toLowerCase())).join() === 'three/C', 'searching a listed id finds its task');

  // A re-parent that fails for a subtask of a listed parent stores what was there.
  const s2 = await listed(d, 'sub', 'S2');
  for (const fault of ['setParent', 'metadata:1']) {
    d.arm(fault);
    const r = await d.api('POST', `/projects/sub/tasks/${s2}/parent`, { parentId: null });
    ok(r.status >= 400 && byTitle(d.stored('sub'), 'S2').parentId === p1.id,
      `re-parent failing after ${fault} writes back the stored parent id`);
  }

  // The highest subtask number belongs to a deleted subtask: it stays taken.
  const main = await d.create('reserve', { title: 'Main' });
  await d.create('reserve', { title: 'Kept', parentId: main.id });
  const last = await d.create('reserve', { title: 'Removed', parentId: main.id });
  await d.remove('reserve', last.id);
  const moved = (await d.move('reserve', main.id, 'reserve-dst')).body.task.id;
  const removed = byTitle(d.stored('reserve-dst'), 'Removed').id;
  const added = await d.create('reserve-dst', { title: 'Added', parentId: moved });
  ok(added.id !== removed && unique(d.stored('reserve-dst').map(t => t.id)),
    `the id of a moved deleted subtask stays taken (${removed}, ${added.id})`);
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

  // Taking a move back moves the task twice; it has not newly arrived.
  const ids = list => list.map(t => `${t.title}=${t.id}`).sort().join();
  d.arm('moveWithSubtasks');
  await d.move(dst, resident.id, src);
  await d.restart();
  ok(ids(await d.list(dst)) === ids(tasks), 'after a move that was taken back every task keeps its listed id');
}

(async () => {
  console.log('# Duplicate task ids (T-545)');
  const scenarios = [
    moveRenumbersEverything,
    startsWithDuplicates,
    sharedIdsKeepSpecs,
    sharedIdsAndSpecRoutes,
    confirmedByHand,
    straySubtaskTakesNothingAlong,
    listedIdsStayWithTheirTask,
    storedIdsAreReadOnce,
    assignmentsSayWhenASpecIsInDoubt,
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
