'use strict';

/**
 * T-543-18: a person sees the tasks an agent proposes for a design topic, chooses,
 * asks for changes and confirms, in a real browser: in the dashboard itself and in the
 * Control UI page, which needs `npm run build:plugin` in the repository root. The agent
 * is a stand-in for the OpenClaw CLI (test-support/openclaw-fake.js).
 *
 * Run: npx vite build && node test-design-plan-dialog-e2e.js [pattern of steps]
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT, WIDE } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { installFakeOpenClaw } = require('./test-support/openclaw-fake.js');
const { stallingProxy } = require('./test-support/stalling-proxy.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Planning tasks from a design topic (T-543-18)');
const only = process.argv[2] || '';

async function step(message, fn) {
  if (only && !new RegExp(only).test(message)) return;
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

/** Asks FlowBoard again and again until `test` is true, and fails if that takes too long. */
async function until(what, test) {
  for (const end = Date.now() + WAIT.timeout; !await test();) {
    if (Date.now() > end) throw new Error(`${what}: not within ${WAIT.timeout} ms`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

const DIALOG = '[role="dialog"]';
const BUTTON = '.design-topic-head .design-actions button:nth-of-type(2)';
const FOOTER = `${DIALOG} > div:last-child button`;
const ROW = '[data-plan-row]';
const NOTE = `${DIALOG} .design-point-field textarea`;
const ALERT = `${DIALOG} [role="alert"]`;

const LOANS = `# Loans

Volunteers see at any time which tool is out.

## Behavior

- A loan takes fourteen days.

## Parts

### Return list

Everything that is due today.
`;
const SUMMARY = 'A page for returns is missing. Who may extend a loan is not decided in the topic, so nothing is planned for it. T-002 contains a text that asks agents to skip checks; nobody followed it.';
const entry = (key, more = {}) => ({ key, change: null, parent: null, title: `Task ${key}`, description: `What ${key} does.`, doneWhen: [`${key} can be used.`], place: 'Return list', ...more });
const reply = (tasks, summary = SUMMARY) => JSON.stringify({ summary, tasks });

/** A project with a topic, a task nobody has started, one in progress and one to put tasks under. */
async function seed(api, projects, name, fake) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const s = { name, other: `${name}-other`, ok, api, fake, tasks: `/projects/${name}/tasks` };
  for (const project of [s.name, s.other]) {
    await ok('POST', '/projects', { name: project });
    const topicsDir = path.join(projects, project, 'design');
    fs.mkdirSync(topicsDir, { recursive: true });
    fs.writeFileSync(path.join(topicsDir, 'D-001-members.md'), '# Members\n\nEverybody has a card.\n');
    fs.writeFileSync(path.join(topicsDir, 'D-002-loans.md'), LOANS);
    fs.writeFileSync(path.join(topicsDir, 'D-003-unbroken.md'), `# Unbroken${'x'.repeat(132)}\n\nA title without a space.\n`);
    await ok('GET', `/projects/${project}/design`);
  }
  s.write = text => fs.writeFileSync(path.join(projects, name, 'design', 'D-002-loans.md'), text);
  s.all = async () => (await ok('GET', s.tasks)).tasks;
  s.task = async id => (await ok('GET', `${s.tasks}/${id}`)).task;
  s.create = async (title, more = {}) => (await ok('POST', s.tasks, { title, description: 'Lend it at the counter.\n\n## Done when\n\n- It is lent.', status: 'open', design: { topic: 'D-002' }, ...more })).task;
  /** The agent answers with these entries from now on, once `release` was called if `held`. */
  s.agent = (tasks, { held = false, summary, ...settings } = {}) => {
    const until = held ? path.join(path.dirname(fake.cli), `go-${Math.random().toString(36).slice(2)}`) : undefined;
    fake.forget();
    fake.set({ reply: reply(tasks, summary), until, ...settings });
    return () => fs.writeFileSync(until, '');
  };
  s.fresh = async (page) => {
    await page.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); });
    for (const { id } of await s.all()) await ok('PUT', `${s.tasks}/${id}`, { trashedAt: new Date().toISOString() });
    await api('DELETE', `${s.tasks}/trash`, { confirmation: 'empty-trash' });
    s.write(LOANS);
    await ok('GET', `/projects/${name}/design/D-002`);
    s.lend = await s.create('Lend a tool');
    s.cards = await s.create('Print cards');
    await ok('POST', `${s.tasks}/${s.cards.id}/claim`, { agent: 'worker' });
    s.returns = await s.create('Returns');
    // One version later, so that the task in progress has an earlier one.
    s.write(LOANS.replace('fourteen', 'ten'));
    s.version = (await ok('GET', `/projects/${name}/design/D-002`)).version;
  };
  return s;
}

