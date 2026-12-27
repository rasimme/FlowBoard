'use strict';

/**
 * T-543-28: a question shows the images it is about where it is answered, and what answers it
 * can be reached on a phone without looking for it, also with the keyboard open. In a real
 * browser at 375 x 667, 390 x 844 and 1280 pixels, in the dashboard itself and in the Control
 * UI page. The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-question-images-e2e.js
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

const r = reporter('The images of a question, and its buttons on a phone (T-543-28)');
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
const AREA = '.design-points-inner';
const FIELD = `${DIALOG} textarea`;
const SHOWN = `${DIALOG} .design-shown`;
const LARGE = '.design-image-large';
const ROW = '.design-waiting';
const SIZES = [['375', { width: 375, height: 667, isMobile: true, hasTouch: true }], ['390', { width: 390, height: 844, isMobile: true, hasTouch: true }], ['1280', { width: 1280, height: 800 }]];
const KEYBOARD = 337; // of 667 pixels: what a phone of this size leaves

// The question that led to this task, word for word, with the two links it needs.
const LOOK = 'Soll die Task-Ansicht so aussehen?';
const LOOK_TEXT = `Beide Bilder oben zeigen den Vorschlag: Aus dem Design-Block wird eine Zeile, der gelbe Kasten ohne echten Grund verschwindet, und die Task-Nummern werden zu „Waits for 7 tasks“. Gebaut ist davon noch nichts.

- Ja, alles so: Daraus wird ein Task, und die Ansicht wird nach diesen Bildern gebaut.
- Nur die Design-Zeile: Kasten und Task-Nummern bleiben wie heute.
- Anders: Schreib dazu, was dich stört, dann kommt ein neuer Vorschlag.

Recommended: Ja, alles so.
`;
const LINKS = '- shows: [Task am Handy](#task-am-handy)\n- shows: [Zustände der Design-Zeile](#zustände-der-design-zeile)\n';
const topicText = (links = LINKS, more = '') => `# Task-Ansicht

Wer einen Task öffnet, sieht sofort, was zu tun ist.

## Screens

### Task am Handy

- file: [task-handy-vorschlag.png](assets/D-001/task-handy-vorschlag.png)
- shows: [Design-Zeile](#design-zeile)

### Zustände der Design-Zeile

- file: [design-zeile-zustaende.png](assets/D-001/design-zeile-zustaende.png)
- shows: [Design-Zeile](#design-zeile)

## Parts

### Design-Zeile

Verbindet den Task mit seinem Thema.

## Assumptions

- 2026-12-27, planner: The line comes right below the title.
  - shows: [Task am Handy](#task-am-handy)
- 2026-12-27, planner: Nothing else moves.

## Open questions

### ${LOOK}

${LOOK_TEXT}
${links}- concerns: [Design-Zeile](#design-zeile)
${more}`;
const MANY = `
### Which of these?

Six drafts.

Recommended: The first.

${Array.from({ length: 5 }, (_, i) => `- file: [draft-${i + 1}.png](assets/D-001/draft-${i + 1}.png)`).join('\n')}
- file: [lost.png](assets/D-001/lost.png)

### May it be blue?

Only the words count here.

- Yes: it is easy to see.
- No: it stays as it is.

Recommended: Yes.
`;

async function seed(api, projects, name) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  await ok('POST', '/projects', { name });
  await ok('POST', `/projects/${name}/design`, { title: 'Task-Ansicht', content: topicText() });
  const s = {
    ok, name, tasks: `/projects/${name}/tasks`,
    topic: () => ok('GET', `/projects/${name}/design/D-001`),
    upload: (filename, image) => ok('POST', `/projects/${name}/design/D-001/assets`, { filename, contentBase64: png(image).toString('base64') }),
    file: filename => path.join(projects, name, 'design', 'assets', 'D-001', filename),
    write: async (content) => {
      const { content: now, revision } = await s.topic();
      if (now !== content) await ok('PUT', `/projects/${name}/design/D-001`, { content, expectedRevision: revision });
    },
    fresh: async (page, content = topicText(LINKS, MANY)) => {
      await page.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); });
      await s.write(content);
    },
  };
  await s.upload('task-handy-vorschlag.png', { width: 390, height: 1400, color: [40, 90, 160] });
  await s.upload('design-zeile-zustaende.png', { width: 800, height: 600, color: [190, 140, 40] });
  await s.upload('new-look.png', { width: 600, height: 500, color: [40, 140, 90] });
  for (let i = 1; i <= 5; i++) await s.upload(`draft-${i}.png`, { width: 300, height: 200, color: [40 * i, 90, 120] });
  return s;
}

function helpers(d, s) {
  const { page } = d;
  const h = {
    frames: d.frames,
    // `lower` is how much of the window a keyboard covers.
    keyboard: async (lower) => { await page.evaluate(covered => window.cover(covered), lower); await d.frames(); },
    open: async (text, selector = AREA) => {
      d.asked.length = 0;
      await d.open({ project: s.name });
      await d.tab('ideas');
      await d.click('.design-switch button', 'Topics');
      await d.has(ROW, text);
      await page.evaluate(() => document.querySelector('#app')?.classList.add('sidebar-collapsed'));
      await d.toastsGone();
      h.before = d.asked.length;
      await page.evaluate((target, wanted) => { const row = [...document.querySelectorAll(target)].find(node => node.textContent.includes(wanted)); row.focus(); row.click(); }, ROW, text);
      await page.waitForSelector(selector, WAIT);
      await h.still();
    },
    still: async () => {
      await page.waitForFunction(target => [...document.querySelectorAll(target)].every(node => node.getAnimations({ subtree: true }).length === 0), WAIT, DIALOG);
      await d.frames();
    },
    images: async (count) => {
      await page.waitForFunction((target, wanted) => [...document.querySelectorAll(`${target} img`)].filter(node => node.complete && node.naturalWidth).length === wanted, WAIT, SHOWN, count);
      await h.still();
    },
    names: () => page.$$eval(`${SHOWN} li`, nodes => nodes.map(node => node.querySelector('.design-shown-name').firstChild.data)),
    /** Can it be touched where it is, without scrolling, in what is left of the window? */
    reach: text => page.evaluate((wanted) => {
      const button = [...document.querySelectorAll('[data-modal] button')].find(node => node.textContent === wanted);
      if (!button) return 'missing';
      const { left, top, width, height } = button.getBoundingClientRect();
      if (top < 0 || top + height > window.visualViewport.height + 0.5) return `at ${Math.round(top)}, ${window.visualViewport.height} to be seen`;
      return document.elementFromPoint(left + width / 2, top + height / 2)?.closest('button') === button ? 'yes' : 'covered';
    }, text),
    // As a finger does it: press and let go at the same place. `click()` would find a button that moves away.
    tap: async (text, selector = '[data-modal] button') => {
      const at = await page.evaluate((target, wanted) => {
        const { left, top, width, height } = [...document.querySelectorAll(target)].find(node => !wanted || node.textContent === wanted).getBoundingClientRect();
        return [left + width / 2, top + height / 2];
      }, selector, text);
      await page.touchscreen.tap(...at);
      await h.frames();
    },
    scroll: top => page.evaluate(async (selector, to) => { document.querySelector(selector).scrollTop = to; for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); }, AREA, top),
    top: () => page.$eval(AREA, node => Math.round(node.scrollTop)),
    end: () => page.$eval(AREA, node => node.scrollHeight - node.clientHeight),
    reachAll: async (...texts) => {
      const end = await h.end();
      for (const top of [0, Math.round(end / 2), end]) {
        await h.scroll(top);
        for (const text of texts) assert.equal(await h.reach(text), 'yes', `${text}, scrolled to ${top} of ${end}`);
      }
      await h.scroll(0);
    },
    readable: async selector => assert.deepEqual((await contrasts(page, selector)).filter(([ratio, , text]) => ratio < 4.5 && !['Save answer', 'Save decision', 'Send reason', 'Reopen task'].includes(text)), []),
    noDialog: () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG),
  };
  return h;
}

