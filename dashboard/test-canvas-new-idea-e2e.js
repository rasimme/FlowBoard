'use strict';

/**
 * T-543-32: "New Idea" in the overview while the list of notes is still under way. The new
 * note is created only once that list is there. Before, a list that was read earlier and
 * arrived later took its place: saved, but not to be seen until the page was loaded again.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-canvas-new-idea-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('New idea from the overview (T-543-32)');
const NOTE = '[data-react-canvas] .note';

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function walk(browser, view, { base, prefix, project, other, api, errors }) {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  const d = driver(page, { base, prefix, asked: [] });
  let created = 0;
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = d.pathOf(request);
    if (url.endsWith('/canvas/notes')) created += 1;
    if (!d.answer?.(request, url)) request.continue().catch(() => {});
  });
  const shown = count => page.waitForFunction((selector, wanted) => document.querySelectorAll(selector).length === wanted, WAIT, NOTE, count);
  const saved = async () => (await api('GET', `/projects/${project}/canvas`)).body;
  // Opens the ideas from the overview, with the list of notes on hold.
  const newIdea = async () => {
    await d.tab('overview');
    const held = new Promise((resolve) => {
      d.answer = (request, url) => {
        if (!url.endsWith(`/${project}/canvas`)) return false;
        d.answer = null;
        resolve(request);
        return true;
      };
    });
    await d.click('.ov-link', 'New Idea');
    return held;
  };
  await page.bringToFront();
  await page.goto(`${base}/?agentId=e2e`, { waitUntil: 'networkidle2' });
  await d.project(project);

  await step(`${view}: the new note is there, also if the list was read before it and arrives late`, async () => {
    const list = await newIdea();
    const before = await saved();
    await d.frames();
    assert.equal(created, 0, 'nothing is created while the list is under way');
    d.reply(list, 200, before);
    await shown(2);
    await d.frames();
    assert.equal(await page.$$eval(NOTE, nodes => nodes.length), 2, 'and it stays');
    assert.deepEqual([created, (await saved()).notes.length], [1, 2]);
  });
  await step(`${view}: if the list cannot be loaded, the new note is created all the same, once`, async () => {
    const list = await newIdea();
    d.reply(list, 500, { error: 'Something broke' });
    await shown(1);
    await d.frames();
    assert.deepEqual([created, (await saved()).notes.length], [2, 3]);
  });
  await step(`${view}: who goes to another project meanwhile gets no note there, and none later`, async () => {
    const list = await newIdea();
    await d.project(other);
    await shown(1);
    d.reply(list, 200, { notes: [], connections: [] });
    await d.frames();
    assert.deepEqual([created, (await saved()).notes.length, (await api('GET', `/projects/${other}/canvas`)).body.notes.length], [2, 3, 1]);
    await d.tab('overview');
    await d.tab('ideas');
    await shown(1);
    await d.frames();
    assert.equal((await api('GET', `/projects/${other}/canvas`)).body.notes.length, 1, 'also not when its ideas are opened again');
  });
  await page.close();
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-new-idea-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page, base }) => {
      for (const name of ['garden', 'workshop', 'attic']) {
        assert.equal((await api('POST', '/projects', { name })).status, 201);
        assert.equal((await api('PUT', `/projects/${name}/overview`, { version: 1, layout: 'grid', widgets: [{ id: 'q', type: 'quick-links', grid: { x: 0, y: 0, w: 4, h: 2 } }] })).status, 200);
        await api('POST', `/projects/${name}/canvas/notes`, { text: 'A loose idea', x: 80, y: 60, color: 'blue' });
      }
      const errors = [];
      await walk(page.browser(), 'dashboard', { base, prefix: '', project: 'garden', other: 'attic', api, errors });
      const dir = bundleDir(r);
      if (dir) {
        const host = await pageHost(dir, base);
        try {
          await walk(page.browser(), 'Control UI page', { base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', project: 'workshop', other: 'attic', api, errors });
        } finally {
          await close(host);
        }
      }
      r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), (error) => {
  console.error(error);
  process.exit(1);
});
