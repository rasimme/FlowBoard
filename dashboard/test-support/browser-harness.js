'use strict';

// Reusable browser-E2E harness for FlowBoard dashboard tests (T-384).
//
// Spins up the real built dashboard (server.js on a temp DB + projects dir),
// drives it in a headless browser via puppeteer-core, and tears it all
// down — so a test can assert what the React app ACTUALLY renders, not just
// the underlying logic/API. Extracted from the per-test boilerplate that the
// canvas + dashboard-shell browser tests each duplicated.
//
// Usage:
//
//   const { withDashboard, reporter } = require('./test-support/browser-harness.js');
//   const r = reporter('My feature (T-123)');
//   await withDashboard(async ({ api, page, base }) => {
//     await api('POST', '/projects', { name: 'p' });
//     await page.goto(`${base}/?agentId=tester`, { waitUntil: 'networkidle2' });
//     r.ok(await page.$('.app'), 'app shell mounts');
//   });
//   r.done(); // prints summary + process.exit
//
// Requires a prior `npx vite build` (dist/) and a browser, see BROWSER. When either is
// missing, that is a failure in CI (`CI` is set); elsewhere the test is skipped, and its
// last line says `NOT TESTED` (T-543-31).

const { spawn, execFileSync } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { reservePort } = require('./server-harness.js');

const ROOT = path.resolve(__dirname, '..'); // the dashboard/ dir (server.js, dist/)
const CLEANUP_TIMEOUT_MS = 2000;

/**
 * The browser of all tests (T-543-31): the first of these that is there, or the one
 * `FLOWBOARD_TEST_BROWSER` names. `none` leaves the browser tests out on purpose, which is
 * the only way to do without them in CI.
 */