async function pictures(d, view, s, h) {
  const { page } = d;
  await step(`${view}: the question shows the two images it links to, by name, and loads them only then`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await h.images(2);
    assert.deepEqual(await h.names(), ['Task am Handy', 'Zustände der Design-Zeile']);
    const assets = d.asked.map(url => url.includes('/D-001/assets'));
    assert.deepEqual([assets.slice(0, h.before).includes(true), assets.filter(Boolean).length], [false, 2]);
    assert.equal(await page.$eval(AREA, node => node.innerText.includes('shows:') || node.innerText.includes('concerns:')), false, 'what is shown is not named a second time');
    assert.match(await d.text(SHOWN), /only the top/);
    await d.fits(DIALOG);
    await h.readable(DIALOG);
  });
  await step(`${view}: on opening, images, the beginning of the text and both buttons are in sight, wherever one scrolls`, async () => {
    await h.open(LOOK);
    await h.images(2);
    const seen = await page.evaluate((selector) => {
      const foot = document.querySelector('.design-foot').getBoundingClientRect().top;
      const text = document.querySelector('.design-question').getBoundingClientRect().top;
      return [foot - text, document.querySelector(`${selector} .design-image`).getBoundingClientRect().bottom < foot];
    }, SHOWN);
    assert.ok(seen[0] >= 60 && seen[1], `${seen[0]} pixels of the text, image ${seen[1]}`);
    await h.reachAll('Use recommendation', 'Save answer');
    // The field is further down: that is why nothing can be saved, and one press leads there.
    await d.has('.design-foot-why', 'Nothing is written yet.');
    await d.click('.design-foot-why button', 'Write an answer');
    await page.waitForFunction(() => !document.querySelector('.design-foot-why'), WAIT);
    assert.equal(await page.evaluate(selector => document.activeElement === document.querySelector(selector), FIELD), true);
  });
  await step(`${view}: an image opens large, and closing it leads back to the question as it was`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await h.images(2);
    await page.focus(FIELD);
    await page.keyboard.type('Ja, aber');
    const field = await page.$(FIELD);
    for (const how of ['button', 'Escape', 'outside']) {
      await h.scroll(30);
      const from = await h.top();
      await page.evaluate((selector) => { const button = document.querySelectorAll(`${selector} button`)[1]; button.focus({ preventScroll: true }); button.click(); }, SHOWN);
      await page.waitForSelector(`${LARGE} img`, WAIT);
      await h.still();
      assert.equal(await page.$$eval(`${DIALOG} h3`, nodes => nodes.at(-1).textContent), 'Zustände der Design-Zeile');
      if (how === 'button') await d.click(`${DIALOG}:has(${LARGE}) button`, 'Close');
      else if (how === 'Escape') await page.keyboard.press('Escape');
      else await page.mouse.click(4, 4);
      await page.waitForFunction(selector => !document.querySelector(selector), WAIT, LARGE);
      await d.frames();
      assert.deepEqual([
        await page.evaluate(node => node.isConnected && node.value, field), await h.top(), await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
      ], ['Ja, aber', from, 'Show Zustände der Design-Zeile large'], how);
    }
  });
  await step(`${view}: closing the dialog leads back to its row, and the list stays where it was (T-543-26)`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    // Meanwhile the row is out of sight, as after a change of the list or a turned phone.
    const at = () => page.evaluate((selector) => {
      let area = document.querySelector(selector).parentElement;
      while (area && !(area.scrollHeight > area.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
      return area && Math.round(area.scrollTop);
    }, ROW);
    const down = await page.evaluate((selector) => {
      const row = document.querySelector(selector);
      const spacer = document.createElement('div');
      spacer.style.cssText = 'height:3000px;flex-shrink:0';
      row.parentElement.append(spacer);
      let area = row.parentElement;
      while (area && !(area.scrollHeight > area.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
      area.scrollTop = 1500;
      return Math.round(area.scrollTop);
    }, ROW);
    assert.ok(down > 1000, `it scrolls: ${down}`);
    await page.keyboard.press('Escape');
    await h.noDialog();
    await page.waitForFunction((selector, text) => document.activeElement?.matches(selector) && document.activeElement.textContent.includes(text), WAIT, ROW, LOOK);
    await d.frames();
    assert.equal(await at(), down);
  });
  await step(`${view}: more than four images are shown on request, and one that is not there says so`, async () => {
    await h.open('Which of these?');
    await h.images(4);
    await d.click(`${SHOWN} button`, 'Show all 6 images');
    await d.has(`${SHOWN} li`, 'lost.png');
    await page.evaluate(selector => document.querySelector(`${selector} li:last-child`).scrollIntoView(), SHOWN);
    await d.has(`${SHOWN} [role="status"]`, 'not');
    await h.images(5);
    await h.reachAll('Use recommendation', 'Save answer');
    await d.fits(DIALOG);
    await d.click(`${SHOWN} button`, 'Show fewer images');
    assert.equal((await h.names()).length, 4);
  });
  await step(`${view}: a question without images has no place for some`, async () => {
    await h.open('May it be blue?');
    assert.equal(await page.$('.design-shown'), null);
    assert.deepEqual(await page.$$eval(`${DIALOG} .design-foot button`, nodes => nodes.map(node => node.textContent)), ['Save answer', 'Use recommendation']);
    // As the question behind this task was written: what it concerns has no image itself.
    await s.fresh(page, topicText(''));
    await h.open(LOOK);
    assert.equal(await page.$('.design-shown'), null);
    await h.reachAll('Use recommendation', 'Save answer');
  });
  await step(`${view}: the page of the topic has the same images beside the question`, async () => {
    await s.fresh(page);
    await d.open({ project: s.name, topic: 'D-001' });
    await d.title('Task-Ansicht');
    const of = id => page.$$eval(`[data-point="${id}"]`, ([node]) => [...node.parentElement.querySelectorAll('.design-shown-name')].map(name => name.firstChild.data));
    assert.deepEqual(await of('question:soll-die-task-ansicht-so-aussehen'), ['Task am Handy', 'Zustände der Design-Zeile']);
    assert.deepEqual(await of('question:which-of-these'), [], 'its own images stand there already');
    assert.equal(await page.$eval('[data-design-element="which-of-these"]', node => node.querySelectorAll('.design-image').length), 6);
    await d.fits('.design-topic');
  });
}

async function changing(d, view, s, h) {
  const { page } = d;
  await step(`${view}: other images while somebody types: text and images are of one version, and nothing is sent unseen`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await h.images(2);
    await page.focus(FIELD);
    await page.keyboard.type('Genau so.');
    await h.scroll(0);
    await s.write(topicText('- file: [new-look.png](assets/D-001/new-look.png)\n', MANY));
    await d.look();
    await page.waitForFunction((selector, name) => document.querySelectorAll(`${selector} li`).length === 1 && document.querySelector(selector).textContent.includes(name), WAIT, SHOWN, 'new-look.png');
    await d.has(`${DIALOG} [role="alert"]`, 'Other images belong to this now.');
    assert.deepEqual(await page.evaluate(selector => [document.querySelector(selector).value, document.querySelector('[data-modal] [type="submit"]').disabled], FIELD), ['Genau so.', true]);
    // Wherever one is, the reason is in sight: the notice, or the line that leads there.
    for (const top of [0, await h.end()]) {
      await h.scroll(top);
      await page.waitForFunction((selector) => {
        const area = document.querySelector(selector).getBoundingClientRect();
        const foot = document.querySelector('.design-foot').getBoundingClientRect();
        const notice = document.querySelector('.design-notice').getBoundingClientRect();
        return document.querySelector('.design-foot-why') || (notice.top < foot.top && notice.bottom > area.top);
      }, WAIT, AREA);
    }
    await d.click(`${DIALOG} [role="alert"] button`, 'Go on with my answer');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.noDialog();
    const { elements } = await s.topic();
    assert.ok(elements.some(({ kind, title, text, references }) => kind === 'decision' && title === LOOK && text.includes('Genau so.') && references.length === 1));
  });
  await step(`${view}: a new text is called that, also if the images changed with it`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await page.focus(FIELD);
    await page.keyboard.type('Ja.');
    await s.write(topicText('', MANY).replace('Gebaut ist davon noch nichts.', 'Gebaut ist es schon.'));
    await d.look();
    await d.has(`${DIALOG} [role="alert"]`, 'The question has a new text.');
    assert.equal(await page.$('.design-shown'), null);
    await d.has('.design-question', 'Gebaut ist es schon.');
  });
  await step(`${view}: a file that was replaced outside FlowBoard is named`, async () => {
    await s.fresh(page);
    const file = s.file('draft-2.png');
    const was = fs.readFileSync(file);
    fs.writeFileSync(file, png({ width: 300, height: 200, color: [250, 0, 0] }));
    try {
      await h.open('Which of these?');
      await d.has(`${SHOWN} .is-warn`, 'Replaced outside FlowBoard');
    } finally { fs.writeFileSync(file, was); }
  });
}

