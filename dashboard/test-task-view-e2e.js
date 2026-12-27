'use strict';

/**
 * T-543-29: what the panel of a task shows at first sight, in a real browser at 375, 390 and
 * 1280 pixels, in the dashboard itself and in the Control UI page: the design as one line with
 * at most one more below it, "Needs attention" only with a reason that stands nowhere else, and
 * the tasks one waits for as one line. The page part needs `npm run build:plugin` in the
 * repository root.
 *
 * Run: npx vite build && node test-task-view-e2e.js
 * FLOWBOARD_TEST_SCREENSHOTS=<dir> keeps a picture of every state.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT } = require('./test-support/design-views.js');
const { png } = require('./test-support/images.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('What a task shows at first sight (T-543-29)');
const only = process.argv[2] || '';
const pictures = process.env.FLOWBOARD_TEST_SCREENSHOTS;
const PANEL = '[data-detail-panel]';
const DESIGN = `${PANEL} .design-task`;
const OPEN = '.design-task-open';
const MORE = '.design-task-more';
const MENU = '.design-menu';
const NOTICE = '[data-design-notice]';
const ACTION = `${NOTICE} button`;
const DIALOG = '[role="dialog"]';
const WAITS = '[data-waits-for]';
const ATTENTION = '[data-stuck-indicator]';
const SIZES = [
  ['375', { width: 375, height: 760, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
  ['390', { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
  ['1280', { width: 1280, height: 860, deviceScaleFactor: 2 }],
];

async function step(message, fn) {
  if (only && !message.includes(only)) return;
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const topicText = title => `# ${title}

A goal nobody needs in the panel of a task.

## Behavior

- One.

## Screens

### Overview

- file: [overview](assets/D-001/overview.png)

## Parts

### Topic list

All topics as cards.
${'\nA line.\n'.repeat(40)}
### Old part

Goes away.
`;

/** Projects with a task in every state its design can have, and some that wait. */
async function seed(api, projects, name) {
  const P = `/projects/${name}`;
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  await ok('POST', '/projects', { name });
  const create = async (title, more = {}) => (await ok('POST', `${P}/tasks`, { title, description: 'What there is to do.', ...more })).task.id;
  const take = id => ok('POST', `${P}/tasks/${id}/claim`, { agent: 'builder' });
  const complete = (id, design) => ok('POST', `${P}/tasks/${id}/complete`, { agent: 'builder', ...(design && { design }) });
  const topic = async title => (await ok('POST', `${P}/design`, { title, content: topicText(title) })).id;
  const change = async (id, from, to) => {
    const { content, revision } = await ok('GET', `${P}/design/${id}`);
    return (await ok('PUT', `${P}/design/${id}`, { content: content.replace(from, to), expectedRevision: revision })).version;
  };
  const area = await topic('Design area');
  await ok('POST', `${P}/design/${area}/assets`, { filename: 'overview.png', contentBase64: png({ width: 320, height: 200, color: [200, 40, 40] }).toString('base64') });
  const moving = await topic('Moving target');
  const lost = await topic('Lost topic');
  const t = { area, moving, lost };
  const ref = (id, element) => ({ design: { topic: id, ...(element && { element }) } });
  t.plain = await create('Nothing to say', ref(area));
  t.part = await create('About one part', ref(area, 'topic-list'));
  t.parent = await create('Main task of the area', ref(area));
  t.sub = await create('Below the main task', { parentId: t.parent });
  t.own = await create('With its own topic', { parentId: t.parent, ...ref(moving) });
  t.planned = await create('Planned before the change', ref(moving));
  t.oldPart = await create('About a part that goes', ref(moving, 'old-part'));
  t.held = await create('In progress', ref(moving));
  t.earlier = await create('Finished before the change', ref(moving));
  t.heldPart = await create('In progress, about a part that goes', ref(moving, 'old-part'));
  t.accepted = await create('Will be accepted', ref(area));
  for (const id of [t.held, t.earlier, t.heldPart]) await take(id);
  await complete(t.earlier, { result: 'matches', version: 1, scope: 'task', note: 'Seen.' });
  await change(moving, '### Old part\n\nGoes away.', '### New part\n\nCame.');
  t.matches = await create('Matches', ref(area));
  t.deviates = await create('Deviates', ref(area));
  t.unchecked = await create('Nobody compared it', ref(area));
  t.gone = await create('Without its file', ref(lost));
  t.goneDeviates = await create('Without its file, built differently', ref(lost));
  for (const id of [t.matches, t.deviates, t.unchecked, t.goneDeviates]) await take(id);
  await complete(t.matches, { result: 'matches', version: 1, note: 'Seen.' });
  const shot = await ok('POST', `${P}/design/${area}/assets`, { filename: 'built.png', contentBase64: png({ width: 320, height: 200, color: [40, 200, 40] }).toString('base64') });
  await complete(t.deviates, { result: 'deviates', version: 1, note: 'Another order.', screenshots: [{ path: shot.path, of: `assets/${area}/overview.png`, note: 'The order is another one.' }] });
  await complete(t.unchecked);
  await complete(t.goneDeviates, { result: 'deviates', version: 1, note: 'Not the same.' });
  const file = path.join(projects, name, (await ok('GET', `${P}/design/${lost}`)).file);
  await ok('GET', `${P}/design`);
  fs.rmSync(file);
  t.free = await create('Without a topic');

  // What others wait for.
  t.ready = [];
  for (let i = 1; i <= 7; i++) t.ready.push(await create(`Step ${i} of the work before this one`));
  const wait = async (title, waitingFor, more = {}) => {
    const id = await create(title, { workState: 'waiting', workStateDetails: { waitingFor, ...more }, status: 'open' });
    await ok('POST', `${P}/tasks/${id}/stuck-indicator/retry`, {});
    return id;
  };
  t.seven = await create('Try it out, review all of it and land it', { parentId: t.parent, status: 'open' });
  await take(t.seven);
  await ok('PUT', `${P}/tasks/${t.seven}`, { workState: 'waiting', workStateDetails: { waitingFor: t.ready.join(', ') } });
  await ok('POST', `${P}/tasks/${t.seven}/stuck-indicator/retry`, {});
  t.one = await wait('Waits for one', t.ready[0]);
  t.done = await create('Is done');
  await ok('PUT', `${P}/tasks/${t.done}`, { status: 'done' });
  t.binned = await create('Is in the trash');
  await ok('PUT', `${P}/tasks/${t.binned}`, { trashedAt: '2026-03-01T00:00:00.000Z' });
  t.mixed = await wait('Waits for some that are special', `${t.done}, ${t.binned}, T-999 and plain/T-001`);
  t.words = await wait('Waits for a task and a word', `${t.ready[0]} and a go from the owner`);
  t.person = await wait('Waits for a person', 'Release manager');
  t.long = await wait('Waits for a long story', `${t.ready.slice(0, 3).join(', ')} and then ${'this and that, '.repeat(200)}`);
  t.later = await wait('Waits until later', t.ready[0], { checkAgainAt: '2031-05-01T10:00:00.000Z' });
  t.due = await wait('Waited long enough', t.ready[0], { checkAgainAt: '2026-01-01T10:00:00.000Z' });
  t.blocked = await create('Is blocked', { status: 'open', workState: 'blocked', workStateDetails: { reason: 'The server is down' } });
  await ok('POST', `${P}/tasks/${t.blocked}/stuck-indicator/retry`, {});
  t.routed = await create('Nobody took it', { status: 'open' });
  await ok('POST', `${P}/tasks/${t.routed}/route`, { agent: 'builder' });
  await ok('POST', `${P}/tasks/${t.routed}/stuck-indicator/retry`, {});
  return { name, P, ok, create, take, complete, change, topic, t };
}

