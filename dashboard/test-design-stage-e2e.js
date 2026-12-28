'use strict';

/**
 * T-557: the widget "Design" of the overview in a real browser: in the dashboard itself and in
 * the Control UI page, on a wide window and on a phone. The page part needs
 * `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-stage-e2e.js [part of a name]
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT, WIDE } = require('./test-support/design-views.js');
const { png } = require('./test-support/images.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('The design on the overview (T-557)');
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

const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const STAGE = '.is-stage';
const BUTTON = `${STAGE} .ds-actions button`;
const DIALOG = '[role="dialog"]';
const FIELD = `${DIALOG} textarea`;

const HEAD = '# Loans\n\nVolunteers see at any time which tool is out.\n';
const LOOK = `### Should the list look like this?

One line for each tool. Nothing is built yet.

- Yes: the list gets shorter.
- Only the rows: late loans stay as they are.
- file: [New list](assets/D-001/list.png)

Recommended: Yes
`;
const WHO = `### Who may extend a loan?

The member, or only a volunteer?

Recommended: Members, it is less work.
`;
const ASSUMED = '## Assumptions\n\n- 2026-03-10, planner: A member can have several loans.\n- 2026-03-11, planner: Tools are **never** sold.\n';
const LOANS = `${HEAD}\n${ASSUMED}\n## Open questions\n\n${LOOK}\n${WHO}`;
const LAYOUT = { version: 1, layout: 'grid', widgets: [{ id: 'links', type: 'quick-links', grid: { x: 0, y: 0, w: 4, h: 2 } }] };

/** A project with a topic, one with a layout of its own, and one without topics. */
async function seed(api, projects, name) {
  const s = { name, custom: `${name}-custom`, bare: `${name}-bare` };
  s.ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  s.file = (...parts) => path.join(projects, ...parts);
  // Another text each time: FlowBoard knows a request it has seen for the same one.
  let writes = 0;
  s.write = (project, text) => {
    writes += 1;
    s.text = text.replace('at any time', `at any time (${writes})`);
    fs.mkdirSync(s.file(project, 'design', 'assets', 'D-001'), { recursive: true });
    fs.writeFileSync(s.file(project, 'design', 'assets', 'D-001', 'list.png'), png({ width: 300, height: 200 }));
    fs.writeFileSync(s.file(project, 'design', 'D-001-loans.md'), s.text);
  };
  s.read = () => fs.readFileSync(s.file(name, 'design', 'D-001-loans.md'), 'utf8');
  for (const project of [s.name, s.custom, s.bare]) await s.ok('POST', '/projects', { name: project });
  s.write(s.custom, LOANS);
  await s.ok('PUT', `/projects/${s.custom}/overview`, LAYOUT);
  return s;
}

function helpers(d, s) {
  const { page } = d;
  const isAnswer = (request, url) => url.endsWith('/answers') && (d.prefix ? request.postData()?.includes('"method":"POST"') : request.method() === 'POST');
  const h = {
    posts: 0,
    count: (request) => { if (isAnswer(request, d.pathOf(request))) h.posts += 1; },
    is: kind => page.waitForFunction((selector, wanted) => document.querySelector(`${selector} .ds`)?.dataset.stage === wanted, WAIT, STAGE, kind),
    /** It takes a tap now. */
    steady: () => page.waitForSelector(`${STAGE} .ds[data-steady]`, WAIT),
    press: async (text) => {
      await d.has(BUTTON, text);
      await h.steady();
      await d.click(BUTTON, text);
    },
    title: text => page.waitForFunction((selector, wanted) => document.querySelector(`${selector} h3`)?.textContent === wanted, WAIT, STAGE, text),
    buttons: () => page.$$eval(BUTTON, nodes => nodes.map(node => node.textContent)),
    place: () => page.$eval(STAGE, node => node.querySelector('.ds-pager')?.textContent ?? null),
    focusOn: text => page.waitForFunction((selector, wanted) => document.querySelector(selector).contains(document.activeElement) && document.activeElement.textContent.includes(wanted), WAIT, STAGE, text),
    open: async (text, project = s.name) => {
      if (text !== undefined) s.write(project, text);
      await page.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); });
      await s.ok('GET', `/projects/${project}/design`);
      await d.open({ project });
      await d.isTab('overview');
      h.posts = 0;
    },
    noDialog: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG),
    /** The next answer that is sent gets this instead: `(request) => …`. */
    instead: (fn) => {
      d.answer = (request, url) => {
        if (!isAnswer(request, url)) return false;
        d.answer = null;
        fn(request);
        return true;
      };
    },
  };
  return h;
}

