'use strict';

/**
 * T-553: a description that was changed and not saved keeps the panel of its task open,
 * whatever is pressed to leave it, and the panel says so. Without a change nothing is said.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-task-panel-unsaved-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Text that is not saved, in the task panel (T-553)');
const PANEL = '[data-detail-panel]';
const FIELD = `${PANEL} textarea[placeholder="Describe what this task is about"]`;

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
  for (const task of [{ title: 'Shed' }, { title: 'Roof', parentId: 'T-001' }, { title: 'Tiles', parentId: 'T-001' }]) {
    assert.equal((await api('POST', `/projects/${project}/tasks`, { ...task, description: 'What to do.', status: 'open' })).body.ok, true);
  }
  const { tasks } = (await api('GET', `/projects/${project}/tasks`)).body;
  const idOf = title => tasks.find(task => task.title === title).id;
  const [parent, child] = [idOf('Shed'), idOf('Roof')];
  const read = async id => (await api('GET', `/projects/${project}/tasks/${id}`)).body.task;

  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  const d = driver(page, { base, prefix, asked: [] });
  await page.setRequestInterception(true);
  page.on('request', (request) => { if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {}); });
  const task = async (id, title) => {
    await d.open({ project, task: id });
    await d.panel(title);
  };
  const type = async () => {
    await d.click(`${PANEL} [title="Click to edit"]`, 'What to do.');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, FIELD);
    await page.keyboard.type('Mine. ');
  };
  const press = selector => page.$eval(selector, node => node.click());
  const overlay = () => page.evaluate(selector => document.querySelector(selector).previousElementSibling.click(), PANEL);
  const labelled = label => press(`${PANEL} button[aria-label="${label}"]`);

  await page.bringToFront();
  await step(`${view}: every way out keeps the panel and the text, and says so`, async () => {
    const ways = [
      ['the background', overlay],
      ['Escape in the field', () => page.focus(FIELD).then(() => page.keyboard.press('Escape'))],
      ['Escape beside it', async () => { await page.focus(PANEL); await page.keyboard.press('Escape'); }],
      ['the parent', () => d.click(`${PANEL} button`, parent)],
      ['Create spec', () => labelled('Create spec')],
      ['Archive', () => labelled('Archive task')],
      ['Move', () => labelled('Move task or change parent')],
      ['Delete', () => labelled('Delete task')],
      ['the cross', () => page.evaluate((selector) => [...document.querySelectorAll(`${selector} button`)].find(node => node.querySelector('svg.lucide-x')).click(), PANEL)],
    ];
    const lost = [];
    for (const [way, leave] of ways) {
      await task(child, 'Roof');
      await type();
      await leave();
      await d.frames();
      const { value, said } = await page.evaluate(selector => ({
        value: document.querySelector(selector)?.value,
        said: [...document.querySelectorAll('.toast')].some(node => node.textContent.includes('stays open: it has text that is not saved.')),
      }), FIELD);
      if (!value?.includes('Mine.') || !said) lost.push(way);
    }
    assert.deepEqual(lost, []);
    const now = await read(child);
    assert.deepEqual([now.description, now.trashedAt, now.specFile, now.status], ['What to do.', null, null, 'open']);
  });
  await step(`${view}: also a subtask`, async () => {
    await task(parent, 'Shed');
    await type();
    await d.has(PANEL, child);
    await page.evaluate((selector, id) => [...document.querySelectorAll(`${selector} span`)].find(node => node.textContent === id).click(), PANEL, child);
    await d.toast(`${parent} stays open`);
    assert.ok((await page.$eval(FIELD, node => node.value)).includes('Mine.'));
  });
  await step(`${view}: “Cancel” gives the text up, “Save” keeps it, and then it closes without a word`, async () => {
    for (const [button, saved] of [['Cancel', 'What to do.'], ['Save', 'Mine. ']]) {
      await task(child, 'Roof');
      await type();
      await d.click(`${PANEL} button`, button);
      await page.waitForFunction(selector => !document.querySelector(selector), WAIT, FIELD);
      await d.has(`${PANEL} [title="Click to edit"]`, saved);
      await page.focus(PANEL);
      await page.keyboard.press('Escape');
      await d.noPanel();
      assert.equal(await page.$('.toast'), null);
    }
    await page.waitForFunction(id => window.appState.tasks.find(entry => entry.id === id).description.startsWith('Mine.'), WAIT, child);
    await api('PUT', `/projects/${project}/tasks/${child}`, { description: 'What to do.' });
  });
  await step(`${view}: a description that could not be saved is in the field again`, async () => {
    await task(child, 'Roof');
    await type();
    const held = d.holdChange(project, child);
    await d.click(`${PANEL} button`, 'Save');
    d.reply(await held, 500, { error: 'Something broke' });
    await d.toast('Description save failed');
    await page.waitForFunction(selector => document.querySelector(selector)?.value.includes('Mine.'), WAIT, FIELD);
    assert.equal((await read(child)).description, 'What to do.');
    await d.click(`${PANEL} button`, 'Save');
    await page.waitForFunction(selector => !document.querySelector(selector), WAIT, FIELD);
    await d.toast('Description');
    assert.match((await read(child)).description, /Mine\./);
    await api('PUT', `/projects/${project}/tasks/${child}`, { description: 'What to do.' });
  });
  await step(`${view}: an unchanged text asks nothing`, async () => {
    await task(child, 'Roof');
    await d.click(`${PANEL} [title="Click to edit"]`, 'What to do.');
    await page.waitForSelector(FIELD, WAIT);
    await overlay();
    await d.noPanel();
    assert.equal(await page.$('.toast'), null);
  });
  await step(`${view}: Escape in the title ends only that; pressing the cross saves the title`, async () => {
    await task(child, 'Roof');
    const title = async (text) => {
      await d.click(`${PANEL} h2`, 'Roof');
      await page.waitForFunction(selector => document.activeElement?.matches(`${selector} textarea`), WAIT, PANEL);
      await page.keyboard.type(text);
    };
    await title('Never');
    await page.keyboard.press('Escape');
    await d.has(`${PANEL} h2`, 'Roof');
    await d.frames();
    assert.ok(await page.$(PANEL));
    await title('Roof and gutter');
    const cross = await page.evaluateHandle(selector => [...document.querySelectorAll(`${selector} button`)].find(node => node.querySelector('svg.lucide-x')), PANEL);
    await cross.click();
    await d.toast('Task title updated');
    assert.equal((await read(child)).title, 'Roof and gutter');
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