function views(d, at) {
  const { page } = d;
  const v = {
    ...d,
    task: async (id) => {
      await page.evaluate(name => window.openTaskDetail(name), id);
      await page.waitForFunction((selector, name) => {
        const panel = document.querySelector(selector);
        return panel?.textContent.includes(name) && !panel.textContent.includes('Loading...') && !panel.getAnimations().length;
      }, WAIT, PANEL, id);
    },
    // The topic was read, so what there is to say is there.
    line: async (id) => {
      await v.task(id);
      await page.waitForFunction(selector => document.querySelector(selector) && !document.querySelector(selector).textContent.includes('Loading'), WAIT, `${DESIGN} ${OPEN}`);
      await d.frames();
    },
    says: () => page.evaluate((selector, notice) => {
      const text = node => node?.textContent.replace(/\s+/g, ' ').trim();
      return { line: text(document.querySelector(`${selector} .design-task-name`)), more: text(document.querySelector(`${notice} [role="status"]`)) ?? null, action: text(document.querySelector(`${notice} button`)) ?? null, below: document.querySelectorAll(notice).length };
    }, DESIGN, NOTICE),
    // As it is met there: with a finger, or with the mouse.
    press: async (selector, down = null) => {
      const at = await page.$eval(selector, (node, y) => { const { left, top, width, height } = node.getBoundingClientRect(); return [left + width / 2, top + (y ?? height / 2)]; }, down);
      if (page.viewport().hasTouch) await page.touchscreen.tap(...at);
      else await page.mouse.click(...at);
    },
    menu: async () => {
      await page.click(MORE);
      await page.waitForFunction(selector => document.querySelector(selector) && !document.querySelector(selector).parentElement.getAnimations().length, WAIT, MENU); // it fades in
      return d.text(MENU);
    },
    noMenu: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, MENU),
    noDialog: () => page.waitForFunction(() => !document.querySelector('[role="dialog"]'), WAIT),
    picture: async (name) => {
      if (!pictures) return;
      fs.mkdirSync(pictures, { recursive: true });
      await new Promise(done => setTimeout(done, 300)); // until nothing moves
      await page.screenshot({ path: path.join(pictures, `${name}-${at.replace(/\W+/g, '-')}.png`) });
    },
    // Where a finger or the mouse meets it: its height, without what lies over it.
    reach: selector => page.$eval(selector, (node) => {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      let count = 0;
      for (let y = Math.floor(box.top) - 20; y < box.bottom + 20; y++) if (node.contains(document.elementFromPoint(x, y + 0.5))) count += 1;
      return count;
    }),
  };
  return v;
}