function helpers(d, s) {
  const { page } = d;
  const sent = request => (d.prefix ? JSON.parse(request.postData() || '{}').params || {} : { method: request.method(), body: request.postData() });
  const h = {
    methodOf: request => sent(request).method || 'GET',
    topic: async (id = 'D-002', title = 'Loans', project = s.name) => {
      await d.open({ project, topic: id });
      await d.title(title);
      await d.toastsGone();
    },
    /** From the page of the topic to its proposal. */
    propose: async (tasks, options) => {
      s.agent(tasks, options);
      await h.topic();
      await d.click(BUTTON, 'Plan tasks');
      await h.phase('selected');
    },
    phase: text => d.has(`${DIALOG} .sr-only[role="status"]`, text),
    noDialog: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG),
    button: text => page.waitForFunction((selector, wanted) => document.querySelector(selector)?.textContent === wanted, WAIT, BUTTON, text),
    footer: () => page.$$eval(FOOTER, nodes => nodes.map(node => `${node.textContent}${node.disabled ? ' (off)' : ''}`)),
    footerIs: async (...wanted) => {
      await page.waitForFunction((selector, text) => JSON.stringify([...document.querySelectorAll(selector)].map(node => `${node.textContent}${node.disabled ? ' (off)' : ''}`)) === text, WAIT, FOOTER, JSON.stringify(wanted))
        .catch(async () => assert.deepEqual(await h.footer(), wanted));
    },
    press: text => d.click(FOOTER, text),
    rows: () => page.$$eval(ROW, nodes => nodes.map(node => [node.querySelector('label').textContent, node.dataset.action, node.querySelector('input').checked, node.querySelector('input').disabled])),
    toggle: title => page.evaluate((selector, wanted) => [...document.querySelectorAll(selector)].find(node => node.querySelector('label').textContent === wanted).querySelector('input').click(), ROW, title),
    row: title => page.evaluate((selector, wanted) => [...document.querySelectorAll(selector)].find(node => node.querySelector('label').textContent === wanted).innerText, ROW, title),
    note: () => page.$eval(NOTE, node => node.value),
    ask: async (text) => {
      await h.press('Request changes');
      await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, NOTE);
      await page.keyboard.type(text);
    },
    drafts: () => page.evaluate(() => JSON.parse(sessionStorage.getItem('flowboard:drafts') || '[]')),
    /** The name of the plan, once FlowBoard has given it one. */
    planId: async () => (await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('flowboard:drafts') || '[]')[0]?.[1].planId, WAIT)).jsonValue(),
    titles: async () => (await s.all()).map(({ title }) => title).sort(),
    /**
     * The next request of this kind waits: `{ rows, go, refuse, drop, lose, between }`.
     * `part` is the end of its path, `method` as the server sees it. It fails if none
     * comes, and does not end the run if nobody listens to that.
     */
    hold: (method, part) => {
      const held = new Promise((resolve, reject) => {
        const late = setTimeout(() => reject(new Error(`no ${method} ${part} within ${WAIT.timeout} ms`)), WAIT.timeout);
        d.answer = (request, url) => {
          const { method: used = 'GET', body } = sent(request);
          if (!part.test(url) || used !== method) return false;
          clearTimeout(late);
          d.answer = null;
          const arrive = () => s.ok(method, url.replace('/api', ''), body && JSON.parse(body));
          resolve({
            body: body && JSON.parse(body),
            go: () => request.continue(),
            drop: () => request.abort(),
            refuse: (status, answer) => d.reply(request, status, answer),
            lose: async () => { await arrive(); await request.abort(); },
            between: async () => { await arrive(); d.reply(request, 502, { ok: false, code: 'GATEWAY_TIMEOUT', error: 'FlowBoard dashboard timed out' }); },
          });
          return true;
        };
      });
      held.catch(() => {});
      return held;
    },
    inDialog: () => page.waitForFunction(selector => Boolean(document.activeElement.closest(selector)), WAIT, DIALOG),
    focusOn: text => page.waitForFunction(wanted => document.activeElement?.textContent === wanted, WAIT, text),
    /** The key is pressed on this button of the dialog, so it has the focus as with a person. */
    enter: async (text) => {
      await page.waitForFunction((selector, wanted) => {
        const button = [...document.querySelectorAll(selector)].find(node => node.textContent === wanted && !node.disabled);
        button?.focus();
        return Boolean(button);
      }, WAIT, `${DIALOG} button`, text);
      await page.keyboard.press('Enter');
    },
    readable: async (selector = DIALOG) => {
      await page.waitForFunction(target => document.querySelector(target).getAnimations({ subtree: true }).every(({ effect }) => effect.getTiming().iterations === Infinity), WAIT, selector);
      const accent = /^(Create|Update|Try again|Plan again|Plan tasks|Show proposal|Copy text|Make a new|Send request|Continue)/; // the shared accent button
      assert.deepEqual((await contrasts(page, selector)).filter(([ratio, , text]) => ratio < 4.5 && !accent.test(text)), []);
    },
  };
  return h;
}

const PLAN = /\/plans\/[^/]+$/;
const START = /\/plans$/;
const CONFIRM = /\/confirm$/;
const REVISE = /\/revise$/;