async function answering(d, at, phone, s, h) {
  const { page } = d;
  await step(`${at}: a question is there by itself, with its image, its short text and its answers`, async () => {
    await h.open(LOANS);
    await h.title('Should the list look like this?');
    await page.waitForSelector(`${STAGE} img[alt="New list"]`, WAIT);
    assert.equal(await d.text(`${STAGE} .ds-kind`), 'Question · Loans');
    assert.equal(await h.place(), '1 of 4');
    assert.equal((await d.text(`${STAGE} .ds-about`)).trim(), 'One line for each tool. Nothing is built yet.', 'without the answers and the recommendation');
    assert.deepEqual(await h.buttons(), ['Yes (recommended)', 'Only the rows', 'Other…']);
    assert.deepEqual(await page.$$eval(BUTTON, nodes => nodes.map(node => node.classList.contains('is-main'))), [true, false, false]);
    assert.equal(fs.existsSync(s.file(s.name, 'overview.json')), false, 'nothing is saved by that');
    await d.fits(STAGE);
    assert.deepEqual((await contrasts(page, STAGE)).filter(([ratio]) => ratio < 4.5), []);
    const [picture, main] = await page.evaluate(selector => ['.ds-picture', '.ds-main'].map(part => document.querySelector(`${selector} ${part}`).getBoundingClientRect().toJSON()), STAGE);
    if (phone) {
      assert.ok(picture.bottom <= main.top + 1, 'the image above the text');
      const small = await page.$$eval(`${BUTTON}, ${STAGE} button.ds-pager`, nodes => nodes.map(node => node.getBoundingClientRect().height).filter(height => height < 44));
      assert.deepEqual(small, []);
    } else assert.ok(picture.right <= main.left + 1, 'the image beside the text');
  });
  await step(`${at}: one tap saves the answer with what follows from it, says so, and goes on only when asked`, async () => {
    await h.open(LOANS);
    await h.press('Only the rows');
    await h.is('saved');
    assert.equal(await d.text(`${STAGE} .ds-saved`), 'Your decision in “Loans”: “Only the rows: late loans stay as they are.”');
    assert.match(s.read(), /### Should the list look like this\?\n\n[\s\S]*?, user\. Only the rows: late loans stay as they are\./);
    await h.focusOn('Only the rows');
    await h.press('Next');
    await h.title('Who may extend a loan?');
    await h.focusOn('Who may extend a loan?');
    assert.deepEqual([await h.place(), h.posts], ['1 of 3', 1]);
  });
  await step(`${at}: a double tap sends once, and a tap that comes late answers nothing else`, async () => {
    await h.open(LOANS.replace(WHO, LOOK.replace('look like this', 'have pages')));
    await h.press('Yes');
    // At the same place as soon as it is there, sooner than a finger can.
    const after = () => page.evaluate(async (selector, buttons) => {
      const stage = document.querySelector(`${selector} .ds`);
      const from = stage.dataset.stage;
      for (let i = 0; i < 3; i++) document.querySelector(buttons)?.click();
      while (stage.dataset.stage === from) await new Promise(requestAnimationFrame);
      const to = stage.dataset.stage;
      document.querySelector(buttons).click();
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      return [from, to, stage.dataset.stage];
    }, STAGE, BUTTON);
    assert.deepEqual(await after(), ['question', 'saved', 'saved']);
    await h.steady();
    assert.deepEqual(await after(), ['saved', 'question', 'question']);
    await d.frames();
    assert.equal(h.posts, 1);
    assert.ok(s.read().includes('### Should the list have pages?\n\nOne line'), 'the next question is still open');
  });
  await step(`${at}: a question without answers shows what is recommended, and takes words in the known dialog`, async () => {
    await h.open(`${HEAD}\n## Open questions\n\n${WHO}`);
    await h.title('Who may extend a loan?');
    assert.deepEqual([await h.buttons(), await h.place(), await page.$(`${STAGE} .ds-picture`)], [['Answer'], null, null]);
    assert.equal(await d.text(`${STAGE} .ds-recommended`), 'Recommended: Members, it is less work.');
    const [stage, main] = await page.evaluate(selector => ['', ' .ds-main'].map(part => document.querySelector(selector + part).getBoundingClientRect().width), STAGE);
    assert.ok(stage - main < 4, 'the text has the whole width');
    await h.press('Answer');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Everybody.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.noDialog();
    await h.is('saved');
    assert.equal(await d.text(`${STAGE} .ds-saved`), 'Your decision in “Loans”: “Everybody.”');
    await h.focusOn('Everybody.');
    await h.press('Done');
    await h.title('Nothing waits for you');
  });
  await step(`${at}: own words beside the answers; what was begun waits for whoever comes back`, async () => {
    await h.open(LOANS);
    await h.press('Other…');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Not yet.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.has(`${STAGE} .ds-trouble`, 'You have begun an answer. It is not saved yet.');
    assert.deepEqual(await h.buttons(), ['Go on with your answer'], 'no tap can replace the text');
    await h.press('Go on with your answer');
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, WAIT, FIELD, 'Not yet.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.is('saved');
    assert.match(s.read(), /, user\. Not yet\./);
  });
  await step(`${at}: assumptions one by one: confirmed with a button, or decided differently`, async () => {
    await h.open(`${HEAD}\n${ASSUMED}`);
    await h.is('assumption');
    assert.equal((await d.text(`${STAGE} .ds-note`)).trim(), 'A member can have several loans.');
    await d.has(`${STAGE} .ds-text`, 'Assumed by planner on 10 Mar 2026.');
    assert.deepEqual([await h.place(), await h.buttons()], ['1 of 2', ['Confirm', 'Decide differently']]);
    await d.fits(`${STAGE} .ds-main`);
    await h.press('Confirm');
    await h.is('saved');
    assert.match(s.read(), /### A member can have several loans\n/);
    await h.press('Next');
    await d.has(`${STAGE} .ds-note`, 'Tools are never sold.');
    await h.press('Decide differently');
    await page.waitForSelector(FIELD, WAIT);
    await d.has(DIALOG, 'Tools are never sold.');
    await page.type(FIELD, 'Old ones are.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save decision');
    await h.noDialog();
    await d.has(`${STAGE} .ds-saved`, 'Old ones are.');
    assert.match(s.read(), /### Instead of “Tools are never sold”\n\n[^\n]+Old ones are\./);
  });
  await step(`${at}: the pager leads through all that waits, and keeps the focus`, async () => {
    await h.open(LOANS);
    await h.title('Should the list look like this?');
    const seen = [];
    await page.focus(`${STAGE} button.ds-pager`);
    for (const place of ['2 of 4', '3 of 4', '4 of 4', '1 of 4']) {
      await page.keyboard.press('Enter');
      await page.waitForFunction((selector, wanted) => document.activeElement === document.querySelector(selector) && document.activeElement.textContent === wanted, WAIT, `${STAGE} .ds-pager`, place);
      seen.push(await d.text(`${STAGE} .ds > [role="status"]`));
    }
    assert.deepEqual(seen, ['2 of 4: Who may extend a loan?', '3 of 4: A member can have several loans.', '4 of 4: Tools are never sold.', '1 of 4: Should the list look like this?']);
    assert.equal(h.posts, 0);
  });
}

async function failing(d, at, s, h) {
  const { page } = d;
  await step(`${at}: an answer that is refused is not lost: the dialog has it, and saves it`, async () => {
    await h.open(LOANS);
    h.instead(request => d.reply(request, 500, { error: 'The disk is full.', code: 'TOPIC_WRITE_FAILED' }));
    await h.press('Yes');
    await d.has(`${STAGE} .ds-trouble`, 'Nothing was saved. The disk is full.');
    await h.focusOn('Nothing was saved');
    assert.equal(s.read(), s.text);
    await h.press('Go on with your answer');
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, WAIT, FIELD, 'Yes: the list gets shorter.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.is('saved');
    assert.match(s.read(), /, user\. Yes: the list gets shorter\./);
  });
  await step(`${at}: without an answer from FlowBoard nobody is told that it was saved, or not`, async () => {
    await h.open(`${HEAD}\n${ASSUMED}`);
    h.instead(async (request) => { // it arrives, but its answer gets lost
      const url = d.pathOf(request).replace('/api', '');
      await s.ok('POST', url, JSON.parse(d.prefix ? JSON.parse(request.postData()).params.body : request.postData()));
      request.abort();
    });
    await h.press('Confirm');
    await d.has(`${STAGE} .ds-trouble`, 'Nobody knows yet whether this was saved');
    assert.deepEqual(await h.buttons(), ['Look at it']);
    await h.press('Look at it');
    await d.click(`${DIALOG} button`, 'Try again');
    await h.noDialog();
    await d.has(`${STAGE} .ds-saved`, 'This is settled now.');
    assert.equal(s.read().split('### A member can have several loans').length, 2, 'entered once');
  });
  await step(`${at}: a text that changed meanwhile is not answered unseen`, async () => {
    await h.open(LOANS);
    await h.title('Should the list look like this?');
    h.instead((request) => {
      s.write(s.name, LOANS.replace('One line for each tool.', 'Two lines for each tool.'));
      request.continue();
    });
    await h.press('Yes');
    await d.has(`${STAGE} .ds-trouble`, 'The topic has changed meanwhile');
    await d.has(`${STAGE} .ds-about`, 'Two lines for each tool.');
    assert.ok(!s.read().includes('user.'));
  });
  await step(`${at}: what is settled elsewhere goes, and what is new comes`, async () => {
    await h.open(LOANS);
    await h.title('Should the list look like this?');
    s.write(s.name, `${HEAD}\n## Open questions\n\n${WHO}`);
    await d.look();
    await h.title('Who may extend a loan?');
    s.write(s.name, HEAD);
    await d.look();
    await h.title('Nothing waits for you');
  });
}

async function others(d, at, s, h) {
  const { page } = d;
  await step(`${at}: a deviation is settled in the known dialog, the title leads to the topic`, async () => {
    await h.open(HEAD);
    const { task } = await s.ok('POST', `/projects/${s.name}/tasks`, { title: 'Lend a tool', description: 'One step.', status: 'open', design: { topic: 'D-001' } });
    const { version } = (await s.ok('POST', `/projects/${s.name}/tasks/${task.id}/claim`, { agent: 'worker' })).task.design;
    await s.ok('POST', `/projects/${s.name}/tasks/${task.id}/complete`, { agent: 'worker', design: { result: 'deviates', version, note: 'A loan takes 21 days.' } });
    await h.open();
    await h.title(`${task.id} built something different`);
    await d.has(`${STAGE} .ds-report`, 'A loan takes 21 days.');
    await h.press('Compare and decide');
    await d.click(`${DIALOG} button`, 'Update design');
    await h.noDialog();
    await d.has(`${STAGE} .ds-saved`, 'What was built is a decision of “Loans” now.');
    await d.click(`${STAGE} .ds-title`);
    await d.title('Loans');
  });
  await step(`${at}: news since the last visit, then the latest prototype, which opens large`, async () => {
    await h.open(`${HEAD}\n## Limits\n\n- One.\n`);
    await page.waitForSelector(`${STAGE} h3`, WAIT);
    await h.open(); // that was the last visit
    await h.title('Nothing waits for you');
    fs.writeFileSync(s.file(s.name, 'design', 'assets', 'D-001', 'desk.html'), '<!doctype html><title>Desk</title><p>Desk');
    // Through the API: a file that is edited gets its version only after a while.
    const { revision } = await s.ok('GET', `/projects/${s.name}/design/D-001`);
    await s.ok('PUT', `/projects/${s.name}/design/D-001`, { expectedRevision: revision, content: s.text.replace('- One.', '- Two.\n\n## Screens\n\n### Desk\n\n- file: [Desk](assets/D-001/list.png)\n- file: [Prototype](assets/D-001/desk.html)') });
    await d.look();
    await h.is('news');
    await d.has(`${STAGE} .ds-text`, 'Changed: “Limits”.');
    await h.press('Take a look');
    await d.title('Loans');
    // The visit has ended with that. The next one begins with another load of the page.
    await h.open();
    await h.is('prototype');
    assert.equal(await d.text(`${STAGE} .ds-kind`), 'Nothing waits for you');
    await page.waitForSelector(`${STAGE} .ds-picture img`, WAIT);
    await h.press('Try it');
    await d.has(`${DIALOG} h3`, 'Desk');
  });
  await step(`${at}: a topic that cannot be read is named, and nobody says that nothing waits`, async () => {
    fs.writeFileSync(s.file(s.name, 'design', 'D-002-big.md'), `# Big\n\n${'word '.repeat(120000)}`);
    try {
      await h.open(HEAD);
      await h.title('Nothing known is waiting');
      await d.has(`${STAGE} .ds-notice`, '1 topic could not be read');
      assert.ok(!(await d.text(STAGE)).includes('Nothing waits for you'));
    } finally {
      fs.rmSync(s.file(s.name, 'design', 'D-002-big.md'));
    }
  });
}

async function offering(d, at, phone, s, h) {
  const { page } = d;
  const types = async project => (await s.ok('GET', `/projects/${project}/overview`)).overview.widgets.map(({ type }) => type);
  await step(`${at}: a layout of somebody's own is not changed, the widget is offered when one is added`, async () => {
    await s.ok('PUT', `/projects/${s.custom}/overview`, LAYOUT);
    const before = fs.readFileSync(s.file(s.custom, 'overview.json'), 'utf8');
    await h.open(undefined, s.custom);
    await page.waitForSelector('.ov-links', WAIT);
    await d.look();
    assert.deepEqual([await page.$(STAGE), fs.readFileSync(s.file(s.custom, 'overview.json'), 'utf8')], [null, before]);
    if (phone) return; // a layout is edited on a wide window
    await d.click('.ov-toolbar button', 'Edit layout');
    await d.click('.ov-toolbar button', 'Add widget');
    await d.has(`${DIALOG} button`, 'Design');
    const first = await page.$eval(`${DIALOG} .grid`, node => [node.previousElementSibling.textContent, node.querySelector('button span span').textContent]);
    assert.deepEqual(first, ['Needs you', 'Design']);
    await page.evaluate(selector => document.querySelector(`${selector} .grid button`).click(), DIALOG);
    await h.title('Should the list look like this?');
    assert.deepEqual([await page.$$(`${STAGE} button`).then(nodes => nodes.length), await h.place()], [0, '1 of 4'], 'nothing can be answered while the layout is edited');
    await d.click('.ov-toolbar button', 'Save layout');
    await d.has(BUTTON, 'Only the rows');
    assert.deepEqual(await types(s.custom), ['quick-links', 'design-stage']);
  });
  await step(`${at}: a project without topics does not show it by itself, with the first topic it does`, async () => {
    fs.rmSync(s.file(s.bare, 'design'), { recursive: true, force: true });
    await h.open(undefined, s.bare);
    await page.waitForSelector('.ov-widget', WAIT);
    await d.look();
    assert.deepEqual([await page.$(STAGE), (await types(s.bare)).includes('design-stage')], [null, false]);
    s.write(s.bare, `${HEAD}\n## Open questions\n\n${WHO}`);
    await d.look();
    await h.title('Who may extend a loan?');
    assert.equal(fs.existsSync(s.file(s.bare, 'overview.json')), false);
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-stage-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const views = [{ view: 'dashboard', base, prefix: '', name: 'shed' }];
      const dir = bundleDir(r);
      const host = dir ? await pageHost(dir, base) : null;
      if (host) views.push({ view: 'light Control UI page', base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', name: 'garden', theme: 'light' });
      try {
        for (const { view, name, ...where } of views) {
          const s = await seed(api, projects, name);
          for (const phone of [false, true]) {
            const page = await first.browser().newPage();
            await page.setViewport(phone ? PHONE : WIDE);
            await instrument(page);
            const d = driver(page, { ...where, asked: [] });
            const h = helpers(d, s);
            await page.setRequestInterception(true);
            page.on('request', (request) => {
              h.count(request);
              if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {});
            });
            page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
            await page.bringToFront();
            const at = `${view}, ${phone ? 390 : 1400} pixels`;
            await answering(d, at, phone, s, h);
            await failing(d, at, s, h);
            await others(d, at, s, h);
            await offering(d, at, phone, s, h);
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