async function theLine(v, at, { name, t }) {
  const { page } = v;
  const states = {
    plain: ['Design area', null, null],
    part: ['Design area / Topic list', null, null],
    sub: ['Design area', null, null],
    planned: ['Moving target', null, null], // nobody has begun: it gets the newest version
    held: ['Moving target', 'Design changed since start', 'See changes'],
    earlier: ['Moving target', 'Design changed since start', 'See changes'],
    matches: ['Design area', 'Matches the design', null],
    deviates: ['Design area', 'Built differently', 'Compare'],
    unchecked: ['Design area', 'Not checked against the design', null],
    gone: ['Lost topic', 'Design file is missing', 'Last version'],
    goneDeviates: ['Lost topic', 'Design file is missing', 'Last version'], // the most urgent, and only that
    oldPart: ['Moving target', '“old-part” is no longer in the design', null],
    heldPart: ['Moving target', 'Design changed since start', 'See changes'],
  };
  for (const [state, [line, more, action]] of Object.entries(states)) {
    await step(`${at}: the design is one line, ${more ? `and one more: "${more}"` : 'and nothing more'} (${state})`, async () => {
      await v.open({ project: name });
      await v.line(t[state]);
      if (more) await v.has(NOTICE, more);
      if (line.startsWith('Lost')) await v.has(OPEN, 'Lost topic');
      assert.deepEqual(await v.says(), { line, more, action, below: more ? 1 : 0 });
      assert.doesNotMatch(await v.text(DESIGN), /goal|[Vv]ersion \d|parent task|Change topic/);
      const height = await page.$eval(DESIGN, node => Math.round(node.getBoundingClientRect().height - parseFloat(getComputedStyle(node).paddingTop)));
      assert.ok(Math.abs(height - (more ? 73 : 51)) <= 1, `it is ${height} pixels high`);
      await v.fits(DESIGN);
      await v.picture(`design-${state}`);
    });
  }
  await step(`${at}: line, menu and action can be met with a finger, and all of it can be read`, async () => {
    for (const state of ['plain', 'held', 'deviates', 'gone']) {
      await v.line(t[state]);
      for (const selector of [OPEN, MORE, ...(states[state][2] ? [ACTION] : [])]) {
        const height = await v.reach(selector);
        assert.ok(height >= 40, `${state}: ${selector} can be met on ${height} pixels`);
      }
      assert.deepEqual((await contrasts(page, DESIGN)).filter(([ratio]) => ratio < 4.5), [], state);
    }
  });
  await step(`${at}: the line opens the topic, at the part the task is about`, async () => {
    await v.line(t.part);
    await page.click(OPEN);
    await v.at('topic-list');
    await v.noPanel();
    await v.addressIs({ project: name, topic: t.area, element: 'topic-list' });
    await v.back();
    await v.line(t.oldPart);
    await page.click(OPEN);
    await v.title('Moving target');
    await v.addressIs({ project: name, topic: t.moving });
    await v.back();
  });
  await step(`${at}: "See changes" shows them, "Last version" the text that was kept`, async () => {
    await v.line(t.held);
    await page.click(ACTION);
    await v.has(DIALOG, 'Version 1 → version 2, the current one');
    await page.keyboard.press('Escape');
    await v.noDialog();
    assert.ok(await page.$(DESIGN), 'the panel stays');
    await v.line(t.gone);
    await page.click(ACTION);
    await v.title('Lost topic');
    await v.has('.design-topic', 'A goal nobody needs');
    await v.open({ project: name });
    await v.line(t.goneDeviates);
    await page.click(OPEN);
    await v.has('.is-deviation', 'Not the same.');
    await v.open({ project: name });
  });
}

