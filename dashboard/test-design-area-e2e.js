'use strict';

/**
 * T-543-10: the design area in a real browser. The same walk through list and
 * page runs in the dashboard itself and in the Control UI page, there with the
 * colors of a dark and a light host, on a wide window and one of 375 pixels.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-area-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts } = require('./test-support/design-views.js');
const { bundleDir, close, listen, pageHost } = require('./test-support/native-page.js');
const { png } = require('./test-support/images.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Design area (T-543-10)');
const WAIT = { timeout: 15000 };
const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 375, height: 760 };

// Each step is reported on its own; a failing one does not hide the others.
async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const loans = external => `# Loans

Volunteers see at any time which *tool* is out.

## Open questions

### Who may extend a loan?

Only a volunteer?

- concerns: [Loan](#loan)

### May a loan start early?

## Wishes

Shown last. <b id="content">raw</b> [bad](javascript:window.hacked=1) ![far](${external}) ![near](/api/health?from=topic)

## Limits

- No payments.

#### Steps

One after the other.

## Why

Cards get lost, see [the tool](#Tool), [members](D-001#member), [the limits](#limits) and [the steps](#steps).

## Assumptions

- 2026-03-10, planner: No upper limit.

## Decisions

### Fourteen days

2026-03-02, library team.

- concerns: [Loan](#loan)

## What goes away

- Paper cards.

## Parts

### Loan

One tool, one member.

- contains: [Tool](#tool)
- belongs to: [Member](D-001#member)
- leads to: [Nothing](#nothing)
- file: [opening hours](opening-hours.md)
- file: [house rules](../context/house-rules.md)
- file: [plan for lending](../specs/lend.md)
- file: [drawing](assets/D-002/drawing.pen)
- file: [spec](../specs/old/x.md)
- file: [hosts](/etc/hosts)
- code: \`src/loans/\`, \`POST /loans\`

### Tool

${'A thing with a label.\n\n'.repeat(60)}

## Behavior

- One step to lend.

## Screens

### Counter list

Decides the order.

- file: [list.png](assets/D-002/list.png)

### Return dialog

- file: [dialog](assets/D-002/dialog.html)

### Label

- file: [label.png](assets/D-002/label.png)
`;

/** A project per walk to upload into. */
const DROPS = ['drop-one', 'drop-two', 'drop-three'];
const drops = [...DROPS];

/** Everything the walk needs in one project, and one without topics. */
async function seed(api, projects, external) {
  for (const name of ['library', 'empty', 'other-case', 'a-file', ...DROPS]) assert.equal((await api('POST', '/projects', { name })).status, 201);
  assert.equal((await api('PUT', '/projects/library/overview', { version: 1, layout: 'grid', widgets: [{ id: 'q', type: 'quick-links', grid: { x: 0, y: 0, w: 4, h: 2 } }] })).status, 200);
  const topicsDir = path.join(projects, 'library/design');
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(topicsDir, file)), { recursive: true });
    fs.writeFileSync(path.join(topicsDir, file), content);
  };
  write('D-001-members.md', '# Members\n\nEverybody is in a List<String>.\n\n## Parts\n\n### Before\n\n' + 'Text.\n\n'.repeat(80) + '### Member\n\nA person.\n\n### After\n\n' + 'Text.\n\n'.repeat(80));
  write('D-002-loans.md', loans(external));
  write('opening-hours.md', '# Opening hours\n\nSaturday.\n');
  write('../context/house-rules.md', '# House rules\n\nNo shoes.\n');
  write('../specs/lend.md', '# Lend\n\nOne step.\n');
  write('assets/D-002/list.png', png({ width: 640, height: 400 }));
  write('assets/D-002/dialog.html', '<p>draft</p>');
  write('assets/D-002/drawing.pen', '{}');
  write('D-003-huge.md', `# Huge\n\n${'A long line of text. '.repeat(30000)}\n`); // over what is interpreted
  write('D-004-bare.md', '# Bare title\n');
  await api('POST', '/projects/library/canvas/notes', { text: 'A loose idea', x: 80, y: 60, color: 'blue' });
  await api('POST', '/projects/empty/canvas/notes', { text: 'Rain barrel', x: 80, y: 60, color: 'blue' });
  // A state each: D-001 checked, D-002 changed, D-003 draft, D-004 building.
  await api('GET', '/projects/library/design');
  const task = async topic => (await api('POST', '/projects/library/tasks', { title: `Work on ${topic}`, design: { topic } })).body.task.id;
  for (const topic of ['D-001', 'D-002']) {
    const id = await task(topic);
    const { version } = (await api('POST', `/projects/library/tasks/${id}/claim`, { agent: 'tester' })).body.task.design;
    const done = await api('POST', `/projects/library/tasks/${id}/complete`, { agent: 'tester', design: { result: 'matches', scope: 'topic', version, note: 'Compared.' } });
    assert.equal(done.status, 200, JSON.stringify(done.body));
  }
  await task('D-004');
  fs.appendFileSync(path.join(topicsDir, 'D-002-loans.md'), '\nA later sentence.\n');
  return topicsDir;
}

// The clipboard belongs to whoever runs this test: nothing is written to it.
const fakeClipboard = page => page.evaluateOnNewDocument(() => {
  window.copied = [];
  window.refuseCopy = false;
  const write = async text => { if (window.refuseCopy) throw new Error('refused'); window.copied.push(text); };
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
  document.execCommand = () => false;
});

