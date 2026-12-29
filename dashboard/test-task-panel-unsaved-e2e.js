'use strict';

/**
 * T-553: a description that was changed and not saved keeps the panel of its task open,
 * whatever is pressed to leave it, and the panel says so. Without a change nothing is said.
 * T-562: where the panel goes anyway, the text stays with its task and is in the field again
 * when that is opened, also a title. A newer text on the server is not overwritten unseen.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-task-panel-unsaved-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { PHONE, WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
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
  const other = `${project}-other`;
  for (const name of [project, other]) assert.equal((await api('POST', '/projects', { name })).status, 201);
  // Every project has a T-001.
  for (const title of ['Pond', 'Fence', 'Gate']) assert.equal((await api('POST', `/projects/${other}/tasks`, { title, description: 'What to do.', status: 'open' })).body.ok, true);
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
  let asked = 0; // by the browser, before the page is left
  page.on('dialog', () => { asked += 1; });
  await page.setRequestInterception(true);
  page.on('request', (request) => { if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {}); });
  // Without the texts of the step before, unless `keep`.
  const task = async (id, title, { keep = false } = {}) => {
    if (!keep) await page.evaluate(() => { try { sessionStorage.clear(); } catch { /* not there yet */ } });
    await d.open({ project, task: id });
    if (title) await d.panel(title);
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
    await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT); // it has its answer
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
  const value = selector => page.$eval(selector, node => node.value).catch(() => null);
  const isValue = (selector, text) => page.waitForFunction((target, wanted) => document.querySelector(target)?.value === wanted, WAIT, selector, text);
  const TITLE = `${PANEL} textarea[aria-label="Title"]`;
  const typeTitle = async (text) => {
    await d.click(`${PANEL} h2`);
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, TITLE);
    await page.$eval(TITLE, node => node.select());
    await page.keyboard.type(text);
  };
  const openHere = async (id, title) => {
    await page.evaluate(wanted => window.openTaskDetail(wanted), id);
    await page.waitForSelector(`${PANEL} button[aria-label="Change status"]`, WAIT);
    if (title) await d.panel(title);
  };
  const noField = () => page.waitForFunction((...targets) => targets.every(target => !document.querySelector(target)), WAIT, FIELD, TITLE);
  // The panel has come in from the side.
  const settledPanel = () => page.waitForFunction(selector => document.querySelector(selector)?.getAnimations().length === 0, WAIT, PANEL);
  const kept = () => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('flowboard:task-text:')).join() || null);
  const reset = async () => {
    d.answer = null;
    await page.evaluate(() => { try { sessionStorage.clear(); } catch { /* not there yet */ } });
    await api('PUT', `/projects/${project}/tasks/${child}`, { title: 'Roof', description: 'What to do.' });
  };
  const MINE = 'Mine. What to do.';
  // Opened again there is nothing of it.
  const nothingLeft = async (id = child) => {
    assert.equal(await kept(), null);
    await task(id, null, { keep: true });
    await page.waitForSelector(`${PANEL} [title="Click to edit"]`, WAIT);
    await d.frames();
    assert.deepEqual([await value(FIELD), await value(TITLE)], [null, null]);
  };

  await step(`${view}: back into another project and forward again: the text is with its task, and with no other`, async () => {
    await reset();
    await d.open({ project: other });
    await d.go({ project, task: parent });
    await d.panel('Shed');
    await type();
    await typeTitle('Slate shed');
    await page.focus(TITLE);
    await d.back();
    await page.waitForFunction(name => window.appState.viewedProject === name, WAIT, other);
    await d.noPanel();
    assert.equal(await page.$('.toast'), null);
    await openHere(parent, 'Pond'); // the same number, another task
    await d.frames();
    assert.deepEqual([await value(FIELD), await value(TITLE)], [null, null]);
    await d.closePanel();
    await d.forward();
    await isValue(FIELD, MINE);
    await isValue(TITLE, 'Slate shed');
    const now = await read(parent);
    assert.deepEqual([now.title, now.description], ['Shed', 'What to do.'], 'nothing was written');
    assert.equal((await api('GET', `/projects/${other}/tasks/${parent}`)).body.task.description, 'What to do.');
    await page.focus(TITLE);
    await page.keyboard.press('Enter');
    await d.toast('Task title updated');
    await d.click(`${PANEL} button`, 'Save');
    await noField();
    await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
    const saved = await read(parent);
    assert.deepEqual([saved.title, saved.description], ['Slate shed', MINE]);
    await nothingLeft(parent);
    await api('PUT', `/projects/${project}/tasks/${parent}`, { title: 'Shed', description: 'What to do.' });
  });
  await step(`${view}: loading the page anew: the browser asks, the text is there again, and “Cancel” gives it up for good`, async () => {
    await reset();
    await task(child, 'Roof');
    await type();
    asked = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(asked, 1);
    await isValue(FIELD, MINE);
    await d.panel('Roof');
    await page.focus(PANEL);
    await page.keyboard.press('Escape');
    await d.toast('stays open');
    await d.click(`${PANEL} button`, 'Cancel');
    await noField();
    await nothingLeft();
    assert.equal((await read(child)).description, 'What to do.');
  });
  await step(`${view}: also left behind in another project the browser asks before it is gone`, async () => {
    await reset();
    await d.open({ project: other });
    await d.go({ project, task: child });
    await d.panel('Roof');
    await type();
    await d.back();
    await d.noPanel();
    await page.mouse.click(5, 5);
    asked = 0;
    await page.goto('about:blank');
    assert.equal(asked, 1);
    await d.open({ project });
  });
  if (prefix) await step(`${view}: another area of OpenClaw and back`, async () => {
    await reset();
    await task(child, 'Roof');
    await type();
    await page.evaluate(() => window.hostPage.leave());
    await page.waitForFunction(selector => !document.querySelector(selector), WAIT, PANEL);
    await page.evaluate(() => window.hostPage.mount());
    await page.waitForFunction(name => window.appState?.viewedProject === name && document.querySelector('#tabBar .tab.active'), WAIT, project);
    await openHere(child, 'Roof');
    await isValue(FIELD, MINE);
    await d.click(`${PANEL} button`, 'Cancel');
    await noField();
  });
  await step(`${view}: closed before the server refuses: title and description are there when the task is opened`, async () => {
    for (const [field, change, selector, mine] of [
      ['description', async () => { await type(); await d.click(`${PANEL} button`, 'Save'); }, FIELD, MINE],
      ['title', async () => { await typeTitle('Slate roof'); await page.keyboard.press('Enter'); }, TITLE, 'Slate roof'],
    ]) {
      await reset();
      await task(child, 'Roof');
      const held = d.holdChange(project, child);
      await change();
      const request = await held;
      await d.closePanel();
      d.reply(request, 500, { error: 'Something broke' });
      await d.toast(`Your text is kept with ${child}`);
      assert.equal((await read(child))[field], field === 'title' ? 'Roof' : 'What to do.');
      await openHere(child);
      await isValue(selector, mine);
      if (field === 'title') { await page.focus(TITLE); await page.keyboard.press('Enter'); } else await d.click(`${PANEL} button`, 'Save');
      await noField();
      await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
      assert.equal((await read(child))[field], mine);
    }
  });
  await step(`${view}: opened again before the answer: saved, the field closes; what was typed since stays`, async () => {
    for (const more of ['', 'More. ']) {
      await reset();
      await task(child, 'Roof');
      await type();
      const held = d.holdChange(project, child);
      await d.click(`${PANEL} button`, 'Save');
      const request = await held;
      await d.closePanel();
      await openHere(child, 'Roof');
      await isValue(FIELD, MINE);
      if (more) {
        await page.focus(FIELD);
        await page.$eval(FIELD, node => node.setSelectionRange(0, 0));
        await page.keyboard.type(more);
      }
      const answered = page.waitForResponse(response => response.request() === request, WAIT);
      request.continue();
      await (await answered).text();
      if (more) {
        await d.frames();
        await isValue(FIELD, more + MINE);
        // Not only in the field: it is kept, and made from the text that is saved now.
        await task(child, 'Roof', { keep: true });
        await isValue(FIELD, more + MINE);
        assert.equal(await page.$(`${PANEL} [role="alert"]`), null);
        await d.click(`${PANEL} button`, 'Save');
      }
      await noField();
      await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
      assert.equal((await read(child)).description, more + MINE);
      assert.equal(await page.$(`${PANEL} [role="alert"]`), null);
    }
  });
  await step(`${view}: changed by somebody else meanwhile: that is shown, and replaced only when asked to`, async () => {
    for (const reopened of [false, true]) {
      await reset();
      await task(child, 'Roof');
      await type();
      await typeTitle('Slate roof');
      await page.focus(TITLE);
      const changed = () => api('PUT', `/projects/${project}/tasks/${child}`, { title: 'Theirs', description: 'Their text.' });
      if (reopened) {
        await page.evaluate(() => { document.activeElement.blur = () => {}; });
        await changed();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await isValue(TITLE, 'Slate roof');
        await isValue(FIELD, MINE);
      } else {
        await changed();
        await page.keyboard.press('Enter');
        await d.toast('Title update failed: it was changed meanwhile');
        await d.click(`${PANEL} button`, 'Save').catch(() => {});
      }
      await d.has(`${PANEL} [role="alert"]`, 'it is “Theirs” now');
      await d.has(`${PANEL} [role="alert"]`, 'Their text.');
      await d.frames();
      const now = await read(child);
      assert.deepEqual([now.title, now.description], ['Theirs', 'Their text.']);
      assert.deepEqual([await value(TITLE), await value(FIELD)], ['Slate roof', MINE]);
      await page.focus(TITLE);
      if (reopened) {
        await page.keyboard.press('Escape');
        await page.waitForFunction(selector => !document.querySelector(selector), WAIT, TITLE);
        await d.click(`${PANEL} button`, 'Cancel');
        await noField();
        await d.has(`${PANEL} [title="Click to edit"]`, 'Their text.');
        await d.has(`${PANEL} h2`, 'Theirs');
        await nothingLeft();
      } else {
        await d.click(`${PANEL} button`, 'Overwrite with my title');
        await d.click(`${PANEL} button`, 'Overwrite with my text');
        await noField();
        await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
        const own = await read(child);
        assert.deepEqual([own.title, own.description], ['Slate roof', MINE]);
      }
    }
  });
  // Somebody else changes the title while it is typed here; the page hears of it with the answer about a tag.
  const theirs = async () => {
    await reset();
    await task(child, 'Roof');
    const held = d.holdChange(project, child);
    await d.click(`${PANEL} button`, '+ Add tag');
    await page.waitForSelector(`${PANEL} input[placeholder^="tag or"]`, WAIT);
    await page.keyboard.type(`tag${++tags}`);
    await page.keyboard.press('Enter');
    const request = await held;
    await typeTitle('Slate roof');
    await api('PUT', `/projects/${project}/tasks/${child}`, { title: 'Theirs' });
    request.continue();
    await d.has(`${PANEL} [role="alert"]`, 'it is “Theirs” now');
  };
  let tags = 0;
  await step(`${view}: the title of somebody else shows up while typing: neither Enter nor leaving the field replaces it`, async () => {
    for (const leave of [() => page.keyboard.press('Enter'), () => page.keyboard.press('Tab'), () => page.mouse.click(1100, 700)]) {
      await theirs();
      await leave();
      await d.frames();
      await isValue(TITLE, 'Slate roof');
      await d.has(`${PANEL} [role="alert"]`, 'it is “Theirs” now');
      assert.equal(await page.$('.toast'), null);
      assert.equal((await read(child)).title, 'Theirs');
    }
  });
  await step(`${view}: on a phone two buttons settle it, with the field in use or not`, async () => {
    const tap = async (text) => {
      const button = await page.evaluateHandle((selector, wanted) => [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === wanted), PANEL, text);
      const box = await button.boundingBox();
      assert.ok(box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= PHONE.width, `${text}: ${JSON.stringify(box)}`);
      await button.tap();
    };
    await page.setViewport({ ...PHONE, hasTouch: true, isMobile: true });
    try {
      for (const inUse of [true, false]) for (const [button, title] of [['Cancel', 'Theirs'], ['Overwrite with my title', 'Slate roof']]) {
        await theirs();
        if (!inUse) {
          await page.reload({ waitUntil: 'domcontentloaded' });
          await d.has(`${PANEL} [role="alert"]`, 'it is “Theirs” now');
          assert.equal(await page.evaluate(selector => document.activeElement.matches(selector), TITLE), false);
        }
        await settledPanel();
        await tap(button);
        await noField();
        await d.has(`${PANEL} h2`, title);
        if (title !== 'Theirs') await d.toast('Task title updated');
        else assert.equal(await page.$('.toast'), null);
        assert.equal((await read(child)).title, title);
        assert.equal(await kept(), null);
      }
    } finally {
      await page.setViewport(WIDE);
    }
  });
  await step(`${view}: a title that is in the field again has “Cancel” also without a conflict, and on a phone that gives it up`, async () => {
    await page.setViewport({ ...PHONE, hasTouch: true, isMobile: true });
    try {
      for (const how of ['refused', 'loaded anew']) {
        await reset();
        await task(child, 'Roof');
        await typeTitle('Slate roof');
        if (how === 'refused') {
          const held = d.holdChange(project, child);
          await page.keyboard.press('Enter');
          d.reply(await held, 500, { error: 'Something broke' });
          await d.toast('Title update failed');
        } else {
          await page.evaluate(() => { document.activeElement.blur = () => {}; });
          await page.reload({ waitUntil: 'domcontentloaded' });
        }
        await isValue(TITLE, 'Slate roof');
        await d.has(`${PANEL} button`, 'Cancel');
        assert.equal(await page.$(`${PANEL} [role="alert"]`), null, how);
        await settledPanel();
        const button = await page.evaluateHandle(selector => [...document.querySelectorAll(`${selector} button`)].find(node => node.textContent === 'Cancel'), PANEL);
        const box = await button.boundingBox();
        assert.ok(box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
        await button.tap();
        await noField();
        await d.has(`${PANEL} h2`, 'Roof');
        assert.equal((await read(child)).title, 'Roof', how);
        assert.equal(await kept(), null);
      }
    } finally {
      await page.setViewport(WIDE);
    }
  });
  await step(`${view}: the keyboard reaches that “Cancel” without saving the title on the way`, async () => {
    await reset();
    await task(child, 'Roof');
    await typeTitle('Slate roof');
    await page.evaluate(() => { document.activeElement.blur = () => {}; });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await isValue(TITLE, 'Slate roof');
    await d.has(`${PANEL} button`, 'Cancel');
    await page.focus(TITLE);
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement.textContent === 'Cancel', WAIT);
    await d.frames();
    assert.equal((await read(child)).title, 'Roof');
    await page.keyboard.press('Enter');
    await noField();
    assert.equal((await read(child)).title, 'Roof');
    assert.equal(await kept(), null);
  });
  await step(`${view}: leaving that “Cancel” by keyboard or mouse saves the title, and Escape there gives it up`, async () => {
    const leaves = [['Tab', 'Slate roof'], ['mouse', 'Slate roof'], ['Escape', 'Roof']];
    for (const [how, title] of leaves) {
      await reset();
      await task(child, 'Roof');
      await typeTitle('Slate roof');
      await page.evaluate(() => { document.activeElement.blur = () => {}; });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await isValue(TITLE, 'Slate roof');
      await d.has(`${PANEL} button`, 'Cancel');
      await settledPanel();
      await page.focus(TITLE);
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => document.activeElement.textContent === 'Cancel', WAIT);
      if (how === 'mouse') await page.evaluate(() => document.activeElement.blur());
      else await page.keyboard.press(how);
      await noField();
      await d.has(`${PANEL} h2`, title);
      await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
      assert.equal((await read(child)).title, title, how);
    }
  });
  await step(`${view}: “Cancel” while a save is under way keeps the text until the server has it`, async () => {
    for (const [field, save, reopen, cancel, selector, mine] of [
      ['description', async () => { await type(); await d.click(`${PANEL} button`, 'Save'); }, () => d.click(`${PANEL} [title="Click to edit"]`), () => d.click(`${PANEL} button`, 'Cancel'), FIELD, MINE],
      ['title', async () => { await typeTitle('Slate roof'); await page.keyboard.press('Enter'); }, () => d.click(`${PANEL} h2`), () => page.keyboard.press('Escape'), TITLE, 'Slate roof'],
    ]) {
      await reset();
      await task(child, 'Roof');
      const held = d.holdChange(project, child);
      await save();
      await held; // and it stays without an answer
      await reopen();
      await page.waitForFunction(target => document.activeElement?.matches(target), WAIT, selector);
      await cancel();
      await noField();
      assert.notEqual(await kept(), null, field);
      asked = 0;
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.equal(asked, 1, `the browser asks, ${field}`);
      await isValue(selector, mine);
      assert.equal((await read(child))[field], field === 'title' ? 'Roof' : 'What to do.');
    }
  });
  await step(`${view}: an unchanged text, or one changed back, is not kept and asks nothing`, async () => {
    await reset();
    await task(child, 'Roof');
    await type();
    for (let i = 0; i < 'Mine. '.length; i++) await page.keyboard.press('Backspace');
    await isValue(FIELD, 'What to do.');
    assert.equal(await kept(), null);
    asked = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`${PANEL} [title="Click to edit"]`, WAIT);
    await d.frames();
    assert.deepEqual([asked, await value(FIELD)], [0, null]);
  });
  await reset();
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
  // T-564: the task gets another id while its text is open here.
  const create = async (title, description = 'What to do.') => (await api('POST', `/projects/${project}/tasks`, { title, description, status: 'open' })).body.task.id;
  const moved = async (id, to) => {
    const answer = await api('POST', `/projects/${project}/tasks/${id}/${to.project ? 'move' : 'parent'}`, to.project ? { toProject: to.project } : { parentId: to.parent });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.task.id;
  };
  const save = () => d.click(`${PANEL} button`, 'Save');
  const toasts = async () => {
    await page.waitForSelector('.toast', WAIT);
    return page.$$eval('.toast', nodes => nodes.map(node => node.textContent).join(' | '));
  };
  await step(`${view}: the task got another parent while its description was open: saving says where it is, and the text is there`, async () => {
    await reset();
    const [id, main] = [await create('Gutter'), await create('Hut')];
    await task(id, 'Gutter');
    await type();
    const now = await moved(id, { parent: main });
    await d.toastsGone();
    await save();
    const said = await toasts();
    assert.match(said, new RegExp(`${id} is ${now} now\\. Your text is kept there`));
    await isValue(FIELD, MINE);
    await d.has(`${PANEL} span.font-mono`, now);
    await save();
    await noField();
    await page.waitForFunction(() => !window.appState.openTask?.unsaved, WAIT);
    for (const end = Date.now() + WAIT.timeout; (await read(now)).description !== MINE;) assert.ok(Date.now() < end, 'not saved');
    await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
  });
  await step(`${view}: the task got another parent and a new task came: the text does not go to that one`, async () => {
    await reset();
    const main = await create('Barn');
    const id = await create('Hinge', ''); // the last number, and nothing there the text could differ from
    await task(id, 'Hinge');
    await d.click(`${PANEL} [title="Click to edit"]`);
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, FIELD);
    await page.keyboard.type('Mine.');
    const now = await moved(id, { parent: main });
    const stranger = await create('Stranger', '');
    await d.toastsGone();
    await save();
    const said = await toasts();
    assert.equal((await read(stranger)).description || '', '', 'the description of the new task');
    assert.match(said, new RegExp(`${id} is ${now} now\\. Your text is kept there`));
    await isValue(FIELD, 'Mine.');
    await save();
    await noField();
    for (const end = Date.now() + WAIT.timeout; (await read(now)).description !== 'Mine.';) assert.ok(Date.now() < end, 'not saved');
  });
  await step(`${view}: the task went to another project and the panel went away: the text goes with the task`, async () => {
    await reset();
    const id = await create('Trough');
    await task(id, 'Trough');
    await type();
    const now = await moved(id, { project: other });
    asked = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(asked, 1, 'the browser asks');
    await d.open({ project });
    await page.waitForFunction((from, to) => {
      const keys = Object.keys(sessionStorage).filter(key => key.startsWith('flowboard:task-text:'));
      return keys.join() === `flowboard:task-text:description ${to}` || !keys.includes(`flowboard:task-text:description ${from}`);
    }, { timeout: 10000 }, `${project}/${id}`, `${other}/${now}`).catch(async () => {
      assert.equal(await kept(), `flowboard:task-text:description ${other}/${now}`, 'where the text is kept');
    });
    await d.open({ project: other, task: now });
    await d.panel('Trough');
    await isValue(FIELD, MINE);
    await d.click(`${PANEL} button`, 'Cancel');
    await noField();
    assert.equal(await kept(), null);
  });
  await step(`${view}: line ends of Windows do not count as a change`, async () => {
    await reset();
    const id = await create('Ditch', 'One.\r\nTwo.');
    await task(id, 'Ditch');
    const edit = async () => {
      await d.click(`${PANEL} [title="Click to edit"]`, 'One.');
      await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, FIELD);
    };
    await edit();
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await d.frames();
    assert.equal(await kept(), null, 'nothing to keep');
    assert.equal(await page.evaluate(() => Boolean(window.appState.openTask?.unsaved)), false, 'nothing unsaved');
    await save();
    await noField();
    assert.equal((await read(id)).description, 'One.\r\nTwo.', 'nothing written');
    // A real change is saved, and not taken for one of somebody else.
    await edit();
    await page.$eval(FIELD, node => node.setSelectionRange(node.value.length, node.value.length));
    await page.keyboard.type(' Three.');
    await save();
    await noField();
    for (const end = Date.now() + 10000; (await read(id)).description !== 'One.\nTwo. Three.';) {
      if (Date.now() > end) assert.equal((await read(id)).description, 'One.\nTwo. Three.');
    }
  });
  await page.close({ runBeforeUnload: false });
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