async function theMenu(v, at, { name, t }) {
  const { page } = v;
  await step(`${at}: the menu has "Change topic", where the topic comes from, and what the line leaves out`, async () => {
    await v.open({ project: name });
    const said = {
      sub: `This topic comes from the parent task ${t.parent}.`,
      own: `Chosen for this task itself. Its parent ${t.parent} has ${t.area}.`,
      planned: 'Planned for version 1, now version 2.',
      held: 'Held at version 1, now version 2.',
      deviates: 'Reported by builder, ',
      matches: 'The result matches version 1.',
      gone: 'The file of this topic was deleted or renamed. FlowBoard kept the text of its versions.',
    };
    for (const [state, text] of Object.entries(said)) {
      await v.line(t[state]);
      const all = await v.menu();
      assert.ok(all.includes(text), `${state}: ${all}`);
      assert.match(all, /^Change topic/);
      assert.ok(await v.reach(`${MENU} button`) >= 40);
      await v.fits(MENU);
      assert.deepEqual((await contrasts(page, MENU)).filter(([ratio]) => ratio < 4.5), [], state);
      await v.picture(`menu-${state}`);
      await page.keyboard.press('Escape');
      await v.noMenu();
      assert.ok(await page.$(DESIGN), 'Escape closes only the menu');
    }
    await v.line(t.sub);
    await v.menu();
    await v.click(`${MENU} button`, 'Change topic');
    await v.has(DIALOG, `Topic of ${t.sub}`);
    await v.noMenu();
    await page.keyboard.press('Escape');
    await v.noDialog();
    assert.ok(await page.$(DESIGN));
  });
  await step(`${at}: line, menu and action work with the keyboard and have names`, async () => {
    await v.open({ project: name });
    await v.line(t.deviates);
    await page.focus(OPEN);
    const focused = () => page.evaluate(() => (document.activeElement.getAttribute('aria-label') || document.activeElement.textContent).replace(/\s+/g, ' ').trim());
    assert.equal(await focused(), 'DesignDesign area');
    // As a screen reader says it.
    const names = async () => {
      const all = [];
      const walk = (node) => { all.push(node.name); (node.children || []).forEach(walk); };
      walk(await page.accessibility.snapshot());
      return all;
    };
    const spoken = await names();
    for (const wanted of ['DESIGN Design area', 'More about the design', 'Compare']) assert.ok(spoken.includes(wanted), `"${wanted}" is not among ${spoken.filter(name => /esign|ompare/.test(name)).join(' | ')}`);
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'More about the design');
    await page.keyboard.press('Enter');
    await page.waitForFunction(selector => document.activeElement.closest(selector), WAIT, MENU);
    assert.equal(await focused(), 'Change topic');
    assert.match(await page.evaluate(() => document.getElementById(document.activeElement.getAttribute('aria-describedby'))?.textContent || (document.activeElement.getRootNode().getElementById?.(document.activeElement.getAttribute('aria-describedby'))?.textContent)), /Reported by builder/);
    await page.keyboard.press('Escape');
    await v.noMenu();
    assert.equal(await focused(), 'More about the design');
    await page.keyboard.press('Enter');
    await page.waitForSelector(MENU, WAIT);
    await page.keyboard.press('Tab');
    await v.noMenu();
    assert.equal(await focused(), 'More about the design');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'Compare');
    await page.keyboard.press('Enter');
    await page.waitForSelector(DIALOG, WAIT);
    await page.keyboard.press('Escape');
    await v.noDialog();
    assert.equal(await focused(), 'Compare');
  });
  await step(`${at}: a task in the trash keeps its line, without "Change topic"`, async () => {
    const { ok, P, create } = v.library;
    const id = await create('Thrown away', { design: { topic: t.area } });
    await ok('PUT', `${P}/tasks/${id}`, { trashedAt: '2026-03-01T00:00:00.000Z' });
    await v.open({ project: name });
    await v.line(id);
    assert.doesNotMatch(await v.menu(), /Change topic/);
    await page.keyboard.press('Escape');
    await v.noMenu();
    await ok('DELETE', `${P}/tasks/${id}`);
  });
}