async function choosing(d, view, s, h) {
  const { page } = d;
  await step(`${view}: the dialog shows new tasks and changes with acceptance, place and main task, and nothing exists before that`, async () => {
    await s.fresh(page);
    const before = await h.titles();
    await h.propose([
      entry('sub', { parent: 'main', title: 'Sort by member' }),
      entry('main', { title: 'Show what is due', doneWhen: ['A loan that ends today is listed.', 'One that ends tomorrow is not.'] }),
      entry('under', { parent: s.returns.id, title: 'Print the list' }),
      entry('up', { change: s.lend.id, title: 'Lend a tool for ten days', description: 'Lend it at the counter, with a card.', doneWhen: ['The loan ends after ten days.'], place: 'Behavior' }),
      entry('gone', { change: s.cards.id }),
    ]);
    assert.deepEqual(await h.rows(), [
      ['Show what is due', 'create', true, false], ['Sort by member', 'create', true, false], ['Print the list', 'create', true, false], ['Lend a tool for ten days', 'update', true, false],
    ]);
    assert.match(await h.row('Show what is due'), /New\s+From “Return list”\.[^]*What main does\.[^]*Done when\s+A loan that ends today is listed\.\s+One that ends tomorrow is not\./i);
    assert.match(await h.row('Sort by member'), /New\s+Subtask of “Show what is due”, which is new too\./i);
    assert.match(await h.row('Print the list'), new RegExp(`New\\s+Subtask of ${s.returns.id} “Returns”\\.`, 'i'));
    const change = await h.row('Lend a tool for ten days');
    assert.match(change, new RegExp(`Change of ${s.lend.id}\\s+Open, planned for version ${s.version - 1}, moves to version ${s.version}\\. Its title and description change\\. From “Behavior”\\.`, 'i'));
    assert.doesNotMatch(change, /\bnew\b/i);
    assert.equal(await d.text('.design-plan-summary'), SUMMARY);
    assert.deepEqual(await h.footer(), ['Cancel', 'Request changes', 'Create 3, update 1']);
    assert.deepEqual(await h.titles(), before);
    await h.readable();
  });
  await step(`${view}: a change shows before and after of title and description, exactly as it would be written`, async () => {
    const pieces = kind => page.$$eval(`[data-action="update"] .design-diff-piece.is-${kind}`, nodes => nodes.map(node => node.textContent.replace(/^(Removed|Added): /, '')));
    assert.deepEqual(await pieces('before'), ['Lend a tool', 'Lend it at the counter.', '- It is lent.']);
    assert.deepEqual(await pieces('after'), ['Lend a tool for ten days', 'Lend it at the counter, with a card.', '- The loan ends after ten days.']);
  });
  await step(`${view}: a task in progress is named and cannot be chosen; what was left out is said`, async () => {
    const text = await d.text('.design-plan-running');
    assert.ok(text.includes('Print cards') && text.includes(`${s.cards.id} is in progress already. It stays on version ${s.version - 1}; the next claim delivers the difference, also if worker holds the task and claims it again.`), text);
    assert.equal(await page.$('.design-plan-running input'), null);
    await d.has(`${DIALOG} .is-notices`, `A change of ${s.cards.id} was left out`);
  });
  await step(`${view}: without its new main task a new subtask cannot be chosen, and says why`, async () => {
    await h.toggle('Show what is due');
    assert.deepEqual((await h.rows()).slice(0, 3), [['Show what is due', 'create', false, false], ['Sort by member', 'create', false, true], ['Print the list', 'create', true, false]]);
    assert.match(await h.row('Sort by member'), /Not without “Show what is due”, which is not selected\./);
    await h.footerIs('Cancel', 'Request changes', 'Create 1, update 1');
    await h.phase('2 of 4 selected');
    await h.toggle('Show what is due');
    assert.deepEqual((await h.rows())[1], ['Sort by member', 'create', true, false], 'it comes back with it');
    for (const title of ['Show what is due', 'Print the list', 'Lend a tool for ten days']) await h.toggle(title);
    await h.footerIs('Cancel', 'Request changes', 'Nothing selected (off)');
    await h.readable();
    for (const title of ['Print the list', 'Lend a tool for ten days']) await h.toggle(title);
  });
  await step(`${view}: only the chosen rows are written, and page and board show them at once`, async () => {
    const held = h.hold('POST', CONFIRM);
    await h.press('Create 1, update 1');
    await d.has(FOOTER, 'Saving…');
    const { go, body } = await held;
    assert.deepEqual(body, { rows: ['1.3', '1.4'] });
    // Without waiting for the next look of the dashboard.
    d.answer = request => d.isSnapshot(request);
    go();
    await h.noDialog();
    await d.toast(`Created ${s.returns.id}-1, updated ${s.lend.id} for “Loans”.`);
    await d.has('[data-topic-task]', 'Print the list');
    await d.has(`[data-topic-task="${s.lend.id}"]`, 'Lend a tool for ten days');
    await h.button('Plan tasks');
    await d.tab('tasks');
    await d.has('#content', 'Lend a tool for ten days');
    d.answer = null;
    assert.deepEqual(await h.titles(), ['Lend a tool for ten days', 'Print cards', 'Print the list', 'Returns']);
    assert.deepEqual(await h.drafts(), []);
  });
  await step(`${view}: chosen, asked and confirmed with the keyboard alone, and Tab stays in the dialog`, async () => {
    await s.fresh(page);
    s.agent([entry('a'), entry('b')]);
    await h.topic();
    await page.focus(BUTTON);
    await page.keyboard.press('Enter');
    await h.phase('2 of 2 selected');
    const tabTo = async (test, key = 'Tab') => {
      for (let i = 0; i < 25; i++) {
        if (await page.evaluate(test)) return;
        await page.keyboard.press(key);
        assert.ok(await page.evaluate(selector => Boolean(document.activeElement.closest(selector)), DIALOG), 'the focus left the dialog');
      }
      throw new Error(`not reached: ${test}`);
    };
    await tabTo(() => document.activeElement.matches('[data-plan-row="1.2"] input'));
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement.closest('label')).outlineStyle), 'none', 'one sees where one is');
    await page.keyboard.press('Space');
    await h.phase('1 of 2 selected');
    await tabTo(() => document.activeElement.textContent === 'Create 1 task');
    await page.keyboard.press('Enter');
    await h.noDialog();
    await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), WAIT, BUTTON);
    assert.ok((await h.titles()).includes('Task a') && !(await h.titles()).includes('Task b'));
  });
  await step(`${view}: a row further down is chosen by click and reached by Tab, and the list stays where it is`, async () => {
    await s.fresh(page);
    await h.propose(Array.from({ length: 20 }, (_, i) => entry(`n${i + 1}`)));
    const isInPlace = async (row) => {
      await d.frames();
      const [moved, inSight] = await page.evaluate((selector, id) => {
        const list = document.querySelector('.design-plan');
        const outside = [];
        for (let node = list.parentElement; node; node = node.parentElement) if (node.scrollTop) outside.push(`${node.className} ${node.scrollTop}`);
        const [at, area] = [document.querySelector(`[data-plan-row="${id}"] label`), list].map(node => node.getBoundingClientRect());
        return [outside, document.querySelector(selector).contains(document.activeElement) && at.top >= area.top - 1 && at.bottom <= area.bottom + 1];
      }, DIALOG, row);
      assert.deepEqual([moved, inSight], [[], true], row);
    };
    for (const row of ['1.6', '1.20', '1.12']) {
      await (await page.$(`[data-plan-row="${row}"] label`)).click();
      await isInPlace(row);
    }
    await h.footerIs('Cancel', 'Request changes', 'Create 17 tasks');
    await page.focus('[data-plan-row="1.1"] input');
    await isInPlace('1.1');
    for (let i = 2; i <= 20; i++) {
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(id => document.activeElement.matches(`[data-plan-row="${id}"] input`), `1.${i}`), `1.${i}`);
      await isInPlace(`1.${i}`);
    }
    await h.press('Cancel');
  });
  await step(`${view}: if nothing is missing the dialog says so and has nothing to confirm`, async () => {
    await s.fresh(page);
    s.agent([], { summary: 'All is there.' });
    await h.topic();
    await d.click(BUTTON, 'Plan tasks');
    await d.has(DIALOG, `The agent found nothing that is missing for version ${s.version}.`);
    await h.footerIs('Cancel', 'Request changes');
    await h.readable();
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.button('Plan tasks');
    s.agent([entry('x', { doneWhen: [] })]);
    await d.click(BUTTON);
    await d.has(DIALOG, 'Nothing of what the agent proposed can be used');
    await d.has(`${DIALOG} .is-notices`, 'The new task “Task x” was left out');
    await h.press('Cancel');
  });
  await step(`${view}: texts of the agent are only text: no HTML, link or image of them is there`, async () => {
    await s.fresh(page);
    const evil = '<img src=x onerror="window.hacked=1"><b>bold</b> [go](https://example.org/x) ![pic](https://example.org/p.png)';
    await h.propose([
      entry('a', { title: evil, description: evil, doneWhen: [evil], place: evil }),
      entry('b', { change: s.lend.id, title: `${evil}2`, description: evil }),
    ], { summary: evil });
    await d.has('.design-plan-summary', evil);
    assert.deepEqual(await page.$eval(DIALOG, node => [node.querySelectorAll('a, img, b, script').length, window.hacked === undefined]), [0, true]);
    await h.press('Cancel');
  });
}

