'use strict';

/**
 * T-557: the widget "Design" of the overview in a real browser: in the dashboard itself and in
 * the Control UI page, on a wide window and on a phone. The page part needs
 * `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-stage-e2e.js [part of a name]
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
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

const PAPER = `${STAGE} .ds-paper`;
const SLIDER = `${STAGE} [role="slider"]`;
const THEN = `${STAGE} .ds-then li`;
const LIST = 'assets/D-001/list.png';
const PHONE_IMAGE = 'assets/D-001/phone.png';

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
    fs.writeFileSync(s.file(project, 'design', 'assets', 'D-001', 'phone.png'), png({ width: 100, height: 300, color: [40, 160, 90] }));
    fs.writeFileSync(s.file(project, 'design', 'D-001-loans.md'), s.text);
  };
  // Tasks whose result deviates. `shots` are `[size, of, more]` of their screenshots.
  let files = 0;
  s.noTasks = async () => {
    for (const { id } of (await s.ok('GET', `/projects/${name}/tasks`)).tasks) await s.ok('PUT', `/projects/${name}/tasks/${id}`, { trashedAt: new Date().toISOString() });
    await api('DELETE', `/projects/${name}/tasks/trash`, { confirmation: 'empty-trash' });
  };
  s.deviate = async (shots = [], { note = 'A loan takes 21 days.' } = {}) => {
    const screenshots = [];
    for (const [size, of, more] of shots) {
      files += 1;
      const { path: file } = await s.ok('POST', `/projects/${name}/design/D-001/assets`, { filename: `built-${files}.png`, contentBase64: png({ color: [30, files % 250, 200], ...size }).toString('base64') });
      screenshots.push({ path: file, of, note: '', ...more });
    }
    const { task } = await s.ok('POST', `/projects/${name}/tasks`, { title: 'Lend a tool', description: 'One step.', status: 'open', design: { topic: 'D-001' } });
    const { version } = (await s.ok('POST', `/projects/${name}/tasks/${task.id}/claim`, { agent: 'worker' })).task.design;
    await s.ok('POST', `/projects/${name}/tasks/${task.id}/complete`, { agent: 'worker', design: { result: 'deviates', version, note, screenshots } });
    return { id: task.id, screenshots };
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
    /** A deviation is what the stage shows, and its images are there. */
    deviation: async (text, shots, more) => {
      await s.noTasks();
      s.write(s.name, text);
      await s.ok('GET', `/projects/${s.name}/design`);
      const made = await s.deviate(shots, more);
      await h.open();
      await h.is('deviation');
      return made;
    },
    slider: async () => {
      await page.waitForSelector(`${PAPER}:not(.is-loading)`, WAIT);
      await d.frames();
    },
    /** Looks at all of what was built. */
    uncover: async () => {
      await h.slider();
      await page.focus(SLIDER);
      await page.keyboard.press('Home');
      await h.isAt(0);
      // The card has taken it in once it no longer asks for it.
      await page.waitForFunction(selector => !document.querySelector(selector).textContent.includes('Drag to compare.'), WAIT, STAGE);
    },
    at: () => page.$eval(SLIDER, node => Number(node.getAttribute('aria-valuenow'))),
    isAt: value => page.waitForFunction((selector, wanted) => Number(document.querySelector(selector).getAttribute('aria-valuenow')) === wanted, WAIT, SLIDER, value),
    box: selector => page.$eval(selector, node => { const { left, top, width, height, right, bottom } = node.getBoundingClientRect(); return { left, top, width, height, right, bottom }; }),
    /** All of each of these can be seen in the card, without scrolling in it. */
    inSight: async selector => assert.deepEqual(await page.$$eval(selector, nodes => nodes.filter((node) => {
      const box = node.getBoundingClientRect();
      if (!box.height) return true;
      for (let at = node.parentElement; at && !at.matches('.ov-cell'); at = at.parentElement) {
        const { top, bottom } = at.getBoundingClientRect();
        if (getComputedStyle(at).overflowY !== 'visible' && (box.top < top - 1 || box.bottom > bottom + 1)) return true;
      }
      return false;
    }).map(node => node.textContent)), []),
    /** The next answer goes on, and its body is what this resolves to. */
    sent: () => new Promise((resolve) => {
      h.instead((request) => {
        resolve(JSON.parse(d.prefix ? JSON.parse(request.postData()).params.body : request.postData()));
        request.continue().catch(() => {});
      });
    }),
    then: () => page.$$eval(THEN, nodes => nodes.map(node => node.textContent)),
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
    assert.deepEqual(await h.then(), ['Yes (recommended): the list gets shorter.', 'Only the rows: late loans stay as they are.']);
    assert.deepEqual(await page.$$eval(BUTTON, nodes => nodes.slice(0, 2).map(node => document.getElementById(node.getAttribute('aria-describedby')).textContent)), await h.then(), 'heard with the button');
    await h.inSight(THEN);
    if (phone) assert.equal(new Set(await page.$$eval(BUTTON, nodes => nodes.map(node => node.getBoundingClientRect().top))).size, 1, 'all buttons in one line');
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
    // A browser that cannot run it safely: its page says so, and nothing of the prototype is loaded.
    await h.open();
    await h.is('prototype');
    const loaded = [];
    d.answer = (request, url) => {
      if (url.includes('/prototypes')) loaded.push(url);
      if (!url.endsWith('/prototype-frame')) return false;
      request.respond({ contentType: 'text/html', body: "<script>parent.postMessage({ type: 'flowboard:prototype', state: 'ready', isolated: false, reason: 'no-report' }, '*')</script>" }).catch(() => {});
      return true;
    };
    await h.press('Try it');
    await d.has(`${DIALOG} .design-prototype-notice`, 'This browser cannot run prototypes safely, so you see the preview image.');
    await page.waitForFunction(selector => document.querySelector(`${selector} .design-image-large img`)?.naturalWidth === 300, WAIT, DIALOG);
    assert.deepEqual([loaded, await page.$('iframe')], [[], null]);
    await d.fits(DIALOG);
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

