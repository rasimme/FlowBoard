'use strict';

/**
 * T-543-23: “Design” and “Built” can be compared where a deviation is settled, in a real
 * browser: in the list and on the page of the topic, at 375 and 1280 pixels, in the
 * dashboard itself and in the Control UI page. The page part needs `npm run build:plugin`
 * in the repository root.
 *
 * Run: npx vite build && node test-design-screenshots-e2e.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT } = require('./test-support/design-views.js');
const { png } = require('./test-support/images.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Design and result side by side (T-543-23)');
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
const LARGE = '.design-image-large';
const PANEL = '.design-panel.is-deviation';
const COMPARE = '.design-compare';
const LIST = 'assets/D-001/list.png';
const PHONE_IMAGE = 'assets/D-001/phone.png';
const LOANS = `# Loans

Volunteers see at any time which tool is out.

## Screens

### List

- file: [list.png](${LIST})

### On a phone

- file: [phone.png](${PHONE_IMAGE})

## Open questions

### Who may extend a loan?

The member, or only a volunteer?
`;
const NOTE = 'Rows, not cards.\n# The text is met';
const WHY = '<b>Names</b> come first: [they](https://example.org) are looked for most.';
const NONE = 'There is no screenshot of the result. If the difference is one you can see, ask the agent for one before you decide.';

async function seed(api, projects, name) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  await ok('POST', '/projects', { name });
  await ok('POST', `/projects/${name}/design`, { title: 'Loans', content: LOANS });
  const design = path.join(projects, name, 'design');
  const s = {
    name, ok, design, tasks: `/projects/${name}/tasks`,
    text: () => fs.readFileSync(path.join(design, 'D-001-loans.md'), 'utf8'),
    write: text => fs.writeFileSync(path.join(design, 'D-001-loans.md'), text),
    topic: () => ok('GET', `/projects/${name}/design/D-001`),
    upload: async (filename, bytes) => (await ok('POST', `/projects/${name}/design/D-001/assets`, { filename, contentBase64: bytes.toString('base64') })).path,
    count: 0,
    deviate: async (screenshots, title = 'Lend a tool') => {
      const { task } = await ok('POST', s.tasks, { title, description: 'One step.', status: 'open', design: { topic: 'D-001' } });
      const { version } = (await ok('POST', `${s.tasks}/${task.id}/claim`, { agent: 'worker' })).task.design;
      const { question } = await ok('POST', `${s.tasks}/${task.id}/complete`, { agent: 'worker', design: { result: 'deviates', version, note: NOTE, screenshots } });
      return { id: task.id, question: question.id, version };
    },
    // Two pairs: a wide one, and one whose screenshot is very long.
    pairs: async () => {
      s.count += 1;
      const wide = await s.upload(`list-built-${s.count}.png`, png({ width: 640, height: 400, color: [30, 90, 200] }));
      const long = await s.upload(`phone-built-${s.count}.png`, png({ width: 195, height: 4000, color: [30, 150, 90] }));
      return [{ path: wide, of: LIST, note: WHY }, { path: long, of: PHONE_IMAGE, note: 'The same rows.' }];
    },
    fresh: async (page) => {
      await page?.evaluate(() => { if (location.protocol !== 'about:') sessionStorage.removeItem('flowboard:drafts'); });
      for (const { id } of (await ok('GET', s.tasks)).tasks) await ok('PUT', `${s.tasks}/${id}`, { trashedAt: new Date().toISOString() });
      await api('DELETE', `${s.tasks}/trash`, { confirmation: 'empty-trash' });
      const { content, revision } = await s.topic();
      if (content !== LOANS) await ok('PUT', `/projects/${name}/design/D-001`, { content: LOANS, expectedRevision: revision });
    },
  };
  await s.upload('list.png', png({ width: 640, height: 400, color: [200, 160, 40] }));
  await s.upload('phone.png', png({ width: 195, height: 380, color: [200, 160, 40] }));
  return s;
}

function helpers(d, s) {
  const { page } = d;
  const isPost = request => (d.prefix ? request.postData()?.includes('"method":"POST"') : request.method() === 'POST');
  const bodyOf = request => JSON.parse(d.prefix ? JSON.parse(request.postData()).params.body : request.postData());
  const quiet = () => page.evaluate(() => document.querySelector('#app')?.classList.add('sidebar-collapsed'));
  const h = {
    size: phone => page.setViewport(phone ? { width: 375, height: 760, isMobile: true, hasTouch: true } : { width: 1280, height: 800 }),
    dialog: async (text = 'built something', answer = null) => {
      await d.open({ project: s.name });
      d.answer = answer; // opening forgets it
      await d.tab('ideas');
      await d.click('.design-switch button', 'Topics');
      await d.has('.design-waiting', text);
      await quiet();
      await d.toastsGone();
      await d.click('.design-waiting', text);
      await page.waitForSelector(`${DIALOG} .design-note`, WAIT);
      await h.still();
    },
    topic: async () => {
      await d.open({ project: s.name, topic: 'D-001' });
      await d.title('Loans');
      await quiet();
      await d.toastsGone();
      await page.waitForSelector(PANEL, WAIT);
    },
    // Every image that is on screen is there, by its place among the comparisons.
    images: async (where, count) => page.waitForFunction((selector, wanted) => [...document.querySelectorAll(`${selector} .design-compare img`)].filter(img => img.complete && img.naturalWidth).length === wanted, WAIT, where, count),
    dialogs: count => page.waitForFunction((selector, wanted) => document.querySelectorAll(selector).length === wanted, WAIT, DIALOG, count),
    /** Accept, once every screenshot that is chosen is on screen. */
    update: async (where) => {
      const button = text => [...document.querySelectorAll(text)].find(node => node.textContent.startsWith('Update design'));
      await page.waitForFunction(`(${button})(${JSON.stringify(`${where} button`)})?.disabled === false`, WAIT);
      await d.click(`${where} button`, 'Update design');
    },
    choices: where => page.$$eval(`${where} .design-compare input`, nodes => nodes.map(node => node.checked)),
    /** The next answer waits: `{ body, go, drop, lose }`. `unseen`: from now on the page does not look for changes. */
    hold: ({ unseen = false } = {}) => new Promise((resolve) => {
      const looks = request => unseen && d.isSnapshot(request);
      d.answer = (request, url) => {
        if (!url.endsWith('/answers') || !isPost(request)) return looks(request);
        d.answer = unseen ? looks : null;
        const body = bodyOf(request);
        resolve({ body, go: () => request.continue(), drop: () => request.abort(), lose: async () => { await s.ok('POST', url.replace('/api', ''), body); await request.abort(); } });
        return true;
      };
    }),
    readable: async (selector) => {
      await h.still();
      assert.deepEqual((await contrasts(page, selector)).filter(([ratio, , text]) => ratio < 4.5 && !['New topic', 'Plan tasks'].includes(text)), []);
    },
  };
  h.still = () => page.waitForFunction(() => document.getAnimations().every(({ playState }) => playState !== 'running'), WAIT);
  return h;
}

