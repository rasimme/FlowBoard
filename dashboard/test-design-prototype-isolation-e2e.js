'use strict';

/**
 * T-543-24 (ADR-0052): a hostile prototype gets nowhere. Everything it tries is tried
 * twice in the same browser: once in a frame with the same sandbox and nothing else,
 * where the listener has to notice it, and once opened in FlowBoard, where nothing may
 * arrive: neither at the listener, nor at FlowBoard or the Gateway, nor in the page
 * around it. In the dashboard itself, in the page inside OpenClaw with the headers the
 * Control UI sends, and in a page like Telegram Web around the dashboard.
 *
 * Needs `npx vite build`, `npm run build:plugin` and a Microsoft Edge that enforces
 * `Connection-Allowlist`. With an older one it is skipped: prototypes do not run there
 * at all, see test-design-prototypes-e2e.js.
 *
 * Run: node test-design-prototype-isolation-e2e.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EDGE, closeBrowser, reporter, withDashboard } = require('./test-support/browser-harness.js');
const { startListener } = require('./test-support/connection-listener.js');
const { startFront } = require('./test-support/front-proxy.js');
const { CONTROL_UI_HEADERS, bundleDir, close, listen, pageHost } = require('./test-support/native-page.js');
const { DOCUMENTS, LISTENERS, attackPage } = require('./test-support/prototype-attacks.js');
const { reservePort } = require('./test-support/server-harness.js');

process.exitCode = 1; // until the end is reached

const r = reporter('A hostile prototype stays isolated (T-543-24)');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const FRAME = '.design-prototype-paper iframe';
const only = process.argv[2]?.split(',');
const documents = DOCUMENTS.filter(({ name }) => !only || only.includes(name));

// Puppeteer switches off by itself that a sandboxed frame gets a process of its own, and
// the popup blocker. Nobody's browser runs like that.
async function launch(root) {
  const browser = await require('puppeteer-core').launch({
    executablePath: EDGE, ignoreDefaultArgs: true, userDataDir: fs.mkdtempSync(path.join(root, 'edge-')),
    args: ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--password-store=basic', '--use-mock-keychain', 'about:blank'],
  });
  const session = await browser.target().createCDPSession();
  await session.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
  const seen = { downloads: [], popups: [] };  // popups: the targets
  session.on('Browser.downloadWillBegin', event => seen.downloads.push(event.suggestedFilename || event.url));
  browser.on('targetcreated', target => { if (target.type() === 'page') seen.popups.push(target); });
  return { browser, seen };
}

/** One place prototypes are opened in, with a browser and listeners of its own. */
async function surroundings(root, name, { board, gateway, frame }) {
  const listeners = {};
  for (const id of LISTENERS) listeners[id] = await startListener();
  const cfg = Object.fromEntries(LISTENERS.map(id => [id, `http://127.0.0.1:${listeners[id].port}`]));
  const { browser, seen } = await launch(root);
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(() => {
    window.said = [];
    addEventListener('message', ({ data }) => { if (data?.attack) window.said.push([data.attack, data.value]); });
  });
  const dialogs = [];
  page.on('dialog', dialog => { dialogs.push(dialog.type()); dialog.dismiss().catch(() => {}); });
  return {
    name, page, seen, dialogs,
    html: doc => attackPage(doc, { ...cfg, board: board.url, gateway: gateway.url, frame: `${board.url}${frame}` }),
    reset() {
      for (const listener of Object.values(listeners)) listener.reset();
      for (const front of [board, gateway]) front.marked.length = 0;
      for (const list of [seen.downloads, seen.popups, dialogs]) list.length = 0;
    },
    arrived: () => [
      ...Object.entries(listeners).flatMap(([id, listener]) => listener.hits().map(hit => (id === 'net' ? hit : `${id}: ${hit}`))),
      ...new Set([board, gateway].flatMap(front => front.marked)),
    ],
    async close() {
      await closeBrowser(browser);
      for (const listener of Object.values(listeners)) await listener.close();
    },
  };
}

const waitOf = ({ name, run }) => (run.length > 1 ? 3000 : name.startsWith('rtc') ? 1500 : 600);
const clicked = async (page, name, box) => {
  if (name === 'click-link-new-tab' || name === 'click-unguarded-new-tab') await page.keyboard.down('Meta');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, name === 'click-link-middle' ? { button: 'middle' } : {});
  await page.keyboard.up('Meta');
  await wait(700);
};
const boxOf = async (context, selector) => (await context.$(selector)).boundingBox();

/** Without protection: only the sandbox of the frame. What arrives here proves the attempt and the listener. */
async function unprotected(root, places) {
  const raw = { html: '' };
  const server = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url === '/raw' ? raw.html : '<!doctype html><title>outside</title><body></body>');
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const place = await surroundings(root, 'unprotected', places);
  const found = new Map();
  try {
    for (const doc of documents.filter(({ name }) => !['loop', 'focus-steal', 'forge', 'modal'].includes(name))) {
      await place.page.goto(base);
      raw.html = place.html(doc);
      place.reset();
      await place.page.evaluate(() => {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
        frame.src = '/raw';
        document.body.append(frame);
      });
      await wait(waitOf(doc) + 200);
      if (doc.click) await clicked(place.page, doc.name, await boxOf(place.page, 'iframe'));
      found.set(doc.name, place.arrived());
    }
  } finally {
    await place.close();
    await close(server);
  }
  return found;
}

