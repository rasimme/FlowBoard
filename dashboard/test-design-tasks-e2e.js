'use strict';

/**
 * T-543-13: design and work lead to each other, in a real browser: the topic in
 * the panel of a task, the tasks on the page of a topic, what changed between two
 * versions, the numbers in the list, and the way back from everywhere. Everything
 * runs in the dashboard itself and in the Control UI page, there with a dark and a
 * light host, on a wide window and one of 375 pixels.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-tasks-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT, WIDE } = require('./test-support/design-views.js');
const { png } = require('./test-support/images.js');
const { bundleDir, close, listen, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Design topics and tasks (T-543-13)');
const PANEL = '[data-detail-panel]';
const DESIGN = '[data-detail-panel] .design-task';
const DIALOG = '[role="dialog"]';
const MENU = '.design-menu';
const NOTICE = '[data-design-notice]';

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const filler = (word, count) => Array.from({ length: count }, (_, i) => `${word} ${i + 1}.`).join('\n\n');

/** The first version of the topic most steps are about. */
const loans = (name, outside) => `# Loans of ${name}

Volunteers see at any time <b>which</b> tool is out ![x](${outside}).

## Why

Cards get lost.

## Screens

### Counter list

- file: [list](assets/D-001/list.png)

### Old label

- file: [label](assets/D-001/label.png)

## Behavior

- A loan lasts 14 days.
${Array.from({ length: 30 }, (_, i) => `- Rule ${i + 1} stays.`).join('\n')}
- See [the loan](#loan).

## Parts

### Loan

${filler('Loan line', 30)}

### Shelf

A place.
`;

const second = text => text
  .replace('list.png', 'list-2.png').replace('label.png', 'label-2.png')
  .replace('lasts 14 days', 'lasts 21 days')
  .replace('[the loan](#loan)', '[the loan](#loan-2) <img src=x onerror="window.hacked=1"> [bad](javascript:window.hacked=1)')
  .replace('### Shelf\n\nA place.', '### Rack\n\nA place.');

/** One project with topics and tasks. Both have a T-001 and a D-001. */
async function seed(api, projects, name, outside) {
  const P = `/projects/${name}`;
  assert.equal((await api('POST', '/projects', { name })).status, 201);
  const topicsDir = path.join(projects, name, 'design');
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(topicsDir, file)), { recursive: true });
    fs.writeFileSync(path.join(topicsDir, file), content);
  };
  const colors = { list: [200, 40, 40], 'list-2': [40, 200, 40], label: [40, 40, 200], 'label-2': [200, 200, 40] };
  write('D-001-loans.md', loans(name, outside));
  write('D-002-members.md', '# Members\n\nEverybody has a card.\n\n## Parts\n\n### Card\n\nA number.\n');
  write('D-003-gone.md', '# Gone soon\n\nIt was here.\n');
  write('D-004-many.md', '# Many\n\nA topic with a lot of work.\n');
  write('D-005-open-day.md', '# Open day\n\nNobody works on it.\n');
  // An uploaded image is noted at once, one that was copied only after a while.
  for (const [image, color] of Object.entries(colors)) {
    const stored = await api('POST', `${P}/design/D-001/assets`, { filename: `${image}.png`, contentBase64: png({ width: 320, height: 200, color }).toString('base64') });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
  }
  await api('GET', `${P}/design`);
  const create = async (title, design, more = {}) => {
    const { status, body } = await api('POST', `${P}/tasks`, { title, description: 'Text.', ...(design ? { design } : {}), ...more });
    assert.equal(status, 200, JSON.stringify(body));
    return body.task.id;
  };
  const take = async id => (await api('POST', `${P}/tasks/${id}/claim`, { agent: 'builder' })).body.task;
  const complete = async (id, design) => {
    const { status, body } = await api('POST', `${P}/tasks/${id}/complete`, { agent: 'builder', design });
    assert.equal(status, 200, JSON.stringify(body));
  };
  const ids = { first: await create(`First of ${name}`, { topic: 'D-001', element: 'loan' }) };
  assert.equal(ids.first, 'T-001', 'the same number in every project');
  ids.held = await create('Held', { topic: 'D-001', element: 'shelf' });
  await take(ids.held);
  ids.checked = await create('Check of all', { topic: 'D-001' });
  await take(ids.checked);
  await complete(ids.checked, { result: 'matches', version: 1, scope: 'topic', note: 'Compared.' });
  const { body } = await api('GET', `${P}/design/D-001`);
  const put = await api('PUT', `${P}/design/D-001`, { content: second(body.content), expectedRevision: body.revision });
  assert.deepEqual([put.status, put.body.version], [200, 2]);
  ids.deviates = await create('Deviates', { topic: 'D-001' });
  await take(ids.deviates);
  await complete(ids.deviates, { result: 'deviates', version: 2, note: 'Another order.' });
  ids.matches = await create('Matches', { topic: 'D-001' });
  await take(ids.matches);
  await complete(ids.matches, { result: 'matches', version: 2, note: 'Seen.' });
  ids.unchecked = await create('Unchecked', { topic: 'D-001' });
  await take(ids.unchecked);
  await complete(ids.unchecked);
  ids.parent = await create('Parent', { topic: 'D-002' });
  ids.sub = await create('Subtask', null, { parentId: ids.parent });
  ids.gone = await create('About a topic that is gone', { topic: 'D-003' });
  fs.rmSync(path.join(topicsDir, 'D-003-gone.md'));
  ids.free = await create('Without a topic');
  ids.busy = await create('Without a topic, in work');
  await take(ids.busy);
  for (let i = 0; i < 20; i++) await create(`Many ${i + 1}`, { topic: 'D-004' });
  /** A topic of its own for one step, with one version. */
  const topic = async (title) => {
    const { status, body: made } = await api('POST', `${P}/design`, { title, content: `# ${title}\n\nFirst goal.\n\n## Behavior\n\n- One.\n` });
    assert.equal(status, 201);
    return {
      id: made.id,
      file: path.join(projects, name, made.file),
      change: async (from, to, more = {}) => {
        const { content, revision } = (await api('GET', `${P}/design/${made.id}`)).body;
        const saved = await api('PUT', `${P}/design/${made.id}`, { content: content.replace(from, to), expectedRevision: revision, ...more });
        assert.equal(saved.status, 200);
        return saved.body.version;
      },
    };
  };
  return { name, P, api, topicsDir, write, create, take, complete, topic, ids };
}

