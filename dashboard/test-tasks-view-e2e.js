'use strict';

/**
 * T-561: the board of the tasks. Undo brings back everything one delete moved to Trash,
 * answers that come in another order leave no older state, and a title somebody started
 * for a new task stays with its project.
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
const TITLE = '#newTaskTitle';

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

  const PANEL = '.animate-slide-in-right';
  const rows = () => page.$$eval(`${PANEL} button[aria-label^="Restore "]`, nodes => nodes.map(node => node.parentElement.textContent.replace(/deleted .*? ago|deleted just now/, 'deleted')));
  const inTrash = async (project, ids) => { const found = []; for (const id of ids) if ((await read(project, id)).trashedAt) found.push(id); return found; };

  await step(`${view}: the trash brings a task back with the subtasks that were deleted with it, and shows one that was deleted alone`, async () => {
    const project = await projectWith({ title: 'Shed' }, { title: 'Roof', parentId: 'T-001' }, { title: 'Floor', parentId: 'T-001' }, { title: 'Door', parentId: 'T-001' });
    const ids = ['T-001', 'T-001-1', 'T-001-2', 'T-001-3'];
    assert.equal((await api('PUT', `/projects/${project}/tasks/T-001-3`, { trashedAt: '2026-01-02T10:00:00.000Z' })).status, 200);
    await start(project);
    await d.has(`${card('T-001')} .progress-text`, '0/2'); // the one in the trash is not on the board
    await page.click('.trash-toolbar-btn');
    await page.waitForSelector(`${PANEL} [aria-label="Restore T-001-3"]`, WAIT);
    await d.click(`${PANEL} [aria-label="Close trash panel"]`); // not with the mouse: the panel slides in
    await page.$eval(`${card('T-001')} .card-hover-btn-delete`, button => button.click());
    await d.has('[role="dialog"]', 'Move T-001 to Trash?');
    assert.match(await page.$eval('[role="dialog"]', node => node.textContent), /Also move 2 subtask\(s\)/);
    await d.click('[role="dialog"] button', 'Move to Trash');
    await d.has('[role="status"]', 'T-001 and 2 subtasks moved to Trash');
    await d.has('.trash-toolbar-count', '4');
    await page.click('.trash-toolbar-btn');
    await page.waitForSelector(`${PANEL} [aria-label="Restore T-001"]`, WAIT);
    assert.deepEqual(await rows(), ['T-001·deleted·with 2 subtasks·1 deleted earlierShed']);
    await d.click(`${PANEL} [aria-label="Restore T-001"]`);
    await d.toast('Restored T-001 and 2 subtasks');
    assert.deepEqual(await inTrash(project, ids), ['T-001-3'], 'in the trash after restoring the main task');
    await page.waitForSelector(`${PANEL} [aria-label="Restore T-001-3"]`, WAIT);
    await d.click(`${PANEL} [aria-label="Restore T-001-3"]`);
    await d.toast('Restored T-001-3');
    assert.deepEqual(await inTrash(project, ids), []);
    await d.has(`${card('T-001')} .progress-text`, '0/3');
  });

  await step(`${view}: Empty Trash names all the tasks it deletes`, async () => {
    const project = await projectWith({ title: 'Shed' }, { title: 'Roof', parentId: 'T-001' }, { title: 'Pond' }, { title: 'Fish', parentId: 'T-002' });
    for (const id of ['T-001', 'T-001-1', 'T-002-1']) assert.equal((await api('PUT', `/projects/${project}/tasks/${id}`, { trashedAt: new Date().toISOString() })).status, 200);
    await start(project);
    await page.click('.trash-toolbar-btn');
    await d.click(`${PANEL} button`, 'Empty Trash');
    await d.has(PANEL, 'permanently deleted. No undo.');
    assert.match(await page.$eval(PANEL, node => node.textContent), /3 tasks will be permanently deleted/);
    await d.click(`${PANEL} button`, 'Delete forever');
    await d.toast('3 tasks permanently deleted');
    await page.waitForFunction(() => window.appState.tasks.length === 1, WAIT);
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

  await step(`${view}: a refused move does not take the card away from where the next move put it`, async () => {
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
    const answer = await done(await held);
    assert.equal((await api('PUT', `/projects/${project}/tasks/T-001`, { status: 'open' })).status, 200); // what a read would find before that
    const list = new RegExp(`^/api/projects/${project}/tasks(\\?|$)`);
    const read = page.waitForResponse(response => list.test(d.pathOf(response.request())), { timeout: 2000 }).catch(() => null);
    d.reply(first, 500, { error: 'Something broke' });
    await d.toast('Failed to move');
    await (await read)?.text().catch(() => {});
    await d.frames();
    assert.equal(await page.evaluate(() => window.appState.tasks[0].status), 'review', 'status on the board');
    await answer();
    await statusOf('T-001', 'review');
  });

  await step(`${view}: a title started for a new task stays with its project`, async () => {
    const project = await projectWith({ title: 'Shed' });
    const other = await projectWith({ title: 'Pond' });
    const picked = () => page.$$eval('.add-task-form .priority-selector button', nodes => nodes.filter(node => !node.classList.contains('opacity-50')).map(node => node.textContent.trim()));
    const titleIs = async (wanted) => {
      await page.waitForSelector('.add-task-btn, #newTaskTitle', WAIT);
      assert.equal(await page.$eval('.column[data-status="backlog"]', column => column.querySelector('#newTaskTitle')?.value ?? null), wanted, 'title in the form');
    };
    const go = async (name) => {
      await d.project(name);
      await page.waitForFunction(title => window.appState.tasks.some(task => task.title === title), WAIT, name === project ? 'Shed' : 'Pond');
    };
    await start(project);
    await d.click('.add-task-btn');
    await page.type(TITLE, 'Harvest');
    await d.click('.add-task-form .priority-selector button', 'high');
    await go(other);
    await titleIs(null);
    await go(project);
    await titleIs('Harvest');
    assert.deepEqual(await picked(), ['high']);

    // Also after loading the page anew.
    await d.open({ project });
    await d.tab('tasks');
    await titleIs('Harvest');

    // Cancel and Escape give it up.
    for (const giveUp of [() => d.click('.add-task-form button', 'Cancel'), async () => { await page.focus(TITLE); await page.keyboard.press('Escape'); }]) {
      if (!await page.$(TITLE)) {
        await d.click('.add-task-btn');
        await page.type(TITLE, 'Harvest');
      }
      await giveUp();
      await go(other);
      await go(project);
      await titleIs(null);
    }

    // A task that was created leaves nothing behind, also if its answer comes elsewhere.
    await d.click('.add-task-btn');
    await page.type(TITLE, 'Harvest');
    const held = new Promise((resolve) => {
      d.answer = (request, url) => {
        const creates = prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() === 'POST';
        if (!creates || url !== `/api/projects/${project}/tasks`) return false;
        d.answer = null;
        resolve(request);
        return true;
      };
    });
    await page.keyboard.press('Enter');
    const answer = await done(await held);
    await go(other);
    await go(project);
    await titleIs(null); // it is on its way, nobody can send it twice
    await go(other);
    await answer();
    await go(project);
    await titleIs(null);

    // One that was refused is there again.
    await d.click('.add-task-btn');
    await page.type(TITLE, 'Seeds');
    const refused = new Promise((resolve) => {
      d.answer = (request, url) => {
        const creates = prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() === 'POST';
        if (!creates || url !== `/api/projects/${project}/tasks`) return false;
        d.answer = null;
        resolve(request);
        return true;
      };
    });
    await page.keyboard.press('Enter');
    const request = await refused;
    await go(other);
    d.reply(request, 500, { error: 'Something broke' });
    await d.toast('was not created');
    await go(project);
    await titleIs('Seeds');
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