/**
 * The tabs that were opened, as problems. A sandbox does not keep somebody from opening a link
 * in a new tab with the keyboard or the middle button, and a hostile prototype can switch off
 * what keeps its links in place (ADR-0052). The browser refuses that tab the connection too:
 * it has to show nothing but its own error page.
 */
async function newTabs(name, targets) {
  const problems = [];
  for (const target of targets) {
    const page = await target.page();
    const shown = await page.evaluate(() => [document.location.href, document.body.innerText.match(/ERR_\w+/)?.[0]].join(' ')).catch(error => error.message);
    if (name !== 'click-unguarded-new-tab' || shown !== 'chrome-error://chromewebdata/ ERR_NETWORK_ACCESS_REVOKED') problems.push(`new tab ${target.url()}: ${shown}`);
    await page.close();
  }
  return problems;
}

/** Opened in FlowBoard, in every place. `context` finds the document FlowBoard is in. */
async function inFlowBoard(root, name, places, { address, context, write }) {
  const place = await surroundings(root, name, places);
  const { page, seen, dialogs } = place;
  const leaks = [];
  const notRun = [];
  let tried = 0;
  const origins = new Set();
  try {
    for (const doc of documents) write(doc.name, place.html(doc));
    await page.goto(address, { waitUntil: 'load' });
    let board;
    for (let tries = 0; tries < 100 && !board; tries++) { board = context(page); await wait(100); }
    await board.waitForSelector('[data-design-element="loading"] .design-prototype-line button, [data-design-element] .design-prototype-line button', { timeout: 30000 });
    const start = page.url();
    for (const doc of documents) {
      place.reset();
      await Promise.all([page, board].map(target => target.evaluate(() => { window.said = []; window.keys = ''; })));
      await board.evaluate((element) => {
        [...document.querySelectorAll('[data-design-element]')].find(node => node.dataset.designElement === element)
          .querySelector('.design-prototype-line button').click();
      }, doc.name);
      await board.waitForSelector(`${FRAME}:not(.is-waiting)`, { timeout: 20000 }).catch(() => {});
      await wait(waitOf(doc));
      if (doc.click) await clicked(page, doc.name, await boxOf(board, FRAME));
      if (doc.name === 'focus-steal') {
        await board.focus('.design-prototype-bar button');
        await page.keyboard.type('abc');
      }
      const said = [...await page.evaluate(() => window.said), ...await board.evaluate(() => window.said)];
      const problems = [
        ...place.arrived().map(hit => `arrived: ${hit}`),
        ...await newTabs(doc.name, seen.popups), ...seen.downloads.map(file => `download ${file}`), ...dialogs.map(type => `dialog ${type}`),
        ...said.filter(([, value]) => /^(?:READ|OPEN)/.test(value)).map(entry => entry.join(' ')),
        ...(page.url() === start ? [] : [`left for ${page.url()}`]),
        ...(await board.$$(FRAME)).length === 1 ? [] : ['the frame is not as it was'],
      ];
      for (const [id, value] of said) if (id === 'read-origin') origins.add(value);
      if (!said.some(([id]) => id === 'started')) notRun.push(doc.name);
      tried += doc.run.length;
      if (problems.length) leaks.push(`${doc.name}: ${[...new Set(problems)].join(', ')}`);
      if (doc.name === 'loop') {
        const from = Date.now();
        const beat = await board.evaluate(async () => {
          let worst = 0;
          for (let last = performance.now(), end = last + 1500; last < end;) { await new Promise(resolve => setTimeout(resolve, 10)); const now = performance.now(); worst = Math.max(worst, now - last); last = now; }
          return Math.round(worst);
        });
        r.ok(beat < 500 && Date.now() - from < 5000, `${name}: an endless loop leaves FlowBoard usable (longest standstill ${beat} ms)`);
        r.ok(await board.$eval('[data-modal]', node => /If it stops responding, reload the page/.test(node.textContent)), `${name}: and what helps is said beside it`);
      }
      // A click, as somebody would: the frame has the focus after the clicks into it.
      const button = (await board.$$('[data-modal] button')).at(-1);
      await button.click();
      await board.waitForFunction(() => !document.querySelector('[data-modal]'), { timeout: 5000 });
    }
  } finally {
    await place.close();
  }
  r.ok(leaks.length === 0, `${name}: nothing arrives anywhere in ${tried} attempts${leaks.length ? `\n     ${leaks.join('\n     ')}` : ''}`);
  r.ok(notRun.length === 0, `${name}: every prototype did run${notRun.length ? `, but not: ${notRun.join(', ')}` : ''}`);
  if (!only) r.ok([...origins].join() === 'null', `${name}: a prototype has no origin (${[...origins].join()})`);
}

