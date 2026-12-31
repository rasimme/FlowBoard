'use strict';

/**
 * T-577-2: the view beside a chat and the sign above it, in the built plugin and a real browser,
 * with a stand-in for the Control UI and a FlowBoard of its own: the situations of D-005, every
 * answer, what one tap saves and when, changes while somebody types, other conversations, and
 * widths from 320 to 900 pixels, on a phone, in a light and a dark theme and in one of its own.
 * Needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-native-conversation-e2e.js [part of a name]
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, WAIT } = require('./test-support/design-views.js');
const { png } = require('./test-support/images.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { AGENT, QUESTIONS, TEXT, talk, workshop } = require('./test-support/workshop.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('The view beside a chat (T-577-2)');
const only = process.argv[2] || '';
async function step(message, fn) {
  if (only && !message.includes(only)) return;
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const SIGN = '.fbc-sign';
const FRONT = '[data-fb-front]';
const DIALOG = '.fb-native-overlay [role="dialog"]';
const FIELD = `${DIALOG} textarea`;
const ASSUMED = '\n## Assumptions\n\n- 2026-03-10, planner: A member can have several loans.\n';
const LONG = 'Whoever looks for a tool in the club house reads this on a small screen. '.repeat(40);

function driver(page, base) {
  // "Waiting failed" alone does not say for what.
  for (const name of ['waitForFunction', 'waitForSelector']) {
    const wait = page[name].bind(page);
    page[name] = (what, options, ...args) => wait(what, options, ...args).catch((error) => { throw new Error(`${error.message}, waiting for ${String(what).replace(/\s+/g, ' ').slice(0, 160)} ${JSON.stringify(args)}`, { cause: error }); });
  }
  const d = {
    page, asked: [], hold: null,
    open: async (session, { side = true, agent = AGENT, ...options } = {}) => {
      await page.goto('about:blank');
      const search = new URLSearchParams({ ...(agent && { agent }), ...(session && { session }), ...options });
      await page.goto(`${base}/beside?${search}`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => sessionStorage.removeItem('flowboard:drafts'));
      await page.waitForSelector('body[data-ready]', WAIT);
      if (side) await page.evaluate(() => window.hostBeside.open());
    },
    front: kind => page.waitForSelector(`[data-fb-front="${kind}"]`, WAIT).catch(async () => assert.equal(await page.$eval(FRONT, node => node.dataset.fbFront).catch(() => 'nothing'), kind)),
    steady: () => page.waitForSelector('.fbc[data-steady]', WAIT),
    has: (text, selector = FRONT) => page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)].some(node => node.textContent.includes(wanted)), WAIT, selector, text)
      .catch(async () => assert.fail(`“${text}” is not in: ${await page.$$eval(selector, nodes => nodes.map(node => node.textContent).join(' | ').slice(0, 600))}`)),
    text: (selector = FRONT) => page.$eval(selector, node => node.textContent),
    /** Presses a button of the view, or of a dialog, as somebody with a mouse. */
    press: async (text, selector = `${FRONT} button`) => {
      await page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)].some(node => node.textContent.includes(wanted) || node.getAttribute('aria-label')?.includes(wanted)), WAIT, selector, text);
      if (!selector.startsWith(DIALOG)) await d.steady();
      const handle = await page.evaluateHandle((target, wanted) => [...document.querySelectorAll(target)].find(node => node.textContent.includes(wanted) || node.getAttribute('aria-label')?.includes(wanted)), selector, text);
      await handle.asElement().click();
    },
    inDialog: text => d.press(text, `${DIALOG} button`),
    noDialog: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG),
    sign: text => page.waitForFunction((selector, wanted) => (document.querySelector(selector)?.textContent ?? null) === wanted, WAIT, SIGN, text).catch(async () => assert.equal(await page.evaluate(selector => document.querySelector(selector)?.textContent ?? null, SIGN), text)),
    /** The plugin says that the board of this project is another one now. */
    tell: project => page.evaluate(name => window.hostBeside.tell('tasks-changed', { project: name }), project),
    host: fn => page.evaluate(fn),
    count: async () => (await page.evaluate(() => window.hostBeside.asked.length)),
    frames: () => page.evaluate(async () => { for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame); }),
    width: async (px) => { await page.evaluate((wide) => { document.getElementById('side').style.width = `${wide}px`; }, px); await d.frames(); },
    /** Nothing of the view is wider than its place, or lies outside of it. */
    fits: async () => assert.deepEqual(await page.evaluate(() => {
      const root = document.querySelector('.fbc');
      const place = root.getBoundingClientRect();
      const screen = root.querySelector('.fbc-screen');
      return [screen.scrollWidth > screen.clientWidth, [...root.querySelectorAll('*')].filter((node) => { const box = node.getBoundingClientRect(); return box.width && !node.closest('.ds-paper, .sr-only') && (box.right > place.right + 1 || box.left < place.left - 1); }).map(node => node.className || node.tagName).slice(0, 4)];
    }), [false, []]),
    writes: () => page.evaluate(() => window.hostBeside.asked.filter(([method]) => method !== 'GET').map(([method, path]) => `${method} ${path}`)),
  };
  return d;
}

