'use strict';

/**
 * T-562: two changes of one task, and the answer to the first comes last. It has the whole
 * task as it was before the second one, and must not take that away, in the panel or on the
 * board: whoever edits again would start from the older text and overwrite the newer one.
 * T-566: a save that was given up can still arrive, and must not replace what was saved since.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-task-panel-late-answers-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT, WIDE, driver, instrument } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Late answers in the task panel (T-562)');
const PANEL = '[data-detail-panel]';
const FIELD = `${PANEL} textarea[placeholder="Describe what this task is about"]`;
const TEXT = `${PANEL} [title="Click to edit"]`;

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
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
  await page.setViewport(WIDE);
  await instrument(page);
  const d = driver(page, { base, prefix, asked: [] });
  let silent = false; // while set, no look for changes gets an answer that could put things right
  const looks = [];
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (d.answer?.(request, d.pathOf(request))) return;
    if (silent && d.isSnapshot(request)) looks.push(request);
    else request.continue().catch(() => {});
  });
  const read = async id => (await api('GET', `/projects/${project}/tasks/${id}`)).body.task;
  const start = async (more = {}) => {
    silent = false;
    looks.length = 0;
    // Nothing that a step before left behind.
    await page.evaluate(() => { try { sessionStorage.clear(); } catch { /* not there yet */ } });
    const { body } = await api('POST', `/projects/${project}/tasks`, { title: 'Shed', description: 'Old text.', status: 'open', priority: 'medium', tags: ['wood'], ...more });
    await d.open({ project, task: body.task.id });
    await d.panel('Shed');
    silent = true;
    return body.task.id;
  };
  const all = async (selector) => {
    await page.waitForFunction(target => document.activeElement?.matches(target), WAIT, selector);
    await page.$eval(selector, node => node.select());
  };
  const change = {
    title: async (text) => {
      await d.click(`${PANEL} h2`);
      await all(`${PANEL} textarea`);
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    },
    description: async (text) => {
      await d.click(TEXT);
      await all(FIELD);
      await page.keyboard.type(text);
      await d.click(`${PANEL} button`, 'Save');
      await page.waitForFunction(selector => !document.querySelector(selector), WAIT, FIELD);
    },
    status: async (label) => {
      await d.click(`${PANEL} button[aria-label="Change status"]`);
      await d.click('.animate-pop-in button', label);
    },
    priority: async (label) => {
      await page.evaluate((selector) => [...document.querySelectorAll(`${selector} button.lowercase`)].find(node => ['low', 'medium', 'high'].includes(node.textContent.trim())).click(), PANEL);
      await d.click('.animate-pop-in button', label);
    },
    tags: async (tag) => {
      await d.click(`${PANEL} button`, '+ Add tag');
      await page.waitForSelector(`${PANEL} input[placeholder^="tag or"]`, WAIT);
      await page.keyboard.type(tag);
      await page.keyboard.press('Enter');
    },
  };
  // What was asked, done by the server now; the page hears of it when `answer` is called.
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
  const board = id => page.evaluate(wanted => window.appState.tasks.find(task => task.id === wanted), id);
  const saved = async (id, field, value) => {
    for (const end = Date.now() + WAIT.timeout; ;) {
      const found = (await read(id))[field];
      if (JSON.stringify(found) === JSON.stringify(value)) return;
      if (Date.now() > end) throw new Error(`${field} is ${JSON.stringify(found)} on the server`);
    }
  };
  const onScreen = () => page.evaluate((selector, text) => {
    const panel = document.querySelector(selector);
    return {
      title: panel.querySelector('h2').textContent,
      description: panel.querySelector(text.replace(selector, '').trim()).textContent,
      status: panel.querySelector('button[aria-label="Change status"]').textContent,
      priority: [...panel.querySelectorAll('button.lowercase')].map(node => node.textContent.trim()).find(text => ['low', 'medium', 'high'].includes(text)),
      tags: [...panel.querySelectorAll('button[aria-label^="Remove tag "]')].map(node => node.getAttribute('aria-label').slice(11)),
    };
  }, PANEL, TEXT);
  const same = async (id) => {
    const task = await read(id);
    const label = { open: 'Open', 'in-progress': 'In Progress', review: 'Review', done: 'Done', backlog: 'Backlog' };
    const wanted = { title: task.title, description: task.description, status: label[task.status], priority: task.priority, tags: task.tags };
    assert.deepEqual(await onScreen(), wanted, 'in the panel');
    const { title, description, status, priority, tags } = await board(id);
    assert.deepEqual({ title, description, status: label[status], priority, tags }, wanted, 'on the board');
    return wanted;
  };

  await page.bringToFront();
  await step(`${view}: the title, then the description: the answer about the title does not bring the older description back`, async () => {
    const id = await start();
    const held = d.holdChange(project, id);
    await change.title('Barn');
    const answer = await done(await held);
    await change.description('New text.');
    await saved(id, 'description', 'New text.');
    await answer();
    await same(id);
    // Edited again it goes on from the newer one.
    await d.click(TEXT);
    await page.waitForFunction(target => document.activeElement?.matches(target), WAIT, FIELD);
    assert.equal(await page.$eval(FIELD, node => node.value), 'New text.');
    await page.keyboard.type('And more. ');
    await d.click(`${PANEL} button`, 'Save');
    await saved(id, 'description', 'And more. New text.');
  });
  const put = async (id, body) => assert.equal((await api('PUT', `/projects/${project}/tasks/${id}`, body)).status, 200);
  const values = { title: ['Barn', 'Barn'], description: ['New text.', 'New text.'], status: ['In Progress', 'in-progress'], priority: ['high', 'high'], tags: ['roof', ['wood', 'roof']] };
  await step(`${view}: the same for every other pair of title, description, status, priority and tags`, async () => {
    const wrong = [];
    for (const first of Object.keys(values)) for (const second of Object.keys(values)) {
      if (first === second || (first === 'title' && second === 'description')) continue;
      const id = await start();
      const held = d.holdChange(project, id);
      await change[first](values[first][0]);
      const answer = await done(await held);
      await change[second](values[second][0]);
      await saved(id, second, values[second][1]);
      await answer();
      await same(id).catch(error => wrong.push(`${first}, ${second}: ${error.message.split('\n')[0]}`));
    }
    assert.deepEqual(wrong, []);
  });
  await step(`${view}: the same field twice: the later value stays`, async () => {
    for (const [field, one, two, value] of [['priority', 'high', 'low', 'low'], ['status', 'In Progress', 'Backlog', 'backlog']]) {
      const id = await start();
      const held = d.holdChange(project, id);
      await change[field](one);
      const answer = await done(await held);
      await change[field](two);
      await saved(id, field, value);
      await answer();
      await same(id);
    }
  });
  await step(`${view}: the title twice: the second one is sent after the first one was answered, and stays`, async () => {
    const id = await start();
    const held = d.holdChange(project, id);
    await change.title('Barn');
    const answer = await done(await held);
    await change.title('Hut');
    await d.frames();
    assert.equal((await read(id)).title, 'Barn');
    await answer();
    await saved(id, 'title', 'Hut');
    await d.panel('Hut');
    await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
    await same(id);
  });
  // The dashboard looks for changes and takes over what it finds.
  const look = async () => {
    silent = false;
    await d.look();
    silent = true;
  };
  const edits = {
    title: { selector: `${PANEL} textarea[aria-label="Title"]`, open: () => d.click(`${PANEL} h2`), save: () => page.keyboard.press('Enter'), cancel: () => page.keyboard.press('Escape') },
    description: { selector: FIELD, open: () => d.click(TEXT), save: () => d.click(`${PANEL} button`, 'Save'), cancel: () => d.click(`${PANEL} button`, 'Cancel') },
  };
  const opened = async (field) => {
    await edits[field].open();
    await page.waitForFunction(target => document.activeElement?.matches(target), WAIT, edits[field].selector);
    return page.$eval(edits[field].selector, node => node.value);
  };
  const noDraft = () => page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith('flowboard:task-text:')), WAIT);
  await step(`${view}: edited again while it is saved, after a look that found the older text: it goes on from the newer one`, async () => {
    for (const field of ['title', 'description']) for (const given of [false, true]) {
      const id = await start();
      const old = (await read(id))[field];
      const held = d.holdChange(project, id);
      await change[field]('First.');
      const request = await held;
      await api('POST', `/projects/${project}/tasks`, { title: 'Another', status: 'open' });
      await look();
      await page.waitForFunction((wanted, name, text) => window.appState.tasks.find(task => task.id === wanted)[name] === text, WAIT, id, field, old);
      if (given) { // opened and given up, that changes nothing about the save
        await opened(field);
        await edits[field].cancel();
        await look();
      }
      assert.equal(await opened(field), 'First.', field);
      await page.$eval(edits[field].selector, node => node.setSelectionRange(0, 0));
      await page.keyboard.type('More. ');
      await (await done(request))();
      await d.frames();
      assert.equal(await page.$(`${PANEL} [role="alert"]`), null);
      await edits[field].save();
      await saved(id, field, 'More. First.');
      await noDraft();
      await same(id);
    }
  });
  // Two saves of one field, one right after the other. The first one waits for `first`.
  const twice = async (field) => {
    const id = await start();
    const held = d.holdChange(project, id);
    await change[field]('First.');
    const first = await held;
    await change[field]('Second.');
    return { id, first, old: (await read(id))[field] };
  };
  const inField = (field, text) => page.waitForFunction((target, wanted) => document.querySelector(target)?.value === wanted, WAIT, edits[field].selector, text);
  const said = text => page.evaluate(wanted => [...document.querySelectorAll('.toast, [data-detail-panel] [role="alert"]')].some(node => node.textContent.includes(wanted)), text);
  await step(`${view}: two saves, both refused: panel and board show what the server has, and the last text is in the field`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first, old } = await twice(field);
      const held = d.holdChange(project, id);
      d.reply(first, 500, { error: 'Something broke' });
      // Without the second one the test must not wait for ever.
      const second = await Promise.race([held, new Promise(resolve => setTimeout(resolve, WAIT.timeout, null))]);
      assert.ok(second, 'the second one is sent');
      d.reply(second, 500, { error: 'Something broke' });
      await d.toast('Something broke');
      await inField(field, 'Second.');
      assert.equal((await board(id))[field], old);
      assert.equal(await said('hanged'), false, 'nobody else changed it');
      await page.focus(edits[field].selector);
      await edits[field].cancel();
      await noDraft();
      await page.waitForFunction(target => !document.querySelector(target), WAIT, edits[field].selector);
      await same(id);
    }
  });
  await step(`${view}: two saves, the first one refused: the second one is saved`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first } = await twice(field);
      d.reply(first, 500, { error: 'Something broke' });
      await saved(id, field, 'Second.');
      await noDraft();
      assert.equal(await said('hanged'), false);
      assert.equal(await page.$(edits[field].selector), null);
      await same(id);
    }
  });
  await step(`${view}: written, but the answer was lost: it counts as saved, and the next save goes on from it`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first } = await twice(field);
      await done(first);
      d.reply(first, 500, { error: 'Something broke' });
      await saved(id, field, 'Second.');
      await noDraft();
      assert.equal(await said('Something broke') || await said('hanged'), false);
      await same(id);
    }
  });
  await step(`${view}: two saves, and somebody else was faster: neither of them replaces that`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first } = await twice(field);
      assert.equal((await api('PUT', `/projects/${project}/tasks/${id}`, { [field]: 'Theirs.' })).status, 200);
      d.reply(first, 409, { error: 'Refused' });
      await d.toast('it was changed meanwhile');
      await inField(field, 'Second.');
      await d.has(`${PANEL} [role="alert"]`, 'Theirs.');
      assert.deepEqual([(await read(id))[field], (await board(id))[field]], ['Theirs.', 'Theirs.']);
    }
  });
  await step(`${view}: a second change that is refused leaves the first one, whole`, async () => {
    const id = await start();
    let held = d.holdChange(project, id);
    await change.status('In Progress');
    const first = await held;
    held = d.holdChange(project, id);
    await change.priority('high');
    d.reply(await held, 500, { error: 'Something broke' });
    await d.toast('Priority change failed');
    // Nothing that counts was sent after the first one: all of its answer is taken.
    await put(id, { title: 'Theirs' });
    await (await done(first))();
    await same(id);
  });
  await step(`${view}: a card moved on the board, then the description in the panel: the answer about the move takes nothing back`, async () => {
    const id = await start();
    await d.closePanel();
    const held = d.holdChange(project, id);
    await page.focus(`.column [data-task-id="${id}"]`);
    for (const key of ['Space', 'ArrowRight', 'Space']) await page.keyboard.press(key);
    const answer = await done(await held);
    await page.evaluate(wanted => window.openTaskDetail(wanted), id);
    await d.panel('Shed');
    await change.description('New text.');
    await saved(id, 'description', 'New text.');
    await answer();
    await d.toast('In Progress');
    await same(id);
  });
  await step(`${view}: a look for changes from before the change takes nothing back`, async () => {
    const id = await start();
    silent = false;
    const look = new Promise((resolve) => {
      d.answer = (request) => {
        if (!d.isSnapshot(request)) return false;
        d.answer = null;
        silent = true;
        resolve(request);
        return true;
      };
    });
    await page.evaluate(() => window.show(true));
    const before = await look;
    const asked = prefix ? JSON.parse(before.postData()).params.path : new URL(before.url()).pathname + new URL(before.url()).search;
    const { status, body } = await api('GET', asked.replace('/api', ''));
    // The board is another one for another reason, so that the answer is used.
    body.tasks.forEach((task) => { task.order = 990; });
    await change.title('Barn');
    await change.description('New text.');
    await saved(id, 'description', 'New text.');
    await d.toast('Task title updated');
    await d.frames();
    const answered = page.waitForResponse(response => response.request() === before, WAIT);
    d.reply(before, status, body);
    await (await answered).text();
    await page.waitForFunction(wanted => window.appState.tasks.find(task => task.id !== wanted)?.order === 990, WAIT, id);
    await d.frames();
    await same(id);
  });
  const statuses = async (...ids) => {
    const found = [];
    for (const id of ids) found.push([(await read(id)).status, (await board(id)).status]);
    return found;
  };
  const family = async () => {
    const parent = (await api('POST', `/projects/${project}/tasks`, { title: 'House', status: 'open' })).body.task.id;
    const id = await start({ parentId: parent });
    return { parent, id };
  };
  await step(`${view}: a subtask changed twice: the answer to the first change takes neither it nor its parent back`, async () => {
    const { parent, id } = await family();
    const held = d.holdChange(project, id);
    await change.status('In Progress');
    const answer = await done(await held);
    await change.status('Backlog');
    await saved(id, 'status', 'backlog');
    await page.waitForFunction(wanted => window.appState.tasks.find(task => task.id === wanted).status === 'backlog', WAIT, id);
    const before = (await board(parent)).status;
    assert.equal(before, (await read(parent)).status);
    await answer();
    for (const [there, shown] of await statuses(id, parent)) assert.equal(shown, there);
  });
  await step(`${view}: a change of somebody else that a look had to leave out is there after the next one`, async () => {
    const id = await start();
    silent = false;
    const goOn = d.hold('/api/dashboard/snapshot');
    await page.evaluate(() => window.show(true));
    const go = await goOn;
    await change.tags('roof');
    await saved(id, 'tags', ['wood', 'roof']);
    await d.has(`${PANEL} button[aria-label^="Remove tag"]`);
    await page.waitForFunction(wanted => window.appState.tasks.find(task => task.id === wanted).tags.length === 2, WAIT, id);
    await d.frames();
    await put(id, { title: 'Theirs' });
    const answered = page.waitForResponse(response => d.isSnapshot(response.request()), WAIT);
    go();
    await (await answered).text().catch(() => {});
    await d.frames();
    await look();
    await same(id);
  });
  await step(`${view}: an answer after a look that brought something newer: the next look puts it right, also for the parent`, async () => {
    const { parent, id } = await family();
    const held = d.holdChange(project, id);
    await change.status('In Progress');
    const answer = await done(await held);
    await put(id, { status: 'review', title: 'Theirs' });
    await look();
    for (const [there, shown] of await statuses(id, parent)) assert.equal(shown, there);
    await answer();
    await look();
    await same(id);
    for (const [there, shown] of await statuses(id, parent)) assert.equal(shown, there);
  });
  await step(`${view}: two changes of one field, both refused: the next look brings what the server has`, async () => {
    const id = await start();
    let held = d.holdChange(project, id);
    await change.priority('high');
    const first = await held;
    held = d.holdChange(project, id);
    await change.priority('low');
    const second = await held;
    for (const request of [first, second]) d.reply(request, 500, { error: 'Something broke' });
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].filter(node => node.textContent.includes('Priority change failed')).length === 2, WAIT);
    await look();
    await same(id);
  });
  await step(`${view}: found while somebody types: it is there after that`, async () => {
    const id = await start();
    await page.focus(`${PANEL} textarea[placeholder^="Write a comment"]`);
    await put(id, { title: 'Theirs' });
    await look();
    assert.equal((await board(id)).title, 'Shed');
    await page.focus(PANEL);
    await look();
    await same(id);
  });
  await step(`${view}: a change that somebody took back while something was typed here: the board shows that`, async () => {
    const id = await start();
    await put(id, { tags: ['wood', 'roof'] });
    await look(); // the board is from a look for changes, as it is on most of them
    const saves = d.holdChange(project, id);
    await change.priority('high');
    await (await done(await saves))();
    await page.focus(`${PANEL} textarea[placeholder^="Write a comment"]`);
    await look();
    await put(id, { priority: 'medium' });
    await page.focus(PANEL);
    await look();
    assert.equal((await board(id)).priority, 'medium');
    await same(id);
  });
  await step(`${view}: a change nobody else interferes with costs nothing: one whole answer, no new board, then “unchanged” again`, async () => {
    const id = await start();
    const asks = [];
    const note = request => { if (d.isSnapshot(request)) asks.push(/if-?none-?match/i.test(JSON.stringify(request.headers()) + (request.postData() || ''))); };
    page.on('request', note);
    await look();
    await look();
    await change.priority('high');
    await saved(id, 'priority', 'high');
    await page.waitForFunction(wanted => window.appState.tasks.find(task => task.id === wanted).priority === 'high', WAIT, id);
    await d.frames();
    await page.evaluate(() => { window.before = window.appState.tasks; });
    await look();
    await look();
    await look();
    page.off('request', note);
    assert.deepEqual(asks.slice(-4), [true, false, true, true]);
    assert.equal(await page.evaluate(() => window.before === window.appState.tasks), true, 'the board is the same');
    await same(id);
  });
  // What was asked, done by the server only now, after the page stopped waiting for it.
  const arrives = (request) => {
    const asked = prefix ? JSON.parse(request.postData()).params : { path: d.pathOf(request), method: request.method(), body: request.postData() };
    return api(asked.method, asked.path.replace('/api', ''), JSON.parse(asked.body));
  };
  const NAMES = { title: 'Title update failed', description: 'Description save failed' };
  // The text is in the field again after a save that failed; this changes and saves it.
  const again = async (field, text, { replace = true } = {}) => {
    await page.focus(edits[field].selector);
    await page.$eval(edits[field].selector, (node, all) => (all ? node.select() : node.setSelectionRange(0, 0)), replace);
    await page.keyboard.type(text);
    await edits[field].save();
  };
  // A save that the page gives up, as after ten seconds without an answer.
  const givenUp = async (field) => {
    const id = await start();
    const held = d.holdChange(project, id);
    await change[field]('First.');
    const first = await held;
    await page.evaluate(() => window.expire());
    await d.toast(NAMES[field]);
    await inField(field, 'First.');
    return { id, first };
  };
  await step(`${view}: a save that was given up and arrives late replaces nothing that was saved since`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first } = await givenUp(field);
      await again(field, 'Second.');
      await saved(id, field, 'Second.');
      await noDraft();
      const late = await arrives(first);
      assert.deepEqual([late.status, (await read(id))[field]], [409, 'Second.'], field);
      await look();
      await same(id);
    }
  });
  await step(`${view}: it arrives between the read and the write of the next save: that one is saved all the same`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first } = await givenUp(field);
      await d.toastsGone();
      const held = d.holdChange(project, id);
      await again(field, 'Second.');
      const second = await held;
      assert.equal((await arrives(first)).status, 200);
      second.continue();
      await saved(id, field, 'Second.');
      await noDraft();
      assert.equal(await said('hanged') || await said('failed'), false);
      await same(id);
    }
  });
  // Written, the answer is lost, and the look at what became of it fails too.
  const unknown = async (field) => {
    const id = await start();
    const held = d.holdChange(project, id);
    await change[field]('First.');
    const first = await held;
    assert.equal((await arrives(first)).status, 200);
    const looked = new Promise((resolve) => {
      d.answer = (request, url) => {
        if (url !== `/api/projects/${project}/tasks/${id}`) return false;
        d.answer = null;
        d.reply(request, 500, { error: 'No look' });
        resolve();
        return true;
      };
    });
    d.reply(first, 500, { error: 'Something broke' });
    // Without that look the test must not wait for ever.
    assert.ok(await Promise.race([looked.then(() => true), new Promise(resolve => setTimeout(resolve, WAIT.timeout, false))]), 'it looks what became of it');
    await d.toast('Something broke');
    await inField(field, 'First.');
    await d.toastsGone();
    return id;
  };
  await step(`${view}: nobody knows whether a save was written: the next one does not take that text for somebody else's`, async () => {
    for (const field of ['title', 'description']) {
      const id = await unknown(field);
      await again(field, 'More. ', { replace: false });
      await saved(id, field, 'More. First.');
      await noDraft();
      assert.equal(await said('hanged') || await said('failed'), false);
      await same(id);
    }
  });
  await step(`${view}: nor after opening another task and coming back to it`, async () => {
    for (const field of ['title', 'description']) {
      const id = await unknown(field);
      await page.focus(edits[field].selector);
      await page.$eval(edits[field].selector, node => node.setSelectionRange(0, 0));
      await page.keyboard.type('More. ');
      const other = (await api('POST', `/projects/${project}/tasks`, { title: 'Another', status: 'open' })).body.task.id;
      // The blur would save the title; here the panel goes without it.
      await page.evaluate(() => { document.activeElement.blur = () => {}; });
      await page.evaluate(wanted => window.openTaskDetail(wanted), other);
      await d.panel('Another');
      await page.evaluate(wanted => window.openTaskDetail(wanted), id);
      await inField(field, 'More. First.');
      assert.equal(await page.$(`${PANEL} [role="alert"]`), null, field);
      await page.focus(edits[field].selector);
      await edits[field].save();
      await saved(id, field, 'More. First.');
      await noDraft();
      assert.equal(await said('hanged'), false);
    }
  });
  await step(`${view}: but what somebody else wrote after it is still theirs`, async () => {
    for (const field of ['title', 'description']) {
      const id = await unknown(field);
      await put(id, { [field]: 'Theirs.' });
      await again(field, 'Second.');
      await d.toast('it was changed meanwhile');
      await d.has(`${PANEL} [role="alert"]`, 'Theirs.');
      assert.equal((await read(id))[field], 'Theirs.');
    }
  });
  await step(`${view}: nor is an own text that somebody put back over theirs replaced without a word`, async () => {
    for (const field of ['title', 'description']) {
      const id = await unknown(field);
      await put(id, { [field]: 'Theirs.' });
      await look(); // the panel shows it once nothing is edited there
      await d.click(`${PANEL} button`, 'Cancel');
      await d.has(field === 'title' ? `${PANEL} h2` : TEXT, 'Theirs.');
      await noDraft();
      assert.equal(await opened(field), 'Theirs.');
      await put(id, { [field]: 'First.' }); // written here before, and chosen by them now
      await again(field, 'Next.');
      await d.toast('it was changed meanwhile');
      await d.has(`${PANEL} [role="alert"]`, 'First.');
      assert.equal((await read(id))[field], 'First.', field);
    }
  });
  await step(`${view}: nor is a text theirs no longer once a save succeeded, or own although it was refused`, async () => {
    for (const field of ['title', 'description']) for (const refused of [false, true]) {
      let id;
      if (refused) {
        id = await start();
        const held = d.holdChange(project, id);
        await change[field]('First.');
        d.reply(await held, 400, { error: 'Something broke' });
        await d.toast('Something broke');
        await inField(field, 'First.');
      } else {
        id = await unknown(field);
        await again(field, 'First.'); // found there: saved
        await noDraft();
        assert.equal((await read(id))[field], 'First.');
        await put(id, { [field]: 'Another.' });
        await look();
        await opened(field);
      }
      // Somebody else writes just what was typed here before.
      await put(id, { [field]: 'First.' });
      await again(field, 'Second.');
      await d.toast('it was changed meanwhile');
      assert.equal((await read(id))[field], 'First.', `${field}, ${refused ? 'refused' : 'saved'}`);
    }
  });
  await step(`${view}: changed by somebody else between the read and the write: nothing is replaced, and that is shown`, async () => {
    for (const field of ['title', 'description']) {
      const id = await start();
      const held = d.holdChange(project, id);
      await change[field]('Mine.');
      const request = await held;
      await put(id, { [field]: 'Theirs.' });
      request.continue();
      await d.toast(`${NAMES[field]}: it was changed meanwhile`);
      await inField(field, 'Mine.');
      await d.has(`${PANEL} [role="alert"]`, 'Theirs.');
      assert.deepEqual([(await read(id))[field], (await board(id))[field]], ['Theirs.', 'Theirs.']);
    }
  });
  await step(`${view}: one save, written, but the answer was lost: it is read again and counts as saved`, async () => {
    for (const field of ['title', 'description']) {
      const id = await start();
      const held = d.holdChange(project, id);
      await change[field]('First.');
      const first = await held;
      await done(first);
      d.reply(first, 500, { error: 'Something broke' });
      if (field === 'title') await d.toast('Task title updated');
      await noDraft();
      await d.frames();
      assert.equal(await said('Something broke'), false, field);
      assert.equal(await page.$(edits[field].selector), null);
      await same(id);
    }
  });
  await step(`${view}: a save that is refused while a newer text is on its way says nothing and leaves that shown`, async () => {
    for (const field of ['title', 'description']) {
      const { id, first } = await twice(field);
      const held = d.holdChange(project, id);
      d.reply(first, 500, { error: 'Something broke' });
      const second = await held; // sent once the first one has ended
      await d.frames();
      assert.equal(await said('Something broke'), false, field);
      assert.equal(await page.$(edits[field].selector), null);
      assert.equal((await onScreen())[field], 'Second.');
      assert.equal((await board(id))[field], 'Second.');
      second.continue();
      await saved(id, field, 'Second.');
      await noDraft();
      await same(id);
    }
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
