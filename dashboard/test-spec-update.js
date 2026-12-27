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
const { fileVersion } = require('./spec-links.js');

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
  const start = async (extraEnv = {}) => {
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      stdio: 'ignore',
      env: isolatedEnvironment(process.env, paths, port, {
        NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile, ...extraEnv,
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
    await fn({ ...paths, root, base, faultFile, api, restart: async (whileDown, extraEnv) => { await stop(); whileDown?.(); await start(extraEnv); } });
  } finally {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function run({ api, restart, root, base, faultFile, projectsDir, workspace }) {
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

  console.log('# the spec index is recognised by the file, not by its name (S3)');
  // On a volume that ignores letter case, another spelling names the index too.
  await projects('case');
  const spelled = await create('case', { title: 'Spelled' });
  write(file('case', 'specs/_index.json'), '{}');
  await link('case', spelled.id, 'specs/_INDEX.json');
  r = await put('case', spelled.id, { content: 'injected', expectedVersion: await version('case', 'specs/_index.json?includeHidden=true') });
  ok(r.status >= 400 && read('case', 'specs/_index.json') === '{}',
    `the spec index cannot be written under another spelling (status ${r.status})`);
  await projects('ident', 'noidx');
  write(file('ident', 'specs/_index.json'), '{}');
  fs.linkSync(file('ident', 'specs/_index.json'), file('ident', 'specs/alias.md'));
  const aliasTask = await create('ident', { title: 'Alias' });
  // A long s folds to "s" on some volumes; the hard link is the same file under any volume.
  for (const rel of ['specs/_index.j\u017fon', 'specs/_INDEX.json', 'specs/alias.md']) {
    const url = `/projects/ident/files/${encodeURI(rel)}`;
    const written = await api('PUT', url, { content: '{"T-001":"PROJECT.md"}' });
    const removed = await api('DELETE', url);
    const linked = await link('ident', aliasTask.id, rel);
    ok(written.status === 403 && removed.status === 403 && linked.status >= 400
      && read('ident', 'specs/_index.json') === '{}' && !(await get('ident', aliasTask.id)).specFile,
    `${rel}: neither written, deleted nor linked (${written.status}/${removed.status}/${linked.status})`);
  }
  r = await api('PUT', `/projects/noidx/files/${encodeURI('specs/_index.j\u017fon')}`, { content: '{}' });
  ok(r.status === 403 && listSpecs('noidx') === '', `nor can it be created under another spelling (status ${r.status})`);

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

  console.log('# the file API checks the version when it is given (M2)');
  await projects('files');
  const fileRoute = rel => `/projects/files/files/${rel}`;
  r = await api('PUT', fileRoute('context/doc.md'), { content: 'one' });
  ok(r.status === 200, 'without expectedVersion the file API writes as before');
  const f1 = await version('files', 'context/doc.md');
  r = await api('PUT', fileRoute('context/doc.md'), { content: 'two', expectedVersion: f1 });
  const f2 = await version('files', 'context/doc.md');
  ok(r.status === 200 && r.body.version === f2 && f2 !== f1, 'the current version writes and the new one is named');
  r = await api('PUT', fileRoute('context/doc.md'), { content: 'lost', expectedVersion: f1 });
  ok(r.status === 409 && r.body?.version === f2 && read('files', 'context/doc.md') === 'two',
    `a stale version: 409 with the current one, file unchanged (status ${r.status})`);
  for (const [label, expectedVersion] of [['empty', ''], ['null', null]]) {
    r = await api('PUT', fileRoute('context/doc.md'), { content: 'lost', expectedVersion });
    ok(r.status === 409 && read('files', 'context/doc.md') === 'two', `${label} expectedVersion is not a free pass (status ${r.status})`);
  }
  r = await api('PUT', fileRoute('context/none.md'), { content: 'x', expectedVersion: f2 });
  ok(r.status === 409 && r.body?.version === null && read('files', 'context/none.md') === null,
    `a version for a file that is gone does not create it (status ${r.status})`);
  r = await api('PUT', fileRoute('context/doc.md'), { content: 'three' });
  ok(r.status === 200 && read('files', 'context/doc.md') === 'three', 'and without the field an existing file is still replaced');
  const sharedA = await create('files', { title: 'Shared', spec: 'for two' });
  const sharedB = await create('files', { title: 'Sharer' });
  await link('files', sharedB.id, sharedA.specFile);
  r = await put('files', sharedB.id, { content: 'x', expectedVersion: '1:1' });
  ok(r.status === 409 && r.body?.error.includes(`PUT /api/projects/files/files/${sharedA.specFile}`)
    && r.body.error.includes('expectedVersion'), 'the hint for a shared file asks for expectedVersion');
  const rules = await (await fetch(`${base}/api/projects/files/rules/files`)).text();
  ok(rules.includes('SPEC_NOT_OWN') && /always send `?expectedVersion/i.test(rules),
    'the file rules name the shared-file exception and require expectedVersion');

  console.log('# an edit made while the spec is being written survives (S1)');
  await projects('race');
  const raced = await create('race', { title: 'Raced', spec: 'before' });
  const racedVersion = await version('race', raced.specFile);
  fs.writeFileSync(faultFile, `intrude:MY-EDIT|${file('race', raced.specFile)}`);
  r = await put('race', raced.id, { content: 'MY-EDIT', expectedVersion: racedVersion });
  ok(r.status === 409 && r.body?.version === await version('race', raced.specFile)
    && read('race', raced.specFile) === 'edited meanwhile' && listSpecs('race') === path.basename(raced.specFile),
  `the other writer's text stays (status ${r.status})`);

  console.log('# what the replacement keeps (S9)');
  await projects('keep');
  const kept = await create('keep', { title: 'Kept', spec: 'aaaa' });
  const keptFile = file('keep', kept.specFile);
  fs.chmodSync(keptFile, 0o640);
  const future = new Date(Date.now() + 3600_000);
  fs.utimesSync(keptFile, future, future);
  const held = fs.openSync(keptFile, 'r');
  r = await put('keep', kept.id, { content: 'bbbb', expectedVersion: await version('keep', kept.specFile) });
  ok(r.status === 200 && (fs.statSync(keptFile).mode & 0o777) === 0o640, 'the permissions stay');
  ok(fs.statSync(keptFile).mtimeMs > future.getTime(), 'the modification time moves forward even from a later one');
  ok(fs.readFileSync(held, 'utf8') === 'aaaa' && read('keep', kept.specFile) === 'bbbb',
    'the file is replaced as a whole: a reader of the old one still sees it whole');
  fs.closeSync(held);

  const { advanceMtime } = require('./spec-links.js');
  const uneven = path.join(path.dirname(keptFile), 'uneven.txt');
  fs.writeFileSync(uneven, 'x');
  const stuck = [];
  for (let i = 0; i < 200; i++) { // Linux stores some of them a little below, macOS none
    const at = new Date(1900000000000 + i);
    fs.utimesSync(uneven, at, at);
    const before = fs.statSync(uneven).mtimeMs;
    advanceMtime(uneven, before);
    if (!(fs.statSync(uneven).mtimeMs > before)) stuck.push(before);
  }
  fs.rmSync(uneven);
  ok(stuck.length === 0, `also from one that is stored a little below a whole millisecond (${stuck.length} of 200 stayed)`);

  console.log('# whatever can be read and created can be changed (S7)');
  await projects('size');
  const grown = await create('size', { title: 'Grown', spec: 'small' });
  const large = 'x'.repeat(150 * 1024);
  r = await put('size', grown.id, { content: large, expectedVersion: await version('size', grown.specFile) });
  ok(r.status === 200 && read('size', grown.specFile) === large, `150 KB is accepted (status ${r.status})`);
  const larger = 'line\n'.repeat(1_200_000); // about 6 MB
  r = await put('size', grown.id, { content: larger, expectedVersion: r.body?.version });
  const reread = await api('GET', `/projects/size/files/${grown.specFile}`);
  ok(r.status === 200 && reread.body?.content === larger && reread.body.version === r.body.version,
    `6 MB is accepted and read back with the same version (status ${r.status})`);
  for (const [label, content] of [['16 MB', 'x'.repeat(16 * 1024 * 1024)], ['40 MB', 'x'.repeat(40 * 1024 * 1024)]]) {
    r = await put('size', grown.id, { content, expectedVersion: reread.body?.version }).catch(e => ({ status: 0, body: { error: e.message } }));
    ok(r.status === 413 && r.body?.code === 'SPEC_TOO_LARGE' && /15 MB/.test(r.body.error)
      && read('size', grown.specFile) === larger, `${label}: refused with the limit in the message (status ${r.status})`);
  }

  console.log('# one upper limit for reading and handing out (S4)');
  await projects('cap');
  const capped = await create('cap', { title: 'Capped', spec: 'start' });
  fs.writeFileSync(file('cap', capped.specFile), 'y'.repeat(16 * 1024 * 1024)); // written outside the API
  r = await api('GET', `/projects/cap/files/${capped.specFile}`);
  ok(r.status === 413 && r.body?.code === 'SPEC_TOO_LARGE' && /15 MB/.test(r.body.error), `the file API names the limit (status ${r.status})`);
  r = await api('GET', `/projects/cap/tasks/${capped.id}/handoff?format=json`);
  const note = r.body?.assignment?.spec;
  ok(r.status === 200 && note?.tooLarge === true && /15 MB/.test(note.content) && note.content.includes(capped.specFile)
    && note.content.length < 1000 && r.body.spec === note.content, 'the handoff says so instead of carrying the text');
  const markdown = await (await fetch(`${base}/api/projects/cap/tasks/${capped.id}/handoff`)).text();
  ok(markdown.includes(note?.content || '<missing>') && markdown.length < 100_000, 'so does the markdown package');
  r = await api('POST', `/projects/cap/tasks/${capped.id}/claim`, { agent: 'tester' });
  ok(r.status === 200 && r.body?.assignment?.spec?.tooLarge === true, `and the claim (status ${r.status})`);
  r = await put('cap', capped.id, { content: 'smaller', expectedVersion: '1:1' });
  ok(r.status === 413 && r.body?.code === 'SPEC_TOO_LARGE' && fs.statSync(file('cap', capped.specFile)).size === 16 * 1024 * 1024,
    `the spec route does not read such a file either (status ${r.status})`);

  console.log('# after a write every task shows what the index says (S5)');
  await projects('s5');
  const first = await create('s5', { title: 'First', spec: 'first' });
  const other = await create('s5', { title: 'Other', spec: 'other' });
  write(file('s5', 'specs/moved.md'), 'moved');
  write(indexPath('s5'), '{ damaged'); // damaged while running, repaired differently
  write(indexPath('s5'), JSON.stringify({ [other.id]: 'specs/moved.md' }));
  await create('s5', { title: 'Writes the index', spec: 'third' });
  ok((await get('s5', other.id)).specFile === 'specs/moved.md' && !(await get('s5', first.id)).specFile,
    'single reads follow the index that was written');

  console.log('# search and handoff see a repaired index too (S9)');
  for (const [label, look] of [
    ['search', async (project, task) => {
      const found = await api('GET', `/search?q=has:spec&project=${project}`);
      return found.body?.tasks?.some(t => t.id === task.id && t.specFile === task.specFile);
    }],
    ['handoff', async (project, task) => {
      const found = await api('GET', `/projects/${project}/tasks/${task.id}/handoff?format=json`);
      return found.body?.spec === 'seen text';
    }],
  ]) {
    const project = `first-${label}`;
    await projects(project);
    const task = await create(project, { title: 'Seen', spec: 'seen text' });
    const text = fs.readFileSync(indexPath(project), 'utf8');
    await restart(() => fs.writeFileSync(indexPath(project), text.slice(0, -3)));
    fs.writeFileSync(indexPath(project), text);
    // The very first request after the repair.
    ok(await look(project, task), `${label} re-reads the index on its own`);
  }

  console.log('# coarse file times never give two contents one version (S2)');
  await restart(null, { FLOWBOARD_TEST_MTIME_STEP_MS: '3600000' });
  await projects('coarse');
  const tick = await create('coarse', { title: 'Tick', spec: 'aaaa' });
  const c1 = await version('coarse', tick.specFile);
  r = await put('coarse', tick.id, { content: 'bbbb', expectedVersion: c1 });
  const c2 = await version('coarse', tick.specFile);
  ok(r.status === 200 && r.body.version === c2 && c2 !== c1, 'same time, same length: the version still changes');
  r = await put('coarse', tick.id, { content: 'cccc', expectedVersion: c1 });
  ok(r.status === 409 && read('coarse', tick.specFile) === 'bbbb', `the old version is stale (status ${r.status})`);
  const listed2 = (await api('GET', '/projects/coarse/files')).body;
  ok(JSON.stringify(listed2).includes(`"version":"${c2}"`), 'the file list reports the same version as the read');
  fs.writeFileSync(file('coarse', tick.specFile), 'dddd'); // edited outside the API
  r = await put('coarse', tick.id, { content: 'eeee', expectedVersion: c2 });
  ok(r.status === 409 && read('coarse', tick.specFile) === 'dddd', `an edit made on disk is seen too (status ${r.status})`);
  r = await api('PUT', `/projects/coarse/files/${tick.specFile}`, { content: 'ffff', expectedVersion: c2 });
  ok(r.status === 409 && read('coarse', tick.specFile) === 'dddd', `and by the file API (status ${r.status})`);
  console.log('# nor do the 10 ms steps of exFAT');
  await restart(null, { FLOWBOARD_TEST_MTIME_STEP_MS: '10' });
  await projects('tenms');
  const step = await create('tenms', { title: 'Step', spec: 'aaaa' });
  const sameTick = () => fs.utimesSync(file('tenms', step.specFile), 1700000000.125, 1700000000.125);
  sameTick();
  const t1 = await version('tenms', step.specFile);
  fs.writeFileSync(file('tenms', step.specFile), 'bbbb');
  sameTick();
  const t2 = await version('tenms', step.specFile);
  ok(t1.split(':')[0] === t2.split(':')[0] && t1 !== t2, `two contents within one step have two versions (${t1} ${t2})`);
  r = await put('tenms', step.id, { content: 'cccc', expectedVersion: t1 });
  ok(r.status === 409 && read('tenms', step.specFile) === 'bbbb', `the old version is stale (status ${r.status})`);
  await restart();

  console.log('# a time that a tool rounded to the second does not make the list read the file');
  await projects('rounded');
  const set = await create('rounded', { title: 'Set', spec: 'aaaa' });
  fs.utimesSync(file('rounded', set.specFile), 1700000000, 1700000000);
  const stat = fs.statSync(file('rounded', set.specFile));
  ok(stat.ctimeMs % 10 !== 0, 'the temporary volume keeps fine change times (precondition)');
  const listedRounded = (await api('GET', '/projects/rounded/files')).body;
  const plain = `"version":"${stat.mtimeMs}:${stat.size}"`;
  ok(JSON.stringify(listedRounded).includes(plain), 'the file list names time and size only');
  ok(await version('rounded', set.specFile) === `${stat.mtimeMs}:${stat.size}`, 'and so does the read');

  console.log('# which volumes need the content in the version');
  let reads = 0;
  const times = (mtimeMs, ctimeMs) => {
    reads = 0;
    return fileVersion({ mtimeMs, ctimeMs, size: 4, isFile: () => true }, () => { reads++; return Buffer.from('aaaa'); });
  };
  for (const [volume, mtimeMs, ctimeMs] of [
    ['whole seconds (HFS+, ext3)', 1700000001000, 1700000001000],
    ['two seconds (FAT32)', 1700000002000, 1700000002000],
    ['10 ms (exFAT)', 1700000000120, 1700000000120],
    ['FAT with a finer change time (Linux)', 1700000002000, 1700000002730],
    ['no change time (FAT on Windows)', 1700000002000, -11644473600000],
  ]) ok(times(mtimeMs, ctimeMs).split(':').length === 3 && reads === 1, `${volume}: the content is part of it`);
  for (const [label, mtimeMs, ctimeMs] of [
    ['a rounded time set by a tool', 1700000000000, 1700000000123.456],
    ['fine times', 1700000000123.456, 1700000000123.456],
  ]) ok(times(mtimeMs, ctimeMs) === `${mtimeMs}:4` && reads === 0, `${label}: the file is not read`);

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
