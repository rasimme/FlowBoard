'use strict';

/**
 * T-553: a changed text in the editor of the Files page is never lost without a word. It is
 * there again after another project, page or file, after going back and after loading the page
 * anew, always in its own file. Escape and Cancel ask first. An unchanged text asks nothing.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-files-unsaved-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MOD, withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Text that is not saved, in Files (T-553)');
const EDITOR = '.file-preview .cm-content';

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function walk(browser, view, { base, prefix, theme, api, projects, errors }) {
  const name = prefix ? 'page' : 'board';
  const [first, second] = [`${name}-first`, `${name}-second`];
  const fileOf = (project, file) => path.join(projects, project, file);
  for (const project of [first, second]) {
    assert.equal((await api('POST', '/projects', { name: project })).status, 201);
    for (const file of ['notes', 'other']) {
      assert.ok((await api('POST', `/projects/${project}/files/context`, { filename: `${file}.md`, content: `# ${file} of ${project}\n` })).status < 300);
    }
  }
  assert.ok((await api('POST', `/projects/${first}/files/design`, { filename: 'D-001-loans.md', content: '# Loans\n\n> A tool goes out and comes back.\n' })).status < 300);
  const reset = () => { for (const project of [first, second]) for (const file of ['notes', 'other']) fs.writeFileSync(fileOf(project, `context/${file}.md`), `# ${file} of ${project}\n`); };

  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  const d = driver(page, { base, prefix, theme, asked: [] });
  let asked = 0; // by the browser, before the page is left
  page.on('dialog', () => { asked += 1; });
  const writes = [];
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = d.pathOf(request);
    const isWrite = prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() === 'PUT';
    if (isWrite && url.includes('/files/')) writes.push(url);
    if (!d.answer?.(request, url)) request.continue().catch(() => {});
  });
  const holdSave = () => new Promise((resolve) => {
    d.answer = (request, url) => {
      const isWrite = prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() === 'PUT';
      if (!isWrite || !url.includes('/files/')) return false;
      d.answer = null;
      resolve(request);
      return true;
    };
  });

  const typed = () => page.$eval(EDITOR, node => node.textContent).catch(() => null);
  const isTyped = text => d.has(EDITOR, text);
  const open = async (file, text = null) => {
    await d.click('.tree-item:not(.directory)', file);
    await d.has('.file-preview-name', file);
    if (text) await d.has('.file-preview-body', text);
  };
  const edit = async (text) => {
    await page.waitForSelector('.file-preview-actions button[title="Edit"]', WAIT);
    await page.$eval('.file-preview-actions button[title="Edit"]', node => node.click());
    await page.waitForSelector(EDITOR, WAIT);
    if (text) await type(text);
  };
  const type = async (text) => {
    await page.click(EDITOR);
    await page.keyboard.down(MOD);
    await page.keyboard.press(MOD === 'Meta' ? 'ArrowDown' : 'End');
    await page.keyboard.up(MOD);
    await page.keyboard.type(text);
    await isTyped(text);
  };
  const save = () => page.$eval('.file-preview-actions button[title^="Save"]', node => node.click());
  const closed = () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, EDITOR);
  const question = () => page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].some(node => node.textContent.includes('Discard your changes?')));
  // A page of its own for each step, without texts of the one before.
  const start = async (project = first) => {
    d.answer = null;
    reset();
    await page.evaluate(() => { try { sessionStorage.clear(); } catch { /* not there yet */ } });
    await d.open({ project });
    await d.tab('files');
    await open('notes.md', `notes of ${project}`);
  };
  const nothingWritten = () => {
    for (const project of [first, second]) for (const file of ['notes', 'other']) assert.equal(fs.readFileSync(fileOf(project, `context/${file}.md`), 'utf8'), `# ${file} of ${project}\n`);
  };

  await page.bringToFront();
  await step(`${view}: another project and back: the text is there, and in no other project`, async () => {
    await start();
    await edit('mine');
    await d.project(second);
    await open('notes.md', `notes of ${second}`);
    assert.equal(await typed(), null, 'the other file is only shown');
    await d.project(first);
    await isTyped('mine');
    await d.has('.file-preview-name', 'context/notes.md');
    nothingWritten();
    await save();
    await closed();
    assert.match(fs.readFileSync(fileOf(first, 'context/notes.md'), 'utf8'), /mine/);
    assert.equal(fs.readFileSync(fileOf(second, 'context/notes.md'), 'utf8'), `# notes of ${second}\n`);
    assert.equal(await page.$('.unsaved-dot'), null, 'nothing is marked any more');
  });
  await step(`${view}: the same text in the same file of another project does not count as saved here`, async () => {
    await start(second);
    await edit('taken over');
    fs.writeFileSync(fileOf(first, 'context/notes.md'), `# notes of ${second}\ntaken over`);
    await d.project(first);
    await open('notes.md', 'taken over');
    await d.project(second);
    await isTyped('taken over');
    assert.equal(fs.readFileSync(fileOf(second, 'context/notes.md'), 'utf8'), `# notes of ${second}\n`);
    assert.ok(await page.$('.unsaved-dot'), 'it is marked');
  });
  await step(`${view}: another page and back`, async () => {
    await start();
    await edit('mine');
    await d.tab('tasks');
    await page.waitForSelector('.kanban', WAIT);
    await d.tab('files');
    await isTyped('mine');
  });
  await step(`${view}: another file and back: each has its own text, and the tree says which ones`, async () => {
    await start();
    await edit('mine');
    await open('other.md', `other of ${first}`);
    assert.equal(await typed(), null);
    const marked = () => page.$$eval('.tree-item', items => items.filter(item => item.querySelector('.unsaved-dot')).map(item => item.querySelector('.tree-name').textContent));
    assert.deepEqual(await marked(), ['notes.md']);
    await edit('yours');
    await open('notes.md');
    await isTyped('mine');
    assert.ok(!(await typed()).includes('yours'));
    assert.deepEqual(await marked(), ['notes.md', 'other.md']);
    await open('other.md');
    await isTyped('yours');
    assert.ok(!(await typed()).includes('mine'));
    nothingWritten();
  });
  await step(`${view}: the back button and forward again`, async () => {
    await start();
    await d.go({ project: first, topic: 'D-001' });
    await d.title('Loans');
    await d.tab('files');
    await open('notes.md');
    await edit('mine');
    await d.back();
    await d.title('Loans');
    await d.forward();
    await isTyped('mine');
  });
  await step(`${view}: loading the page anew: the browser asks, and the text is there again`, async () => {
    await start();
    await edit('mine');
    asked = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(asked, 1);
    await page.waitForSelector('#tabBar .tab.active', WAIT);
    await page.waitForFunction(id => window.appState?.viewedProject === id, WAIT, first);
    await d.tab('files');
    await isTyped('mine');
    await save();
    await closed();
    assert.match(fs.readFileSync(fileOf(first, 'context/notes.md'), 'utf8'), /mine/);
  });
  await step(`${view}: loaded anew, the browser asks also for a text nobody has opened since, and no more once that is given up`, async () => {
    await start();
    await edit('mine');
    await open('other.md', `other of ${first}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(id => window.appState?.viewedProject === id && document.querySelector('#tabBar .tab.active'), WAIT, first);
    await d.tab('tasks');
    await page.waitForSelector('.kanban', WAIT);
    await page.mouse.click(5, 5); // without that no browser asks
    asked = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(asked, 1);
    await page.waitForFunction(id => window.appState?.viewedProject === id && document.querySelector('#tabBar .tab.active'), WAIT, first);
    await d.tab('files');
    await open('notes.md');
    await isTyped('mine');
    await page.focus(EDITOR);
    await page.keyboard.press('Escape');
    await d.click('[role="dialog"] button', 'Discard');
    await closed();
    asked = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(asked, 0);
  });
  await step(`${view}: Escape and Cancel ask first, and “Keep editing” or another Escape keeps the text`, async () => {
    await start();
    await edit('mine');
    for (const leave of [() => page.keyboard.press('Escape'), () => page.$eval('.file-preview-actions button[title^="Cancel"]', node => node.click())]) {
      await page.focus(EDITOR);
      await leave();
      await d.has('[role="dialog"]', 'Discard your changes?');
      await d.frames();
      assert.equal(await question(), true, 'and it stays');
      await d.click('[role="dialog"] button', 'Keep editing');
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), WAIT);
      await isTyped('mine');
    }
    await page.focus(EDITOR);
    await page.keyboard.press('Escape');
    await d.has('[role="dialog"]', 'Discard your changes?');
    await d.frames();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), WAIT);
    await d.frames();
    assert.deepEqual([await question(), (await typed())?.includes('mine')], [false, true]);
    await page.focus(EDITOR);
    await page.keyboard.press('Escape');
    await d.click('[role="dialog"] button', 'Discard');
    await closed();
    await d.tab('tasks');
    await d.tab('files');
    await d.has('.file-preview-body', `notes of ${first}`);
    assert.equal(await typed(), null, 'what was given up does not come back');
    nothingWritten();
  });
  await step(`${view}: Escape in the search or in a dialog is not about the text behind it`, async () => {
    await start();
    await edit('mine');
    await page.click('button[aria-label="Search tasks"]');
    await page.waitForFunction(() => document.activeElement?.matches('input[aria-label="Search query"]'), WAIT);
    await page.keyboard.press('Escape');
    await d.frames();
    assert.deepEqual([await question(), (await typed())?.includes('mine')], [false, true]);
    await d.click('.file-upload-btn', 'New .md file');
    await page.waitForFunction(() => document.activeElement?.matches('[role="dialog"] input'), WAIT);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), WAIT);
    await d.frames();
    assert.deepEqual([await question(), (await typed())?.includes('mine')], [false, true]);
  });
  await step(`${view}: “Show hidden” leaves the editor as it is`, async () => {
    await start();
    await edit('mine');
    await d.click('.file-tree-footer button', 'Show hidden');
    await d.has('.file-tree-footer button', 'Hide operational');
    await isTyped('mine');
    await d.frames();
    assert.ok((await typed()).includes('mine'));
    await save();
    await closed();
    assert.match(fs.readFileSync(fileOf(first, 'context/notes.md'), 'utf8'), /mine/);
  });
  await step(`${view}: signed out while saving: the text stays on screen`, async () => {
    await start();
    await edit('mine');
    const held = holdSave();
    await save();
    d.reply(await held, 401, { error: 'Authentication required', code: 'AUTH_REQUIRED' });
    await d.toast('Authentication required');
    await d.frames();
    assert.ok((await typed())?.includes('mine'));
  });
  await step(`${view}: nobody knows whether it was saved: that is said, and saving again ends it`, async () => {
    for (const arrives of [true, false]) {
      await start();
      await edit(arrives ? 'arrived' : 'lost');
      const held = holdSave();
      await save();
      const request = await held;
      const file = fileOf(first, 'context/notes.md');
      const text = `# notes of ${first}\n${arrives ? 'arrived' : 'lost'}`;
      if (arrives) fs.writeFileSync(file, text);
      d.reply(request, 502, 'Bad gateway');
      await d.has('.file-conflict-banner', 'It is not known whether your text was saved');
      await save();
      await closed();
      assert.equal(fs.readFileSync(file, 'utf8'), text);
      assert.equal(await page.$('.file-conflict-banner'), null);
    }
  });
  await step(`${view}: whoever leaves while it is saved finds it saved, or can save it again`, async () => {
    await start();
    await edit('mine');
    const held = holdSave();
    await save();
    const request = await held;
    await open('other.md', `other of ${first}`);
    const answered = page.waitForResponse(response => response.request() === request, WAIT);
    request.continue();
    await (await answered).text();
    await page.waitForFunction(() => !document.querySelector('.unsaved-dot'), WAIT);
    await open('notes.md', 'mine');
    assert.equal(await typed(), null);
  });
  await step(`${view}: a file changed or deleted meanwhile: the own text is there, and nothing is overwritten`, async () => {
    await start();
    await edit('mine');
    await open('other.md', `other of ${first}`);
    const file = fileOf(first, 'context/notes.md');
    fs.writeFileSync(file, 'Theirs.\n');
    await open('notes.md');
    await isTyped('mine');
    await d.has('.file-conflict-banner', 'This file was changed');
    await save();
    await d.has('.file-conflict-banner', 'Not saved.');
    assert.equal(fs.readFileSync(file, 'utf8'), 'Theirs.\n');
    await open('other.md', `other of ${first}`);
    fs.rmSync(file);
    await d.tab('tasks');
    await d.tab('files');
    await open('notes.md');
    await isTyped('mine');
    await d.has('.file-conflict-banner', 'This file was deleted');
    await save();
    await d.click('.file-conflict-banner button', 'Save as a new file');
    await closed();
    assert.match(fs.readFileSync(file, 'utf8'), /mine/);
  });
  await step(`${view}: an unchanged text asks nothing, and nothing is kept of it`, async () => {
    await start();
    writes.length = 0;
    asked = 0;
    await edit();
    await page.focus(EDITOR);
    await page.keyboard.press('Escape');
    await closed();
    await d.frames();
    assert.equal(await question(), false);
    await edit('x');
    await page.keyboard.press('Backspace'); // changed, and back again
    await page.waitForFunction(() => !document.querySelector('.unsaved-dot'), WAIT);
    await open('other.md', `other of ${first}`);
    await open('notes.md', `notes of ${first}`);
    assert.equal(await typed(), null);
    await edit();
    await d.project(second);
    await d.project(first);
    await d.has('.file-preview-body', `notes of ${first}`);
    await edit();
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.deepEqual([asked, writes], [0, []]);
  });
  await step(`${view}: the text in the editor can be read`, async () => {
    await start();
    await edit('Plain words.');
    const [faintest] = await contrasts(page, EDITOR);
    assert.ok(faintest[0] >= 4.5, `${faintest}`);
  });
  await page.evaluate(() => sessionStorage.clear());
  await page.close({ runBeforeUnload: false });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-files-unsaved-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page, base }) => {
      const errors = [];
      await walk(page.browser(), 'dashboard', { base, prefix: '', api, projects, errors });
      const dir = bundleDir(r);
      if (dir) {
        const host = await pageHost(dir, base);
        try {
          await walk(page.browser(), 'Control UI page', { base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', theme: 'light', api, projects, errors });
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