async function theRest(v, at, { name, P, ok, create, t }) {
  const { page } = v;
  await step(`${at}: a lost part and the changes are in the menu where the line says something else, or nothing`, async () => {
    await v.open({ project: name });
    await v.line(t.heldPart);
    const held = await v.menu();
    assert.ok(held.includes('The part “old-part” is not in version 2, the current one.'), held);
    assert.doesNotMatch(held, /See changes/, 'that is beside the line already');
    await page.keyboard.press('Escape');
    await v.noMenu();
    await v.line(t.oldPart);
    assert.doesNotMatch(await v.menu(), /The part/, 'the line says so already');
    await page.keyboard.press('Escape');
    await v.noMenu();
    await v.line(t.planned);
    assert.match(await v.menu(), /^Change topic\s*See changes/);
    assert.ok(await v.reach(`${MENU} button:nth-of-type(2)`) >= 40);
    await v.fits(MENU);
    await v.click(`${MENU} button`, 'See changes');
    await v.has(DIALOG, 'Version 1 → version 2, the current one');
    await v.noMenu();
    await page.keyboard.press('Escape');
    await v.noDialog();
    assert.ok(await page.$(DESIGN), 'the panel stays');
    await v.line(t.plain);
    assert.doesNotMatch(await v.menu(), /See changes/, 'there are none');
    await page.keyboard.press('Escape');
    await v.noMenu();
  });
  await step(`${at}: a topic that is taken away while the menu is open leaves nothing open, and Escape closes the panel`, async () => {
    const id = await create('Loses its topic', { design: { topic: t.area } });
    await v.open({ project: name });
    await v.line(id);
    await v.menu();
    await ok('PUT', `${P}/tasks/${id}`, { design: null });
    await page.waitForSelector('[data-task-design="none"]', WAIT);
    await v.noMenu();
    await page.keyboard.press('Escape');
    await page.waitForFunction(selector => !document.querySelector(selector), { ...WAIT, timeout: 5000 }, PANEL);
    await ok('PUT', `${P}/tasks/${id}`, { design: { topic: t.area } });
    await v.line(id);
    assert.equal(await page.$(MENU), null, 'it does not come back by itself');
    await ok('DELETE', `${P}/tasks/${id}`);
  });
}

async function theDeviation(v, at, { name, t, ok, P, create, take, complete, topic }) {
  const { page } = v;
  await step(`${at}: "Compare" shows design and result, and the deviation is answered right there`, async () => {
    await v.open({ project: name });
    await v.line(t.deviates);
    await page.click(ACTION);
    await v.has(DIALOG, 'built something different');
    await page.waitForSelector(`${DIALOG} [data-screenshot]`, WAIT);
    await v.has(DIALOG, 'The order is another one.');
    await v.picture('compare');
    await page.keyboard.press('Escape');
    await v.noDialog();
    // Another one, which can be used up.
    const id = await create('Another deviation', { design: { topic: await topic(`Used up, ${at}`) } });
    await take(id);
    await complete(id, { result: 'deviates', version: 1, note: 'Bigger.' });
    await v.look();
    await v.line(id);
    await page.click(ACTION);
    await v.click(`${DIALOG} button`, 'Keep design, reopen task');
    await page.waitForFunction(selector => document.activeElement?.matches(`${selector} textarea`), WAIT, DIALOG);
    await page.keyboard.type('As it was agreed');
    await v.click(`${DIALOG} button[type="submit"]`);
    await v.noDialog();
    await page.waitForFunction(selector => !document.querySelector(selector), WAIT, NOTICE);
    assert.ok(await page.$(DESIGN), 'the task is still open');
    assert.equal((await ok('GET', `${P}/tasks/${id}`)).task.status, 'in-progress');
    // Accepted: a new version of the topic, and nothing to do for this task.
    await take(id);
    await complete(id, { result: 'deviates', version: 1, note: 'Still bigger.' });
    await v.look();
    await v.has(NOTICE, 'Built differently');
    await page.click(ACTION);
    await v.click(`${DIALOG} button`, 'Update design');
    await v.noDialog();
    await v.has(NOTICE, 'Built differently, already decided');
    assert.equal(await page.$(ACTION), null);
    await ok('DELETE', `${P}/tasks/${id}`);
  });
  const onTheLine = () => page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, `${DESIGN} ${OPEN}`);
  await step(`${at}: after an answer the line says so without a look for changes, and the keyboard goes on there (T-543-26)`, async () => {
    const id = await create('Decided from here', { design: { topic: await topic(`Decided, ${at}`) } });
    await take(id);
    await complete(id, { result: 'deviates', version: 1, note: 'Bigger.' });
    await v.open({ project: name });
    await v.line(id);
    await v.press(ACTION);
    await v.has(`${DIALOG} button`, 'Update design');
    v.answer = request => v.isSnapshot(request); // from now on nobody hears of changes
    await v.click(`${DIALOG} button`, 'Update design');
    await v.noDialog();
    await v.has(NOTICE, 'Built differently, already decided');
    await onTheLine();
    v.answer = null;
    await v.line(t.deviates);
    await v.press(ACTION);
    await v.has(DIALOG, 'built something different');
    await page.keyboard.press('Escape');
    await v.noDialog();
    await v.frames();
    assert.equal(await page.evaluate(selector => document.activeElement?.matches(selector), OPEN), false, 'nothing was answered');
    await ok('DELETE', `${P}/tasks/${id}`);
  });
  await step(`${at}: a deviation that was just reported is not called decided before the topic was read again (T-543-26)`, async () => {
    const own = await topic(`Reported, ${at}`);
    const id = await create('Reports while somebody looks', { design: { topic: own } });
    await take(id);
    await v.open({ project: name });
    await v.known(name);
    await v.line(id);
    assert.equal((await v.says()).more, null);
    const held = v.hold(`/design/${own}`);
    await complete(id, { result: 'deviates', version: 1, note: 'Bigger.' });
    await page.evaluate(() => window.show(true));
    const release = await held;
    await v.has(NOTICE, 'Built differently');
    await v.frames();
    assert.deepEqual([(await v.says()).more, (await v.says()).action], ['Built differently', 'Compare']);
    release();
    await v.frames();
    await v.press(ACTION);
    await v.has(DIALOG, 'built something different');
    await page.keyboard.press('Escape');
    await v.noDialog();
    await ok('DELETE', `${P}/tasks/${id}`);
  });
}

