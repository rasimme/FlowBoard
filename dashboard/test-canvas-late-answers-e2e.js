'use strict';

/**
 * T-543-33: answers of the canvas that come late. A list of notes that was read before a new
 * note does not take it away, and nothing of one project gets onto the canvas of another.
 * A write that gets no answer takes nothing away either, and holds no other project up (T-562).
 * `flowboard:canvas-reload` is what the end of a Specify session sends.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-canvas-late-answers-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Late answers of the canvas (T-543-33)');
const NOTE = '[data-react-canvas] .note';
const TOPIC = '# Loans\n\n> A tool goes out and comes back.\n';

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function walk(browser, view, { base, prefix, api, errors }) {
  const name = prefix ? 'page' : 'board';
  const [first, second, topics] = ['first', 'second', 'topics'].map(end => `${name}-${end}`);
  for (const project of [first, second, topics]) {
    assert.equal((await api('POST', '/projects', { name: project })).status, 201);
    assert.equal((await api('PUT', `/projects/${project}/overview`, { version: 1, layout: 'grid', widgets: [{ id: 'q', type: 'quick-links', grid: { x: 0, y: 0, w: 4, h: 2 } }] })).status, 200);
    assert.equal((await api('POST', `/projects/${project}/canvas/notes`, { text: `Idea of ${project}`, x: 80, y: 60, color: 'blue' })).body.ok, true);
  }
  assert.ok((await api('POST', `/projects/${topics}/files/design`, { filename: 'D-001-loans.md', content: TOPIC })).status < 300);

  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  const d = driver(page, { base, prefix, asked: [] });
  await page.setRequestInterception(true);
  page.on('request', (request) => { if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {}); });

  const isWrite = request => (prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() !== 'GET');
  const holdNext = (path, { write = false } = {}) => new Promise((resolve) => {
    d.answer = (request, url) => {
      if (url !== path || Boolean(isWrite(request)) !== write) return false;
      d.answer = null;
      resolve(request);
      return true;
    };
  });
  const holdList = project => holdNext(`/api/projects/${project}/canvas`);
  const reads = []; // the projects whose list was asked for
  page.on('request', (request) => {
    const [, project] = /^\/api\/projects\/([^/]+)\/canvas$/.exec(d.pathOf(request)) || [];
    if (project && !isWrite(request)) reads.push(project);
  });
  const listOf = async project => (await api('GET', `/projects/${project}/canvas`)).body;
  const reply = async (request, status, body) => {
    const answered = page.waitForResponse(response => response.request() === request, WAIT);
    d.reply(request, status, body);
    await (await answered).text();
    await d.frames();
  };
  const notes = () => page.$$eval(NOTE, nodes => nodes.map(node => node.dataset.noteId).sort());
  const shows = count => page.waitForFunction((selector, wanted) => document.querySelectorAll(selector).length === wanted, WAIT, NOTE, count);
  const savedAre = async (project, count) => {
    for (const end = Date.now() + WAIT.timeout; ;) {
      const { notes: saved } = await listOf(project);
      if (saved.length === count) return saved.map(({ id }) => id).sort();
      if (Date.now() > end) throw new Error(`${saved.length} notes are saved, not ${count}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const start = async (project = first) => {
    await d.open({ project });
    await d.tab('ideas');
    await d.has(NOTE, `Idea of ${project}`);
  };
  const reload = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('flowboard:canvas-reload')));
  const addNote = () => d.click('button[aria-label="Add note"]');

  await page.bringToFront();
  await step(`${view}: a note added while the canvas is loading stays when the list arrives`, async () => {
    await d.open({ project: first });
    const before = await listOf(first);
    const held = holdList(first);
    await d.tab('ideas');
    const list = await held;
    await addNote();
    const saved = await savedAre(first, 2);
    await shows(1);
    await reply(list, 200, before);
    await shows(2);
    assert.deepEqual(await notes(), saved);
  });
  await step(`${view}: also if the list cannot be loaded`, async () => {
    await d.open({ project: first });
    const held = holdList(first);
    await d.tab('ideas');
    const list = await held;
    await addNote();
    await savedAre(first, 3);
    await shows(1);
    await reply(list, 500, { error: 'Something broke' });
    assert.equal((await notes()).length, 1);
  });
  await step(`${view}: a note added while the canvas is read again stays, before and after its own answer`, async () => {
    await start();
    await shows(3);
    for (const [slow, count] of [[false, 4], [true, 5]]) {
      const before = await listOf(first);
      const held = holdList(first);
      await reload();
      const list = await held;
      const creating = slow && holdNext(`/api/projects/${first}/canvas/notes`, { write: true });
      await addNote();
      if (slow) { // the list comes first, then the note
        const request = await creating;
        await reply(list, 200, before);
        request.continue();
      } else {
        await savedAre(first, count);
        await shows(count);
        await reply(list, 200, before);
      }
      const saved = await savedAre(first, count);
      await shows(count);
      await d.frames();
      assert.deepEqual(await notes(), saved);
    }
  });
  await step(`${view}: a write that gets no answer: what was added meanwhile stays when it is given up`, async () => {
    await start();
    const before = await listOf(first);
    await shows(before.notes.length);
    const hanging = holdNext(`/api/projects/${first}/canvas/notes`, { write: true });
    await addNote();
    const request = await hanging;
    const held = holdList(first);
    await reload();
    const list = await held;
    await addNote();
    const saved = await savedAre(first, before.notes.length + 1);
    await shows(before.notes.length + 1);
    await page.evaluate(() => { window.hurry = 10000; }); // the time after which it is given up
    reads.length = 0;
    await reply(list, 200, before);
    await d.frames();
    assert.deepEqual(await notes(), saved);
    assert.deepEqual(reads, [first], 'it is read once more');
    // Removed again, for the steps after this one.
    request.abort().catch(() => {});
    const id = saved.find(one => !before.notes.some(note => note.id === one));
    assert.ok((await api('DELETE', `/projects/${first}/canvas/notes/${id}`)).status < 300);
  });
  await step(`${view}: a write that gets no answer in one project holds the canvas of another not up`, async () => {
    await start();
    const hanging = holdNext(`/api/projects/${first}/canvas/notes`, { write: true });
    await addNote();
    const request = await hanging;
    const waits = () => page.evaluate(() => [...window.timers].filter(([, ms]) => ms === 10000).map(([id]) => id));
    const before = await waits();
    await d.project(second);
    // Its notes are there, or it waits for the write.
    await page.waitForFunction((selector, wanted, known) => [...document.querySelectorAll(selector)].some(node => node.textContent.includes(wanted))
      || [...window.timers].some(([id, ms]) => ms === 10000 && !known.includes(id)), WAIT, NOTE, `Idea of ${second}`, before);
    assert.equal(await page.$$eval(NOTE, (nodes, wanted) => nodes.some(node => node.textContent.includes(wanted)), `Idea of ${second}`), true, 'it waits');
    request.abort().catch(() => {});
  });
  await step(`${view}: a list read again for one project does not get onto the canvas of another`, async () => {
    await start();
    const held = holdList(first);
    await reload();
    const list = await held;
    await d.project(second);
    await d.has(NOTE, `Idea of ${second}`);
    await reply(list, 200, await listOf(first));
    assert.deepEqual([(await notes()).length, await page.$eval(NOTE, node => node.textContent.includes('second'))], [1, true]);
  });
  await step(`${view}: neither does a new note whose answer is late`, async () => {
    await start();
    const held = holdNext(`/api/projects/${first}/canvas/notes`, { write: true });
    await addNote();
    const request = await held;
    await d.project(second);
    await d.has(NOTE, `Idea of ${second}`);
    const { status, body } = await api('POST', `/projects/${first}/canvas/notes`, { text: '', x: 10, y: 10, color: 'grey' });
    await reply(request, status, body);
    assert.equal((await notes()).length, 1);
  });
  await step(`${view}: the Undo of a deleted note does not go along to another project`, async () => {
    await start(second);
    await page.click(NOTE);
    await page.waitForSelector(`${NOTE}[data-selected="true"]`, WAIT);
    await page.keyboard.press('Delete');
    await d.has('[role="status"]', 'deleted');
    await d.project(topics);
    await page.waitForSelector('[data-design-view="topics"]', WAIT);
    await d.project(first);
    await d.has(NOTE, `Idea of ${first}`);
    await page.evaluate(() => [...document.querySelectorAll('[role="status"] button')].find(node => node.textContent.includes('Undo'))?.click());
    await d.frames();
    await savedAre(first, 6);
    await savedAre(second, 0);
    // From one canvas straight to the next one.
    await page.click(NOTE);
    await page.waitForSelector(`${NOTE}[data-selected="true"]`, WAIT);
    await page.keyboard.press('Delete');
    await d.has('[role="status"]', 'deleted');
    await d.project(second);
    await shows(0);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('[role="status"] button')].some(node => node.textContent.includes('Undo'))), false);
    await savedAre(first, 5);
  });
  await step(`${view}: “New Idea”, then a project with topics and back: no note appears later`, async () => {
    const before = (await listOf(first)).notes.length;
    await d.open({ project: first });
    await d.tab('overview');
    const held = holdList(first);
    await d.click('.ov-link', 'New Idea');
    const list = await held;
    await d.project(topics);
    await d.has('.design-view[data-design-view="topics"]', 'Loans');
    await d.project(first);
    await shows(before);
    await reply(list, 200, await listOf(first));
    assert.equal((await notes()).length, before);
    assert.equal((await listOf(first)).notes.length, before);
  });
  await page.close();
}

async function main() {
  const result = await withDashboard(async ({ api, page, base }) => {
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
