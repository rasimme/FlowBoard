'use strict';

/**
 * T-543-17: what waits for the user on design topics is collected in the list and
 * settled where it is shown, in a real browser: in the dashboard itself and in the
 * Control UI page. The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-points-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT, WIDE } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { stallingProxy } = require('./test-support/stalling-proxy.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('What waits for the user on design topics (T-543-17)');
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

const DIALOG = '[role="dialog"]';
const FIELD = `${DIALOG} textarea`;
const ROW = '.design-waiting';
const PANEL = '.design-panel.is-deviation';
const LEFT = '.design-left';
const LOANS = `# Loans

Volunteers see at any time which tool is out.

## Parts

### Loan

One tool, one member.

## Decisions

### Fourteen days

2026-03-02, library team. For every tool.

## Assumptions

- 2026-03-10, planner: A member can have several loans.
- 2026-03-11, planner: Tools are **never** sold.

## Open questions

### Who may extend a loan?

The member, or only a volunteer?

### May a loan start early?
`;
const MEMBERS = '# Members\n\nEverybody has a card.\n\n## Assumptions\n\n- 2026-03-12, planner: Children use the card of a parent.\n';
const NOTE = 'A loan takes 21 days.\n\n# The topic says 14\n- [see](https://example.org) <b>there</b>';

/** A project with something of each kind, and one where nothing waits. */
async function seed(api, projects, name) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const s = { name, quiet: `${name}-quiet`, twin: `${name}-twin`, ok };
  for (const project of [s.name, s.quiet, s.twin]) await ok('POST', '/projects', { name: project });
  const file = id => path.join(projects, name, 'design', `${id}.md`);
  s.write = (id, text) => fs.writeFileSync(file(id), text);
  s.read = id => fs.readFileSync(file(id), 'utf8');
  s.remove = id => fs.rmSync(file(id));
  // The same topic with the same questions in another project, as after an import.
  const twin = path.join(projects, s.twin, 'design', 'D-002-loans.md');
  fs.mkdirSync(path.dirname(twin), { recursive: true });
  fs.writeFileSync(twin, LOANS);
  s.twinText = () => fs.readFileSync(twin, 'utf8');
  fs.mkdirSync(path.dirname(file('x')), { recursive: true });
  s.tasks = `/projects/${name}/tasks`;
  s.topic = id => ok('GET', `/projects/${name}/design/${id}`);
  s.task = async id => (await ok('GET', `${s.tasks}/${id}`)).task;
  s.comments = async id => (await ok('GET', `${s.tasks}/${id}/comments`)).comments;
  s.questions = async () => (await ok('GET', `/projects/${name}/questions?limit=100`)).questions;
  s.deviate = async (title, topic = 'D-002', note = NOTE) => {
    const { task } = await ok('POST', s.tasks, { title, description: 'One step.', status: 'open', design: { topic } });
    const { version } = (await ok('POST', `${s.tasks}/${task.id}/claim`, { agent: 'worker' })).task.design;
    const { question } = await ok('POST', `${s.tasks}/${task.id}/complete`, { agent: 'worker', design: { result: 'deviates', version, note } });
    return { id: task.id, question: question.id };
  };
  // Everything as at the beginning, without what earlier steps left behind.
  s.fresh = async (page) => {
    await page?.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); });
    for (const { id } of (await ok('GET', `${s.tasks}`)).tasks) await ok('PUT', `${s.tasks}/${id}`, { trashedAt: new Date().toISOString() });
    await api('DELETE', `${s.tasks}/trash`, { confirmation: 'empty-trash' });
    for (const other of fs.readdirSync(path.dirname(file('x')))) fs.rmSync(path.join(path.dirname(file('x')), other), { recursive: true });
    s.write('D-001-members', MEMBERS);
    s.write('D-002-loans', LOANS);
    await ok('GET', `/projects/${name}/design`);
  };
  await ok('POST', `/projects/${s.quiet}/design`, { title: 'Hours', goal: 'Everybody knows when the shed is open.' });
  await s.fresh();
  return s;
}

function helpers(d, s) {
  const { page } = d;
  const isPost = request => (d.prefix ? request.postData()?.includes('"method":"POST"') : request.method() === 'POST');
  const h = {
    list: async (project = s.name) => {
      await d.open({ project });
      await d.tab('ideas');
      await d.click('.design-switch button', 'Topics');
      await d.has('.design-aside h2', 'Needs you');
      await d.toastsGone();
    },
    topic: async (id = 'D-002', title = 'Loans') => {
      await d.open({ project: s.name, topic: id });
      await d.title(title);
      await d.toastsGone();
    },
    rows: () => page.$$eval(ROW, nodes => nodes.map(node => ['.design-waiting-title', '.design-of-topic'].map(part => node.querySelector(part).textContent))),
    noRow: text => page.waitForFunction((selector, wanted) => ![...document.querySelectorAll(selector)].some(node => node.textContent.includes(wanted)), WAIT, ROW, text),
    noDialog: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG),
    gone: selector => page.waitForFunction(target => !document.querySelector(target), WAIT, selector),
    value: selector => page.$eval(selector, node => node.value),
    focusOn: text => page.waitForFunction(wanted => document.activeElement?.textContent === wanted, WAIT, text),
    // The point with this key, on the page.
    point: key => `[data-point="${key}"]`,
    posts: 0,
    /** The next answer that is sent waits: `{ go, lose, drop, … }`. `unseen`: from now on the page does not look for changes. */
    hold: ({ unseen = false } = {}) => new Promise((resolve) => {
      const looks = request => unseen && d.isSnapshot(request);
      d.answer = (request, url) => {
        if (!url.endsWith('/answers') || !isPost(request)) return looks(request);
        d.answer = unseen ? looks : null;
        const send = async () => s.ok('POST', url.replace('/api', ''), JSON.parse(d.prefix ? JSON.parse(request.postData()).params.body : request.postData()));
        resolve({
          go: () => request.continue(),
          // Refused before anybody looks at it.
          refuse: (status, code) => d.reply(request, status, { error: 'Not now.', code }),
          drop: () => request.abort(), lose: async () => { await send(); await request.abort(); },
          // It is saved, but the Gateway in between says something else.
          between: async (code) => { await send(); d.reply(request, 502, { ok: false, code, error: 'FlowBoard dashboard timed out' }); } });
        return true;
      };
    }),
    readable: async (selector) => {
      await page.waitForFunction(target => document.querySelector(target).getAnimations({ subtree: true }).length === 0, WAIT, selector);
      const accent = ['Save answer', 'Save decision', 'Reopen task', 'Send reason', 'New topic', 'Plan tasks']; // the shared accent button
      assert.deepEqual((await contrasts(page, selector)).filter(([ratio, , text]) => ratio < 4.5 && !accent.includes(text)), []);
    },
  };
  return h;
}

