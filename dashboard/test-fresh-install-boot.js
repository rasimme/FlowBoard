'use strict';

// T-407 — A fresh install whose projects dir does not exist yet must still boot.
// m005 writes a legacy-redirect symlink into the projects dir; if nothing
// creates that dir first, fs.symlinkSync throws ENOENT and the server refuses
// to start. The existing test-migrations-boot.js pre-creates the dir, so it
// never caught this. Here we deliberately leave the projects dir absent.
//
// T-556 — Neither may it need <workspace>/projects, which nothing creates when
// FLOWBOARD_PROJECTS_DIR names a directory of its own.

const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { reservePort } = require('./test-support/server-harness.js');

const ROOT = __dirname;

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

// The port answers before the start is over. What follows the last migration runs
// without a pause, so an answer after "Ready" comes from a server that made it.
async function hasStarted(child, port, readLogs) {
  const deadline = Date.now() + 60000;
  while (child.exitCode === null && Date.now() < deadline) {
    if (/\[hzl-service\] Ready/.test(readLogs())) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/projects`, { signal: AbortSignal.timeout(5000) });
        if (response.ok) return true;
      } catch { /* not listening yet, or gone */ }
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return false;
}

async function boot(prepare, check) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-fresh-'));
  const workspace = path.join(tempRoot, 'workspace');
  const projectsDir = path.join(tempRoot, 'projects');
  const port = await reservePort();
  let logs = '';
  let child = null;
  try {
    prepare({ workspace, projectsDir });
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        FLOWBOARD_PORT: String(port), FLOWBOARD_HOST: '127.0.0.1',
        OPENCLAW_WORKSPACE: workspace, FLOWBOARD_PROJECTS_DIR: projectsDir,
        HZL_DB_PATH: path.join(tempRoot, 'fb.db'),
        NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_TOKENS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', d => { logs += d.toString(); });
    child.stderr.on('data', d => { logs += d.toString(); });
    const before = fail;
    ok(await hasStarted(child, port, () => logs), 'the server starts and answers');
    ok(!/\[migrations\] FAILED|Startup failed/.test(logs), 'nothing fails on the way');
    await check({ workspace, projectsDir, port });
    if (fail > before) console.log(logs.split('\n').slice(-12).join('\n'));
  } finally {
    child?.kill();
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
}

async function run() {
  console.log('# The projects dir is missing (T-407)');
  await boot(({ workspace }) => fs.mkdirSync(workspace, { recursive: true }),
    ({ projectsDir }) => ok(fs.existsSync(projectsDir), 'projects dir is created during startup'));

  console.log('# A projects dir of its own, and an empty workspace (T-556)');
  await boot(({ workspace, projectsDir }) => {
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(path.join(projectsDir, 'mine'), { recursive: true });
    fs.writeFileSync(path.join(projectsDir, 'mine', 'PROJECT.md'), '# Mine\n');
  }, async ({ workspace, projectsDir, port }) => {
    ok(!fs.existsSync(path.join(workspace, 'projects')), 'the workspace got no second projects dir');
    ok(fs.readFileSync(path.join(projectsDir, 'mine', 'PROJECT.md'), 'utf8') === '# Mine\n', 'what is in the projects dir stays');
    const created = await fetch(`http://127.0.0.1:${port}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'fresh' }),
    }).catch(() => null);
    ok(created?.ok && fs.existsSync(path.join(projectsDir, 'fresh')), 'a new project is created in the projects dir');
  });

  if (fail === 0) console.log(`\n✅ All ${pass} checks passed`);
  else { console.log(`\n❌ ${fail} failed, ${pass} passed`); failures.forEach(f => console.log('  - ' + f)); }
  process.exit(fail > 0 ? 1 : 0);
}
run().catch(e => { console.error(e); process.exit(1); });
