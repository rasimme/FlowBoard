'use strict';

/**
 * T-543-19: whoever opens the list of topics for the first time sees what a topic is,
 * what can be done with it, what waits for them and what is only information. In a real
 * browser, at 375 and 1280 pixels, in the dashboard itself and in the Control UI page,
 * there with a dark and a light host. The page part needs `npm run build:plugin` in the
 * repository root.
 *
 * Run: npx vite build && node test-design-list-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, PHONE, WAIT } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('The list of topics at first sight (T-543-19)');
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
const HINT = 'button.design-waits';
const ROW = '.design-waiting';
const WITHOUT = '[aria-label="Without a topic"]';
const DESKTOP = { width: 1280, height: 800 };
const FINGERS = { ...PHONE, isMobile: true, hasTouch: true };

const loans = `# Loans

Volunteers see at any time which tool is out.

## Assumptions

- 2026-03-10, planner: A member can have several loans.
- 2026-03-11, planner: Tools are never sold.

## Open questions

### Who may extend a loan?

### May a loan start early?
`;
const members = '# Members\n\nEverybody has a card.\n\n## Assumptions\n\n- 2026-03-12, planner: Children use the card of a parent.\n';
const many = `# Rooms\n\nEverybody finds a room.\n\n## Assumptions\n\n${Array.from({ length: 60 }, (_, i) => `- Assumed ${i}.`).join('\n')}\n\n## Open questions\n\n${Array.from({ length: 110 }, (_, i) => `### Question ${i}?`).join('\n\n')}\n`;

/**
 * `busy`: tasks, a deviation, many questions. `fresh`: topics nobody has linked a task
 * to. `quiet`: nothing waits, and no task is without a topic.
 */
async function seed(api, projects, name) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const s = { busy: `${name}-busy`, fresh: `${name}-fresh`, quiet: `${name}-quiet`, ok };
  s.file = (project, id) => path.join(projects, project, 'design', `${id}.md`);
  s.write = (project, id, text) => {
    fs.mkdirSync(path.dirname(s.file(project, id)), { recursive: true });
    fs.writeFileSync(s.file(project, id), text);
  };
  s.task = async (project, title, topic) => (await ok('POST', `/projects/${project}/tasks`, { title, description: 'One step.', status: 'open', ...(topic && { design: { topic } }) })).task;
  for (const project of [s.busy, s.fresh, s.quiet]) await ok('POST', '/projects', { name: project });
  s.write(s.busy, 'D-001-loans', loans);
  s.write(s.busy, 'D-002-members', members);
  s.write(s.busy, 'D-003-rooms', many);
  const { id } = await s.task(s.busy, 'Lend a tool', 'D-001');
  const { version } = (await ok('POST', `/projects/${s.busy}/tasks/${id}/claim`, { agent: 'worker' })).task.design;
  await ok('POST', `/projects/${s.busy}/tasks/${id}/complete`, { agent: 'worker', design: { result: 'deviates', version, note: 'A loan takes 21 days.' } });
  await s.task(s.busy, 'Print the list', 'D-001');
  await s.task(s.busy, 'Oil the door');
  await s.task(s.busy, 'Sweep the floor');
  s.reset = () => {
    s.write(s.fresh, 'D-001-loans', loans);
    s.write(s.fresh, 'D-002-members', members);
  };
  s.reset();
  await s.task(s.fresh, 'Oil the door');
  s.write(s.quiet, 'D-001-hours', '# Hours\n\nEverybody knows when the shed is open.\n');
  return s;
}

/** What is in sight without scrolling, of the first element of a selector. */
const inSight = (page, selector) => page.evaluate((target) => {
  const node = document.querySelector(target);
  if (!node) return `${target} is not there`;
  const box = node.getBoundingClientRect();
  const area = document.querySelector('.design-scroll-inner').getBoundingClientRect();
  if (!box.height) return `${target} is not shown`;
  const bottom = Math.min(area.bottom, window.innerHeight);
  return box.top >= area.top - 1 && box.bottom <= bottom + 1 ? true : `${target} is at ${Math.round(box.top)} to ${Math.round(box.bottom)}, in sight is ${Math.round(area.top)} to ${Math.round(bottom)}`;
}, selector);

