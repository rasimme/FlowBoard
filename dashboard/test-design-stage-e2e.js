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
const SHOWN = `${THEN}:not([hidden])`;
const FOLD = `${STAGE} .ds-fold`;
const PICTURE = `${STAGE} .ds-picture`;
const LIST = 'assets/D-001/list.png';
const PHONE_IMAGE = 'assets/D-001/phone.png';

const SHAPES = { wide: { width: 320, height: 200 }, square: { width: 210, height: 200 }, high: { width: 100, height: 210 } };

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
// The same question short, as long as many are, and longer than there is room for.
const MEDIUM = `### Should the tool list show the same columns on a tablet as on a computer?

There is less room on the tablet in the club house. Today people scroll sideways there to see the return date.

- Same columns: people keep scrolling sideways, but nothing is missing.
- Fewer columns: the return date is always in sight, the place moves to the detail page.
- Own view: cards instead of a table, which has to be built and kept up to date.
- file: [New list](assets/D-001/list.png)

Recommended: Fewer columns
`;
const VERY_LONG = `### Should the tool list show the same columns and buttons on the tablet in the club house as on a computer, or a view of its own that is made for small screens?

There is less room on the tablet. Today people scroll sideways there to see the return date, and some do not know that they can.

The volunteers asked for this three times.

- The same columns and buttons everywhere: people keep scrolling sideways, but nothing is missing and there is only one table to keep up to date.
- Fewer columns on the small screens: the return date is always in sight, the place and the condition move to the detail page of the tool.
- A view of its own only for the tablet: cards instead of a table, which has to be built, tested and kept up to date beside the other one.
- file: [New list](assets/D-001/list.png)

Recommended: Fewer columns on the small screens
`;
// Longer than any place on a wide window, and than the place of its own that it has on a phone.
const ENDS = 'All old entries are lost with that.';
const MUCH = `${'Today people scroll sideways on the tablet in the club house to see the return date, and some do not know that they can. '.repeat(14)}${ENDS}`;
const UNREAD = `### Should the old list go?\n\n${MUCH}\n\n- Yes: the list gets shorter.\n- No: all stays as it is.\n- file: [New list](assets/D-001/wide.png)\n\nRecommended: Yes\n`;
const asked = (...questions) => `${HEAD}\n## Open questions\n\n${questions.join('\n')}`;
const ASSUMED = '## Assumptions\n\n- 2026-03-10, planner: A member can have several loans.\n- 2026-03-11, planner: Tools are **never** sold.\n';
const LOANS = `${HEAD}\n${ASSUMED}\n## Open questions\n\n${LOOK}\n${WHO}`;
const LAYOUT = { version: 1, layout: 'grid', widgets: [{ id: 'links', type: 'quick-links', grid: { x: 0, y: 0, w: 4, h: 2 } }] };