async function whatCannotBeRead(v, at, { name, t, ok, P }) {
  const { page } = v;
  await step(`${at}: a topic that cannot be read says so in the same place, with a way to try again`, async () => {
    await v.open({ project: name });
    let failing = true;
    v.answer = (request, url) => failing && url.endsWith(`/design/${t.area}`) && v.reply(request, 500, { error: 'Not now' });
    await v.line(t.deviates);
    await v.has(NOTICE, 'Design cannot be loaded');
    assert.deepEqual(await v.says(), { line: t.area, more: 'Design cannot be loaded', action: 'Try again', below: 1 });
    assert.match(await v.menu(), /The topic cannot be shown: Not now/);
    await v.picture('design-failed');
    await page.keyboard.press('Escape');
    await v.noMenu();
    failing = false;
    await page.click(ACTION);
    await v.has(NOTICE, 'Built differently');
    v.answer = null;
  });
  await step(`${at}: while the topic loads nothing is claimed, and a part that cannot be checked is not called gone`, async () => {
    await v.open({ project: name });
    const held = v.hold(`/design/${t.area}`);
    await v.task(t.matches);
    const release = await held;
    await v.has(OPEN, 'Loading…');
    assert.equal(await page.$(NOTICE), null);
    release();
    await v.has(NOTICE, 'Matches the design');
    const body = await ok('GET', `${P}/design/${t.moving}`);
    await v.open({ project: name });
    v.answer = (request, url) => url.endsWith(`/design/${t.moving}`) && v.reply(request, 200, { ...body, version: null, versionAt: null, interpreted: false, elements: [] });
    await v.line(t.oldPart);
    assert.deepEqual(await v.says(), { line: 'Moving target', more: null, action: null, below: 0 });
    const said = await v.menu();
    assert.match(said, /The current version is not known at the moment\./);
    assert.match(said, /Whether the part “old-part” is in this text cannot be checked/);
    v.answer = null;
  });
}

async function attention(v, at, { name, t }) {
  const { page } = v;
  await step(`${at}: "Needs attention" is there only with a reason that does not stand above it`, async () => {
    await v.open({ project: name });
    for (const state of ['seven', 'one', 'person', 'words', 'blocked', 'later']) {
      await v.task(t[state]);
      assert.ok(await page.evaluate(id => window.appState.tasks.find(task => task.id === id).stuckIndicator?.active, t[state]), `${state}: the server says something`);
      assert.equal(await page.$(ATTENTION), null, state);
    }
    assert.match(await v.text('[data-check-again]'), /^Check again at .*2031/);
    await v.task(t.blocked);
    await v.has(PANEL, 'The server is down');
    await v.task(t.due);
    await v.has(ATTENTION, 'Needs attention');
    await v.task(t.routed);
    await v.has(ATTENTION, 'never claimed');
    await v.picture('attention');
  });
}

async function waiting(v, at, { name, t }) {
  const { page } = v;
  const rows = () => page.$$eval('[data-waits-for-task]', nodes => nodes.map(node => [...node.firstElementChild.children].slice(1).map(part => part.textContent)));
  const toggle = `${WAITS} > button`;
  await step(`${at}: what a task waits for is one line, and unfolds with names and status`, async () => {
    await v.open({ project: name });
    await v.task(t.seven);
    assert.equal(await v.text(WAITS), 'Waits for 7 tasks');
    assert.doesNotMatch(await v.text(PANEL), new RegExp(t.ready[1]));
    await v.picture('waits-closed');
    assert.ok(await v.reach(toggle) >= 40);
    assert.equal(await page.$eval(toggle, node => node.getAttribute('aria-expanded')), 'false');
    await page.focus(toggle);
    await page.keyboard.press('Enter');
    assert.deepEqual(await rows(), t.ready.map((id, i) => [id, `Step ${i + 1} of the work before this one`, 'Backlog']));
    assert.equal(await page.$eval(toggle, node => node.getAttribute('aria-expanded')), 'true');
    await v.fits(WAITS);
    assert.ok(await v.reach('[data-waits-for-task] button') >= 40);
    await v.picture('waits-open');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await v.panel('Step 1 of the work before this one');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, PANEL);
  });
  await step(`${at}: one task, finished ones, ones that are gone and ones of another project are told as they are`, async () => {
    await v.task(t.one);
    assert.equal(await v.text(WAITS), 'Waits for 1 task');
    await v.task(t.mixed);
    assert.equal(await v.text(WAITS), 'Waits for 4 tasks, 1 done');
    await page.click(toggle);
    assert.deepEqual(await rows(), [[t.done, 'Is done', 'Done'], [t.binned, 'Is in the trash', 'In the trash'], ['T-999', '', 'Not found in this project'], ['T-001', '', 'In project plain']]);
    assert.equal((await page.$$('[data-waits-for-task] button')).length, 2, 'nothing to open where nothing is known');
    await v.fits(WAITS);
    await v.picture('waits-special');
  });
  await step(`${at}: more words than task numbers stay as they were written`, async () => {
    await v.task(t.words);
    assert.equal(await v.text(WAITS), `Waits for: ${t.ready[0]} and a go from the owner`);
    await v.task(t.person);
    await v.has(PANEL, 'Release manager');
    assert.equal(await page.$(WAITS), null);
  });
}

