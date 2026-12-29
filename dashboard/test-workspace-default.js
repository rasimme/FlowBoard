'use strict';

/**
 * T-567: started by hand, without OPENCLAW_WORKSPACE, every part of FlowBoard uses
 * the same workspace, so spec links survive a start with the variable and a start
 * from another program folder. What an earlier version left in the program folder
 * is taken over once, without replacing anything newer.
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isolatedEnvironment, reservePort } = require('./test-support/server-harness.js');

const REPO = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-workspace-default-'));

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n${e.stack}`); }
}

// A program folder of its own: the former place is found from where the program lies.
function programFolder(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'dashboard'), { recursive: true });
  for (const file of fs.readdirSync(__dirname)) {
    if (/\.(?:js|cjs|mjs)$/.test(file) && !file.startsWith('test-')) fs.copyFileSync(path.join(__dirname, file), path.join(dir, 'dashboard', file));
  }
  fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(dir, 'dashboard', 'package.json'));
  fs.symlinkSync(path.join(__dirname, 'node_modules'), path.join(dir, 'dashboard', 'node_modules'));
  for (const part of ['docs', 'snippets', 'templates', 'package.json']) fs.cpSync(path.join(REPO, part), path.join(dir, part), { recursive: true });
  return dir;
}

/** Run `fn` with a dashboard from `program`, as a user of `home` starts it. */
async function withDashboard({ program, home, workspace = null, env = {} }, fn) {
  const port = await reservePort();
  const paths = { workspace: workspace || '', projectsDir: '', dbPath: '', policyDir: '' };
  const settings = { ...isolatedEnvironment(process.env, paths, port), HOME: home, ...env };
  // An empty value is not the same as none for whoever looks for the name.
  for (const name of ['OPENCLAW_WORKSPACE', 'FLOWBOARD_PROJECTS_DIR', 'HZL_DB_PATH', 'FLOWBOARD_POLICY_LEDGER_DIR']) {
    if (!settings[name]) delete settings[name];
  }
  let logs = '';
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(program, 'dashboard'), env: settings, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs += chunk; });
  try {
    const deadline = Date.now() + 60000;
    while (!/\[hzl-service\] Ready/.test(logs) || !/Dashboard API running/.test(logs)) {
      assert.ok(child.exitCode === null && Date.now() < deadline, `the dashboard does not start\n${logs}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const api = async (method, url, body) => {
      const response = await fetch(`http://127.0.0.1:${port}/api${url}`, {
        method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const answer = await response.json();
      assert.ok(response.ok, `${method} ${url}: ${response.status} ${JSON.stringify(answer)}`);
      return answer;
    };
    return await fn({ api, logs: () => logs });
  } finally {
    if (child.exitCode === null) {
      const gone = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await gone;
    }
  }
}

function sql(home, statement) {
  const db = new DatabaseSync(path.join(workspaceOf(home), '.hzl', 'flowboard-cache.db'));
  try { return db.prepare(statement).all()[0]; } finally { db.close(); }
}

const newHome = name => {
  const home = path.join(root, name);
  fs.mkdirSync(path.join(home, '.openclaw', 'workspace', 'projects'), { recursive: true });
  return home;
};
const workspaceOf = home => path.join(home, '.openclaw', 'workspace');
const indexOf = projects => path.join(projects, 'demo', 'specs', '_index.json');
const ledgerOf = projects => path.join(projects, '.audit', 'policy-ledger.jsonl');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const records = file => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const put = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
const specOf = async (api, id) => (await api('GET', `/projects/demo/tasks/${id}`)).task.specFile;

