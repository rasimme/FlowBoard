'use strict';

/**
 * T-561: the board of the tasks. Undo brings back everything one delete moved to Trash.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-tasks-view-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('The board of the tasks (T-561)');
const only = process.argv[2] || '';

async function step(message, fn) {
  if (only && !message.includes(only)) return;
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
  const d = driver(page, { base, prefix, asked: [] });
  let silent = false; // while set, no look for changes gets an answer that could put things right
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (d.answer?.(request, d.pathOf(request))) return;
    if (!silent || !d.isSnapshot(request)) request.continue().catch(() => {});
  });

  let count = 0;
  const projectWith = async (...tasks) => {
    const name = `${prefix ? 'page' : 'board'}-${++count}`;
    assert.equal((await api('POST', '/projects', { name })).status, 201);
    for (const task of tasks) assert.equal((await api('POST', `/projects/${name}/tasks`, { status: 'open', ...task })).body.ok, true);
    return name;
  };
  const read = async (project, id) => (await api('GET', `/projects/${project}/tasks/${id}`)).body.task;
  const start = async (project) => {
    silent = false;
    await page.evaluate(() => { try { sessionStorage.clear(); localStorage.removeItem('flowboard_kanban_view'); } catch { /* not there yet */ } });
    await d.open({ project });
    await d.tab('tasks');
    await page.waitForSelector('.add-task-btn, #newTaskTitle', WAIT);
    await d.toastsGone();
  };
  const card = id => `.column [data-task-id="${id}"]`;
  await page.bringToFront();

  await step(`${view}: Undo after deleting a task with its subtasks brings all of them back`, async () => {
    const project = await projectWith({ title: 'Shed' }, { title: 'Roof', parentId: 'T-001' }, { title: 'Floor', parentId: 'T-001' }, { title: 'Pond' });
    const ids = ['T-001', 'T-001-1', 'T-001-2'];
    await start(project);
    await page.$eval(`${card('T-001')} .card-hover-btn-delete`, button => button.click());
    await d.click('[role="dialog"] button', 'Move to Trash');
    await page.waitForFunction(wanted => wanted.every(id => window.appState.tasks.find(task => task.id === id)?.trashedAt), WAIT, ids);
    const notice = await page.$eval('[role="status"] span', node => node.textContent);
    await d.click('[role="status"] button', 'Undo');
    await page.waitForFunction(() => !document.querySelector('[role="status"] button'), WAIT); // Undo has ended
    const trashed = [];
    for (const id of ids) if ((await read(project, id)).trashedAt) trashed.push(id);
    assert.deepEqual(trashed, [], 'still in the trash after Undo');
    assert.equal(notice, 'T-001 and 2 subtasks moved to Trash');
    await d.toast('Restored T-001 and 2 subtasks');
    await d.has(`${card('T-001')} .progress-text`, '0/2');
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