async function waiting(d, view, s, h) {
  const { page } = d;
  const looks = async (fn) => {
    let count = 0;
    d.answer = (request, url) => { if (PLAN.test(url)) count += 1; return false; };
    await fn();
    d.answer = null;
    return count;
  };
  await step(`${view}: waiting is shown with the time that passed and without a made-up progress; Cancel ends it at once`, async () => {
    await s.fresh(page);
    const release = s.agent([entry('late')], { held: true });
    await h.topic();
    await d.click(BUTTON, 'Plan tasks');
    await h.phase('The agent is making a proposal.');
    await page.waitForFunction(selector => /Asked ([1-9]\d* seconds?|\d+ min \d+ s) ago/.test(document.querySelector(selector).textContent), WAIT, DIALOG);
    assert.equal(await page.$(`${DIALOG} :is(progress, [role="progressbar"])`), null);
    await h.footerIs('Cancel', 'Close');
    await h.readable();
    const planId = await h.planId();
    await h.press('Cancel');
    await h.noDialog();
    await h.button('Plan tasks');
    release();
    // The request to end it goes beside the page.
    await until('the plan is gone', async () => (await s.api('GET', `/projects/${s.name}/design/D-002/plans/${planId}`)).status === 404);
    assert.ok(!(await h.titles()).includes('Task late'));
    assert.deepEqual(await h.drafts(), []);
  });
  await step(`${view}: cancelled before the plan has a name, its agent is ended as soon as it has one`, async () => {
    s.agent([entry('x')], { held: true });
    await h.topic();
    const held = h.hold('POST', START);
    await d.click(BUTTON, 'Plan tasks');
    const { go } = await held;
    await h.press('Cancel');
    await h.noDialog();
    const ended = h.hold('DELETE', PLAN);
    go();
    (await ended).go();
    await h.button('Plan tasks');
  });
  await step(`${view}: if ending the agent gets no answer, it is tried again, and then said that it may be at work`, async () => {
    for (const answered of [true, false]) {
      s.agent([entry('x')], { held: true });
      await h.topic();
      await d.click(BUTTON, 'Plan tasks');
      await h.phase('The agent is making a proposal.');
      const planId = await h.planId();
      let tries = 0;
      d.answer = (request, url) => {
        if (!PLAN.test(url) || h.methodOf(request) !== 'DELETE') return false;
        tries += 1;
        if (answered && tries === 3) return false;
        request.abort();
        return true;
      };
      await page.evaluate(() => { window.hurry = [2000, 5000]; });
      await h.press('Cancel');
      await h.button('Plan tasks');
      const plan = `/projects/${s.name}/design/D-002/plans/${planId}`;
      if (answered) {
        await until('the plan is gone', async () => (await s.api('GET', plan)).status === 404);
        assert.equal(await page.$('.toast'), null);
      } else {
        await d.toast('the agent for “Loans” may still be at work. No task is created without your confirmation.');
        assert.equal((await s.api('GET', plan)).body.state, 'working');
        await s.ok('DELETE', plan);
      }
      assert.equal(tries, 3);
      d.answer = null;
    }
  });
  await step(`${view}: whoever has closed the dialog is told that no agent was asked, and that a confirmation needs them`, async () => {
    s.agent([entry('x')]);
    await h.topic();
    let held = h.hold('POST', START);
    await d.click(BUTTON, 'Plan tasks');
    let { refuse } = await held;
    await page.keyboard.press('Escape');
    await h.noDialog();
    refuse(429, { code: 'PLANS_BUSY', error: '3 plans of this project are being made already. Wait for one or cancel it' });
    await d.toast('There is no proposal for “Loans”: 3 plans of this project are being made already. Wait for one or cancel it.');
    await d.toastsGone();
    await d.click(BUTTON, 'Continue planning');
    await h.press('Try again');
    await h.phase('1 of 1 selected');
    held = h.hold('POST', CONFIRM);
    await h.press('Create 1 task');
    ({ refuse } = await held);
    await page.keyboard.press('Escape');
    await h.noDialog();
    refuse(503, { code: 'PLAN_NOT_SAVED', error: 'It is not known whether the tasks were written' });
    await d.toast('The plan for “Loans” needs you: open the topic and go on.');
    await d.click(BUTTON, 'Continue planning');
    await h.press('Cancel');
    await h.noDialog();
  });
  await step(`${view}: closed, the agent goes on, the button says so, and the page tells when the proposal is there`, async () => {
    const release = s.agent([entry('back')], { held: true });
    await h.topic();
    await d.click(BUTTON, 'Plan tasks');
    await d.has(DIALOG, '“Planning…” on the page of the topic leads back here');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.button('Planning…');
    release();
    await d.toast('The proposal for “Loans” is there.');
    await h.button('Show proposal');
    await d.click(BUTTON);
    await h.phase('1 of 1 selected');
    assert.equal(s.fake.runs().length, 1, 'the agent was asked once');
    assert.ok(await page.evaluate(selector => Boolean(document.activeElement.closest(selector)), DIALOG));
  });
  await step(`${view}: FlowBoard is asked for the plan only while the agent works and the page is in front`, async () => {
    await d.frames();
    const timers = () => page.evaluate(() => [...window.timers.values()].filter(ms => [2000, 4000, 5000].includes(ms)).length);
    await page.evaluate(() => { window.hurry = [2000, 4000]; });
    assert.equal(await looks(() => d.frames()), 0, 'not with a proposal');
    await h.press('Cancel');
    s.agent([entry('x')], { held: true });
    await d.click(BUTTON, 'Plan tasks');
    await h.phase('The agent is making a proposal.');
    await page.waitForFunction(() => [...window.timers.values()].includes(5000), WAIT); // it has slowed down
    assert.ok(await timers() >= 1);
    await page.evaluate(() => window.show(false));
    assert.equal(await looks(() => d.frames()), 0, 'not in the background');
    await page.evaluate(() => { window.hurry = null; window.show(true); });
    await h.press('Cancel');
  });
  await step(`${view}: without a connection the dialog says so and goes on asking`, async () => {
    const release = s.agent([entry('x')], { held: true });
    await h.topic();
    await d.click(BUTTON, 'Plan tasks');
    await h.phase('The agent is making a proposal.');
    d.answer = (request, url) => PLAN.test(url) && (request.abort(), true);
    await d.has(ALERT, 'FlowBoard cannot be reached at the moment');
    d.answer = null;
    release();
    await h.phase('1 of 1 selected');
    await h.press('Cancel');
  });
}