// As small as the widget can be made, see `minSize` in overview.js.
const SMALLEST = { version: 1, layout: 'grid', widgets: [{ id: 'design', type: 'design-stage', grid: { x: 0, y: 0, w: 4, h: 3 } }] };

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
    for (const [shape, size] of Object.entries(SHAPES)) fs.writeFileSync(s.file(project, 'design', 'assets', 'D-001', `${shape}.png`), png({ ...size, color: [200, 120, 40] }));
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
    /** It takes a tap now. Not before the topics were read: on a busy computer the first list comes without them. */
    steady: () => page.waitForSelector(`${STAGE} .ds[data-steady]:not([data-stage="loading"], [data-stage="quiet"]) .ds-card[data-ready]`, WAIT),
    /** Shows what follows from the other answers, or folds it again. */
    unfold: async (open = true) => {
      await h.steady();
      await page.click(FOLD);
      await page.waitForSelector(`${FOLD}[aria-expanded="${open}"]`, WAIT);
      await d.frames();
    },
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
      await page.waitForFunction(selector => !document.querySelector(`${selector} .is-hint`) && !document.querySelector(selector).textContent.includes('all the way to the left'), WAIT, STAGE);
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
    /**
     * The title and every button can be seen whole and pressed, a part that is cut says so, and
     * a button only saves at once if the text of the card and all that follows is in sight.
     * Resolves to how it is; `read` is whether that goes for the text, or says that it was read before.
     */
    inOrder: async ({ read: before = false } = {}) => {
      const look = () => page.evaluate((selector, wasRead) => {
        const card = document.querySelector(selector);
        const [title, list, text] = ['h3', '.ds-then', '.ds-text'].map(part => card.querySelector(part));
        const buttons = [...card.querySelectorAll('.ds-actions button')];
        const whole = (node) => {
          const { top, bottom, left, right } = node.getBoundingClientRect();
          for (let at = node.parentElement; at && !at.matches('.ov-cell'); at = at.parentElement) {
            const box = at.getBoundingClientRect();
            if (box.top > top + 1 || box.bottom < bottom - 1 || box.left > left + 1 || box.right < right - 1) return false;
          }
          return bottom > top;
        };
        const wrong = [];
        if (!whole(title) || title.scrollHeight > title.clientHeight + 1) wrong.push('the title is cut');
        if (!buttons.length) wrong.push('no buttons');
        for (const button of buttons) {
          const { left, top, width, height } = button.getBoundingClientRect();
          if (!whole(button) || !button.contains(document.elementFromPoint(left + width / 2, top + height / 2))) wrong.push(`“${button.textContent}” is not in sight`);
        }
        for (const part of [text, list]) {
          const more = part.scrollHeight - part.clientHeight - part.scrollTop > 1;
          const marked = part.classList.contains('is-cut') && getComputedStyle(part).maskImage !== 'none';
          if (more !== Boolean(part.nextElementSibling.matches('.ds-below')) || more !== marked) wrong.push(`${part.className} ${more ? 'does not say' : 'says'} that there is more`);
        }
        // What a question or a deviation is about, above the line where it begins to fade.
        const { top, bottom } = text.getBoundingClientRect();
        const end = text.classList.contains('is-cut') ? bottom - 14 : bottom;
        const read = wasRead || [...text.querySelectorAll('[data-asked]')].every((part) => {
          const box = part.getBoundingClientRect();
          return box.top >= top - 1 && box.bottom <= end + 1 && part.scrollHeight <= part.clientHeight + 1;
        });
        // Each answer for itself: what is folded or cut was not seen.
        const parts = [...list.children].map(part => !part.hidden && whole(part));
        const seen = parts.every((part, index) => part || list.children[index].hidden);
        const names = buttons.map(button => button.firstChild.data);
        if (names[0] !== 'Answer…') {
          parts.forEach((part, index) => {
            const name = names[index];
            if (name.startsWith('Keep design')) return;
            if (!(part && read) && !name.endsWith('…')) wrong.push(`saves unseen: ${name}`);
            if (part && read && name.endsWith('…') && !name.startsWith('Update design')) wrong.push(`asks though it was seen: ${name}`);
          });
        }
        return { wrong, seen, read, names, image: Boolean(card.querySelector('.ds-picture')), width: card.offsetWidth };
      }, STAGE, before);
      await page.waitForSelector(THEN, WAIT);
      // Until two looks in a row are the same: right after a change of the size it still adapts.
      let now = await look();
      let still = false;
      for (const until = Date.now() + 5000; !(still && !now.wrong.length) && Date.now() < until;) {
        await d.frames();
        const next = await look();
        still = JSON.stringify(next) === JSON.stringify(now);
        now = next;
      }
      assert.equal(now.wrong.join('; '), '', `a card ${now.width} pixels wide: ${now.wrong.join('; ')}`);
      assert.ok(still, `a card ${now.width} pixels wide does not come to rest`);
      return now;
    },
    label: () => page.$eval(BUTTON, node => node.firstChild.data),
    labelIs: text => page.waitForFunction((selector, wanted) => document.querySelector(selector)?.firstChild.data === wanted, WAIT, BUTTON, text)
      .catch(async () => assert.equal(await h.label(), text)),
    /** Scrolls through what follows from the answers. How much of it, and of the text, has room depends on the font. */
    readThen: async () => {
      await page.evaluate(async (selector) => {
        const list = document.querySelector(`${selector} .ds-then`);
        for (let i = 0; i < 500 && list.scrollTop + list.clientHeight < list.scrollHeight - 1; i++) {
          list.scrollTop += 8;
          await new Promise(requestAnimationFrame);
        }
      }, STAGE);
      await d.frames();
    },
    /** Scrolls through what the card is about, a step in each frame; on a phone it has a place of its own. Resolves to the steps. */
    readAll: async (step = 60) => {
      const steps = await page.evaluate(async (selector, by) => {
        const frame = () => new Promise(requestAnimationFrame);
        const text = document.querySelector(`${selector} .ds-text`);
        let done = 0;
        for (; done < 500; done++) {
          const node = [text, ...text.children].find(part => getComputedStyle(part).overflowY !== 'visible' && part.scrollTop + part.clientHeight < part.scrollHeight - 1);
          if (!node) break;
          node.scrollTop += by;
          await frame();
        }
        return done;
      }, STAGE, step);
      await d.frames();
      return steps;
    },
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
  await step(`${at}: one tap answers a question only once its whole text was in sight, else the dialog has the answer`, async () => {
    const field = text => page.waitForFunction((selector, wanted) => document.querySelector(selector)?.value === wanted, WAIT, FIELD, text);
    await h.open(asked(UNREAD, LOOK));
    await h.steady();
    await h.inSight(SHOWN); // what follows from it is there, only the text is not
    assert.deepEqual(await h.buttons(), ['Yes… (recommended)', 'No…', 'Other…']);
    await h.press('Yes…');
    await field('Yes: the list gets shorter.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.has(BUTTON, 'Yes…');
    assert.deepEqual([h.posts, s.read()], [0, s.text]);
    // Half of it is not all of it.
    await page.evaluate((selector) => {
      const text = document.querySelector(`${selector} .ds-text`);
      const node = [text, ...text.children].find(part => getComputedStyle(part).overflowY !== 'visible' && part.scrollHeight > part.clientHeight + 1);
      node.scrollTop = (node.scrollHeight - node.clientHeight) / 2;
    }, STAGE);
    await d.frames();
    assert.equal(await h.label(), 'Yes…');
    assert.ok(await h.readAll() > 1);
    await h.labelIs('Yes');
    // What follows from the other answer is still folded.
    assert.deepEqual(await h.buttons(), ['Yes (recommended)', 'No…', 'Other…']);
    // The next question was not read with it, and neither was this one after another look.
    await d.click(`${STAGE} button.ds-pager`);
    await h.title('Should the list look like this?');
    await h.steady();
    assert.equal(await h.label(), 'Yes', 'a short one takes one tap at once');
    await d.click(`${STAGE} button.ds-pager`);
    await h.title('Should the old list go?');
    await h.steady();
    await h.labelIs('Yes…');
    await h.readAll();
    await h.labelIs('Yes');
    // Unfolding takes room from the text, but it was read.
    await h.unfold();
    await h.labelIs('Yes');
    // Another text was not.
    s.write(s.name, s.text.replaceAll('All old entries', 'All new entries'));
    await d.look();
    await d.has(`${STAGE} .ds-about`, 'All new entries');
    await h.labelIs('Yes…');
    await h.steady();
    await h.readAll();
    await h.labelIs('Yes');
    await h.press('Yes');
    await h.is('saved');
    assert.deepEqual([await page.$(DIALOG), h.posts], [null, 1]);
    assert.match(s.read(), /, user\. Yes: the list gets shorter\./);
  });
  await step(`${at}: a question without a text of its own takes one tap, one whose recommendation is no answer shows that first`, async () => {
    await h.open(asked('### Tea or coffee?\n\n- Tea: it is cheaper.\n- Coffee: all are awake.\n\nRecommended: Tea\n'));
    await h.steady();
    assert.equal(await page.$(`${STAGE} [data-asked]`), null);
    await h.labelIs('Tea');
    await h.open(asked(`### Tea or coffee?\n\n- Tea: it is cheaper.\n- Coffee: all are awake.\n\nRecommended: neither, ${MUCH}\n`));
    await h.unfold();
    if (phone) await h.labelIs('Tea'); // it is there as a whole
    else {
      await h.labelIs('Tea…');
      await h.readAll();
      await page.$eval(`${STAGE} .ds-then`, (node) => { node.scrollTop = 1; node.scrollTop = 0; });
      await h.labelIs('Tea');
    }
    assert.equal(h.posts, 0);
  });
  await step(`${at}: answers that change places take no tap at once`, async () => {
    const KEEP = '### What about the old list?\n\n- Keep it: nothing is lost.\n- Delete it: it cannot be brought back.\n';
    await h.open(asked(KEEP));
    await d.has(BUTTON, 'Keep it…');
    await h.unfold();
    s.write(s.name, asked(KEEP.replace(/(- Keep.*\n)(- Delete.*\n)/, '$2$1')));
    const tapped = page.evaluate(async (selector) => {
      while (document.querySelector(selector).textContent === 'Keep it') await new Promise(requestAnimationFrame);
      const button = document.querySelector(selector);
      button.click();
      return button.textContent;
    }, BUTTON);
    await d.look();
    assert.equal(await tapped, 'Delete it');
    await d.frames();
    assert.deepEqual([h.posts, await page.$(`${STAGE} .ds-trouble`), s.read()], [0, null, s.text]);
    await h.press('Keep it');
    await h.is('saved');
    assert.match(s.read(), /, user\. Keep it: nothing is lost\./);
  });
  await step(`${at}: what follows is shown as it is saved`, async () => {
    await h.open(asked('### Which name?\n\n- Short: one and \\_\\_two\\_\\_.\n- Long: all.\n'));
    await d.has(BUTTON, 'Short');
    const [shown] = await h.then();
    await h.unfold();
    await h.press('Short');
    await h.is('saved');
    assert.equal(await d.text(`${STAGE} .ds-saved`), `Your decision in “Loans”: “${shown}”`);
    assert.equal(shown, 'Short: one and __two__.');
  });
  await step(`${at}: a decision that was begun is not lost by “Confirm”`, async () => {
    await h.open(`${HEAD}\n${ASSUMED}`);
    await h.press('Decide differently');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Only one.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.has(`${STAGE} .ds-trouble`, 'You have begun a decision. It is not saved yet.');
    assert.deepEqual(await h.buttons(), ['Go on with your decision']);
    await h.press('Go on with your decision');
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, WAIT, FIELD, 'Only one.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save decision');
    await h.is('saved');
    assert.match(s.read(), /Only one\./);
  });
  await step(`${at}: the last one that waits is announced without a place`, async () => {
    await h.open(asked(LOOK, WHO));
    await d.click(`${STAGE} button.ds-pager`);
    await d.has(`${STAGE} .ds > [role="status"]`, '2 of 2: Who may extend a loan?');
    s.write(s.name, asked(LOOK));
    await d.look();
    await h.title('Should the list look like this?');
    assert.deepEqual([await h.place(), await d.text(`${STAGE} .ds > [role="status"]`)], [null, 'Should the list look like this?']);
  });
  if (phone) {
    await step(`${at}: a wide and a square image can be seen whole, a high one from its top, in the same place`, async () => {
      const sizes = { wide: [320, 200], photo: [320, 240], square: [200, 200], high: [100, 210] };
      const named = shape => LOOK.replace('look like this', `look like this ${shape} one`).replace('list.png', `phone-${shape}.png`);
      s.write(s.name, HEAD);
      for (const [shape, [width, height]] of Object.entries(sizes)) fs.writeFileSync(s.file(s.name, 'design', 'assets', 'D-001', `phone-${shape}.png`), png({ width, height, color: [200, 120, 40] }));
      await h.open(asked(...Object.keys(sizes).map(named)));
      const places = [];
      for (const [shape, [width, height]] of Object.entries(sizes)) {
        await h.title(`Should the list look like this ${shape} one?`);
        await page.waitForSelector(`${STAGE} .ds-picture img`, WAIT);
        await h.steady();
        const [place, image] = await Promise.all([PICTURE, `${STAGE} .ds-picture img`].map(h.box));
        places.push([place.top, place.width, place.height].join(' '));
        assert.ok(Math.abs(image.width / image.height - width / height) < 0.03, `${shape}: not distorted`);
        assert.ok(image.left >= place.left - 1 && image.right <= place.right + 1 && image.top >= place.top - 1, `${shape}: ${JSON.stringify([place, image])}`);
        assert.ok(Math.abs((image.left + image.right) / 2 - (place.left + place.right) / 2) < 1, `${shape}: in the middle`);
        assert.equal(image.bottom > place.bottom + 1, shape === 'high', `${shape}: ${image.bottom} of ${place.bottom}`);
        await d.click(`${STAGE} button.ds-pager`);
      }
      assert.equal(new Set(places).size, 1, `the place stays as it is: ${places.join(' | ')}`);
    });
    await step(`${at}: a finger finds the title and the way to more images`, async () => {
      await h.open(asked(LOOK.replace('\nRecommended', '- file: [On a phone](assets/D-001/phone.png)\n\nRecommended')));
      await d.has(`${STAGE} .ds-more`, '1 more image');
      await h.steady();
      const reached = await page.evaluate((selector) => {
        const reach = (part) => {
          const node = document.querySelector(`${selector} ${part}`);
          node.scrollIntoView({ block: 'center' });
          const { left, top, width, height } = node.getBoundingClientRect();
          let high = 0;
          for (let y = top; y < top + height; y++) if (document.elementFromPoint(left + width / 2, y) === node) high += 1;
          return high;
        };
        return ['.ds-title', '.ds-more', '.ds-actions button'].map(reach);
      }, STAGE);
      assert.ok(reached.every(high => high >= 44), String(reached));
      assert.equal(await page.$(`${STAGE} .ds-below`), null, 'nothing is cut on a phone');
    });
  }
  await step(`${at}: a question is there by itself, with its image, its short text and its answers`, async () => {
    await h.open(LOANS);
    await h.title('Should the list look like this?');
    await page.waitForSelector(`${STAGE} img[alt="New list"]`, WAIT);
    assert.equal(await d.text(`${STAGE} .ds-kind`), 'Question · Loans');
    assert.equal(await h.place(), '1 of 4');
    assert.equal((await d.text(`${STAGE} .ds-about`)).trim(), 'One line for each tool. Nothing is built yet.', 'without the answers and the recommendation');
    assert.deepEqual(await h.buttons(), ['Yes (recommended)', 'Only the rows…', 'Other…']);
    assert.deepEqual(await page.$$eval(BUTTON, nodes => nodes.map(node => node.classList.contains('is-main'))), [true, false, false]);
    assert.deepEqual(await h.then(), ['Yes (recommended): the list gets shorter.', 'Only the rows: late loans stay as they are.']);
    assert.deepEqual(await page.$$eval(BUTTON, nodes => nodes.slice(0, 2).map(node => document.getElementById(node.getAttribute('aria-describedby')).textContent)), await h.then(), 'heard with the button');
    assert.deepEqual(await page.$$eval(SHOWN, nodes => nodes.map(node => node.className)), ['is-recommended'], 'only what is recommended stands there');
    await h.inSight(SHOWN);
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
    await h.unfold();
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
  await step(`${at}: what follows from the other answers is unfolded and folded, and the focus stays`, async () => {
    await h.open(asked(LOOK));
    await h.steady();
    assert.deepEqual([await d.text(FOLD), await page.$eval(FOLD, node => node.getAttribute('aria-expanded'))], ['The other answers', 'false']);
    const shown = () => page.$$eval(SHOWN, nodes => nodes.map(node => node.querySelector('strong').textContent));
    assert.deepEqual(await shown(), ['Yes']);
    await page.focus(FOLD);
    for (const [open, names, label] of [['true', ['Yes', 'Only the rows'], 'Only the rows'], ['false', ['Yes'], 'Only the rows']]) {
      await page.keyboard.press('Enter');
      await page.waitForSelector(`${FOLD}[aria-expanded="${open}"]`, WAIT);
      await d.frames();
      assert.deepEqual([await shown(), (await h.buttons())[1], await page.evaluate(selector => document.activeElement === document.querySelector(selector), FOLD)], [names, label, true]);
      if (!phone) await h.inSight(BUTTON);
    }
    assert.equal(h.posts, 0);
    await d.fits(STAGE);
    // Nothing is recommended: all of them are folded, and none is saved unread.
    await h.open(asked(LOOK.replace('Recommended: Yes\n', '')));
    await h.steady();
    assert.deepEqual([await shown(), await h.buttons(), await d.text(FOLD)], [[], ['Yes…', 'Only the rows…', 'Other…'], 'What each answer means']);
    await h.press('Yes…');
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, WAIT, FIELD, 'Yes: the list gets shorter.');
    assert.deepEqual([h.posts, s.read()], [0, s.text]);
  });
  await step(`${at}: of a deviation only what “Update design” does stands there`, async () => {
    await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    await h.steady();
    const shown = () => page.$$eval(SHOWN, nodes => nodes.map(node => node.textContent));
    assert.deepEqual([await shown(), await d.text(FOLD)], [[TAKES], 'If you keep it']);
    await h.unfold();
    assert.deepEqual(await shown(), [TAKES, 'Keep design: the task goes back to work with your reason.']);
    if (!phone) await h.inSight(BUTTON);
    await h.unfold(false);
    assert.deepEqual([await shown(), h.posts], [[TAKES], 0]);
    await s.noTasks();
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
  await step(`${at}: an answer that was only put in the field is not begun, whatever was written by hand is`, async () => {
    const YES = 'Yes: the list gets shorter.';
    const value = text => page.waitForFunction((selector, wanted) => document.querySelector(selector)?.value === wanted, WAIT, FIELD, text);
    const close = async (first) => {
      await page.keyboard.press('Escape');
      await h.noDialog();
      await d.has(BUTTON, first);
    };
    await h.open(asked(LOOK.replace('Recommended: Yes\n', ''), WHO));
    await h.press('Yes…');
    await value(YES);
    await close('Yes…');
    assert.deepEqual([await h.buttons(), await page.$(`${STAGE} .ds-trouble`)], [['Yes…', 'Only the rows…', 'Other…'], null]);
    // So another one can be chosen, and that is what the field has.
    await h.press('Only the rows…');
    await value('Only the rows: late loans stay as they are.');
    await page.$eval(FIELD, node => { node.focus(); node.setSelectionRange(node.value.length, node.value.length); });
    await page.keyboard.type(' Mine.');
    await close('Go on with your answer');
    await h.press('Go on with your answer');
    await value('Only the rows: late loans stay as they are. Mine.');
    await d.click(`${DIALOG} button`, 'Clear');
    await close('Yes…');
    // The same after the one that was put there is gone.
    await h.press('Yes…');
    await value(YES);
    await d.click(`${DIALOG} button`, 'Clear');
    await value('');
    await page.type(FIELD, YES);
    await close('Go on with your answer');
    await h.press('Go on with your answer');
    await value(YES);
    await d.click(`${DIALOG} button`, 'Clear');
    await close('Yes…');
    // The very same words, but written by hand.
    await h.press('Other…');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, YES);
    await close('Go on with your answer');
    await h.press('Go on with your answer');
    await value(YES);
    await d.click(`${DIALOG} button`, 'Clear');
    await close('Yes…');
    // One that was sent and refused was meant.
    await h.press('Yes…');
    await value(YES);
    h.instead(request => d.reply(request, 500, { error: 'The disk is full.', code: 'TOPIC_WRITE_FAILED' }));
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await d.has(DIALOG, 'The disk is full.');
    await close('Go on with your answer');
    assert.equal(s.read(), s.text);
  });
  await step(`${at}: whoever answers a question that is gone is told which one`, async () => {
    await h.open(asked(LOOK, WHO));
    await h.press('Other…');
    await page.waitForSelector(FIELD, WAIT);
    await page.type(FIELD, 'Not yet.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    s.write(s.name, asked(WHO)); // as in another window
    await d.look();
    await h.title('Who may extend a loan?');
    await d.has(`${STAGE} .ds-notice`, 'Your answer to “Should the list look like this?” is not settled. You find it under Design.');
    // What was only put there leaves nothing behind.
    await h.open(asked(LOOK.replace('Recommended: Yes\n', ''), WHO));
    await h.press('Yes…');
    await page.waitForSelector(FIELD, WAIT);
    s.write(s.name, asked(WHO));
    await d.look();
    await page.keyboard.press('Escape');
    await h.noDialog();
    await h.title('Who may extend a loan?');
    assert.equal(await page.$(`${STAGE} .ds-notice`), null);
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
  await step(`${at}: a long assumption is not confirmed before all of it was in sight`, async () => {
    const words = `${'When somebody leaves the club the loans of that member are looked at one by one, and whoever is on duty calls. '.repeat(6)}Then all data of the member is deleted.`;
    await h.open(`${HEAD}\n## Assumptions\n\n- 2026-03-10, planner: ${words}\n`);
    await h.is('assumption');
    await h.steady();
    const label = () => page.$eval(BUTTON, node => node.textContent);
    if (phone) {
      // Nothing scrolls in the card: the page does.
      assert.deepEqual(await page.$$eval(`${STAGE} .ds-text, ${STAGE} .ds-statement`, nodes => nodes.filter(node => node.scrollHeight > node.clientHeight + 1).length), 0);
      assert.equal(await label(), 'Confirm');
    } else {
      let taps = 0;
      for (; taps < 40 && await label() === 'Read on'; taps++) {
        // The second tap comes at once, as of a finger that is too fast.
        await page.evaluate((selector) => {
          const node = document.querySelector(selector);
          node.click();
          return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => { if (node.textContent === 'Confirm') node.click(); done(); })));
        }, BUTTON);
        await d.frames();
      }
      assert.ok(taps > 0, 'there was more to read');
      assert.deepEqual([await label(), h.posts, s.read()], ['Confirm', 0, s.text]);
      assert.ok(await page.$eval(`${STAGE} .ds-text`, node => node.scrollTop + node.clientHeight >= node.scrollHeight - 1), 'the end is in sight');
    }
    await page.waitForFunction((selector) => { if (document.querySelector('.ds')?.dataset.stage === 'assumption') document.querySelector(selector)?.click(); return document.querySelector('.ds')?.dataset.stage === 'saved'; }, { ...WAIT, polling: 100 }, BUTTON);
    assert.equal(h.posts, 1);
    assert.match(s.read(), /Then all data of the member is deleted/);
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

/** Every size of the card, down to the smallest one. */
async function fitting(d, at, s, h) {
  const { page } = d;
  // What is beside the page inside OpenClaw takes room from it, whatever the window has.
  const sizes = [[1400], [1280], [1100], [1024], [800], ...(d.prefix ? [[1400, 250], [1280, 250], [1100, 250], [1024, 250], [800, 250]] : [])];
  const overview = s.file(s.name, 'overview.json');
  const everySize = async (check) => {
    try {
      for (const smallest of [false, true]) {
        if (smallest) await s.ok('PUT', `/projects/${s.name}/overview`, SMALLEST);
        for (const [width, beside = 0] of sizes) {
          if (smallest && beside && width < 1280) continue;
          await page.setViewport({ ...WIDE, width });
          await h.open();
          await page.evaluate((left) => { if (left) document.getElementById('page').style.marginLeft = `${left}px`; }, beside);
          try {
            await check(await h.inOrder(), { width, beside, smallest });
          } catch (error) {
            throw new Error(`${width} pixels${beside ? `, ${beside} of them beside it` : ''}${smallest ? ', smallest widget' : ''}: ${error.message}`, { cause: error });
          }
        }
      }
    } finally {
      fs.rmSync(overview, { force: true });
      await page.setViewport(WIDE);
    }
  };
  for (const [name, question] of [['short', LOOK], ['medium', MEDIUM], ['long', VERY_LONG]]) {
    await step(`${at} and narrower: a ${name} question with an image has its title and all buttons in sight`, async () => {
      s.write(s.name, asked(question));
      const seen = [];
      await everySize(async ({ seen: all, read, image }, { smallest }) => {
        const wide = await page.$eval(`${STAGE} .ds-card`, node => node.offsetWidth);
        if (!smallest) seen.push(wide < 400 || (all && read)); // in a smaller card the image stays, and the text scrolls
        // Where there is no room for the image, a link leads to it.
        if (image) return;
        await d.click(`${STAGE} .ds-without`, 'Show image');
        await page.waitForSelector(`${DIALOG} .design-image-large img`, WAIT);
      });
      assert.equal(h.posts, 0);
      if (name === 'short') assert.ok(seen.every(Boolean), 'all of it is in sight in the usual place, and takes one tap');
    });
  }
  await step(`${at}: the focus on its way to the answers reads nothing`, async () => {
    await h.open(asked(UNREAD.replace('\n\nRecommended', '\n- file: [Second](assets/D-001/square.png)\n\nRecommended')));
    await h.steady();
    const at = () => page.evaluate(selector => ({ more: document.activeElement.matches('.ds-more'), button: document.activeElement.matches(selector), top: document.querySelector('.is-stage .ds-text').scrollTop }), BUTTON);
    await page.focus(`${STAGE} .ds-title`);
    let now = await at();
    for (let i = 0; i < 12 && !now.more; i++) { await page.keyboard.press('Tab'); await d.frames(); now = await at(); }
    assert.ok(now.more && now.top > 100, `it led to the end of the text: ${JSON.stringify(now)}`);
    await d.frames();
    assert.equal(await h.label(), 'Yes…');
    for (let i = 0; i < 12 && !now.button; i++) { await page.keyboard.press('Tab'); await d.frames(); now = await at(); }
    assert.ok(now.button);
    await page.keyboard.press('Enter');
    await page.waitForSelector(FIELD, WAIT);
    assert.deepEqual([h.posts, s.read()], [0, s.text]);
    await page.keyboard.press('Escape');
    await h.noDialog();
    // Whoever scrolls through it has read it, from there as well.
    await page.$eval(`${STAGE} .ds-text`, (node) => { node.scrollTop = 0; });
    await d.frames();
    await h.readAll();
    await h.labelIs('Yes');
  });
  await step(`${at}: an image that comes late takes nothing back that was read`, async () => {
    const later = async (file, open) => {
      const waits = [];
      d.answer = (request, url) => {
        if (!`${url}${decodeURIComponent(d.prefix ? request.postData() || '' : request.url())}`.includes(file)) return false;
        waits.push(request);
        return true;
      };
      await open();
      await h.steady();
      await h.readAll();
      return () => { d.answer = null; for (const request of waits) request.continue().catch(() => {}); };
    };
    const place = () => page.$eval(`${STAGE} .ds-text`, node => node.scrollTop);
    s.write(s.name, asked(UNREAD));
    await s.ok('GET', `/projects/${s.name}/design`);
    let go = await later('wide.png', () => d.open({ project: s.name }, { keep: true }));
    await d.has(PICTURE, 'Loading image…');
    await h.labelIs('Yes');
    assert.ok(await place() > 0);
    go();
    await page.waitForSelector(`${PICTURE} img`, WAIT);
    await h.steady();
    assert.equal(await h.label(), 'Yes');
    assert.ok(await place() > 0, 'nobody is taken back to its beginning');
    await s.noTasks();
    s.write(s.name, `${HEAD}\n## Screens\n\n### List\n\n- file: [list](assets/D-001/wide.png)\n`);
    await s.ok('GET', `/projects/${s.name}/design`);
    await s.deviate([[{ width: 640, height: 400 }, 'assets/D-001/wide.png']], { note: MUCH });
    go = await later('wide.png', () => d.open({ project: s.name }, { keep: true }));
    await h.is('deviation');
    assert.equal(await h.label(), 'Update design…', 'the images were not seen');
    go();
    await h.uncover();
    await h.steady();
    await h.labelIs('Update design');
    assert.equal(h.posts, 0);
    await s.noTasks();
  });
  await step(`${at}: a long line of code is there as a whole`, async () => {
    await h.open(asked(`### Should this run?\n\n\`\`\`\nclub loans --all --older-than 21 --remind ${'--member somebody '.repeat(14)}--delete-everything\n\`\`\`\n\n- Yes: every night.\n- No: never.\n\nRecommended: Yes\n`));
    await h.steady();
    assert.deepEqual(await page.$$eval(`${STAGE} .ds-text pre, ${STAGE} .ds-text pre code`, nodes => nodes.map(node => node.scrollWidth <= node.clientWidth + 1 || getComputedStyle(node).display === 'inline')), [true, true]);
  });
  await step(`${at} and narrower: one tap saves exactly if all of the question is in sight, however long it is`, async () => {
    const sentence = 'Today people scroll sideways there to see the return date. ';
    const reads = new Set();
    try {
      for (const [width, beside = 0] of d.prefix ? [[1400], [1400, 250], [1100, 250]] : [[1400], [1100], [1024]]) {
        await page.setViewport({ ...WIDE, width });
        // Which length just fits depends on the font.
        for (const times of [1, 2, 3, 4, 5, 6, 8, 14]) {
          await h.open(asked(UNREAD.replace(MUCH, sentence.repeat(times).trim())));
          await page.evaluate((left) => { if (left) document.getElementById('page').style.marginLeft = `${left}px`; }, beside);
          const { read } = await h.inOrder().catch((error) => { throw new Error(`${width} pixels, ${beside} of them beside it, ${times} sentences: ${error.message}`, { cause: error }); });
          reads.add(read);
        }
      }
    } finally {
      await page.setViewport(WIDE);
    }
    assert.equal(reads.size, 2, 'some have room, and some have not');
    assert.equal(h.posts, 0);
  });
  await step(`${at} and narrower: what a button says does not flicker, and what was read stays read in another size`, async () => {
    const labels = () => page.evaluate(() => window.labels);
    const through = async (read, ...widths) => {
      for (const width of widths) {
        await page.setViewport({ ...WIDE, width });
        await h.steady();
        await h.inOrder({ read });
      }
    };
    const { identifier } = await page.evaluateOnNewDocument((selector) => {
      window.labels = [];
      const look = () => {
        const label = document.querySelector(`${selector} .ds-card:not(.is-waiting) .ds-actions button`)?.firstChild.data;
        if (label && window.labels.at(-1) !== label) window.labels.push(label);
        requestAnimationFrame(look);
      };
      look();
    }, STAGE);
    try {
      await h.open(asked(UNREAD, LOOK));
      await h.steady();
      await d.frames();
      assert.deepEqual(await labels(), ['Yes…'], 'while it loads');
      await d.click(`${STAGE} button.ds-pager`);
      await h.title('Should the list look like this?');
      await h.steady();
      await d.click(`${STAGE} button.ds-pager`);
      await h.title('Should the old list go?');
      await h.steady();
      assert.deepEqual(await labels(), ['Yes…', 'Yes', 'Yes…'], 'one for each question');
      await through(false, 1100, 1024, 1400);
      assert.deepEqual(await labels(), ['Yes…', 'Yes', 'Yes…'], 'in another size');
      await h.readAll();
      await h.labelIs('Yes');
      await through(true, 1100, 1024, 1400);
      assert.deepEqual(await labels(), ['Yes…', 'Yes', 'Yes…', 'Yes'], 'it was read');
      // Whoever has read half of it can go on after that as well.
      await d.click(`${STAGE} button.ds-pager`);
      await h.title('Should the list look like this?');
      await d.click(`${STAGE} button.ds-pager`);
      await h.title('Should the old list go?');
      await h.steady();
      await page.$eval(`${STAGE} .ds-text`, (node) => { node.scrollTop = (node.scrollHeight - node.clientHeight) / 2; });
      await d.frames();
      await through(false, 1100);
      assert.equal(await h.label(), 'Yes…');
      await h.readAll();
      await h.labelIs('Yes');
    } finally {
      await page.removeScriptToEvaluateOnNewDocument(identifier);
      await page.setViewport(WIDE);
    }
    assert.equal(h.posts, 0);
  });
  await step(`${at}: what was scrolled before the card could be seen was not read`, async () => {
    s.write(s.name, asked(UNREAD));
    await s.ok('GET', `/projects/${s.name}/design`);
    const waits = [];
    d.answer = (request, url) => {
      if (!`${url}${decodeURIComponent(d.prefix ? request.postData() || '' : request.url())}`.includes('wide.png')) return false;
      waits.push(request);
      return true;
    };
    await d.open({ project: s.name }, { keep: true });
    await page.waitForSelector(`${STAGE} .ds-card.is-waiting .ds-about`, WAIT);
    const ended = await page.$eval(`${STAGE} .ds-text`, async (node) => {
      let end = 0;
      while (node.closest('.is-waiting')) {
        node.scrollTop = node.scrollHeight;
        end = Math.max(end, node.scrollTop);
        await new Promise(requestAnimationFrame);
      }
      return end;
    });
    assert.ok(ended > 0, 'it was at its end');
    d.answer = null;
    for (const request of waits) request.continue().catch(() => {});
    await page.waitForSelector(`${STAGE} .ds-picture img`, WAIT);
    await h.steady();
    await d.frames();
    assert.equal(await h.label(), 'Yes…');
    assert.equal(await page.$eval(`${STAGE} .ds-text`, node => node.scrollTop), 0, 'it begins at its beginning');
    await h.readAll();
    await h.labelIs('Yes');
  });
  await step(`${at} and narrower: so has a deviation with both images`, async () => {
    await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    await everySize(async ({ names, image }) => {
      assert.deepEqual(names, ['Update design…', 'Keep design, reopen task']);
      if (image) return;
      await h.steady();
      await d.click(`${STAGE} .ds-without`, 'Compare images');
      await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
    });
    await s.noTasks();
  });
  await step(`${at}: in the narrowest card the pager can be seen whole, and the image is one tap away`, async () => {
    try {
      await s.ok('PUT', `/projects/${s.name}/overview`, SMALLEST);
      await h.open(asked(MEDIUM, WHO));
      await h.steady();
      for (const width of [240, 182, 155]) {
        await page.$eval(STAGE, (node, wide) => { node.style.maxWidth = `${wide}px`; }, width);
        await h.steady();
        await d.frames();
        const [card, pager, link] = await Promise.all([`${STAGE} .ds-card`, `${STAGE} .ds-pager`, `${STAGE} .ds-without`].map(h.box));
        assert.ok(card.width <= width, `${card.width} instead of ${width} pixels`);
        assert.ok(pager.right <= card.right && pager.left >= link.right && link.left >= card.left, `${width} pixels: ${JSON.stringify([card, link, pager])}`);
      }
      assert.equal(await page.$eval(`${STAGE} .ds-without`, node => node.title), 'Show image');
      await page.click(`${STAGE} .ds-without`);
      await page.waitForSelector(`${DIALOG} .design-image-large img`, WAIT);
    } finally {
      fs.rmSync(s.file(s.name, 'overview.json'), { force: true });
    }
  });
  await step(`${at}: a tap on an answer whose consequence was not read saves nothing: the dialog has it in its field`, async () => {
    await h.open(asked(MEDIUM));
    await h.inOrder();
    await h.readAll();
    const { names } = await h.inOrder({ read: true });
    const before = await h.buttons();
    assert.deepEqual(names, ['Same columns…', 'Fewer columns', 'Own view…', 'Other…'], 'only what is recommended was read');
    await h.press('Own view…');
    await page.waitForFunction((selector, text) => document.querySelector(selector)?.value === text, WAIT, FIELD, 'Own view: cards instead of a table, which has to be built and kept up to date.');
    await page.keyboard.press('Escape');
    await h.noDialog();
    await d.has(BUTTON, 'Own view…');
    assert.deepEqual([h.posts, s.read(), await h.buttons()], [0, s.text, before], 'nobody has begun an answer');
    await h.press('Own view…');
    await page.waitForSelector(FIELD, WAIT);
    await page.$eval(FIELD, node => { node.focus(); node.setSelectionRange(node.value.length, node.value.length); });
    await page.keyboard.type(' Mine.');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.is('saved');
    assert.match(s.read(), /, user\. Own view: cards [^\n]+ up to date\. Mine\./);
    assert.equal(h.posts, 1);
  });
  await step(`${at}: unfolded answers begin with a whole line, and a line says that there is more above`, async () => {
    const much = 'one line for each tool, with its place and who has it now, and nothing else. '.repeat(5).trim();
    await h.open(asked(`### Should it look like this?\n\n- Yes: ${much}\n- No: ${much}\n- Later: ${much}\n\nRecommended: Yes\n`));
    const list = `${STAGE} .ds-then`;
    const look = () => page.$eval(list, (node) => {
      const { top } = node.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(node.children[0]);
      const letters = [...range.getClientRects()].at(-1).bottom; // of the last line above
      return { above: node.scrollTop > 1, line: getComputedStyle(node).boxShadow !== 'none', first: node.children[1].getBoundingClientRect().top - top, rest: letters - top };
    });
    await h.unfold();
    const { above, line, first, rest } = await look();
    assert.ok(above && line && first >= 0 && first < 6 && rest < 4, JSON.stringify({ above, line, first, rest }));
    for (const [to, wanted] of [[0, false], [5, true], [0, false]]) {
      await page.$eval(list, (node, top) => { node.scrollTop = top; }, to);
      await d.frames();
      assert.equal((await look()).line, wanted, `scrolled to ${to}`);
    }
    assert.equal(h.posts, 0);
  });
  await step(`${at}: unfolding does not count as reading, also in a browser that keeps no scroll position`, async () => {
    const words = 'one line for each tool, with its place and who has it now, and nothing else. ';
    const list = `${STAGE} .ds-then`;
    let cut = 0;
    const wrong = [];
    // Beside a wide image there is the least room. Which length just ends below it depends on the font.
    for (const times of [6, 7, 8, 9]) {
      for (const share of [0.5, 0.75, 1]) {
        await h.open(asked(`### Should it look like this?\n\n- Yes: ${words.repeat(times).trim()}\n- No: ${words.repeat(8).trim()}\n- file: [New list](assets/D-001/wide.png)\n\nRecommended: No\n`));
        await h.steady();
        await page.$eval(list, (node, part) => { node.style.overflowAnchor = 'none'; node.scrollTop = (node.scrollHeight - node.clientHeight) * part; }, share);
        await d.frames();
        await h.unfold();
        const now = await page.$eval(list, node => ({ below: node.children[0].getBoundingClientRect().bottom - node.getBoundingClientRect().bottom, hidden: node.children[0].hidden }));
        assert.equal(now.hidden, false);
        if (now.below <= 1) continue; // there is room for all of it
        cut += 1;
        if ((await h.buttons())[0] !== 'Yes…') wrong.push(`${times} times, scrolled to ${share}, ${Math.round(now.below)} pixels below`);
        assert.equal(h.posts, 0);
      }
    }
    assert.ok(cut >= 6, `only ${cut} whose end is not in sight`);
    assert.deepEqual(wrong, [], 'taken for read');
  });
  await step(`${at}: each answer is saved with one tap once it was read itself, until it or the question is another`, async () => {
    const TITLE = 'Should the tool list show the same columns on a tablet as on a computer?';
    const labels = () => page.$$eval(BUTTON, nodes => nodes.slice(0, 3).map(node => node.firstChild.data).join('|'));
    const are = wanted => page.waitForFunction((selector, names) => [...document.querySelectorAll(selector)].slice(0, 3).map(node => node.firstChild.data).join('|') === names, WAIT, BUTTON, wanted).catch(async () => assert.equal(await labels(), wanted));
    const FOLDED = 'Same columns…|Fewer columns|Own view…';
    const ALL = 'Same columns|Fewer columns|Own view';
    const list = `${STAGE} .ds-then`;
    const scroll = async (top) => {
      await page.$eval(list, (node, to) => { node.scrollTop = to; }, top);
      await d.frames();
    };
    /** Past all of it in small steps, as with a wheel. */
    const past = async () => {
      await scroll(0);
      for (let i = 0; i < 40 && await page.$(`${list} + .ds-below`); i++) await scroll(await page.$eval(list, node => node.scrollTop + 10));
    };
    const LONGER = MEDIUM.replace('but nothing is missing.', 'but nothing is missing. Nobody has to learn anything new for that, and it can still be changed next year, when the club gets other tablets.');
    await h.open(asked(LONGER, LONGER.replace('the tool list', 'the member list')));
    await h.title(TITLE);
    await h.steady();
    await h.readAll();
    await are(FOLDED);
    await h.unfold();
    assert.ok(await page.$(`${list} + .ds-below`), 'there is not room for all of it');
    assert.match(await labels(), /\|Own view…$/, 'unfolded, but below the end of its place');
    // Its first line alone does not count.
    await scroll(await page.$eval(list, node => node.scrollTop + node.lastElementChild.getBoundingClientRect().top - node.getBoundingClientRect().bottom + 32));
    assert.match(await labels(), /\|Own view…$/, 'only its beginning was in sight');
    // To the end at once: what lies between was not in sight.
    await scroll(0);
    await scroll(9999);
    assert.ok(!(await labels()).endsWith('…'), 'the last one was read');
    await past();
    await are(ALL);
    await scroll(0);
    await are(ALL);
    await h.unfold(false);
    await are(ALL);
    // Another question with the very same answers.
    await d.click(`${STAGE} button.ds-pager`);
    await h.title(TITLE.replace('the tool list', 'the member list'));
    await h.steady();
    await h.readAll();
    await are(FOLDED);
    assert.equal(await page.$eval(FOLD, node => node.getAttribute('aria-expanded')), 'false');
    await h.unfold();
    await past();
    await are(ALL);
    await h.unfold(false);
    s.write(s.name, s.text.replaceAll('kept up to date', 'looked after'));
    await d.look();
    await d.has(THEN, 'looked after');
    await are(FOLDED);
    // With the keyboard.
    await h.unfold();
    await scroll(0);
    await page.focus(list);
    for (let i = 0; i < 40 && await page.$(`${list} + .ds-below`); i++) {
      const before = await page.$eval(list, node => node.scrollTop);
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction((selector, top) => document.querySelector(selector).scrollTop > top || !document.querySelector(`${selector} + .ds-below`), WAIT, list, before);
    }
    await are(ALL);
    await h.press('Own view');
    await h.is('saved');
    assert.deepEqual([await page.$(DIALOG), h.posts], [null, 1]);
    assert.match(s.read(), /, user\. Own view: cards instead of a table, which has to be built and looked after\./);
  });
  const named = shape => `### Should it look like this ${shape} one?\n\nOne line for each tool.\n\n- Yes: the list gets shorter.\n- No: late loans stay as they are.\n- file: [New list](assets/D-001/${shape}.png)\n\nRecommended: Yes\n`;
  const layout = () => page.evaluate((selector) => {
    const box = (node) => { const { left, top, right, bottom, width, height } = node.getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
    const card = document.querySelector(`${selector} .ds-card`);
    const picture = card.querySelector('.ds-picture');
    const shown = picture?.querySelector('.ds-paper, .ds-image');
    return { card: box(card), main: box(card.querySelector('.ds-main')), picture: picture && box(picture), shown: shown && box(shown), images: picture ? [...picture.querySelectorAll('img')].map(box) : [] };
  }, STAGE);
  for (const kind of ['question', 'comparison']) {
    await step(`${at} and narrower: the place of the image of a ${kind} follows its shape`, async () => {
      const found = {};
      for (const shape of Object.keys(SHAPES)) {
        if (kind === 'question') s.write(s.name, asked(named(shape)));
        else await h.deviation(`${HEAD}\n## Screens\n\n### List\n\n- file: [list](assets/D-001/${shape}.png)\n`, [[{ width: SHAPES[shape].width * 2, height: SHAPES[shape].height * 2 }, `assets/D-001/${shape}.png`]]);
        for (const [width, beside = 0] of sizes) {
          const where = `${shape}, ${width} pixels${beside ? `, ${beside} of them beside it` : ''}`;
          await page.setViewport({ ...WIDE, width });
          await h.open();
          await page.evaluate((left) => { if (left) document.getElementById('page').style.marginLeft = `${left}px`; }, beside);
          await h.steady();
          await h.inOrder().catch((error) => { throw new Error(`${where}: ${error.message}`, { cause: error }); });
          const { card, main, picture, shown, images } = await layout();
          if (kind === 'comparison') assert.ok(picture, `${where}: the comparison is there`);
          if (!picture) { // a small card: there is a link instead
            assert.ok(card.width < 400, `${where}: no image in a card ${card.width} pixels wide`);
            continue;
          }
          (found[`${width} ${beside}`] ??= {})[shape] = picture.width / card.width;
          assert.ok(picture.right <= main.left + 1, `${where}: beside the text`);
          assert.ok(main.width >= Math.min(209, card.width / 2 - 2), `${where}: ${main.width} pixels for the text`);
          const ratio = SHAPES[shape].width / SHAPES[shape].height;
          for (const image of images) assert.ok(Math.abs(image.width / image.height - ratio) < 0.04, `${where}: not distorted`);
          const [{ top, bottom, left, right }] = images;
          assert.ok(left >= picture.left && right <= picture.right, `${where}: nothing is cut at the sides`);
          if (shape === 'high') {
            assert.ok(top - picture.top < 20, `${where}: from the top`);
            if (kind === 'question') assert.ok(bottom > picture.bottom || picture.height - (bottom - top) < 40, `${where}: down to the end of the card`);
          } else assert.ok(top >= picture.top && bottom <= picture.bottom && shown.bottom <= picture.bottom, `${where}: all of it can be seen`);
        }
      }
      await page.setViewport(WIDE);
      for (const [size, { wide, square, high }] of Object.entries(found)) {
        if (wide && high) assert.ok((wide > high || size.endsWith(' 250')) && wide >= high && (!square || (wide >= square && square >= high)), `${size}: ${wide}, ${square}, ${high}`);
      }
      const { wide, square, high } = found['1400 0'];
      assert.ok(wide > 0.55 && wide <= 0.625 && square > 0.35 && square < 0.5 && high < 0.35, `${wide}, ${square}, ${high}`);
      if (kind === 'question') {
        // What is cut off is there with one tap.
        await h.open(asked(named('high')));
        await h.steady();
        await page.click(`${STAGE} .ds-picture-open`);
        await page.waitForFunction(selector => document.querySelector(`${selector} .design-image-large img`)?.naturalHeight === 210, WAIT, DIALOG);
      } else await s.noTasks();
    });
  }
  await step(`${at}: paging changes only what is in the card, and in it nothing moves once it is there`, async () => {
    await h.open(asked(named('wide'), named('high'), WHO, named('square')));
    await h.steady();
    // The place of everything on the page, and in each frame that of what is shown in the card.
    const around = () => page.evaluate(selector => [...document.querySelectorAll('.ov-cell')].map((node) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return [Boolean(node.querySelector(selector)), left, top, width, height].join(' ');
    }), STAGE);
    await page.evaluate((selector) => {
      window.frames = [];
      const look = () => {
        const card = document.querySelector(`${selector} .ds-card`);
        if (card && !card.classList.contains('is-waiting')) {
          const [title, main] = ['h3', '.ds-main'].map(part => card.querySelector(part).getBoundingClientRect());
          const said = [card.querySelector('h3').textContent, main.left, main.width, title.top, card.querySelector('.ds-actions')?.getBoundingClientRect().top].join(' | ');
          if (window.frames.at(-1) !== said) window.frames.push(said);
        }
        requestAnimationFrame(look);
      };
      look();
    }, STAGE);
    const before = await around();
    assert.ok(before.length > 2);
    for (const place of ['2 of 4', '3 of 4', '4 of 4', '1 of 4', '2 of 4']) {
      await d.click(`${STAGE} button.ds-pager`);
      await page.waitForFunction((selector, wanted) => document.querySelector(selector)?.textContent === wanted, WAIT, `${STAGE} .ds-pager`, place);
      await h.steady();
      assert.deepEqual(await around(), before, place);
    }
    const seen = await page.evaluate(() => window.frames);
    assert.equal(seen.length, 6, `one state for each: ${seen.join('\n')}`);
  });
  await step(`${at}: a recommended answer whose consequence is cut asks first, in every width`, async () => {
    const long = 'one line for each tool, with its place and who has it now, and nothing else. '.repeat(9).trim();
    await h.open(asked(named('high').replace('the list gets shorter.', long)));
    const { seen, names } = await h.inOrder();
    assert.deepEqual([seen, names[0]], [false, 'Yes…']);
    await page.setViewport({ ...WIDE, width: 2400 });
    try {
      await h.inOrder();
    } finally {
      await page.setViewport(WIDE);
    }
    assert.equal(h.posts, 0);
  });
  await step(`${at}: a square image is there as a whole, on a large window and beside much text`, async () => {
    const whole = async (where) => {
      await h.steady();
      await h.inOrder();
      const { card, main, picture, images: [image] } = await layout();
      assert.ok(picture && image.bottom <= picture.bottom + 1, `${where}: ${image?.bottom} of ${picture?.bottom}`);
      assert.ok(main.width >= card.width / 2 - 2, `${where}: ${main.width} of ${card.width} pixels for the text`);
    };
    try {
      await page.setViewport({ ...WIDE, width: 1920 });
      await h.open(asked(named('square')));
      await whole('1920 pixels');
      await page.setViewport({ ...WIDE, width: 1280 });
      await h.open(asked(named('square').replace('the list gets shorter.', `${'the list gets shorter, and whoever looks for a tool finds it sooner. '.repeat(6)}`)));
      await whole('1280 pixels, much text');
    } finally {
      await page.setViewport(WIDE);
    }
  });
  await step(`${at}: a card that still waits for its image saves nothing, though the keyboard reaches its buttons`, async () => {
    s.write(s.name, asked(WHO, named('high')));
    await s.ok('GET', `/projects/${s.name}/design`);
    const waits = [];
    d.answer = (request, url) => {
      if (!`${url}${decodeURIComponent(d.prefix ? request.postData() || '' : request.url())}`.includes('high.png')) return false;
      waits.push(request);
      return true;
    };
    await d.open({ project: s.name }, { keep: true });
    await h.title('Who may extend a loan?');
    await h.steady();
    h.posts = 0;
    // As Enter does, in every frame until the card can be seen.
    const waited = await page.evaluate(async (stage, button) => {
      const frame = () => new Promise(requestAnimationFrame);
      const waiting = () => document.querySelector(`${stage} .ds-card.is-waiting`);
      document.querySelector(`${stage} button.ds-pager`).click();
      for (let i = 0; i < 60 && !waiting(); i++) await frame();
      const from = performance.now();
      while (waiting()) {
        document.querySelector(button).click();
        await frame();
      }
      return performance.now() - from;
    }, STAGE, BUTTON);
    assert.ok(waited > 700, `it waited ${waited} ms, too short to check anything`);
    d.answer = null;
    for (const request of waits) request.continue().catch(() => {});
    await h.title('Should it look like this high one?');
    await h.steady();
    assert.deepEqual([h.posts, await page.$(DIALOG), s.read()], [0, null, s.text]);
  });
  await step(`${at}: if the image takes long the question is there without it, and takes no tap while it moves`, async () => {
    s.write(s.name, asked(named('high')));
    await s.ok('GET', `/projects/${s.name}/design`);
    const waits = [];
    d.answer = (request, url) => {
      if (!`${url}${decodeURIComponent(d.prefix ? request.postData() || '' : request.url())}`.includes('high.png')) return false;
      waits.push(request);
      return true;
    };
    await d.open({ project: s.name }, { keep: true });
    await h.steady();
    await d.has(PICTURE, 'Loading image…');
    const { width } = (await layout()).picture;
    d.answer = null;
    h.posts = 0;
    const tapped = page.evaluate(async (selector, button, from) => {
      while (document.querySelector(selector).getBoundingClientRect().width === from) await new Promise(requestAnimationFrame);
      document.querySelector(button).click();
      return document.querySelector(selector).getBoundingClientRect().width;
    }, PICTURE, BUTTON, width);
    for (const request of waits) request.continue().catch(() => {});
    assert.ok(await tapped < width);
    await h.steady();
    assert.deepEqual([h.posts, await page.$(DIALOG), s.read()], [0, null, s.text]);
    await h.press('Yes');
    await h.is('saved');
    assert.equal(h.posts, 1);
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
    // An edit since the last visit is news, also if it goes into the version of the one before (T-570).
    await h.open(); // that was the last visit
    await h.title('Who may extend a loan?');
    s.write(s.name, `${HEAD}\n## Limits\n\n- Settled elsewhere.\n`);
    await d.look();
    await h.is('news');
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
    const before = new Date().toISOString();
    // Through the API: a file that is edited gets its version only after a while.
    const { revision } = await s.ok('GET', `/projects/${s.name}/design/D-001`);
    await s.ok('PUT', `/projects/${s.name}/design/D-001`, { expectedRevision: revision, content: s.text.replace('- One.', '- Two.\n\n## Screens\n\n### Desk\n\n- file: [Desk](assets/D-001/list.png)\n- file: [Prototype](assets/D-001/desk.html)') });
    await d.look();
    await h.is('news');
    await d.has(`${STAGE} .ds-text`, 'Changed: “Limits”.');
    // It is there once what changed is known, with the new image, and moves no more.
    const load = async (wait) => {
      const waits = [];
      d.answer = (request, url) => {
        if (!`${url}${d.prefix ? request.postData() || '' : ''}`.includes('/changes')) return false;
        waits.push(request);
        return true;
      };
      const { identifier } = await page.evaluateOnNewDocument((selector, visit, since) => {
        if (location.protocol === 'about:') return;
        localStorage.setItem(visit, since); // the same news again
        window.states = [];
        const look = () => {
          const card = document.querySelector(`${selector} .ds[data-stage="news"] .ds-card`);
          const title = card?.querySelector('h3');
          if (title) window.waited ??= performance.now();
          if (title && !card.classList.contains('is-waiting')) {
            window.shownAfter ??= performance.now() - window.waited;
            const { left, top, width } = title.getBoundingClientRect();
            const now = [left, top, width, Boolean(card.querySelector('.ds-picture'))].join(' ');
            if (window.states.at(-1) !== now) window.states.push(now);
          }
          requestAnimationFrame(look);
        };
        look();
      }, STAGE, `ov-visit:${s.name}`, before);
      try {
        await d.open({ project: s.name }, { keep: true });
        await h.is('news');
        await wait();
        d.answer = null;
        for (const request of waits) request.continue().catch(() => {});
        await page.waitForSelector(`${STAGE} .ds-picture img[alt="Desk"]`, WAIT);
        await h.steady();
        await d.frames();
      } finally {
        await page.removeScriptToEvaluateOnNewDocument(identifier);
      }
      return page.evaluate(() => ({ states: window.states, shownAfter: window.shownAfter }));
    };
    let quick = null;
    // On a busy machine the second it waits can be over first: then this look says nothing.
    for (let i = 0; i < 4 && !(quick?.shownAfter < 900); i++) quick = await load(() => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))));
    assert.ok(quick.shownAfter < 900, `shown after ${quick.shownAfter} ms`);
    assert.equal(quick.states.length, 1, `one state: ${quick.states.join(' | ')}`);
    assert.match(quick.states[0], /true$/);
    // Not for long: then the title is there without it.
    const slow = await load(() => page.waitForSelector(`${STAGE} .ds-card:not(.is-waiting) h3`, WAIT));
    assert.ok(slow.shownAfter > 700 && slow.shownAfter < 5000 && slow.states.length > 1, JSON.stringify(slow));
    assert.match(slow.states[0], /false$/);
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
const TAKES = 'Update design: what was built becomes a decision. “List” gets the screenshot as its new image.';

async function comparing(d, at, phone, s, h) {
  const { page } = d;
  await step(`${at}: design and result lie on top of each other, and the handle follows the mouse and the keyboard`, async () => {
    const { id } = await h.deviation(PAIR, [[WIDE_SHOT, LIST]]);
    await h.title(`${id} built something different`);
    await h.slider();
    const slow = await page.$$eval(BUTTON, nodes => [...new Set(nodes.flatMap(node => getComputedStyle(node).transitionProperty.split(', ')))]);
    assert.deepEqual(slow.filter(name => !/color|shadow|opacity/.test(name)), [], 'a button that changes its size does it at once');
    const images = await page.$$eval(`${PAPER} img`, nodes => nodes.map((node) => { const { left, top, width, height } = node.getBoundingClientRect(); return [node.alt, left, top, width, height]; }));
    assert.deepEqual(images.map(([alt]) => alt), ['List, design', 'List, built']);
    assert.deepEqual(images[0].slice(1), images[1].slice(1), 'at the same place, as large as each other');
    assert.ok(Math.abs(images[0][3] / images[0][4] - 1.5) < 0.02, 'not distorted');
    assert.deepEqual(await page.$$eval(`${PAPER} .ds-tag`, nodes => nodes.map(node => node.textContent)), ['Design', 'Built']);
    const paper = await h.box(PAPER);
    // What is painted there, beside all that lies on it: the colors of the two files.
    const painted = async (x) => {
      const shot = await page.screenshot({ encoding: 'base64', clip: { x: Math.round(paper.left + paper.width * x), y: Math.round(paper.top + paper.height * 0.3), width: 2, height: 2 } });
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
    await d.has(`${STAGE} .ds-notice`, 'Drag the handle all the way to the left to see all of what was built.');
    await page.focus(SLIDER);
    await page.keyboard.press('End');
    await h.isAt(100);
    assert.equal((await h.buttons())[0], 'Update design…', 'to the right there is only the design');
    await h.uncover();
    await h.readAll();
    await h.readThen();
    await h.labelIs('Update design');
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
  if (!phone) {
    await step(`${at}: what was uncovered while it was cut off does not count once all of it has room`, async () => {
      try {
        await h.deviation(`${HEAD}\n## Screens\n\n### List\n\n- file: [list](assets/D-001/high.png)\n`, [[{ width: 200, height: 420 }, 'assets/D-001/high.png']]);
        await h.slider();
        await d.has(`${STAGE} .ds-notice`, 'You see only the top of the images.');
        await page.focus(SLIDER);
        await page.keyboard.press('Home');
        await h.isAt(0);
        await page.keyboard.press('End');
        await h.isAt(100);
        await page.setViewport({ ...WIDE, width: 1100 });
        await d.has(`${STAGE} .ds-notice`, 'Drag the handle all the way to the left to see all of what was built.');
        await h.steady();
        assert.equal(await h.at(), 100);
        assert.ok(!(await page.$eval(STAGE, node => node.textContent)).includes('You see only the top'), 'there is room for all of it');
        assert.equal((await h.buttons())[0], 'Update design…');
        await h.press('Update design…');
        await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
        assert.equal(h.posts, 0);
        await page.keyboard.press('Escape');
        await h.noDialog();
        await h.uncover();
        await page.waitForFunction(selector => document.querySelector(selector).textContent === 'Update design', WAIT, BUTTON);
      } finally {
        await page.setViewport(WIDE);
      }
    });
  }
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
      await h.readAll();
      await h.readThen();
      await h.labelIs('Update design');
      assert.deepEqual(await h.then(), [TAKES, 'Keep design: the task goes back to work with your reason.']);
      assert.equal(await page.$$eval(SHOWN, nodes => nodes.map(node => node.textContent).join()), TAKES);
      // With a large font it has to be scrolled, which readThen did.
      if (await page.$eval(`${STAGE} .ds-then`, node => node.scrollHeight <= node.clientHeight + 1)) await h.inSight(SHOWN);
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
  await step(`${at}: a design is updated with one tap only once the report and the note on the image were in sight`, async () => {
    const report = async (more, note) => {
      await h.deviation(PAIR, [[WIDE_SHOT, LIST, more]], { note });
      await h.uncover();
      await h.steady();
    };
    await report({ note: 'The buttons are larger.' }, MUCH);
    assert.equal(await h.label(), 'Update design…');
    await h.press('Update design…');
    await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
    await page.keyboard.press('Escape');
    await h.noDialog();
    assert.deepEqual([h.posts, s.read()], [0, s.text]);
    await h.readAll();
    await h.labelIs('Update design');
    // The hint goes when the handle was moved. Whoever has read before that has read all the same, and stays there.
    await h.deviation(PAIR, [[WIDE_SHOT, LIST]], { note: MUCH });
    await h.slider();
    await h.steady();
    await h.readAll();
    const place = () => page.evaluate(selector => [...document.querySelectorAll(`${selector} .ds-text, ${selector} .ds-about`)].reduce((sum, node) => sum + node.scrollTop, 0), STAGE);
    assert.ok(await place() > 0);
    assert.equal(await h.label(), 'Update design…', 'the screenshot was not uncovered');
    await h.uncover();
    await h.labelIs('Update design');
    assert.ok(await place() > 0, 'the text is not at its beginning again');
    await h.press('Update design');
    await h.is('saved');
    assert.deepEqual([await page.$(DIALOG), h.posts], [null, 1]);
    if (phone) return; // there the text has the room it needs
    // The note on the image counts as well, below a short report.
    await report({ note: MUCH }, 'A loan takes 21 days.');
    assert.equal(await h.label(), 'Update design…');
    await h.readAll();
    await h.labelIs('Update design');
    // What stands beside them does not: here the place ends below the report, whatever the font.
    await report({}, 'A loan takes 21 days.');
    const hidden = await page.$eval(`${STAGE} .ds-text`, (node) => {
      const { top } = node.getBoundingClientRect();
      node.style.flex = 'none';
      node.style.height = `${node.querySelector('.ds-about').getBoundingClientRect().bottom - top + 15}px`;
      const { bottom } = node.getBoundingClientRect();
      return [...node.querySelectorAll('.ds-notice')].filter(part => part.getBoundingClientRect().bottom > bottom + 1).map(part => part.textContent);
    });
    await d.frames();
    assert.ok(hidden.some(text => text.startsWith('Reported by')), hidden.join(' | '));
    await h.labelIs('Update design');
    await s.noTasks();
  });
  await step(`${at}: that the images can be compared is said on them, as long as nobody has done it`, async () => {
    await h.deviation(PAIR, [[WIDE_SHOT, LIST]], { note: MUCH });
    const HINT = `${STAGE} .is-hint`;
    const inPicture = async (where) => {
      await page.waitForSelector(HINT, WAIT);
      const [hint, picture, large] = await Promise.all([HINT, PICTURE, `${STAGE} .ds-large`].map(h.box));
      assert.equal(await d.text(HINT), 'Drag to compare');
      assert.ok(hint.top >= picture.top && hint.bottom <= picture.bottom && hint.left >= picture.left && hint.right <= large.left, `${where}: ${JSON.stringify([hint, picture, large])}`);
    };
    try {
      for (const width of phone ? [390] : [1400, 1100, 1024]) {
        if (!phone) await page.setViewport({ ...WIDE, width });
        await h.open();
        await h.slider();
        await h.steady();
        await inPicture(`${width} pixels`);
      }
      // It takes no tap from what lies under it.
      const { left, top, width, height } = await h.box(HINT);
      assert.ok(await page.evaluate((x, y) => !document.elementFromPoint(x, y).closest('.is-hint'), left + width / 2, top + height / 2));
      await h.uncover();
      assert.equal(await page.$(HINT), null);
    } finally {
      if (!phone) await page.setViewport(WIDE);
    }
    await s.noTasks();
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
  await step(`${at}: a layout that is not valid is named, before a new one is saved over it`, async () => {
    const file = s.file(s.custom, 'overview.json');
    fs.writeFileSync(file, '{ "version": 1, "widgets": [');
    try {
      await h.open(undefined, s.custom);
      await d.has('.ov-toolbar-note', phone ? 'Layout not valid' : 'Saving a layout replaces it.');
      const shown = await page.$$eval('.ov-toolbar-note', nodes => nodes.filter(node => node.checkVisibility()).map(node => node.textContent));
      assert.deepEqual(shown, [phone ? 'Layout not valid' : 'The layout of this project is not valid, so the default is shown. Saving a layout replaces it.']);
      await d.fits('.ov-toolbar');
      assert.equal(fs.readFileSync(file, 'utf8'), '{ "version": 1, "widgets": [', 'looking changes nothing');
    } finally {
      await s.ok('PUT', `/projects/${s.custom}/overview`, LAYOUT);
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
            if (!phone) await fitting(d, at, s, h);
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