async function collecting(d, view, s, h) {
  const { page } = d;
  await step(`${view}: the list collects deviations, questions and assumptions, with the same numbers everywhere`, async () => {
    const { id } = await s.deviate('Lend a tool');
    await h.list();
    await d.has(ROW, 'built something different');
    assert.deepEqual(await h.rows(), [
      [`${id} built something different from the design`, 'Topic: Loans · today'], ['Who may extend a loan?', 'Topic: Loans'], ['May a loan start early?', 'Topic: Loans'], ['3 assumptions to confirm', 'Topics: Members, Loans'],
    ]);
    assert.match(await d.text('[data-topic="D-002"] .design-card-foot'), /1 deviation\s*2 open questions/);
    assert.equal((await s.questions()).length, 1);
    await h.readable('.design-view');
    await h.topic();
    assert.equal((await page.$$(PANEL)).length, 1);
    assert.deepEqual(await page.$$eval('[data-point]', nodes => nodes.map(node => node.dataset.point.split(':')[0])), ['assumption', 'assumption', 'question', 'question', 'deviation']);
    await h.readable('.design-view');
  });
  await step(`${view}: the report is shown line by line as text, never as Markdown or HTML`, async () => {
    await h.topic();
    assert.deepEqual(await page.$eval(`${PANEL} .design-note`, node => [node.innerText, node.children.length]), [NOTE, 0]);
    await d.fits(PANEL);
  });
  await step(`${view}: the questions widget keeps the lines, and leads to where a deviation is settled`, async () => {
    await s.ok('PUT', `/projects/${s.name}/overview`, { version: 1, layout: 'grid', widgets: [{ type: 'agent-questions', id: 'q', grid: { x: 0, y: 0, w: 6, h: 4 } }] });
    await d.open({ project: s.name });
    await d.tab('overview');
    await page.waitForSelector('.aq-msg', WAIT);
    const lines = await page.$eval('.aq-msg', node => node.innerText.split('\n'));
    assert.ok(lines.includes('> A loan takes 21 days.') && lines.includes('> # The topic says 14'), JSON.stringify(lines));
    assert.ok(!(await d.text('.aq-item')).includes('Answer'), 'words alone would settle nothing');
    await d.click('.aq-item button', 'Settle in Design');
    await d.title('Loans');
    await d.has(`${PANEL} h2`, 'built something different');
  });
  await step(`${view}: where nothing waits the list says so, and shows no empty part`, async () => {
    await h.list(s.quiet);
    assert.deepEqual(await page.$$eval('.design-aside h2', nodes => nodes.map(node => node.textContent)), ['Needs you']);
    await d.has('.design-aside', 'Nothing is waiting for you.');
    await h.readable('.design-view');
  });
}

