'use strict';

// T-538 (CWE-22): the file API authorizes the RESOLVED path for writes and
// deletes. The editable-area check (context/, specs/) used to run on the raw
// route string, so a dot segment after the area prefix reached control files
// such as PROJECT.md. Requests below go out over raw http.request so the client
// does not normalize dot segments before the server sees them.

const { spawn } = require('child_process');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = __dirname;
const PORT = 18873;
const PROJECT = 'path-guard';

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

function raw(method, rawPath, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, method, path: rawPath,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status: res.statusCode, body: json }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
async function waitForServer(child) {
  const t = Date.now();
  while (Date.now() - t < 10000) {
    if (child.exitCode !== null) throw new Error(`dashboard exited early with ${child.exitCode}`);
    try { if ((await raw('GET', '/api/health')).status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('dashboard did not become ready');
}

async function run() {
  console.log('# file API path guard (T-538)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-pathguard-'));
  fs.mkdirSync(path.join(tmp, 'workspace/projects'), { recursive: true });
  const projectsDir = path.join(tmp, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, FLOWBOARD_PORT: String(PORT), FLOWBOARD_HOST: '127.0.0.1',
      OPENCLAW_WORKSPACE: path.join(tmp, 'workspace'), FLOWBOARD_PROJECTS_DIR: projectsDir,
      HZL_DB_PATH: path.join(tmp, 'fb.db'), NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_TOKENS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  try {
    await waitForServer(child);
    const P = `/api/projects/${PROJECT}`;
    ok((await raw('POST', '/api/projects', { name: PROJECT })).status < 300, 'project created');
    const pdir = path.join(projectsDir, PROJECT);
    const SENTINEL = '# sentinel control file\n';
    const controls = ['PROJECT.md', 'AGENTS.md', 'PROJECT-RULES.md', 'canvas.json'];
    const seed = () => { for (const f of controls) fs.writeFileSync(path.join(pdir, f), SENTINEL); };
    const intact = () => controls.every(f => fs.existsSync(path.join(pdir, f)) && fs.readFileSync(path.join(pdir, f), 'utf8') === SENTINEL);
    seed();
    fs.mkdirSync(path.join(pdir, 'context'), { recursive: true });
    fs.mkdirSync(path.join(pdir, 'specs'), { recursive: true });

    // Traversal-shaped paths: none may reach a control file, for write or delete.
    const attacks = [
      'context/../PROJECT.md',
      'specs/../AGENTS.md',
      'context/..%2fPROJECT.md',
      'context/..%2FPROJECT-RULES.md',
      'context/%2e%2e/PROJECT.md',
      'context/%2E%2E/canvas.json',
      'specs/%2e%2e%2fAGENTS.md',
      'context/a/../../PROJECT.md',
      'context/./../PROJECT.md',
      'context/..\\PROJECT.md',
      'context/..%5cPROJECT.md',
      'context%2f..%2fPROJECT.md',
      'context/',
      'specs/',
      'context',
      'context//PROJECT.md',
      'context/%00x.md',
      'Context/../PROJECT.md',
      'CONTEXT/x.md',
      'Specs/x.md',
      'specs/_index.json',
    ];
    for (const a of attacks) {
      const put = await raw('PUT', `${P}/files/${a}`, { content: 'pwned' });
      ok(put.status >= 400 && intact(), `PUT ${a} → refused (status ${put.status}), control files intact`);
      seed();
      const del = await raw('DELETE', `${P}/files/${a}`);
      ok(del.status >= 400 && intact(), `DELETE ${a} → refused (status ${del.status}), control files intact`);
      seed();
    }
    // Double-encoded dots decode once to a literal name: they must never act as
    // traversal, so the write stays inside context/ and control files are intact.
    for (const a of ['context/%252e%252e/PROJECT.md', 'context/%252e%252e%252fPROJECT.md']) {
      const put = await raw('PUT', `${P}/files/${a}`, { content: 'pwned' });
      ok(intact() && fs.readFileSync(path.join(pdir, 'PROJECT.md'), 'utf8') === SENTINEL, `PUT ${a} does not traverse (status ${put.status}), control files intact`);
      fs.rmSync(path.join(pdir, 'context', '%2e%2e'), { recursive: true, force: true });
      fs.rmSync(path.join(pdir, 'context', '%2e%2e%2fPROJECT.md'), { force: true });
      seed();
    }
    ok(!fs.existsSync(path.join(pdir, 'context', 'a')), 'no stray directory created by a refused nested write');

    // Symlink escapes: an editable area or a subdirectory that points elsewhere.
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, path.join(pdir, 'context', 'out'));
    let r = await raw('PUT', `${P}/files/context/out/x.md`, { content: 'pwned' });
    ok(r.status === 403 && !fs.existsSync(path.join(outside, 'x.md')), `PUT through a symlinked subdirectory leaving the project → 403 (status ${r.status})`);
    fs.symlinkSync(pdir, path.join(pdir, 'context', 'root'));
    r = await raw('PUT', `${P}/files/context/root/PROJECT.md`, { content: 'pwned' });
    ok(r.status === 403 && intact(), `PUT through a symlink to the project root → 403 (status ${r.status})`);
    r = await raw('DELETE', `${P}/files/context/root/AGENTS.md`);
    ok(r.status === 403 && intact(), `DELETE through a symlink to the project root → 403 (status ${r.status})`);
    fs.unlinkSync(path.join(pdir, 'context', 'out'));
    fs.unlinkSync(path.join(pdir, 'context', 'root'));
    // A whole area replaced by a symlink to the project root.
    fs.renameSync(path.join(pdir, 'specs'), path.join(pdir, 'specs.real'));
    fs.symlinkSync('.', path.join(pdir, 'specs'));
    r = await raw('PUT', `${P}/files/specs/PROJECT.md`, { content: 'pwned' });
    ok(r.status === 403 && intact(), `PUT via an area directory symlinked to the project root → 403 (status ${r.status})`);
    fs.unlinkSync(path.join(pdir, 'specs'));
    fs.renameSync(path.join(pdir, 'specs.real'), path.join(pdir, 'specs'));

    // Context upload: flat names only, same resolved-path authorization.
    for (const filename of ['../PROJECT.md', '..', 'a/b.md', 'x\\y.md', '.hidden.md']) {
      r = await raw('POST', `${P}/files/context`, { filename, content: 'pwned' });
      ok(r.status >= 400 && intact(), `context upload "${filename}" → refused (status ${r.status})`);
    }
    r = await raw('POST', `${P}/files/context`, { filename: 'upload.md', content: '# up' });
    ok(r.status === 200 && fs.readFileSync(path.join(pdir, 'context', 'upload.md'), 'utf8') === '# up', 'legitimate context upload still works');

    // Legitimate edits and deletes keep working.
    r = await raw('PUT', `${P}/files/context/notes.md`, { content: '# notes' });
    ok(r.status === 200 && fs.readFileSync(path.join(pdir, 'context', 'notes.md'), 'utf8') === '# notes', 'PUT context/notes.md → 200');
    r = await raw('PUT', `${P}/files/specs/T-1/spec.md`, { content: '# spec' });
    ok(r.status === 200 && fs.readFileSync(path.join(pdir, 'specs', 'T-1', 'spec.md'), 'utf8') === '# spec', 'PUT specs/T-1/spec.md → 200 (nested dir created)');
    r = await raw('PUT', `${P}/files/context/my%20notes.md`, { content: '# spaced' });
    ok(r.status === 200 && fs.existsSync(path.join(pdir, 'context', 'my notes.md')), 'PUT with an encoded space → 200');
    r = await raw('DELETE', `${P}/files/context/notes.md`);
    ok(r.status === 200 && !fs.existsSync(path.join(pdir, 'context', 'notes.md')), 'DELETE context/notes.md → 200');
    r = await raw('DELETE', `${P}/files/specs/T-1/spec.md`);
    ok(r.status === 200 && !fs.existsSync(path.join(pdir, 'specs', 'T-1', 'spec.md')), 'DELETE specs/T-1/spec.md → 200');
    r = await raw('PUT', `${P}/files/AGENTS.md`, { content: 'pwned' });
    ok(r.status === 403 && intact(), 'PUT AGENTS.md (root) → 403');

    // Task delete removes the linked spec only inside an editable area.
    const task = (await raw('POST', `${P}/tasks`, { title: 'linked to control file', status: 'open' })).body?.task;
    ok(task && task.id, 'task created');
    for (const bad of ['PROJECT.md', 'context/../PROJECT.md', 'context/%2e%2e/PROJECT.md', 'specs/_index.json', '/etc/passwd', '../../etc/passwd', 'context', 'AGENTS.md']) {
      r = await raw('PUT', `${P}/tasks/${task.id}`, { specFile: bad });
      ok(r.status === 400, `task specFile "${bad}" → 400 (status ${r.status})`);
    }
    r = await raw('PUT', `${P}/tasks/${task.id}`, { specFile: 'context/../PROJECT.md' });
    ok(r.status === 400 && /specs\/ or context\//.test(r.body?.error || ''), 'specFile rejection names the allowed areas');
    r = await raw('DELETE', `${P}/tasks/${task.id}`);
    ok(r.status === 200 && intact(), `deleting a task whose link was refused leaves PROJECT.md in place (status ${r.status})`);
    // A valid link into context/ is normalized and accepted; clearing works.
    fs.writeFileSync(path.join(pdir, 'context', 'linked.md'), '# linked');
    const linkTask = (await raw('POST', `${P}/tasks`, { title: 'context link', status: 'open' })).body?.task;
    r = await raw('PUT', `${P}/tasks/${linkTask.id}`, { specFile: 'context/linked.md' });
    ok(r.status === 200 && r.body?.task?.specFile === 'context/linked.md', `specFile context/linked.md accepted (status ${r.status})`);
    r = await raw('PUT', `${P}/tasks/${linkTask.id}`, { specFile: null });
    ok(r.status === 200 && !r.body?.task?.specFile, 'specFile can be cleared with null');
    await raw('DELETE', `${P}/tasks/${linkTask.id}`);

    // Index file is not writable/deletable through the file API.
    r = await raw('PUT', `${P}/files/specs/_index.json`, { content: '{"T-1":"PROJECT.md"}' });
    ok(r.status >= 400 && r.status < 500, `PUT specs/_index.json refused (status ${r.status})`);
    r = await raw('DELETE', `${P}/files/specs/_index.json`);
    ok(r.status >= 400 && r.status < 500, `DELETE specs/_index.json refused (status ${r.status})`);

    // PUT on an existing directory is a client error, not a 500.
    fs.mkdirSync(path.join(pdir, 'context', 'sub'), { recursive: true });
    r = await raw('PUT', `${P}/files/context/sub`, { content: 'x' });
    ok(r.status >= 400 && r.status < 500, `PUT on an existing directory → 4xx (status ${r.status})`);

    // specExists must not probe outside the editable areas: a linked spec that
    // is (or becomes) a symlink to a file outside the project reports false.
    fs.writeFileSync(path.join(tmp, 'outside-file.txt'), 'secret');
    fs.writeFileSync(path.join(pdir, 'context', 'probe.md'), '# probe');
    const probeTask = (await raw('POST', `${P}/tasks`, { title: 'probe', status: 'open' })).body?.task;
    r = await raw('PUT', `${P}/tasks/${probeTask.id}`, { specFile: 'context/probe.md' });
    ok(r.status === 200 && r.body?.task?.specExists === true, 'specExists true for a regular linked file');
    fs.unlinkSync(path.join(pdir, 'context', 'probe.md'));
    fs.symlinkSync(path.join(tmp, 'outside-file.txt'), path.join(pdir, 'context', 'probe.md'));
    r = await raw('GET', `${P}/tasks`);
    const probed = (r.body?.tasks || []).find(t => t.id === probeTask.id);
    ok(probed && probed.specExists === false, `specExists is false for a link resolving outside the project (got ${probed && probed.specExists})`);
    r = await raw('POST', `${P}/specs/${probeTask.id}`, {});
    ok(r.status === 200 && /^specs\//.test(r.body?.specFile || '') && fs.readFileSync(path.join(tmp, 'outside-file.txt'), 'utf8') === 'secret', 'spec scaffold replaces the outside-pointing link without touching the target');
    fs.unlinkSync(path.join(pdir, 'context', 'probe.md'));
    await raw('DELETE', `${P}/tasks/${probeTask.id}`);
    ok(intact(), 'control files intact after probing');
    const specTask = (await raw('POST', `${P}/tasks`, { title: 'with spec', status: 'open' })).body?.task;
    r = await raw('POST', `${P}/specs/${specTask.id}`, {});
    ok(r.status === 200 && /^specs\/[^/]+\.md$/.test(r.body?.specFile || '') && fs.existsSync(path.join(pdir, r.body.specFile)), `spec scaffold writes into specs/ (${r.body?.specFile})`);
    const specRel = r.body.specFile;
    r = await raw('DELETE', `${P}/tasks/${specTask.id}`);
    ok(r.status === 200 && !fs.existsSync(path.join(pdir, specRel)), 'deleting a task removes its spec in specs/');
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Gateway passthrough: the same shapes never pass the allow-list gate.
  const p = await import(pathToFileURL(path.join(ROOT, '..', 'openclaw', 'api-passthrough.js')).href);
  const gate = (method, rawPath) => p.checkApiRequest({ method, path: rawPath }, { allowWrite: true });
  for (const a of ['context/../PROJECT.md', 'specs/../AGENTS.md', 'context/..%2fPROJECT.md', 'context/%2e%2e/PROJECT.md',
    'context/a/../../PROJECT.md', 'context/..\\PROJECT.md', 'context/..%5cPROJECT.md']) {
    for (const method of ['PUT', 'DELETE']) {
      const res = gate(method, `/api/projects/${PROJECT}/files/${a}`);
      ok(res.ok === false, `passthrough ${method} ${a} → refused (${res.code})`);
    }
  }
  ok(gate('PUT', `/api/projects/${PROJECT}/files/context/notes.md`).ok === true, 'passthrough PUT context/notes.md → forwarded');
  ok(gate('DELETE', `/api/projects/${PROJECT}/files/specs/T-1/spec.md`).ok === true, 'passthrough DELETE specs/T-1/spec.md → forwarded');

  if (fail && stderr) console.log(stderr.split('\n').slice(-20).join('\n'));
  console.log(`\n${fail ? '❌' : '✅'} file path guard: ${pass} passed, ${fail} failed`);
  if (fail) { for (const f of failures) console.log(`  - ${f}`); process.exit(1); }
}

run().catch((err) => { console.error(err); process.exit(1); });