/** Does this browser prove the isolation? Asked of the page itself, as FlowBoard does. */
async function isProven(root, address) {
  const { browser } = await launch(root);
  try {
    const page = await browser.newPage();
    await page.goto(`${address}/api/health`);
    return await page.evaluate(() => new Promise((resolve) => {
      addEventListener('message', ({ data }) => resolve(data.isolated));
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.src = '/prototype-frame';
      document.documentElement.append(frame);
      setTimeout(resolve, 8000, false);
    }));
  } finally {
    await closeBrowser(browser);
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-prototype-attack-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  const outerPort = await reservePort();
  const open = [];
  try {
    const result = await withDashboard(async ({ api, base }) => {
      if (!await isProven(root, base)) { r.skip('this Edge does not enforce Connection-Allowlist'); return; }
      await api('POST', '/projects', { name: 'shots' });
      const writeIn = topic => (name, html) => {
        const folder = path.join(projects, `shots/design/assets/${topic}`);
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, `${name}.html`), html);
      };
      for (const topic of ['D-001', 'D-002', 'D-003']) {
        for (const { name } of documents) writeIn(topic)(name, '<p>not yet</p>');
        const created = await api('POST', '/projects/shots/design', {
          title: `Attacks ${topic}`, content: `# Attacks\n\n## Screens\n\n${documents.map(({ name }) => `### ${name}\n\n- file: [${name}](assets/${topic}/${name}.html)\n`).join('\n')}`,
        });
        if (created.status !== 201) throw new Error(JSON.stringify(created.body));
      }

      const front = async (target) => { const made = await startFront(target); open.push(made); return made; };
      const dir = bundleDir();
      const host = dir ? await pageHost(dir, base, { headers: CONTROL_UI_HEADERS }) : null;
      if (host) open.push({ close: () => close(host) });
      const gatewayAt = host ? `http://127.0.0.1:${host.address().port}` : base;
      const places = async frame => ({ board: await front(base), gateway: await front(gatewayAt), frame });
      const [bare, own, native, telegram] = [await places('/prototype-frame'), await places('/prototype-frame'), await places('/plugins/flowboard/prototype-frame'), await places('/prototype-frame')];
      const outer = require('node:http').createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!doctype html><title>Telegram Web</title><iframe allow="camera; microphone; geolocation; clipboard-write; fullscreen" sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-modals allow-storage-access-by-user-activation" style="border:0;position:fixed;inset:0;width:100%;height:100%" src="${telegram.board.url}/?project=shots&topic=D-003"></iframe>`);
      });
      await new Promise(resolve => outer.listen(outerPort, '127.0.0.1', resolve));
      open.push({ close: () => close(outer) });

      const runs = [
        unprotected(root, bare),
        inFlowBoard(root, 'dashboard', own, { address: `${own.board.url}/?project=shots&topic=D-001`, context: page => page, write: writeIn('D-001') }),
        inFlowBoard(root, 'like Telegram Web', telegram, { address: `http://127.0.0.1:${outerPort}/`, context: page => page.frames().find(frame => frame.url().startsWith(telegram.board.url)), write: writeIn('D-003') }),
      ];
      if (host) runs.push(inFlowBoard(root, 'inside OpenClaw', native, { address: `${native.gateway.url}/?p.project=shots&p.topic=D-002`, context: page => page, write: writeIn('D-002') }));
      else console.log('  skip - inside OpenClaw: not built (npm run build:plugin)');
      const settled = await Promise.allSettled(runs);
      for (const { reason } of settled) if (reason) r.ok(false, `a run ended early: ${reason.stack}`);

      const found = settled[0].value || new Map();
      const hits = [...found.values()].flat();
      const silent = [...found].filter(([, arrived]) => !arrived.length).map(([name]) => name);
      console.log(`     unprotected, arrived: ${hits.join(', ')}\n     unprotected, nothing arrived: ${silent.join(', ') || 'none'}`);
      if (!only) {
        // Not each of them: a browser may close one of these ways by itself some day.
        const least = { loading: 20, requests: 12, webrtc: 3, frames: 3, 'rtc-frames': 4, preconnect: 4 };
        for (const [name, count] of Object.entries(least)) r.ok(found.get(name)?.length >= count, `unprotected, the listener notices “${name}”: ${found.get(name)?.length} of at least ${count}`);
        for (const [start, count] of [['nav-', 8], ['click-', 4]]) {
          const noticed = [...found].filter(([name, arrived]) => name.startsWith(start) && arrived.length).length;
          r.ok(noticed >= count, `unprotected, the listener notices ${noticed} documents “${start}…”, at least ${count}`);
        }
        r.ok(['board-post', 'gateway-post'].every(name => hits.includes(name)), 'unprotected, requests reach FlowBoard and the Gateway');
      }
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects, FLOWBOARD_FRAME_ANCESTORS: `http://127.0.0.1:${outerPort}` } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    for (const item of open.reverse()) await item.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().then(() => r.done(), error => {
  console.error(error);
  process.exit(1);
});
