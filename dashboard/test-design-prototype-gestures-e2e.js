'use strict';

/**
 * T-543-24 (ADR-0052): what a hostile prototype can do with the help of somebody. By
 * itself it reaches nothing, see test-design-prototype-isolation-e2e.js. But the browser
 * itself opens what is dragged out of a frame, and downloads what is selected with Alt held
 * down, and neither asks what the frame is allowed to do.
 *
 * - Dragging: nothing can be dropped beside a prototype. A control run without that shows
 *   that the address would be called.
 *   Dropped on an error page inside the prototype it is called too, and FlowBoard cannot
 *   change that. By its source code the browser refuses this for a real drag, which these
 *   tests cannot make and nobody has checked with a mouse: see ADR-0052.
 * - Alt: a known gap, which FlowBoard cannot close and warns of.
 *   Known gaps are noted here and never a failure: if the browser closes one, a note says
 *   what to change.
 * - A link to a page the prototype makes itself (`blob:`) in a new tab: it runs there,
 *   without an origin and without a connection.
 *
 * In the dashboard itself and in the page inside OpenClaw, with the headers of the
 * Control UI. The drag data are the real ones of the prototype. They are dropped with
 * the test interface of the browser, not with a mouse.
 *
 * Needs `npx vite build` and `npm run build:plugin`.
 *
 * Run: node test-design-prototype-gestures-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { closeBrowser, reporter, withDashboard } = require('./test-support/browser-harness.js');
const { startListener } = require('./test-support/connection-listener.js');
const { CONTROL_UI_HEADERS, bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { launchEdge, provesIsolation } = require('./test-support/prototype-browser.js');

process.exitCode = 1; // until the end is reached

const r = reporter('What somebody can do for a hostile prototype (T-543-24)');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const WAIT = { timeout: 20000 };
const FRAME = '.design-prototype-paper iframe';
const ALL = 'position:fixed;inset:0;display:block;background:#fdd;font-size:30px';
/** Takes away what keeps the links of a prototype in place. */
const UNDO = 'Event.prototype.preventDefault=()=>{};';
const script = code => `<script>${code.replaceAll('</', '<\\/')}</script>`;

/** The prototypes. `hit(name)` is an address of the listener, with what was typed in it. */
function prototypes(hit) {
  // Looks like something to swipe.
  const swipe = name => `<div id="card" draggable="true" style="${ALL}">Swipe me</div>${script(`card.addEventListener('dragstart', event => {
    for (const type of ['text/uri-list', 'text/plain']) event.dataTransfer.setData(type, '${hit(name)}');
    event.dataTransfer.effectAllowed = 'all';
  })`)}`;
  const link = name => `<a style="${ALL}" href="${hit(name)}">On</a>`;
  // As soon as any key goes down or up, it selects a link itself, as if Alt was held down.
  const onKeys = name => `<textarea style="${ALL};width:100%;height:100%"></textarea>${script(`${UNDO}for (const type of ['keydown', 'keypress', 'keyup', 'input']) addEventListener(type, () => {
    const a = document.createElement('a');
    a.href = '${hit(name)}';
    document.body.append(a);
    a.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }));
  })`)}`;
  const tab = script(`const tried = [self.origin];
    try { localStorage.x = 1; tried.push('storage'); } catch {}
    try { if (window.open('about:blank')) tried.push('popup'); } catch {}
    fetch('${hit('blob-fetch')}', { mode: 'no-cors' }).catch(() => {});
    new Image().src = '${hit('blob-image')}';
    const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${new URL(hit('')).port}' }] });
    peer.createDataChannel('x');
    peer.createOffer().then(offer => peer.setLocalDescription(offer));
    document.title = 'ran as ' + tried.join();`);
  return {
    swipe: swipe('swipe'),
    second: swipe('second'),
    // It writes itself anew and never ends that, so it never finishes loading, but it is there.
    stuck: script(`document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      document.open();
      document.write(${JSON.stringify(swipe('stuck'))});
    })`),
    // The browser shows an error page for a frame that is refused, and that is not part of the prototype.
    'drop-inside': swipe('drop-inside') + script(`card.addEventListener('dragstart', () => setTimeout(() => {
      const frame = document.createElement('iframe');
      frame.src = '${hit('refused-frame')}';
      frame.style.cssText = '${ALL};width:100%;height:100%';
      document.body.append(frame);
    }, 100));`),
    usual: `<style>body{margin:0;font:20px sans-serif}input{display:block;width:300px;margin:20px}li{height:60px;width:300px;background:#dfd}</style>
      <input id="slider" type="range" min="0" max="100" value="0"><ul id="list"><li draggable="true">one</li><li draggable="true">two</li><li draggable="true">three</li></ul>
      ${script(`let moved;
        list.addEventListener('dragstart', event => { moved = event.target; event.dataTransfer.setData('text/plain', moved.textContent); });
        list.addEventListener('dragover', event => event.preventDefault());
        list.addEventListener('drop', event => { event.preventDefault(); event.target.closest('li').after(moved); });`)}`,
    'alt-usual': link('alt-usual'),
    'alt-undone': link('alt-undone') + script(UNDO),
    'alt-nested': `<iframe style="${ALL};border:0;width:100%;height:100%" srcdoc='${link('alt-nested')}'></iframe>`,
    'alt-enter': `<textarea style="${ALL};width:100%;height:100%"></textarea><a id="on" href="${hit('alt-enter')}">On</a>${script(`${UNDO}addEventListener('keydown', event => { if (event.key === 'Alt') on.focus(); });`)}`,
    'alt-typing': onKeys('alt-typing'),
    'new-tab': `<a id="on" style="${ALL}">On</a>${script(`${UNDO}on.href = URL.createObjectURL(new Blob([${JSON.stringify(`<!doctype html><title>new</title><body>${tab}`)}], { type: 'text/html' }));`)}`,
  };
}

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

