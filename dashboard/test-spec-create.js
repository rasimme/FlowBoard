'use strict';

// T-492 — a spec passed at creation is written and linked, for one task and for
// a parent with subtasks, and a failure leaves no task and no file of the
// request behind.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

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

const faultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-fault-'));
const faultFile = path.join(faultDir, 'armed');
const purgeFile = path.join(faultDir, 'no-purge');
const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

async function run({ api, projectsDir, workspace, cacheDbPath, policyDir }) {
  // Spec files live in the projects dir; the link index is read by the service
  // from the workspace. The harness keeps the two apart on purpose.
  const indexPath = project => path.join(workspace, 'projects', project, 'specs', '_index.json');
  const index = project => {
    try { return JSON.parse(fs.readFileSync(indexPath(project), 'utf8')); } catch { return {}; }
  };
  const read = (project, rel) => {
    try { return fs.readFileSync(path.join(projectsDir, project, rel), 'utf8'); } catch { return null; }
  };
  const specFiles = project => {
    try {
      return fs.readdirSync(path.join(projectsDir, project, 'specs')).filter(f => f.endsWith('.md')).sort();
    } catch { return []; }
  };
  // Task records of any state, also archived ones the API would hide.
  const records = project => {
    const db = new Database(cacheDbPath, { readonly: true });
    try { return db.prepare('SELECT task_id FROM tasks_current WHERE project = ?').all(project).length; } finally { db.close(); }
  };
  const create = (project, body) => api('POST', `/projects/${project}/tasks`, body);
  const get = async (project, id) => (await api('GET', `/projects/${project}/tasks/${id}`)).body?.task;
  const projects = async (...names) => {
    for (const name of names) {
      const r = await api('POST', '/projects', { name });
      if (r.status >= 300) throw new Error(`create project ${name}: ${r.status}`);
    }
  };
  // Returned by the create call, on disk, in the index and on a later read.
  const carries = async (project, returned, content) => {
    const task = await get(project, returned.id);
    return returned.specExists === true && returned.specFile === task?.specFile && task.specExists === true
      && read(project, task.specFile) === content && index(project)[returned.id] === task.specFile;
  };
  const nothingLeft = project => records(project) === 0 && specFiles(project).length === 0
    && Object.keys(index(project)).length === 0;

  console.log('# specs on a parent and its subtasks');
  await projects('batch');
  let r = await create('batch', {
    parent: { title: 'Epic', spec: '# epic spec\n' },
    subtasks: [
      { title: 'First', spec: '# first spec\n' },
      { title: 'Bare' },
      { title: 'Second', spec: '# second spec\n' },
    ],
  });
  ok(r.status === 200 && r.body.batch === true, `batch create with specs succeeds (status ${r.status})`);
  const [first, bare, second] = r.body.subtasks || [];
  ok(await carries('batch', r.body.parent, '# epic spec\n'), 'the parent spec is written and linked');
  ok(await carries('batch', first, '# first spec\n') && await carries('batch', second, '# second spec\n'),
    'every subtask spec is written and linked');
  ok(bare && !bare.specFile && !(bare.id in index('batch')) && specFiles('batch').length === 3,
    'an item without spec gets none');
  ok(r.body.parent.subtaskIds?.length === 3, 'the returned parent names its subtasks');

  console.log('# a failing spec leaves nothing of the request');
  await projects('fail');
  fs.writeFileSync(faultFile, 'write:FAIL-HERE');
  r = await create('fail', {
    parent: { title: 'Epic', spec: 'parent spec' },
    subtasks: [{ title: 'First', spec: 'first spec' }, { title: 'Second', spec: 'FAIL-HERE' }],
  });
  ok(r.status === 500 && r.body?.code === 'SPEC_WRITE_FAILED', `batch: a failing subtask spec fails the request (status ${r.status})`);
  ok(records('fail') === 0, 'batch: no task record remains, not even an archived one');
  ok(specFiles('fail').length === 0 && Object.keys(index('fail')).length === 0, 'batch: no spec file and no link remain');
  r = await create('fail', { title: 'After' });
  ok(r.body?.task?.id === 'T-001', 'the ids of the failed request are not used up');

  await projects('single');
  fs.writeFileSync(faultFile, 'write:FAIL-HERE');
  r = await create('single', { title: 'Alone', spec: 'FAIL-HERE' });
  ok(r.status === 500 && r.body?.code === 'SPEC_WRITE_FAILED', `single: a failing spec fails the request (status ${r.status})`);
  ok(records('single') === 0, 'single: no task record remains, not even an archived one');
  ok(specFiles('single').length === 0 && Object.keys(index('single')).length === 0, 'single: no spec file and no link remain');

  await projects('keep');
  const kept = (await create('keep', { title: 'Kept', spec: 'kept spec' })).body.task;
  fs.writeFileSync(faultFile, 'write:FAIL-HERE');
  await create('keep', { parent: { title: 'Kept', spec: 'new' }, subtasks: [{ title: 'Kept', spec: 'FAIL-HERE' }] });
  ok(records('keep') === 1 && specFiles('keep').length === 1 && await carries('keep', kept, 'kept spec'),
    'earlier tasks and specs are untouched by the rollback');

  // The same when the spec index cannot take the link.
  await projects('damaged');
  fs.mkdirSync(path.dirname(indexPath('damaged')), { recursive: true });
  fs.writeFileSync(indexPath('damaged'), '{ damaged');
  r = await create('damaged', { parent: { title: 'Epic' }, subtasks: [{ title: 'Child', spec: 'child spec' }] });
  ok(r.status === 500 && r.body?.code === 'SPEC_WRITE_FAILED' && records('damaged') === 0 && specFiles('damaged').length === 0
    && fs.readFileSync(indexPath('damaged'), 'utf8') === '{ damaged',
  `an unreadable index: nothing is created and the index stays as it is (status ${r.status})`);

  console.log('# one rule for single and batch create');
  await projects('types');
  r = await create('types', { title: 'Alone', spec: { content: 'x' } });
  ok(r.status === 400 && records('types') === 0, `single: a spec that is not text is refused (status ${r.status})`);
  r = await create('types', { parent: { title: 'Epic' }, subtasks: [{ title: 'Child', spec: 42 }] });
  ok(r.status === 400 && records('types') === 0, `batch: a spec that is not text is refused (status ${r.status})`);
  r = await create('types', { parent: { title: 'Epic', spec: '  ' }, subtasks: [{ title: 'Child', spec: null }] });
  ok(r.status === 200 && !r.body.parent.specFile && !r.body.subtasks[0].specFile && specFiles('types').length === 0,
    'a blank or null spec means no spec, as before');

  // Everything below specs/, hidden drafts included; the index lives elsewhere here.
  const leftovers = project => {
    try { return fs.readdirSync(path.join(projectsDir, project, 'specs')); } catch { return []; }
  };

  console.log('# a full disk: the spec texts are written before any task exists (M1)');
  await projects('full');
  fs.writeFileSync(purgeFile, ''); // removing task records fails as well
  fs.writeFileSync(faultFile, 'write:FAIL-HERE');
  r = await create('full', { title: 'Alone', spec: 'FAIL-HERE' });
  ok(r.status === 500 && r.body?.code === 'SPEC_WRITE_FAILED' && !r.body.leftoverTaskIds && records('full') === 0
    && leftovers('full').length === 0, `single: nothing to remove, nothing remains (${records('full')} records)`);
  fs.writeFileSync(faultFile, 'write:FAIL-HERE');
  r = await create('full', { parent: { title: 'Epic', spec: 'fine' }, subtasks: [{ title: 'Child', spec: 'FAIL-HERE' }] });
  ok(r.status === 500 && !r.body.leftoverTaskIds && records('full') === 0 && leftovers('full').length === 0,
    `batch: nothing to remove, nothing remains (${records('full')} records)`);
  r = await create('full', { parent: { title: 'Epic', spec: 'p' }, subtasks: [{ title: 'Child', spec: 'c' }] });
  ok(r.status === 200 && leftovers('full').length === 2, 'a successful create leaves only the two spec files');
  fs.rmSync(purgeFile);

  console.log('# a rollback that fails is not reported as done (M1)');
  const stuck = async (project, body, ids, label) => {
    await projects(project);
    fs.mkdirSync(path.dirname(indexPath(project)), { recursive: true });
    fs.writeFileSync(indexPath(project), '{ damaged'); // linking fails once the tasks exist
    fs.writeFileSync(purgeFile, '');
    r = await create(project, body);
    fs.rmSync(purgeFile);
    ok(r.status === 500 && JSON.stringify(r.body?.leftoverTaskIds) === JSON.stringify(ids)
      && ids.every(id => r.body.error.includes(id)) && !/rolled back|no task was created/i.test(r.body.error),
    `${label}: the answer names what remains (${r.body?.error})`);
    ok(records(project) === ids.length && leftovers(project).length === 0,
      `${label}: exactly those tasks remain, no spec file does`);
  };
  await stuck('stuck-batch', { parent: { title: 'Epic' }, subtasks: [{ title: 'Child', spec: 'c' }] }, ['T-001', 'T-001-1'], 'batch');
  await stuck('stuck-single', { title: 'Alone', spec: 'x' }, ['T-001'], 'single');

  console.log('# an error message names no path of the server');
  const inside = body => [projectsDir, workspace, os.tmpdir(), fs.realpathSync(os.tmpdir())]
    .some(dir => JSON.stringify(body).includes(dir));
  const task = { title: 'Alone', spec: 'x' };
  await projects('draft', 'readonly');
  fs.writeFileSync(faultFile, 'draft-name');
  r = await create('draft', task);
  ok(r.status === 500 && r.body?.code === 'SPEC_WRITE_FAILED' && /EIO/.test(r.body.error) && !inside(r.body)
    && records('draft') === 0, `a draft that cannot be named (${r.body?.error})`);
  r = await create('draft', { parent: task, subtasks: [{ title: 'Child', spec: 'c' }] });
  ok(r.status === 500 && /EIO/.test(r.body?.error) && !inside(r.body), `the same for a batch (${r.body?.error})`);
  fs.rmSync(faultFile);
  const locked = path.join(projectsDir, 'readonly', 'specs');
  fs.mkdirSync(locked, { recursive: true });
  fs.chmodSync(locked, 0o555);
  r = await create('readonly', task);
  fs.chmodSync(locked, 0o755);
  ok(r.status === 500 && /EACCES|EPERM/.test(r.body?.error) && !inside(r.body), `a folder that cannot be written (${r.body?.error})`);

  // The creation boundary writes the policy ledger itself; its rollback counts too.
  await projects('ledger');
  const ledger = path.join(policyDir, 'policy-ledger.jsonl');
  fs.chmodSync(ledger, 0o400);
  fs.writeFileSync(purgeFile, '');
  r = await create('ledger', { title: 'Alone' });
  fs.rmSync(purgeFile);
  ok(r.status === 500 && JSON.stringify(r.body?.leftoverTaskIds) === '["T-001"]' && records('ledger') === 1,
    `a task the creation itself could not remove is named too (status ${r.status})`);
  ok(!inside(r.body) && /policy ledger/i.test(r.body?.error), `names the ledger, not its path (${r.body?.error})`);
  await projects('ledger-batch');
  r = await create('ledger-batch', { parent: { title: 'Epic', spec: 'p' }, subtasks: [{ title: 'Child' }] });
  fs.chmodSync(ledger, 0o600);
  ok(r.status >= 400 && /policy ledger.*(EACCES|EPERM)/i.test(r.body?.error) && !inside(r.body), `so does a batch with a spec (${r.body?.error})`);
}

(async () => {
  console.log('# Specs at task creation (T-492)');
  try {
    await withIsolatedDashboard(run, {
      prefix: 'flowboard-spec-create-',
      env: {
        NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile,
        FLOWBOARD_TEST_PURGE_FAULT: purgeFile,
      },
    });
  } catch (err) {
    failures.push(err.stack || err.message);
    console.log(`  not ok - ${err.stack || err.message}`);
  } finally {
    fs.rmSync(faultDir, { recursive: true, force: true });
  }
  if (failures.length === 0) {
    console.log(`\n✅ All ${pass} checks passed`);
  } else {
    console.log(`\n❌ ${failures.length} failed, ${pass} passed`);
    failures.forEach(f => console.log(`  - ${f}`));
  }
  process.exit(failures.length ? 1 : 0);
})();