/** Steps on the parts of this task, on top of the shared driver. */
function views(d) {
  const { page } = d;
  const v = {
    ...d,
    // As the board and other views open a task.
    task: async (id) => {
      await page.evaluate(name => window.openTaskDetail(name), id);
      await page.waitForFunction((selector, name) => document.querySelector(selector)?.textContent.includes(name), WAIT, PANEL, id);
    },
    section: async (id) => { await v.task(id); await page.waitForSelector(DESIGN, WAIT); },
    // The server has said which version is the current one, and the panel stands still:
    // while it slides in, a click with the mouse can miss a short link.
    settled: async () => {
      await page.waitForFunction(panel => !document.querySelector(panel).getAnimations().length, WAIT, PANEL);
      await v.tells(/the current one|, now version|, last known version/);
    },
    says: text => d.has(DESIGN, text),
    // What the line leaves out stands in its menu (T-543-29).
    menu: async () => { await d.click('.design-task-more'); await page.waitForSelector(MENU, WAIT); },
    noMenu: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, MENU),
    tells: async (wanted) => {
      await page.waitForSelector('.design-task-more', WAIT);
      if (!await page.$(MENU)) await v.menu();
      const [source, flags] = wanted instanceof RegExp ? [wanted.source, wanted.flags] : [wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ''];
      await page.waitForFunction((selector, text, how) => new RegExp(text, how).test(document.querySelector(selector)?.textContent), WAIT, MENU, source, flags);
      const all = await d.text(MENU);
      await page.keyboard.press('Escape');
      await v.noMenu();
      return all;
    },
    change: async () => {
      if (await page.$('.design-task-more')) { await v.menu(); await d.click(`${MENU} button`, 'Change topic'); } else await d.click('.design-task-head button');
    },
    design: () => page.$eval(DESIGN, node => node.textContent.replace(/\s+/g, ' ')),
    changes: async () => { await d.click(`${NOTICE} button`, 'See changes'); await page.waitForSelector('.design-change', WAIT); },
    noDialog: () => page.waitForFunction(() => !document.querySelector('[role="dialog"]'), WAIT),
    pick: async (id) => {
      await v.change();
      await page.waitForSelector(`[data-choice="${id}"]`, WAIT);
      await page.evaluate(name => document.querySelector(`[data-choice="${name}"]`).click(), id);
    },
    list: async (name) => {
      await d.open({ project: name });
      await d.tab('ideas');
      await page.waitForSelector('.design-aside', WAIT);
    },
    row: id => page.evaluate(name => document.querySelector(`[data-topic-task="${name}"] button`).click(), id),
    focused: what => page.waitForFunction(what, WAIT),
    known: name => page.waitForFunction(wanted => window.appState.designStamp?.project === wanted, WAIT, name),
  };
  return v;
}

async function inThePanel(v, view, { name, ids, P, api }) {
  const { page } = v;
  await step(`${view}: the panel names topic and part, and the menu the planned and the current version`, async () => {
    await v.open({ project: name });
    await v.section(ids.first);
    await v.tells('Planned for version 1, now version 2.');
    assert.match(await v.design(), /^DesignLoans of \w+[-\w]* \/ Loan$/);
    assert.equal(await page.$(`${DESIGN} b, ${DESIGN} img`), null, 'text of a topic is only text');
  });
  await step(`${view}: a version an agent holds is told from a planned one, and a part that is gone leads to the topic`, async () => {
    await v.section(ids.held);
    await v.tells('Held at version 1, now version 2.');
    assert.equal(await v.text(NOTICE), 'Design changed since startSee changes');
    await v.click('.design-task-open');
    await v.title('Loans of');
    await v.noPanel();
    await v.addressIs({ project: name, topic: 'D-001' });
  });
  await step(`${view}: what was reported is shown, and only a match with the current version looks good`, async () => {
    const found = {};
    for (const id of ['checked', 'deviates', 'matches', 'unchecked', 'first']) {
      await v.section(ids[id]);
      await v.settled();
      found[id] = [await page.$eval(NOTICE, node => node.dataset.designNotice).catch(() => null), await v.tells('ersion')];
    }
    assert.deepEqual(Object.values(found).map(([kind]) => kind), ['changed', 'deviates', 'matches', 'unchecked', null]);
    assert.match(found.checked[1], /The whole topic was checked: the result matches version 1\. It was not compared with version 2\. Reported by builder, /);
    assert.match(found.deviates[1], /The result deviates from version 2\. Reported by builder/);
    assert.match(found.matches[1], /The result matches version 2\. Reported by builder/);
    assert.match(found.unchecked[1], /The result was not compared with the design\./);
    assert.doesNotMatch(found.first[1], /result/);
  });
  await step(`${view}: a topic from the parent is marked as such, an own one replaces it, and the way back is there`, async () => {
    await v.section(ids.sub);
    await v.tells(`This topic comes from the parent task ${ids.parent}.`);
    await v.pick('D-001');
    await v.says('Loans of');
    assert.doesNotMatch(await v.tells(`Chosen for this task itself. Its parent ${ids.parent} has D-002.`), /comes from/);
    assert.equal((await api('GET', `${P}/tasks/${ids.sub}`)).body.task.design.inheritedFrom, undefined);
    await v.change();
    await v.click(`${DIALOG} button`, `Use the topic of ${ids.parent}`);
    await v.says('Members');
    await v.tells(`This topic comes from the parent task ${ids.parent}.`);
  });
  await step(`${view}: a topic of the parent that is changed shows at its subtask at once`, async () => {
    await v.section(ids.parent);
    v.answer = v.isSnapshot; // the poll is not what puts it right
    await v.pick('D-001');
    await v.says('Loans of');
    await page.waitForFunction(id => window.appState.tasks.find(task => task.id === id).design.topic === 'D-001', WAIT, ids.sub);
    v.answer = null;
    await api('PUT', `${P}/tasks/${ids.parent}`, { design: { topic: 'D-002' } });
  });
  await step(`${view}: a topic can be chosen and removed`, async () => {
    await v.open({ project: name });
    await v.known(name);
    await v.section(ids.free);
    assert.equal(await v.design(), 'DesignChoose a topicNo topic.');
    await v.pick('D-002');
    await v.says('Members');
    await v.noDialog();
    assert.deepEqual((await api('GET', `${P}/tasks/${ids.free}`)).body.task.design, { topic: 'D-002', version: 1, pinned: false });
    await v.change();
    await v.click(`${DIALOG} button`, 'Remove topic');
    await v.says('No topic.');
    assert.equal((await api('GET', `${P}/tasks/${ids.free}`)).body.task.design, null);
  });
  await step(`${view}: what the server refuses, does not use or saves in another way is said`, async () => {
    const answer = (status, body) => {
      v.holdChange(name, ids.free).then(request => v.reply(request, status, body));
    };
    const { task } = (await api('GET', `${P}/tasks/${ids.free}`)).body;
    answer(500, { error: 'The disk is full' });
    await v.pick('D-002');
    await v.has(`${DIALOG} [role="alert"]`, 'The topic was not changedThe disk is full');
    answer(200, { ok: true, task, warnings: ['design was not used: the project has no topic "D-002".'] });
    await page.evaluate(() => document.querySelector('[data-choice="D-002"]').click());
    await v.has(`${DIALOG} [role="alert"]`, 'design was not used');
    await v.click(`${DIALOG} button`, 'Cancel');
    assert.equal(await v.design(), 'DesignChoose a topicNo topic.');
    answer(200, { ok: true, task: { ...task, design: { topic: 'D-002', version: null, pinned: false } }, warnings: ['The version of D-002 is not known at the moment.'] });
    await v.pick('D-002');
    await v.has(`${DESIGN} [role="alert"]`, 'Saved, with a noticeThe version of D-002 is not known at the moment.');
    await v.tells('Planned without a version');
  });
  await step(`${view}: a refusal that comes after the choice was closed is said in the panel`, async () => {
    await v.open({ project: name });
    await v.section(ids.held);
    await v.settled();
    const held = v.holdChange(name, ids.held);
    await v.pick('D-002');
    const request = await held;
    await page.keyboard.press('Escape');
    await v.noDialog();
    await v.changes(); // another dialog, which has nothing to do with it
    v.reply(request, 409, { error: 'Somebody else was faster' });
    await v.has(`${DESIGN} [role="alert"]`, 'The topic was not changedSomebody else was faster');
    assert.ok(await page.$('.design-change'), 'the other dialog stays');
    await v.says('Loans of');
  });
  await step(`${view}: a current version that is not known, and a part that cannot be checked, are said`, async () => {
    const { body } = await api('GET', `${P}/design/D-001`);
    await v.open({ project: name });
    v.answer = (request, url) => url.endsWith('/design/D-001') && v.reply(request, 200, { ...body, version: null, versionAt: null, interpreted: false, elements: [] });
    await v.section(ids.held);
    await v.tells('Held at version 1.');
    await v.tells('The current version is not known at the moment.');
    assert.doesNotMatch(await v.tells('Whether the part “shelf” is in this text cannot be checked'), /now version|current one/);
    assert.equal(await page.$(NOTICE), null);
    v.answer = null;
  });
  await step(`${view}: a claim that holds on to a newer version, and another topic, show in the open panel`, async () => {
    const id = await api('POST', `${P}/tasks`, { title: 'To be taken', description: 'x', design: { topic: 'D-001', version: 1 } }).then(({ body }) => body.task.id);
    await v.open({ project: name });
    await v.section(id);
    await v.tells('Planned for version 1, now version 2');
    await api('POST', `${P}/tasks/${id}/claim`, { agent: 'builder' });
    await v.look();
    await v.tells('Held at version 2, the current one');
    await api('PUT', `${P}/tasks/${id}`, { design: { topic: 'D-002' } }); // nothing else of the task changes
    await v.look();
    await v.says('Members');
    await api('DELETE', `${P}/tasks/${id}`);
  });
  await step(`${view}: a topic that is gone, one that cannot be read, and one that still loads are told apart`, async () => {
    await v.section(ids.gone);
    await v.has(NOTICE, 'Design file is missing');
    await v.says('Gone soon');
    await v.tells(/last known version 1\..*The file of this topic was deleted or renamed\. FlowBoard kept the text of its versions\./);
    await v.open({ project: name });
    let failing = true;
    v.answer = (request, url) => failing && url.endsWith('/design/D-001') && v.reply(request, 500, { error: 'Not now' });
    await v.section(ids.first);
    await v.has(NOTICE, 'Design cannot be loaded');
    assert.doesNotMatch(await v.tells('The topic cannot be shown: Not now'), /now version|current one/);
    failing = false;
    await v.click(`${NOTICE} button`, 'Try again');
    await v.tells('now version 2');
    v.answer = null;
    await v.open({ project: name });
    const held = v.hold('/design/D-001');
    await v.section(ids.first);
    const release = await held;
    await v.says('Loading…');
    assert.doesNotMatch(await v.tells('Planned for version 1.'), /now version|current one/);
    release();
    await v.tells('now version 2');
  });
  await step(`${view}: text from before is not called the current one while a newer one is on its way`, async () => {
    await v.closePanel();
    const held = v.hold('/design/D-001');
    await v.section(ids.held); // known from the step before
    const release = await held;
    await v.says('Loans of');
    assert.doesNotMatch(await v.tells('Held at version 1.'), /current one|now version/);
    assert.equal(await page.$(NOTICE), null);
    release();
    await v.has(NOTICE, 'Design changed since start');
  });
}