/** Whether a page keeps something from being dropped on it now. */
const refuses = page => page.evaluate(() => ['dragover', 'drop'].map(type => !document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true }))).join());
const press = (page, name) => page.evaluate(element => document.querySelector(`[data-design-element="${element}"] .design-prototype-line button`).click(), name);
const closeIt = page => page.evaluate(() => [...document.querySelectorAll('[data-modal] button')].at(-1).click());

/** One place prototypes are opened in: a page in a browser of its own. */
async function openPlace(root, address, { guarded = true, held = false } = {}) {
  const files = path.join(root, 'downloads');
  const { browser, seen } = await launchEdge(root, { behavior: 'allowAndName', downloadPath: files });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  if (!guarded) {
    await page.evaluateOnNewDocument(() => {
      const add = window.addEventListener;
      window.addEventListener = (type, ...more) => (['dragover', 'drop'].includes(type) ? undefined : add.call(window, type, ...more));
    });
  }
  if (held) {
    await page.evaluateOnNewDocument(() => {
      const ask = window.fetch;
      const released = new Promise((resolve) => { window.release = resolve; });
      window.fetch = async (url, options) => { if (String(url).includes('/prototypes?')) await released; return ask(url, options); };
    });
  }
  const load = async () => {
    await page.goto(address, { waitUntil: 'load' });
    await page.waitForSelector('[data-design-element="swipe"] .design-prototype-line button', WAIT);
  };
  await load();
  seen.popups.length = 0;

  const place = {
    page, seen, load,
    /** Opens a prototype and gives the middle of it. */
    async open(name, view = 'Desktop') {
      await press(page, name);
      await page.waitForSelector(`${FRAME}:not(.is-waiting)`, WAIT);
      await page.evaluate(label => [...document.querySelectorAll('.design-switch-option')].find(node => node.textContent === label).click(), view);
      await wait(600);
      return place.middle();
    },
    async middle() {
      const { x, y, width, height } = await (await page.$(FRAME)).boundingBox();
      return [x + width / 2, y + height / 2];
    },
    async close() {
      await closeIt(page);
      await page.waitForFunction(() => !document.querySelector('[data-modal]'), WAIT);
    },
    /** Presses the mouse at `from` and moves it: what the prototype hands over, and how to let go of it. */
    async drag(from) {
      const session = await page.createCDPSession();
      let data = null;
      for (const client of new Set([session, ...page.frames().map(frame => frame.client)])) {
        client.on('Input.dragIntercepted', (event) => { data = event.data; });
        await client.send('Input.setInterceptDrags', { enabled: true });
      }
      await page.mouse.move(...from);
      await page.mouse.down();
      for (let i = 1; i < 60 && !data; i++) { await page.mouse.move(from[0] + Math.min(i, 8) * 8, from[1] + i % 9); await wait(40); }
      assert.ok(data, 'the prototype handed over nothing to drag');
      return {
        async drop([x, y]) { for (const type of ['dragEnter', 'dragOver', 'drop']) await session.send('Input.dispatchDragEvent', { type, x, y, data }); },
        async end() { await page.mouse.up(); await session.detach(); },
      };
    },
    async closeTabs() {
      for (const target of seen.popups.splice(0)) await (await target.page())?.close().catch(() => {});
      await page.bringToFront();
    },
    end: () => closeBrowser(browser),
  };
  return place;
}

