'use strict';

/**
 * T-554: every project has a T-001. What is done to one in the first project stays there:
 * Undo, and answers that come once another project is on the board.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-tasks-other-project-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Tasks with the same number in two projects (T-554)');
const TITLES = ['Sow', 'Water', 'Weed'];

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function walk(browser, view, { base, prefix, api, errors }) {
  // Two projects of its own for each view, with the same numbers.
  const [first, second] = [`${prefix ? 'page' : 'board'}-first`, `${prefix ? 'page' : 'board'}-second`];
  for (const project of [first, second]) {
    assert.equal((await api('POST', '/projects', { name: project })).status, 201);
    for (const title of TITLES) {
      assert.equal((await api('POST', `/projects/${project}/tasks`, { title: `${title} in ${project}`, status: 'open' })).body.ok, true);
    }
  }
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  // A task of the first project on the board of the second, if only for a moment: the next look for changes puts it right.
  await page.evaluateOnNewDocument((one, other) => {
    window.strangers = [];
    const look = () => {
      const { viewedProject, tasks } = window.appState || {};
      if (viewedProject === other) window.strangers.push(...tasks.filter(({ title }) => title.endsWith(one)).map(({ id, title }) => `${id} ${title}`));
      requestAnimationFrame(look);
    };
    look();
  }, first, second);
  const d = driver(page, { base, prefix, asked: [] });
  await page.setRequestInterception(true);
  page.on('request', (request) => { if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {}); });

  const taskOf = async (project, id) => (await api('GET', `/projects/${project}/tasks/${id}`)).body.task;
  const tasksOf = async project => (await api('GET', `/projects/${project}/tasks`)).body.tasks.map(({ id, title, status, trashedAt }) => [id, title, status, Boolean(trashedAt)]);
  // What the page itself holds, before the next look for changes can put it right.
  const shown = () => page.evaluate(() => window.appState.tasks.map(({ id, title, status, trashedAt }) => [id, title, status, Boolean(trashedAt)]));
  const card = id => `.column [data-task-id="${id}"]`;
  const board = async (project) => {
    await d.project(project);
    await has(card('T-003'), project);
  };
  const has = (selector, text) => d.has(selector, text);
  const start = async () => { // both boards as the server has them
    d.answer = null;
    await d.open({ project: first });
    await d.tab('tasks');
    await board(first);
    await d.toastsGone();
  };
  const trash = async (id) => {
    await page.$eval(`${card(id)} .card-hover-btn-delete`, button => button.click());
    await d.click('[role="dialog"] button', 'Move to Trash');
  };
  // The next POST for a new task of this project waits.
  const holdNew = project => new Promise((resolve) => {
    d.answer = (request, url) => {
      const creates = prefix ? request.postData()?.includes('"method":"POST"') && request.postData().includes('"flowboard.api.write"') : request.method() === 'POST';
      if (!creates || url !== `/api/projects/${project}/tasks`) return false;
      d.answer = null;
      resolve(request);
      return true;
    };
  });
  const reply = async (request, status, body) => {
    const answered = page.waitForResponse(response => response.request() === request, WAIT);
    d.reply(request, status, body);
    await (await answered).text();
    await d.frames();
  };
  // The server does what was asked, its answer comes after `meanwhile`.
  const late = async (request, method, path, body, meanwhile) => {
    const answer = await api(method, path, body);
    await meanwhile();
    await reply(request, answer.status, answer.body);
    return answer;
  };
  const untouched = async (before, what) => {
    assert.deepEqual(await page.evaluate(() => [...new Set(window.strangers)]), [], `${what}: seen on the board`);
    assert.deepEqual(await shown(), before, `${what}: on the board`);
    assert.deepEqual(await tasksOf(second), before, `${what}: on the server`);
  };
  // By keyboard: picks the card up, one column to the right, and lets it go.
  const move = async (id) => {
    await page.focus(card(id));
    for (const key of ['Space', 'ArrowRight', 'Space']) await page.keyboard.press(key);
  };

  await page.bringToFront();
  await step(`${view}: Undo restores the deleted task`, async () => {
    await start();
    await trash('T-001');
    await d.click('[role="status"] button', 'Undo');
    await d.toast('Restored');
    assert.equal((await taskOf(first, 'T-001')).trashedAt, null);
    await has(card('T-001'), first);
  });
  await step(`${view}: Undo is gone in another project, and does not touch the task with the same number there`, async () => {
    const trashedAt = '2026-01-01T00:00:00.000Z';
    await api('PUT', `/projects/${second}/tasks/T-002`, { trashedAt });
    await start();
    await trash('T-002');
    await has('[role="status"]', 'T-002 moved to Trash');
    await d.project(second);
    await has(card('T-003'), second);
    const undo = await page.$$eval('[role="status"] button', buttons => {
      const button = buttons.find(node => node.textContent.includes('Undo'));
      button?.click();
      return Boolean(button);
    });
    await d.frames();
    assert.equal(undo, false, 'no Undo is offered');
    assert.equal((await taskOf(second, 'T-002')).trashedAt, trashedAt);
    assert.ok((await taskOf(first, 'T-002')).trashedAt);
    for (const project of [first, second]) await api('PUT', `/projects/${project}/tasks/T-002`, { trashedAt: null });
  });
  await step(`${view}: a late answer about a deleted task`, async () => {
    await start();
    const before = await tasksOf(second);
    const held = d.holdChange(first, 'T-001');
    await trash('T-001');
    await late(await held, 'PUT', `/projects/${first}/tasks/T-001`, { trashedAt: new Date().toISOString() }, () => board(second));
    await untouched(before, 'deleted');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(node => node.textContent === 'Undo')), false);
  });
  await step(`${view}: a late answer to Undo`, async () => {
    await api('PUT', `/projects/${first}/tasks/T-001`, { trashedAt: null });
    await start();
    const before = await tasksOf(second);
    await trash('T-001');
    await has('[role="status"]', 'T-001 moved to Trash');
    const held = d.holdChange(first, 'T-001');
    await d.click('[role="status"] button', 'Undo');
    await late(await held, 'PUT', `/projects/${first}/tasks/T-001`, { trashedAt: null }, () => board(second));
    await untouched(before, 'undone');
  });
  await step(`${view}: a late answer to a restore from the trash`, async () => {
    await api('PUT', `/projects/${first}/tasks/T-001`, { trashedAt: new Date().toISOString() });
    await start();
    const before = await tasksOf(second);
    await d.click('.trash-toolbar-btn');
    const held = d.holdChange(first, 'T-001');
    await page.waitForSelector('[aria-label="Restore T-001"]', WAIT);
    await page.$eval('[aria-label="Restore T-001"]', button => button.click());
    await late(await held, 'PUT', `/projects/${first}/tasks/T-001`, { trashedAt: null }, () => board(second));
    await untouched(before, 'restored');
    assert.equal(await page.$('[aria-label="Close trash panel"]'), null, 'the trash of the other project does not open');
  });
  await step(`${view}: a late answer about a new task, and the form does not go along`, async () => {
    await start();
    const before = await tasksOf(second);
    await d.click('.add-task-btn');
    await page.type('#newTaskTitle', 'Harvest');
    const held = holdNew(first);
    await page.keyboard.press('Enter');
    const { body } = await late(await held, 'POST', `/projects/${first}/tasks`, { title: 'Harvest', priority: 'medium', status: 'backlog' }, () => board(second));
    await untouched(before, 'created');
    await d.toast(`Created ${body.task.id} in ${first}`);
    assert.equal(await page.$('#newTaskTitle'), null);
  });
  await step(`${view}: a late answer about a moved task`, async () => {
    await start();
    const before = await tasksOf(second);
    const held = d.holdChange(first, 'T-003');
    await move('T-003');
    // T-561: the look for changes after the switch is over, or it can put the board right before anybody sees it.
    await late(await held, 'PUT', `/projects/${first}/tasks/T-003`, { status: 'in-progress' }, async () => { await board(second); await d.look(); });
    await untouched(before, 'moved');
    await api('PUT', `/projects/${first}/tasks/T-003`, { status: 'open' });
  });
  await step(`${view}: a late refusal to move one does not bring the former board back`, async () => {
    await start();
    const before = await tasksOf(second);
    const held = d.holdChange(first, 'T-003');
    await move('T-003');
    const request = await held;
    await board(second);
    await reply(request, 500, { error: 'Something broke' });
    await d.toast('Failed to move');
    await untouched(before, 'refused');
    await d.toast(`Failed to move T-003 in ${first}`);
  });
  await step(`${view}: in the same project a refusal takes back only what was moved`, async () => {
    await start();
    const held = d.holdChange(first, 'T-003');
    await move('T-003');
    const request = await held;
    await has('.column[data-status="in-progress"]', `Weed in ${first}`);
    await api('PUT', `/projects/${first}/tasks/T-002`, { title: 'Changed by an agent' });
    await d.look();
    await has(card('T-002'), 'Changed by an agent');
    await reply(request, 500, { error: 'Something broke' });
    await d.toast('Failed to move task');
    await has('.column[data-status="open"]', `Weed in ${first}`);
    assert.match(await d.text(card('T-002')), /Changed by an agent/);
  });
  await step(`${view}: a card that was picked up is not let go in another project`, async () => {
    await start();
    const before = await tasksOf(second);
    await page.focus(card('T-003'));
    for (const key of ['Space', 'ArrowRight']) await page.keyboard.press(key);
    await board(second);
    await page.focus(card('T-003'));
    await page.keyboard.press('Space');
    await d.frames();
    await untouched(before, 'picked up');
  });
  await step(`${view}: in the panel, a late refusal takes back only what was changed there`, async () => {
    await start();
    await page.click(`${card('T-003')} .task-title`);
    await d.panel(`Weed in ${first}`);
    await d.click('[data-detail-panel] h2');
    await page.waitForSelector('[data-detail-panel] textarea', WAIT);
    await page.type('[data-detail-panel] textarea', ' soon');
    const held = d.holdChange(first, 'T-003');
    await page.keyboard.press('Enter');
    const request = await held;
    await api('PUT', `/projects/${first}/tasks/T-003`, { priority: 'high' });
    await d.look();
    await page.waitForFunction(() => window.appState.tasks.find(({ id }) => id === 'T-003').priority === 'high', WAIT);
    await reply(request, 500, { error: 'Something broke' });
    await d.toast('Title update failed');
    const task = await page.evaluate(() => { const { title, priority } = window.appState.tasks.find(({ id }) => id === 'T-003'); return [title, priority]; });
    assert.deepEqual(task, [`Weed in ${first}`, 'high']);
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