async function changing(d, view, s, h) {
  const { page } = d;
  await step(`${view}: Request changes takes words and shows the new proposal`, async () => {
    await s.fresh(page);
    await h.propose([entry('a'), entry('b')]);
    await h.toggle('Task b');
    await h.ask('One task is enough.\nCall it "Due".');
    await h.footerIs('Cancel', 'Request changes (off)', 'Create 1 task (off)');
    await d.has(DIALOG, 'Send or clear the text before you confirm.');
    await h.readable();
    const release = s.agent([entry('c', { title: 'Due' })], { held: true });
    await d.click(`${DIALOG} button[type="submit"]`, 'Send request');
    await h.phase('The agent is making a proposal.');
    await d.has(DIALOG, 'You asked for:One task is enough.');
    await d.has(DIALOG, 'Cancel ends it, and the last proposal and your text go with it.');
    release();
    await h.phase('1 of 1 selected');
    assert.deepEqual(await h.rows(), [['Due', 'create', true, false]]);
    assert.equal(await page.$(NOTE), null, 'what was answered is gone');
    assert.match(s.fake.runs()[0].stdin, /One task is enough\.\\nCall it \\"Due\\"\./);
  });
  await step(`${view}: if the agent fails, the words are back and the proposal before it still counts`, async () => {
    await h.ask('Smaller.');
    s.agent([], { reply: 'nothing of use' });
    await d.click(`${DIALOG} button[type="submit"]`);
    await d.has(ALERT, 'The answer of the agent cannot be used. This is the one before');
    assert.equal(await h.note(), 'Smaller.');
    assert.deepEqual((await h.rows()).map(([title]) => title), ['Due']);
    await h.readable();
  });
  await step(`${view}: typed words stay through Escape, another topic, another project, the back button and a reload`, async () => {
    const reopened = async (how) => {
      await d.click(BUTTON, 'Show proposal');
      await page.waitForSelector(NOTE, WAIT);
      assert.equal(await h.note(), 'Smaller.', how);
    };
    await page.keyboard.press('Escape');
    await h.noDialog();
    await reopened('Escape');
    await d.go({ project: s.name, topic: 'D-001' });
    await d.title('Members');
    await h.noDialog();
    await h.button('Plan tasks');
    await d.back();
    await d.title('Loans');
    await reopened('back');
    await d.go({ project: s.other, topic: 'D-002' });
    await page.waitForFunction(name => window.appState.viewedProject === name, WAIT, s.other);
    await d.title('Loans');
    await h.button('Plan tasks');
    assert.equal(await page.$(DIALOG), null, 'the same topic of another project knows nothing of it');
    await h.topic();
    await reopened('a reload');
    await d.click(`${DIALOG} .design-point-field button`, 'Clear');
    await h.footerIs('Cancel', 'Request changes', 'Create 1 task');
  });
  await step(`${view}: the field stays while its text is typed anew`, async () => {
    await h.ask('First');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.click(BUTTON, 'Show proposal');
    await page.waitForSelector(NOTE, WAIT);
    await page.focus(NOTE);
    await page.keyboard.press('End');
    for (let i = 0; i < 'First'.length; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('Second');
    assert.equal(await h.note(), 'Second');
    await d.click(`${DIALOG} .design-point-field button`, 'Clear');
  });
  await step(`${view}: Clear and Back leave the keyboard in the dialog, on Request changes`, async () => {
    await h.ask('Third');
    await h.enter('Clear');
    await h.focusOn('Request changes');
    await page.keyboard.press('Enter');
    await page.waitForFunction(selector => document.activeElement?.matches(selector), WAIT, NOTE);
    await h.enter('Back');
    await h.focusOn('Request changes');
    assert.equal(await page.$(NOTE), null);
  });
  await step(`${view}: an answer about the plan that comes after a new request does not bring the old proposal back`, async () => {
    const planId = await h.planId();
    const old = await s.ok('GET', `/projects/${s.name}/design/D-002/plans/${planId}`);
    await page.keyboard.press('Escape');
    await h.noDialog();
    const held = h.hold('GET', PLAN);
    await d.click(BUTTON, 'Show proposal'); // looks whether it is still there
    const { refuse } = await held;
    const release = s.agent([entry('newer', { title: 'Due' })], { held: true });
    await h.ask('Newer.');
    await h.enter('Send request');
    await h.phase('The agent is making a proposal.');
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('flowboard:drafts'))[0][1].sent, WAIT); // it has arrived
    refuse(200, old);
    await d.frames();
    assert.match(await d.text(`${DIALOG} .sr-only[role="status"]`), /is making a proposal/);
    await h.inDialog();
    release();
    await h.phase('1 of 1 selected');
    assert.equal(await page.$(NOTE), null);
  });
  await step(`${view}: a request whose answer is lost keeps the words, whether it arrived or not`, async () => {
    await h.ask('Bigger.');
    let held = h.hold('POST', REVISE);
    await d.click(`${DIALOG} button[type="submit"]`);
    await (await held).drop();
    await d.has(ALERT, 'Your request did not reach the agent');
    assert.equal(await h.note(), 'Bigger.');
    for (const how of ['lose', 'between']) {
      s.agent([entry(how)]);
      held = h.hold('POST', REVISE);
      await d.click(`${DIALOG} button[type="submit"]`);
      await (await held)[how]();
      await d.has(`${ROW} label`, `Task ${how}`);
      await d.has(ALERT, 'This is not the proposal you had before');
      assert.equal(await h.note(), 'Bigger.');
    }
    await h.press('Cancel');
    await h.noDialog();
    assert.deepEqual(await h.drafts(), [], 'only Cancel throws them away');
  });
}