async function answering(d, view, s, h) {
  const { page } = d;
  await step(`${view}: a deviation is accepted from the list with the keyboard alone, and one stays there`, async () => {
    await s.fresh(page);
    const { id, question } = await s.deviate('Lend a tool');
    await h.list();
    await d.has(ROW, 'built something');
    await page.focus(ROW);
    await page.keyboard.press('Enter');
    await d.has(`${DIALOG} h3`, `${id} built something different`);
    await d.has(DIALOG, 'Update design: what the task built becomes a decision in the topic, the rest of its text stays as it is for now.');
    await d.has(DIALOG, 'Keep design: the task goes back to work with your reason.');
    await h.readable(DIALOG);
    for (let i = 0; i < 12 && await page.evaluate(() => document.activeElement.textContent) !== 'Update design'; i++) await page.keyboard.press('Tab');
    await h.focusOn('Update design');
    await page.keyboard.press('Enter');
    await h.noDialog();
    await d.toast('Added to the decisions of “Loans”.');
    await h.noRow('built something');
    await h.focusOn('Needs you');
    assert.match(s.read('D-002-loans'), new RegExp(`### Accepted as built in ${id}: Lend a tool\n\n\\d{4}-\\d\\d-\\d\\d, user\\. What ${id} built counts`));
    assert.equal((await s.comments(id)).filter(({ kind, questionId }) => kind === 'answer' && questionId === question).length, 1);
    assert.equal(await page.$('.design-topic'), null, 'nobody is taken to the topic');
  });
  await step(`${view}: a task is sent back from the page of the topic, with a reason`, async () => {
    const { id } = await s.deviate('Print the list');
    await h.topic();
    await d.click(`${PANEL} button`, 'Keep design, reopen task');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, `${PANEL} textarea`);
    assert.equal(await page.$eval(`${PANEL} button[type="submit"]`, node => node.disabled), true, 'not without a reason');
    assert.equal(await page.evaluate(selector => document.querySelector(`label[for="${document.querySelector(selector).id}"]`).textContent, `${PANEL} textarea`), 'Reason');
    await page.keyboard.type('Fourteen days were promised.');
    await h.readable('.design-view');
    await d.click(`${PANEL} button[type="submit"]`, 'Reopen task');
    await h.gone(PANEL);
    await d.toast(`${id} is open again, with your reason.`);
    assert.deepEqual([(await s.task(id)).status, s.read('D-002-loans').includes('were promised')], ['in-progress', false]);
    await d.has(`[data-topic-task="${id}"]`, 'In progress');
  });
  await step(`${view}: a question is answered in the list and is a decision on the page`, async () => {
    await h.list();
    await d.click(ROW, 'Who may extend a loan?');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, FIELD);
    await page.keyboard.type('Only a volunteer.\n# Not a heading');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.noDialog();
    await h.noRow('Who may extend a loan?');
    await h.topic();
    assert.match(await page.$eval('[data-design-element="who-may-extend-a-loan"]', node => node.innerText), /Only a volunteer\.\s*\n# Not a heading/);
    assert.equal(await page.$eval('[data-design-element="who-may-extend-a-loan"]', node => node.closest('[data-section]').dataset.section), 'Decisions');
    assert.equal(await page.$('.is-notices'), null);
  });
  await step(`${view}: assumptions are confirmed and decided one after the other, the dialog stays until all are done`, async () => {
    await h.list();
    await d.click(ROW, '3 assumptions to confirm');
    await d.has(`${DIALOG} li`, 'several loans');
    await h.readable(DIALOG);
    // The keyboard stays in the dialog, on the assumption after the one that was settled.
    const onto = text => page.waitForFunction((selector, wanted) => {
      const node = document.activeElement;
      return node.closest(selector) && node.textContent === 'Confirm' && node.closest('.design-point-list > li').textContent.includes(wanted);
    }, WAIT, DIALOG, text);
    await page.focus(`${DIALOG} .design-point-form button`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(selector => document.querySelectorAll(`${selector} .design-point-list > li`).length === 2, WAIT, DIALOG);
    await onto('several loans');
    await d.click(`${DIALOG} .design-point-list > li:nth-child(1) button`, 'Decide differently');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, FIELD);
    await page.keyboard.type('At most three.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save decision');
    await page.waitForFunction(selector => document.querySelectorAll(`${selector} .design-point-list > li`).length === 1, WAIT, DIALOG);
    await onto('sold');
    await page.keyboard.press('Enter');
    await d.has(DIALOG, 'Nothing is left to confirm.');
    await h.focusOn('Nothing is left to confirm.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.focusOn('Needs you');
    await page.waitForFunction(() => ![...document.querySelectorAll('.design-aside h2')].some(node => node.textContent === 'Assumed by agents'), WAIT);
    const text = s.read('D-002-loans');
    assert.match(text, /### Instead of “A member can have several loans”\n\n\d{4}-\d\d-\d\d, user\. At most three\./);
    assert.match(text, /### Tools are never sold\n\n[^\n]+\n\n2026-03-11, planner: Tools are \*\*never\*\* sold\./);
    assert.match(s.read('D-001-members'), /### Children use the card of a parent\n/);
  });
  await step(`${view}: settled on the page, the keyboard goes on in the same section`, async () => {
    await s.fresh(page);
    await h.topic();
    const first = await page.$eval('[data-assumption] [data-point]', node => node.dataset.point);
    await page.focus(`${h.point(first)} button`);
    await page.keyboard.press('Enter');
    await h.gone(h.point(first));
    await page.waitForFunction(() => document.activeElement?.dataset.section === 'Assumptions', WAIT);
  });
  await step(`${view}: a checked topic stays checked, with its version, when an assumption is confirmed; decided differently it has changed (T-543-20)`, async () => {
    await s.fresh(page);
    s.write('D-001-members', `${MEMBERS}- Cards are blue.\n`);
    const now = await s.topic('D-001');
    const { task } = await s.ok('POST', s.tasks, { title: 'Check it all', description: 'One step.', status: 'open', design: { topic: 'D-001' } });
    await s.ok('POST', `${s.tasks}/${task.id}/claim`, { agent: 'worker' });
    await s.ok('POST', `${s.tasks}/${task.id}/complete`, { agent: 'worker', design: { result: 'matches', version: now.version, scope: 'topic', note: 'test 1' } });
    await h.topic('D-001', now.title);
    const meta = () => page.$$eval('.design-topic-head .design-meta > span', nodes => nodes.map(node => node.textContent));
    const before = await meta();
    assert.match(before.join(), new RegExp(`Checked.*Version ${now.version}\\b`));
    const [first, second] = await page.$$eval('[data-assumption] [data-point]', nodes => nodes.map(node => node.dataset.point));
    await d.click(`${h.point(first)} button`, 'Confirm');
    await h.gone(h.point(first));
    await d.has('[data-section="Decisions"]', 'This was an assumption, now it is decided');
    assert.deepEqual(await meta(), before);
    await d.click(`${h.point(second)} button`, 'Decide differently');
    await page.waitForSelector(`${h.point(second)} textarea`, WAIT);
    await page.type(`${h.point(second)} textarea`, 'Cards are red.');
    await d.click(`${h.point(second)} button[type="submit"]`, 'Save decision');
    await h.gone(h.point(second));
    await d.has('.design-topic-head .design-meta', `Version ${now.version} checked, version ${now.version + 1} open`);
  });
}

const ASKED = `# Loans

Volunteers see at any time which tool is out.

## Parts

### Loan

One tool, one member.

## Open questions

### Who may extend a loan?

Nobody can extend a loan today. <b>Really</b> nobody, see [the counter](https://example.org/a) ![x](https://example.org/x.png).

- Only volunteers: safe, but somebody has to be there.
- Members too: less work, longer loans.

Recommended: Members too, **once** per loan.

- concerns: [Loan](#loan)

### May a loan start early?

- concerns: [Loan](#loan)

### What about the long one?

${'One more sentence about it. '.repeat(130)}

### And the endless one?

${'One more sentence about it. '.repeat(400)}
`;
const EFFECT = 'Agents need this decision. They read it in the topic the next time they work with it.';
const AS_DECISION = 'Your text is entered as a decision as it is. To ask something back, use the chat with your agent.';
const USE = 'Use recommendation';

/** T-543-22: a question is understood before it is answered. */
async function understanding(d, view, s, h) {
  const { page } = d;
  const buttons = where => page.$$eval(`${where} .design-point-form button:not(.design-link)`, nodes => nodes.map(node => node.textContent));
  const still = () => page.waitForFunction(selector => document.querySelector(selector)?.getAnimations({ subtree: true }).length === 0, WAIT, DIALOG);
  for (const phone of [false, true]) {
    const at = `${view}, ${phone ? 375 : 1280} pixels`;
    const size = async () => page.setViewport(phone ? { width: 375, height: 667, isMobile: true, hasTouch: true } : { width: 1280, height: 800 });
    const list = async () => {
      s.write('D-002-loans', ASKED);
      await size();
      await h.list();
      if (phone) await page.evaluate(() => document.querySelector('#app').classList.add('sidebar-collapsed'));
    };
    const ask = async (question) => {
      await d.click(ROW, question);
      await page.waitForSelector(FIELD, WAIT);
      await still();
    };
    const close = async () => { await page.keyboard.press('Escape'); await h.noDialog(); };
    const topOf = selector => page.$eval(selector, node => node.getBoundingClientRect().top);
    const saves = where => page.$eval(`${where} button[type="submit"]`, node => !node.disabled);

    await step(`${at}: the dialog of a question shows its whole text before the field, and what an answer does`, async () => {
      await s.fresh(page);
      const asked = [];
      const hear = request => asked.push(request.url());
      page.on('request', hear);
      await list();
      await ask('Who may extend a loan?');
      const shown = await page.$eval(`${DIALOG} .design-question`, node => node.innerText);
      for (const part of ['Nobody can extend a loan today.', '<b>Really</b>', 'the counter', 'Only volunteers: safe', 'Members too: less work', 'Recommended: Members too, once per loan.']) assert.ok(shown.includes(part), `${part} in ${shown}`);
      assert.ok(!shown.includes('concerns'), 'a relation is for agents');
      assert.deepEqual(await page.$eval(`${DIALOG} .design-question`, node => node.querySelectorAll('a, img, b').length), 0, 'no link, no image, no HTML');
      await d.has(`${DIALOG} form p`, EFFECT);
      const places = [await topOf(`${DIALOG} .design-question`), await topOf(`${DIALOG} form p`), await topOf(FIELD)];
      assert.deepEqual([...places].sort((a, b) => a - b), places, 'text, then what an answer does, then the field');
      // What has to be read first is in sight.
      assert.ok(await page.evaluate(selector => document.querySelector(`${selector} .design-question`).getBoundingClientRect().top >= document.querySelector(`${selector} .design-points-inner`).getBoundingClientRect().top, DIALOG));
      await d.fits(DIALOG);
      await h.readable(DIALOG);
      page.off('request', hear);
      assert.ok(!asked.some(url => url.includes('example.org')), 'nothing was loaded');
      await close();
    });
    await step(`${at}: before anything is saved, the field says that the text becomes a decision, and where to ask back`, async () => {
      await s.fresh(page);
      await size();
      await h.list();
      const says = async (where, wanted) => {
        const [text, described] = await page.$eval(`${where} form`, form => [form.querySelector('textarea ~ .design-hint').textContent, form.querySelector('textarea').getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id).textContent).join(' ')]);
        assert.equal(text, wanted);
        assert.ok(described.includes(wanted), 'also for somebody who hears the page');
      };
      await ask('May a loan start early?');
      await says(DIALOG, AS_DECISION);
      await close();
      await d.click(ROW, 'assumptions to confirm');
      await d.click(`${DIALOG} .design-point-list > li:nth-child(1) button`, 'Decide differently');
      await page.waitForSelector(FIELD, WAIT);
      await says(DIALOG, `It takes the place of the assumption. ${AS_DECISION}`);
      assert.deepEqual((await buttons(`${DIALOG} .design-point-list > li:nth-child(1)`)), ['Confirm', 'Decide differently', 'Save decision', 'Cancel'], 'no other kind of answer');
      await h.readable(DIALOG);
      await d.click(`${DIALOG} button`, 'Cancel');
      await close();
    });
    await step(`${at}: a long question starts at its beginning, the field can be reached, and what is left out is named`, async () => {
      await list();
      for (const [question, left] of [['What about the long one?', false], ['And the endless one?', true]]) {
        await ask(question);
        assert.equal(await page.$eval(`${DIALOG} .design-points-inner`, node => node.scrollTop), 0);
        assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA', 'nobody types where they do not see it');
        // The keyboard alone gets to the text and through it.
        for (let i = 0; i < 6 && !await page.evaluate(() => document.activeElement.matches('.design-question')); i++) await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.className), 'design-question');
        await page.keyboard.press('PageDown');
        await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 50, WAIT, `${DIALOG} .design-points-inner`);
        await page.$eval(FIELD, node => node.scrollIntoView({ block: 'end' }));
        await page.click(FIELD);
        await page.keyboard.type('Yes.');
        assert.equal(await h.value(FIELD), 'Yes.');
        await page.$eval(`${DIALOG} button[type="submit"]`, node => node.scrollIntoView({ block: 'end' }));
        assert.ok(await page.evaluate((selector) => {
          const box = document.querySelector(`${selector} button[type="submit"]`).getBoundingClientRect();
          return box.top > 0 && box.bottom <= window.innerHeight && document.elementFromPoint(box.left + 5, box.top + 5)?.closest('button[type="submit"]') !== null;
        }, DIALOG));
        await d.fits(DIALOG);
        assert.equal((await d.text(DIALOG)).includes('The text is longer than what is shown here.'), left);
        await d.click(`${DIALOG} button`, 'Clear');
        if (!left) await close();
      }
      await d.click(`${DIALOG} button`, 'Read all of it in the topic');
      await d.title('Loans');
      await d.at('and-the-endless-one');
    });
    await step(`${at}: a recommendation is put in the empty field, saves nothing, and never replaces what was typed`, async () => {
      await list();
      await ask('Who may extend a loan?');
      h.posts = 0;
      const count = (request) => { if (d.pathOf(request).endsWith('/answers')) h.posts += 1; };
      page.on('request', count);
      await d.click(`${DIALOG} button`, USE);
      await page.waitForFunction((selector, text) => document.querySelector(selector).value === text && document.activeElement.matches(selector), WAIT, FIELD, 'Members too, once per loan.');
      await d.frames();
      assert.deepEqual([h.posts, s.read('D-002-loans')], [0, ASKED]);
      assert.deepEqual(await buttons(DIALOG), ['Save answer', 'Clear']);
      await d.click(`${DIALOG} button`, 'Clear');
      await page.waitForFunction((selector, use) => [...document.querySelectorAll(`${selector} button`)].some(node => node.textContent === use), WAIT, DIALOG, USE);
      await page.type(FIELD, 'My own words');
      assert.deepEqual(await buttons(DIALOG), ['Save answer', 'Clear'], 'nothing there could replace the text');
      await d.click(`${DIALOG} button`, 'Clear');
      await d.click(`${DIALOG} button`, USE);
      await page.type(FIELD, ' Not more.');
      page.off('request', count);
      await d.click(`${DIALOG} button[type="submit"]`);
      await h.noDialog();
      assert.match(s.read('D-002-loans'), /### Who may extend a loan\?\n\n\d{4}-\d\d-\d\d, user\. Members too, once per loan\. Not more\./);
      // Without a recommendation there is no such button.
      await ask('What about the long one?');
      assert.deepEqual(await buttons(DIALOG), ['Save answer']);
      await close();
      await d.toastsGone();
    });
    await step(`${at}: a question without a text says so and leads to the topic`, async () => {
      await list();
      await ask('May a loan start early?');
      assert.equal(await d.text(`${DIALOG} .design-question`), 'This question has no explanation. Look at the topic before you answer.');
      await d.has(`${DIALOG} form p`, EFFECT);
      assert.deepEqual(await buttons(DIALOG), ['Save answer']);
      await d.fits(DIALOG);
      await h.readable(DIALOG);
      await d.click(`${DIALOG} button`, 'Look at the topic');
      await d.title('Loans');
      await d.at('may-a-loan-start-early');
    });
    await step(`${at}: the question changes while an answer is on its way: it is refused, the new text shows, and what was typed waits for somebody to go on`, async () => {
      await list();
      await ask('Who may extend a loan?');
      await page.type(FIELD, 'Members.');
      const held = h.hold({ unseen: true });
      await d.click(`${DIALOG} button[type="submit"]`);
      const { go } = await held;
      const changed = ASKED.replace('Members too: less work, longer loans.', 'Members too: tools get lost.');
      s.write('D-002-loans', changed);
      go();
      await d.has(`${DIALOG} [role="alert"]`, 'The topic has changed meanwhile');
      await d.has(`${DIALOG} .design-question`, 'Members too: tools get lost.');
      assert.ok(!(await d.text(`${DIALOG} .design-question`)).includes('longer loans'));
      assert.deepEqual([await h.value(FIELD), s.read('D-002-loans'), await saves(DIALOG)], ['Members.', changed, false]);
      assert.equal((await page.$$(`${DIALOG} [role="alert"]`)).length, 1, 'said once');
      await d.click(`${DIALOG} button`, 'Clear');
      await close();
    });
    // T-543-22, review: FlowBoard has shown the new text before anything was sent.
    const NEW = 'Members too: tools get lost, never do this.';
    const other = ASKED.replace('Members too: less work, longer loans.', NEW).replace('Recommended: Members too, **once** per loan.', 'Recommended: Only volunteers.');
    const typedFor = async (where, field) => {
      // Something else in the topic is no reason to stop anybody.
      s.write('D-002-loans', ASKED.replace('One tool, one member.', 'One tool, one card.'));
      await d.look();
      await d.frames();
      assert.deepEqual([(await page.$$(`${where} [role="alert"]`)).length, await saves(where)], [0, true]);
      s.write('D-002-loans', other);
      await d.look();
      await d.has(`${where} [role="alert"]`, 'The topic has changed meanwhile');
      await d.has(`${where} [role="alert"]`, 'The question has a new text. Read it, then go on with your answer or change it. Your text is still here.');
      assert.doesNotMatch(await d.text(`${where} [role="alert"]`), /saved/, 'nothing was sent, so nobody says what became of it');
      assert.deepEqual([await h.value(field), await saves(where)], ['Members too, once per loan.', false]);
      // On a phone the button is below the words, not beside them.
      if (phone) assert.ok(await page.$eval(`${where} [role="alert"]`, node => node.querySelector('button').getBoundingClientRect().top >= node.querySelector('div').getBoundingClientRect().bottom && node.querySelector('div').getBoundingClientRect().width > 200));
      await page.type(field, ' Yes.');
      await page.$eval(`${where} form`, node => node.requestSubmit());
      await d.frames();
      assert.deepEqual([await saves(where), s.read('D-002-loans')], [false, other], 'typing on is not enough');
      await d.fits(where);
    };
    const goOn = async (where, field) => {
      await d.click(`${where} [role="alert"] button`, 'Answer the new text');
      await h.gone(`${where} [role="alert"]`);
      await page.waitForFunction(selector => document.activeElement.matches(selector), WAIT, field);
      assert.deepEqual([await h.value(field), await saves(where)], ['Members too, once per loan. Yes.', true]);
      await d.click(`${where} button[type="submit"]`);
    };
    const saved = () => assert.match(s.read('D-002-loans'), /### Who may extend a loan\?\n\n\d{4}-\d\d-\d\d, user\. Members too, once per loan\. Yes\./);
    await step(`${at}: the question changes under a typed answer: the dialog says so, and nothing is saved before somebody goes on with the new text`, async () => {
      await list();
      await ask('Who may extend a loan?');
      await d.click(`${DIALOG} button`, USE);
      await typedFor(DIALOG, FIELD);
      await d.has(`${DIALOG} .design-question`, NEW);
      await h.readable(DIALOG);
      // Closing it, or loading the page again, is no answer to that either.
      await close();
      await list();
      s.write('D-002-loans', other);
      await d.look();
      await ask('Who may extend a loan?');
      await d.has(`${DIALOG} .design-question`, NEW);
      await d.has(`${DIALOG} [role="alert"]`, 'The topic has changed meanwhile');
      assert.equal(await saves(DIALOG), false);
      await goOn(DIALOG, FIELD);
      await h.noDialog();
      saved();
      await d.toastsGone();
    });
    await step(`${at}: the same on the page of the topic`, async () => {
      await s.fresh(page);
      s.write('D-002-loans', ASKED);
      await size();
      await h.topic();
      const point = h.point('question:who-may-extend-a-loan');
      await d.click(`${point} button`, 'Answer');
      await d.click(`${point} button`, USE);
      await typedFor(point, `${point} textarea`);
      await goOn(point, `${point} textarea`);
      await h.gone(point);
      saved();
    });
    await step(`${at}: an assumption changes under a typed decision: the new one gets none of it, and the text is still there`, async () => {
      for (const where of ['dialog', 'page']) {
        await s.fresh(page);
        await size();
        const inside = where === 'dialog' ? `${DIALOG} .design-point-list > li:nth-child(2)` : '[data-assumption]:first-child';
        if (where === 'dialog') {
          await h.list();
          await d.click(ROW, 'assumptions to confirm');
        } else await h.topic();
        await d.has(inside, 'several loans');
        await d.click(`${inside} button`, 'Decide differently');
        await page.type(`${inside} textarea`, 'At most three.');
        const changed = LOANS.replace('A member can have several loans.', 'A member can have one loan.');
        s.write('D-002-loans', changed);
        await d.look();
        await d.has(inside, 'one loan');
        const said = where === 'dialog' ? `${DIALOG} ${LEFT}[role="alert"]` : `${LEFT}[role="alert"]`;
        await d.has(said, 'Your answer was not saved');
        await d.has(said, 'At most three.');
        assert.equal(await page.$(`${inside} textarea`), null);
        assert.equal(s.read('D-002-loans'), changed);
        await d.fits(where === 'dialog' ? DIALOG : LEFT);
        await d.click(`${said} button`, 'Discard');
        await h.gone(LEFT);
        if (where === 'dialog') await close();
      }
    });
    await step(`${at}: the page of the topic says what questions, assumptions and deviations are, and what an answer does`, async () => {
      await s.fresh(page);
      const { id } = await s.deviate('Say what it does');
      s.write('D-002-loans', `${LOANS}\n\nRecommended: One day.\n`);
      await size();
      await h.topic();
      await size();
      assert.equal(await d.text('[data-section="Open questions"] .design-hint'), 'Agents need these decisions. Your answer is saved here as a decision, and they read it the next time they work with the topic.');
      assert.equal(await d.text('[data-section="Assumptions"] .design-hint'), 'Agents assumed this to keep going. Nobody has decided it yet. What you confirm or decide is saved in the topic as a decision.');
      await d.has(PANEL, id);
      await d.has(PANEL, 'Update design: what the task built becomes a decision in the topic');
      await d.has(PANEL, 'Keep design: the task goes back to work with your reason.');
      const point = h.point('question:may-a-loan-start-early');
      await d.click(`${point} button`, 'Answer');
      await d.has(`${point} form p`, EFFECT);
      await d.click(`${point} button`, USE);
      await page.waitForFunction((selector, text) => document.querySelector(selector).value === text, WAIT, `${point} textarea`, 'One day.');
      await d.click(`${point} button`, 'Cancel');
      await d.fits('.design-view');
      await h.readable('.design-view');
    });
  }
  await s.fresh(page);
  await page.setViewport(WIDE);
}