async function run({ api, page, restart }, base) {
  const w = workshop(api);
  const d = driver(page, base);
  // Another topic text in each project; the answers are looked up on the server.
  const asks = (name, more = QUESTIONS) => w.project(name, { text: TEXT + more });

  await step('a question: image, text, answers with what follows, the recommended one marked, and “1 of 2”', async () => {
    const p = await asks('asks');
    await d.open(p.session);
    await d.front('question');
    await d.has('Question for you · 1 of 2', '.fbc-status');
    assert.equal(await d.text('h3'), 'How does somebody see that a tool is a replacement?');
    await page.waitForSelector('.fbc-picture img', WAIT);
    await d.steady();
    assert.deepEqual(await page.$$eval('.fbc-choice', nodes => nodes.map(node => [node.className.includes('is-best'), node.querySelector('strong').textContent, node.querySelector('span').textContent])), [
      [true, 'Small sign “Replacement” on the tool', 'It stays in sight under “Found” as well. Recommended'],
      [false, 'Only after a tap', 'The shelf stays as calm as it is.'],
    ]);
    assert.ok((await d.text()).includes('Changed today') || (await d.text()).includes('New today'));
    await d.fits();
  });
  await step('paging goes both ways around, says where one is, and stays there when something changes', async () => {
    const p = await asks('pages');
    await d.open(p.session);
    await d.front('question');
    await d.press('show the next one');
    await d.has('· 2 of 2', '.fbc-status');
    assert.equal(await d.text('h3'), 'Who may extend a loan?');
    await d.has('2 of 2: Who may extend a loan?', '.sr-only');
    await d.press('Show the one before');
    await d.has('· 1 of 2', '.fbc-status');
    await d.press('Show the one before');
    await d.has('· 2 of 2', '.fbc-status');
    await p.write(text => text.replace('### Who may', '### Is there a fee?\n\nFor late loans.\n\n### Who may'));
    await d.tell('pages');
    await d.has('· 3 of 3', '.fbc-status');
    assert.equal(await d.text('h3'), 'Who may extend a loan?');
    assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest('.fbc-pager'))), 'the focus is still on the pager');
    // Another tab of the panel, and back.
    await d.host(() => { window.hostBeside.close(); window.hostBeside.open(); });
    await d.has('· 3 of 3', '.fbc-status');
  });
  await step('one tap saves an answer that was in sight with its text, says what was saved, and goes on', async () => {
    const p = await asks('answers');
    await d.open(p.session);
    await d.front('question');
    await d.press('Only after a tap');
    await d.front('saved');
    await d.has('Your decision in “Tool lending”: “Only after a tap: the shelf stays as calm as it is.”');
    assert.ok(await page.evaluate(() => document.activeElement.getAttribute('role') === 'status'), 'the focus is on what was said');
    assert.match((await p.topic()).content, /Only after a tap: the shelf stays as calm as it is\./);
    assert.deepEqual((await p.topic()).openQuestions.map(({ text }) => text), ['Who may extend a loan?']);
    await d.sign('FlowBoard · 1 waiting');
    await d.press('Next');
    await d.front('question');
    assert.equal(await d.text('h3'), 'Who may extend a loan?');
    await page.waitForFunction(() => document.activeElement?.tagName === 'H3', WAIT);
  });
  await step('an answer whose text or consequence was not in sight leads to the dialog, and nothing is saved', async () => {
    const p = await asks('unseen', `\n## Open questions\n\n### Should the old list go?\n\n${LONG}\n\n- Yes: the list gets shorter.\n- No: all stays as it is.\n\nRecommended: Yes\n`);
    await d.open(p.session);
    await d.front('question');
    await d.steady();
    await d.frames();
    assert.deepEqual(await page.$$eval('.fbc-choice strong', nodes => nodes.map(node => node.textContent)), ['Yes…', 'No…']);
    await page.evaluate(() => [...document.querySelectorAll('.fbc-choice')][1].click());
    await d.has('Should the old list go?', DIALOG);
    assert.equal(await page.$eval(FIELD, node => node.value), 'No: all stays as it is.');
    assert.deepEqual(await d.writes(), []);
    await page.keyboard.press('Escape');
    await d.noDialog();
    // It was only put there: nobody has begun an answer.
    assert.equal((await d.text()).includes('You have begun'), false);
    // Read to its end, one tap is enough.
    await page.evaluate(async () => {
      const screen = document.querySelector('.fbc-screen');
      for (let i = 0; i < 400 && screen.scrollTop + screen.clientHeight < screen.scrollHeight - 1; i++) { screen.scrollTop += 60; await new Promise(requestAnimationFrame); }
    });
    await page.waitForFunction(() => [...document.querySelectorAll('.fbc-choice strong')].every(node => !node.textContent.endsWith('…')), WAIT);
    await d.press('No');
    await d.front('saved');
    assert.match((await p.topic()).content, /No: all stays as it is\./);
  });
  await step('what somebody types stays while the topic changes, says that it did, and is there again later', async () => {
    const p = await asks('types');
    await d.open(p.session);
    await d.front('question');
    await d.press('Answer in your own words');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'A yellow frame');
    await page.evaluate((selector) => { document.querySelector(selector).setSelectionRange(2, 8); }, FIELD);
    await p.write(text => text.replace('- Late loans are red.', '- Late loans are red and on top.'));
    await d.tell('types');
    const looked = await d.count();
    await page.waitForFunction(before => window.hostBeside.asked.length >= before, WAIT, looked);
    await d.frames();
    assert.deepEqual(await page.$eval(FIELD, node => [node.value, node.selectionStart, node.selectionEnd, document.activeElement === node]), ['A yellow frame', 2, 8, true]);
    await p.write(text => text.replace('The label on the shelf still has', 'The label on every shelf still has'));
    await d.tell('types');
    await d.has('The topic has changed meanwhile', DIALOG);
    assert.equal(await page.$eval(FIELD, node => node.value), 'A yellow frame');
    await page.keyboard.press('Escape');
    await d.noDialog();
    await d.has('The topic has changed meanwhile.', '.fbc-trouble');
    await d.host(() => { window.hostBeside.close(); window.hostBeside.open(); });
    await d.press('Go on with your answer');
    await d.inDialog('Answer the new text');
    await d.inDialog('Save answer');
    await d.front('saved');
    assert.match((await p.topic()).content, /A yellow frame/);
  });
  await step('an assumption is confirmed with one tap, or decided differently in the dialog', async () => {
    const p = await asks('assumes', ASSUMED);
    await d.open(p.session);
    await d.front('assumption');
    await d.has('Agents assumed', '.fbc-status');
    await d.has('A member can have several loans.');
    await d.press('Decide differently');
    await d.has('What is decided', DIALOG);
    await page.keyboard.press('Escape');
    await d.noDialog();
    await d.press('Confirm');
    await d.front('saved');
    await d.has('Confirmed. It is a decision of “Tool lending” now.');
    assert.equal((await p.topic()).assumptions.length, 0);
    await d.press('Done');
    await d.front('quiet');
    await d.sign('FlowBoard');
  });
  const deviate = async (name) => {
    const p = await w.project(name);
    const { path } = await w.ok('POST', `/projects/${name}/design/D-001/assets`, { filename: 'built.png', contentBase64: png({ width: 640, height: 380, color: [150, 60, 60] }).toString('base64') });
    const id = await p.task('Build the shelf', { design: { topic: 'D-001' } });
    await p.claim(id);
    await p.act(id, 'complete', { design: { result: 'deviates', version: 2, note: 'The shelf is red.', screenshots: [{ path, of: 'assets/D-001/shelf.png', note: 'On the tablet.' }] } });
    return { p, id };
  };
  await step('a deviation is taken once all of what was built was in sight', async () => {
    const { p } = await deviate('deviates');
    await d.open(p.session);
    await d.front('deviation');
    await page.waitForSelector('.ds-paper:not(.is-loading)', WAIT);
    await d.has('Update design…', '.fbc-choice strong');
    await page.focus('.fbc [role="slider"]');
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.querySelector('.fbc-choice strong')?.textContent === 'Update design', WAIT);
    await d.fits();
    await d.press('Update design');
    await d.front('saved');
    await d.has('What was built is a decision of “Tool lending” now.');
    assert.match((await p.topic()).content, /The shelf is red\./);
  });
  await step('keeping the design needs a reason, and sends the task back', async () => {
    const { p, id } = await deviate('keeps');
    await d.open(p.session);
    await d.front('deviation');
    await d.press('Keep design');
    await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), WAIT, FIELD);
    await page.type(FIELD, 'It has to be blue.');
    await d.inDialog('Reopen task');
    await d.front('saved');
    assert.equal((await p.get(id)).status, 'in-progress');
  });
  await step('a finished topic: checked, the whole progress, and one tap approves it with its tasks', async () => {
    const p = await w.finished('finished');
    await d.open(p.session);
    await d.front('approval');
    await d.has('Checked, waiting for you', '.fbc-status');
    assert.equal((await d.text('.fbc-status')).includes(' of '), false, 'one thing needs no number');
    assert.equal(await page.$('.fbc-pager'), null);
    await d.has('All 5 parts of First usable version built', '.fbc-progress');
    await d.has('also approves 3 tasks in review');
    await d.press('Looks good');
    await d.front('saved');
    await d.has('“Tool lending” is done. 3 tasks are approved.');
    assert.deepEqual([(await p.topic()).state, (await p.get(p.ids[4])).status], ['done', 'done']);
    await d.press('Done');
    await d.front('topic');
    await d.has('Done', '.fbc-status');
    await d.sign('FlowBoard');
  });
  // What happens between the look at the view and the arrival of the press, and what is there then.
  const meanwhile = async (happens, press) => {
    let done = null;
    const intercept = (request) => {
      const isApproval = !done && request.method() === 'POST' && /\/design\/D-001\/approval"/.test(request.postData() || '');
      if (!isApproval) { request.continue(); return; }
      done = happens().finally(() => request.continue());
    };
    await page.setRequestInterception(true);
    page.on('request', intercept);
    try {
      await press();
      await page.waitForFunction(() => document.querySelector('.fbc').textContent.includes('have changed meanwhile'), WAIT);
      await done;
    } finally {
      page.off('request', intercept);
      await page.setRequestInterception(false);
    }
  };
  for (const [name, happens, front, now] of [
    ['a comparison that differs', p => w.ok('POST', `/projects/${p.name}/design/D-001/check`, { agent: 'reviewer', result: 'deviates', version: 2, note: 'The shelf is red.' }), 'approval', 'it differs.'],
    ['a part that was finished anew', async (p) => { await w.ok('POST', `/projects/${p.name}/tasks/${p.ids[4]}/reject`, { actor: 'human', reason: 'Not yet.' }); await p.build(p.ids[4]); }, 'topic', 'Built, not checked'],
    ['another task that runs', async (p) => { await p.claim(await p.task('Print the labels', { design: { topic: 'D-001' } })); }, 'building', 'Print the labels'],
  ]) {
    await step(`${name} since then: nothing is approved, that is said, and it shows how it is now`, async () => {
      const p = await w.finished(`since-${front}`);
      const before = await Promise.all(p.ids.map(async id => (await p.get(id)).status));
      await d.open(p.session);
      await d.front('approval');
      await meanwhile(() => happens(p), () => d.press('Looks good'));
      await d.front(front);
      await d.has(now);
      await d.has('The topic or its tasks have changed meanwhile. Nothing was approved.');
      assert.deepEqual([(await p.topic()).approval, await Promise.all(p.ids.map(async id => (await p.get(id)).status))], [null, before]);
      await d.fits();
    });
  }
  for (const known of [true, false]) await step(`what is built and nobody compares can be approved here after half an hour, and the sign counts it then${known ? '' : ', also if no task knows its conversation'}`, async () => {
    const p = await w.project(known ? 'left-alone' : 'left-unknown');
    for (const id of await p.plan()) {
      if (known) await p.build(id);
      else for (const what of ['claim', 'complete']) await p.act(id, what, {});
    }
    const { identifier } = await page.evaluateOnNewDocument(() => {
      const real = Date.now;
      window.ahead = 0;
      Date.now = () => real() + window.ahead;
    });
    try {
      await d.open(p.session);
      await d.front(known ? 'topic' : 'quiet');
      await d.sign('FlowBoard');
      // Half an hour later, when somebody looks at it again.
      await d.host(() => { window.hostBeside.present(false); window.ahead = 31 * 60000; window.hostBeside.present(true); });
      await d.front('approval');
      await d.sign('FlowBoard · 1 waiting');
      await d.has('Built, not checked', '.fbc-status');
      await d.has('Nobody has compared the result with the whole topic yet.');
      await d.fits();
      await d.press('Looks good');
      await d.front('saved');
      assert.deepEqual([(await p.topic()).state, (await p.topic()).approval.compared], ['done', false]);
      await d.sign('FlowBoard');
    } finally { await page.removeScriptToEvaluateOnNewDocument(identifier); }
  });
  await step('a task that is stuck until somebody decides stands in front, and the sign counts it', async () => {
    const p = await w.building('stuck');
    await w.ok('PUT', `/projects/stuck/tasks/${p.ids[2]}`, { workState: 'blocked', workStateDetails: { reason: 'No key for the shed.', waitingFor: 'Ada' } });
    await d.open(p.session);
    await d.front('building');
    await d.has('Waits for Ada');
    await page.waitForSelector('.fbc-status .fbc-lock', WAIT);
    await d.sign('FlowBoard · 1 waiting');
    await w.ok('PUT', `/projects/stuck/tasks/${p.ids[2]}`, { workState: 'working' });
    await d.tell('stuck');
    await d.sign('FlowBoard');
  });
  await step('“Something is off” sends a task of the topic back with words', async () => {
    const p = await w.finished('off');
    await d.open(p.session);
    await d.front('approval');
    await d.press('Something is off');
    await d.has('Say what is wrong with the result.', DIALOG);
    await page.type(FIELD, 'The photos are missing.');
    await d.inDialog('Send back to work');
    await d.noDialog();
    await d.front('building');
    assert.notEqual((await p.topic()).state, 'checked');
  });
  await step('while an agent builds: task, time, progress, last report, next tasks and the topic, small', async () => {
    const p = await w.building('builds');
    await d.open(p.session);
    await d.front('building');
    await d.has('In progress · just started', '.fbc-status');
    assert.equal(await d.text('h3'), 'Build the shelf after the design');
    await d.has('2 of 5 parts of First usable version done', '.fbc-progress');
    await d.has('Collecting and counting work.', '.fbc-report');
    assert.deepEqual(await page.$$eval('.fbc-task', nodes => nodes.map(node => node.textContent)), [`${p.ids[3]}Put the app on the club server`, `${p.ids[4]}Try it on the tablet`]);
    await d.has('Tool lendingDesign, version 2 · 2 images', '.fbc-topic');
    await page.waitForSelector('.fbc-thumb img', WAIT);
    await d.sign('FlowBoard');
    await p.report(p.ids[2], 'The photos are there now.');
    await d.tell('builds');
    await d.has('The photos are there now.', '.fbc-report');
  });
  await step('task, topic and project open in FlowBoard with one click', async () => {
    const p = await w.building('links');
    await d.open(p.session);
    await d.front('building');
    const page5 = async (press) => { await press(); return page.evaluate(() => window.hostBeside.page); };
    assert.deepEqual(await page5(() => page.click('.fbc-crumbs button:last-child')), ['flowboard', { project: 'links', task: p.ids[2] }]);
    assert.deepEqual(await page5(() => page.click('.fbc-crumbs button:first-child')), ['flowboard', { project: 'links' }]);
    assert.deepEqual(await page5(() => page.click('.fbc-task')), ['flowboard', { project: 'links', task: p.ids[3] }]);
    assert.deepEqual(await page5(() => page.click('.fbc-topic')), ['flowboard', { project: 'links', topic: 'D-001' }]);
  });
  await step('a task without a main task and without a topic stands well by itself, and is approved by itself', async () => {
    const p = await w.project('alone', { text: null });
    const id = await p.task('Order new labels');
    await p.claim(id);
    await d.open(p.session);
    await d.front('building');
    assert.deepEqual(await page.$$eval('.fbc-screen > *', nodes => nodes.map(node => node.className || node.tagName)), ['fbc-crumbs', 'fbc-status is-works', 'H3']);
    await p.report(id, 'Ordered 200 labels.');
    await p.complete(id);
    await d.tell('alone');
    await d.front('task');
    await d.has('In review, waiting for you', '.fbc-status');
    await d.has('Ordered 200 labels.', '.fbc-report');
    await d.sign('FlowBoard · 1 waiting');
    await d.press('Something is off');
    await page.type(FIELD, 'Two hundred are too few.');
    await page.keyboard.press('Escape');
    await d.noDialog();
    await d.press('Something is off');
    assert.equal(await page.$eval(FIELD, node => node.value), 'Two hundred are too few.', 'what was typed is kept');
    await d.inDialog('Send back to work');
    await d.front('saved');
    assert.equal((await p.get(id)).status, 'in-progress');
    await p.build(id);
    await d.tell('alone');
    await d.has('Next', `${FRONT} button`);
    await d.press('Next');
    await d.front('task');
    await d.press('Looks good');
    await d.front('saved');
    assert.equal((await p.get(id)).status, 'done');
    await d.press('Done');
    await d.front('quiet');
    await d.has('Nothing waits for you');
  });
  await step('a second tap right after an answer does nothing to what comes next', async () => {
    const p = await w.project('twice', { text: null });
    const ids = [await p.task('First'), await p.task('Second')];
    for (const id of ids) await p.build(id);
    await d.open(p.session);
    await d.front('task');
    await d.steady();
    await page.evaluate(() => { const main = document.querySelector('.fbc-button.is-main'); main.click(); main.click(); });
    await d.front('saved');
    await d.steady();
    await page.evaluate(() => { document.querySelector('.fbc-button.is-main').click(); });
    await d.front('task');
    await page.evaluate(() => { document.querySelector('.fbc-button.is-main').click(); });
    await d.frames();
    assert.deepEqual((await Promise.all(ids.map(p.get))).map(({ status }) => status).sort(), ['done', 'review']);
  });
  await step('the task of a subagent is in the conversation that started it, and at its agent before that is known', async () => {
    const p = await w.project('helped', { text: null });
    const child = `agent:${AGENT}:subagent:made-up-child`;
    const other = talk('helped-other');
    await w.ok('PUT', '/status', { agentId: AGENT, sessionKey: other, project: 'helped' });
    const id = await p.task('Sort the drawers');
    await p.claim(id, child);
    await d.open(other);
    await d.front('building'); // nobody knows whose it is, so it is not lost
    await w.ok('PUT', '/session-context', { sessionKey: child, parentSessionKey: p.session });
    await d.tell('helped');
    await d.front('quiet');
    await d.open(p.session);
    await d.front('building');
    assert.equal(await d.text('h3'), 'Sort the drawers');
  });
  await step('another conversation shows nothing of the one before, not even for a moment', async () => {
    const [one, two] = [await w.building('first-talk'), await asks('second-talk')];
    await d.open(one.session);
    await d.front('building');
    const seen = await page.evaluate(async (agent, sessionKey) => {
      const texts = [];
      const note = () => texts.push(document.querySelector('#panel').textContent + document.querySelector('#sign').textContent);
      const observer = new MutationObserver(note);
      observer.observe(document.getElementById('app'), { childList: true, subtree: true, characterData: true });
      window.hostBeside.go({ agentId: agent, sessionKey });
      for (let i = 0; i < 600 && !document.querySelector('[data-fb-front="question"]'); i++) { await new Promise(requestAnimationFrame); if (i) note(); }
      observer.disconnect();
      return texts;
    }, AGENT, two.session);
    assert.ok(seen.length > 0);
    assert.deepEqual(seen.filter(text => /first-talk|Build the shelf|First usable/.test(text)), []);
    await d.front('question');
    await d.sign('FlowBoard · 2 waiting');
  });
  await step('the sign opens the view, which never opens by itself, and is not there without a project', async () => {
    const p = await asks('signs');
    await d.open(p.session, { side: false });
    await d.sign('FlowBoard · 2 waiting');
    assert.equal(await page.$('.fbc'), null, 'closed although something waits');
    assert.equal(await page.$eval(SIGN, node => node.getAttribute('aria-label')), 'FlowBoard: 2 things wait for you. Open it beside the chat');
    await page.focus(SIGN);
    await page.keyboard.press('Enter');
    await d.front('question');
    assert.deepEqual(await page.evaluate(() => window.hostBeside.opened), [['task', { agentId: AGENT, sessionKey: p.session }]]);
    await d.open('agent:nobody:dashboard:none', { agent: 'nobody' });
    await d.front('no-project');
    await d.has('It gets one when its agent takes over a task or activates a project.');
    assert.equal(await page.$(SIGN), null);
    await d.open(p.session, { side: false, old: '1' });
    await d.sign('FlowBoard · 2 waiting');
    assert.equal(await page.$eval(SIGN, node => node.tagName), 'SPAN', 'a host that cannot open a panel gets no button that does nothing');
  });
  await step('nothing is asked while the view is hidden, and once when it is back', async () => {
    const p = await w.building('hidden');
    await d.open(p.session);
    await d.front('building');
    await page.waitForSelector('.fbc-thumb img', WAIT);
    await d.host(() => window.hostBeside.present(false));
    const before = await d.count();
    await d.tell('hidden');
    await d.frames();
    assert.equal(await d.count(), before);
    assert.equal(await page.evaluate(() => window.hostBeside.focus.at(-1)), null, 'the plugin stops to watch the board');
    await p.report(p.ids[2], 'Meanwhile.');
    await d.host(() => window.hostBeside.present(true));
    await d.has('Meanwhile.', '.fbc-report');
    assert.equal(await page.evaluate(() => window.hostBeside.focus.at(-1)), 'hidden');
  });
  await step('without FlowBoard it says so and tries again, and what was there stays with a word about it', async () => {
    const p = await w.building('lost');
    await d.open(p.session, { side: false });
    await d.sign('FlowBoard');
    await d.host(() => { window.hostBeside.connect(false); window.hostBeside.open(); });
    await d.front('building');
    await d.has('This may be out of date');
    await d.host(() => window.hostBeside.connect(true));
    await page.waitForFunction(() => !document.querySelector('.fbc').textContent.includes('out of date'), WAIT);
    await d.open(p.session, { side: false });
    await page.evaluate(() => { window.hostBeside.connect(false); window.hostBeside.go({ agentId: 'worker', sessionKey: 'agent:worker:dashboard:lost-2' }); window.hostBeside.open(); });
    await d.front('unreachable');
    await page.evaluate(() => { window.hostBeside.connection.connected = true; });
    await d.press('Try again');
    await page.waitForFunction(() => !document.querySelector('[data-fb-front="unreachable"]'), WAIT);
  });
  await step('from 320 to 900 pixels and on a phone all of it has room, in every theme, and can be read', async () => {
    const talks = { question: await asks('wide-asks'), building: await w.building('wide-builds'), approval: await w.finished('wide-done') };
    const { p: deviates } = await deviate('wide-deviates');
    talks.deviation = deviates;
    for (const theme of ['dark', 'light', 'own']) {
      for (const [kind, p] of Object.entries(talks)) {
        await d.open(p.session, { theme });
        await d.front(kind);
        await d.steady();
        for (const width of [320, 480, 900]) { await d.width(width); await d.fits(); }
        await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'), WAIT);
        for (const selector of ['.fbc', '#sign']) {
          const [faintest] = await contrasts(page, selector);
          assert.ok(faintest[0] >= 4.5, `${theme}, ${kind}: ${faintest}`);
        }
      }
    }
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    try {
      for (const [kind, p] of Object.entries(talks)) {
        await d.open(p.session);
        await d.front(kind);
        await d.steady();
        await d.fits();
        const small = await page.$$eval('.fbc-button, .fbc-choice, .fbc-pager button', nodes => nodes.filter(node => node.getBoundingClientRect().height < 43.5).map(node => node.textContent || node.title));
        assert.deepEqual(small, [], `${kind}: too small for a finger`);
      }
    } finally {
      await page.setViewport({ width: 1100, height: 850 });
    }
  });
  await step('all of it can be reached and used with the keyboard, and has a name', async () => {
    const p = await asks('keys');
    await d.open(p.session);
    await d.front('question');
    await d.steady();
    await page.waitForSelector('.fbc-picture img', WAIT);
    await page.evaluate(() => document.activeElement.blur());
    await page.focus('.fbc-crumbs button');
    const names = [];
    for (let i = 0; i < 9; i++) {
      names.push(await page.evaluate(() => { const at = document.activeElement; return at.getAttribute('aria-label') || at.querySelector('strong')?.textContent || at.textContent; }));
      await page.keyboard.press('Tab');
    }
    assert.deepEqual(names.slice(0, 8), ['keys', 'D-001: open Tool lending in FlowBoard', 'Show the one before', '1 of 2, show the next one', 'Show Shelf large', 'Small sign “Replacement” on the tool', 'Only after a tap', 'Answer in your own words…']);
    await page.focus('.fbc-choice');
    await page.keyboard.press('Enter');
    await d.front('saved');
    await page.focus('.fbc-button');
    await d.steady();
    await page.keyboard.press('Enter');
    await d.front('question');
    await d.press('Answer');
    await page.waitForSelector(DIALOG, WAIT);
    await page.keyboard.press('Escape');
    await d.noDialog();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Answer', WAIT);
  });
  await step('a dialog covers the window, not only the narrow panel, and goes with the view', async () => {
    const p = await asks('covers');
    await d.open(p.session, { width: 320 });
    await d.front('question');
    await d.press('Answer in your own words');
    await page.waitForSelector(DIALOG, WAIT);
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'), WAIT);
    const box = await page.$eval(DIALOG, (node) => { const { left, right, width } = node.getBoundingClientRect(); return { left, right, width, over: node.parentElement.getBoundingClientRect().width, window: innerWidth }; });
    assert.ok(box.over === box.window && box.width > 400 && box.left >= 0 && box.right <= box.window, JSON.stringify(box));
    await d.host(() => window.hostBeside.close());
    assert.equal(await page.$('.fb-native-overlay'), null);
  });
  // The last one: it ends the server for a moment.
  await step('what changed today is named, and what changed before is not', async () => {
    const p = await asks('changes');
    await restart(w.older(2));
    await d.open(p.session);
    await d.front('question');
    await d.steady();
    assert.equal((await d.text()).includes('today'), false);
    await p.write(text => text.replace('- Late loans are red.', '- Late loans are red and on top.'));
    await d.tell('changes');
    await d.has('Changed today: Behavior');
  });
}

(async () => {
  const result = await withDashboard(async (ctx) => {
    const dir = bundleDir(r);
    if (!dir) return;
    const host = await pageHost(dir, ctx.base);
    const errors = [];
    ctx.page.on('pageerror', error => errors.push(error.message));
    try {
      await run(ctx, `http://127.0.0.1:${host.address().port}`);
      r.ok(errors.length === 0, `no error in the page${errors.length ? `: ${errors[0]}` : ''}`);
    } finally {
      await close(host);
    }
  }, { viewport: { width: 1100, height: 850 } });
  if (result.skipped) r.skip(result.reason);
  r.done();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