const WIDE_SHOT = { width: 600, height: 400 };
const PAIR = `${HEAD}\n## Screens\n\n### List\n\n- file: [list.png](${LIST})\n`;
const TWO = `${PAIR}\n### On a phone\n\n- file: [phone.png](${PHONE_IMAGE})\n`;
const TAKES = 'Update design: what was built becomes a decision of the topic. “List” gets the screenshot as its new image. Earlier versions keep the old one.';

async function comparing(d, at, phone, s, h) {
  const { page } = d;
  await step(`${at}: design and result lie on top of each other, and the handle follows the mouse and the keyboard`, async () => {
    const { id } = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    await h.title(`${id} built something different`);
    await h.slider();
    const images = await page.$$eval(`${PAPER} img`, nodes => nodes.map((node) => { const { left, top, width, height } = node.getBoundingClientRect(); return [node.alt, left, top, width, height]; }));
    assert.deepEqual(images.map(([alt]) => alt), ['List, design', 'List, built']);
    assert.deepEqual(images[0].slice(1), images[1].slice(1), 'at the same place, as large as each other');
    assert.ok(Math.abs(images[0][3] / images[0][4] - 1.5) < 0.02, 'not distorted');
    assert.deepEqual(await page.$$eval(`${PAPER} .ds-tag`, nodes => nodes.map(node => node.textContent)), ['Design', 'Built']);
    const paper = await h.box(PAPER);
    // What is painted there: the colors of the two files.
    const painted = async (x) => {
      const shot = await page.screenshot({ encoding: 'base64', clip: { x: Math.round(paper.left + paper.width * x), y: Math.round(paper.top + 12), width: 2, height: 2 } });
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.drawImage(image, 0, 0);
        const [red, , blue] = canvas.getImageData(0, 0, 1, 1).data;
        return red > blue ? 'design' : 'built';
      }, shot);
    };
    assert.deepEqual([await h.at(), await painted(0.3), await painted(0.7)], [50, 'design', 'built']);
    const y = paper.top + paper.height / 2;
    if (!phone) {
      await page.mouse.move(paper.left + paper.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(paper.left + paper.width * 0.8, y, { steps: 4 });
      await page.mouse.up();
      await h.isAt(80);
      assert.equal(await painted(0.7), 'design');
      await page.mouse.move(paper.left + paper.width * 0.3, y);
      await d.frames();
      assert.equal(await h.at(), 80, 'let go');
      await page.mouse.click(paper.left + paper.width * 0.25, y);
      await h.isAt(25);
      await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), WAIT, SLIDER);
    }
    await page.focus(SLIDER);
    const heard = () => page.$eval(SLIDER, node => [node.getAttribute('aria-label'), node.getAttribute('aria-valuetext')]);
    for (const [key, value] of [['Home', 0], ['ArrowLeft', 0], ['ArrowRight', 5], ['ArrowUp', 10], ['ArrowDown', 5], ['PageUp', 25], ['End', 100], ['ArrowRight', 100], ['ArrowLeft', 95]]) {
      await page.keyboard.press(key);
      await h.isAt(value);
    }
    assert.deepEqual(await heard(), ['Compare design and built: List', '95 percent design, 5 percent built']);
    await page.keyboard.press('Home');
    await h.isAt(0);
    assert.equal(await painted(0.05), 'built');
    assert.equal(h.posts, 0);
    await d.fits(STAGE);
    assert.deepEqual((await contrasts(page, STAGE)).filter(([ratio]) => ratio < 4.5), []);
  });
  if (phone) {
    await step(`${at}: a finger moves the handle sideways, and up or down it scrolls the page`, async () => {
      await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
      await h.slider();
      const paper = await h.box(PAPER);
      const [x, y] = [paper.left + paper.width / 2, paper.top + paper.height * 0.8];
      const session = await page.createCDPSession();
      const swipe = async (dx, dy) => {
        const touch = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
        await touch('touchStart', { x, y });
        for (let i = 1; i <= 8; i++) await touch('touchMove', { x: x + (dx * i) / 8, y: y + (dy * i) / 8 });
        await touch('touchEnd');
      };
      const scrolled = () => page.evaluate((selector) => {
        for (let node = document.querySelector(selector); node; node = node.parentElement) if (node.scrollTop) return node.scrollTop;
        return 0;
      }, PAPER);
      await swipe(paper.width * 0.3, 0);
      await h.isAt(80);
      assert.equal(await scrolled(), 0);
      await swipe(0, -120);
      await page.waitForFunction((selector) => {
        for (let node = document.querySelector(selector); node; node = node.parentElement) if (node.scrollTop > 40) return true;
        return false;
      }, WAIT, PAPER);
      assert.equal(await h.at(), 80, 'the handle stays where it was');
      await session.detach();
    });
  }
  await step(`${at}: one of another height ends where it ends, and of very high ones the top is shown and said`, async () => {
    await h.deviation(PAIR, [[{ width: 900, height: 300 }, LIST]]);
    await h.slider();
    const sizes = () => page.$$eval(`${PAPER} img`, nodes => nodes.map((node) => { const { top, width, height } = node.getBoundingClientRect(); return { top, width, ratio: width / height }; }));
    const [design, built] = await sizes();
    assert.deepEqual([design.top, design.width], [built.top, built.width]);
    assert.ok(Math.abs(design.ratio - 1.5) < 0.02 && Math.abs(built.ratio - 3) < 0.04, `not distorted: ${design.ratio}, ${built.ratio}`);
    // Only what somebody has seen is taken with one tap.
    assert.deepEqual(await h.buttons(), ['Update design…', 'Keep design, reopen task']);
    await d.has(`${STAGE} .ds-notice`, 'Drag to compare. To the left you see all of what was built.');
    await page.focus(SLIDER);
    await page.keyboard.press('End');
    await h.isAt(100);
    assert.equal((await h.buttons())[0], 'Update design…', 'to the right there is only the design');
    await h.uncover();
    await d.has(BUTTON, 'Update design');
    await page.keyboard.press('End');
    await h.isAt(100);
    assert.deepEqual(await h.buttons(), ['Update design', 'Keep design, reopen task'], 'it was seen');
    await h.deviation(TWO, [[{ width: 100, height: 320 }, PHONE_IMAGE]]);
    await h.slider();
    const [high] = await sizes();
    assert.ok(Math.abs(high.ratio - 1 / 3) < 0.02);
    await d.has(`${STAGE} .ds-notice`, 'You see only the top of the images.');
    await d.has(BUTTON, 'Update design…');
    // The way to all of it, both images in turn.
    await d.click(`${STAGE} .ds-large`);
    await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .design-image-large img`)].filter(({ naturalWidth }) => naturalWidth).length === 2, WAIT, DIALOG);
    assert.equal(await page.$$eval(`${DIALOG} .design-sides button`, nodes => nodes.map(node => node.textContent.replace(/\d+/, 'N')).join()), 'Design, version N,Built');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.press('Update design…');
    await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
    assert.equal(h.posts, 0, 'nothing is saved before all of it was there to be seen');
  });
  await step(`${at}: one tap takes what was built, with the screenshot that was on screen, as the dialog does`, async () => {
    const send = async (press) => {
      const { screenshots: [{ path: file }] } = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
      const { revision, deviations: [{ id }] } = await s.ok('GET', `/projects/${s.name}/design/D-001`);
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(s.file(s.name, 'design', file))).digest('hex');
      await h.slider();
      const sent = h.sent();
      await press();
      const body = await sent;
      await h.is('saved');
      assert.deepEqual(body, { kind: 'accept', target: id, expectedRevision: revision, images: [{ of: LIST, path: file, sha256 }] });
      assert.ok(s.read().includes(`(${file})`), 'the screenshot is the image of the design now');
      await d.has(`${STAGE} .ds-saved`, 'What was built is a decision of “Loans” now.');
      return Object.keys(body);
    };
    const direct = await send(async () => {
      await h.uncover();
      assert.deepEqual(await h.then(), [TAKES, 'Keep design: the task goes back to work with your reason.']);
      await h.inSight(THEN);
      await h.press('Update design');
      assert.equal(await page.$(DIALOG), null);
    });
    const inDialog = await send(async () => {
      await h.press('Keep design');
      await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} button`)].some(node => node.textContent === 'Update design' && !node.disabled), WAIT, DIALOG);
      await d.click(`${DIALOG} button`, 'Update design');
      await h.noDialog();
    });
    assert.deepEqual(direct, inDialog);
  });
  await step(`${at}: as long as the screenshot is not there, the button leads to the dialog`, async () => {
    await s.noTasks();
    s.write(s.name, PAIR);
    await s.ok('GET', `/projects/${s.name}/design`);
    const { screenshots: [{ path: file }] } = await s.deviate([[WIDE_SHOT, LIST]]);
    const waits = [];
    d.answer = (request, url) => {
      const query = d.prefix ? request.postData() || '' : request.url();
      if (!`${url}${decodeURIComponent(query)}`.includes(file) || url.endsWith('/answers')) return false;
      waits.push(request);
      return true;
    };
    const { answer } = d;
    await page.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); });
    await d.open({ project: s.name }, { keep: true });
    assert.equal(d.answer, answer);
    h.posts = 0;
    await h.is('deviation');
    await h.press('Update design');
    await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
    await d.has(`${DIALOG} [data-waits]`, 'The screenshots are still loading.');
    assert.equal(h.posts, 0);
    d.answer = null;
    for (const request of waits) request.continue().catch(() => {});
    await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} button`)].some(node => node.textContent === 'Update design' && !node.disabled), WAIT, DIALOG);
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.uncover();
    await h.press('Update design');
    await h.is('saved');
    assert.equal(h.posts, 1, 'what the dialog has forgotten counts again once it is seen here');
  });
  await step(`${at}: to keep the design takes a reason, in the known dialog, and the task goes back`, async () => {
    const { id } = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    await h.slider();
    await h.press('Keep design, reopen task');
    await page.waitForSelector(FIELD, WAIT);
    await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), WAIT, FIELD);
    await page.type(FIELD, 'Loans are short.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.has(`${STAGE} .ds-trouble`, 'You have begun an answer. It is not saved yet.');
    await h.focusOn('built something different');
    assert.deepEqual(await h.buttons(), ['Go on with your answer'], 'no tap forgets the reason');
    await h.press('Go on with your answer');
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, WAIT, FIELD, 'Loans are short.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Reopen task');
    await h.noDialog();
    await d.has(`${STAGE} .ds-saved`, 'The design stays as it is. The task has your reason: “Loans are short.”');
    const { task } = await s.ok('GET', `/projects/${s.name}/tasks/${id}`);
    assert.deepEqual([task.status, s.read()], ['in-progress', s.text]);
  });
  await step(`${at}: a task that is at work again is not reopened, and that is said`, async () => {
    const { id } = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    await s.ok('PUT', `/projects/${s.name}/tasks/${id}`, { status: 'in-progress' });
    await h.open();
    await h.slider();
    assert.deepEqual(await h.buttons(), ['Update design…', 'Keep design']);
    assert.equal((await h.then())[1], 'Keep design: whoever works on the task gets your reason.');
    await d.has(`${STAGE} .ds-notice`, `${id} is open again already.`);
  });
  await step(`${at}: without a pair there is no handle: what is there has its name, and why is said`, async () => {
    const shown = () => page.$$eval(`${STAGE} .ds-picture img`, nodes => nodes.map(node => node.alt));
    const isAlone = async (alt, tag, why) => {
      await page.waitForSelector(`${STAGE} .ds-picture > img[alt="${alt}"]`, WAIT);
      await d.has(`${STAGE} .ds-notice`, why);
      assert.deepEqual([await shown(), await d.text(`${STAGE} .ds-picture .ds-tag`), await page.$(SLIDER)], [[alt], tag, null]);
      assert.match((await h.buttons())[0], /^Update design.*…$/);
      await h.press('Update design');
      await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
      assert.equal(h.posts, 0);
      await d.fits(STAGE);
    };
    // Not there any more, replaced, and not known where it belongs.
    const gone = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    fs.rmSync(s.file(s.name, 'design', gone.screenshots[0].path));
    await h.open();
    await isAlone('List, design', 'Design', 'The screenshot cannot be shown:');
    const replaced = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    fs.writeFileSync(s.file(s.name, 'design', replaced.screenshots[0].path), png({ width: 500, height: 100 }));
    await h.open();
    await isAlone('List, design', 'Design', 'this is not the screenshot that was reported.');
    await h.deviation(PAIR, [[WIDE_SHOT, null]]);
    await isAlone('Result, built', 'Built', 'It is not known which image of the design this belongs to.');
    // None was sent: the text has the whole width, and one tap can answer.
    await h.deviation(PAIR, []);
    await d.has(`${STAGE} .ds-notice`, 'There is no screenshot of the result.');
    const [stage, main] = await Promise.all([STAGE, `${STAGE} .ds-main`].map(h.box));
    assert.ok(stage.width - main.width < 4);
    const sent = h.sent();
    await h.press('Update design');
    assert.equal((await sent).images, undefined);
    await h.is('saved');
  });
  await step(`${at}: of several screenshots the first one that can be used is shown, the others are named and lie in the dialog`, async () => {
    const { screenshots } = await h.deviation(TWO, [[{ width: 100, height: 300 }, PHONE_IMAGE], [WIDE_SHOT, LIST]]);
    fs.rmSync(s.file(s.name, 'design', screenshots[0].path));
    await h.open();
    await h.slider();
    assert.equal(await page.$eval(`${PAPER} img`, node => node.alt), 'List, design');
    await d.has(`${STAGE} .ds-more`, '1 more screenshot');
    // The field for a reason nobody wrote is not there for the other answer.
    await h.press('Keep design');
    await page.waitForSelector(FIELD, WAIT);
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.press('Update design…');
    await page.waitForFunction(selector => document.querySelectorAll(`${selector} .design-compare`).length === 2, WAIT, DIALOG);
    assert.deepEqual([h.posts, await page.$(FIELD)], [0, null]);
  });
  await step(`${at}: the pager leads from the comparison to the next, and the title to the topic`, async () => {
    await h.deviation(`${PAIR}\n${ASSUMED}`, [[WIDE_SHOT, LIST]]);
    await h.slider();
    await page.focus(`${STAGE} button.ds-pager`);
    for (const [place, kind] of [['2 of 3', 'assumption'], ['3 of 3', 'assumption'], ['1 of 3', 'deviation']]) {
      await page.keyboard.press('Enter');
      await page.waitForFunction((selector, wanted) => document.activeElement === document.querySelector(selector) && document.activeElement.textContent === wanted, WAIT, `${STAGE} .ds-pager`, place);
      await h.is(kind);
    }
    await h.slider();
    await d.click(`${STAGE} .ds-title`);
    await d.title('Loans');
    await s.noTasks();
  });
}

async function offering(d, at, phone, s, h) {
  const { page } = d;
  const types = async project => (await s.ok('GET', `/projects/${project}/overview`)).overview.widgets.map(({ type }) => type);
  await step(`${at}: whose layout it is stands in one line`, async () => {
    for (const [project, short, long] of [[s.name, 'Default layout', 'Default layout — your agent can compose this page via the overview API'], [s.custom, 'Custom layout', 'Custom layout']]) {
      await s.ok('PUT', `/projects/${s.custom}/overview`, LAYOUT);
      await h.open(project === s.name ? HEAD : undefined, project);
      await page.waitForSelector('.task-discipline-options', WAIT);
      const [note] = await page.$$eval('.ov-toolbar-note', nodes => nodes.filter(node => node.checkVisibility()).map(node => ({ text: node.textContent, high: node.getBoundingClientRect().height, cut: node.scrollWidth > node.clientWidth })));
      assert.equal(note.text, phone ? short : long);
      assert.deepEqual([note.high < 24, note.cut], [true, false]);
      const [{ top, bottom }, control] = await Promise.all(['.ov-toolbar', '.task-discipline-control'].map(h.box));
      assert.ok(control.top >= top && control.bottom <= bottom && bottom - top < 50);
      await d.fits('.ov-toolbar');
    }
  });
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
            await comparing(d, at, phone, s, h);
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