async function waitingMore(v, at, { name, t }) {
  const { page } = v;
  const toggle = `${WAITS} > button`;
  await step(`${at}: a very long text unfolds to a part of the panel, and all of it can be scrolled to (T-543-26)`, async () => {
    await v.open({ project: name });
    await v.task(t.long);
    await v.press(toggle);
    await page.waitForSelector('[data-waits-for-task]', WAIT);
    const [height, all, panel] = await page.$eval(WAITS, (node, selector) => [node.clientHeight, node.scrollHeight, document.querySelector(selector).clientHeight], PANEL);
    assert.ok(height <= panel * 0.45 && all > height, `${height} of ${all} pixels, in a panel of ${panel}`);
    await v.fits(WAITS);
    await v.picture('waits-long');
    await page.$eval(WAITS, (node) => { node.scrollTop = node.scrollHeight; });
    await v.frames();
    assert.ok(await v.reach('[data-waits-for-task]:last-child button') >= 40);
    // It can be folded from every line of the text, here from the first one.
    await page.$eval(WAITS, (node) => { node.scrollTop = 0; });
    await v.press(toggle, 12);
    await page.waitForFunction(() => !document.querySelector('[data-waits-for-task]'), WAIT);
  });
  await step(`${at}: a task it waits for does not open while there is text that is not saved (T-543-26)`, async () => {
    await v.open({ project: name });
    await v.task(t.one);
    await v.press(toggle);
    await page.waitForSelector('[data-waits-for-task] button', WAIT);
    const editor = `${PANEL} textarea[placeholder="Describe what this task is about"]`;
    await v.click(`${PANEL} [title="Click to edit"]`, 'What there is to do.');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, editor);
    await page.keyboard.type('Not saved yet. ');
    const row = async () => {
      await page.$eval('[data-waits-for-task] button', node => node.scrollIntoView({ block: 'nearest' }));
      await v.frames();
      await v.press('[data-waits-for-task] button');
    };
    await row();
    await v.toast(`${t.one} stays open: it has text that is not saved.`);
    await v.frames();
    assert.ok((await v.text(PANEL)).includes('Waits for one'));
    assert.ok((await page.$eval(editor, node => node.value)).includes('Not saved yet.'), 'the text is still there');
    await v.toastsGone();
    await v.click(`${PANEL} button`, 'Cancel');
    await row();
    await v.panel('Step 1 of the work before this one');
  });
}