async function limits(d, view, s, h) {
  const { page } = d;
  await step(`${view}: a task in the trash can only be accepted, one whose topic is gone only sent back`, async () => {
    await s.fresh(page);
    const [trashed, orphan] = [await s.deviate('In the trash'), await s.deviate('Without a file', 'D-001')];
    await s.ok('PUT', `${s.tasks}/${trashed.id}`, { trashedAt: new Date().toISOString() });
    s.remove('D-001-members');
    await h.list();
    await d.has(ROW, 'its file is gone');
    const buttons = () => page.$$eval(`${DIALOG} .design-point-form button`, nodes => nodes.map(node => node.textContent));
    await d.click(ROW, trashed.id);
    await d.has(DIALOG, 'is in the trash, so it cannot go back to work');
    assert.deepEqual(await buttons(), ['Update design']);
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.click(ROW, orphan.id);
    await d.has(DIALOG, 'The file of D-001 is gone');
    assert.deepEqual(await buttons(), ['Keep design, reopen task']);
    await d.click(`${DIALOG} button`, 'Keep design');
    await page.type(FIELD, 'As it was.');
    await d.click(`${DIALOG} button[type="submit"]`);
    await h.noDialog();
    await h.noRow(orphan.id);
    assert.equal((await s.task(orphan.id)).status, 'in-progress');
    await h.topic();
    await d.click(`${PANEL} button`, 'Update design');
    await h.gone(PANEL);
  });
  await step(`${view}: the file of the topic is gone: the widget leads to a page where the task can be sent back`, async () => {
    await s.fresh(page);
    const { id } = await s.deviate('Without a page', 'D-001');
    s.remove('D-001-members');
    await d.open({ project: s.name });
    await d.tab('overview');
    await d.click('.aq-item button', 'Settle in Design');
    await d.has('[role="alert"]', 'D-001 is not there');
    await d.has(PANEL, 'The file of D-001 is gone');
    await h.readable('.design-view');
    await d.click(`${PANEL} button`, 'Keep design');
    await page.type(`${PANEL} textarea`, 'As it was.');
    await d.click(`${PANEL} button[type="submit"]`);
    await h.gone(PANEL);
    await page.waitForFunction(() => document.activeElement?.matches('.design-gone') && document.activeElement.textContent.includes('D-001 is not there'), WAIT);
    assert.equal((await s.task(id)).status, 'in-progress');
  });
  await step(`${view}: only deviations are left, no topic: the area opens with them, not with the ideas`, async () => {
    await s.fresh(page);
    const { id } = await s.deviate('The last one', 'D-001');
    s.remove('D-001-members');
    s.remove('D-002-loans');
    await d.open({ project: s.name });
    await d.tab('ideas');
    await d.has(ROW, id);
    assert.equal(await page.$eval('.design-view', node => node.dataset.designView), 'topics');
    await d.has('.design-empty', 'No topics yet');
    await d.fits('.design-view');
    await s.fresh(page);
  });
  await step(`${view}: somebody works on the task already: only the reason goes there`, async () => {
    await s.fresh(page);
    const { id } = await s.deviate('Taken again');
    await s.ok('POST', `${s.tasks}/${id}/reject`, { actor: 'user', reason: 'again' });
    await s.ok('POST', `${s.tasks}/${id}/claim`, { agent: 'worker' });
    await h.topic();
    await d.has(PANEL, `${id} is open again already.`);
    await d.click(`${PANEL} button`, 'Keep design');
    await page.type(`${PANEL} textarea`, 'As it was.');
    await d.click(`${PANEL} button[type="submit"]`, 'Send reason');
    await d.toast(`${id} was open already. It has your reason now.`);
    assert.equal((await s.task(id)).agent, 'worker');
  });
  await step(`${view}: hundreds of questions: a few at first, the rest on request, and the page stays quick`, async () => {
    await s.fresh(page);
    const many = Array.from({ length: 12 }, (_, t) => `# Topic ${t}\n\nGoal.\n\n## Open questions\n\n${Array.from({ length: 30 }, (_, i) => `### Question ${t}.${i}?`).join('\n\n')}\n\n## Assumptions\n\n${Array.from({ length: 12 }, (_, i) => `- Assumed ${t}.${i}`).join('\n')}\n`);
    many.forEach((text, t) => s.write(`D-1${String(t).padStart(2, '0')}-many`, text));
    await h.list();
    await d.has('.design-aside', 'Show 100 more of 362');
    assert.equal((await h.rows()).length, 6);
    await d.click('.design-aside button', 'Show 100 more');
    await page.waitForFunction(selector => document.querySelectorAll(selector).length === 106, WAIT, ROW);
    await d.has(ROW, '147 assumptions to confirm');
    await d.click(ROW, 'assumptions to confirm');
    await d.has(DIALOG, 'Show 100 more assumptions');
    assert.equal((await page.$$(`${DIALOG} .design-point-list > li`)).length, 20);
    await d.fits(DIALOG);
    await page.keyboard.press('Escape');
    await d.phone(true);
    await h.list();
    await d.phone(true);
    await d.fits('.design-view');
    await d.phone(false);
    await s.fresh(page);
  });
  await step(`${view}: on a phone the cards come before what waits, a line above them leads there, and everything can be answered`, async () => {
    const { id } = await s.deviate('On the phone');
    await d.phone(true);
    await h.list();
    await d.phone(true);
    await d.has(ROW, id);
    const tops = await page.$$eval('.design-waits, .design-cards, .design-aside', nodes => nodes.map(node => [node.className.split(' ')[0], node.getBoundingClientRect().top]));
    assert.deepEqual(tops.sort((a, b) => a[1] - b[1]).map(([name]) => name), ['design-waits', 'design-cards', 'design-aside']);
    await d.click('.design-waits', 'Waiting for you: 1');
    await h.focusOn('Needs you');
    await d.fits('.design-view');
    await d.click(ROW, id);
    await d.click(`${DIALOG} button`, 'Keep design');
    await page.type(FIELD, 'No.');
    await d.fits(DIALOG);
    await page.keyboard.press('Escape');
    await h.topic();
    await d.phone(true);
    await d.has(PANEL, id);
    await d.fits('.design-view');
    await d.phone(false);
  });
}

async function failing(d, view, s, h) {
  const { page } = d;
  await step(`${view}: typed text survives Escape, another project, a reload, and is thrown away by Cancel`, async () => {
    await s.fresh(page);
    await h.list();
    await d.click(ROW, 'Who may extend');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Only a volun');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.project(s.quiet);
    await d.project(s.name);
    await h.topic();
    const field = `${h.point('question:who-may-extend-a-loan')} textarea`;
    await page.waitForSelector(field, WAIT);
    assert.equal(await h.value(field), 'Only a volun');
    await d.click(`${h.point('question:who-may-extend-a-loan')} button`, 'Cancel');
    await h.gone(field);
    await h.topic();
    assert.equal(await page.$(field), null);
  });
  if (s.proxy) {
    await step(`${view}: an answer that stops half way is a lost answer: nobody knows, and trying again enters nothing twice`, async () => {
      await s.fresh(page);
      await h.topic();
      const point = h.point('question:may-a-loan-start-early');
      await d.click(`${point} button`, 'Answer');
      await page.type(`${point} textarea`, 'One day early.');
      const stalled = s.proxy.stall(/\/answers$/);
      await d.click(`${point} button[type="submit"]`);
      await stalled;
      await d.frames();
      await page.evaluate(() => window.expire());
      await d.has(`${point} [role="alert"]`, 'Nobody knows yet whether this was saved');
      await d.click(`${point} button[type="submit"]`);
      await h.gone(point);
      assert.equal(s.read('D-002-loans').split('One day early.').length, 2);
    });
  }
  await step(`${view}: the topic changed meanwhile: nothing is saved, the text stays, and the next attempt counts`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'No, never.');
    const held = h.hold();
    await d.click(`${point} button[type="submit"]`);
    const { go } = await held;
    s.write('D-002-loans', LOANS.replace('One tool, one member.', 'One tool, one member, one card.'));
    go();
    await d.has(`${point} [role="alert"]`, 'The topic has changed meanwhile');
    await d.has('.design-topic', 'one card');
    assert.equal(await h.value(`${point} textarea`), 'No, never.');
    assert.ok(!s.read('D-002-loans').includes('No, never.'));
    await h.readable('.design-view');
    await d.click(`${point} button[type="submit"]`);
    await h.gone(point);
    assert.match(s.read('D-002-loans'), /one card[\s\S]*user\. No, never\./);
  });
  await step(`${view}: what is answered goes away or changes while somebody types: the text is still there`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:who-may-extend-a-loan');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'Only a volunteer.');
    s.write('D-002-loans', LOANS.replace('### Who may extend a loan?', '### Who extends?'));
    await d.look();
    await d.has(LEFT, 'Your answer was not saved');
    assert.match(await d.text(LEFT), /“Who may extend a loan\?” is not in “Loans” any more\..*Only a volunteer\./);
    await h.readable('.design-view');
    await h.list();
    await d.has(LEFT, 'Only a volunteer.');
    await d.click(`${LEFT} button`, 'Discard');
    await h.gone(LEFT);
    // In the dialog too.
    await d.click(ROW, 'Who extends?');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Nobody.');
    s.write('D-002-loans', LOANS);
    await d.look();
    await d.has(`${DIALOG} [role="alert"]`, 'This is settled or gone already');
    assert.deepEqual([await h.value(FIELD), await page.$eval(`${DIALOG} button[type="submit"]`, node => node.disabled)], ['Nobody.', true]);
  });
  await step(`${view}: only the answer gets lost: trying again finds it saved, once`, async () => {
    await s.fresh(page);
    const { id } = await s.deviate('Lost');
    await h.topic();
    const held = h.hold();
    await d.click(`${PANEL} button`, 'Update design');
    await (await held).lose();
    await d.has(`${PANEL} [role="alert"], ${LEFT}`, 'Nobody knows');
    // Whether the page has seen the change or not.
    await page.evaluate((panel, left) => [...document.querySelectorAll(`${panel} button, ${left} button`)].find(node => ['Update design', 'Ask again'].includes(node.textContent)).click(), PANEL, LEFT);
    await d.toast('Added to the decisions of “Loans”.');
    await h.gone(PANEL);
    await h.gone(LEFT);
    assert.equal(s.read('D-002-loans').match(/### Accepted as built/g).length, 1);
    assert.equal((await s.comments(id)).filter(({ kind }) => kind === 'answer').length, 1);
  });
  for (const [what, end] of [
    ['gets lost', held => held.lose()],
    ...['GATEWAY_UPSTREAM_UNAVAILABLE', 'GATEWAY_RESPONSE_TOO_LARGE'].map(code => [`becomes ${code}`, held => held.between(code)]),
  ]) {
    await step(`${view}: the same assumption twice, and the answer about one ${what}: the other one stays open`, async () => {
      await s.fresh(page);
      s.write('D-002-loans', '# Loans\n\n## Assumptions\n\n- Nobody pays.\n- Nobody pays.\n');
      await h.topic();
      const held = h.hold();
      await d.click('[data-assumption] button', 'Confirm');
      await end(await held);
      await d.has('[data-assumption] [role="alert"]', 'Nobody knows yet');
      assert.doesNotMatch(await d.text('.design-topic'), /Nothing was saved/);
      await d.look();
      await page.waitForFunction(() => document.querySelectorAll('[data-assumption]').length === 1, WAIT);
      await d.click('[data-assumption] button', 'Confirm');
      await d.toast('Added to the decisions of “Loans”.');
      await h.gone('[data-assumption] [role="alert"]');
      assert.deepEqual([s.read('D-002-loans').match(/it is decided/g).length, (await s.topic('D-002')).assumptions.length], [1, 1]);
    });
  }
  for (const [status, code, reload] of [[429, 'RATE_LIMIT_EXCEEDED', false], [503, 'VERSIONS_UNAVAILABLE', true]]) {
    await step(`${view}: nobody knows the outcome, and the next attempt is refused with ${code}${reload ? ', after a reload' : ''}: it stays open, and the same assumption beside it too`, async () => {
      await s.fresh(page);
      s.write('D-002-loans', '# Loans\n\n## Assumptions\n\n- Nobody pays.\n- Nobody pays.\n');
      await h.topic();
      const confirm = async (end) => {
        const held = h.hold();
        await d.click('[data-assumption] button', 'Confirm');
        await end(await held);
      };
      const alert = '[data-assumption] [role="alert"]';
      await confirm(held => held.between('GATEWAY_UPSTREAM_UNAVAILABLE'));
      await d.has(alert, 'FlowBoard did not answer.');
      if (reload) {
        await h.topic();
        await d.has(alert, 'Nobody knows yet');
      } else await d.look();
      await page.waitForFunction(() => document.querySelectorAll('[data-assumption]').length === 1, WAIT);
      await confirm(held => held.refuse(status, code));
      await d.has(alert, 'Not now.');
      assert.match(await d.text(alert), /^Nobody knows yet whether this was saved/);
      assert.doesNotMatch(await d.text('.design-topic'), /Nothing was saved/);
      if (reload) await h.topic();
      await h.readable('.design-view');
      await confirm(held => held.go());
      await d.toast('Added to the decisions of “Loans”.');
      await h.gone(alert);
      const counts = async () => [s.read('D-002-loans').match(/it is decided/g).length, (await s.topic('D-002')).assumptions.length];
      assert.deepEqual(await counts(), [1, 1]);
      // Nobody is held up: whoever starts over sends a request of its own.
      await confirm(held => held.between('GATEWAY_UPSTREAM_UNAVAILABLE'));
      await d.has(`${alert}, ${LEFT}`, 'Nobody knows');
      await d.look();
      await d.click(`${LEFT} button`, 'Discard');
      await h.gone(LEFT);
      assert.deepEqual(await counts(), [2, 0]);
    });
  }
  await step(`${view}: whoever does not want to wait for the outcome starts over`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'No.');
    for (const end of [held => held.drop(), held => held.refuse(429, 'RATE_LIMIT_EXCEEDED')]) {
      const held = h.hold();
      await d.click(`${point} button[type="submit"]`);
      await end(await held);
      await d.has(`${point} [role="alert"]`, 'Nobody knows yet');
    }
    await d.click(`${point} [role="alert"] button`, 'Start over');
    await h.gone(`${point} [role="alert"]`);
    assert.equal(await h.value(`${point} textarea`), 'No.');
    // A request that was never open is refused for sure.
    const held = h.hold();
    await d.click(`${point} button[type="submit"]`);
    (await held).refuse(429, 'RATE_LIMIT_EXCEEDED');
    await d.has(`${point} [role="alert"]`, 'Nothing was saved');
    await d.click(`${point} button[type="submit"]`);
    await h.gone(point);
  });
  await step(`${view}: the text is changed while the outcome is open: nobody claims that the first answer was not saved`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'First.');
    const held = h.hold({ unseen: true });
    await d.click(`${point} button[type="submit"]`);
    await (await held).between('GATEWAY_UPSTREAM_UNAVAILABLE');
    await d.has(`${point} [role="alert"]`, 'Nobody knows');
    await page.type(`${point} textarea`, ' And more.');
    await d.click(`${point} button[type="submit"]`);
    await d.has(LEFT, 'This was not saved, and nobody knows whether your earlier answer was');
    d.answer = null;
    assert.doesNotMatch(await d.text(LEFT), /Your answer was not saved/);
    await d.click(`${LEFT} button`, 'Ask again');
    await d.has(LEFT, 'Your earlier answer was saved, this text was not');
    assert.match(await d.text(LEFT), /First\. And more\./);
    await d.click(`${LEFT} button`, 'Discard');
    await h.gone(LEFT);
    assert.deepEqual(s.read('D-002-loans').match(/user\. .*/g), ['user. First.']);
  });
  await step(`${view}: an answer without words was saved, and another one was typed since: the text stays, and nobody claims it was entered`, async () => {
    for (const reload of [false, true]) {
      await s.fresh(page);
      const { question } = await s.deviate('Two minds');
      const { assumptions: [{ id: first }] } = await s.topic('D-002');
      for (const [key, direct, worded, kind] of [[`assumption:${first}`, 'Confirm', 'Decide differently', 'Save decision'], [`deviation:${question}`, 'Update design', 'Keep design', 'Reopen task']]) {
        await h.topic();
        const point = h.point(key);
        const held = h.hold({ unseen: true });
        await d.click(`${point} button`, direct);
        await (await held).between('GATEWAY_UPSTREAM_UNAVAILABLE');
        await d.has(`${point} [role="alert"]`, 'Nobody knows');
        await d.click(`${point} button`, worded);
        await d.has(`${point} [role="alert"]`, 'Nobody knows'); // it is still open
        await page.type(`${point} textarea`, 'The other way.');
        await d.has(`${point} button[type="submit"]`, kind);
        d.answer = null;
        if (reload) await h.topic();
        else await d.look();
        await d.has(LEFT, 'The other way.');
        await d.click(`${LEFT} button`, 'Ask again');
        await d.toast('What you typed since was not saved.');
        await d.has(LEFT, 'Your earlier answer was saved, this text was not');
        assert.match(await d.text(LEFT), /The other way\./);
        const drafts = await page.evaluate(() => JSON.parse(sessionStorage.getItem('flowboard:drafts')).map(([, value]) => value.kind));
        assert.deepEqual(drafts, [kind === 'Save decision' ? 'decide' : 'reopen'], 'the text stays with its kind of answer');
        assert.ok(!s.read('D-002-loans').includes('The other way.'));
        await d.click(`${LEFT} button`, 'Discard');
        await h.gone(LEFT);
        await d.toastsGone();
      }
    }
  });
  await step(`${view}: asking what became of two answers that never arrived enters neither, also if the file is as before`, async () => {
    await s.fresh(page);
    await h.topic();
    const { assumptions: [{ id: first }] } = await s.topic('D-002');
    const point = h.point(`assumption:${first}`);
    const lost = async (act) => {
      const held = h.hold();
      await act();
      await (await held).drop();
      await d.has(`${point} [role="alert"]`, 'Nobody knows');
    };
    await lost(() => d.click(`${point} button`, 'Confirm'));
    await d.click(`${point} button`, 'Decide differently');
    await page.type(`${point} textarea`, 'At most three.');
    await lost(() => d.click(`${point} button[type="submit"]`));
    s.write('D-002-loans', LOANS.replace('several loans', 'many loans'));
    await d.look();
    await d.has(LEFT, 'Nobody knows whether this was saved');
    d.answer = request => d.isSnapshot(request); // the page does not see that it is as before
    s.write('D-002-loans', LOANS);
    await d.click(`${LEFT} button`, 'Ask again');
    await h.gone(LEFT);
    d.answer = null;
    // The point is there again, and so is the text of the last decision.
    await page.waitForFunction(selector => document.querySelector(`${selector} textarea`)?.value === 'At most three.', WAIT, point);
    assert.equal(s.read('D-002-loans'), LOANS);
  });
  await step(`${view}: Cancel forgets the text, not the answer nobody knows the outcome of`, async () => {
    await s.fresh(page);
    s.write('D-002-loans', '# Loans\n\n## Assumptions\n\n- Nobody pays.\n- Nobody pays.\n\n## Open questions\n\n### Why?\n');
    await h.topic();
    const alert = '[data-assumption] [role="alert"]';
    let held = h.hold();
    await d.click('[data-assumption] button', 'Confirm');
    await (await held).between('GATEWAY_UPSTREAM_UNAVAILABLE');
    await d.has(alert, 'Nobody knows');
    await d.look();
    await page.waitForFunction(() => document.querySelectorAll('[data-assumption]').length === 1, WAIT);
    await d.click('[data-assumption] button', 'Decide differently');
    await page.type('[data-assumption] textarea', 'x');
    await d.click('[data-assumption] button', 'Cancel');
    await h.gone('[data-assumption] textarea');
    await d.has(alert, 'Nobody knows');
    await h.topic();
    await d.has(alert, 'Nobody knows');
    await d.click('[data-assumption] button', 'Confirm');
    await d.toast('Added to the decisions of “Loans”.');
    await h.gone(alert);
    assert.deepEqual([s.read('D-002-loans').match(/it is decided/g).length, (await s.topic('D-002')).assumptions.length], [1, 1]);
    // Clear in the dialog of a question does the same.
    await h.list();
    await d.click(ROW, 'Why?');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'So.');
    held = h.hold();
    await d.click(`${DIALOG} button[type="submit"]`);
    await (await held).drop();
    await d.has(`${DIALOG} [role="alert"]`, 'Nobody knows');
    await d.click(`${DIALOG} button`, 'Clear');
    assert.equal(await h.value(FIELD), '');
    await d.has(`${DIALOG} [role="alert"]`, 'Nobody knows');
    await d.click(`${DIALOG} button`, 'Start over');
    await h.gone(`${DIALOG} [role="alert"]`);
  });
  await step(`${view}: a changed answer is refused while the first one is open: the form tells the two apart`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'First.');
    let held = h.hold();
    await d.click(`${point} button[type="submit"]`);
    await (await held).drop();
    await d.has(`${point} [role="alert"]`, 'Nobody knows yet');
    await page.type(`${point} textarea`, ' And more.');
    held = h.hold();
    await d.click(`${point} button[type="submit"]`);
    (await held).refuse(429, 'RATE_LIMIT_EXCEEDED');
    await d.has(`${point} [role="alert"]`, 'This was not saved, and nobody knows whether your earlier answer was');
    assert.match(await d.text(`${point} [role="alert"]`), /Not now\. The decisions of the topic show it\. Your text is still here\./);
    await d.click(`${point} button[type="submit"]`);
    await h.gone(point);
    assert.deepEqual(s.read('D-002-loans').match(/user\. .*/g), ['user. First. And more.']);
  });
  await step(`${view}: a typed answer is saved, but the Gateway says otherwise: asking again finds it`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'In between.');
    const held = h.hold();
    await d.click(`${point} button[type="submit"]`);
    await (await held).between('GATEWAY_UPSTREAM_UNAVAILABLE');
    await d.has(`${point} [role="alert"], ${LEFT}`, 'Nobody knows');
    await d.look();
    await d.has(LEFT, 'Nobody knows whether this was saved');
    await d.click(`${LEFT} button`, 'Ask again');
    await d.toast('Added to the decisions of “Loans”.');
    await h.gone(LEFT);
    assert.equal(s.read('D-002-loans').match(/In between\./g).length, 1);
  });
  await step(`${view}: the decision was taken out again before somebody asks: nobody claims it is there`, async () => {
    await s.fresh(page);
    await s.deviate('Taken out');
    await h.topic();
    const held = h.hold();
    await d.click(`${PANEL} button`, 'Update design');
    await (await held).lose();
    await d.has(`${PANEL} [role="alert"], ${LEFT}`, 'Nobody knows');
    s.write('D-002-loans', LOANS.replace('One tool, one member.', 'One card.'));
    await d.look();
    await d.click(`${LEFT} button`, 'Ask again');
    await d.toast('it was changed or removed there since');
    assert.equal(await page.$eval('.toast', node => node.textContent.includes('Added to the decisions')), false);
  });
  await step(`${view}: another project comes on screen under an open dialog: nothing typed can end up there`, async () => {
    await s.fresh(page);
    await h.list(s.twin); // its list is known from now on
    await d.project(s.name);
    await d.click(ROW, 'Who may extend a loan?');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'For the first one.');
    await d.go({ project: s.twin });
    await page.waitForFunction(name => window.appState?.viewedProject === name, WAIT, s.twin);
    await h.noDialog();
    await d.has(ROW, 'Who may extend a loan?');
    await d.click(ROW, 'Who may extend a loan?');
    await page.waitForSelector(FIELD, WAIT);
    assert.equal(await h.value(FIELD), '');
    await page.keyboard.press('Escape');
    // The page of the topic, in both projects at the same question.
    const point = h.point('question:who-may-extend-a-loan');
    await d.go({ project: s.name, topic: 'D-002' });
    await page.waitForSelector(`${point} textarea`, WAIT);
    assert.equal(await h.value(`${point} textarea`), 'For the first one.');
    await d.go({ project: s.twin, topic: 'D-002' });
    await page.waitForFunction(selector => document.querySelector(selector) && !document.querySelector(`${selector} textarea`), WAIT, point);
    assert.equal(s.twinText(), LOANS);
  });
  await step(`${view}: without a connection nothing is claimed, and a second press sends nothing twice`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'No.');
    let sent = 0;
    const held = h.hold();
    await page.evaluate((selector) => {
      document.querySelector(`${selector} form`).requestSubmit();
      document.querySelector(`${selector} form`).requestSubmit();
    }, point);
    const { drop } = await held;
    d.answer = (request, url) => { if (url.endsWith('/answers')) sent += 1; return false; };
    await d.frames();
    assert.deepEqual([sent, await d.text(`${point} button[type="submit"]`)], [0, 'Saving…']);
    drop();
    await d.has(`${point} [role="alert"]`, 'Nobody knows yet whether this was saved');
    d.answer = null;
    await d.click(`${point} button[type="submit"]`);
    await h.gone(point);
    assert.equal(s.read('D-002-loans').match(/user\. No\./g).length, 1);
  });
  await step(`${view}: an answer that comes late changes nothing on screen, and names the project it is for`, async () => {
    await s.fresh(page);
    await h.topic();
    const point = h.point('question:may-a-loan-start-early');
    await d.click(`${point} button`, 'Answer');
    await page.type(`${point} textarea`, 'Late.');
    const held = h.hold();
    await d.click(`${point} button[type="submit"]`);
    const { go } = await held;
    await d.project(s.quiet);
    await d.tab('tasks');
    await d.isTab('tasks');
    go();
    await d.toast(`Added to the decisions of “Loans” in ${s.name}.`);
    await d.frames();
    await d.isTab('tasks');
    assert.equal(await page.evaluate(() => window.appState.viewedProject), s.quiet);
    assert.deepEqual(await page.evaluate(() => window.appState.tasks.length), 0, 'nor does the other board get its tasks');
    assert.match(s.read('D-002-loans'), /user\. Late\./);
    await h.topic();
    assert.equal(await page.$(LEFT), null);
  });
  await step(`${view}: a refusal that comes late is told too, and the text waits where it was typed`, async () => {
    await s.fresh(page);
    await h.list();
    await d.click(ROW, 'May a loan start early?');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Much later.');
    const held = h.hold();
    await d.click(`${DIALOG} button[type="submit"]`);
    const { go } = await held;
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.project(s.quiet);
    s.write('D-002-loans', LOANS.replace('One tool, one member.', 'Changed.'));
    go();
    await d.toast(`Your answer was not saved, for “Loans” in ${s.name}: May a loan start early?`);
    assert.equal(await page.evaluate(() => window.appState.viewedProject), s.quiet);
    await h.list();
    await d.click(ROW, 'May a loan start early?');
    await page.waitForSelector(FIELD, WAIT);
    assert.equal(await h.value(FIELD), 'Much later.');
    assert.ok(!s.read('D-002-loans').includes('Much later.'));
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-points-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const proxy = await stallingProxy(base);
      const views = [{ view: 'dashboard', base: proxy.base, prefix: '', name: 'library' }];
      const dir = bundleDir();
      const host = dir ? await pageHost(dir, base) : null;
      const at = host && `http://127.0.0.1:${host.address().port}`;
      if (host) {
        views.push({ view: 'Control UI page', base: at, prefix: 'p.', name: 'archive' });
        views.push({ view: 'light Control UI page', base: at, prefix: 'p.', name: 'garden', theme: 'light' });
      } else console.log('  skip - Control UI page: not built (npm run build:plugin)');
      try {
        for (const { view, name, ...where } of views) {
          const s = await seed(api, projects, name);
          s.proxy = where.prefix ? null : proxy;
          const page = await first.browser().newPage();
          await page.setViewport(WIDE);
          await instrument(page);
          const d = driver(page, { ...where, asked: [] });
          await page.setRequestInterception(true);
          page.on('request', (request) => {
            if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {});
          });
          page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
          await page.bringToFront();
          const h = helpers(d, s);
          for (const part of [collecting, answering, understanding, limits, failing]) await part(d, view, s, h);
          await page.close();
        }
      } finally {
        if (host) await close(host);
        await proxy.close();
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