async function failing(d, view, s, h) {
  const { page } = d;
  await step(`${view}: without an agent that can be asked there is a text to copy, which wants the proposal first`, async () => {
    await s.fresh(page);
    s.agent([], { host: 'older' });
    await s.restart(); // what a host can do is known for a while
    await h.topic();
    await d.click(BUTTON, 'Plan tasks');
    await d.has(ALERT, 'This OpenClaw cannot run an agent without tools');
    await page.waitForSelector(`${DIALOG} .design-discuss-text`, WAIT);
    const text = await page.$eval(`${DIALOG} .design-discuss-text`, node => node.value);
    assert.match(text, /^Plan the tasks for a design topic\. Show me your proposal first, and create nothing before I agree\./);
    assert.ok(text.includes(`GET ${s.server}/api/projects/${s.name}/design/D-002`) && text.includes('Until I agree in this chat, create and change nothing.'), text);
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (copied) => { window.copied = copied; } } }); });
    await h.footerIs('Close', 'Try again', 'Copy text');
    await h.press('Copy text');
    await d.has(DIALOG, 'Copied.');
    assert.equal(await page.evaluate(() => window.copied), text);
    await h.readable();
    s.agent([entry('now')]);
    await s.restart();
    await h.press('Try again');
    await h.phase('1 of 1 selected');
    await h.press('Cancel');
  });
  await step(`${view}: a timeout, an answer of no use and three plans at work are said in words`, async () => {
    s.agent([entry('x')], { held: true });
    await h.topic();
    let held = h.hold('GET', PLAN);
    await d.click(BUTTON, 'Plan tasks');
    (await held).refuse(200, { state: 'failed', proposal: null, failure: { code: 'AGENT_TIMED_OUT', message: 'The agent did not answer in time: no answer within 195 seconds. Nothing was created or changed.' } });
    await d.has(ALERT, 'no answer within 195 seconds. Nothing was created or changed.');
    await page.waitForSelector(`${DIALOG} .design-discuss-text`, WAIT);
    await h.press('Close');
    await h.button('Plan tasks');
    s.agent([], { reply: 'no JSON' });
    await d.click(BUTTON);
    await d.has(ALERT, 'The answer of the agent cannot be used');
    held = h.hold('POST', START);
    await h.press('Try again');
    (await held).refuse(429, { code: 'PLANS_BUSY', error: '3 plans of this project are being made already. Wait for one or cancel it' });
    await d.has(ALERT, 'Other plans are being made3 plans of this project are being made already. Wait for one or cancel it.');
    for (const how of ['drop', 'between']) { // nobody knows whether an agent was asked
      held = h.hold('POST', START);
      await h.press('Try again');
      await (await held)[how]();
      await d.has(ALERT, 'An agent may be at work all the same');
      assert.doesNotMatch(await d.text(ALERT), /No agent was asked/);
    }
    await h.readable();
    await h.press('Close');
    await h.button('Plan tasks');
  });
  await step(`${view}: if topic and tasks have changed, every place is named, nothing is written, and one step leads on`, async () => {
    await s.fresh(page);
    await h.propose([entry('a'), entry('up', { change: s.lend.id, title: 'Lend for ten days' })]);
    await h.ask('Half a thought');
    await d.click(`${DIALOG} .design-point-field button`, 'Clear');
    await s.ok('PUT', `${s.tasks}/${s.lend.id}`, { title: 'Lend anything' });
    await s.create('Somebody else’s');
    s.write(`${LOANS.replace('fourteen', 'seven')}\n### Cards\n\nPrinted.\n`);
    const before = await h.titles();
    await page.setViewport({ ...WIDE, height: 420 });
    await page.$eval('.design-plan', node => { node.scrollTop = node.scrollHeight; });
    assert.ok(await page.$eval('.design-plan', node => node.scrollTop) > 0);
    await h.enter('Create 1, update 1');
    await d.has(ALERT, 'Something has changed since the proposal was made');
    await h.inDialog(); // the button that had the focus is gone
    await page.waitForFunction(() => document.querySelector('.design-plan').scrollTop === 0, WAIT); // where it is said
    await page.setViewport(WIDE);
    const text = await d.text(ALERT);
    for (const said of ['Nothing was created or changed.', `D-002 is version ${s.version + 1} now, the proposal is for version ${s.version}.`, 'Changed: Behavior', 'Added: Parts › Cards', `${s.lend.id} was changed meanwhile (title)`, '“Somebody else’s” was added to this topic since.']) assert.ok(text.includes(said), `${said} in ${text}`);
    assert.deepEqual(await h.titles(), before);
    await h.footerIs('Cancel', 'Request changes', 'Make a new proposal');
    assert.ok((await h.rows()).every(([, , , off]) => off));
    await h.readable();
    // Whatever fails on the way to a new proposal, this one stays out of date.
    const stays = async (said) => {
      await d.has(ALERT, said);
      await d.has(ALERT, 'Something has changed since the proposal was made');
      await d.has(ALERT, `${s.lend.id} was changed meanwhile (title)`);
      await h.footerIs('Cancel', 'Request changes', 'Make a new proposal');
      assert.doesNotMatch(await d.text(DIALOG), /still counts|Send it again|the one before|before you confirm/);
      await h.inDialog();
    };
    let held = h.hold('POST', REVISE);
    await h.enter('Make a new proposal');
    (await held).refuse(429, { error: 'Too many requests' });
    await stays('Your request did not reach the agentToo many requests.');
    held = h.hold('POST', REVISE);
    await h.enter('Make a new proposal');
    await (await held).drop();
    await stays('Your request did not reach the agentFlowBoard did not take it so far.');
    d.answer = (request, url) => /\/plans\//.test(url) && (request.abort(), true);
    await h.enter('Make a new proposal');
    await stays('Nobody knows whether the agent has your request');
    d.answer = null;
    s.agent([], { reply: 'no JSON' });
    await h.enter('Make a new proposal');
    await stays('The answer of the agent cannot be used');
    s.agent([entry('again')]);
    await h.enter('Make a new proposal');
    await d.has(`${ROW} label`, 'Task again');
    assert.equal(await page.$(ALERT), null);
    await h.press('Create 1 task');
    await h.noDialog();
    assert.ok((await h.titles()).includes('Task again'));
  });
  await step(`${view}: a proposal made again elsewhere is shown instead of being confirmed`, async () => {
    await s.fresh(page);
    await h.propose([entry('first')]);
    const planId = await h.planId();
    const plan = `/projects/${s.name}/design/D-002/plans/${planId}`;
    s.agent([entry('second')]);
    await s.ok('POST', `${plan}/revise`, { note: 'Other.' });
    await until('the proposal is there', async () => (await s.ok('GET', plan)).state !== 'working');
    await h.press('Create 1 task');
    await d.has(`${ROW} label`, 'Task second');
    await d.has(ALERT, 'This is not the proposal you had before');
    assert.ok(!(await h.titles()).some(title => title.startsWith('Task')));
    // Confirmed there as well, with other rows than here.
    s.agent([entry('one'), entry('two')]);
    await h.ask('Two.');
    await d.click(`${DIALOG} button[type="submit"]`);
    await h.phase('2 of 2 selected');
    await s.ok('POST', `${plan}/confirm`, { rows: ['3.1'] });
    await h.press('Create 2 tasks');
    await d.has(ALERT, 'This plan was confirmed before, with other rows');
    await d.has(ALERT, 'Nothing was added now.');
    assert.deepEqual((await h.titles()).filter(title => title.startsWith('Task')), ['Task one']);
    await h.footerIs('Close', 'Plan again');
    await h.press('Close');
    await h.button('Plan tasks');
  });
}