async function reaching(d, view, s, h, phone) {
  const { page } = d;
  await step(`${view}: the recommendation is taken and sent without scrolling`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await h.images(2);
    assert.equal(await h.reach('Use recommendation'), 'yes');
    await d.click(`${DIALOG} button`, 'Use recommendation');
    await d.frames();
    assert.deepEqual([await page.$eval(FIELD, node => node.value), await h.reach('Save answer')], ['Ja, alles so.', 'yes']);
    const seen = await page.evaluate((selector) => {
      const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
      return [top >= document.querySelector('.design-points-inner').getBoundingClientRect().top - 1, bottom <= document.querySelector('.design-foot').getBoundingClientRect().top + 1];
    }, FIELD);
    assert.deepEqual(seen, [true, true], 'what was put in the field is in sight');
    await d.click(`${DIALOG} button[type="submit"]`, 'Save answer');
    await h.noDialog();
    assert.ok((await s.topic()).elements.some(({ kind, title }) => kind === 'decision' && title === LOOK));
  });
  await step(`${view}: decide differently: images are there, and the buttons stay with the field`, async () => {
    await s.fresh(page);
    await h.open('assumptions to confirm');
    await h.images(1);
    assert.deepEqual(await page.$$eval('.design-point-list > li', nodes => nodes.map(node => node.querySelectorAll('.design-shown li').length)), [1, 0]);
    // What is shown beside it is not said once more as a link (T-543-26).
    const words = await d.text('.design-point-list > li');
    assert.ok(words.includes('The line comes right below the title.') && !words.includes('shows:'), words);
    await d.click('.design-point-list > li button', 'Decide differently');
    await d.frames();
    if (phone) await h.keyboard(KEYBOARD);
    assert.deepEqual([await h.reach('Save decision'), await h.reach('Cancel')], ['yes', 'yes']);
    await page.keyboard.type('Below the status.');
    await d.click('.design-point-list button[type="submit"]', 'Save decision');
    await page.waitForFunction(() => document.querySelectorAll('.design-point-list > li').length === 1, WAIT);
  });
  await step(`${view}: a deviation with a long report has its buttons in sight, with the reason why one waits`, async () => {
    await s.fresh(page);
    const { task } = await s.ok('POST', s.tasks, { title: 'Build the line', description: 'One step.', status: 'open', design: { topic: 'D-001' } });
    const { version } = (await s.ok('POST', `${s.tasks}/${task.id}/claim`, { agent: 'worker' })).task.design;
    const of = 'assets/D-001/design-zeile-zustaende.png';
    await s.ok('POST', `${s.tasks}/${task.id}/complete`, { agent: 'worker', design: { result: 'deviates', version, note: 'It has two lines.\n'.repeat(60), screenshots: [{ path: 'assets/D-001/new-look.png', of, note: 'Two lines.' }] } });
    try {
      let go = null;
      const held = new Promise((resolve) => { go = resolve; });
      const open = h.open('built something different');
      d.answer = null;
      await page.waitForSelector('.design-switch', WAIT);
      d.answer = (request, url) => {
        if (!url.includes('/D-001/assets') || !decodeURIComponent(request.url() + (request.postData() || '')).includes('new-look.png')) return false;
        held.then(() => request.continue().catch(() => {}));
        return true;
      };
      await open;
      await d.has('[data-waits]', 'still loading');
      assert.deepEqual(await page.evaluate(() => {
        const [why, foot] = ['[data-waits]', '.design-foot'].map(selector => document.querySelector(selector).getBoundingClientRect());
        return [why.top >= foot.top && why.bottom <= foot.bottom, foot.bottom <= window.innerHeight];
      }), [true, true]);
      go();
      d.answer = null;
      await page.waitForFunction(() => !document.querySelector('[data-waits]'), WAIT);
      assert.deepEqual([await h.reach('Update design'), await h.reach('Keep design, reopen task')], ['yes', 'yes']);
      // The buttons need more room without the screenshot, but not that of the box just pressed.
      await page.evaluate(() => document.querySelector('.design-compare label').scrollIntoView({ block: 'nearest' }));
      await page.click('.design-compare label');
      await d.has('.design-foot', 'Update design without screenshot');
      await d.frames();
      assert.deepEqual(await page.evaluate(() => {
        const [box, foot] = ['.design-compare label', '.design-foot'].map(selector => document.querySelector(selector).getBoundingClientRect());
        return [box.bottom <= foot.top + 1, document.querySelector('.design-foot [data-kept]') !== null];
      }), [true, true]);
      await d.click(`${DIALOG} button`, 'Keep design, reopen task');
      await d.frames();
      if (phone) await h.keyboard(KEYBOARD);
      await h.reachAll('Reopen task', 'Cancel');
      await d.fits(DIALOG);
    } finally {
      await s.ok('PUT', `${s.tasks}/${task.id}`, { trashedAt: new Date().toISOString() });
      await s.ok('DELETE', `${s.tasks}/trash`, { confirmation: 'empty-trash' });
    }
  });
}