/** Steps on one browser page. */
function driver(page) {
  const has = (selector, text) => page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)]
    .some(node => node.textContent.includes(wanted)), WAIT, selector, text);
  const click = async (selector, text = '') => {
    await has(selector, text);
    await page.evaluate((target, wanted) => [...document.querySelectorAll(target)].find(node => node.textContent.includes(wanted)).click(), selector, text);
  };
  const texts = selector => page.$$eval(selector, nodes => nodes.map(node => node.textContent.replace(/\s+/g, ' ').trim()));
  return {
    page, has, click, texts,
    gone: selector => page.waitForFunction(target => !document.querySelector(target), WAIT, selector),
    project: async name => {
      await page.waitForSelector(`[data-project="${name}"]`, WAIT);
      await page.evaluate(id => document.querySelector(`[data-project="${id}"]`).click(), name);
      await page.waitForFunction(id => window.appState?.viewedProject === id, WAIT, name);
    },
    tab: id => page.evaluate(name => document.querySelector(`#tabBar .tab[data-tab="${name}"]`).click(), id),
    list: async () => {
      if (await page.$('.design-crumbs')) await click('.design-crumbs button', 'All topics');
      await page.waitForSelector('.design-card', WAIT);
    },
    topic: async id => {
      await page.waitForSelector(`[data-topic="${id}"] button`, WAIT);
      await page.evaluate(name => document.querySelector(`[data-topic="${name}"] button`).click(), id);
      await page.waitForSelector('.design-topic', WAIT);
    },
    // In sight and with the focus: that is where one reads on.
    at: id => page.waitForFunction(wanted => {
      const node = document.activeElement;
      const box = node?.getBoundingClientRect();
      const page = document.querySelector('.design-scroll-inner')?.getBoundingClientRect();
      return node?.dataset.designElement === wanted && box.top >= page.top - 1 && box.top < page.bottom - 20;
    }, WAIT, id),
    noOverflow: async () => assert.deepEqual(await page.evaluate(() => {
      const area = document.querySelector('.design-view').getBoundingClientRect();
      const wide = [...document.querySelectorAll('.design-view *')].filter(node => {
        const box = node.getBoundingClientRect();
        return box.width && !node.closest('.design-plain, pre, table, .cscroll-track, .sr-only') && (box.right > area.right + 1 || box.left < area.left - 4);
      });
      return [document.documentElement.scrollWidth > window.innerWidth, wide.map(node => node.className).slice(0, 5)];
    }), [false, []]),
  };
}

/** Nothing below `selector` may be fainter than 4.5; says what was measured. */
async function readable(page, view, place, selector) {
  const all = await contrasts(page, selector);
  assert.ok(all.length > 0, `${place}: no text`);
  console.log(`    ${view}, ${place}: ${all.length} texts, contrast at least ${all[0][0]}`);
  assert.deepEqual(all.filter(([ratio, , text]) => ratio < 4.5 && text !== 'Plan tasks'), [], place); // the shared accent button
}