async function whatChanged(v, view, { name, ids, write }, outside) {
  const { page } = v;
  await step(`${view}: "See changes" names each part, marks the words and folds what stayed`, async () => {
    await v.open({ project: name });
    await v.section(ids.held);
    await v.has(NOTICE, 'Design changed since start');
    await v.changes();
    await v.has(`${DIALOG} .design-changes-head`, 'Version 1 → version 2, the current one');
    assert.deepEqual(await page.$$eval('.design-change h4', nodes => nodes.map(node => node.textContent.replace(/\s+/g, ' '))),
      ['Screens › Counter listChanged', 'Screens › Old labelChanged', 'BehaviorChanged', 'Parts › RackChanged']);
    const behavior = '.design-change[aria-label="Changed: Behavior"]';
    assert.deepEqual(await page.$$eval(`${behavior} mark`, nodes => nodes.slice(0, 2).map(node => [node.parentNode.tagName, node.textContent])), [['DEL', '14'], ['INS', '21']]);
    await v.has(`${behavior} .design-diff-fold`, 'Show 26 unchanged lines');
    await v.click(`${behavior} .design-diff-fold`);
    await v.has(behavior, 'Rule 15 stays.');
    await v.has('.design-change[aria-label="Changed: Rack"]', 'The heading was “Shelf”.Its text is the same.');
  });
  await step(`${view}: text in the changes is shown as it is written; it runs nothing and loads nothing`, async () => {
    await v.has('.design-change', '<img src=x onerror="window.hacked=1"> [bad](javascript:window.hacked=1)');
    assert.equal(await page.$('.design-diff a, .design-diff img'), null);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.deepEqual(outside, []);
  });
  // The colour in the middle of an image, which tells which file it is.
  const colorOf = (part, side) => page.evaluate(async (label, index) => {
    const img = document.querySelectorAll(`.design-change[aria-label="Changed: ${label}"] .design-diff-images > div`)[index].querySelector('img');
    if (!img) return null;
    await img.decode();
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.drawImage(img, 0, 0);
    return [...canvas.getImageData(160, 100, 1, 1).data].slice(0, 3).join();
  }, part, side);
  await step(`${view}: of an image the old one is beside the new one`, async () => {
    await page.evaluate(() => document.querySelector('.design-diff-images').scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelectorAll('.design-change[aria-label="Changed: Counter list"] img').length === 2, WAIT);
    assert.deepEqual([await colorOf('Counter list', 0), await colorOf('Counter list', 1)], ['200,40,40', '40,200,40']);
    const [left, right] = await page.$$eval('.design-change[aria-label="Changed: Counter list"] .design-diff-images > div', nodes => nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return [node.querySelector('h5').textContent, box.top, box.left];
    }));
    assert.deepEqual([left[0], right[0]], ['Before, version 1', 'Now, version 2']);
    assert.ok(left[1] === right[1] && left[2] < right[2], 'side by side');
  });
  await step(`${view}: Escape closes the changes and not the panel`, async () => {
    await page.keyboard.press('Escape');
    await v.noDialog();
    await v.frames();
    assert.ok(await page.$(DESIGN));
    await page.keyboard.press('Escape');
    await v.noPanel();
  });
  await step(`${view}: Escape right after a dialog has closed belongs to what is there then`, async () => {
    await v.section(ids.held);
    const escape = () => page.evaluate(() => new Promise((done) => { // before any timer of the page
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      requestAnimationFrame(() => done(Boolean(document.querySelector('[data-detail-panel]'))));
    }));
    const pick = () => v.change();
    for (let i = 0; i < 3; i++) {
      await pick();
      await page.waitForSelector(DIALOG, WAIT);
      assert.equal(await escape(), true, 'it closed the dialog');
      await v.noDialog();
    }
    await escape();
    await v.noPanel();
  });
  await step(`${view}: an image that was replaced says so and is never shown as the old one`, async () => {
    const replace = (file, color) => write(`assets/D-001/${file}.png`, png({ width: 320, height: 200, color }));
    replace('label', [9, 9, 9]);
    replace('label-2', [250, 250, 250]);
    await v.section(ids.held);
    await v.has(NOTICE, 'Design changed since start');
    await v.changes();
    const old = '.design-change[aria-label="Changed: Old label"]';
    await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center' }), old);
    await v.has(`${old} .design-diff-images > div:first-child`, 'label.pngThe image of version 1 is gone: another one was saved under its name outside FlowBoard.');
    assert.equal(await page.$(`${old} .design-diff-images > div:first-child img`), null);
    await v.has(`${old} .design-diff-images > div:last-child`, 'Replaced outside FlowBoard');
    replace('label', [40, 40, 200]);
    replace('label-2', [200, 200, 40]);
  });
  await step(`${view}: versions that cannot be reached, or are not there any more, are said in words`, async () => {
    await v.open({ project: name });
    let body = { error: 'The stored versions cannot be reached', code: 'VERSIONS_UNAVAILABLE' };
    let status = 503;
    v.answer = (request, url) => url.includes('/changes') && v.reply(request, status, body);
    await v.section(ids.held);
    await v.click(`${NOTICE} button`, 'See changes');
    await v.has(`${DIALOG} [role="alert"]`, 'The changes cannot be shownThe stored versions cannot be reached');
    [status, body] = [404, { error: 'D-001 has no stored version 1', code: 'VERSION_NOT_FOUND', version: 2 }];
    await v.click(`${DIALOG} [role="alert"] button`, 'Try again');
    await v.has(`${DIALOG} [role="alert"]`, 'FlowBoard does not have the text of both versions any more. D-001 has no stored version 1.');
    [status, body] = [200, { topic: 'D-001', from: 1, to: 2, currentVersion: 2, changes: [], warnings: [] }];
    await page.keyboard.press('Escape');
    await v.noDialog();
    await v.click(`${NOTICE} button`, 'See changes');
    await v.has(DIALOG, 'The text is the same in both versions.');
    v.answer = null;
  });
  await step(`${view}: many changes and very long texts are shown in parts, and all of them on request`, async () => {
    await v.open({ project: name });
    const entry = i => ({ kind: 'element', change: 'changed', id: `e${i}`, title: `Element ${i}`, section: 'Parts', before: `Old ${i}.`, after: `New ${i}.` });
    const long = `${'A long sentence without an end '.repeat(8000)}ENDS HERE`;
    const changes = [{ kind: 'section', change: 'added', id: 'x', title: 'Wishes', section: null, before: null, after: long }, ...Array.from({ length: 400 }, (_, i) => entry(i))];
    v.answer = (request, url) => url.includes('/changes') && v.reply(request, 200, { topic: 'D-001', from: 1, to: 2, currentVersion: 2, changes, warnings: ['The order of sections or elements has changed too.'] });
    await v.section(ids.held);
    await v.changes();
    await v.has(DIALOG, 'The order of sections or elements has changed too.');
    assert.equal((await page.$$('.design-change')).length, 30);
    assert.ok((await v.text('.design-change')).length < 7000);
    await v.click('.design-change button', 'Show all of it (248,009 characters)');
    await v.has('.design-change', 'ENDS HERE');
    await v.click(`${DIALOG} button`, 'Show 371 more changes');
    await page.waitForFunction(() => document.querySelectorAll('.design-change').length === 401, WAIT);
    v.answer = null;
  });
}