async function typing(d, view, s, h) {
  const { page } = d;
  await step(`${view}: with the keyboard open, the field and both buttons are above it, and the text can be read`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await h.images(2);
    const height = await page.evaluate(() => innerHeight);
    await page.focus(FIELD);
    await h.keyboard(KEYBOARD);
    const box = selector => page.$eval(selector, (node) => { const { top, bottom } = node.getBoundingClientRect(); return { top, bottom }; });
    const [field, foot, area, panel] = [await box(FIELD), await box('.design-foot'), await box(AREA), await box('[data-modal]')];
    assert.ok(panel.top >= 0 && panel.bottom <= height - KEYBOARD, JSON.stringify(panel));
    assert.ok(field.top >= area.top - 1 && field.bottom <= foot.top + 1, `the field ${JSON.stringify([field, foot, area])}`);
    assert.ok(foot.top - area.top >= 150, `${foot.top - area.top} pixels to read in`);
    await h.reachAll('Use recommendation', 'Save answer');
    assert.ok(parseFloat(await page.$eval(FIELD, node => getComputedStyle(node).fontSize)) >= 16, 'Safari does not enlarge the page');
    await d.fits(DIALOG);
    await h.keyboard(0);
    assert.ok((await box('[data-modal]')).bottom > height - KEYBOARD, 'it takes the room back');
    assert.equal(await h.reach('Open topic'), 'yes');
  });
  await step(`${view}: with the keyboard open, moving what can be seen leaves the text where it is read (T-543-26)`, async () => {
    await s.fresh(page);
    await h.open(LOOK);
    await h.images(2);
    await page.focus(FIELD);
    await h.keyboard(KEYBOARD);
    assert.ok(await h.top() > 0, 'the keyboard brings the field in sight');
    await h.scroll(0);
    const height = () => page.$eval('.modal-fitted', node => [node.style.padding, node.clientHeight - parseFloat(node.style.paddingTop) - parseFloat(node.style.paddingBottom)]);
    const [before, room] = await height();
    for (const down of [6, 60, 0]) {
      await page.evaluate(to => window.moveView(to), down);
      await h.frames();
      assert.equal(await h.top(), 0, `moved by ${down}`);
      const [padding, now] = await height();
      assert.deepEqual([padding === before, now], [down === 0, room], 'the dialog goes along');
    }
    await h.keyboard(0);
  });
  await step(`${view}: with the keyboard open, the first tap on a button counts`, async () => {
    const { width, height, ...more } = page.viewport();
    const value = () => page.$eval(FIELD, node => node.value);
    // Upright and across; the second leaves less than any phone does upright.
    for (const [size, covered] of [[{ width, height }, height - 330], [{ width: 844, height: 390 }, 160]]) {
      const at = `${size.width} x ${size.height - covered}`;
      await page.setViewport({ ...size, ...more });
      try {
        await s.fresh(page);
        await h.open(LOOK);
        await h.images(2);
        await page.focus(FIELD);
        await h.keyboard(covered);
        await h.tap('Use recommendation');
        assert.equal(await value(), 'Ja, alles so.', `${at}: Use recommendation`);
        await page.focus(FIELD);
        await h.frames();
        await h.tap('Clear');
        assert.equal(await value(), '', `${at}: Clear`);
        await page.focus(FIELD);
        await page.keyboard.type('Ja.');
        await h.frames();
        await h.scroll(0);
        await h.tap(null, `${SHOWN} button`);
        await page.waitForSelector(LARGE, { ...WAIT, timeout: 3000 }).catch(() => assert.fail(`${at}: an image`));
        await page.keyboard.press('Escape');
        await page.waitForFunction(selector => !document.querySelector(selector), WAIT, LARGE);
        assert.equal(await value(), 'Ja.', `${at}: what was typed is still there`);
        await page.focus(FIELD);
        await h.still();
        await h.tap('Save answer');
        await page.waitForFunction(selector => !document.querySelector(selector), { ...WAIT, timeout: 5000 }, DIALOG).catch(() => assert.fail(`${at}: Save answer`));
        assert.ok((await s.topic()).elements.some(({ kind, title }) => kind === 'decision' && title === LOOK), `${at}: saved`);
      } finally { await page.setViewport({ width, height, ...more }); }
    }
  });
  await step(`${view}: the same where the window itself gets smaller`, async () => {
    await s.fresh(page);
    const { width, height, ...more } = page.viewport();
    await page.setViewport({ width, height: height - KEYBOARD, ...more });
    try {
      await h.open(LOOK);
      await h.images(2);
      await h.reachAll('Use recommendation', 'Save answer');
      assert.equal(await h.reach('Open topic'), 'yes', 'as long as nobody types');
      await d.fits(DIALOG);
    } finally { await page.setViewport({ width, height, ...more }); }
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-question-images-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const views = [{ view: 'dashboard', base, prefix: '', name: 'library' }];
      const dir = bundleDir(r);
      const host = dir ? await pageHost(dir, base) : null;
      if (host) views.push({ view: 'Control UI page', base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', name: 'archive', theme: 'light' });
      try {
        for (const { view, name, ...where } of views) {
          const s = await seed(api, projects, name);
          for (const [size, viewport] of SIZES) {
            const page = await first.browser().newPage();
            await page.setViewport(viewport);
            await instrument(page);
            // The keyboard of a phone: it covers the window and does not make it smaller.
            await page.evaluateOnNewDocument(() => {
              let covered = 0;
              let moved = 0; // how far it was moved over the page, as a finger does it
              const seen = new EventTarget();
              Object.defineProperties(seen, { height: { get: () => innerHeight - covered }, width: { get: () => innerWidth }, offsetTop: { get: () => moved }, scale: { get: () => 1 } });
              Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => seen });
              window.moveView = (down) => { moved = down; seen.dispatchEvent(new Event('scroll')); };
              window.cover = (lower) => { covered = lower; seen.dispatchEvent(new Event('resize')); };
            });
            const d = driver(page, { ...where, asked: [] });
            await page.setRequestInterception(true);
            page.on('request', (request) => {
              d.asked.push(d.pathOf(request));
              if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {});
            });
            page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
            await page.bringToFront();
            const h = helpers(d, s);
            const phone = viewport.isMobile;
            for (const part of [pictures, changing, reaching, ...(phone ? [typing] : [])]) await part(d, `${view}, ${size}`, s, h, phone);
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
