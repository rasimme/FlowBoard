'use strict';

/**
 * T-543-24 (ADR-0052): what somebody sees of an HTML prototype of a topic, in the
 * dashboard itself and as the page inside OpenClaw, on a wide and on a narrow window.
 * Where the browser proves that it isolates it, the prototype can be used. Where it does
 * not, nothing of the HTML is loaded, and the preview image says where it can be used.
 * That a hostile one gets nowhere is in test-design-prototype-isolation-e2e.js.
 *
 * Needs `npx vite build` and `npm run build:plugin`.
 *
 * Run: node test-design-prototypes-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { reporter, withDashboard } = require('./test-support/browser-harness.js');
const { startFront } = require('./test-support/front-proxy.js');
const { png } = require('./test-support/images.js');
const { CONTROL_UI_HEADERS, bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { provesIsolation } = require('./test-support/prototype-browser.js');

process.exitCode = 1; // until the end is reached

const r = reporter('HTML prototypes of design topics (T-543-24)');
const WAIT = { timeout: 15000 };
const FRAME = '.design-prototype-paper iframe';
const MB = 1024 * 1024;

const PROTOTYPE = `<!doctype html><html lang="en"><head><title>Loans</title><style>body{font:16px sans-serif}section{display:none}section:target{display:block}</style></head>
<body><h1>Loans</h1><button id="more">0</button><a id="next" href="#second">Next</a><a id="out" href="https://example.invalid/">Elsewhere</a><section id="second">Second screen</section>
<script>top.postMessage({ran:true},'*');let n=0;more.onclick=()=>{more.textContent=++n}</script></body></html>`;

const TOPIC = `# Loans

## Screens

### List

- file: [list.html](assets/D-001/list.html)
- file: [list.png](assets/D-001/list.png)
- file: [detail.png](assets/D-001/detail.png)

### No image

- file: [plain.html](assets/D-001/plain.html)

### Too large

- file: [large.html](assets/D-001/large.html)
- file: [large.png](assets/D-001/large.png)

### Gone

- file: [gone.html](assets/D-001/gone.html)
`;

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const card = (page, id, selector) => page.$(`[data-design-element="${id}"] ${selector}`);
const textOf = (page, selector) => page.$eval(selector, node => node.textContent);
const inside = page => page.frames().find(frame => /\/prototype-frame$/.test(frame.parentFrame()?.url() || ''));
// A real click, where the element is on the screen: Puppeteer does not reckon with the scale.
async function tap(page, selector) {
  const frame = await (await page.$(FRAME)).boundingBox();
  const at = await inside(page).$eval(selector, (node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x: (x + width / 2) / innerWidth, y: (y + height / 2) / innerWidth };
  });
  await page.mouse.click(frame.x + at.x * frame.width, frame.y + at.y * frame.width);
}
const running = page => page.waitForSelector(`${FRAME}:not(.is-waiting)`, WAIT);
// If the words do not come, the failure tells what was there instead (T-543-31).
const says = (page, selector, text) => page.waitForFunction((where, what) => document.querySelector(where)?.textContent.includes(what), WAIT, selector, text).catch(async (error) => {
  const seen = await page.evaluate(() => ({
    dialog: document.querySelector('[data-modal]')?.innerText.slice(0, 300) ?? null,
    frame: document.querySelector('[data-modal] iframe')?.className ?? null,
    images: [...document.querySelectorAll('.design-image-open img')].map(({ naturalHeight }) => naturalHeight),
    focus: document.activeElement?.outerHTML.slice(0, 120),
  }));
  throw new Error(`${error.message}: "${text}" is not in ${selector}, but there is ${JSON.stringify(seen)}`);
});
const closeDialog = async (page) => {
  await (await page.$$('[data-modal] button')).at(-1).click();
  await page.waitForFunction(() => !document.querySelector('[data-modal]'), WAIT);
};
const openTopic = async (page, address) => {
  await page.goto('about:blank');
  await page.goto(address, { waitUntil: 'load' });
  // Until the image has its height, the button below it moves away from a click.
  await page.waitForFunction(() => document.querySelector('[data-design-element="list"] .design-image-open img')?.naturalHeight > 0, WAIT);
};
const fits = (page, selector) => page.$eval(selector, (node) => {
  const { left, right, top, bottom, width } = node.getBoundingClientRect();
  return width > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
});

/** Whether a page keeps something from being dropped on it now. */
const refuses = page => page.evaluate(() => ['dragover', 'drop'].map(type => !document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true }))).join());