const PLACES = {
  darwin: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: [
    '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ],
}[process.platform] || [];
const LEFT_OUT = process.env.FLOWBOARD_TEST_BROWSER === 'none';
const BROWSER = LEFT_OUT ? null : process.env.FLOWBOARD_TEST_BROWSER || PLACES.find(file => fs.existsSync(file)) || null;

/** The key for shortcuts, and for a click that opens a new tab. */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/**
 * Why no browser test can run here, or null. In CI it throws instead, unless they are left
 * out on purpose. A test with parts that need no browser asks this itself.
 */
function noBrowser() {
  if (LEFT_OUT) return 'left out here, FLOWBOARD_TEST_BROWSER is `none`. `npm run test:browser` runs it';
  const why = BROWSER && fs.existsSync(BROWSER)
    ? (fs.existsSync(path.join(ROOT, 'dist', 'index.html')) ? null : 'the dashboard is not built: run `npx vite build` in dashboard/')
    : `there is no browser${BROWSER ? ` at ${BROWSER}` : ''}: install Microsoft Edge, or name a Chromium in FLOWBOARD_TEST_BROWSER`;
  if (why && process.env.CI) throw new Error(`NOT TESTED: ${why}`);
  return why;
}

/** Ends a test that is nothing without a browser, if there is none. */
function needBrowser(title) {
  const why = noBrowser();
  if (why) skipTest(title, why);
}

function skipTest(title, why) {
  console.log(`# ${title}\n${LEFT_OUT ? '  skip -' : '⚠️  NOT TESTED:'} ${why}`);
  process.exit(0);
}

function reporter(title) {
  let pass = 0, fail = 0;
  const failures = [];
  const missing = [];
  return {
    ok(cond, msg) {
      if (cond) { pass++; console.log(`  ok - ${msg}`); }
      else { fail++; failures.push(msg); console.log(`  not ok - ${msg}`); }
    },
    /**
     * A part that cannot run here (T-543-26), such as the page inside OpenClaw without its
     * build. In CI (`CI` is set) that is a failure. Elsewhere the last lines say it, after the
     * result, so that nobody takes the run for a complete one.
     */
    missing(what) {
      if (process.env.CI) { this.ok(false, `NOT TESTED: ${what}`); return; }
      missing.push(what);
      console.log(`  skip - ${what}`);
    },
    skip(reason) { skipTest(title, reason); },
    done() {
      if (fail === 0) console.log(`\n✅ ${title}: all ${pass} checks passed`);
      else { console.log(`\n❌ ${title}: ${fail} failed, ${pass} passed`); failures.forEach(f => console.log(`  - ${f}`)); }
      for (const what of missing) console.log(`⚠️  NOT TESTED: ${what}`);
      process.exit(fail > 0 ? 1 : 0);
    },
    get pass() { return pass; },
    get fail() { return fail; },
  };
}

// A server that fails ends, and that is noticed at once. So the limit only ends a run
// that hangs, and is no measure of the computer: with many tests at the same time a
// start that takes 0.3 seconds alone was seen to take over 7. For the same reason an
// answer is not given up after a moment, or a busy server never gets to give one.
async function waitForServer(base, child, timeoutMs = 120000) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`dashboard server exited early (${child.exitCode ?? child.signalCode})`);
    try { if ((await fetch(base + '/api/health', { signal: AbortSignal.timeout(10000) })).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('dashboard server did not become ready');
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function descendantsOf(pid) {
  if (!pid || process.platform === 'win32') return [];
  try {
    const rows = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' });
    const children = new Map();
    for (const line of rows.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
      if (!match) continue;
      const childPid = Number(match[1]);
      const parentPid = Number(match[2]);
      if (!children.has(parentPid)) children.set(parentPid, []);
      children.get(parentPid).push(childPid);
    }
    const found = [];
    const pending = [pid];
    while (pending.length) {
      const parent = pending.pop();
      for (const child of children.get(parent) || []) {
        found.push(child);
        pending.push(child);
      }
    }
    return found;
  } catch {
    return [];
  }
}

function signalTree(pid, signal) {
  if (!pid) return;
  // Kill descendants first.  The browser's crashpad/helper processes can otherwise
  // become orphaned when the browser parent is force-killed after a hung CDP
  // close attempt.
  for (const child of descendantsOf(pid).reverse()) {
    try { process.kill(child, signal); } catch {}
  }
  try { process.kill(pid, signal); } catch {}
}

async function waitForExit(pid, timeoutMs = CLEANUP_TIMEOUT_MS) {
  if (!pid) return;
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function stopProcessTree(child, timeoutMs = CLEANUP_TIMEOUT_MS) {
  if (!child?.pid) return;
  const pid = child.pid;
  if (!isAlive(pid)) return;
  signalTree(pid, 'SIGTERM');
  await waitForExit(pid, timeoutMs);
  if (isAlive(pid)) {
    signalTree(pid, 'SIGKILL');
    await waitForExit(pid, timeoutMs);
  }
}

async function closeBrowser(browser, timeoutMs = CLEANUP_TIMEOUT_MS) {
  if (!browser) return;
  const browserProcess = typeof browser.process === 'function' ? browser.process() : null;
  const browserPid = browserProcess?.pid;
  // Capture helpers before a normal close can orphan them; this list is only
  // ever used for the browser process created by this harness.
  const trackedPids = browserPid ? [browserPid, ...descendantsOf(browserPid)] : [];
  let closed = false;
  try {
    await Promise.race([
      Promise.resolve().then(() => browser.close()).catch(() => null),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    closed = !isAlive(browserPid);
  } catch {}

  if (!closed && typeof browser.disconnect === 'function') {
    try { browser.disconnect(); } catch {}
  }
  if (!closed && browserPid) {
    signalTree(browserPid, 'SIGTERM');
    await waitForExit(browserPid, timeoutMs);
  }
  if (!closed && browserPid && isAlive(browserPid)) {
    signalTree(browserPid, 'SIGKILL');
    await waitForExit(browserPid, timeoutMs);
  }
  // Helpers may have re-parented while the browser was closing.  Reap the
  // exact PIDs captured above so a successful test cannot leak browser/crashpad.
  for (const pid of trackedPids.reverse()) {
    if (isAlive(pid)) {
      try { process.kill(pid, 'SIGKILL'); } catch {}
      await waitForExit(pid, 250);
    }
  }
}

/**
 * Boot a throwaway dashboard, hand a fn `{ api, page, base, ROOT }`, tear down.
 * If the browser prerequisites are missing, returns { skipped: true } without
 * running fn (the caller should reporter.skip()). In CI it throws, see noBrowser.
 *
 * @param {(ctx: {api, page, base, ROOT}) => Promise<void>} fn
 * @param {{ port?: number, viewport?: {width,height}, env?: Record<string,string> }} [opts]
 */
async function withDashboard(fn, opts = {}) {
  const reason = noBrowser();
  if (reason) return { skipped: true, reason };
  // A fixed default port here (T-496) broke ~10 tests whenever something else
  // locally happened to be listening on it — reserve a free one instead, but
  // still honor an explicit opts.port for callers that need a stable address.
  const port = opts.port || await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-e2e-'));
  fs.mkdirSync(path.join(tmp, 'ws', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'projects'), { recursive: true });

  const spawnServer = () => spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, FLOWBOARD_PORT: String(port), FLOWBOARD_HOST: '127.0.0.1',
      OPENCLAW_WORKSPACE: path.join(tmp, 'ws'), FLOWBOARD_PROJECTS_DIR: path.join(tmp, 'projects'),
      HZL_DB_PATH: path.join(tmp, 'fb.db'), NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_TOKENS: '',
      ...opts.env },
    stdio: 'ignore',
  });
  let child = spawnServer();

  // Stop the server, let `whileDown` change its data on disk, start it again.
  const restart = async (whileDown) => {
    await stopProcessTree(child);
    await whileDown?.({ dbPath: path.join(tmp, 'fb.db') });
    child = spawnServer();
    await waitForServer(base, child);
  };

  const api = async (m, p, b) => {
    const res = await fetch(`${base}/api${p}`, {
      method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  let browser = null;
  try {
    await waitForServer(base, child);
    const puppeteer = require('puppeteer-core');
    // The first start on a computer that has just been set up can take over half a minute.
    browser = await puppeteer.launch({ executablePath: BROWSER, headless: 'new', args: ['--no-sandbox'], timeout: 120000 });
    const page = await browser.newPage();
    await page.setViewport(opts.viewport || { width: 1400, height: 900 });
    await fn({ api, page, base, ROOT, restart });
    return { skipped: false };
  } finally {
    await closeBrowser(browser);
    await stopProcessTree(child);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

/** Open the project list of a narrow window: it lies over the page there and is closed at first (T-543-20). */
async function openProjectList(page) {
  await page.click('button[title="Toggle sidebar"], button[title="Toggle project list"]');
  await page.waitForFunction(() => {
    const list = document.querySelector('#sidebar');
    return getComputedStyle(list).visibility === 'visible' && list.getAnimations().length === 0;
  }, { timeout: 15000 });
}

module.exports = {
  openProjectList,
  withDashboard,
  reporter,
  noBrowser,
  needBrowser,
  closeBrowser,
  stopProcessTree,
  waitForServer,
  BROWSER,
  MOD,
  ROOT,
};
