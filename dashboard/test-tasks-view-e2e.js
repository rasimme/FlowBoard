'use strict';

/**
 * T-561: the board of the tasks. Undo brings back everything one delete moved to Trash, and
 * answers that come in another order leave no older state.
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
const SHORT = { timeout: 10000 };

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
  const statusOf = (id, status, options = WAIT) => page.waitForFunction((task, wanted) => window.appState.tasks.find(entry => entry.id === task)?.status === wanted, options, id, status);
  // The server does what was asked now; the page hears of it when `answer` is called.
  const done = async (request) => {
    const asked = prefix ? JSON.parse(request.postData()).params : { path: d.pathOf(request), method: request.method(), body: request.postData() };
    const { status, body } = await api(asked.method, asked.path.replace('/api', ''), typeof asked.body === 'string' ? JSON.parse(asked.body) : asked.body);
    assert.equal(status, 200, JSON.stringify(body));
    return async () => {
      const answered = page.waitForResponse(response => response.request() === request, WAIT);
      d.reply(request, status, body);
      await (await answered).text();
      await d.frames();
    };
  };
  // Picks the dot of a subtask card and takes a status from the list.
  const subtaskStatus = async (id, label) => {
    await page.$eval(`[data-task-id="${id}"] .status-dot-wrap`, node => node.click());
    await d.click('.animate-pop-in button', label);
    await page.waitForFunction(() => !document.querySelector('.animate-pop-in'), WAIT);
  };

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

  await step(`${view}: two subtasks changed quickly, answers in the other order: the parent keeps the newer status`, async () => {
    const project = await projectWith({ title: 'Shed' }, { title: 'Roof', parentId: 'T-001' }, { title: 'Floor', parentId: 'T-001' });
    assert.equal((await api('PUT', `/projects/${project}/tasks/T-001-2`, { status: 'review' })).status, 200);
    assert.equal((await read(project, 'T-001')).status, 'in-progress');
    await start(project);
    await page.$eval(`${card('T-001')} .subtask-progress`, node => node.click());
    await page.waitForSelector('[data-task-id="T-001-2"]', WAIT);
    silent = true;
    const held = d.holdChange(project, 'T-001-1');
    await subtaskStatus('T-001-1', 'Done'); // all of them are settled: the parent goes to review
    const answer = await done(await held);
    await subtaskStatus('T-001-2', 'Open'); // and back to work
    await statusOf('T-001-2', 'open');
    await statusOf('T-001', 'in-progress');
    await answer();
    await statusOf('T-001-1', 'done');
    assert.equal((await read(project, 'T-001')).status, 'in-progress');
    const shown = await page.evaluate(() => window.appState.tasks.find(task => task.id === 'T-001').status);
    assert.equal(shown, 'in-progress', 'status of the parent on the board');
  });

  await step(`${view}: two quick moves that are both refused leave the card where the server has it`, async () => {
    const project = await projectWith({ title: 'Shed' });
    await start(project);
    silent = true;
    const move = async (column) => {
      await page.focus(card('T-001'));
      for (const key of ['Space', 'ArrowRight', 'Space']) await page.keyboard.press(key);
      await page.waitForSelector(`.column[data-status="${column}"] [data-task-id="T-001"]`, WAIT);
    };
    let held = d.holdChange(project, 'T-001');
    await move('in-progress');
    const first = await held;
    held = d.holdChange(project, 'T-001');
    await move('review');
    const second = await held;
    for (const request of [first, second]) {
      const answered = page.waitForResponse(response => response.request() === request, WAIT);
      d.reply(request, 500, { error: 'Something broke' });
      await (await answered).text();
      await d.frames();
    }
    assert.equal((await read(project, 'T-001')).status, 'open');
    await statusOf('T-001', 'open', SHORT).catch(async () => {
      assert.equal(await page.evaluate(() => window.appState.tasks[0].status), 'open', 'status on the board');
    });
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