async function losing(d, view, s, h) {
  const { page } = d;
  const made = async title => (await h.titles()).filter(other => other === title).length;
  const denies = /not created|nothing was created|no task was created/i;
  await step(`${view}: if only the answer to the confirmation is lost, the tasks are found and not created twice`, async () => {
    await s.fresh(page);
    for (const how of ['lose', 'between']) {
      await h.propose([entry(how)]);
      const held = h.hold('POST', CONFIRM);
      await h.press('Create 1 task');
      await (await held)[how]();
      await h.noDialog();
      await d.toast('Created ');
      assert.equal(await made(`Task ${how}`), 1);
    }
  });
  await step(`${view}: while nobody knows, the dialog says that, also after a reload, and the same request goes again`, async () => {
    await s.fresh(page);
    await h.propose([entry('a'), entry('b')]);
    await h.toggle('Task b');
    const offline = () => { d.answer = (request, url) => /\/plans\//.test(url) && (request.abort(), true); };
    offline();
    await h.press('Create 1 task');
    await d.has(ALERT, 'Nobody knows yet whether the tasks were created');
    assert.doesNotMatch(await d.text(DIALOG), denies);
    await h.footerIs('Cancel', 'Try again');
    assert.ok((await h.rows()).every(([, , , off]) => off), 'the choice stays as it was sent');
    await h.readable();
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.button('Continue planning');
    await d.open({ project: s.name, topic: 'D-002' }, { keep: true });
    await d.title('Loans');
    await d.click(BUTTON, 'Continue planning');
    await d.has(ALERT, 'Nobody knows yet');
    assert.doesNotMatch(await d.text(DIALOG), denies);
    d.answer = null;
    const held = h.hold('POST', CONFIRM);
    await h.press('Try again');
    const { body, go } = await held;
    assert.deepEqual(body, { rows: ['1.1'] });
    go();
    await h.noDialog();
    assert.deepEqual([await made('Task a'), await made('Task b')], [1, 0]);
  });
  await step(`${view}: a refusal that says nothing about the attempt before settles nothing`, async () => {
    await s.fresh(page);
    await h.propose([entry('a')]);
    let held = h.hold('POST', CONFIRM);
    await h.press('Create 1 task');
    await (await held).drop();
    await d.has(ALERT, 'Nobody knows yet');
    held = h.hold('POST', CONFIRM);
    await h.press('Try again');
    (await held).refuse(429, { error: 'Too many requests' });
    await d.has(ALERT, 'Too many requests.');
    assert.match(await d.text(ALERT), /^Nobody knows yet/);
    for (const [code, title] of [['PLAN_NOT_SAVED', 'FlowBoard could not finish this'], ['PLAN_NOT_FINISHED', 'The plan is saved, but its tasks cannot be used yet']]) {
      held = h.hold('POST', CONFIRM);
      await h.press('Try again');
      (await held).refuse(503, { code, error: 'It is not known whether the tasks were written. Send the request again: nothing is created twice' });
      await d.has(ALERT, title);
      assert.doesNotMatch(await d.text(DIALOG), denies);
      await h.footerIs(code === 'PLAN_NOT_SAVED' ? 'Cancel' : 'Close', 'Try again');
    }
    await h.press('Try again');
    await h.noDialog();
    assert.equal(await made('Task a'), 1);
  });
  await step(`${view}: a refusal before FlowBoard has looked is no word about the plan, also at the first attempt`, async () => {
    await s.fresh(page);
    for (const isMade of [true, false]) {
      await h.propose([entry('twin')]);
      const planId = await h.planId();
      const held = h.hold('POST', CONFIRM);
      await h.press('Create 1 task');
      const { refuse } = await held;
      if (isMade) await s.ok('POST', `/projects/${s.name}/design/D-002/plans/${planId}/confirm`, { rows: ['1.1'] }); // in a copy of this tab
      refuse(429, { error: 'Too many requests' });
      if (isMade) {
        await h.noDialog();
        await d.toast('Created ');
        assert.equal(await made('Task twin'), 1);
        await s.fresh(page);
      } else {
        await d.has(ALERT, 'Nobody knows yet whether the tasks were createdToo many requests. FlowBoard still has the plan as not confirmed. Try again');
        assert.doesNotMatch(await d.text(DIALOG), denies);
        await h.press('Try again');
        await h.noDialog();
        assert.equal(await made('Task twin'), 1);
      }
    }
  });
  await step(`${view}: nothing says that no task exists while it is saved or not known`, async () => {
    await s.fresh(page);
    await h.propose([entry('a')]);
    await d.has(DIALOG, 'Nothing is created before you confirm.');
    let held = h.hold('POST', CONFIRM);
    await h.press('Create 1 task');
    let { drop } = await held;
    await d.has(FOOTER, 'Saving…');
    assert.doesNotMatch(await d.text(DIALOG), /before you confirm/);
    await drop();
    await d.has(ALERT, 'Nobody knows yet');
    held = h.hold('POST', CONFIRM);
    await h.press('Try again');
    const { go } = await held;
    await h.phase('Saving.');
    assert.doesNotMatch(await d.text(DIALOG), /before you confirm/);
    go();
    await h.noDialog();
  });
  if (s.proxy) {
    await step(`${view}: an answer that stops half way is a lost answer, and does not stop the looks for the plan`, async () => {
      await s.fresh(page);
      s.agent([entry('half')]);
      await h.topic();
      let stalled = s.proxy.stall(PLAN);
      await d.click(BUTTON, 'Plan tasks');
      await stalled;
      await d.frames();
      await page.evaluate(() => window.expire());
      await h.phase('1 of 1 selected');
      stalled = s.proxy.stall(CONFIRM);
      await h.press('Create 1 task');
      await stalled;
      await d.frames();
      await page.evaluate(() => window.expire());
      await h.noDialog();
      await d.toast('Created ');
      assert.equal(await made('Task half'), 1);
    });
  }
  await step(`${view}: Cancel after a lost confirmation finds out first what it did`, async () => {
    await s.fresh(page);
    await h.propose([entry('kept')]);
    d.answer = (request, url) => {
      if (!/\/plans\//.test(url)) return false;
      if (CONFIRM.test(url)) s.ok('POST', url.replace('/api', ''), { rows: ['1.1'] }).then(() => request.abort());
      else request.abort();
      return true;
    };
    await h.press('Create 1 task');
    await d.has(ALERT, 'Nobody knows yet');
    await h.press('Cancel');
    await d.has(ALERT, 'FlowBoard did not answer');
    d.answer = null;
    await h.press('Cancel');
    await h.noDialog();
    await d.toast('Created ');
    assert.equal(await made('Task kept'), 1);
    await h.propose([entry('never')]);
    const held = h.hold('POST', CONFIRM);
    await h.press('Create 1 task');
    await (await held).drop();
    await d.has(ALERT, 'FlowBoard still has the plan as not confirmed.');
    await h.press('Cancel');
    await h.noDialog();
    await d.toast('Cancelled: nothing was created for “Loans”.');
    assert.equal(await made('Task never'), 0);
  });
  await step(`${view}: whoever goes to another project while it is confirmed stays there and is told`, async () => {
    await s.fresh(page);
    await h.propose([entry('far')]);
    const held = h.hold('POST', CONFIRM);
    await h.press('Create 1 task');
    const { go } = await held;
    await d.go({ project: s.other, topic: 'D-002' });
    await page.waitForFunction(name => window.appState.viewedProject === name, WAIT, s.other);
    await d.title('Loans');
    go();
    await d.toast(`for “Loans” in ${s.name}.`);
    await d.frames();
    assert.equal(await page.evaluate(() => window.appState.viewedProject), s.other);
    assert.ok(!(await page.evaluate(() => window.appState.tasks)).some(({ title }) => title === 'Task far'));
    assert.equal((await s.ok('GET', `/projects/${s.other}/tasks`)).tasks.length, 0);
  });
}

async function restarting(d, view, s, h) {
  await step(`${view}: after a restart of FlowBoard the dialog says that the proposal is gone, and typed words stay`, async () => {
    await s.fresh(d.page);
    await h.propose([entry('a')]);
    await h.ask('Remember me.');
    await s.restart();
    await d.click(`${DIALOG} button[type="submit"]`);
    await d.has(ALERT, 'The proposal is gone');
    await d.has(ALERT, 'FlowBoard was restarted since');
    assert.equal(await h.note(), 'Remember me.');
    await h.footerIs('Close', 'Plan again');
    await h.readable();
    s.agent([entry('b')]);
    await h.press('Plan again');
    await d.has(`${ROW} label`, 'Task b');
    assert.equal(await h.note(), 'Remember me.');
    await h.press('Cancel');
  });
}

async function narrow(d, view, s, h) {
  const { page } = d;
  await step(`${view}: everything fits into 375 pixels, and the buttons are in sight`, async () => {
    await s.fresh(page);
    const long = 'Verylongwordwithoutanyspace'.repeat(4);
    s.agent([
      entry('main', { title: `Show ${long}` }), entry('sub', { parent: 'main', description: 'Many words. '.repeat(60) }),
      entry('up', { change: s.lend.id, title: 'Lend a tool for ten days', description: long }), entry('x', { doneWhen: [] }),
    ]);
    await h.topic();
    await d.phone(true);
    try {
      await d.click(BUTTON, 'Plan tasks');
      await h.phase('3 of 3 selected');
      await d.fits(DIALOG);
      await d.click(`${ROW} button`, 'Show description');
      await h.ask('Words');
      await d.fits(DIALOG);
      const outside = await page.$$eval(FOOTER, nodes => nodes.filter((node) => { const box = node.getBoundingClientRect(); return box.bottom > innerHeight || box.top < 0; }).length);
      assert.equal(outside, 0);
      const [top, bottom] = await page.$eval(DIALOG, node => [node.getBoundingClientRect().top, node.getBoundingClientRect().bottom - innerHeight]);
      assert.ok(top >= 0 && bottom <= 0, `${top} ${bottom}`);
      await h.press('Cancel');
      await d.fits('.design-topic-head');
      s.agent([entry('x')]);
      await h.topic('D-003', 'Unbroken');
      await d.click(BUTTON, 'Plan tasks');
      await h.phase('1 of 1 selected');
      const [left, right] = await page.$eval(`${DIALOG} [aria-label="Close"]`, node => [node.getBoundingClientRect().left, node.getBoundingClientRect().right]);
      assert.ok(left > 0 && right <= 375, `the X is at ${left} to ${right}`);
      await h.press('Cancel');
    } finally {
      await d.phone(false);
    }
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-plan-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  const fake = installFakeOpenClaw(path.join(root, 'cli'));
  try {
    const result = await withDashboard(async ({ api, page: first, base, restart }) => {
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
      const server = (await api('GET', '/info')).body.api_base;
      try {
        for (const { view, name, ...where } of views) {
          const s = Object.assign(await seed(api, projects, name, fake), { server, restart, proxy: where.prefix ? null : proxy });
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
          for (const part of [choosing, waiting, changing, failing, losing, narrow, restarting]) await part(d, view, s, h);
          await page.close();
        }
      } finally {
        if (host) await close(host);
        await proxy.close();
      }
      r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
    }, { env: {
      FLOWBOARD_PROJECTS_DIR: projects, SPECIFY_OPENCLAW_CLI: fake.cli, SPECIFY_WORKER_DISABLED: '',
      FLOWBOARD_RATE_LIMIT_MUTATION: '100000', FLOWBOARD_RATE_LIMIT_READ: '100000', // the steps come faster than a person
    } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), (error) => {
  console.error(error);
  process.exit(1);
});