/** List and page, wherever they are mounted. */
async function walk(page, view, outside) {
  const d = driver(page);
  await d.project('library');
  await d.tab('ideas');

  await step(`${view}: the tab is called Design and holds Topics and Ideas`, async () => {
    await page.waitForSelector('.design-card', WAIT);
    assert.deepEqual(await d.texts('#tabBar .tab'), ['Overview', 'Design', 'Tasks', 'Files']);
    await d.has('.design-switch', 'Ideas 1');
    assert.equal(await page.$eval('.design-switch [aria-pressed="true"]', node => node.textContent), 'Topics');
  });
  await step(`${view}: the list says goal, state and number of open questions, what needs a look first`, async () => {
    assert.deepEqual(await page.$$eval('.design-card', cards => cards.map(card => card.dataset.topic)), ['D-002', 'D-004', 'D-003', 'D-001']);
    assert.deepEqual(await d.texts('[data-topic="D-002"] > *'), ['Loans Changed since last check'.replace(' C', 'C'), 'Volunteers see at any time which tool is out.', '0 of 1 task: 0 done, 1 in progress, 0 open2 open questionsRead topic']);
    assert.match((await d.texts('[data-topic="D-001"]'))[0], /Checked.*Everybody is in a List<String>\..*No open questions/);
    assert.match((await d.texts('[data-topic="D-004"]'))[0], /^Bare titleBuilding/);
    assert.match((await d.texts('[data-topic="D-003"]'))[0], /No tasks linked.*Not interpreted/);
  });
  await step(`${view}: buttons of later parts are not there yet`, async () => {
    const words = /Show on map/;
    assert.doesNotMatch(await page.$eval('.design-view', node => node.textContent), words);
    await d.topic('D-002');
    assert.doesNotMatch(await page.$eval('.design-view', node => node.textContent), words);
  });
  await step(`${view}: the page has the sections in its order, then the unknown one`, async () => {
    assert.deepEqual(await d.texts('.design-section > h2'),
      ['Why', 'Screens', 'Behavior', 'Parts', 'What goes away', 'Limits', 'Decisions', 'Assumptions', 'Open questions', 'Wishes']);
  });
  await step(`${view}: assumptions are apart from decisions and say what they are`, async () => {
    assert.match((await d.texts('[data-section="Assumptions"]'))[0], /Nobody has decided it yet.*No upper limit/);
    assert.equal((await d.texts('[data-section="Assumptions"] .design-assumptions > li')).length, 1);
    assert.doesNotMatch((await d.texts('[data-section="Decisions"]'))[0], /upper limit/);
  });
  await step(`${view}: a relation is a link and not repeated as text`, async () => {
    const loan = (await d.texts('[data-design-element="loan"]'))[0];
    assert.match(loan, /contains Tool ?belongs to Member in D-001 ?leads to Nothing \(not found\)/);
    assert.doesNotMatch(loan, /contains:|file:|code:/);
  });
  await step(`${view}: version, date and state are named`, async () => {
    assert.match((await d.texts('.design-meta'))[0], /Version 1 checked, version 2 open ?Version 2, \d{1,2} \w{3,4} \d{4} ?D-002/);
  });
  await step(`${view}: notices are listed with their line`, async () => {
    if ((await d.texts('.is-notices button')).length) await d.click('.is-notices button');
    await d.has('.is-notices li', 'Unknown section "Wishes"');
    await d.has('.is-notices li', 'label.png" does not exist');
    assert.match((await d.texts('.is-notices li')).join('|'), /Line \d+ Unknown section/);
  });
  await step(`${view}: text of a topic runs nothing and loads nothing`, async () => {
    await d.has('[data-section="Wishes"]', 'Shown last. <b id="content">raw</b> bad far (external image, not loaded) near (image, not loaded)');
    assert.equal(await page.$('[data-section="Wishes"] b, [data-section="Wishes"] img'), null);
    assert.deepEqual(await page.$$eval('.design-topic a', links => links.map(link => link.getAttribute('href')).filter(href => /^javascript/i.test(href))), []);
    await d.click('[data-section="Wishes"] span', 'bad');
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.deepEqual(outside, []);
  });
  await step(`${view}: a relation, a link in the text and one to another topic go to the place`, async () => {
    await d.click('[data-design-element="loan"] .design-link', 'Tool');
    await d.at('tool');
    await d.click('[data-section="Open questions"] .design-link', 'Loan');
    await d.at('loan');
    await d.click('[data-section="Why"] a', 'the tool');
    await d.at('tool');
    await d.click('[data-section="Why"] a', 'the limits');
    await page.waitForFunction(() => document.activeElement?.dataset.section === 'Limits', WAIT);
    await d.click('[data-section="Why"] a', 'the steps');
    await page.waitForFunction(() => document.activeElement?.textContent === 'Steps', WAIT);
    assert.equal(await page.$('.toast.warn'), null);
    await d.click('[data-section="Why"] a', 'members');
    await d.has('.design-topic h1', 'Members');
    await d.at('member');
  });
  await step(`${view}: an image is shown, and large on request; Escape goes back to it`, async () => {
    await d.list();
    await d.topic('D-002');
    await page.waitForFunction(() => document.querySelector('[data-design-element="counter-list"] img')?.naturalWidth === 640, WAIT);
    await page.focus('[data-design-element="counter-list"] .design-image-open');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[role="dialog"] img')?.naturalWidth === 640, WAIT);
    assert.equal((await d.texts('[role="dialog"] h3'))[0], 'Counter list');
    await d.click('[role="dialog"] button', 'Actual size');
    await page.waitForFunction(() => document.querySelector('[role="dialog"] img').getBoundingClientRect().width === 640, WAIT);
    await page.keyboard.press('Escape');
    await d.gone('[role="dialog"]');
    assert.ok(await page.evaluate(() => document.activeElement.classList.contains('design-image-open')));
  });
  await step(`${view}: a missing image says so`, () => d.has('[data-design-element="label"] [role="status"]', 'label.pngThe referenced image is not there'));
  await step(`${view}: paths of drafts and code are copied, and a refusal is not called a success`, async () => {
    const copy = async (element, name) => {
      await page.evaluate((id, label) => document.querySelector(`[data-design-element="${id}"] [aria-label="Copy path ${label}"]`).click(), element, name);
    };
    await page.evaluate(() => { window.copied.length = 0; });
    await copy('return-dialog', 'design/assets/D-002/dialog.html');
    await d.has('[data-design-element="return-dialog"] button', 'Copied');
    await copy('loan', 'design/assets/D-002/drawing.pen');
    await copy('loan', 'src/loans/');
    await page.waitForFunction(() => window.copied.length === 3, WAIT);
    assert.deepEqual(await page.evaluate(() => window.copied), ['design/assets/D-002/dialog.html', 'design/assets/D-002/drawing.pen', 'src/loans/']);
    await copy('loan', 'specs/old/x.md');
    await copy('loan', '/etc/hosts');
    await page.waitForFunction(() => window.copied.length === 5, WAIT);
    assert.deepEqual(await page.evaluate(() => window.copied.slice(3)), ['specs/old/x.md', '/etc/hosts']);
    assert.match((await d.texts('[data-design-element="loan"] .design-references'))[0], /\/etc\/hosts ?\(outside the project\)/);
    assert.doesNotMatch((await d.texts('[data-design-element="loan"] .design-references'))[0], /x\.md ?\(outside/);
    await page.evaluate(() => { window.refuseCopy = true; });
    await copy('loan', 'POST /loans');
    await d.has('[data-design-element="loan"] .design-path-failed', 'Not copied');
    await page.evaluate(() => { window.refuseCopy = false; });
  });
  await step(`${view}: a project file opens in Files, and the way back leads to the same place`, async () => {
    const before = await page.evaluate(() => {
      const scroll = document.querySelector('.design-scroll-inner');
      scroll.scrollTop = 500;
      return scroll.scrollTop;
    });
    assert.equal(before, 500);
    await page.waitForFunction(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))), WAIT);
    for (const [name, file, text] of [['opening hours', 'design/opening-hours.md', 'Saturday.'], ['house rules', 'context/house-rules.md', 'No shoes.'], ['plan for lending', 'specs/lend.md', 'One step.']]) {
      await d.click('[data-design-element="loan"] .design-link', name);
      await d.has('.md-content', text);
      await d.has('.file-preview-name', file);
      await d.click('.file-back-btn', 'Back to Design');
      await page.waitForFunction(() => document.querySelector('.design-scroll-inner')?.scrollTop === 500, WAIT);
    }
    await d.has('.design-topic h1', 'Loans');
  });
  await step(`${view}: "Open file" opens the topic in Files`, async () => {
    await d.click('.design-crumbs button', 'Open file');
    await d.has('.file-preview-name', 'design/D-002-loans.md');
    await d.tab('ideas');
    await d.has('.design-topic h1', 'Loans');
  });
  await step(`${view}: a text that is not interpreted is shown as it is, with the reason`, async () => {
    await d.list();
    await d.topic('D-003');
    await d.has('.design-plain', 'A long line of text.');
    await d.has('.is-notices', 'not interpreted');
  });
  await step(`${view}: a topic with only a title shows no empty sections as written ones`, async () => {
    await d.list();
    await d.topic('D-004');
    await d.has('.design-sheet', 'Nothing but the title is written yet.');
    assert.equal(await page.$('.design-section:not(.is-not-written)'), null); // see T-543-14
  });
  await step(`${view}: with the keyboard alone from the list to a topic and back`, async () => {
    await d.list();
    await page.waitForFunction(() => document.activeElement?.closest('[data-topic]')?.dataset.topic === 'D-004', WAIT);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.closest('[data-topic]')?.dataset.topic), 'D-003');
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement, '::after').outlineStyle), 'none');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    await page.keyboard.press('Enter');
    await d.has('.design-topic h1', 'Loans');
    await page.waitForFunction(() => document.activeElement?.tagName === 'H1', WAIT);
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest('.design-topic'))), 'the next stop is in the page');
  });
  await step(`${view}: every text stands out from its background`, async () => {
    await d.has('[data-design-element="label"] [role="status"]', 'not there');
    await readable(page, view, 'page');
    await d.click('.design-image-open');
    await page.waitForSelector('[role="dialog"] img', WAIT);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')).opacity === '1', WAIT);
    await readable(page, view, 'image', '[role="dialog"]');
    await page.keyboard.press('Escape');
    await d.gone('[role="dialog"]');
    await d.list();
    await readable(page, view, 'list');
    await d.topic('D-003');
    await d.has('.design-plain', 'A long line');
    await readable(page, view, 'plain text');
    await d.list();
    await d.topic('D-002');
  });
  await step(`${view}: at 375 pixels list and page fit`, async () => {
    await page.setViewport(PHONE);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.design-section')).gridTemplateColumns.split(' ').length === 1, WAIT);
    await d.noOverflow();
    assert.ok(await page.evaluate(() => document.querySelector('.design-side').getBoundingClientRect().top < document.querySelector('.design-sheet').getBoundingClientRect().top), 'notices come before the text');
    await d.list();
    await d.noOverflow();
    await page.waitForFunction(() => [...document.querySelectorAll('#tabBar > *')].every(node => node.getBoundingClientRect().right <= window.innerWidth), WAIT);
    await page.setViewport(WIDE);
  });
  await step(`${view}: at 1200 pixels, the width of the design, what needs a look stands beside list and text, and nothing is squeezed`, async () => {
    const beside = (main, side) => page.evaluate((a, b) => {
      const [left, right] = [a, b].map(selector => document.querySelector(selector).getBoundingClientRect());
      return { beside: right.left >= left.right && Math.abs(right.top - left.top) < 40, widths: [left.width, right.width].map(Math.round) };
    }, main, side);
    // The project list may still be taking its room, over 200 ms.
    await page.waitForFunction(() => document.querySelector('.app').getAnimations().length === 0, WAIT);
    for (const [width, expected] of [[1200, true], [1180, true], [1150, false]]) {
      await page.setViewport({ width, height: 900 });
      await d.list();
      const list = await beside('.design-overview > :not(.design-aside)', '.design-aside');
      await d.noOverflow();
      await d.topic('D-002');
      const topic = await beside('.design-sheet', '.design-side');
      await d.noOverflow();
      assert.deepEqual([list.beside, topic.beside], [expected, expected], `${width} pixels: ${JSON.stringify([list, topic])}`);
      if (expected) assert.ok(list.widths[0] >= 540 && topic.widths[0] >= 540 && list.widths[1] >= 220 && topic.widths[1] >= 220, `${width} pixels: ${JSON.stringify([list, topic])}`);
      await d.list();
    }
    await page.setViewport(WIDE);
  });
  await step(`${view}: where the project list lies over the page, nothing shows through it`, async () => {
    for (const width of [375, 900, 901]) {
      await page.setViewport({ ...PHONE, width });
      const [lies, alpha, same] = await page.evaluate(() => {
        const list = document.querySelector('#sidebar');
        const { position, backgroundColor } = getComputedStyle(list);
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.fillStyle = backgroundColor;
        canvas.fillRect(0, 0, 1, 1);
        return [position === 'fixed', canvas.getImageData(0, 0, 1, 1).data[3], backgroundColor === getComputedStyle(document.body).backgroundColor];
      });
      assert.equal(lies, width <= 900, `${width} pixels`);
      if (lies) assert.deepEqual([alpha, same], [255, true], `${width} pixels: the background of the page, and opaque`);
    }
    await page.setViewport(WIDE);
  });
  await step(`${view}: without topics the area opens the ideas; Topics says how to start one`, async () => {
    await d.project('empty');
    await page.waitForSelector('[data-react-canvas] .note', WAIT);
    assert.equal(await page.$eval('.design-switch [aria-pressed="true"]', node => node.textContent), 'Ideas');
    await d.click('.design-switch button', 'Topics');
    await d.has('.design-empty', 'D-001-name.md');
    await readable(page, view, 'no topics');
    await d.has('.design-empty', 'with that name it goes to design/');
    await d.click('.design-empty button', 'Open Files');
    await d.has('.file-upload-btn', 'Upload .md to context/');
    await d.tab('ideas');
    await d.click('.design-switch button', 'Ideas');
    await page.waitForSelector('[data-react-canvas] .note', WAIT);
  });
  await step(`${view}: an uploaded file with the name of a topic is one, in design/; any other goes to context/`, async () => {
    await d.project(drops.shift());
    await d.tab('files');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-drop-'));
    try {
      for (const [name, where] of [['D-001-loans.md', 'design'], ['D-001.md', 'context'], ['notes.md', 'context']]) {
        const file = path.join(folder, name);
        fs.writeFileSync(file, `# From ${name}\n\nA goal.\n`);
        await (await page.waitForSelector('.file-upload-area input[type="file"]', WAIT)).uploadFile(file);
        await d.has('.toast', `${name} uploaded to ${where}/`);
        await d.has('.file-preview-name', `${where}/${name}`);
        await d.has('.md-content', `From ${name}`);
        await d.has('.file-preview-badge', name === 'D-001-loans.md' ? 'design topic' : 'context');
      }
      // The same name again: it says why, and nothing is replaced.
      await (await page.waitForSelector('.file-upload-area input[type="file"]', WAIT)).uploadFile(path.join(folder, 'D-001-loans.md'));
      await d.has('.toast', 'D-001-loans.md was not uploaded: File already exists');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
    assert.deepEqual((await d.texts('.tree-item .tree-name')).filter(name => /^(?:context|design|D-.*|notes\.md)$/.test(name)), ['context', 'D-001.md', 'notes.md', 'design', 'D-001-loans.md']);
    await d.tab('ideas');
    await d.has('[data-topic="D-001"]', 'From D-001-loans.md');
  });
}