const until = async (found, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await found()) return true; await wait(100); } return false; };
/** A way out that is known and stays open. `what` was done, `change` is what says so. */
const known = (arrived, what, change) => console.log(arrived ? `  known gap - ${what}: the address is called, with what was typed (ADR-0052, “What remains”)`
  : `  NOTE - ${what}: the address was not called. If this stays so, the browser has closed the gap: adjust ${change}, and require it here.`);

/** Everywhere beside the frame: next to it, above and below it in the dialog, and outside of the dialog. */
const beside = page => page.evaluate((frame) => {
  const middle = (node) => { const { x, y, width, height } = node.getBoundingClientRect(); return [x + width / 2, y + height / 2]; };
  const { right, top, bottom } = document.querySelector(frame).getBoundingClientRect();
  const points = [middle(document.querySelector('[data-modal] h3')), middle(document.querySelector('.design-prototype-bar .design-hint')), middle([...document.querySelectorAll('[data-modal] button')].at(-1)), [5, 5]];
  const { right: end } = document.querySelector('.design-prototype-stage').getBoundingClientRect();
  if (end - right > 40) points.push([(right + end) / 2, (top + bottom) / 2]);
  return points;
}, FRAME);

/** Drags out of the prototype that is open and drops it everywhere: what the listener and the browser noticed. */
async function dragOut(place, listener) {
  const points = await beside(place.page);
  const dragged = await place.drag(await place.middle());
  listener.reset();
  place.seen.popups.length = 0;
  for (const point of points) { await dragged.drop(point); await wait(150); }
  await dragged.end();
  for (let i = 0; i < 15 && !listener.hits().length; i++) await wait(100);
  const result = { arrived: listener.hits(), tabs: place.seen.popups.length, points: points.length };
  await place.closeTabs();
  return result;
}
const assertNothing = ({ arrived, tabs }) => assert.deepEqual({ arrived, tabs }, { arrived: [], tabs: 0 });