/** What tells an element that can be pressed: a surface or an arrow of its own, and its size. */
const looks = (page, selector) => page.$$eval(selector, nodes => nodes.filter(node => node.getClientRects().length).map((node) => {
  const style = getComputedStyle(node);
  const box = node.getBoundingClientRect();
  return {
    border: style.borderTopWidth !== '0px' && style.borderTopStyle === 'solid',
    arrow: Boolean(node.querySelector('svg')?.getClientRects().length),
    height: Math.round(box.height), width: Math.round(box.width),
  };
}));

function firstLook(d, view, s, { narrow }) {
  const { page } = d;
  const at = `${view}, ${narrow ? 375 : 1280} pixels`;
  const list = async (project) => {
    await d.open({ project });
    await d.tab('ideas');
    await d.click('.design-switch button', 'Topics');
    await page.waitForSelector('.design-card', WAIT);
    // The tasks come with another answer than the topics.
    await page.waitForFunction(name => window.appState.designStamp?.project === name, WAIT, project);
    await page.evaluate(on => document.querySelector('#app').classList.toggle('sidebar-collapsed', on), narrow);
    await page.waitForFunction(() => !document.querySelector('.app').getAnimations().length, WAIT);
    await d.frames();
  };
  const dialog = async (row) => {
    await d.click(ROW, row);
    await page.waitForFunction(selector => document.querySelector(selector)?.getAnimations({ subtree: true }).length === 0, WAIT, DIALOG);
  };
  const hint = async () => (await d.text(HINT)).replaceAll('\u00a0', ' ');
  const noDialog = async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG);
  };
  const readable = async (selector) => {
    const accent = ['Save answer', 'Plan tasks']; // the shared accent button
    assert.deepEqual((await contrasts(page, selector)).filter(([ratio, , text]) => ratio < 4.5 && !accent.includes(text)), []);
  };

  return [
    async () => step(`${at}: a heading says in a sentence what a topic is and what to do with it, and the first topic is in sight`, async () => {
      for (const project of [s.busy, s.fresh, s.quiet]) {
        await list(project);
        assert.equal(await d.text('.design-topics h2'), 'Topics');
        const says = await d.text('.design-topics-head p');
        for (const word of [/what one part of this project should be/, /\bread\b/i, /agent/, /tasks/]) assert.match(says, word);
        for (const target of ['.design-topics h2', '.design-topics-head p', '.design-card']) assert.equal(await inSight(page, target), true, project);
        await d.fits('.design-view');
      }
    }),
    async () => step(`${at}: what waits is in sight with the number of each kind`, async () => {
      await list(s.busy);
      if (narrow) {
        assert.equal(await hint(), 'Waiting for you: 1 deviation from the design, 112 questions, 63 assumptions to confirm');
        assert.equal(await inSight(page, HINT), true);
        const [{ height }] = await looks(page, HINT);
        assert.ok(height >= 44 && height <= 80, `three lines at most: ${height}`);
        assert.ok(await page.evaluate(hint => document.querySelector(hint).getBoundingClientRect().bottom <= document.querySelector('.design-topics').getBoundingClientRect().top, HINT));
      } else {
        assert.equal((await looks(page, '.design-waits')).length, 0, 'the list itself stands beside the topics');
        assert.equal(await inSight(page, ROW), true);
        assert.ok(await page.evaluate(() => document.querySelector('.design-aside').getBoundingClientRect().left >= document.querySelector('.design-topics').getBoundingClientRect().right));
      }
      await readable('.design-view');
    }),
    narrow && (async () => step(`${at}: one tap leads to what waits, and says where one is`, async () => {
      for (const [project, first] of [[s.busy, 'Needs you'], [s.fresh, 'Needs you']]) {
        await list(project);
        await d.click(HINT);
        await page.waitForFunction(text => document.activeElement?.textContent === text, WAIT, first);
        assert.equal(await inSight(page, ROW), true);
        assert.ok(await page.$('.design-aside .is-target'), 'the place is marked');
      }
      // Only assumptions wait.
      s.write(s.fresh, 'D-001-loans', '# Loans\n\nA goal.\n');
      await list(s.fresh);
      assert.equal(await hint(), 'Waiting for you: 1 assumption to confirm');
      await d.click(HINT);
      await page.waitForFunction(() => document.activeElement?.textContent === 'Assumed by agents', WAIT);
      assert.doesNotMatch(await d.text('.design-aside'), /Nothing is waiting/);
      s.reset();
    })),
    async () => step(`${at}: a short sentence under each heading says what to do there, and none where there is nothing to do`, async () => {
      await list(s.busy);
      const says = () => page.$$eval('.design-aside-part', nodes => nodes.map(node => [...node.querySelectorAll('h2, h2 + p')].map(part => part.textContent)));
      assert.deepEqual(await says(), [
        ['Needs you', 'Agents need your decision on these. Select one to see what an answer does.'],
        ['Assumed by agents', 'Agents use these until you confirm or change them.'],
      ]);
      await list(s.quiet);
      assert.deepEqual(await says(), [['Needs you', 'Nothing is waiting for you.']]);
    }),
    async () => step(`${at}: a topic nobody could read is not taken for one where nothing waits, and what was typed for it is not called unsettled`, async () => {
      s.write(s.fresh, 'D-002-members', '# Members\n\nA goal.\n');
      await list(s.fresh);
      await d.click(ROW, 'Who may extend a loan?');
      await page.waitForSelector(`${DIALOG} textarea`, WAIT);
      await page.type(`${DIALOG} textarea`, 'Only a volunteer.');
      await noDialog();
      s.write(s.fresh, 'D-001-loans', `${loans}\n${'A long line of text. '.repeat(30000)}\n`); // over what is interpreted
      await list(s.fresh);
      await d.has('[data-topic="D-001"]', 'Not interpreted');
      const shown = await page.$$eval('.design-view p', nodes => nodes.filter(node => node.getClientRects().length && /waiting/.test(node.textContent)).map(node => node.textContent));
      assert.deepEqual(shown, ['Nothing known is waiting. 1 topic could not be read.']);
      assert.equal(await page.$(HINT), null);
      assert.equal(await page.$('.design-left'), null);
      // Something else waits: the topic nobody could read is named all the same.
      s.write(s.fresh, 'D-002-members', '# Members\n\nA goal.\n\n## Assumptions\n\n- Nobody pays.\n');
      await list(s.fresh);
      await d.has('.design-aside', '1 assumption to confirm');
      assert.equal(await page.$eval('.design-aside-part h2 + p', node => node.textContent), 'No deviations and no questions known. 1 topic could not be read.');
      if (narrow) assert.equal(await hint(), 'Waiting for you: 1 assumption to confirm. 1 topic could not be read.');
      s.write(s.fresh, 'D-001-loans', loans);
      await list(s.fresh);
      await d.click(ROW, 'Who may extend a loan?');
      await page.waitForSelector(`${DIALOG} textarea`, WAIT);
      assert.equal(await page.$eval(`${DIALOG} textarea`, node => node.value), 'Only a volunteer.');
      await d.click(`${DIALOG} button`, 'Clear');
      await noDialog();
      s.reset();
    }),
    async () => step(`${at}: the last thing is gone by a change from outside: the focus stays in its part, which is in sight as long as it has it`, async () => {
      const goal = name => `# ${name}\n\nA goal.\n`;
      const question = `${goal('Loans')}\n## Open questions\n\n### Who pays?\n`;
      const assumption = `${goal('Loans')}\n## Assumptions\n\n- Nobody pays.\n`;
      s.write(s.fresh, 'D-002-members', goal('Members'));
      await page.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); }); // left over if the step before failed
      for (const [text, where] of [[question, 'h2'], [question, ROW], [assumption, 'h2'], [assumption, ROW]]) {
        s.write(s.fresh, 'D-001-loans', text);
        await list(s.fresh);
        await page.evaluate((row, target) => {
          const node = document.querySelector(row);
          (target === 'h2' ? node.closest('section').querySelector('h2') : node).focus();
        }, ROW, where);
        s.write(s.fresh, 'D-001-loans', goal('Loans'));
        await d.look();
        await page.waitForFunction(selector => !document.querySelector(selector), WAIT, ROW);
        await page.waitForFunction(() => document.activeElement?.textContent === 'Needs you' && document.activeElement.getClientRects().length > 0, WAIT);
        await d.has('.design-aside', 'Nothing is waiting for you.');
      }
      s.reset();
    }),
    narrow && (async () => step(`${at}: the line somebody reads in the list of what waits stays where it is when a topic is added above`, async () => {
      s.reset();
      await list(s.busy);
      // Not every browser keeps the place by itself, those on many phones do not.
      await page.addStyleTag({ content: '.design-scroll-inner { overflow-anchor: none !important; }' });
      await d.click('.design-aside button', 'Show 100 more');
      await page.waitForFunction(selector => document.querySelectorAll(selector).length > 100, WAIT, ROW);
      await page.evaluate(selector => document.querySelectorAll(selector)[20].scrollIntoView({ block: 'start' }), ROW);
      const place = () => page.$$eval(ROW, nodes => Math.round(nodes[20].getBoundingClientRect().top));
      const before = await place();
      const added = s.file(s.busy, 'D-004-added');
      s.write(s.busy, 'D-004-added', '# Added\n\nIt came later.\n');
      try {
        await d.look();
        await page.waitForSelector('[data-topic="D-004"]', WAIT);
        await d.frames();
        assert.ok(Math.abs(await place() - before) <= 1, `${before} became ${await place()}`);
      } finally {
        fs.rmSync(added);
      }
    })),
    async () => step(`${at}: where nothing waits a short sentence says so, once`, async () => {
      await list(s.quiet);
      const said = await page.$$eval('.design-view p', nodes => nodes.filter(node => node.getClientRects().length && node.textContent === 'Nothing is waiting for you.').map(node => node.getBoundingClientRect().height < 30));
      assert.deepEqual(said, [true]);
      assert.equal(await page.$(HINT), null);
      if (narrow) assert.equal(await inSight(page, 'p.design-waits'), true);
      await readable('.design-view');
    }),
    async () => step(`${at}: what can be pressed has a surface and an arrow, and room for a finger`, async () => {
      await list(s.busy);
      for (const target of ['.design-card', ROW, ...(narrow ? [HINT] : [])]) {
        const found = await looks(page, target);
        assert.ok(found.length, target);
        for (const { border, arrow, height } of found) assert.deepEqual([border, arrow, height >= 44], [true, true, true], `${target}: ${height}`);
      }
      assert.ok((await page.$$eval('.design-card', nodes => nodes.map(node => node.querySelector('.design-card-go').textContent))).every(text => text === 'Read topic'));
      if (!narrow) return;
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true, 'this browser has fingers');
      const small = await page.$$eval('.design-view button', nodes => nodes.filter(node => node.getClientRects().length && !node.matches('.design-card-open')).map(node => [node.textContent, Math.round(node.getBoundingClientRect().height)]).filter(([, height]) => height < 38));
      assert.deepEqual(small, []);
    }),
    async () => step(`${at}: information looks like none of that: no surface, no arrow, nothing to press`, async () => {
      await list(s.busy);
      const wrong = await page.evaluate(() => ['.design-topics-head', '.design-topics-head p', '.design-legend', '.design-aside h2', '[aria-label="Without a topic"]']
        .flatMap(selector => [...document.querySelectorAll(selector)].map(node => [selector, node]))
        .filter(([, node]) => node.closest('button') || getComputedStyle(node).borderTopWidth !== '0px' || getComputedStyle(node).cursor === 'pointer' || node.querySelector('svg'))
        .map(([selector]) => selector));
      assert.deepEqual(wrong, []);
      assert.ok(await page.$('.design-topics-head'));
      assert.equal(await page.$('.design-topics-head button'), null);
    }),
    async () => step(`${at}: every question, deviation and assumption says that it is about a topic, and which, in the list and in its dialog`, async () => {
      await list(s.busy);
      const rows = await page.$$eval(ROW, nodes => nodes.map(node => node.querySelector('.design-of-topic').textContent));
      assert.deepEqual(rows, ['Topic: Loans · today', 'Topic: Loans', 'Topic: Loans', 'Topic: Rooms', 'Topic: Rooms', 'Topics: Loans, Members, Rooms']);
      // The name stands out from the rest of its line.
      assert.ok(await page.$eval(`${ROW} .design-of-topic`, node => Number(getComputedStyle(node.querySelector('strong')).fontWeight) >= 500 && getComputedStyle(node.querySelector('strong')).color !== getComputedStyle(node).color));
      for (const [row, says] of [['built something different', 'Topic: Loans · Task: Lend a tool'], ['Who may extend a loan?', 'Topic: Loans']]) {
        await dialog(row);
        assert.equal(await d.text(`${DIALOG} .design-of-topic`), says);
        await d.fits(DIALOG);
        await readable(DIALOG);
        await noDialog();
      }
      await dialog('assumptions to confirm');
      const named = await page.$$eval(`${DIALOG} .design-point-list > li`, nodes => nodes.map(node => node.querySelector('.design-of-topic').textContent));
      assert.deepEqual([...new Set(named)], ['Topic: Loans', 'Topic: Members', 'Topic: Rooms']);
      await readable(DIALOG);
      await noDialog();
    }),
    async () => step(`${at}: a topic without tasks says "No tasks linked", once, and does not look unfinished`, async () => {
      await list(s.fresh);
      const card = await d.text('[data-topic="D-001"]');
      assert.equal(card.match(/No tasks/g)?.length, 1, card);
      assert.match(card, /No tasks linked/);
      const { topics } = await s.ok('GET', `/projects/${s.fresh}/design`);
      assert.deepEqual(topics.map(({ state }) => state), ['draft', 'draft'], 'the API says what it said');
      const [none, some] = await page.evaluate(async () => {
        const of = (node, pseudo) => getComputedStyle(node, pseudo).borderTopStyle;
        return [[of(document.querySelector('.design-card')), of(document.querySelector('.design-card .design-state'), '::before')], getComputedStyle(document.querySelector('.design-card')).backgroundColor];
      });
      assert.deepEqual(none, ['solid', 'solid']);
      await list(s.busy);
      assert.equal(await page.$eval('[data-topic="D-001"]', node => getComputedStyle(node).backgroundColor), some, 'the same surface as a topic with tasks');
      const { id } = (await s.ok('GET', `/projects/${s.fresh}/tasks`)).tasks[0];
      await d.open({ project: s.fresh, topic: 'D-001' });
      await d.has('.design-meta', 'No tasks linked');
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /\bdraft\b/i);
      await d.open({ project: s.fresh, task: id });
      await d.click('.design-task-more');
      await d.click('.design-menu button', 'Change topic');
      await d.has('[data-choice="D-001"]', 'No tasks linked');
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /\bdraft\b/i);
    }),
    async () => step(`${at}: tasks without a topic are one small line at the end, with a way to them`, async () => {
      await list(s.busy);
      assert.equal(await d.text(WITHOUT), '2 open tasks without a topic. Fine for small fixes. Show tasks');
      const last = await page.evaluate((selector) => {
        const node = document.querySelector(selector);
        const { bottom } = node.getBoundingClientRect();
        const others = [...document.querySelectorAll('.design-aside > *, .design-waiting')].filter(other => other !== node && other.getClientRects().length);
        return [parseFloat(getComputedStyle(node).fontSize) <= 12.5, node.querySelector('h2') === null, others.every(other => other.getBoundingClientRect().bottom <= bottom)];
      }, WITHOUT);
      assert.deepEqual(last, [true, true, true]);
      if (narrow) assert.ok(await page.evaluate(selector => document.querySelector(selector).getBoundingClientRect().top >= document.querySelector('.design-cards').getBoundingClientRect().bottom, WITHOUT));
      await d.click(`${WITHOUT} button`, 'Show tasks');
      await d.isTab('tasks');
      await d.has('[data-task-filter]', '2 open tasks without a topic');
      await list(s.quiet);
      assert.equal(await page.$(WITHOUT), null, 'and nothing if there are none');
    }),
    async () => step(`${at}: marks are explained only where a card has some, beside the topics`, async () => {
      for (const [project, wanted] of [[s.busy, 1], [s.fresh, 0], [s.quiet, 0]]) {
        await list(project);
        assert.equal((await page.$$('.design-legend')).length, wanted, project);
        assert.equal((await page.$$('.design-marks')).length > 0, wanted > 0, project);
      }
    }),
    async () => step(`${at}: settling the last thing keeps the keyboard where it was, and says that nothing is left`, async () => {
      s.write(s.fresh, 'D-001-loans', '# Loans\n\nA goal.\n\n## Open questions\n\n### Who pays?\n');
      s.write(s.fresh, 'D-002-members', '# Members\n\nA goal.\n');
      await list(s.fresh);
      if (narrow) await d.click(HINT);
      await d.click(ROW, 'Who pays?');
      await page.waitForSelector(`${DIALOG} textarea`, WAIT);
      await page.type(`${DIALOG} textarea`, 'Nobody.');
      await d.click(`${DIALOG} button[type="submit"]`);
      await page.waitForFunction(selector => !document.querySelector(selector), WAIT, ROW);
      await page.waitForFunction(() => document.activeElement?.textContent === 'Needs you' && document.activeElement.getClientRects().length > 0, WAIT);
      await d.has('.design-aside', 'Nothing is waiting for you.');
      s.reset();
    }),
    async () => step(`${at}: a text nobody has saved is counted with what waits`, async () => {
      s.reset();
      await list(s.fresh);
      await d.click(ROW, 'Who may extend a loan?');
      await page.waitForSelector(`${DIALOG} textarea`, WAIT);
      await page.type(`${DIALOG} textarea`, 'Only a volunteer.');
      await noDialog();
      s.write(s.fresh, 'D-001-loans', '# Loans\n\nA goal.\n');
      s.write(s.fresh, 'D-002-members', '# Members\n\nA goal.\n');
      await list(s.fresh);
      await d.has('.design-left', 'Only a volunteer.');
      if (narrow) {
        assert.equal(await hint(), 'Waiting for you: 1 answer not settled');
        await d.click(HINT);
        assert.equal(await inSight(page, '.design-left'), true);
      }
      await d.click('.design-left button', 'Discard');
      await page.waitForFunction(() => !document.querySelector('.design-left'), WAIT);
      s.reset();
    }),
  ].filter(Boolean);
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-list-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const views = [{ view: 'dashboard', base, prefix: '', name: 'library' }];
      const dir = bundleDir();
      const host = dir ? await pageHost(dir, base) : null;
      if (host) {
        const at = `http://127.0.0.1:${host.address().port}`;
        views.push({ view: 'Control UI page', base: at, prefix: 'p.', name: 'archive' });
        views.push({ view: 'light Control UI page', base: at, prefix: 'p.', name: 'garden', theme: 'light' });
      } else console.log('  skip - Control UI page: not built (npm run build:plugin)');
      try {
        for (const { view, name, ...where } of views) {
          const s = await seed(api, projects, name);
          for (const narrow of [true, false]) {
            const page = await first.browser().newPage();
            await page.setViewport(narrow ? FINGERS : DESKTOP);
            await instrument(page);
            const d = driver(page, { ...where, asked: [] });
            page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
            await page.bringToFront();
            for (const run of firstLook(d, view, s, { narrow })) await run();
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