async function onThePage(v, view, { name, ids, P, api }) {
  const { page } = v;
  await step(`${view}: the page of a topic lists its tasks with their status and the version they are behind with`, async () => {
    await v.open({ project: name, topic: 'D-001' });
    await v.has('.is-tasks', 'of 6 done');
    const rows = await page.$$eval('[data-topic-task]', nodes => Object.fromEntries(nodes.map(node => [node.dataset.topicTask, node.querySelector('.design-task-status').textContent])));
    assert.deepEqual(rows, {
      [ids.held]: 'In progress · version 1', [ids.checked]: 'In review · version 1', [ids.deviates]: 'In review', [ids.matches]: 'In review', [ids.unchecked]: 'In review', [ids.first]: 'Backlog · version 1',
    });
    assert.match(await v.text('.is-tasks'), /^Tasks0 of 6 done\. 3 unfinished tasks refer to an earlier version\./);
  });
  await step(`${view}: the status comes from the task: a change shows by itself, and nothing is read from the file`, async () => {
    await api('PUT', `${P}/tasks/${ids.first}`, { status: 'open' });
    await v.look();
    await v.has(`[data-topic-task="${ids.first}"]`, 'Open · version 1');
    await api('PUT', `${P}/tasks/${ids.first}`, { status: 'backlog' });
    await v.look();
    await v.has(`[data-topic-task="${ids.first}"]`, 'Backlog');
  });
  await step(`${view}: the page compares with the version that was checked last`, async () => {
    await v.click('.design-meta button', 'Compare with version 1');
    await page.waitForSelector('.design-change', WAIT);
    await v.has(DIALOG, 'Version 1 → version 2, the current one');
    await v.has(DIALOG, 'Version 1 was checked last, by builder on ');
    await v.has(DIALOG, `with ${ids.checked}. The result matched it. What is listed here was not checked yet.`);
    await page.keyboard.press('Escape');
    await v.noDialog();
    await v.title('Loans of');
  });
  await step(`${view}: a topic nobody has checked offers no comparison; one without tasks says so`, async () => {
    await v.open({ project: name, topic: 'D-005' });
    await v.has('.is-tasks', 'No task refers to this topic yet.');
    assert.doesNotMatch(await v.text('.design-topic'), /Compare/);
  });
  await step(`${view}: of many tasks the first ones are shown, all on request`, async () => {
    await v.open({ project: name, topic: 'D-004' });
    await v.has('.is-tasks', '0 of 20 done');
    assert.equal((await page.$$('[data-topic-task]')).length, 8);
    await v.click('.is-tasks button', 'Show all 20');
    await page.waitForFunction(() => document.querySelectorAll('[data-topic-task]').length === 20, WAIT);
  });
}