async function run() {
  const program = programFolder('program');
  const another = programFolder('another-program');
  const inProgram = path.join(program, 'projects');

  console.log('# Started by hand: one workspace for all');
  const home = newHome('home');
  const inWorkspace = path.join(workspaceOf(home), 'projects');
  let spec = null;
  await withDashboard({ program, home }, async ({ api }) => {
    await api('POST', '/projects', { name: 'demo' });
    const { task } = await api('POST', '/projects/demo/tasks', { title: 'With a spec', spec: '# Spec\n' });
    spec = task.specFile;
    await check('links and ledger are in the workspace, nothing is in the program folder', async () => {
      assert.ok(spec);
      assert.deepEqual(readJson(indexOf(inWorkspace)), { [task.id]: spec });
      assert.equal(records(ledgerOf(inWorkspace)).length, 1);
      assert.equal(fs.existsSync(inProgram), false);
    });
  });
  await withDashboard({ program, home, workspace: workspaceOf(home) }, ({ api }) =>
    check('the link is there after a start with OPENCLAW_WORKSPACE', async () => assert.equal(await specOf(api, 'T-001'), spec)));
  await withDashboard({ program: another, home }, ({ api }) =>
    check('the link is there after a start from another program folder', async () => assert.equal(await specOf(api, 'T-001'), spec)));

  console.log('# What an earlier version left in the program folder');
  const later = newHome('later');
  const laterProjects = path.join(workspaceOf(later), 'projects');
  // T-001 and T-002 were linked by an earlier version; T-002 got another spec since.
  await withDashboard({ program: another, home: later, workspace: workspaceOf(later) }, async ({ api }) => {
    await api('POST', '/projects', { name: 'demo' });
    for (const title of ['One', 'Two', 'Three', 'Four']) await api('POST', '/projects/demo/tasks', { title });
  });
  const line = (id, extra = {}) => JSON.stringify({ version: 1, id, recordedAt: '2026-12-01T00:00:00.000Z', project: 'demo', decision: 'allowed', ...extra });
  const formerIndex = JSON.stringify({ 'T-001': 'specs/T-001-one.md', 'T-002': 'specs/T-002-former.md', 'T-004': 'specs/T-004-reused.md', 'T-099': 'specs/T-099-gone.md' }, null, 2);
  const formerLedger = `${line('a')}\n${line('b', { reason: 'former' })}\n{"id":"torn`;
  put(indexOf(inProgram), formerIndex);
  // Written before there was this T-004: another task had the id then.
  const { created_at: made } = sql(later, "SELECT created_at FROM tasks_current WHERE title = 'Four'");
  const before = new Date(Date.parse(made) - 1);
  sql(later, `UPDATE tasks_current SET created_at = '2026-01-01T00:00:00.000Z' WHERE title <> 'Four'`);
  fs.utimesSync(indexOf(inProgram), before, before);
  put(path.join(inProgram, 'stranger', 'specs', '_index.json'), '{"T-001":"specs/T-001.md"}');
  put(ledgerOf(inProgram), formerLedger);
  put(indexOf(laterProjects), JSON.stringify({ 'T-002': 'specs/T-002-newer.md' }));
  const own = records(ledgerOf(laterProjects));
  put(ledgerOf(laterProjects), `${own.map(JSON.stringify).join('\n')}\n${line('b', { reason: 'newer' })}`); // no newline at the end

  await withDashboard({ program, home: later, workspace: workspaceOf(later) }, ({ api }) =>
    check('with OPENCLAW_WORKSPACE nothing is taken over', async () => {
      assert.equal(await specOf(api, 'T-001'), null);
      assert.deepEqual(readJson(indexOf(laterProjects)), { 'T-002': 'specs/T-002-newer.md' });
      assert.equal(records(ledgerOf(laterProjects)).length, own.length + 1);
    }));

  put(indexOf(laterProjects), '{ damaged');
  await withDashboard({ program, home: later }, ({ logs }) =>
    check('a damaged index in the workspace stays as it is and is tried again', async () => {
      assert.equal(fs.readFileSync(indexOf(laterProjects), 'utf8'), '{ damaged');
      assert.match(logs(), /links of project "demo": not taken over/);
    }));
  put(indexOf(laterProjects), JSON.stringify({ 'T-002': 'specs/T-002-newer.md' }));

  await withDashboard({ program, home: later }, async ({ api }) => {
    await check('missing links are taken over, a newer one stays', async () => {
      assert.deepEqual(readJson(indexOf(laterProjects)), { 'T-001': 'specs/T-001-one.md', 'T-002': 'specs/T-002-newer.md' });
      assert.equal(await specOf(api, 'T-001'), 'specs/T-001-one.md');
      assert.equal(await specOf(api, 'T-002'), 'specs/T-002-newer.md');
      assert.equal(fs.existsSync(path.join(laterProjects, 'stranger')), false, 'a project this board does not have is left alone');
      assert.equal(await specOf(api, 'T-004'), null, 'a task that came later has only the same id');
    });
    await check('missing ledger records are added behind the ones that are there', async () => {
      const now = records(ledgerOf(laterProjects));
      assert.deepEqual(now.slice(0, own.length), own);
      assert.deepEqual(now.slice(own.length).map(({ id, reason }) => [id, reason]), [['b', 'newer'], ['a', undefined]]);
      assert.equal(fs.statSync(ledgerOf(laterProjects)).mode & 0o777, 0o600);
    });
    await check('the former files are unchanged', async () => {
      assert.equal(fs.readFileSync(indexOf(inProgram), 'utf8'), formerIndex);
      assert.equal(fs.readFileSync(ledgerOf(inProgram), 'utf8'), formerLedger);
    });
    await api('DELETE', '/projects/demo/tasks/T-003'); // the board goes on working
  });

  put(indexOf(laterProjects), JSON.stringify({ 'T-002': 'specs/T-002-newer.md' })); // the link of T-001 was removed since
  await withDashboard({ program, home: later }, ({ api }) =>
    check('it happens once: a link that was removed since does not come back', async () => {
      assert.equal(await specOf(api, 'T-001'), null);
      assert.deepEqual(readJson(indexOf(laterProjects)), { 'T-002': 'specs/T-002-newer.md' });
    }));
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