/** @param {{ requests: string[], strip: string|null, slow: number }} front what stands before FlowBoard, see main */
async function walk(page, view, address, front) {
  await page.evaluateOnNewDocument(() => { addEventListener('message', ({ data }) => { if (data?.ran) window.ran = true; }); });
  const loaded = () => front.requests.filter(url => url.includes('/prototypes?')).length;

  for (const width of [1280, 390]) {
    const at = `${view}, ${width}px`;
    await page.setViewport({ width, height: 844 });
    front.strip = null;
    front.requests.length = 0;
    await openTopic(page, address);

    await step(`${at}: the preview image stands for the prototype, which is marked as one and not loaded`, async () => {
      assert.match(await (await card(page, 'list', '.is-prototype')).evaluate(node => node.textContent), /Prototype.*Open prototype.*Show image/);
      assert.equal(await page.$$eval('[data-design-element="list"] .design-image', nodes => nodes.length), 2, 'the preview is not shown twice');
      assert.equal(loaded(), 0);
      assert.equal(await page.$('iframe'), null);
    });
    await step(`${at}: selecting the image opens the prototype large, and it can be used`, async () => {
      await (await card(page, 'list', '.is-prototype .design-image-open')).click();
      await running(page);
      const frame = inside(page);
      await frame.waitForSelector('#more', WAIT);
      const box = await (await page.$(FRAME)).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
      await tap(page, '#more');
      await tap(page, '#more');
      assert.equal(await frame.$eval('#more', node => node.textContent), '2');
      await tap(page, '#next');
      await frame.waitForFunction(() => getComputedStyle(document.getElementById('second')).display === 'block', WAIT);
      await tap(page, '#out');
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(await frame.$eval('#more', node => node.textContent), '2', 'a link that leads away leaves the prototype as it is');
      assert.equal(loaded(), 1);
      assert.deepEqual(await page.$eval(FRAME, node => [node.getAttribute('sandbox'), node.getAttribute('allow')]), ['allow-scripts', '']);
    });
    await step(`${at}: it has the width of a phone or of a computer, without starting again`, async () => {
      const frame = inside(page);
      const wide = async (label) => {
        await page.evaluate(name => [...document.querySelectorAll('[data-modal] .design-switch-option')].find(node => node.textContent === name).click(), label);
        await page.waitForFunction(name => document.querySelector('[data-modal] .is-active').textContent === name, WAIT, label);
        await new Promise(resolve => setTimeout(resolve, 200));
        const box = await (await page.$(FRAME)).boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `${label}: ${JSON.stringify(box)}`);
        return frame.evaluate(() => innerWidth);
      };
      assert.equal(await page.$eval('[data-modal] .is-active', node => node.textContent), width === 390 ? 'Phone' : 'Desktop');
      assert.equal(await wide('Phone'), 390);
      assert.ok(await wide('Desktop') >= 1280);
      assert.equal(await frame.$eval('#more', node => node.textContent), '2', 'it did not start again');
    });
    await step(`${at}: it is named a prototype, and the close buttons stay outside of it and work while it has the focus`, async () => {
      const text = await textOf(page, '[data-modal]');
      assert.match(text, /Prototype.*not FlowBoard itself.*Click normally.*enter nothing confidential, such as a password/);
      assert.match(text, /If it stops responding, reload the page/);
      const frame = await page.$eval(FRAME, node => { const { top, bottom } = node.parentElement.getBoundingClientRect(); return { top, bottom }; });
      const buttons = await page.$$eval('[data-modal] button', nodes => nodes.filter(node => /Close/.test(node.textContent + node.getAttribute('aria-label')))
        .map(node => { const { top, bottom } = node.getBoundingClientRect(); return { top, bottom }; }));
      assert.equal(buttons.length, 2);
      for (const { top, bottom } of buttons) assert.ok((bottom <= frame.top || top >= frame.bottom) && top >= 0 && bottom <= 844, JSON.stringify({ buttons, frame }));
      await tap(page, '#more');
      assert.equal(await page.evaluate(() => document.activeElement.tagName), 'IFRAME');
      await closeDialog(page);
      assert.equal(await page.$('iframe'), null);
    });
    await step(`${at}: Escape closes it as long as the prototype has not taken the focus`, async () => {
      await (await card(page, 'list', '.design-prototype-line button')).click();
      await running(page);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('[data-modal]'), WAIT);
    });
    await step(`${at}: the image itself can still be seen large`, async () => {
      await (await card(page, 'list', '.design-prototype-line .is-quiet')).click();
      await page.waitForFunction(() => document.querySelector('[data-modal] .design-image-large img')?.naturalWidth === 120, WAIT);
      await closeDialog(page);
    });
    await step(`${at}: without a preview image that is said, and the prototype opens all the same`, async () => {
      assert.match(await (await card(page, 'no-image', '.design-image-frame')).evaluate(node => node.textContent), /no preview image yet/);
      await (await card(page, 'no-image', '.design-prototype-line button')).click();
      await running(page);
      await closeDialog(page);
    });
    await step(`${at}: one over the limit says what to do instead, and does not open`, async () => {
      const text = await (await card(page, 'too-large', '.is-prototype')).evaluate(node => node.textContent);
      assert.match(text, /The file has 5\.5 MB\. Prototypes can have up to 5 MB\. Link the original instead and add images of its most important screens/);
      assert.doesNotMatch(text, /Open prototype/);
      await page.waitForSelector('[data-design-element="too-large"] .design-image-open', WAIT);
      await (await card(page, 'too-large', '.design-image-open')).click();
      await page.waitForSelector('[data-modal] .design-image-large img', WAIT);
      assert.equal(await page.$('iframe'), null);
      await closeDialog(page);
      assert.match(await (await card(page, 'gone', '.is-prototype')).evaluate(node => node.textContent), /The file is not there/);
    });

    for (const [how, strip, reason] of [['does not know the allowlist', 'drop', 'no-report'], ['only reports what it would block', 'report', 'not-enforced'], ['is given a list that is not empty', 'some', 'not-enforced']]) {
      await step(`${at}: a browser that ${how} loads no HTML and runs nothing: the preview image says where it works`, async () => {
        front.strip = strip;
        await openTopic(page, address);
        front.requests.length = 0;
        await (await card(page, 'list', '.is-prototype .design-image-open')).click();
        await says(page, '[data-modal] .design-prototype-notice', 'in a current Microsoft Edge, Chrome or Opera');
        assert.match(await textOf(page, '[data-modal] .design-prototype-notice'), new RegExp(`\\(${reason}, \\w+ \\d+\\)$`));
        await page.waitForFunction(() => document.querySelector('[data-modal] .design-image-large img')?.naturalWidth === 120, WAIT);
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.equal(loaded(), 0, 'the HTML was asked for');
        assert.equal(await page.$('iframe'), null);
        assert.equal(await page.evaluate(() => window.ran), undefined, 'a script ran');
        assert.ok(await fits(page, '[data-modal]'), 'the dialog leaves the window');
        // Nothing runs that something could be dragged out of (T-543-26).
        assert.equal(await refuses(page), 'false,false', 'with the preview image open');
        await closeDialog(page);
        assert.equal(await refuses(page), 'false,false', 'and closed');
        await (await card(page, 'no-image', '.design-prototype-line button')).click();
        await says(page, '[data-modal]', 'no preview image yet');
        await says(page, '[data-modal]', 'in a current Microsoft Edge, Chrome or Opera');
        await closeDialog(page);
      });
    }
  }

  await step(`${view}: if the page for prototypes does not answer, that is said, with what helps`, async () => {
    front.strip = 'break';
    await openTopic(page, address);
    front.requests.length = 0;
    await (await card(page, 'list', '.design-prototype-line button')).click();
    await says(page, '[data-modal] .design-prototype-notice', 'Reload the page and open it again');
    assert.match(await textOf(page, '[data-modal] .design-prototype-notice'), /\(no-answer, \w+ \d+\)$/);
    assert.equal(loaded(), 0);
    await closeDialog(page);
  });
  await step(`${view}: the HTML may take longer than any other request`, async () => {
    front.strip = null;
    front.slow = 11000;
    await openTopic(page, address);
    await (await card(page, 'list', '.design-prototype-line button')).click();
    await page.waitForSelector(`${FRAME}:not(.is-waiting)`, { timeout: 20000 });
    await inside(page).waitForSelector('#more', WAIT);
    front.slow = 0;
    await closeDialog(page);
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-prototypes-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  const open = [];
  let result;
  try {
    result = await withDashboard(async ({ api, base, page }) => {
      const must = async (...request) => { const answer = await api(...request); assert.ok(answer.status < 300, JSON.stringify(answer.body)); return answer.body; };
      await must('POST', '/projects', { name: 'shots' });
      await must('POST', '/projects/shots/design', { title: 'Loans', content: TOPIC });
      const upload = (kind, filename, bytes) => must('POST', `/projects/shots/design/D-001/${kind}`, { filename, contentBase64: Buffer.from(bytes).toString('base64') });
      for (const name of ['list.png', 'detail.png', 'large.png']) await upload('assets', name, png({ width: 120, height: 80 }));
      for (const name of ['list.html', 'plain.html']) await upload('prototypes', name, PROTOTYPE);
      fs.writeFileSync(path.join(projects, 'shots/design/assets/D-001/large.html'), Buffer.alloc(5.5 * MB, '<p>'));

      const change = front => async (headers, url) => {
        if (/\/prototype-frame$/.test(url) && front.strip) {
          if (front.strip === 'break') headers['content-security-policy'] = "default-src 'none'";
          if (front.strip === 'report') headers['connection-allowlist-report-only'] = headers['connection-allowlist'];
          if (front.strip === 'some') headers['connection-allowlist'] = '("https://example.invalid/*")';
          else delete headers['connection-allowlist'];
        }
        if (url.includes('/prototypes?') && front.slow) await new Promise(resolve => setTimeout(resolve, front.slow));
      };
      const start = async (target) => {
        const settings = { strip: null, slow: 0 };
        const front = Object.assign(await startFront(target, change(settings)), {});
        open.push(front);
        for (const name of Object.keys(settings)) Object.defineProperty(front, name, { get: () => settings[name], set: value => { settings[name] = value; } });
        return front;
      };
      const front = await start(base);
      if (!await provesIsolation(r, page, front.url)) return;

      await step('dashboard: the page for prototypes says what it is if somebody opens it, and has no origin', async () => {
        await page.goto(`${front.url}/prototype-frame`);
        assert.equal(await textOf(page, 'body').then(text => text.replace(/\(\(\) =>[\s\S]*/, '').trim()), 'This page only works inside FlowBoard.');
        assert.equal(await page.evaluate(() => self.origin), 'null');
      });
      await step('dashboard: the address of the HTML gives data and runs nothing', async () => {
        const answer = await page.goto(`${front.url}/api/projects/shots/design/D-001/prototypes?path=assets%2FD-001%2Flist.html`);
        assert.match(answer.headers()['content-type'], /^application\/json/);
        assert.equal(answer.headers()['x-content-type-options'], 'nosniff');
        assert.equal(await page.$('#more'), null);
      });
      await step('dashboard: the page for prototypes takes HTML only from the window around it, and once', async () => {
        await page.goto(`${front.url}/api/health`);
        await page.evaluate(() => new Promise((resolve) => {
          addEventListener('message', ({ data }) => { if (data?.state === 'ready') resolve(); if (data?.state === 'shown') window.shown = true; });
          document.documentElement.append(Object.assign(document.createElement('iframe'), { name: 'other' }));
          const frame = document.createElement('iframe');
          frame.name = 'prototypes';
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.src = '/prototype-frame';
          document.documentElement.append(frame);
        }));
        const [other, own] = ['other', 'prototypes'].map(name => page.mainFrame().childFrames().find(frame => frame.name() === name));
        const send = (from, html) => from.evaluate((text) => { (window.name === 'prototypes' ? window : top.frames.prototypes).postMessage({ type: 'flowboard:prototype', html: text }, '*'); }, html);
        await send(other, '<p>from another frame');
        await send(own, '<p>from the page itself');
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.equal(own.childFrames().length, 0, 'it took HTML from somebody else');
        await send(page, '<p>from the window around it');
        await page.waitForFunction(() => window.shown, WAIT);
        await send(page, '<p>a second one');
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.deepEqual(await Promise.all(own.childFrames().map(frame => frame.$eval('p', node => node.textContent))), ['from the window around it']);
      });
      await walk(page, 'dashboard', `${front.url}/?project=shots&topic=D-001`, front);

      const dir = bundleDir(r);
      if (!dir) return;
      const behind = await start(base);
      const host = await pageHost(dir, behind.url, { headers: CONTROL_UI_HEADERS });
      open.push({ close: () => close(host) });
      const before = await start(`http://127.0.0.1:${host.address().port}`);
      const both = {
        requests: behind.requests, get strip() { return before.strip; }, set strip(value) { before.strip = value; },
        get slow() { return behind.slow; }, set slow(value) { behind.slow = value; },
      };
      const native = await page.browser().newPage();
      const errors = [];
      native.on('pageerror', error => errors.push(error.message));
      await walk(native, 'inside OpenClaw', `${before.url}/?p.project=shots&p.topic=D-001`, both);
      r.ok(errors.length === 0, `inside OpenClaw: no errors in the page ${errors.join(' | ')}`);
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
  } finally {
    for (const item of open.reverse()) await item.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (result.skipped) r.skip(result.reason);
}

main().then(() => r.done(), error => {
  console.error(error);
  process.exit(1);
});