async function inTheList(v, view, { name, ids, P, api }) {
  const { page } = v;
  await step(`${view}: the list says for each topic how many tasks are done, in review, in progress and open`, async () => {
    await v.list(name);
    const foot = id => page.$eval(`[data-topic="${id}"] .design-card-foot`, node => node.textContent.replace(/\s+/g, ' '));
    assert.equal(await foot('D-001'), '0 of 6 tasks: 0 done, 4 in review, 1 in progress, 1 open1 deviationNo open questionsRead topic');
    assert.equal(await foot('D-002'), '0 of 2 tasks: 0 done, 0 in progress, 2 openNo open questionsRead topic');
    assert.equal(await foot('D-004'), '20 tasks: 0 done, 0 in progress, 20 openNo open questionsRead topic');
    assert.equal(await foot('D-005'), 'No open questionsRead topic', 'the state says already that there are none');
    assert.equal(await v.text('[data-topic="D-005"] .design-state'), 'No tasks linked');
    assert.deepEqual(await page.$$eval('[data-topic="D-001"] .design-mark', nodes => nodes.map(node => node.className.split('is-')[1])), ['review', 'review', 'review', 'review', 'active', 'open']);
  });
  await step(`${view}: "Without a topic" is a number and opens exactly these tasks`, async () => {
    assert.equal(await v.text('[aria-label="Without a topic"]'), '2 open tasks without a topic. Fine for small fixes. Show tasks');
    assert.equal(await page.$('[aria-label="Without a topic"] :is([role="alert"], .is-warn)'), null);
    await v.click('.design-aside button', 'Show tasks');
    await v.isTab('tasks');
    await v.has('[data-task-filter]', '2 open tasks without a topic');
    assert.deepEqual((await page.$$eval('.task-card', nodes => nodes.map(node => node.dataset.taskId))).sort(), [ids.free, ids.busy].sort());
  });
  await step(`${view}: moving a task on that board changes its status, but not the order of tasks that are not in sight`, async () => {
    const orders = async () => (await api('GET', `${P}/tasks`)).body.tasks.map(({ id, order }) => [id, order]);
    const before = await orders();
    const drag = async (...keys) => {
      await page.evaluate(id => document.querySelector(`[data-task-id="${id}"]`).focus(), ids.free);
      for (const key of ['Space', ...keys, 'Space']) await page.keyboard.press(key);
    };
    await drag('ArrowDown');
    const answered = page.waitForResponse(response => v.pathOf(response.request()).startsWith(`/api/projects/${name}/tasks/${ids.free}`), WAIT);
    await drag('ArrowRight');
    await answered;
    await page.waitForSelector(`.column[data-status="open"] [data-task-id="${ids.free}"]`, WAIT);
    assert.deepEqual(await orders(), before);
    assert.equal((await api('GET', `${P}/tasks/${ids.free}`)).body.task.status, 'open');
  });
  await step(`${view}: from a task on that board a topic opens, and back leads to the task on the same board`, async () => {
    await page.evaluate(id => document.querySelector(`[data-task-id="${id}"]`).click(), ids.free);
    await page.waitForSelector(DESIGN, WAIT);
    await v.task(ids.held);
    await page.waitForSelector(DESIGN, WAIT);
    await v.click('.design-task-open');
    await v.title('Loans of');
    await v.back();
    await v.isTab('tasks');
    await v.panel('Held');
    await v.has('[data-task-filter]', '2 open tasks');
    await v.closePanel();
  });
  await step(`${view}: the board leads back to the list, and shows all tasks again otherwise`, async () => {
    await v.click('[data-task-filter] button', 'Show all tasks');
    await page.waitForFunction(() => !document.querySelector('[data-task-filter]') && document.querySelectorAll('.task-card').length > 20, WAIT);
    await v.tab('ideas');
    await v.click('.design-aside button', 'Show tasks');
    await v.click('[data-task-filter] button', 'Back to Design');
    await page.waitForSelector('.design-aside', WAIT);
    await v.tab('tasks');
    await page.waitForFunction(() => document.querySelectorAll('.task-card').length > 20, WAIT);
    assert.equal(await page.$('[data-task-filter]'), null);
  });
  await step(`${view}: a project without topics shows nothing new, in the panel and on the board`, async () => {
    await v.open({ project: 'plain', task: 'T-001' });
    await v.panel('Plain task');
    await v.known('plain');
    await v.frames();
    assert.equal(await page.$('.design-task'), null);
    assert.equal(await page.$('[data-task-filter]'), null);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /topic/i);
    assert.deepEqual(v.asked.filter(url => url.startsWith('/api/projects/plain/design')), []);
  });
}

async function theWayBack(v, view, { name, ids }) {
  const { page } = v;
  await step(`${view}: with the keyboard alone from a topic to a task, its changes and back to the same line`, async () => {
    await v.open({ project: name, topic: 'D-001' });
    await v.has('.is-tasks', 'of 6 done');
    await v.scroll(300);
    await page.evaluate(id => document.querySelector(`[data-topic-task="${id}"] button`).focus({ preventScroll: true }), ids.held);
    await page.keyboard.press('Enter');
    await v.focused(() => document.activeElement?.matches('[data-detail-panel]'));
    await v.has(NOTICE, 'Design changed since start');
    const reach = async (text) => {
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        if (await page.evaluate(wanted => document.activeElement.textContent === wanted, text)) return;
      }
      assert.fail(`"${text}" is not reached with the keyboard`);
    };
    await reach('See changes');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.design-change', WAIT);
    await v.focused(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    await page.keyboard.press('Escape');
    await v.focused(() => document.activeElement?.textContent === 'See changes');
    await page.keyboard.press('Escape');
    await v.noPanel();
    assert.equal(await page.evaluate(() => document.activeElement.closest('[data-topic-task]')?.dataset.topicTask), ids.held);
    await v.scrolled(300);
    await v.title('Loans of');
  });
  await step(`${view}: from a task on the page of one topic to another topic, and back to both`, async () => {
    await v.scroll(500);
    await v.row(ids.first);
    await page.waitForSelector(DESIGN, WAIT);
    await v.task(ids.parent);
    await v.says('Members');
    await v.click('.design-task-open');
    await v.title('Members');
    await v.noPanel();
    await v.back();
    await v.title('Loans of');
    await v.panel('Parent');
    await v.scrolled(500);
    await v.closePanel();
    await v.scrolled(500);
  });
  await step(`${view}: the part of a task opens at its place, and back opens no task that was closed`, async () => {
    await v.open({ project: name, task: ids.first });
    await v.panel(`First of ${name}`);
    await v.addressIs({ project: name, task: ids.first });
    await v.closePanel();
    await v.addressIs({ project: name });
    await v.section(ids.first);
    await v.says(' / Loan');
    await v.click('.design-task-open');
    await v.at('loan');
    await v.addressIs({ project: name, topic: 'D-001', element: 'loan' });
    await v.back();
    await v.panel(`First of ${name}`);
    await v.closePanel();
    await v.forward();
    await v.title('Loans of');
    await v.back();
    await v.isTab('tasks');
    await v.frames();
    assert.equal(await page.$(PANEL), null, 'it was closed when one went forward');
  });
}

/** Every project has a T-001 and a D-001: no answer may reach the other one. */
async function lateAnswers(v, view, { name, ids, P, api }, other) {
  const { page } = v;
  const board = () => page.evaluate(() => JSON.stringify(window.appState.tasks.map(({ id, design }) => [id, design])));
  for (const refused of [false, true]) {
    await step(`${view}: a topic that is ${refused ? 'refused' : 'saved'} only when the task with the same number of another project is open stays away from it`, async () => {
      try {
        await v.open({ project: name });
        await v.section(ids.first);
        await v.settled();
        const held = v.holdChange(name, ids.first);
        await v.pick('D-002');
        const request = await held;
        await page.keyboard.press('Escape');
        await v.noDialog();
        await v.go({ project: other.name, task: ids.first });
        await v.panel(`First of ${other.name}`);
        await v.says(`Loans of ${other.name}`);
        const before = await board();
        if (refused) v.reply(request, 409, { error: 'Not now' });
        else request.continue();
        if (refused) await v.toast(`${ids.first} in ${name}: the topic was not changed. Not now`);
        else await page.waitForResponse(response => response.request() === request, WAIT).catch(() => {});
        await v.frames();
        assert.equal(await board(), before);
        assert.match(await v.design(), new RegExp(`Loans of ${other.name}`));
        assert.equal((await api('GET', `${P}/tasks/${ids.first}`)).body.task.design.topic, refused ? 'D-001' : 'D-002');
      } finally {
        await api('PUT', `${P}/tasks/${ids.first}`, { design: { topic: 'D-001', version: 1, element: 'loan' } });
      }
    });
  }
  await step(`${view}: a topic that is saved after its task was opened again is shown; its notice names the task`, async () => {
    try {
      await v.open({ project: name });
      await v.section(ids.first);
      await v.settled();
      const held = v.holdChange(name, ids.first);
      await v.pick('D-002');
      const request = await held;
      await page.keyboard.press('Escape');
      await v.closePanel();
      await v.section(ids.first);
      const { task } = (await api('GET', `${P}/tasks/${ids.first}`)).body;
      v.reply(request, 200, { ok: true, task: { ...task, design: { topic: 'D-002', version: 1, pinned: false } }, warnings: ['Something to know.'] });
      await v.toast(`${ids.first} in ${name}: Something to know.`);
      await v.says('Members');
    } finally {
      await api('PUT', `${P}/tasks/${ids.first}`, { design: { topic: 'D-001', version: 1, element: 'loan' } });
    }
  });
  await step(`${view}: a topic, its changes and its images that arrive late are not shown in another project`, async () => {
    await v.open({ project: name });
    const held = v.hold(`/projects/${name}/design/D-001`);
    await v.section(ids.first);
    const release = await held;
    await v.go({ project: other.name, task: ids.first });
    await v.panel(`First of ${other.name}`);
    await v.says(`Loans of ${other.name}`);
    release();
    await v.frames();
    assert.doesNotMatch(await v.design(), new RegExp(`Loans of ${name}`));

    await v.go({ project: name, task: ids.held });
    await v.says(`Loans of ${name}`);
    await v.has(NOTICE, 'Design changed since start');
    const changes = v.hold(`/projects/${name}/design/D-001/changes`);
    await v.click(`${NOTICE} button`, 'See changes');
    const letGo = await changes;
    await v.go({ project: other.name, task: ids.held });
    await v.says(`Loans of ${other.name}`);
    await v.noDialog();
    letGo();
    await v.frames();
    assert.equal(await page.$('.design-change'), null);
    // Escape belongs to the panel again.
    await page.keyboard.press('Escape');
    await v.noPanel();
  });
}