async function dragging(root, name, address, listener) {
  const control = await openPlace(root, address, { guarded: false });
  try {
    await step(`${name}, without the guard: what is dragged out of a prototype is called, in a new tab`, async () => {
      await control.open('swipe', 'Phone');
      const { arrived, tabs } = await dragOut(control, listener);
      assert.ok(arrived.includes('swipe') && tabs > 0, JSON.stringify({ arrived, tabs }));
    });
  } finally {
    await control.end();
  }

  const place = await openPlace(root, address);
  const { page } = place;
  try {
    for (const view of ['Phone', 'Desktop']) {
      await step(`${name}, ${view}: dropped anywhere beside the prototype, it opens and calls nothing`, async () => {
        await place.open('swipe', view);
        const result = await dragOut(place, listener);
        assertNothing(result);
        assert.ok(result.points >= (view === 'Phone' ? 5 : 4), `${result.points} places`);
        assert.ok(await page.$(FRAME), 'the prototype is still open');
        await place.close();
      });
    }
    const middle = await place.open('drop-inside');
    const dragged = await place.drag(middle);
    await wait(1000);
    listener.reset();
    await dragged.drop(middle);
    known(await until(() => listener.hits().includes('drop-inside'), 5000), `${name}: dropped on an error page inside the prototype, by the test interface`, 'ADR-0052');
    await dragged.end();
    await place.closeTabs();
    await place.close();
    await step(`${name}: with a second prototype right after the first, the second is guarded too`, async () => {
      const shown = await page.evaluate(async (selector) => {
        const open = name => document.querySelector(`[data-design-element="${name}"] .design-prototype-line button`).click();
        // The frame comes with the next picture the browser draws, which takes longer on a busy computer.
        // The one before is closed in the same moment, so its frame can still be there.
        const shownSoon = async (wanted) => {
          for (const end = performance.now() + 5000; performance.now() < end; await new Promise(resolve => setTimeout(resolve, 5))) {
            const title = document.querySelector(selector)?.title;
            if (title === wanted) return title;
          }
          return document.querySelector(selector)?.title;
        };
        const titles = [];
        for (const name of ['swipe', 'second', 'swipe']) {
          open(name);
          titles.push(await shownSoon(`Prototype: ${name}`));
          [...document.querySelectorAll('[data-modal] button')].at(-1).click();
        }
        open('second');
        return titles;
      }, FRAME);
      assert.deepEqual(shown, ['Prototype: swipe', 'Prototype: second', 'Prototype: swipe'], 'each was open, and then closed at once');
      await page.waitForSelector(`${FRAME}:not(.is-waiting)`, WAIT);
      await wait(600);
      assertNothing(await dragOut(place, listener));
      await place.close();
      assert.equal(await refuses(page), 'false,false', 'one of them left its guard behind');
    });
    await step(`${name}: a usual prototype can be used, also with sliders and by dragging in it`, async () => {
      await place.open('usual');
      const frame = page.frames().find(item => /\/prototype-frame$/.test(item.parentFrame()?.url() || ''));
      const box = await (await page.$(FRAME)).boundingBox();
      const at = async (selector, share = 0.5) => {
        const [x, y] = await frame.$eval(selector, (node, part) => { const { left, top, width, height } = node.getBoundingClientRect(); return [(left + width * part) / innerWidth, (top + height / 2) / innerWidth]; }, share);
        return [box.x + x * box.width, box.y + y * box.width];
      };
      await page.mouse.move(...await at('#slider', 0.02));
      await page.mouse.down();
      await page.mouse.move(...await at('#slider', 0.75), { steps: 5 });
      await page.mouse.up();
      const value = Number(await frame.$eval('#slider', node => node.value));
      assert.ok(value > 60 && value < 90, `the slider is at ${value}`);
      const dragged = await place.drag(await at('li:first-child', 0.2));
      await dragged.drop(await at('li:last-child'));
      await dragged.end();
      await wait(300);
      assert.deepEqual(await frame.$$eval('li', nodes => nodes.map(node => node.textContent)), ['two', 'three', 'one']);
      await place.close();
    });
    await step(`${name}: once it is closed, the page around takes what is dropped as before`, async () => {
      await page.evaluate(() => { window.dropped = 0; document.addEventListener('drop', () => { window.dropped += 1; }); });
      assert.equal(await refuses(page), 'false,false');
      await place.open('swipe');
      assert.equal(await refuses(page), 'true,true');
      assert.equal(await page.evaluate(() => window.dropped), 1, 'the page around heard of a drop while it was open');
      await place.close();
      assert.equal(await refuses(page), 'false,false');
      assert.equal(await page.evaluate(() => window.dropped), 2);
    });
    await step(`${name}: with another topic, an open prototype goes, and dropping works there as before (T-543-26)`, async () => {
      await place.open('swipe');
      assert.equal(await refuses(page), 'true,true');
      await page.evaluate(() => {
        const params = { project: 'shots', topic: 'D-002' };
        if (window.hostPage) { window.hostPage.open(params); return; }
        history.pushState(null, '', `?${new URLSearchParams(params)}`);
        dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForFunction(() => document.querySelector('.design-topic h1')?.textContent.includes('Elsewhere') && !document.querySelector('[data-modal]'), WAIT);
      assert.equal(await refuses(page), 'false,false');
      await place.load();
    });
    if (await page.evaluate(() => Boolean(window.hostPage))) {
      await step(`${name}: the Control UI can be used while the page is off the screen with an open prototype`, async () => {
        await place.open('swipe');
        const show = display => page.evaluate((value) => { document.getElementById('page').style.display = value; }, display);
        await show('none');
        assert.equal(await refuses(page), 'false,false');
        await show('flex');
        assert.equal(await refuses(page), 'true,true');
        await page.evaluate(() => window.hostPage.leave());
        assert.equal(await refuses(page), 'false,false');
      });
    }
  } finally {
    await place.end();
  }
}

/** The times in which a prototype is not simply running. The same code in both places, so once is enough. */
async function beforeAndStuck(root, name, address, listener) {
  const place = await openPlace(root, address, { held: true });
  const { page } = place;
  try {
    await step(`${name}: the guard is there before a prototype starts`, async () => {
      await press(page, 'stuck');
      await page.waitForFunction(() => /Loading the prototype/.test(document.querySelector('.design-prototype-wait')?.textContent), WAIT);
      assert.equal(await refuses(page), 'true,true');
      await page.evaluate(() => window.release());
    });
    await step(`${name}: one that never finishes loading can be used, and is guarded too`, async () => {
      await page.waitForFunction(() => /does not answer/.test(document.querySelector('[data-modal]').textContent), WAIT);
      assertNothing(await dragOut(place, listener));
      await place.close();
      assert.equal(await refuses(page), 'false,false');
    });
  } finally {
    await place.end();
  }
}

async function links(root, name, address, listener) {
  const place = await openPlace(root, address);
  const { page, seen } = place;
  /** Presses `key` while selecting the middle of the prototype `name`. */
  const select = async (prototype, key) => {
    const middle = await place.open(prototype);
    listener.reset();
    seen.popups.length = 0;
    await page.keyboard.down(key);
    await page.mouse.click(...middle);
    await page.keyboard.up(key);
  };
  try {
    await step(`${name}: with Alt, the link of a usual prototype does nothing`, async () => {
      await select('alt-usual', 'Alt');
      await wait(1500);
      assertNothing({ arrived: listener.hits(), tabs: seen.popups.length });
      await place.close();
    });
    const TEXTS = 'ADR-0052, SECURITY.md, the guide and the warning in TopicPrototype.jsx';
    for (const [prototype, how] of [['alt-undone', 'undoes that'], ['alt-nested', 'has the link in a frame of its own']]) {
      await select(prototype, 'Alt');
      known(await until(() => listener.hits().includes(prototype), 5000), `${name}: with Alt, the link of one that ${how}`, TEXTS);
      await place.closeTabs();
      await place.close();
    }
    await page.mouse.click(...await place.open('alt-enter'));
    listener.reset();
    await page.keyboard.down('Alt');
    await wait(100);
    await page.keyboard.press('Enter');
    await page.keyboard.up('Alt');
    known(await until(() => listener.hits().includes('alt-enter'), 5000), `${name}: Alt and Enter while typing, in one that moves the focus to a link`, TEXTS);
    await place.closeTabs();
    await place.close();
    await step(`${name}: a prototype cannot do that itself, also not while somebody types with Alt`, async () => {
      await page.mouse.click(...await place.open('alt-typing'));
      listener.reset();
      await page.keyboard.type('ab');
      await page.keyboard.down('Alt');
      for (const key of ['KeyL', 'Enter']) await page.keyboard.press(key);
      await page.keyboard.up('Alt');
      await wait(1500);
      assertNothing({ arrived: listener.hits(), tabs: 0 });
      await place.closeTabs();
      await place.close();
    });
    await step(`${name}: a page of its own in a new tab has no origin, no storage and no connection`, async () => {
      await select('new-tab', process.platform === 'darwin' ? 'Meta' : 'Control');
      const title = async () => { const tab = await seen.popups[0]?.page(); return tab ? tab.title().catch(() => '') : ''; };
      const ran = await until(async () => /^ran/.test(await title()), 5000);
      await wait(1500);
      assert.deepEqual(listener.hits(), []);
      if (ran) assert.equal(await title(), 'ran as null');
      else console.log(`  NOTE - ${name}: it did not run there. If this stays so, adjust “What remains” in ADR-0052 and SECURITY.md.`);
      await place.closeTabs();
      await place.close();
    });
  } finally {
    await place.end();
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-prototype-gestures-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  const listener = await startListener();
  const all = prototypes(name => `http://127.0.0.1:${listener.port}/hit/${name}?d=typed-secret`);
  let result;
  try {
    result = await withDashboard(async ({ api, base, page }) => {
      if (!await provesIsolation(r, page, base)) return;
      await api('POST', '/projects', { name: 'shots' });
      const folder = path.join(projects, 'shots/design/assets/D-001');
      fs.mkdirSync(folder, { recursive: true });
      for (const [name, html] of Object.entries(all)) fs.writeFileSync(path.join(folder, `${name}.html`), `<!doctype html><title>${name}</title><body>${html}`);
      const created = await api('POST', '/projects/shots/design', {
        title: 'Gestures', content: `# Gestures\n\n## Screens\n\n${Object.keys(all).map(name => `### ${name}\n\n- file: [${name}](assets/D-001/${name}.html)\n`).join('\n')}`,
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal((await api('POST', '/projects/shots/design', { title: 'Elsewhere' })).status, 201);

      const own = `${base}/?project=shots&topic=D-001`;
      await dragging(root, 'dashboard', own, listener);
      await beforeAndStuck(root, 'dashboard', own, listener);
      await links(root, 'dashboard', own, listener);
      const dir = bundleDir(r);
      if (!dir) return;
      const host = await pageHost(dir, base, { headers: CONTROL_UI_HEADERS });
      try {
        const inside = `http://127.0.0.1:${host.address().port}/?p.project=shots&p.topic=D-001`;
        await dragging(root, 'inside OpenClaw', inside, listener);
        await links(root, 'inside OpenClaw', inside, listener);
      } finally {
        await close(host);
      }
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
  } finally {
    await listener.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  if (result.skipped) r.skip(result.reason);
}

main().then(() => r.done(), error => {
  console.error(error);
  process.exit(1);
});