async function comparing(d, view, s, h, phone) {
  const { page } = d;
  const at = `${view}, ${phone ? 375 : 1280} pixels`;
  const seen = where => page.$$eval(`${where} .design-compare`, nodes => nodes.map(node => [...node.querySelectorAll('.design-compare-side')].map((side) => {
    const { left, top, width, height } = side.querySelector('.design-image-frame').getBoundingClientRect();
    return { side: side.dataset.side, visible: width > 0, left, top, width, height };
  })));

  await step(`${at}: the dialog shows design and result of each pair, and what is different below them`, async () => {
    await s.fresh(page);
    await s.deviate(await s.pairs());
    await h.size(phone);
    await h.dialog();
    await h.images(DIALOG, 4);
    for (const [design, built] of await seen(DIALOG)) {
      assert.deepEqual([design.side, built.side, built.visible], ['design', 'built', true]);
      if (phone) assert.equal(design.visible, false, 'one at a time');
      else assert.ok(design.visible && design.top === built.top && design.height === built.height && built.left > design.left + design.width, 'side by side, at the same height');
      assert.ok(built.height <= 460, 'a very long one takes no more room');
    }
    if (phone) {
      const [before] = await seen(DIALOG);
      await d.click(`${DIALOG} .design-compare:first-of-type .design-sides button`, 'Design, version');
      const [after] = await seen(DIALOG);
      assert.deepEqual([after[0].visible, after[1].visible, after[0].top, after[0].height], [true, false, before[1].top, before[1].height], 'in the same place');
      assert.equal(await page.$eval(`${DIALOG} .design-sides [aria-pressed="true"]`, node => node.textContent).then(text => /^Design, version \d+$/.test(text)), true);
      await d.click(`${DIALOG} .design-sides button`, 'Built');
    } else assert.match(await d.text(`${DIALOG} figcaption`), /^Design, version \d+$/);
    assert.deepEqual(await page.$eval(`${DIALOG} .design-compare-note`, node => [node.textContent, node.children.length]), [WHY, 0], 'text of an agent stays text');
    assert.ok(await page.evaluate(selector => document.querySelector(`${selector} .design-compare-note`).getBoundingClientRect().top > document.querySelector(`${selector} .is-shown .design-image-frame`).getBoundingClientRect().bottom, DIALOG));
    await d.has(`${DIALOG} .design-compare`, 'This is only the top. Open it to see the rest.');
    assert.equal(await page.$(`${DIALOG} [data-no-screenshot]`), null);
    await d.fits(DIALOG);
    await h.readable(DIALOG);
  });
  await step(`${at}: one opens large, the other is one step away, and Escape closes only the large view`, async () => {
    await page.focus(`${DIALOG} .design-compare .is-shown .design-image-open`);
    await page.keyboard.press('Enter');
    await h.dialogs(2);
    await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} img`)].filter(img => img.complete && img.naturalWidth).length === 2, WAIT, LARGE);
    const shown = () => page.$$eval(`${LARGE} img`, nodes => nodes.filter(node => !node.hidden).map(node => node.alt));
    assert.deepEqual(await shown(), ['List, Built']);
    const other = '[role="dialog"]:has(.design-image-large) .design-sides button';
    await d.click(other, 'Design, version');
    assert.match((await shown()).join(), /^List, Design, version \d+$/);
    await d.click(other, 'Built');
    await d.fits(LARGE);
    await page.keyboard.press('Escape');
    await h.dialogs(1);
    await page.waitForFunction(() => document.activeElement?.matches('.design-image-open'), WAIT);
    // A very long one fills the width and is scrolled.
    await page.evaluate(selector => document.querySelectorAll(`${selector} .design-compare`)[1].querySelector('.is-shown .design-image-open').click(), DIALOG);
    await page.waitForFunction((selector) => {
      const area = document.querySelector(selector);
      return area?.querySelector('img:not([hidden])')?.classList.contains('is-long') && area.scrollHeight > area.clientHeight * 3 && area.tabIndex === 0;
    }, WAIT, LARGE);
    await h.still();
    assert.ok(await page.$eval(`${LARGE} img:not([hidden])`, node => node.getBoundingClientRect().width) >= 190);
    await page.keyboard.press('Escape');
    await h.dialogs(1);
    await page.keyboard.press('Escape');
    await h.dialogs(0);
  });
  await step(`${at}: the page of the topic shows the same, and opens it large`, async () => {
    await h.topic();
    await page.$eval(COMPARE, node => node.scrollIntoView());
    await h.images(PANEL, 4);
    await d.fits(PANEL);
    await h.readable(PANEL);
    const [[design, built]] = await seen(PANEL);
    assert.deepEqual([design.visible, built.visible], [false, true], 'it is narrow beside the text');
    await d.click(`${PANEL} .design-sides button`, 'Design, version');
    await page.evaluate(selector => document.querySelector(`${selector} .is-shown .design-image-open`).click(), PANEL);
    await d.has(`${DIALOG} h3`, 'List');
    await page.keyboard.press('Escape');
    await h.dialogs(0);
  });
  await step(`${at}: without a screenshot it says so, and does not claim that the look is concerned`, async () => {
    await s.fresh(page);
    await s.deviate(undefined);
    await h.dialog();
    assert.equal(await d.text(`${DIALOG} [data-no-screenshot]`), NONE);
    assert.equal(await page.$(COMPARE), null);
    assert.ok(!(await d.text(`${DIALOG} .design-answers`)).includes('image'));
    await h.readable(DIALOG);
    await d.fits(DIALOG);
    s.write('# Loans\n\nNo images here.\n');
    await h.topic();
    assert.equal(await page.$('[data-no-screenshot]'), null, 'a topic without images has nothing to compare with');
  });
  await step(`${at}: the screenshot is chosen beforehand, image by image, and the topic shows it in one new version`, async () => {
    await s.fresh(page);
    const [list, onPhone] = await s.pairs();
    const { version } = await s.deviate([list, onPhone]);
    await h.dialog();
    assert.deepEqual(await h.choices(DIALOG), [true, true]);
    await d.has(`${DIALOG} .design-answers`, '“List” and “On a phone” get the screenshots as their new images. Earlier versions keep the old ones.');
    await page.evaluate(selector => document.querySelectorAll(`${selector} .design-compare input`)[1].click(), DIALOG);
    assert.deepEqual(await h.choices(DIALOG), [true, false]);
    await d.has(`${DIALOG} .design-answers`, '“List” gets the screenshot as its new image. Earlier versions keep the old one.');
    // The choice is there again after the dialog was closed.
    await page.keyboard.press('Escape');
    await h.dialogs(0);
    await d.click('.design-waiting', 'built something');
    await page.waitForSelector(`${DIALOG} .design-compare input`, WAIT);
    assert.deepEqual(await h.choices(DIALOG), [true, false]);
    await h.update(DIALOG);
    await h.dialogs(0);
    await d.toast('Added to the decisions of “Loans”. The screenshot is its new image.');
    assert.ok(s.text().includes(`](${list.path})`) && s.text().includes(`](${PHONE_IMAGE})`) && !s.text().includes(`](${LIST})`));
    assert.equal((await s.topic()).version, version + 1);
    await d.open({ project: s.name, topic: 'D-001' });
    await d.title('Loans');
    await page.waitForFunction(selector => document.querySelector(selector)?.complete, WAIT, '[data-design-element="list"] img');
  });
  await step(`${at}: nothing is chosen, and the design keeps its images`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    await h.topic();
    await page.$eval(COMPARE, node => node.scrollIntoView());
    await d.click(`${PANEL} .design-compare label`, 'use this screenshot');
    await d.has(`${PANEL} button`, 'Update design without screenshot');
    await d.has(`${PANEL} [data-kept]`, '“List” keeps its image.');
    const held = h.hold();
    await h.update(PANEL);
    const { body, go } = await held;
    assert.equal(body.images, undefined, 'the request is the one it always was');
    await go();
    await d.toast('Added to the decisions of “Loans”.');
    assert.ok(s.text().includes(`](${LIST})`));
  });
}

const checksum = (s, file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(s.design, file))).digest('hex');

async function doubting(d, view, s, h) {
  const { page } = d;
  await h.size(false);
  const { update } = h;
  await step(`${view}: after a lost answer the same request is sent again, and nothing is entered twice`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    await h.dialog();
    const first = h.hold({ unseen: true });
    await update(DIALOG);
    const { body, lose } = await first;
    assert.deepEqual(body.images, [{ of: LIST, path: list.path, sha256: checksum(s, list.path) }]);
    // Another choice cannot be made while it is on its way.
    assert.equal(await page.$eval(`${DIALOG} .design-compare input`, node => node.disabled), true);
    await lose();
    await d.has(`${DIALOG} [role="alert"]`, 'Nobody knows yet whether this was saved');
    const before = s.text();
    assert.ok(before.includes(`](${list.path})`));
    const second = h.hold();
    await update(DIALOG);
    const again = await second;
    assert.deepEqual([again.body.target, again.body.images], [body.target, body.images]);
    await again.go();
    await h.dialogs(0);
    assert.equal(s.text(), before);
  });
  await step(`${view}: accepted in another window with the image, a later choice changes nothing and is told so`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    const { question } = await s.deviate([list]);
    await h.dialog();
    await d.click(`${DIALOG} .design-compare label`, 'use this screenshot');
    const held = h.hold();
    await update(DIALOG);
    const { go } = await held;
    await s.ok('POST', `/projects/${s.name}/design/D-001/answers`, { kind: 'accept', target: question, expectedRevision: (await s.topic()).revision, images: [{ of: LIST, path: list.path, sha256: checksum(s, list.path) }] });
    const before = s.text();
    await go();
    await d.toast('“Loans” was updated before, with a screenshot as its new image. What you chose now changed nothing.');
    assert.equal(s.text(), before);
  });
  await step(`${view}: if the design has another image since, the old one is still the one that is compared, it is said, and nothing can be chosen`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    const newer = await s.upload(`newer-${s.count}.png`, png({ width: 640, height: 400, color: [90, 90, 90] }));
    s.write(LOANS.replace(LIST, newer));
    await h.dialog();
    await h.images(DIALOG, 2);
    await d.has(`${DIALOG} .design-image-hint`, 'The design has changed since: it does not show this image any more. So the screenshot cannot take its place.');
    assert.deepEqual(await h.choices(DIALOG), []);
    assert.equal(await page.$eval(`${DIALOG} [data-side="design"] img`, async (img) => {
      const canvas = document.createElement('canvas').getContext('2d');
      canvas.drawImage(img, 0, 0);
      return [...canvas.getImageData(5, 5, 1, 1).data].slice(0, 3).join();
    }), '200,160,40');
    await h.readable(DIALOG);
  });
  await step(`${view}: a screenshot that was replaced or is gone is said to be so, and cannot be taken`, async () => {
    await s.fresh(page);
    const [list, onPhone] = await s.pairs();
    await s.deviate([list, onPhone]);
    fs.writeFileSync(path.join(s.design, list.path), png({ width: 50, height: 50, color: [1, 2, 3] }));
    fs.rmSync(path.join(s.design, onPhone.path));
    await h.dialog();
    await d.has(`${DIALOG} .design-image-hint`, 'this is not the screenshot that was reported');
    await page.evaluate(selector => document.querySelectorAll(`${selector} .design-compare`)[1].scrollIntoView(), DIALOG);
    await d.has(`${DIALOG} .design-image-note`, 'The referenced image is not there');
    assert.deepEqual(await h.choices(DIALOG), []);
  });
  await step(`${view}: only the image that is on screen is taken: another one under its name is refused, and nothing is written`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    const { id } = await s.deviate([list]);
    await h.dialog();
    await h.images(DIALOG, 2);
    const shown = checksum(s, list.path);
    const held = h.hold({ unseen: true });
    fs.writeFileSync(path.join(s.design, list.path), png({ width: 640, height: 400, color: [1, 2, 3] }));
    await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'stranger', screenshots: [list] }).catch(() => {});
    const before = s.text();
    await update(DIALOG);
    const { body, go } = await held;
    assert.deepEqual(body.images, [{ of: LIST, path: list.path, sha256: shown }]);
    await go();
    await d.has(`${DIALOG} [role="alert"]`, 'was replaced since the agent sent it');
    assert.equal(s.text(), before);
    d.answer = null;
  });
  await step(`${view}: before the screenshot is on screen the design cannot be updated with it, only without`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    const waiting = [];
    await h.dialog('built something', (request) => {
      if (!decodeURIComponent(d.prefix ? request.postData() || '' : request.url()).includes(list.path)) return false;
      waiting.push(request);
      return true;
    });
    await d.has(`${DIALOG} [role="status"]`, 'The screenshots are still loading.');
    const disabled = () => page.$$eval(`${DIALOG} button`, nodes => nodes.find(node => node.textContent.startsWith('Update design')).disabled);
    assert.equal(await disabled(), true);
    await d.click(`${DIALOG} .design-compare label`, 'use this screenshot');
    assert.equal(await disabled(), false);
    await d.click(`${DIALOG} .design-compare label`, 'use this screenshot');
    assert.equal(await disabled(), true);
    d.answer = null;
    for (const request of waiting) await request.continue();
    await update(DIALOG);
    await h.dialogs(0);
    assert.ok(s.text().includes(`](${list.path})`));
  });
  // T-543-23, second look: nobody accepts without an image that was chosen unless they say so.
  const wants = file => request => decodeURIComponent(d.prefix ? request.postData() || '' : request.url()).includes(file) && !request.url().endsWith('/answers');
  const isLocked = where => page.$$eval(`${where} button`, nodes => nodes.find(node => node.textContent.startsWith('Update design')).disabled);
  const waits = async (text) => {
    await d.has(`${DIALOG} [data-waits]`, text);
    assert.equal(await isLocked(DIALOG), true, 'nothing can be saved by accident');
    assert.equal(await page.$$eval(`${DIALOG} button`, nodes => nodes.find(node => node.textContent.startsWith('Keep design')).disabled), false, 'the other answer is always there');
  };
  const nothingSaved = async (before) => {
    await d.click(`${DIALOG} button`, 'Update design');
    await d.frames();
    assert.deepEqual([s.text(), (await s.topic()).deviations.length], [before, 1]);
  };
  const cannotBeShown = 'The screenshot of “List” cannot be shown. Try again at “Built”, or take its mark away to update the design without it.';
  const wasReplaced = 'The screenshot of “List” was replaced since the agent sent it. Try again at “Built”, or take its mark away to update the design without it.';
  for (const phone of [false, true]) {
    await step(`${view}, ${phone ? 375 : 1280} pixels: a chosen screenshot that does not load stays chosen and locks the update, until it is there`, async () => {
      await s.fresh(page);
      await h.size(phone);
      const [list] = await s.pairs();
      await s.deviate([list]);
      const isWanted = wants(list.path);
      await h.dialog('built something', request => isWanted(request) && (request.abort(), true));
      await waits(cannotBeShown);
      assert.deepEqual(await h.choices(DIALOG), [true]);
      await d.has(`${DIALOG} .design-answers`, '“List” gets the screenshot as its new image.');
      await nothingSaved(LOANS);
      await d.fits(DIALOG);
      await h.readable(DIALOG);
      // Again in vain, then it is there.
      await d.click(`${DIALOG} [data-side="built"] button`, 'Try again');
      await waits(cannotBeShown);
      d.answer = null;
      await d.click(`${DIALOG} [data-side="built"] button`, 'Try again');
      await h.update(DIALOG);
      await h.dialogs(0);
      assert.ok(s.text().includes(`](${list.path})`));
      await h.size(false);
    });
  }
  await step(`${view}: without a screenshot that does not load the design is updated only after its mark was taken away`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    const isWanted = wants(list.path);
    await h.dialog('built something', request => isWanted(request) && (request.abort(), true));
    await waits(cannotBeShown);
    await d.click(`${DIALOG} .design-compare label`, 'use this screenshot');
    assert.deepEqual(await h.choices(DIALOG), [false]);
    await d.has(`${DIALOG} button`, 'Update design without screenshot');
    await d.has(`${DIALOG} [data-kept]`, '“List” keeps its image.');
    assert.equal(await page.$(`${DIALOG} [data-waits]`), null);
    await d.click(`${DIALOG} .design-compare label`, 'use this screenshot');
    await waits(cannotBeShown);
    await d.click(`${DIALOG} .design-compare label`, 'use this screenshot');
    await h.update(DIALOG);
    await h.dialogs(0);
    assert.ok(s.text().includes('### Accepted as built') && s.text().includes(`](${LIST})`));
    d.answer = null;
  });
  await step(`${view}: opened again after it did not load, the update waits for the screenshot instead of going without`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    const isWanted = wants(list.path);
    await h.dialog('built something', request => isWanted(request) && (request.abort(), true));
    await waits(cannotBeShown);
    await page.keyboard.press('Escape');
    await h.dialogs(0);
    const waiting = [];
    d.answer = request => isWanted(request) && Boolean(waiting.push(request));
    await d.click('.design-waiting', 'built something');
    await waits('The screenshots are still loading.');
    assert.deepEqual(await h.choices(DIALOG), [true]);
    await nothingSaved(LOANS);
    d.answer = null;
    for (const request of waiting) await request.continue();
    await h.update(DIALOG);
    await h.dialogs(0);
    assert.ok(s.text().includes(`](${list.path})`));
  });
  await step(`${view}: replaced while the dialog is open, it shows the file as it is now and why, and a second click saves nothing without it`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    await h.dialog();
    await h.images(DIALOG, 2);
    const original = fs.readFileSync(path.join(s.design, list.path));
    const held = h.hold({ unseen: true });
    fs.writeFileSync(path.join(s.design, list.path), png({ width: 640, height: 400, color: [1, 2, 3] }));
    await h.update(DIALOG);
    await (await held).go();
    await d.has(`${DIALOG} [role="alert"]`, 'was replaced since the agent sent it');
    await waits(wasReplaced);
    assert.deepEqual(await h.choices(DIALOG), [true]);
    assert.equal(await page.$eval(`${DIALOG} [data-side="built"] img`, async (img) => {
      await img.decode();
      const canvas = document.createElement('canvas').getContext('2d');
      canvas.drawImage(img, 0, 0);
      return [...canvas.getImageData(5, 5, 1, 1).data].slice(0, 3).join();
    }), '1,2,3', 'what is there now');
    await nothingSaved(LOANS);
    // It was sent, so it is somebody's choice: opened again it is still chosen, and locked.
    d.answer = null;
    await page.keyboard.press('Escape');
    await h.dialogs(0);
    await d.look();
    await d.click('.design-waiting', 'built something');
    await waits(wasReplaced);
    assert.deepEqual(await h.choices(DIALOG), [true]);
    // The file it stood for is back.
    fs.writeFileSync(path.join(s.design, list.path), original);
    await d.click(`${DIALOG} [data-side="built"] button`, 'Try again');
    await h.update(DIALOG);
    await h.dialogs(0);
    assert.ok(s.text().includes(`](${list.path})`));
  });
  await step(`${view}: replaced and noticed by itself while the dialog is open, it stays chosen and locks the update`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    await s.deviate([list]);
    await h.dialog();
    await h.images(DIALOG, 2);
    fs.writeFileSync(path.join(s.design, list.path), png({ width: 640, height: 400, color: [1, 2, 3] }));
    await d.look();
    await waits(wasReplaced);
    assert.deepEqual(await h.choices(DIALOG), [true]);
    await nothingSaved(LOANS);
  });
  await step(`${view}: of two screenshots for one image the second does not take the place of one that does not load`, async () => {
    await s.fresh(page);
    const [list, other] = await s.pairs();
    await s.deviate([list, { ...other, of: LIST }]);
    const isWanted = wants(list.path);
    await h.dialog('built something', request => isWanted(request) && (request.abort(), true));
    await waits(cannotBeShown);
    assert.deepEqual(await h.choices(DIALOG), [true, false]);
    await nothingSaved(LOANS);
    await page.evaluate(selector => document.querySelectorAll(`${selector} .design-compare input`)[1].click(), DIALOG);
    assert.deepEqual(await h.choices(DIALOG), [false, true], 'only if somebody chooses it');
    await h.update(DIALOG);
    await h.dialogs(0);
    assert.ok(s.text().includes(`](${other.path})`));
    d.answer = null;
  });
  // T-543-23, last look: the button says what it does, and a choice is somebody's until they change it.
  const reopened = async () => {
    await page.keyboard.press('Escape');
    await h.dialogs(0);
    await d.look();
    await d.click('.design-waiting', 'built something');
    await page.waitForSelector(`${DIALOG} .design-compare`, WAIT);
    await h.still();
  };
  const replace = shot => fs.writeFileSync(path.join(s.design, shot.path), png({ width: 640, height: 400, color: [1, 2, 3] }));
  const toggle = index => page.evaluate((selector, at) => document.querySelectorAll(`${selector} .design-compare input`)[at].click(), DIALOG, index);
  const button = () => page.$$eval(`${DIALOG} button`, nodes => nodes.find(node => node.textContent.startsWith('Update design')).textContent);
  const kept = () => page.$eval(DIALOG, node => node.querySelector('[data-kept]')?.textContent ?? null);
  for (const phone of [false, true]) {
    const at = `${view}, ${phone ? 375 : 1280} pixels`;
    const size = () => h.size(phone);
    await step(`${at}: the button says what it does: with the screenshots, or without, and which images stay`, async () => {
      await s.fresh(page);
      await size();
      const [list, onPhone] = await s.pairs();
      await s.deviate([list, onPhone]);
      await h.dialog();
      assert.deepEqual([await button(), await kept()], ['Update design', null]);
      await toggle(1);
      assert.deepEqual([await button(), await kept()], ['Update design', '“On a phone” keeps its image.']);
      await toggle(0);
      assert.deepEqual([await button(), await kept()], ['Update design without screenshots', '“List” and “On a phone” keep their images.']);
      const places = await page.evaluate((selector) => {
        const row = document.querySelector(`${selector} .design-point-form .design-actions`).getBoundingClientRect();
        return document.querySelector(`${selector} [data-kept]`).getBoundingClientRect().top - row.bottom;
      }, DIALOG);
      assert.ok(places >= 0 && places < 40, 'right at the button');
      await d.fits(DIALOG);
      await h.readable(DIALOG);
      const held = h.hold();
      await h.update(DIALOG);
      const { body, go } = await held;
      assert.equal(body.images, undefined);
      await go();
      await h.dialogs(0);
      // One that cannot be taken from the start.
      await s.fresh(page);
      const [other] = await s.pairs();
      await s.deviate([other]);
      replace(other);
      await h.dialog();
      assert.deepEqual([await button(), await kept()], ['Update design without screenshot', '“List” keeps its image.']);
      assert.deepEqual(await h.choices(DIALOG), []);
      await d.has(`${DIALOG} [data-side="built"] button`, 'Try again');
      fs.writeFileSync(path.join(s.design, other.path), png({ width: 640, height: 400, color: [30, 90, 200] }));
      await d.click(`${DIALOG} [data-side="built"] button`, 'Try again');
      await page.waitForSelector(`${DIALOG} .design-compare input`, WAIT);
      assert.deepEqual(await h.choices(DIALOG), [false], 'it can be chosen again, and is not by itself');
    });
    await step(`${at}: what somebody chose is still chosen after closing, also if its file was replaced: the update is locked`, async () => {
      await s.fresh(page);
      await size();
      const [list, other] = await s.pairs();
      await s.deviate([list, { ...other, of: LIST }]);
      await h.dialog();
      await toggle(1);
      replace(other);
      await reopened();
      await waits(wasReplaced);
      assert.deepEqual(await h.choices(DIALOG), [false, true]);
      await nothingSaved(LOANS);
    });
    await step(`${at}: after a lost answer, closing and a replaced file, “Try again” sends the same request and nothing is saved without the image`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([list]);
      await h.dialog();
      const held = h.hold();
      await h.update(DIALOG);
      const { body, drop } = await held;
      await drop();
      await d.has(`${DIALOG} [role="alert"]`, 'Nobody knows yet whether this was saved');
      replace(list);
      await reopened();
      await waits(wasReplaced);
      assert.deepEqual(await h.choices(DIALOG), [true]);
      const again = h.hold();
      await d.click(`${DIALOG} [role="alert"] button`, 'Try again');
      const next = await again;
      assert.deepEqual(next.body, body, 'that very request');
      await next.go();
      await d.has(`${DIALOG} [role="alert"]`, 'Nothing was saved');
      await waits(wasReplaced);
      await nothingSaved(LOANS);
      await d.fits(DIALOG);
    });
    // Whatever is sent again is named before: it can be another answer than the one that is chosen now.
    const lose = async (press) => {
      const held = h.hold({ unseen: true });
      await press();
      const { body, drop } = await held;
      await drop();
      await d.has('[role="alert"]', 'Nobody knows yet whether this was saved');
      return body;
    };
    const notice = () => page.$$eval('.design-point-form [role="alert"]', nodes => [nodes.length, nodes[0].textContent, nodes[0].querySelector('button').textContent]);
    const says = async (text, name) => {
      await d.has('.design-point-form [role="alert"]', text);
      const [count, , first] = await notice();
      assert.deepEqual([count, first], [1, name]);
      await h.still();
      assert.deepEqual(await page.$eval('.design-point-form [role="alert"]', (alert) => {
        const { right } = alert.getBoundingClientRect();
        return [...alert.querySelectorAll('*')].filter(node => node.getBoundingClientRect().right > right).map(node => node.textContent);
      }), [], 'nothing leaves the notice');
      await h.readable('.design-point-form [role="alert"]');
    };
    const sendsAgain = async (body, name) => {
      const held = h.hold();
      await d.click('.design-point-form [role="alert"] button', name);
      const next = await held;
      assert.deepEqual(next.body, body, 'that very request');
      await next.go();
    };
    const EARLIER = 'Send the earlier answer again';
    await step(`${at}: after a lost answer somebody opens “Keep design”: the notice names the earlier answer, and its button says that it sends that one`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([list]);
      await h.dialog();
      const body = await lose(() => h.update(DIALOG));
      await says('Your earlier answer was “Update design” with the screenshot for “List”. Try again sends that one once more: nothing is entered twice.', 'Try again');
      await d.click(`${DIALOG} button`, 'Keep design, reopen task');
      await says('Your earlier answer was “Update design” with the screenshot for “List”. The button sends that one again, without what you chose since.', EARLIER);
      await page.type(`${DIALOG} textarea`, 'As drawn.');
      await says('The button sends that one again, without what you typed here. Your text is still here.', EARLIER);
      await sendsAgain(body, EARLIER);
      await d.toast('What you typed since was not saved.');
      assert.ok(s.text().includes(`](${list.path})`));
      d.answer = null;
    });
    await step(`${at}: after a lost answer the mark is taken away or set: the notice says that the earlier choice is sent`, async () => {
      for (const taken of [true, false]) {
        await s.fresh(page);
        await size();
        const [list] = await s.pairs();
        await s.deviate([list]);
        await h.dialog();
        if (!taken) await toggle(0);
        const body = await lose(() => h.update(DIALOG));
        assert.equal(Boolean(body.images), taken);
        await toggle(0);
        assert.equal(await button(), taken ? 'Update design without screenshot' : 'Update design');
        await says(`Your earlier answer was ${taken ? '“Update design” with the screenshot for “List”' : '“Update design without screenshot”'}. The button sends that one again, without what you chose since.`, EARLIER);
        await sendsAgain(body, EARLIER);
        await h.dialogs(0);
        assert.equal(s.text().includes(`](${list.path})`), taken);
      }
    });
    await step(`${at}: after a lost answer to a question another text is typed: the notice names the earlier one`, async () => {
      await s.fresh(page);
      await size();
      await d.open({ project: s.name });
      await d.tab('ideas');
      await d.click('.design-switch button', 'Topics');
      await d.has('.design-waiting', 'Who may extend');
      await page.evaluate(() => document.querySelector('#app')?.classList.add('sidebar-collapsed'));
      await d.click('.design-waiting', 'Who may extend');
      await page.waitForSelector(`${DIALOG} textarea`, WAIT);
      await page.type(`${DIALOG} textarea`, 'Only a volunteer.');
      const body = await lose(() => d.click(`${DIALOG} button[type="submit"]`, 'Save answer'));
      await says('Your earlier answer was “Only a volunteer.”. Try again sends that one once more: nothing is entered twice.', 'Try again');
      await page.type(`${DIALOG} textarea`, ' Or nobody.');
      await says('Your earlier answer was “Only a volunteer.”. The button sends that one again, without what you typed here. Your text is still here.', EARLIER);
      await sendsAgain(body, EARLIER);
      await d.toast('What you typed since was not saved.');
      assert.ok(s.text().includes('Only a volunteer.') && !s.text().includes('Or nobody.'));
      d.answer = null;
    });
    await step(`${at}: after a lost “Confirm” somebody decides differently: the notice names the earlier answer`, async () => {
      await s.fresh(page);
      await size();
      s.write(`${LOANS}\n## Assumptions\n\n- 2026-03-10, planner: Tools are never sold.\n`);
      await d.open({ project: s.name, topic: 'D-001' });
      await d.title('Loans');
      await page.evaluate(() => document.querySelector('#app')?.classList.add('sidebar-collapsed'));
      const body = await lose(() => d.click('[data-assumption] button', 'Confirm'));
      const inAssumption = '[data-assumption] ';
      await d.has(`${inAssumption}[role="alert"]`, 'Your earlier answer was “Confirm”. Try again sends that one once more: nothing is entered twice.');
      await d.click(`${inAssumption}button`, 'Decide differently');
      await page.waitForSelector(`${inAssumption}textarea`, WAIT);
      await says('Your earlier answer was “Confirm”. The button sends that one again, without what you chose since.', EARLIER);
      await page.type(`${inAssumption}textarea`, 'Old ones are.');
      await says('without what you typed here. Your text is still here.', EARLIER);
      await sendsAgain(body, EARLIER);
      await d.toast('What you typed since was not saved.');
      assert.ok(s.text().includes('This was an assumption, now it is decided') && !s.text().includes('Old ones are.'));
      d.answer = null;
      await s.fresh(page);
    });
    await step(`${at}: a screenshot nobody knows the place of is not taken either, and the button says so`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([{ path: list.path, note: 'Alone.' }]);
      await h.dialog();
      assert.deepEqual([await h.choices(DIALOG), await button(), await kept()], [[], 'Update design without screenshot', null]);
      const held = h.hold();
      await h.update(DIALOG);
      const { body, go } = await held;
      assert.equal(body.images, undefined);
      await go();
      await h.dialogs(0);
    });
    await step(`${at}: refused because the file was replaced, it is still locked after closing and opening`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([list]);
      await h.dialog();
      await h.images(DIALOG, 2);
      const held = h.hold();
      replace(list);
      await h.update(DIALOG);
      await (await held).go();
      await waits(wasReplaced);
      await reopened();
      await waits(wasReplaced);
      await nothingSaved(LOANS);
    });
    await step(`${at}: a chosen screenshot the agent assigns to another image locks the update, until somebody chooses again`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      const { id } = await s.deviate([list]);
      await h.dialog();
      await h.images(DIALOG, 2);
      await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'worker', screenshots: [{ path: list.path, of: PHONE_IMAGE }] });
      await d.look();
      await waits('The screenshot chosen for “List” belongs to “On a phone” now. Take its mark away, then choose again.');
      await d.has(`${DIALOG} .design-compare label`, 'Chosen for “List”, which it does not belong to any more');
      await nothingSaved(LOANS);
      await d.fits(DIALOG);
      await toggle(0);
      assert.deepEqual([await h.choices(DIALOG), await button()], [[false], 'Update design without screenshot']);
      await toggle(0);
      await d.has(`${DIALOG} .design-compare label`, 'use this screenshot');
      assert.deepEqual([await button(), await kept()], ['Update design', '“List” keeps its image.']);
      await h.update(DIALOG);
      await h.dialogs(0);
      assert.ok(s.text().includes(`](${LIST})`) && !s.text().includes(`](${PHONE_IMAGE})`) && s.text().includes(`](${list.path})`));
    });
    await step(`${at}: assigned to another image, it says the same after closing and opening, and is chosen for one image only (T-543-26)`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      const { id } = await s.deviate([list]);
      await h.dialog();
      await toggle(0);
      await toggle(0); // chosen by somebody, not beforehand
      await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'worker', screenshots: [{ path: list.path, of: PHONE_IMAGE }] });
      await d.look();
      await waits('The screenshot chosen for “List” belongs to “On a phone” now.');
      const said = () => d.text(`${DIALOG} .design-answers`);
      assert.ok(!(await said()).includes('new image'), await said());
      await reopened();
      await waits('The screenshot chosen for another image belongs to “On a phone” now. Take its mark away, then choose again.');
      await d.has(`${DIALOG} .design-compare label`, 'Chosen for another image, which it does not belong to any more');
      assert.ok(!(await said()).includes('new image') && !(await d.text(DIALOG)).includes('Untitled'), await said());
      await nothingSaved(LOANS);
      await toggle(0);
      assert.deepEqual([await h.choices(DIALOG), await button()], [[false], 'Update design without screenshot']);
      await toggle(0);
      assert.deepEqual([await h.choices(DIALOG), await button()], [[true], 'Update design']);
      await h.update(DIALOG);
      await h.dialogs(0);
      assert.ok(s.text().includes(`](${LIST})`) && !s.text().includes(`](${PHONE_IMAGE})`) && s.text().includes(`](${list.path})`));
    });
    await step(`${at}: what somebody chose and has not sent is still chosen after loading the page again, and is no answer that is left (T-543-26)`, async () => {
      await s.fresh(page);
      await size();
      const [list, other] = await s.pairs();
      const { id } = await s.deviate([list, { ...other, of: LIST }]);
      await h.dialog();
      assert.deepEqual(await h.choices(DIALOG), [true, false]);
      await toggle(1);
      await h.dialog();
      assert.deepEqual(await h.choices(DIALOG), [false, true]);
      await toggle(1);
      await h.dialog();
      assert.deepEqual([await h.choices(DIALOG), await button()], [[false, false], 'Update design without screenshots']);
      await page.keyboard.press('Escape');
      await h.dialogs(0);
      await s.ok('PUT', `${s.tasks}/${id}`, { trashedAt: new Date().toISOString() });
      await s.ok('DELETE', `${s.tasks}/${id}`);
      await d.look();
      await page.waitForFunction(() => ![...document.querySelectorAll('.design-waiting')].some(node => node.textContent.includes('built something')), WAIT);
      assert.equal(await page.$('.design-left'), null);
    });
    await step(`${at}: a screenshot that is there but cannot be used is not called loading (T-543-26)`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([list]);
      await h.dialog();
      await h.images(DIALOG, 2);
      s.write(`${LOANS}\n${'A long line. '.repeat(250000)}\n`); // too large to be interpreted
      await d.look();
      await waits('The screenshot of “List” is there, but cannot be used for the design at the moment. Take its mark away to update the design without it.');
      await toggle(0);
      assert.equal(await button(), 'Update design without screenshot');
      s.write(LOANS);
    });
    await step(`${at}: long titles do not push the buttons of the notice out of sight, and another screenshot of the agent is nobody's choice (T-543-26)`, async () => {
      await s.fresh(page);
      await size();
      const long = 'A very long title of a screen '.repeat(16).trim();
      const { revision } = await s.topic();
      await s.ok('PUT', `/projects/${s.name}/design/D-001`, { content: LOANS.replace('### List', `### ${long}`), expectedRevision: revision });
      const [list, onPhone] = await s.pairs();
      const { id } = await s.deviate([list]);
      await h.dialog();
      const body = await lose(() => h.update(DIALOG));
      const fits = async () => {
        await page.$eval(`${DIALOG} [role="alert"]`, node => node.scrollIntoView({ block: 'start' }));
        // The buttons of the point leave the lower edge a moment later.
        await page.waitForFunction((selector) => {
          const dialog = document.querySelector(selector);
          const area = dialog.querySelector('.design-points-inner').getBoundingClientRect();
          // A jump past their own place leaves them "stuck" but out of sight above, where they cover nothing.
          const foot = dialog.querySelector('.design-foot.is-stuck')?.getBoundingClientRect();
          const end = foot && foot.bottom > area.top ? Math.min(area.bottom, foot.top) : area.bottom;
          return [...dialog.querySelectorAll('[role="alert"] button')].every(node => node.getBoundingClientRect().bottom <= end);
        }, WAIT, DIALOG);
      };
      await says(`with the screenshot for “${long.slice(0, 59).trimEnd()}…”. Try again sends that one once more`, 'Try again');
      await fits();
      d.answer = null;
      await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'worker', screenshots: [onPhone] });
      await d.look();
      await says('The button sends that one again as it was, whatever is chosen now.', EARLIER);
      await fits();
      await sendsAgain(body, EARLIER);
      await h.dialogs(0);
    });
    await step(`${at}: of two screenshots for one image the notice says which one was sent (T-543-26)`, async () => {
      await s.fresh(page);
      await size();
      const [list, other] = await s.pairs();
      await s.deviate([list, { ...other, of: LIST }]);
      await h.dialog();
      const body = await lose(() => h.update(DIALOG));
      await toggle(1);
      await says(`with the screenshot for “List” (${list.path.split('/').pop()}). The button sends that one again, without what you chose since.`, EARLIER);
      await sendsAgain(body, EARLIER);
      await h.dialogs(0);
      assert.ok(s.text().includes(`](${list.path})`) && !s.text().includes(`](${other.path})`));
    });
    await step(`${at}: assigned to an image that has a chosen screenshot already, it is not lost without a word either`, async () => {
      await s.fresh(page);
      await size();
      const [list, onPhone] = await s.pairs();
      const { id } = await s.deviate([list, onPhone]);
      await h.dialog();
      await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'worker', screenshots: [{ path: list.path, of: PHONE_IMAGE }] });
      await d.look();
      await waits('The screenshot chosen for “List” belongs to “On a phone” now.');
      await toggle(0);
      assert.deepEqual([await h.choices(DIALOG), await button(), await kept()], [[false, true], 'Update design', '“List” keeps its image.']);
    });
    await step(`${at}: the keyboard stays at “Try again” while an image loads, and goes on at the image`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([list]);
      const isWanted = wants(list.path);
      await h.dialog('built something', request => isWanted(request) && (request.abort(), true));
      await waits(cannotBeShown);
      const focus = () => page.evaluate(() => [document.activeElement.textContent, document.activeElement.className.includes('design-image-open')]);
      let waiting = [];
      const stall = (request) => isWanted(request) && Boolean(waiting.push(request));
      const retry = async () => {
        waiting = [];
        d.answer = stall;
        await page.keyboard.press('Enter');
        await d.has(`${DIALOG} [data-side="built"] .design-image-note`, 'Loading image');
        for (let i = 0; i < 200 && !waiting.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(await focus(), ['Try again', false], 'while it loads');
      };
      await page.focus(`${DIALOG} [data-side="built"] .design-image-note button`);
      await retry();
      for (const request of waiting) await request.abort();
      await waits(cannotBeShown);
      assert.deepEqual(await focus(), ['Try again', false], 'in vain');
      await retry();
      d.answer = null;
      for (const request of waiting) await request.continue();
      await h.images(DIALOG, 2);
      await d.frames();
      assert.deepEqual(await focus(), ['', true]);
    });
    await step(`${at}: the reason names the side where “Try again” is, also while the other one is shown`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      await s.deviate([list]);
      await h.dialog();
      await h.images(DIALOG, 2);
      if (phone) await d.click(`${DIALOG} .design-sides button`, 'Design, version');
      replace(list);
      await d.look();
      await waits('Try again at “Built”');
      if (phone) await d.click(`${DIALOG} .design-sides button`, 'Built');
      assert.ok(await page.$eval(`${DIALOG} [data-side="built"] [data-again]`, node => node.getBoundingClientRect().width > 0));
    });
    await step(`${at}: of images that stay only those with a place are named, and another one with the same name as another`, async () => {
      await s.fresh(page);
      await size();
      const twice = LOANS.replace('### On a phone', '### List');
      s.write(twice);
      const [list, onPhone] = await s.pairs();
      await s.deviate([list, onPhone]);
      await h.dialog();
      await toggle(1);
      assert.equal(await kept(), 'Another “List” keeps its image.');
      await d.has(`${DIALOG} .design-answers`, '“List” gets the screenshot as its new image.');
      s.write(twice.slice(0, twice.lastIndexOf('### List')) + twice.slice(twice.indexOf('## Open questions')));
      await reopened();
      await d.has(`${DIALOG} .design-compare`, 'it does not show this image any more');
      assert.deepEqual([await button(), await kept()], ['Update design', null]);
    });
    await step(`${at}: the same screenshot in another deviation does not lock the first one`, async () => {
      await s.fresh(page);
      await size();
      const [list] = await s.pairs();
      const { question } = await s.deviate([list]);
      await h.topic();
      const first = `[data-point="deviation:${question}"]`;
      await page.$eval(COMPARE, node => node.scrollIntoView());
      await h.images(PANEL, 2);
      const free = () => page.$$eval(`${first} button`, nodes => nodes.find(node => node.textContent.startsWith('Update design')).disabled === false);
      await page.waitForFunction(selector => [...document.querySelectorAll(selector)].find(node => node.textContent.startsWith('Update design')).disabled === false, WAIT, `${first} button`);
      const isWanted = wants(list.path);
      const waiting = [];
      d.answer = request => isWanted(request) && Boolean(waiting.push(request));
      await s.deviate([list], 'Print the list');
      await d.look();
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, WAIT, PANEL);
      await d.frames();
      assert.equal(await free(), true);
      d.answer = null;
      for (const request of waiting) await request.continue();
    });
  }
  await h.size(false);
  await step(`${view}: a design image that was replaced outside FlowBoard is not shown as the one of its version, neither small nor large`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    const { version } = await s.deviate([list]);
    const file = path.join(s.design, LIST);
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, png({ width: 640, height: 400, color: [9, 9, 9] }));
    try {
      const gone = `The image of version ${version} is gone: another one was saved under its name outside FlowBoard.`;
      await h.dialog();
      await d.has(`${DIALOG} [data-side="design"] .design-image-note`, gone);
      assert.equal(await page.$(`${DIALOG} [data-side="design"] img`), null);
      await page.click(`${DIALOG} [data-side="built"] .design-image-open`);
      await h.dialogs(2);
      await d.click('[role="dialog"]:has(.design-image-large) .design-sides button', 'Design, version');
      await d.has(`${LARGE} .design-image-note`, gone);
      assert.deepEqual(await page.$$eval(`${LARGE} img`, nodes => nodes.filter(node => !node.hidden).length), 0);
      await page.keyboard.press('Escape');
      await h.dialogs(1);
    } finally { fs.writeFileSync(file, original); }
  });
  await step(`${view}: every place that changes is named before, and decisions keep their image`, async () => {
    await s.fresh(page);
    const drawing = `- drawing: [list.png](${LIST})`;
    const decided = `\n## Decisions\n\n### This drawing\n\n2026-03-02, team. We chose this one.\n\n${drawing}\n`;
    s.write(`${LOANS.replace('## Open questions', `## Parts\n\n### Loan\n\n${drawing}\n\n## Open questions`)}${decided}`);
    const [list, onPhone] = await s.pairs();
    await s.deviate([list]);
    await h.dialog();
    await d.has(`${DIALOG} .design-answers`, '“List” and “Loan” get the screenshot as their new image. Earlier versions keep the old one.');
    await update(DIALOG);
    await h.dialogs(0);
    assert.ok(s.text().includes(`We chose this one.\n\n${drawing}`));
    await s.deviate([{ ...onPhone, of: LIST }]);
    await h.dialog();
    await d.has(`${DIALOG} .design-compare`, 'Only decisions of the topic still show this image. They keep it, because they say what was agreed then. So the screenshot cannot take its place.');
    assert.deepEqual(await h.choices(DIALOG), []);
    await h.readable(DIALOG);
  });
  await step(`${view}: who sent a screenshot last is said if it is not who reported the deviation`, async () => {
    await s.fresh(page);
    const [list] = await s.pairs();
    const { id } = await s.deviate([list]);
    await h.dialog();
    assert.equal(await page.$('[data-sent-by]'), null);
    await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'stranger', screenshots: [{ path: list.path, note: 'Said otherwise.' }] });
    await d.look();
    await d.has(`${DIALOG} [data-sent-by]`, 'Last sent by stranger. The deviation was reported by worker.');
    await d.has(`${DIALOG} .design-compare-note`, 'Said otherwise.');
    assert.deepEqual(await h.choices(DIALOG), [true], 'its place in the design is still known');
  });
  await step(`${view}: a screenshot that comes later appears while the dialog is open`, async () => {
    await s.fresh(page);
    const { id } = await s.deviate(undefined);
    await h.dialog();
    await d.has(`${DIALOG} [data-no-screenshot]`, 'no screenshot');
    const [list] = await s.pairs();
    await s.ok('POST', `${s.tasks}/${id}/deviation/screenshots`, { agent: 'worker', screenshots: [list, { path: list.path.replace('list', 'phone'), note: 'Alone.' }] });
    await d.look();
    await page.waitForSelector(`${DIALOG} ${COMPARE}`, WAIT);
    await d.has(`${DIALOG} .design-compare`, 'It is not known which image of the design this belongs to.');
    assert.deepEqual(await h.choices(DIALOG), [true], 'only where it is known what it would replace');
    await page.keyboard.press('Escape');
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-shots-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const views = [{ view: 'dashboard', base, prefix: '', name: 'library' }];
      const dir = bundleDir(r);
      const host = dir ? await pageHost(dir, base) : null;
      if (host) {
        const at = `http://127.0.0.1:${host.address().port}`;
        views.push({ view: 'Control UI page', base: at, prefix: 'p.', name: 'archive' });
        views.push({ view: 'light Control UI page', base: at, prefix: 'p.', name: 'garden', theme: 'light' });
      }
      try {
        for (const { view, name, ...where } of views) {
          const s = await seed(api, projects, name);
          const page = await first.browser().newPage();
          await instrument(page);
          const d = driver(page, { ...where, asked: [] });
          await page.setRequestInterception(true);
          page.on('request', (request) => {
            if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {});
          });
          page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
          await page.bringToFront();
          const h = helpers(d, s);
          for (const phone of [false, true]) await comparing(d, view, s, h, phone);
          await doubting(d, view, s, h);
          await page.close();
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
