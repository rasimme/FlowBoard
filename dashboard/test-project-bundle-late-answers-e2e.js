'use strict';

/**
 * T-543-33: the import dialog while a file is read or checked. “Choose another file” and
 * closing the dialog end that: no file comes back, and nothing is imported.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-project-bundle-late-answers-e2e.js
 */

const assert = require('node:assert/strict');
const { createBundle } = require('./project-bundle-schema.js');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Late answers in the import dialog (T-543-33)');

const bundleOf = slug => JSON.stringify(createBundle({
  project: { slug, displayName: slug, description: '', group: '', taskDiscipline: 'list', github: null, createdAt: '2026-08-01T00:00:00.000Z' },
  tasks: [], specs: [], canvas: { version: 1, notes: [], connections: [] },
  overview: { version: 1, layout: 'grid', widgets: [] },
  files: [{ path: 'PROJECT.md', content: `# ${slug}\n` }],
}, { bundleId: `late-${slug}`, createdAt: '2026-08-26T00:00:00.000Z', producerName: 'FlowBoard', producerVersion: 'test' }));

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function walk(browser, view, { base, prefix, api, errors }) {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  // Reading a file whose name starts with "slow" waits for `window.read()`.
  await page.evaluateOnNewDocument(() => {
    const { text } = File.prototype;
    File.prototype.text = async function read() {
      if (this.name.startsWith('slow')) await new Promise((resolve) => { window.read = resolve; });
      return text.call(this);
    };
  });
  const d = driver(page, { base, prefix, asked: [] });
  const imports = [];
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = d.pathOf(request);
    if (/^\/api\/projects\/import(\?|$)/.test(url)) imports.push(url);
    if (!d.answer?.(request, url)) request.continue().catch(() => {});
  });

  const stage = wanted => page.waitForSelector(`[data-import-stage="${wanted}"]`, WAIT);
  const now = () => page.$eval('[data-import-stage]', node => node.dataset.importStage);
  const dialog = async () => {
    await d.click('.sidebar-new');
    await d.click('button', 'Import project');
    await stage('select');
  };
  const pick = (name, slug) => page.evaluate((text, file) => {
    const data = new DataTransfer();
    data.items.add(new File([text], file, { type: 'application/json' }));
    const input = document.querySelector('#project-bundle-file');
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, bundleOf(slug), name);
  const closed = () => page.waitForFunction(() => !document.querySelector('[data-import-stage]'), WAIT);
  const answered = async (request) => {
    const answer = page.waitForResponse(response => response.request() === request, WAIT);
    request.continue();
    await (await answer).text();
    await d.frames();
  };
  const holdPreview = () => new Promise((resolve) => {
    d.answer = (request, url) => {
      if (!url.startsWith('/api/projects/import/preview')) return false;
      d.answer = null;
      resolve(request);
      return true;
    };
  });
  const start = async () => {
    await d.open({ project: 'source' });
    await dialog();
  };

  await page.bringToFront();
  await step(`${view}: “Choose another file” stays there, also if the name was just checked once more`, async () => {
    await start();
    await pick('taken.flowboard.json', 'source');
    await stage('review');
    await page.waitForFunction(() => document.activeElement?.id === 'import-target', WAIT); // the name is taken
    const held = holdPreview();
    const button = await page.evaluateHandle(() => [...document.querySelectorAll('button')].find(node => node.textContent === 'Choose another file'));
    // Pressing it takes the focus from the name, which asks for the preview, and it stays below the finger.
    const place = () => button.evaluate((node) => { const { left, top } = node.getBoundingClientRect(); return [left, top]; });
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'), WAIT); // the dialog has opened
    const before = await place();
    const { x, y, width, height } = await button.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    let request;
    try {
      request = await held;
      await page.waitForFunction(() => document.querySelector('[data-testid="import-submit"]').textContent.includes('Checking'), WAIT);
      const now = await place();
      // The sign of the check is a little higher than the icon before it, which moves the row by a pixel or two.
      assert.ok(now[0] === before[0] && Math.abs(now[1] - before[1]) <= 2, `it moved from ${before} to ${now}`);
    } finally { await page.mouse.up(); }
    await answered(request);
    assert.equal(await now(), 'select');
    await pick('other.flowboard.json', `${prefix ? 'page' : 'board'}-other`);
    await stage('review');
    assert.equal(await page.$eval('#import-target', input => input.value), `${prefix ? 'page' : 'board'}-other`);
  });
  await step(`${view}: a file that was still being read when the dialog was closed does not come back`, async () => {
    await start();
    await pick('slow.flowboard.json', 'slow-one');
    await page.waitForFunction(() => window.read, WAIT);
    await page.keyboard.press('Escape');
    await closed();
    await dialog();
    await page.evaluate(() => window.read());
    await d.frames();
    assert.equal(await now(), 'select');
  });
  await step(`${view}: nor does it take the place of a file that was chosen since`, async () => {
    await start();
    await pick('slow.flowboard.json', 'slow-one');
    await page.waitForFunction(() => window.read, WAIT);
    await pick('fast.flowboard.json', 'fast-one');
    await stage('review');
    await page.evaluate(() => window.read());
    await d.frames();
    await page.waitForFunction(() => !document.querySelector('[data-testid="import-submit"]').textContent.includes('Checking'), WAIT);
    assert.equal(await page.$eval('#import-target', input => input.value), 'fast-one');
  });
  await step(`${view}: “Import”, closed while the name is still checked: nothing is imported`, async () => {
    const late = `${prefix ? 'page' : 'board'}-late`;
    await start();
    await pick('late.flowboard.json', late);
    await stage('review');
    await page.click('#import-target');
    await page.waitForFunction(() => !document.querySelector('[data-testid="import-submit"]').disabled, WAIT);
    const held = holdPreview();
    await page.click('[data-testid="import-submit"]');
    const request = await held;
    await page.keyboard.press('Escape');
    await closed();
    imports.length = 0;
    await answered(request);
    await dialog();
    await d.frames();
    assert.deepEqual([imports, await now()], [[], 'select']);
    assert.equal((await api('GET', '/projects')).body.projects.some(({ name }) => name === late), false);
  });
  await page.close();
}

async function main() {
  const result = await withDashboard(async ({ api, page, base }) => {
    assert.equal((await api('POST', '/projects', { name: 'source' })).status, 201);
    const errors = [];
    await walk(page.browser(), 'dashboard', { base, prefix: '', api, errors });
    const dir = bundleDir(r);
    if (dir) {
      const host = await pageHost(dir, base);
      try {
        await walk(page.browser(), 'Control UI page', { base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', api, errors });
      } finally {
        await close(host);
      }
    }
    r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
  });
  if (result.skipped) r.skip(result.reason);
}

main().then(() => r.done(), (error) => {
  console.error(error);
  process.exit(1);
});