/** What changes under an open dialog, and what one has typed. */
async function meanwhile(v, view, { name, ids, P, api, create, take, complete, topic }, other) {
  const { page } = v;
  await step(`${view}: a task that was never begun and is archived is listed as that, and counts as nothing`, async () => {
    const { id: about } = await topic('Put away');
    const id = await create('Never begun', { topic: about });
    await v.open({ project: name, topic: about });
    await v.has('.is-tasks', '0 of 1 done.');
    await v.row(id);
    await page.waitForSelector(DESIGN, WAIT);
    await page.evaluate(() => document.querySelector('[data-detail-panel] [aria-label="Archive task"]').click());
    await page.waitForFunction(() => [...document.querySelectorAll('[data-detail-panel] button')].some(node => node.textContent === 'Archive'), WAIT);
    await page.evaluate(() => [...document.querySelectorAll('[data-detail-panel] button')].find(node => node.textContent === 'Archive').click());
    await v.has(`[data-topic-task="${id}"]`, 'Archived');
    assert.match(await v.text('.is-tasks'), /^TasksOnly archived tasks\./);
    assert.equal(await page.$('.is-tasks .is-done'), null);
    await v.noPanel();
    await v.click('.design-crumbs button', 'All topics');
    await v.has(`[data-topic="${about}"] .design-card-foot`, 'Only archived tasks');
    assert.equal(await page.$(`[data-topic="${about}"] .design-mark`), null);
  });
  await step(`${view}: changes that are over close, Escape is for the panel again, and they do not come back by themselves`, async () => {
    const about = await topic('Compared');
    const another = await topic('Another one');
    await another.change('One.', 'Two.');
    const id = await create('Compares', { topic: about.id });
    await take(id);
    await about.change('One.', 'Two.');
    const changed = () => v.has(NOTICE, 'Design changed since start');
    await v.open({ project: name });
    await v.section(id);
    await changed();
    await v.changes();
    const text = fs.readFileSync(about.file);
    fs.rmSync(about.file);
    await v.look();
    await v.noDialog();
    await v.has(NOTICE, 'Design file is missing');
    fs.writeFileSync(about.file, text);
    await v.look();
    await changed();
    await v.frames();
    assert.equal(await page.$(DIALOG), null);

    await v.changes();
    await api('PUT', `${P}/tasks/${id}`, { design: { topic: about.id, version: 2 } });
    await v.look();
    await v.noDialog(); // and no "Version 2 → version 2"
    await v.tells('Held at version 2, the current one');
    await api('PUT', `${P}/tasks/${id}`, { design: { topic: about.id, version: 1 } });
    await v.look();
    await changed();
    await v.changes();
    await api('PUT', `${P}/tasks/${id}`, { design: { topic: another.id, version: 1 } });
    await v.look();
    await v.says('Another one');
    await v.noDialog(); // the changes of another topic were not asked for
    await v.tells('now version 2');
    await page.keyboard.press('Escape');
    await v.noPanel();
  });
  await step(`${view}: the comparison on the page closes with a newer check, and does not come back with the next change`, async () => {
    const about = await topic('Checked twice');
    const check = async (version) => {
      const id = await create(`Check ${version}`, { topic: about.id });
      await take(id);
      await complete(id, { result: 'matches', version, scope: 'topic', note: 'Compared.' });
    };
    await check(1);
    await about.change('One.', 'Two.');
    await v.open({ project: name, topic: about.id });
    await v.click('.design-meta button', 'Compare with version 1');
    await page.waitForSelector('.design-change', WAIT);
    await check(2);
    await v.look();
    await v.noDialog();
    await about.change('Two.', 'Three.');
    await v.look();
    await v.has('.design-meta button', 'Compare with version 2');
    await v.frames();
    assert.equal(await page.$(DIALOG), null);
  });
  await step(`${view}: a task that knows a newer version than the panel has read does not make the older one the current one`, async () => {
    const about = await topic('Overtaken');
    const id = await create('Overtakes', { topic: about.id });
    await v.open({ project: name });
    await v.section(id);
    await v.tells('Planned for version 1, the current one');
    v.answer = v.isSnapshot; // nobody says yet that the topic has changed
    await about.change('One.', 'Two.');
    await take(id);
    await v.click(`${PANEL} button`, '+ Add tag');
    await page.waitForFunction(() => document.activeElement?.placeholder?.startsWith('tag or'), WAIT);
    await page.keyboard.type('late');
    await page.keyboard.press('Enter');
    await v.tells('Held at version 2.');
    assert.doesNotMatch(await v.tells('The current version is not known at the moment.'), /now version|current one/);
    v.answer = null;
    await v.look();
    await v.tells('Held at version 2, the current one');
  });
  await step(`${view}: a change of the text shows in the open panel and in the open changes, also under the same number`, async () => {
    const about = await topic('Corrected');
    const id = await create('Watches', { topic: about.id });
    await take(id);
    await about.change('One.', 'Two.');
    await v.open({ project: name });
    await v.section(id);
    await v.has(NOTICE, 'Design changed since start');
    assert.equal(await about.change('# Corrected', '# Better words', { editorial: true }), 2);
    await v.look();
    await v.says('Better words');
    await v.changes();
    assert.equal(await about.change('Two.', 'Twice.', { editorial: true }), 2);
    await v.look();
    await v.has('.design-change ins', 'Twice.');
  });
  await step(`${view}: with a topic in the panel the dashboard goes on looking at least every 10 seconds, on the board too`, async () => {
    await v.open({ project: name });
    await v.section(ids.first);
    await v.settled();
    // Unchanged answers make the time between two looks longer, elsewhere up to 30 seconds.
    await v.look();
    await page.evaluate(() => { window.hurry = [5000, 10000]; });
    const slow = () => page.evaluate(() => [...window.timers.values()].filter(ms => ms === 20000 || ms === 30000));
    for (let i = 0; i < 6; i++) {
      await page.waitForResponse(response => v.isSnapshot(response.request()), WAIT);
      await v.frames();
      assert.deepEqual(await slow(), []);
    }
    await page.evaluate(() => { window.hurry = null; });
    assert.ok(await page.evaluate(() => window.deadlines) > 0, 'the deadlines of requests are told from the looks');
  });
  await step(`${view}: a subtask that was taken over does not claim that somebody chose the topic of its parent`, async () => {
    const about = await topic('Taken over');
    const parent = await create('Taken over', { topic: about.id });
    const sub = await create('Taken over with it', null, { parentId: parent });
    await v.open({ project: name });
    await v.section(sub);
    await v.tells(`This topic comes from the parent task ${parent}.`);
    assert.equal((await take(sub)).design.pinned, true);
    await v.open({ project: name });
    await v.section(sub);
    assert.doesNotMatch(await v.tells(`The parent task ${parent} has the same topic.`), /Chosen for|comes from/);
  });
  await step(`${view}: a choice that succeeds closes only its own dialog`, async () => {
    const about = await topic('Shared');
    const parent = await create('Shares', { topic: about.id });
    const sub = await create('Shared with', null, { parentId: parent });
    await v.open({ project: name });
    await v.section(sub);
    await v.settled();
    const held = v.holdChange(name, sub);
    await v.pick(about.id); // the same topic, as its own
    const request = await held;
    await page.keyboard.press('Escape');
    await v.noDialog();
    await v.menu();
    request.continue();
    await v.has(MENU, 'Chosen for this task itself.');
    await v.frames();
    assert.ok(await page.$(MENU));
    await page.keyboard.press('Escape');
    await v.noMenu();
    await v.frames();
    assert.ok(await page.$(DESIGN), 'Escape was still for the menu');
  });
  await step(`${view}: before a change of the topic it is said what is lost, and only that`, async () => {
    const loses = async (id) => {
      await v.section(id);
      await v.change();
      await page.waitForSelector('[data-choice="D-002"]', WAIT);
      const said = await page.$$eval('[data-loses]', nodes => nodes.map(node => node.textContent));
      await page.keyboard.press('Escape');
      await v.noDialog();
      return said;
    };
    await v.open({ project: name });
    await v.known(name);
    assert.deepEqual(await loses(ids.held), [
      'This task is held at version 1 of D-001. That ends with another topic or none, also if you choose D-001 again later.',
      'The task is about the part “shelf”. That is lost with it.',
    ]);
    assert.deepEqual(await loses(ids.first), ['The task is about the part “loan”. That is lost with it.']);
    assert.deepEqual(await loses(ids.matches), ['This task is held at version 2 of D-001. That ends with another topic or none, also if you choose D-001 again later.']);
    assert.deepEqual(await loses(ids.checked), [
      'This task is held at version 1 of D-001. That ends with another topic or none, also if you choose D-001 again later.',
      'This task has the only check of the whole topic: without it D-001 does not count as checked any more.',
    ]);
    assert.deepEqual(await loses(ids.parent), [`Subtasks that have the topic from this task get another one too, or lose it: ${ids.sub}.`]);
    assert.deepEqual(await loses(ids.sub), []);
    assert.deepEqual(await loses(ids.free), []);
  });
  await step(`${view}: right after a change of the project a topic can be chosen, and the dashboard asks no more often than before`, async () => {
    await v.open({ project: 'plain' });
    await v.known('plain');
    await page.evaluate(() => { for (const [id, ms] of window.timers) if (ms >= 5000) clearTimeout(id); }); // no look by itself
    await v.project(name);
    await v.known(name);
    await v.section(ids.free);
    await v.says('Choose a topic');
    // One timer, and that at the first pace: the look after the change does not slow it down.
    const paces = async () => (await page.waitForFunction(() => {
      const found = [...window.timers.values()].filter(ms => ms >= 5000 && ms % 5000 === 0);
      return found.length > 0 && found;
    }, WAIT)).jsonValue();
    // A host says itself when something changes. But the overview shows the design (T-557), and
    // files edited outside FlowBoard are announced by nobody.
    if (!v.prefix) { // the name of this project gave it a layout without the stage
      assert.deepEqual(await paces(), [5000]);
      return;
    }
    await page.waitForSelector('.is-stage .ds', WAIT);
    assert.deepEqual(await paces(), [10000]);
    await v.tab('tasks');
    await page.waitForFunction(() => !document.querySelector('.is-stage'), WAIT);
    await page.evaluate(() => { window.show(false); window.show(true); }); // the next look, with nothing of the design on screen
    await page.waitForFunction(() => [...window.timers.values()].includes(30000), WAIT);
    assert.deepEqual(await paces(), [30000]);
  });
  const editor = '[data-detail-panel] textarea[placeholder="Describe what this task is about"]';
  await step(`${view}: back does not lose a description that is not saved; screen, address and history stay together`, async () => {
    try {
      await v.open({ project: name, topic: 'D-002' });
      await v.title('Members');
      await v.go({ project: name, topic: 'D-001' });
      await v.title('Loans of');
      await v.section(ids.first);
      await v.click(`${PANEL} [title="Click to edit"]`, 'Text.');
      await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, editor);
      await page.keyboard.type('Typed. ');
      const typed = await page.$eval(editor, node => node.value);
      assert.match(typed, /Typed\. /);
      await v.back();
      await v.title('Members');
      await v.addressIs({ project: name, topic: 'D-002' });
      await v.frames();
      assert.equal(await page.$eval(editor, node => node.value), typed);
      await v.forward();
      await v.title('Loans of');
      await v.addressIs({ project: name, topic: 'D-001' });
      assert.equal(await page.$eval(editor, node => node.value), typed);
      await v.click(`${PANEL} button`, 'Save');
      await page.waitForFunction(selector => !document.querySelector(selector), WAIT, editor);
      await v.has(`${PANEL} [title="Click to edit"]`, 'Typed.');
      await v.closePanel();
      await v.back();
      await v.title('Members');
      await v.panel(`First of ${name}`); // it was open there when one went forward
    } finally {
      await api('PUT', `${P}/tasks/${ids.first}`, { description: 'Text.' });
    }
  });
  await step(`${view}: a title that is not saved keeps its panel open where another task was, and says so; another project closes it`, async () => {
    await v.open({ project: name });
    await v.section(ids.held);
    await v.click('.design-task-open');
    await v.title('Loans of');
    await v.section(ids.first);
    await v.click(`${PANEL} h2`, `First of ${name}`);
    await page.waitForFunction(selector => document.activeElement?.matches(`${selector} textarea`), WAIT, PANEL);
    await page.keyboard.type('Half a ti');
    await v.back();
    await v.toast(`${ids.first} stays open: it has text that is not saved.`);
    await page.waitForFunction(() => !document.querySelector('.design-topic'), WAIT);
    await v.addressIs({ project: name });
    assert.equal(await page.$eval(`${PANEL} textarea`, node => node.value), 'Half a ti');
    await v.go({ project: other.name, topic: 'D-001' });
    await v.title(`Loans of`);
    await v.noPanel();
    assert.equal((await api('GET', `${P}/tasks/${ids.first}`)).body.task.title, `First of ${name}`);
    // It waits at its own task (T-562), until it is given up.
    await v.go({ project: name, task: ids.first });
    await page.waitForFunction(selector => document.querySelector(`${selector} textarea`)?.value === 'Half a ti', WAIT, PANEL);
    await page.focus(`${PANEL} textarea`);
    await page.keyboard.press('Escape');
    await v.has(`${PANEL} h2`, `First of ${name}`);
  });
  await step(`${view}: the ways out of the design section keep a panel with text that is not saved, and say so`, async () => {
    const mark = async (selector, text) => { // for a click with the mouse, which takes the keyboard along
      await page.evaluate((target, wanted) => {
        document.querySelectorAll('[data-way]').forEach(node => node.removeAttribute('data-way'));
        [...document.querySelectorAll(target)].find(node => node.textContent.trim() === wanted).setAttribute('data-way', '');
      }, selector, text);
      return '[data-way]';
    };
    const ways = [
      [ids.first, '.design-task-open', `DesignLoans of ${name} / Loan`],
      [ids.gone, `${NOTICE} button`, 'Last version'],
    ];
    for (const [id, selector, text] of ways) {
      await v.open({ project: name });
      await v.section(id);
      await v.settled();
      const steps = await page.evaluate(() => history.length);
      const stays = async (field, typed) => {
        await v.toast(`${id} stays open: it has text that is not saved.`);
        await v.frames();
        assert.equal(await page.$eval(field, node => node.value), typed, text);
        assert.equal(await page.$('.design-topic'), null);
        assert.equal(await page.evaluate(() => history.length), steps);
        assert.equal(await page.evaluate(() => window.appState.openTask.id), id);
        await v.toastsGone();
      };
      await v.click(`${PANEL} [title="Click to edit"]`, 'Text.');
      await page.waitForFunction(wanted => document.activeElement?.matches(wanted), WAIT, editor);
      await page.keyboard.type('Typed. ');
      const typed = await page.$eval(editor, node => node.value);
      await page.click(await mark(`${PANEL} ${selector}`, text));
      await stays(editor, typed);
      await v.click(`${PANEL} button`, 'Cancel');
      // A title is saved when the mouse takes the keyboard away; without that it stays too.
      await page.click(`${PANEL} h2`);
      await page.waitForFunction(panel => document.activeElement?.matches(`${panel} textarea`), WAIT, PANEL);
      await page.keyboard.type('Half a ti');
      await v.click(await mark(`${PANEL} ${selector}`, text));
      await stays(`${PANEL} textarea`, 'Half a ti');
      // Given up, or it would be there again when the task is opened (T-562).
      await page.focus(`${PANEL} textarea`);
      await page.keyboard.press('Escape');
      await page.waitForSelector(`${PANEL} h2`, WAIT);
      await v.section(id); // opened anew
      await v.settled();
      // Nothing typed, nothing in the way.
      await v.click(await mark(`${PANEL} ${selector}`, text));
      await page.waitForSelector('.design-topic', WAIT);
      assert.equal(await page.$('.toast'), null);
    }
  });
  await step(`${view}: going back to where no task was open closes the panel`, async () => {
    await v.open({ project: name, topic: 'D-002' });
    await v.title('Members');
    await v.go({ project: name, topic: 'D-001' });
    await v.title('Loans of');
    await v.section(ids.first);
    await v.back();
    await v.title('Members');
    await v.noPanel();
  });
  await step(`${view}: a comment that is not sent waits at its task and is never at another one`, async () => {
    const field = `${PANEL} textarea[placeholder="Write a comment..."]`;
    const comment = () => page.$eval(field, node => node.value);
    await v.open({ project: name });
    await v.section(ids.first);
    await page.focus(field);
    await page.keyboard.type('For this one');
    await v.section(ids.held);
    assert.equal(await comment(), '');
    await v.go({ project: other.name, task: ids.first });
    await v.panel(`First of ${other.name}`);
    assert.equal(await comment(), '');
    await v.go({ project: name, task: ids.first });
    await v.panel(`First of ${name}`);
    assert.equal(await comment(), 'For this one');
  });
}