/** Everything that opens a Popover: another press on it closes it (T-543-26). */
async function popovers(v, at, { name, t }) {
  const { page } = v;
  const POPOVER = '.animate-pop-in';
  const there = wanted => page.waitForFunction((selector, count) => {
    const all = [...document.querySelectorAll(selector)];
    return all.length === count && all.every(node => !node.getAnimations().length);
  }, WAIT, POPOVER, wanted);
  const twice = async (opener, before = () => {}) => {
    for (const round of [1, 2]) {
      await before();
      await v.press(opener);
      await there(1).catch((error) => { throw new Error(`${opener} opens nothing, round ${round}: ${error.message}`); });
      await v.press(opener);
      await v.frames();
      assert.equal((await page.$$(POPOVER)).length, 0, `${opener}: closed, round ${round}`);
    }
  };
  await step(`${at}: a second press on what opened a popover closes it, in the panel, with finger, mouse and keyboard (T-543-26)`, async () => {
    await v.open({ project: name });
    await v.line(t.held);
    const openers = [MORE, `${PANEL} [aria-label="Change status"]`, `${PANEL} button.lowercase`, '[data-work-state-trigger]', `${PANEL} [aria-label="Route to agent"]`];
    for (const opener of openers) {
      await twice(opener);
      assert.ok(await page.$(PANEL), 'the panel stays');
    }
    // Another opener closes it and opens its own.
    await v.press(openers[1]);
    await there(1);
    await v.press(openers[2]);
    await page.waitForFunction(selector => [...document.querySelectorAll(selector)].map(node => node.textContent).join() === 'lowmediumhigh', WAIT, POPOVER);
    await v.press(openers[2]);
    await there(0);
    await page.focus(MORE);
    await page.keyboard.press('Enter');
    await there(1);
    assert.equal(await page.$eval(MORE, node => [node.getAttribute('aria-expanded'), node.hasAttribute('aria-haspopup')].join()), 'true,false', 'it is a group, no menu');
    await page.focus(MORE);
    await page.keyboard.press('Enter');
    await there(0);
    assert.equal(await page.$eval(MORE, node => node.getAttribute('aria-expanded')), 'false');
  });
  await step(`${at}: the same on the board and in the list of projects, and nothing opens behind it (T-543-26)`, async () => {
    await v.open({ project: name });
    await v.tab('tasks');
    const inSight = selector => page.waitForFunction((target) => {
      const node = [...document.querySelectorAll(target)].find(one => one.getClientRects().length);
      node?.scrollIntoView({ block: 'center', inline: 'center' });
      node?.setAttribute('data-press', '');
      return Boolean(node);
    }, WAIT, selector);
    await page.waitForFunction(() => {
      if (document.querySelector('.subtask-card')) return true;
      document.querySelector('.subtask-progress')?.click(); // whether it is folded is remembered
      return false;
    }, WAIT);
    const clear = () => page.evaluate(() => document.querySelectorAll('[data-press]').forEach(node => node.removeAttribute('data-press')));
    for (const opener of ['.priority-pill-wrap button', '.subtask-card .status-dot-wrap']) {
      await clear();
      await inSight(opener);
      await v.frames();
      await twice('[data-press]');
      assert.equal(await page.$(PANEL), null, `${opener}: no task opens`);
    }
    const project = await page.evaluate(() => window.appState.viewedProject);
    if (await page.$eval('.sidebar', node => node.getBoundingClientRect().right <= 0 || getComputedStyle(node).opacity === '0')) await page.click('[title="Toggle sidebar"], [title="Toggle project list"]');
    await page.waitForFunction(() => !document.querySelector('.sidebar').getAnimations().length, WAIT);
    for (const opener of ['.sidebar-new', `[data-project="${name}"] .row-kebab`]) {
      await clear();
      await inSight(opener);
      await v.frames();
      await twice('[data-press]');
      assert.equal(await page.evaluate(() => window.appState.viewedProject), project);
    }
  });
}

async function nothingElse(v, at, { name, t }) {
  const { page } = v;
  await step(`${at}: a task without a topic, and a project without topics, look as before`, async () => {
    await v.open({ project: name });
    await v.known(name);
    await v.task(t.free);
    await v.has(DESIGN, 'No topic.');
    assert.equal((await v.text(DESIGN)).replace(/\s+/g, ' '), 'DesignChoose a topicNo topic.');
    await v.picture('design-none');
    await v.open({ project: 'plain' });
    await v.known('plain');
    await v.task('T-001');
    await v.frames();
    assert.equal(await page.$(DESIGN), null);
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-task-view-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      assert.equal((await api('POST', '/projects', { name: 'plain' })).status, 201);
      await api('POST', '/projects/plain/tasks', { title: 'Plain task', description: 'x' });
      const all = [{ view: 'dashboard', base, prefix: '', library: await seed(api, projects, 'library') }];
      const dir = bundleDir(r);
      const host = dir ? await pageHost(dir, base) : null;
      if (host) all.push({ view: 'Control UI page', base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', library: await seed(api, projects, 'archive-2') });
      try {
        for (const { view, base: from, prefix, library } of all) {
          for (const [width, size] of SIZES) {
            const at = `${view}, ${width}`;
            const page = await first.browser().newPage();
            await page.setViewport(size);
            await instrument(page);
            const d = driver(page, { base: from, prefix, asked: [] });
            const v = views(d, at);
            v.library = library;
            v.known = name => page.waitForFunction(wanted => window.appState.designStamp?.project === wanted, WAIT, name);
            Object.defineProperty(v, 'answer', { get: () => d.answer, set: (value) => { d.answer = value; } });
            await page.setRequestInterception(true);
            page.on('request', (request) => { if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {}); });
            page.on('pageerror', error => errors.push(`${at}: ${error.message}`));
            await page.bringToFront();
            for (const part of [theLine, theMenu, theRest, theDeviation, whatCannotBeRead, attention, waiting, waitingMore, popovers, nothingElse]) await part(v, at, library);
            await page.close();
          }
        }
      } finally {
        if (host) await close(host);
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
