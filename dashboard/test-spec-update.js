'use strict';

// T-511 — an existing spec is changed through PUT /specs/:taskId without
// overwriting anyone else's text, a repaired spec index counts without losing
// or inheriting links, and the address of a shortened spec delivers all of it.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { isolatedEnvironment, reservePort, ROOT } = require('./test-support/server-harness.js');

const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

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

/** An isolated dashboard that can be stopped and started again on the same data. */
async function withRestartableDashboard(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-spec-update-'));
  const paths = {
    workspace: path.join(root, 'workspace'),
    projectsDir: path.join(root, 'projects'),
    dbPath: path.join(root, 'flowboard.db'),
    policyDir: path.join(root, 'policy'),
  };
  for (const dir of [path.join(paths.workspace, 'projects'), paths.projectsDir, paths.policyDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const faultFile = path.join(root, 'fault');
  let child = null;
  const running = () => child && child.exitCode === null && child.signalCode === null;
  const stop = async () => {
    if (!running()) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    const force = setTimeout(() => child.kill('SIGKILL'), 2000);
    child.kill('SIGTERM');
    await exited;
    clearTimeout(force);
  };
  const start = async () => {
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      stdio: 'ignore',
      env: isolatedEnvironment(process.env, paths, port, {
        NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile,
      }),
    });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(300) })).ok) return;
      } catch { /* not up yet */ }
      if (!running()) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('isolated dashboard did not become ready');
  };
  const api = async (method, requestPath, body) => {
    const response = await fetch(`${base}/api${requestPath}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try {
    await start();
    await fn({ ...paths, root, faultFile, api, restart: async (whileDown) => { await stop(); whileDown?.(); await start(); } });
  } finally {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function run({ api, restart, root, faultFile, projectsDir, workspace }) {
  // Spec files live in the projects dir; the link index is read by the service
  // from the workspace. The harness keeps the two apart on purpose.
  const file = (project, rel) => path.join(projectsDir, project, rel);
  const indexPath = project => path.join(workspace, 'projects', project, 'specs', '_index.json');
  const index = project => {
    try { return JSON.parse(fs.readFileSync(indexPath(project), 'utf8')); } catch { return {}; }
  };
  const readAt = target => {
    try { return fs.readFileSync(target, 'utf8'); } catch { return null; }
  };
  const read = (project, rel) => readAt(file(project, rel));
  const write = (target, content) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  const listSpecs = project => {
    try { return fs.readdirSync(file(project, 'specs')).sort().join(); } catch { return ''; }
  };
  const projects = async (...names) => {
    for (const name of names) {
      const r = await api('POST', '/projects', { name });
      if (r.status >= 300) throw new Error(`create project ${name}: ${r.status}`);
    }
  };
  const create = async (project, body) => {
    const r = await api('POST', `/projects/${project}/tasks`, body);
    if (!r.body?.task) throw new Error(`create task in ${project}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.task;
  };
  const get = async (project, id) => (await api('GET', `/projects/${project}/tasks/${id}`)).body?.task;
  const link = (project, id, specFile) => api('PUT', `/projects/${project}/tasks/${id}`, { specFile });
  const post = (project, id, body = {}) => api('POST', `/projects/${project}/specs/${id}`, body);
  const put = (project, id, body) => api('PUT', `/projects/${project}/specs/${id}`, body);
  const version = async (project, rel) => (await api('GET', `/projects/${project}/files/${rel}`)).body?.version;

  console.log('# change the linked spec');
  await projects('upd');
  const alpha = await create('upd', { title: 'Alpha', spec: 'first text' });
  const indexBefore = JSON.stringify(index('upd'));
  const filesBefore = listSpecs('upd');
  const v1 = await version('upd', alpha.specFile);
  // Stored as sent: a literal backslash-n (code samples) is not rewritten.
  const second = '# Goal\n\nPrint "\\n" at the end.\n';
  let r = await put('upd', alpha.id, { content: second, expectedVersion: v1 });
  ok(r.status === 200 && read('upd', alpha.specFile) === second, `PUT with the current version changes the spec (status ${r.status})`);
  ok(r.body?.specFile === alpha.specFile && (await get('upd', alpha.id)).specFile === alpha.specFile
    && JSON.stringify(index('upd')) === indexBefore && listSpecs('upd') === filesBefore,
  'link and file name stay, no other file appears');
  const v2 = await version('upd', alpha.specFile);
  ok(r.body?.version === v2 && v2 !== v1, 'the response names the new version, the same one the file API reports');

  console.log('# the version is required and checked');
  for (const [label, body] of [['missing', { content: 'x' }], ['empty', { content: 'x', expectedVersion: '' }]]) {
    r = await put('upd', alpha.id, body);
    ok(r.status === 400 && r.body?.version === v2 && read('upd', alpha.specFile) === second,
      `${label} expectedVersion: 400 with the current version, file unchanged (status ${r.status})`);
  }
  r = await put('upd', alpha.id, { content: 'overwrite', expectedVersion: v1 });
  ok(r.status === 409 && r.body?.version === v2 && read('upd', alpha.specFile) === second,
    `stale expectedVersion: 409 with the current version, file unchanged (status ${r.status})`);
  const won = await put('upd', alpha.id, { content: 'writer A', expectedVersion: v2 });
  const lost = await put('upd', alpha.id, { content: 'writer B', expectedVersion: v2 });
  ok(won.status === 200 && lost.status === 409 && read('upd', alpha.specFile) === 'writer A',
    'of two writers holding the same version only the first one writes');
  for (const [label, content] of [['missing', undefined], ['blank', '  \n'], ['not text', 7]]) {
    r = await put('upd', alpha.id, { content, expectedVersion: won.body?.version });
    ok(r.status === 400 && read('upd', alpha.specFile) === 'writer A', `content ${label}: refused, file unchanged (status ${r.status})`);
  }
  const onDisk = fs.readdirSync(file('upd', 'specs')).join();
  fs.writeFileSync(faultFile, 'write:FAIL-HERE');
  r = await put('upd', alpha.id, { content: 'FAIL-HERE', expectedVersion: won.body?.version });
  ok(r.status === 500 && r.body?.code === 'SPEC_WRITE_FAILED' && read('upd', alpha.specFile) === 'writer A'
    && fs.readdirSync(file('upd', 'specs')).join() === onDisk,
  `a write that fails keeps the old text and leaves no file behind (status ${r.status})`);

  console.log('# without a spec there is nothing to change');
  const bare = await create('upd', { title: 'Bare' });
  r = await put('upd', bare.id, { content: 'x', expectedVersion: '1:1' });
  ok(r.status === 404 && r.body?.error?.includes(`POST /api/projects/upd/specs/${bare.id}`),
    `no spec: 404 that names POST (status ${r.status})`);
  const gone = await create('upd', { title: 'Gone', spec: 'soon gone' });
  fs.rmSync(file('upd', gone.specFile));
  r = await put('upd', gone.id, { content: 'x', expectedVersion: '1:1' });
  ok(r.status === 404 && r.body?.error?.includes('POST /api/') && read('upd', gone.specFile) === null,
    `a linked file that is gone: 404 that names POST, nothing is written (status ${r.status})`);
  r = await put('upd', 'T-999', { content: 'x', expectedVersion: '1:1' });
  ok(r.status === 404 && /T-999 not found/.test(r.body?.error || ''), 'an unknown task is 404');
  r = await post('upd', alpha.id, { content: 'again' });
  ok(r.status === 409 && JSON.stringify(r.body).includes(`PUT /api/projects/upd/specs/${alpha.id}`)
    && read('upd', alpha.specFile) === 'writer A', `POST on an existing spec stays 409 and names PUT (status ${r.status})`);

  console.log('# only the task\'s own spec is written');
  const own = await create('upd', { title: 'Borrowed', spec: 'shared text' });
  const borrower = await create('upd', { title: 'Borrower' });
  await link('upd', borrower.id, own.specFile);
  for (const task of [borrower, own]) {
    r = await put('upd', task.id, { content: 'mine now', expectedVersion: await version('upd', own.specFile) });
    ok(r.status === 409 && r.body?.code === 'SPEC_NOT_OWN' && read('upd', own.specFile) === 'shared text',
      `a file two tasks link is not changed through ${task === own ? 'its author' : 'the other task'} (status ${r.status})`);
  }
  await link('upd', borrower.id, null);
  r = await put('upd', own.id, { content: 'own again', expectedVersion: await version('upd', own.specFile) });
  ok(r.status === 200 && read('upd', own.specFile) === 'own again', 'once it is the only link again it can be changed');
  const reader = await create('upd', { title: 'Reader' });
  write(file('upd', 'context/design.md'), 'design');
  await link('upd', reader.id, 'context/design.md');
  r = await put('upd', reader.id, { content: 'replaced', expectedVersion: await version('upd', 'context/design.md') });
  ok(r.status === 409 && r.body?.code === 'SPEC_NOT_OWN' && read('upd', 'context/design.md') === 'design',
    `a linked context document is not overwritten (status ${r.status})`);

  console.log('# the path rules of the file API apply');
  await projects('paths');
  const outsideFile = path.join(root, 'outside.md');
  write(outsideFile, 'outside');
  write(file('paths', 'PROJECT.md'), 'project doc');
  fs.mkdirSync(file('paths', 'specs'), { recursive: true });
  fs.symlinkSync(outsideFile, file('paths', 'specs/out.md'));
  fs.symlinkSync(file('paths', 'PROJECT.md'), file('paths', 'specs/in.md'));
  const forbidden = ['PROJECT.md', 'specs/../PROJECT.md', 'specs/out.md', 'specs/in.md', outsideFile];
  const victims = [];
  for (const target of forbidden) victims.push(await create('paths', { title: `Victim ${victims.length}` }));
  // Links no API call would store: written into the index by hand.
  await restart(() => write(indexPath('paths'),
    JSON.stringify(Object.fromEntries(victims.map((task, i) => [task.id, forbidden[i]])))));
  for (let i = 0; i < forbidden.length; i++) {
    r = await put('paths', victims[i].id, { content: 'injected', expectedVersion: '1:1' });
    ok(r.status === 403 && read('paths', 'PROJECT.md') === 'project doc' && readAt(outsideFile) === 'outside',
      `a link to ${forbidden[i] === outsideFile ? 'an absolute path' : forbidden[i]} is refused (status ${r.status})`);
  }

  console.log('# a repaired index counts without a restart (R1)');
  // On a volume that ignores letter case, another spelling names the index too.
  await projects('case');
  const spelled = await create('case', { title: 'Spelled' });
  write(file('case', 'specs/_index.json'), '{}');
  await link('case', spelled.id, 'specs/_INDEX.json');
  r = await put('case', spelled.id, { content: 'injected', expectedVersion: await version('case', 'specs/_index.json?includeHidden=true') });
  ok(r.status >= 400 && read('case', 'specs/_index.json') === '{}',
    `the spec index cannot be written under another spelling (status ${r.status})`);

  console.log('# a repaired index counts without a restart (R1)');
  await projects('r1-get', 'r1-post');
  const seen = await create('r1-get', { title: 'Seen', spec: 'seen spec' });
  const posted = await create('r1-post', { title: 'Posted', spec: 'posted spec' });
  const good = new Map(['r1-get', 'r1-post'].map(p => [p, fs.readFileSync(indexPath(p), 'utf8')]));
  await restart(() => { for (const [p, text] of good) fs.writeFileSync(indexPath(p), text.slice(0, -3)); });
  ok(!(await get('r1-get', seen.id)).specFile, 'with the damaged index the task shows no spec');
  r = await put('r1-get', seen.id, { content: 'x', expectedVersion: '1:1' });
  ok(r.status === 409 && r.body?.code === 'SPEC_INDEX_UNREADABLE', `and PUT names the damaged index (status ${r.status})`);
  for (const [p, text] of good) fs.writeFileSync(indexPath(p), text);
  // The first request after the repair is the one that would replace the link.
  r = await post('r1-post', posted.id, { content: 'replacement' });
  ok(r.status === 409 && index('r1-post')[posted.id] === posted.specFile
    && listSpecs('r1-post') === path.basename(posted.specFile),
    `POST does not silently replace the old link (status ${r.status})`);
  const listed = (await api('GET', '/projects/r1-get/tasks')).body.tasks.find(t => t.id === seen.id);
  ok(listed?.specFile === seen.specFile && listed.specExists === true, 'the task list shows the spec again');
  ok((await get('r1-get', seen.id)).specFile === seen.specFile, 'so does the single task');
  r = await put('r1-get', seen.id, { content: 'changed', expectedVersion: await version('r1-get', seen.specFile) });
  ok(r.status === 200 && read('r1-get', seen.specFile) === 'changed', 'and it can be changed');

  console.log('# emptying the trash never leaves a link for the next task (R2)');
  await projects('r2');
  const binned = await create('r2', { title: 'Binned', spec: 'old spec' });
  await api('PUT', `/projects/r2/tasks/${binned.id}`, { trashedAt: new Date().toISOString() });
  const intact = fs.readFileSync(indexPath('r2'), 'utf8');
  await restart(() => fs.writeFileSync(indexPath('r2'), '{ damaged'));
  r = await api('DELETE', '/projects/r2/tasks/trash', { confirmation: 'empty-trash' });
  ok(r.status === 409 && r.body?.code === 'SPEC_INDEX_UNREADABLE',
    `with an unreadable index the trash is not emptied (status ${r.status})`);
  await restart();
  const next = await create('r2', { title: 'Next' });
  ok(next.id !== binned.id, 'the id of the binned task is not handed out again');
  await restart(() => fs.writeFileSync(indexPath('r2'), intact));
  ok(!(await get('r2', next.id)).specFile, 'after the repair the new task has not inherited the old spec');
  await api('DELETE', `/projects/r2/tasks/${next.id}`);
  ok(read('r2', binned.specFile) === 'old spec', 'deleting it leaves the old spec file');
  r = await api('DELETE', '/projects/r2/tasks/trash', { confirmation: 'empty-trash' });
  ok(r.status === 200 && r.body.removed.includes(binned.id) && !(binned.id in index('r2'))
    && read('r2', binned.specFile) === 'old spec', 'once repaired the trash empties: link gone, file kept');

  console.log('# the address of a shortened spec delivers all of it');
  await projects('big');
  const huge = await create('big', { title: 'Huge', spec: 'start' });
  const text = `${'large spec line\n'.repeat(350000)}END`; // about 5.6 MB, written outside the API
  fs.writeFileSync(file('big', huge.specFile), text);
  r = await api('GET', `/projects/big/tasks/${huge.id}/handoff?format=json`);
  const spec = r.body?.assignment?.spec;
  ok(spec?.truncated === true && spec.totalChars === text.length, 'the assignment shortens the spec and names an address');
  const full = await fetch(spec?.fullTextUrl || 'http://127.0.0.1:1').then(res => res.json().then(body => ({ status: res.status, body })));
  ok(full.status === 200 && full.body.content === text, `that address returns the whole text (status ${full.status})`);
  write(file('big', 'context/unlinked.md'), text);
  r = await api('GET', '/projects/big/files/context/unlinked.md');
  ok(r.status === 413, `a large file no task links keeps the size limit (status ${r.status})`);
}

(async () => {
  console.log('# Changing specs (T-511)');
  try {
    await withRestartableDashboard(run);
  } catch (err) {
    failures.push(err.stack || err.message);
    console.log(`  not ok - ${err.stack || err.message}`);
  }
  if (failures.length === 0) {
    console.log(`\n✅ All ${pass} checks passed`);
  } else {
    console.log(`\n❌ ${failures.length} failed, ${pass} passed`);
    failures.forEach(f => console.log(`  - ${f}`));
  }
  process.exit(failures.length ? 1 : 0);
})();