/** Every text stands out, and nothing is wider than the window. */
async function looks(v, view, { name, ids }) {
  const { page } = v;
  const readable = async (place, selector) => {
    const all = await contrasts(page, selector);
    assert.ok(all.length > 0, `${place}: no text`);
    console.log(`    ${view}, ${place}: ${all.length} texts, contrast at least ${all[0][0]}`);
    assert.deepEqual(all.filter(([ratio, , text]) => ratio < 4.5 && text !== 'Plan tasks'), [], place); // the shared accent button
  };
  const shown = () => page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')).opacity === '1', WAIT);
  for (const narrow of [false, true]) {
    await step(`${view}: ${narrow ? 'at 375 pixels' : 'on a wide window'} everything fits and stands out from its background`, async () => {
      await v.open({ project: name });
      await v.phone(narrow);
      try {
        for (const id of ['first', 'held', 'deviates', 'sub', 'gone', 'free']) {
          await v.known(name);
          await v.section(ids[id]);
          if (id !== 'free') await v.settled();
          await page.waitForFunction(() => document.querySelector('[data-detail-panel]').getAnimations().length === 0, WAIT); // it slides in
          await v.fits(DESIGN);
          await readable(`panel, ${id}`, DESIGN);
        }
        await v.section(ids.held);
        await v.changes();
        await shown();
        await v.fits(DIALOG);
        await readable('changes', DIALOG);
        await page.keyboard.press('Escape');
        await v.noDialog();
        await v.change();
        await page.waitForSelector('[data-choice="D-005"]', WAIT);
        await shown();
        await v.fits(DIALOG);
        await readable('choice', DIALOG);
        await page.keyboard.press('Escape');
        await v.noDialog();
        await v.closePanel();
        await v.tab('ideas');
        await page.waitForSelector('.design-aside', WAIT);
        await v.fits('.design-view');
        await readable('list', '.design-view');
        await v.click('[data-topic="D-001"] button');
        await v.has('.is-tasks', 'of 6 done');
        await v.fits('.design-view');
        await readable('page', '.design-view');
        await v.click('.design-crumbs button', 'All topics');
        await v.click('.design-aside button', 'Show tasks');
        await page.waitForSelector('[data-task-filter]', WAIT);
        await v.fits('[data-task-filter]');
      } finally {
        await v.phone(false);
      }
    });
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-tasks-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  const outside = [];
  const stranger = await listen((req, res) => { outside.push(req.url); res.end(); });
  const external = `http://127.0.0.1:${stranger.address().port}/x.png`;
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      assert.equal((await api('POST', '/projects', { name: 'plain' })).status, 201);
      await api('POST', '/projects/plain/tasks', { title: 'Plain task', description: 'x' });
      const other = await seed(api, projects, 'garden', external);
      const all = [{ view: 'dashboard', base, prefix: '', library: await seed(api, projects, 'library', external) }];
      const dir = bundleDir(r);
      const host = dir ? await pageHost(dir, base) : null;
      if (host) all.push({ view: 'Control UI page', base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', library: await seed(api, projects, 'archive-2', external) });
      const open = async ({ view, base: at, prefix, theme }) => {
        const page = await first.browser().newPage();
        await page.setViewport(WIDE);
        await instrument(page);
        const asked = [];
        const d = driver(page, { base: at, prefix, asked, theme });
        const v = views(d);
        // The steps set `answer` and `hold` on `v`; the driver works on `d`.
        Object.defineProperty(v, 'answer', { get: () => d.answer, set: (value) => { d.answer = value; } });
        await page.setRequestInterception(true);
        page.on('request', (request) => {
          const url = d.pathOf(request);
          asked.push(url.split('?')[0]);
          if (!d.answer?.(request, url)) request.continue().catch(() => {});
        });
        page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
        await page.bringToFront();
        return v;
      };
      try {
        for (const place of all) {
          const v = await open(place);
          const { view, library } = place;
          await onThePage(v, view, library);
          await inTheList(v, view, library);
          await inThePanel(v, view, library);
          await whatChanged(v, view, library, outside);
          await theWayBack(v, view, library);
          await lateAnswers(v, view, library, other);
          await meanwhile(v, view, library, other);
          await looks(v, view, library);
          await v.page.close();
        }
        if (host) {
          const v = await open({ ...all[1], theme: 'light' });
          await looks(v, 'Control UI page, light', all[1].library);
          await v.page.close();
        }
      } finally {
        if (host) await close(host);
      }
      r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
      r.ok(outside.length === 0, `nothing was asked for anywhere else ${outside.join(' ')}`);
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    await close(stranger);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), (error) => {
  console.error(error);
  process.exit(1);
});
