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
  page.on('request', (request) => { if (!silent || !d.isSnapshot(request)) request.continue().catch(() => {}); });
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
