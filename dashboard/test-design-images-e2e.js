'use strict';

/**
 * T-543-6: the file view shows the images design topics refer to, in a real
 * browser: in the dashboard itself, and as the Control UI page, whose built
 * bundle runs here with a stand-in host that sends every request through the
 * Gateway passthrough.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-images-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { png } = require('./test-support/images.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const ROOT = path.join(__dirname, '..');
const r = reporter('Topic images in the file view (T-543-6)');
const TOPIC = 'context/D-001-screens.md';

const listen = handler => new Promise(resolve => {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1', () => resolve(server));
});
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
const base64 = bytes => bytes.toString('base64');

// The built page bundle, or null if the plugin was not built.
function bundleDir() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'openclaw.plugin.json'), 'utf8'));
  const entry = manifest.controlUi?.entry;
  return entry && fs.existsSync(path.join(ROOT, entry)) ? path.dirname(path.join(ROOT, entry)) : null;
}

/** Serves the page bundle with a host that forwards to the passthrough. */
async function pageHost(dir, dashboard) {
  const { createFlowBoardAdapter } = await import(pathToFileURL(path.join(ROOT, 'openclaw/adapter.js')).href);
  const adapter = createFlowBoardAdapter({ dashboardBaseUrl: dashboard }, {
    fetch: (url, options) => {
      assert.ok(String(url).startsWith(`${dashboard}/`), `the passthrough left the test dashboard: ${url}`);
      return fetch(url, options);
    },
  });
  const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/index.css">
<div id="page" style="height:860px;display:flex;flex-direction:column"></div>
<script type="module" src="/host.js"></script>`;
  const script = `import plugin from '/index.js';
const pages = {};
const none = () => () => {};
const host = {
  pluginId: 'flowboard',
  request: async (method, params) => (await fetch('/gateway', { method: 'POST', body: JSON.stringify({ method, params }) })).json(),
  ui: { registerNavigation: none, registerPage: page => { pages[page.id] = page; return () => {}; }, registerWidget: none, registerPanel: none },
  connection: { connected: true },
  subscribe: none,
  navigation: {},
};
plugin.activate(host);
pages.flowboard.mount(document.getElementById('page'), { props: {}, host });`;
  return listen((req, res) => {
    const send = (type, body) => {
      // Like the Control UI, the page may load images from any https address,
      // here http too: only the page itself keeps them out.
      res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:" });
      res.end(body);
    };
    if (req.url === '/gateway') {
      let text = '';
      req.on('data', chunk => { text += chunk; });
      req.on('end', async () => {
        const { method, params } = JSON.parse(text);
        const answer = method.startsWith('flowboard.api.')
          ? await adapter.passthrough({}, params, { allowWrite: method === 'flowboard.api.write' })
          : null;
        send('application/json', JSON.stringify(answer));
      });
      return;
    }
    if (req.url === '/index.js') return send('text/javascript', fs.readFileSync(path.join(dir, 'index.js')));
    if (req.url === '/index.css') return send('text/css', fs.readFileSync(path.join(dir, 'index.css')));
    if (req.url === '/host.js') return send('text/javascript', script);
    if (req.url.startsWith('/?') || req.url === '/') return send('text/html', html);
    res.writeHead(404);
    res.end();
  });
}

const clickTree = (page, name) => page.evaluate(label => {
  const item = [...document.querySelectorAll('.tree-item')].find(node => node.querySelector('.tree-name')?.textContent === label);
  item?.click();
  return !!item;
}, name);
const treeNames = page => page.$$eval('.tree-item .tree-name', nodes => nodes.map(node => node.textContent));
const waitForTree = (page, name) => page.waitForFunction(label => [...document.querySelectorAll('.tree-item .tree-name')]
  .some(node => node.textContent === label), { timeout: 8000 }, name);
const waitForImage = (page, width) => page.waitForFunction(wanted => {
  const image = document.querySelector('img.file-preview-image');
  return image?.complete && image.naturalWidth === wanted;
}, { timeout: 8000 }, width);
const waitForText = (page, selector, text) => page.waitForFunction((target, wanted) => document.querySelector(target)?.textContent.includes(wanted),
  { timeout: 8000 }, selector, text);

// Each step is reported on its own; a failing one does not hide the others.
async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

/** The same walk through the file view, wherever it is mounted. */
async function fileView(page, view, outsideRequests) {
  await page.waitForSelector(`[data-project="shots"]`, { timeout: 8000 });
  await page.click(`[data-project="shots"]`);
  await page.waitForSelector('#tabBar .tab[data-tab="files"]', { timeout: 8000 });
  await page.click('#tabBar .tab[data-tab="files"]');
  await waitForTree(page, 'D-001-screens.md');

  await step(`${view}: the tree lists the images a topic refers to, and no others`, async () => {
    await waitForTree(page, 'big.png');
    await clickTree(page, 'design-assets');
    await waitForTree(page, 'D-001');
    await clickTree(page, 'D-001');
    await waitForTree(page, 'list.png');
    assert.ok(!(await treeNames(page)).includes('unused.png'));
    const files = await page.$$eval('.tree-item:not(.directory)', nodes => nodes.length);
    await waitForText(page, '.file-tree-footer', `${files} files`);
  });
  await step(`${view}: an image is shown, without buttons that would change it`, async () => {
    assert.ok(await clickTree(page, 'list.png'), 'no tree entry');
    await waitForImage(page, 120);
    assert.equal(await page.$$eval('.file-preview-actions button', buttons => buttons.length), 0);
  });
  await step(`${view}: a replaced image is marked at the image, others are not`, async () => {
    assert.equal(await page.$('.file-image-replaced'), null);
    await clickTree(page, 'changed.png');
    await waitForImage(page, 64);
    await waitForText(page, '.file-image-replaced', 'Replaced outside FlowBoard');
  });
  await step(`${view}: an image over 5 MB gives a notice instead of an empty area`, async () => {
    await clickTree(page, 'big.png');
    await waitForText(page, '.file-preview-body [role="status"]', 'larger than 5 MB');
    assert.equal(await page.$('img.file-preview-image'), null);
  });
  await step(`${view}: a damaged image says so`, async () => {
    await clickTree(page, 'broken.png');
    await waitForText(page, '.file-preview-body [role="status"]', 'cannot be displayed');
  });
  await step(`${view}: an image from the internet is named, not loaded`, async () => {
    await clickTree(page, 'D-001-screens.md');
    await waitForText(page, '.md-content', 'external image, not loaded');
    const sources = await page.$$eval('.md-content img', images => images.map(image => image.getAttribute('src')));
    assert.deepEqual(sources.filter(source => /^https?:/.test(source || '')), []);
    assert.equal(outsideRequests.length, 0, outsideRequests.join(', '));
  });
  await step(`${view}: the reference in the topic opens the image`, async () => {
    await page.evaluate(() => [...document.querySelectorAll('.md-content a')].find(link => link.textContent === 'list')?.click());
    await waitForImage(page, 120);
  });
}

async function main() {
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-images-'));
  const outsideRequests = [];
  const outside = await listen((req, res) => { outsideRequests.push(req.url); res.writeHead(404); res.end(); });
  const external = `http://127.0.0.1:${outside.address().port}/tracker.png`;
  try {
    const result = await withDashboard(async ({ api, page, base: dashboard }) => {
      await api('POST', '/projects', { name: 'shots' });
      await api('POST', '/projects', { name: 'other' });
      const created = await api('POST', '/projects/shots/design', {
        title: 'Screens',
        content: [
          '# Screens', '', 'The look.', '', `![Somewhere else](${external})`, '', '## Screens', '', '### List', '', 'The list.', '',
          '- file: [list](design-assets/D-001/list.png)', '- file: [big](big.png)', '- file: [broken](broken.png)',
          '- file: [changed](design-assets/D-001/changed.png)', '',
        ].join('\n'),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const image = png({ width: 120, height: 80 });
      for (const name of ['list.png', 'unused.png', 'changed.png']) {
        const uploaded = await api('POST', '/projects/shots/design/D-001/assets', { filename: name, contentBase64: base64(image) });
        assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      }
      const context = path.join(projects, 'shots/context');
      fs.writeFileSync(path.join(context, 'big.png'), png({ size: 5 * 1024 * 1024 + 1 }));
      fs.writeFileSync(path.join(context, 'broken.png'), Buffer.concat([image.subarray(0, 8), Buffer.from('cut off')]));
      assert.ok(fs.existsSync(path.join(projects, 'shots', TOPIC)));
      // Read once, so that the checksums are noted; then one image is replaced.
      assert.equal((await api('GET', '/projects/shots/design/D-001')).status, 200);
      fs.writeFileSync(path.join(context, 'design-assets/D-001/changed.png'), png({ width: 64, height: 48 }));

      await page.goto(`${dashboard}/?agentId=e2e`, { waitUntil: 'networkidle2' });
      await fileView(page, 'dashboard', outsideRequests);

      await step('dashboard: the image stays open while the tree is refreshed', async () => {
        await waitForImage(page, 120);
        const refreshed = page.waitForResponse(response => /\/design$/.test(new URL(response.url()).pathname), { timeout: 20000 });
        await refreshed;
        await new Promise(resolve => setTimeout(resolve, 500));
        await waitForImage(page, 120);
        assert.ok((await treeNames(page)).includes('list.png'));
      });
      const openImage = async () => {
        await page.waitForSelector('#tabBar .tab[data-tab="files"]', { timeout: 8000 });
        await page.click('#tabBar .tab[data-tab="files"]');
        await waitForImage(page, 120);
        assert.equal(await page.$eval('.file-preview-name', node => node.textContent), 'context/design-assets/D-001/list.png');
      };
      await step('dashboard: an open image is still open after the page was loaded again', async () => {
        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForSelector('[data-project="shots"]', { timeout: 8000 });
        await page.click('[data-project="shots"]');
        await openImage();
      });
      await step('dashboard: and after a look at another project', async () => {
        await page.click('[data-project="other"]');
        await page.waitForFunction(() => window.appState?.viewedProject === 'other', { timeout: 8000 });
        await page.click('#tabBar .tab[data-tab="files"]');
        await waitForText(page, '.file-preview-name', 'PROJECT.md');
        await page.click('[data-project="shots"]');
        await openImage();
      });
      await step('dashboard: on a narrow window the image fits', async () => {
        await page.setViewport({ width: 375, height: 800 });
        await new Promise(resolve => setTimeout(resolve, 300));
        const box = await (await page.$('img.file-preview-image')).boundingBox();
        assert.ok(box.width > 0 && box.x >= 0 && box.x + box.width <= 375, JSON.stringify(box));
        await page.setViewport({ width: 1400, height: 900 });
      });

      const dir = bundleDir();
      if (!dir) {
        console.log('  skip - Control UI page: not built (npm run build:plugin)');
        return;
      }
      const host = await pageHost(dir, dashboard);
      try {
        const nativePage = await page.browser().newPage();
        await nativePage.setViewport({ width: 1400, height: 900 });
        const errors = [];
        nativePage.on('pageerror', error => errors.push(error.message));
        await nativePage.goto(`http://127.0.0.1:${host.address().port}/?agentId=e2e`, { waitUntil: 'networkidle2' });
        outsideRequests.length = 0;
        try {
          await fileView(nativePage, 'Control UI page', outsideRequests);
        } catch (error) {
          r.ok(false, `Control UI page: ${error.message} ${errors.join(' | ')}`);
        }
      } finally {
        await close(host);
      }
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    await close(outside);
    fs.rmSync(projects, { recursive: true, force: true });
  }
}

main().then(() => r.done(), error => {
  console.error(error);
  process.exit(1);
});