/**
 * T-543-20: where the project list lies over the page it is closed until somebody opens
 * it. `address` is the page, `dashboard` where the answers come from.
 */
async function projectList(browser, view, address, dashboard) {
  const page = await browser.newPage();
  const d = driver(page);
  let shown = null; // `{ data }`: the next snapshots have these projects, and none is chosen
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const { pathname, search } = new URL(request.url());
    const gateway = pathname === '/gateway';
    const asked = gateway ? JSON.parse(request.postData() || '{}').params?.path || '' : pathname + search;
    if (!shown || !asked.startsWith('/api/dashboard/snapshot')) { request.continue().catch(() => {}); return; }
    const { data = [] } = shown;
    const snapshot = await (await fetch(`${dashboard}/api/dashboard/snapshot/v1?agentId=e2e`)).json();
    Object.assign(snapshot, { projects: data, viewedProject: null, activeProject: null, tasks: [] });
    snapshot.sections.projects.data = data;
    snapshot.sections.tasks.data = [];
    const text = JSON.stringify(snapshot);
    request.respond({ status: 200, contentType: 'application/json', body: gateway ? JSON.stringify({ status: 200, headers: { 'content-type': 'application/json' }, body: text }) : text }).catch(() => {});
  });
  // What was seen of the list, frame by frame from the start of the page.
  await page.evaluateOnNewDocument(() => {
    window.frames = { all: 0, list: 0, veil: 0 };
    window.veil = () => { // over the page; in a wide window it is an empty line of nothing
      const { display, position } = getComputedStyle(document.querySelector('.sidebar-backdrop'));
      return display !== 'none' && position === 'fixed';
    };
    const look = () => {
      const list = document.querySelector('#sidebar');
      if (list) {
        window.frames.all += 1;
        if (getComputedStyle(list).visibility === 'visible' && list.getBoundingClientRect().right > 0) window.frames.list += 1;
        if (window.veil()) window.frames.veil += 1;
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const load = async (size) => {
    await page.setViewport(size);
    await page.goto(address, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tabBar .tab.active', WAIT);
    await page.waitForFunction(() => document.querySelector('.sidebar-new') && window.frames.all > 10, WAIT);
  };
  const frames = () => page.evaluate(() => { const seen = window.frames; window.frames = { all: 0, list: 0, veil: 0 }; return seen; });
  // Whether it is there, once nothing moves any more: seen, and what a finger would meet at its place.
  const list = async (open) => {
    await page.waitForFunction((wanted) => {
      const node = document.querySelector('#sidebar');
      if ([node, document.querySelector('.app')].some(part => part.getAnimations().length)) return false;
      const box = node.getBoundingClientRect();
      const seen = getComputedStyle(node).visibility === 'visible' && getComputedStyle(node).opacity === '1' && box.width > 100 && box.left >= 0;
      return seen === wanted && Boolean(document.elementFromPoint(100, 300).closest('#sidebar')) === wanted;
    }, WAIT, open);
  };
  const veil = () => page.evaluate(() => window.veil());
  const button = 'button[title="Toggle sidebar"], button[title="Toggle project list"]';
  try {
    await step(`${view}: in a narrow window the project list is closed from the first frame on; in a wide one it is open`, async () => {
      for (const width of [375, 900]) {
        await load({ ...PHONE, width });
        await list(false);
        const { all, ...seen } = await frames();
        assert.ok(all > 10);
        assert.deepEqual(seen, { list: 0, veil: 0 }, `${width} pixels`);
      }
      await load({ ...WIDE, width: 901 });
      await list(true);
      assert.equal(await veil(), false);
    });
    await step(`${view}: the button opens it, a tap beside it closes it; the open list covers the button, which the keyboard still reaches`, async () => {
      await load(PHONE);
      await list(false);
      await page.click(button);
      await list(true);
      assert.equal(await veil(), true);
      const covered = await page.$eval(button, (node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return Boolean(document.elementFromPoint(x + width / 2, y + height / 2).closest('#sidebar'));
      });
      assert.equal(covered, true, 'so the guide names only the tap beside it');
      await page.focus(button);
      await page.keyboard.press('Enter');
      await list(false);
      await page.click(button);
      await list(true);
      await page.mouse.click(340, 400);
      await list(false);
      assert.equal(await veil(), false);
      await page.click(button);
      await list(true);
      await page.click('[data-project="empty"]');
      await page.waitForFunction(() => window.appState?.viewedProject === 'empty', WAIT);
      await list(true); // as before: it stays until it is closed
      await page.mouse.click(340, 400);
      await list(false);
    });
    await step(`${view}: with the Tab key nobody gets into the closed list, only into the open one`, async () => {
      await load(PHONE);
      const reached = async () => {
        await page.focus(button);
        // Forward to the end of the page and round: the list comes before the tabs or after them.
        const inside = [];
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press('Tab');
          inside.push(await page.evaluate(() => Boolean(document.activeElement.closest('#sidebar'))));
        }
        return inside.includes(true);
      };
      await list(false);
      assert.equal(await reached(), false);
      await page.click(button);
      await list(true);
      assert.equal(await reached(), true);
    });
    await step(`${view}: another width of the window never opens it over the page, and leaves it beside the page as it was`, async () => {
      await load(WIDE);
      for (const open of [true, false]) {
        await list(open);
        await page.setViewport(PHONE);
        await list(false);
        assert.equal(await veil(), false);
        await page.click(button);
        await list(true);
        await page.setViewport(WIDE);
        await list(open);
        assert.equal(await veil(), false);
        await page.setViewport(PHONE);
        await list(false);
        await page.setViewport(WIDE);
        await list(open);
        if (open) await page.click(button);
      }
      await page.click(button);
      await list(true);
    });
    await step(`${view}: without a chosen project, or without any, every view leads to the list`, async () => {
      const { projects } = await (await fetch(`${dashboard}/api/projects`)).json();
      const offer = '.no-project-open';
      for (const data of [projects, []]) {
        shown = { data };
        await load(PHONE);
        await list(false);
        for (const id of ['overview', 'ideas', 'tasks', 'files']) {
          await d.tab(id);
          await page.waitForSelector(`#tabBar .tab.active[data-tab="${id}"]`, WAIT);
          await page.waitForSelector(offer, { ...WAIT, visible: true });
          await page.click(offer);
          await list(true);
          await d.has('#sidebar', data.length ? 'library' : 'No projects');
          await page.mouse.click(340, 400);
          await list(false);
        }
        await page.setViewport(WIDE);
        await list(true);
        assert.equal(await page.$eval(offer, node => getComputedStyle(node).display), 'none', 'the list is there already');
      }
    });
  } finally {
    await page.close();
  }
}

/** Ways into the ideas that existed before, in a project with topics. */
async function olderWays(page) {
  const d = driver(page);
  await step('a new idea from the overview opens the canvas, not the topics', async () => {
    await d.project('library');
    await d.tab('overview');
    await d.click('.ov-link', 'New Idea');
    await page.waitForFunction(() => document.querySelectorAll('[data-react-canvas] .note').length === 2, WAIT);
  });
  await step('a note found by the search is shown on the canvas of its project, also if another one has a note with its id', async () => {
    await d.click('.design-switch button', 'Topics');
    await page.waitForSelector('.design-card', WAIT);
    await d.project('empty');
    await page.waitForSelector('[data-react-canvas] .note', WAIT);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('input[aria-label="Search query"]', WAIT);
    await page.type('input[aria-label="Search query"]', 'loose idea');
    await d.click('[role="option"] button', 'A loose idea');
    await d.has('.canvas-note-highlighted', 'A loose idea');
    assert.equal(await page.evaluate(() => window.appState.viewedProject), 'library');
  });
}

/** What can go wrong. Requests are held or answered here. */
async function troubles(page, topicsDir) {
  const d = driver(page);
  let answer = null; // (request) => handled
  await page.setRequestInterception(true);
  page.on('request', request => { if (!answer?.(request, new URL(request.url()).pathname)) request.continue().catch(() => {}); });
  // Holds the next request that ends like this, and waits until it is there.
  const hold = suffix => {
    let arrived;
    const request = new Promise((resolve, reject) => {
      const timer = setTimeout(reject, WAIT.timeout, new Error(`no request for …${suffix}`));
      arrived = candidate => { clearTimeout(timer); resolve(candidate); };
    });
    request.catch(() => {}); // the step that waits for it says so
    answer = (candidate, url) => url.endsWith(suffix) && (answer = null, arrived(candidate), true);
    return request;
  };
  const json = (request, status, body) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});

  await page.reload({ waitUntil: 'domcontentloaded' });
  await d.project('library');
  await step('a failing list does not keep the ideas away, says so under Topics and can be tried again', async () => {
    answer = (request, url) => url.endsWith('/library/design') && (json(request, 500, { error: 'Something broke' }), true);
    await d.tab('ideas');
    await page.waitForSelector('[data-react-canvas] .note', WAIT);
    await d.click('.design-switch button', 'Topics');
    await d.has('[role="alert"]', 'Something broke');
    await readable(page, 'dashboard', 'failed list');
    const held = hold('/library/design');
    await d.click('[role="alert"] button', 'Try again');
    await page.waitForFunction(() => document.querySelector('[role="alert"] button').disabled, WAIT);
    (await held).continue();
    await page.waitForSelector('.design-card', WAIT);
  });
  await step('a topic that is loading, fails and is there after another try', async () => {
    const held = hold('/design/D-001');
    await page.evaluate(() => document.querySelector('[data-topic="D-001"] button').click());
    await d.has('.design-status', 'Loading D-001');
    json(await held, 500, { error: 'Not today' });
    await d.has('[role="alert"]', 'Not today');
    await d.click('[role="alert"] button', 'Try again');
    await d.has('.design-topic h1', 'Members');
  });
  await step('an image that is still being checked says so, until a later answer knows more', async () => {
    const at = '/design/D-002';
    const real = await page.evaluate(async url => (await fetch(url)).json(), `/api/projects/library${at}`);
    let asked = 0;
    answer = (request, url) => {
      if (!url.endsWith(at)) return false;
      asked += 1;
      json(request, 200, asked === 1 ? { ...real, images: real.images.map(image => ({ ...image, size: null, replaced: null })) } : real);
      return true;
    };
    await d.list();
    await d.topic('D-002');
    await d.has('[data-design-element="counter-list"]', 'still checking this image');
    await page.waitForFunction(() => !document.querySelector('[data-design-element="counter-list"]').textContent.includes('still checking'), WAIT);
    assert.ok(asked >= 2);
    answer = null;
  });
  await step('a replaced image is marked at the image', async () => {
    fs.writeFileSync(path.join(topicsDir, 'assets/D-002/list.png'), png({ width: 320, height: 200 }));
    await d.list();
    await d.topic('D-002');
    await d.has('[data-design-element="counter-list"]', 'Replaced outside FlowBoard');
  });
  await step('a topic whose file is gone: the page says so and shows the stored version', async () => {
    await d.list();
    fs.rmSync(path.join(topicsDir, 'D-004-bare.md'));
    await page.evaluate(() => document.querySelector('[data-topic="D-004"] button').click());
    await d.has('[role="alert"]', 'Its file was deleted or renamed');
    await d.click('[role="alert"] button', 'Show version 1');
    await d.has('.design-topic h1', 'Bare title');
    await d.has('.is-notices', 'is gone; this is a stored version');
    assert.deepEqual(await d.texts('.design-crumbs button'), ['All topics']);
  });
  await step('a link to a part that was added since the topic was last open goes there', async () => {
    fs.appendFileSync(path.join(topicsDir, 'D-001-members.md'), '\n### Added later\n\nNew.\n');
    fs.appendFileSync(path.join(topicsDir, 'D-002-loans.md'), '\nSee [the new part](D-001#added-later).\n');
    await d.list();
    await d.topic('D-002');
    await d.click('.design-topic a', 'the new part');
    await d.at('added-later');
  });
  await step('HTML in a text is shown as the text it is, a footnote leads to its place', async () => {
    fs.writeFileSync(path.join(topicsDir, 'D-005-odd.md'), ['# Odd <Box>', '', 'Goal with `code`, <Button> and Map<K>.', '', '## Behavior', '',
      '- Returns List<String> to **<b>callers</b>**[^1].', '', '<details>', '<summary>More</summary>', 'Hidden before.', '</details>', '',
      '<script>window.hacked = 1</script>', '', '[^1]: The note.', '', '## Parts', '', '### Set<T>', '', '<!-- a remark -->', ''].join('\n'));
    await d.list();
    await d.has('[data-topic="D-005"]', 'Goal with code, <Button> and Map<K>.');
    await d.topic('D-005');
    await d.has('.design-goal', 'Goal with code, <Button> and Map<K>.');
    const text = (await d.texts('.design-sheet'))[0];
    for (const part of ['Returns List<String> to <b>callers</b>', '<details> <summary>More</summary> Hidden before. </details>', '<script>window.hacked = 1</script>', 'Set<T>', '<!-- a remark -->']) assert.ok(text.includes(part), part);
    assert.equal(await page.$('.design-topic :is(details, script, b)'), null);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    await page.evaluate(() => { window.opened = 0; window.open = () => { window.opened += 1; }; document.querySelectorAll('.toast').forEach(node => node.remove()); });
    const pages = (await page.browser().pages()).length;
    await d.click('[data-section="Behavior"] sup a', '1');
    await d.click('[data-section="Behavior"] a[data-footnote-backref]');
    assert.equal(await page.$('.toast'), null);
    assert.equal((await page.browser().pages()).length, pages, 'no new tab');
  });
  await step('a text nested too deeply is shown as it is written, and everything around it stays', async () => {
    fs.writeFileSync(path.join(topicsDir, 'D-006-deep.md'), `# Deep\n\nA goal.\n\n## Why\n\n${'>'.repeat(3000)} at the bottom\n\n## Limits\n\n- Still here.\n`);
    await d.list();
    await d.topic('D-006');
    await d.has('[data-section="Why"] .md-raw', 'at the bottom');
    await d.has('[data-section="Limits"] li', 'Still here.');
    await d.click('.design-crumbs button', 'Open file');
    await d.has('.file-preview .md-raw', 'Still here.');
    await d.click('.tree-item', 'D-001-members.md');
    await d.has('.file-preview .md-content h1', 'Members');
    await d.tab('ideas');
    await page.waitForSelector('.design-topic', WAIT);
    for (const name of ['D-005-odd.md', 'D-006-deep.md']) fs.rmSync(path.join(topicsDir, name));
  });
  await step('a note of another project is looked for only once that project is there', async () => {
    await d.project('empty');
    await d.tab('ideas');
    await page.waitForSelector('.design-view', WAIT);
    if (!await page.$('[data-react-canvas]')) await d.click('.design-switch button', 'Ideas');
    await page.waitForSelector('[data-react-canvas] .note', WAIT);
    await page.evaluate(() => {
      window.lit = [];
      new MutationObserver(changes => changes.forEach(({ target }) => {
        if (target.classList?.contains('canvas-note-highlighted')) window.lit.push(target.textContent);
      })).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('input[aria-label="Search query"]', WAIT);
    await page.type('input[aria-label="Search query"]', 'loose idea');
    await d.has('[role="option"] button', 'A loose idea');
    const held = hold('/library/tasks');
    await d.click('[role="option"] button', 'A loose idea');
    const request = await held;
    // Time enough for the canvas that is still there to act, if it was asked to.
    await page.evaluate(async () => { for (let i = 0; i < 40; i++) await new Promise(requestAnimationFrame); });
    assert.deepEqual(await page.evaluate(() => window.lit), []);
    request.continue();
    await d.has('.canvas-note-highlighted', 'A loose idea');
    assert.ok((await page.evaluate(() => window.lit)).every(text => text.includes('A loose idea')));
    await d.click('.design-switch button', 'Topics');
  });
  await step('a file that is gone is named when a link leads to it', async () => {
    await d.list();
    fs.rmSync(path.join(topicsDir, 'opening-hours.md'));
    await d.topic('D-002');
    await d.click('[data-design-element="loan"] .design-link', 'opening hours');
    await d.has('.toast', 'design/opening-hours.md is not there any more');
  });
  await step('something else in the place of design/ is named, and topics in Design/ do not just disappear (T-543-21)', async () => {
    const root = path.dirname(path.dirname(topicsDir));
    fs.mkdirSync(path.join(root, 'other-case/Design'));
    fs.writeFileSync(path.join(root, 'other-case/Design/D-001-loans.md'), '# Loans\n');
    fs.writeFileSync(path.join(root, 'a-file/design'), 'x');
    const same = fs.existsSync(path.join(root, 'other-case/design'));
    await d.project('other-case');
    await d.tab('ideas');
    if (same) {
      // Without being asked for: the list opens, although it has no topic.
      await d.has('.design-view', '1 topic cannot be shown');
      await d.has('.design-view', 'The folder Design/ of this project has to be called design/');
      assert.equal(await page.$('.design-empty'), null);
    } else console.log('  skip - Design/ and design/ are two folders on this volume');
    await d.project('a-file');
    await d.click('.design-switch button', 'Topics');
    await d.has('.design-view', '"design" is a file in this project');
    await d.tab('files');
    const file = path.join(root, '..', 'D-007-x.md');
    fs.writeFileSync(file, '# X\n');
    await (await page.waitForSelector('.file-upload-area input[type="file"]', WAIT)).uploadFile(file);
    await d.has('.toast', 'D-007-x.md was not uploaded: "design" is a file in this project');
    await d.project('library');
    await d.tab('ideas');
    await page.waitForSelector('.design-card, .design-topic', WAIT);
  });
  await step('many topics, one with very many and very long entries', async () => {
    for (let i = 10; i < 70; i++) fs.writeFileSync(path.join(topicsDir, `D-0${i}-t.md`), `# Topic ${i}\n\nGoal ${i}.\n`);
    fs.writeFileSync(path.join(topicsDir, 'D-070-many.md'), `# Many\n\n${'Long goal. '.repeat(400)}\n\n## Why\n\n${'word '.repeat(30000)}\n\n## Parts\n\n${
      Array.from({ length: 400 }, (_, i) => `### Part ${i}\n\nText.\n\n- next: [Last](#part-399)\n`).join('\n')}`);
    await d.tab('ideas');
    await d.list();
    await page.waitForFunction(() => document.querySelectorAll('.design-card').length === 64, WAIT);
    await d.noOverflow();
    await d.topic('D-070');
    assert.equal(await page.$('.design-goal.is-headline'), null, 'a long goal is no headline');
    await d.has('[data-section="Why"]', 'shown as it is written');
    assert.equal((await page.$$('.design-element')).length, 100);
    await d.has('[data-section="Parts"] button', 'Show 300 more entries');
    await d.click('[data-design-element="part-3"] .design-link', 'Last');
    await d.at('part-399');
    await d.noOverflow();
  });
}

async function main() {
  // The server puts a backup of the projects beside their directory.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-area-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  const outside = [];
  const elsewhere = await listen((req, res) => { outside.push(req.url); res.writeHead(404); res.end(); });
  try {
    const result = await withDashboard(async ({ api, page, base }) => {
      const topicsDir = await seed(api, projects, `http://127.0.0.1:${elsewhere.address().port}/tracker.png`);
      await fakeClipboard(page);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${base}/?agentId=e2e`, { waitUntil: 'networkidle2' });
      await walk(page, 'dashboard', outside);
      await projectList(page.browser(), 'dashboard', `${base}/?agentId=e2e`, base);

      const dir = bundleDir();
      if (dir) {
        const host = await pageHost(dir, base);
        try {
          for (const theme of ['dark', 'light']) {
            const native = await page.browser().newPage();
            native.on('pageerror', error => errors.push(`${theme}: ${error.message}`));
            await native.setViewport(WIDE);
            await fakeClipboard(native);
            await native.goto(`http://127.0.0.1:${host.address().port}/?agentId=e2e&theme=${theme}`, { waitUntil: 'networkidle2' });
            await walk(native, `Control UI page, ${theme}`, outside);
            await native.close();
          }
          await projectList(page.browser(), 'Control UI page', `http://127.0.0.1:${host.address().port}/?agentId=e2e`, base);
        } finally {
          await close(host);
        }
      } else console.log('  skip - Control UI page: not built (npm run build:plugin)');

      await page.bringToFront();
      await olderWays(page);
      await troubles(page, topicsDir);
      r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    await close(elsewhere);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), error => {
  console.error(error);
  process.exit(1);
});
