'use strict';

/**
 * T-563: claiming, routing, releasing and approving in the panel of a task show the new
 * state there and on the board, and say no error.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-task-panel-actions-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Actions in the panel of a task (T-563)');
const PANEL = '[data-detail-panel]';

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function walk(browser, view, { base, prefix, api, errors }) {
  const project = prefix ? 'page' : 'board';
  assert.equal((await api('POST', '/projects', { name: project })).status, 201);
  assert.equal((await api('PUT', '/status', { project, agentId: 'helper' })).status, 200);
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  const d = driver(page, { base, prefix, asked: [] });
  // No look for changes gets an answer: what is shown comes from the answers to the actions.
  let silent = false;
  await page.setRequestInterception(true);
  page.on('request', (request) => { if (d.answer?.(request, d.pathOf(request))) return; if (!silent || !d.isSnapshot(request)) request.continue().catch(() => {}); });
  const board = (id, wanted) => page.waitForFunction((task, fields) => {
    const found = window.appState.tasks.find(entry => entry.id === task);
    return Object.entries(fields).every(([field, value]) => (found[field] ?? null) === value);
  }, WAIT, id, wanted);
  const button = label => d.has(`${PANEL} button`, label);
  const noError = async () => assert.deepEqual(await page.$$eval('.toast', nodes => nodes.map(node => node.textContent).filter(text => /failed/i.test(text))), []);

  await page.bringToFront();
  await step(`${view}: route, claim, release and approve show the new state, without an error`, async () => {
    const { id } = (await api('POST', `/projects/${project}/tasks`, { title: 'Shed', status: 'open' })).body.task;
    await d.open({ project, task: id });
    await d.panel('Shed');
    silent = true;
    // Only the panel of the one who claimed it offers the release.
    await page.evaluate(() => { window.appState.agentId = 'human'; });

    await d.click(`${PANEL} button[aria-label="Route to agent"]`);
    await d.click('.animate-pop-in button', '@helper');
    await page.waitForSelector(`${PANEL} [title="Routed to helper"]`, WAIT);
    await board(id, { routedAgent: 'helper', status: 'open' });
    await noError();
    await d.click(`${PANEL} button[aria-label="Route to agent"]`);
    await d.click('.animate-pop-in button', 'Clear route');
    await board(id, { routedAgent: null });
    await noError();

    await d.click(`${PANEL} button`, 'Claim');
    await d.toast('claim');
    await noError();
    await button('Release');
    await d.has(`${PANEL} button[aria-label="Change status"]`, 'In Progress');
    await board(id, { agent: 'human', status: 'in-progress' });

    await d.click(`${PANEL} button`, 'Release');
    await d.toast('Task released');
    await button('Claim');
    await d.has(`${PANEL} button[aria-label="Change status"]`, 'Open');
    await noError();

    for (const [label, status] of [['Review', 'review'], ['Done', 'done']]) {
      await d.click(`${PANEL} button[aria-label="Change status"]`);
      await d.click('.animate-pop-in button', label);
      await board(id, { status });
      await d.has(`${PANEL}`, `-> ${status}`); // it has its answer
      await d.has(`${PANEL} button[aria-label="Change status"]`, label);
      await noError();
    }
    assert.equal((await api('GET', `/projects/${project}/tasks/${id}`)).body.task.status, 'done');
  });
  await step(`${view}: a task that is given up is archived without a day of completion, a finished one keeps it`, async () => {
    silent = false;
    for (const status of ['backlog', 'open', 'in-progress', 'done']) {
      const { id } = (await api('POST', `/projects/${project}/tasks`, { title: `Old ${status}`, status: status === 'done' ? 'open' : status })).body.task;
      if (status === 'done') await api('PUT', `/projects/${project}/tasks/${id}`, { status });
      await d.open({ project, task: id });
      await d.panel(`Old ${status}`);
      await page.evaluate(selector => document.querySelector(`${selector} [aria-label="Archive task"]`).click(), PANEL);
      await d.has(PANEL, `Archive ${id}?`);
      await page.evaluate(selector => [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === 'Archive').click(), PANEL);
      await d.toast(`${id} archived`);
      const { task } = (await api('GET', `/projects/${project}/tasks/${id}`)).body;
      assert.deepEqual([task.status, Boolean(task.completed)], ['archived', status === 'done'], status);
    }
  });
  // Archiving in the panel of this task, up to the message about it.
  const archive = async (id, message) => {
    await d.toastsGone();
    await page.evaluate(selector => document.querySelector(`${selector} [aria-label="Archive task"]`).click(), PANEL);
    await d.has(PANEL, `Archive ${id}?`);
    await page.evaluate(selector => [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === 'Archive').click(), PANEL);
    await d.toast(message);
  };
  const create = async more => (await api('POST', `/projects/${project}/tasks`, { status: 'open', ...more })).body.task.id;
  const read = async id => (await api('GET', `/projects/${project}/tasks/${id}`)).body.task;
  await step(`${view}: a main task with a subtask that is not done is not archived, and stays as it was`, async () => {
    silent = false;
    const id = await create({ title: 'Main' });
    const sub = await create({ title: 'Part', parentId: id });
    await d.open({ project, task: id });
    await d.panel('Main');
    await archive(id, `Archive failed: Cannot archive: 1 subtask(s) not done (${sub})`);
    const task = await read(id);
    assert.deepEqual([task.status, task.completed], ['open', null]);
    await api('PUT', `/projects/${project}/tasks/${sub}`, { status: 'done' });
    await archive(id, `${id} archived`);
    assert.equal((await read(id)).status, 'archived');
  });
  await step(`${view}: a panel that is behind archives a finished task with its day of completion`, async () => {
    silent = false;
    const id = await create({ title: 'Behind', status: 'in-progress' });
    await d.open({ project, task: id });
    await d.panel('Behind');
    silent = true; // the panel does not hear that it was finished
    await api('PUT', `/projects/${project}/tasks/${id}`, { status: 'done' });
    const { completed } = await read(id);
    assert.ok(completed);
    await d.has(`${PANEL} button[aria-label="Change status"]`, 'In Progress');
    await archive(id, `${id} archived`);
    const task = await read(id);
    assert.deepEqual([task.status, task.completed], ['archived', completed]);
  });
  await step(`${view}: also if it is in the archive by now`, async () => {
    silent = false;
    const id = await create({ title: 'Far behind', status: 'in-progress' });
    await d.open({ project, task: id });
    await d.panel('Far behind');
    silent = true;
    for (const status of ['done', 'archived']) await api('PUT', `/projects/${project}/tasks/${id}`, { status });
    const { completed } = await read(id);
    assert.ok(completed);
    await archive(id, `${id} archived`);
    const task = await read(id);
    assert.deepEqual([task.status, task.completed], ['archived', completed]);
  });
  await step(`${view}: a task that could not be archived is not finished by that`, async () => {
    silent = false;
    const id = await create({ title: 'Refused' });
    await d.open({ project, task: id });
    await d.panel('Refused');
    let refused = 0;
    d.answer = (request, url) => {
      if (url !== `/api/projects/${project}/tasks/${id}` || !request.postData()?.includes('archived')) return false;
      d.answer = null;
      refused += 1;
      return d.reply(request, 500, { error: 'Something broke' });
    };
    await archive(id, 'Archive failed: Something broke');
    assert.equal(refused, 1);
    let task = await read(id);
    assert.deepEqual([task.status, task.completed], ['open', null]);
    await archive(id, `${id} archived`);
    task = await read(id);
    assert.deepEqual([task.status, task.completed], ['archived', null]);
  });
  await step(`${view}: a task an agent still holds after it went back to open can be released`, async () => {
    silent = false;
    const { id } = (await api('POST', `/projects/${project}/tasks`, { title: 'Held', status: 'open' })).body.task;
    const claim = agent => api('POST', `/projects/${project}/tasks/${id}/claim`, { agent, lease: 600 });
    assert.equal((await claim('helper')).status, 200);
    await d.open({ project, task: id });
    await d.panel('Held');
    await page.waitForSelector(`${PANEL} [title^="Claimed by helper"]`, WAIT);
    assert.ok(!(await page.$$eval(`${PANEL} button`, nodes => nodes.map(node => node.textContent))).includes('Release'), 'not while it is at work');
    await api('PUT', `/projects/${project}/tasks/${id}`, { status: 'open' });
    assert.equal((await claim('other')).status, 409);
    await d.open({ project, task: id });
    await d.panel('Held');
    await d.click(`${PANEL} button`, 'Release');
    await d.toast('Task released');
    assert.equal((await claim('other')).status, 200);
  });
  await step(`${view}: with an agent id, what is claimed here can be released here, and nothing of others`, async () => {
    silent = false;
    const id = await create({ title: 'Mine' });
    const buttons = () => page.$$eval(`${PANEL} button`, nodes => nodes.map(node => node.textContent));
    const opened = async (title, holder) => {
      await d.open({ project, task: id });
      await d.panel(title);
      await page.waitForSelector(`${PANEL} [title^="Claimed by ${holder}"]`, WAIT);
    };
    await d.open({ project, task: id });
    await d.panel('Mine');
    await d.click(`${PANEL} button`, 'Claim');
    await board(id, { agent: 'e2e', status: 'in-progress' }); // the agent id of the page
    await d.toast('Task claimed');
    await d.frames();
    assert.ok((await buttons()).includes('Release'), 'Release after claiming');
    await d.has(PANEL, 'Task claimed by e2e'); // the feed names who holds it
    await opened('Mine', 'you');
    await d.click(`${PANEL} button`, 'Release');
    await d.toast('Task released');
    await board(id, { claimedAt: null });
    // Claimed as the user, as without an agent id.
    assert.equal((await api('POST', `/projects/${project}/tasks/${id}/claim`, { agent: 'human', lease: 600 })).status, 200);
    await opened('Mine', 'you');
    assert.ok((await buttons()).includes('Release'), 'Release for what the user holds');
    assert.equal((await api('POST', `/projects/${project}/tasks/${id}/release`, { agent: 'human', force: true })).status, 200);
    assert.equal((await api('POST', `/projects/${project}/tasks/${id}/claim`, { agent: 'helper', lease: 600 })).status, 200);
    await opened('Mine', 'helper');
    assert.ok(!(await buttons()).includes('Release'), 'no Release for what another agent works on');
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
