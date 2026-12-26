'use strict';

/**
 * What the browser tests of design topics share (T-543-11, T-543-13): one view of
 * FlowBoard, in the dashboard itself or in the Control UI page of native-page.js,
 * with its address, its requests and the contrast of its texts.
 */

const assert = require('node:assert/strict');

const WAIT = { timeout: 30000 };
const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 375, height: 760 };

/**
 * Timers of the page, and the visibility it believes in. The deadline of a request
 * can have the same length as the time between two looks for changes. It is no such
 * look and is never hurried, so it is only counted, known by what it says; `expire`
 * lets those that still run pass now.
 */
const instrument = page => page.evaluateOnNewDocument(() => {
  window.timers = new Map();
  window.hurry = null; // timers of this many milliseconds, or of these, run at once
  const { setTimeout: set, clearTimeout: clear } = window;
  window.deadlines = 0;
  const running = new Map(); // the deadlines
  window.expire = () => { for (const fn of [...running.values()]) fn(); };
  window.setTimeout = (fn, ms, ...rest) => {
    if (String(fn).includes('request timed out')) {
      window.deadlines += 1;
      const deadline = set(fn, ms, ...rest);
      running.set(deadline, fn);
      return deadline;
    }
    const id = set(() => { window.timers.delete(id); fn(...rest); }, [window.hurry].flat().includes(ms) ? 5 : ms);
    window.timers.set(id, ms);
    return id;
  };
  window.clearTimeout = (id) => { window.timers.delete(id); running.delete(id); clear(id); };
  window.show = (visible) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible });
    document.dispatchEvent(new Event('visibilitychange'));
  };
});

/** One view of FlowBoard. `base` is where it is, `prefix` how it names parameters, `theme` that of a host. */
function driver(page, { base, prefix, asked, theme }) {
  page.on('dialog', dialog => dialog.accept().catch(() => {})); // text that is not saved, see DetailPanel
  // "Waiting failed" alone does not say for what.
  for (const name of ['waitForFunction', 'waitForSelector']) {
    const wait = page[name].bind(page);
    page[name] = (what, options, ...args) => wait(what, options, ...args).catch((error) => {
      const wanted = [String(what).replace(/\s+/g, ' ').slice(0, 200), ...args.map(arg => JSON.stringify(arg))].join(', ');
      throw new Error(`${error.message}, waiting for ${wanted}`, { cause: error });
    });
  }
  const has = (selector, text = '') => page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)]
    .some(node => node.textContent.includes(wanted)), WAIT, selector, text);
  const click = async (selector, text = '') => {
    await has(selector, text);
    await page.evaluate((target, wanted) => [...document.querySelectorAll(target)].find(node => node.textContent.includes(wanted)).click(), selector, text);
  };
  const d = {
    page, has, click, asked, prefix,
    // The project list lies over a narrow window until somebody closes it.
    phone: async (narrow) => {
      await page.setViewport(narrow ? PHONE : WIDE);
      await page.evaluate(on => document.querySelector('#app').classList.toggle('sidebar-collapsed', on), narrow);
    },
    text: selector => page.$eval(selector, node => node.textContent),
    open: async (params, { keep = false } = {}) => {
      if (!keep) d.answer = null; // left over if the step before failed
      const search = new URLSearchParams({ agentId: 'e2e', ...(theme && { theme }), ...Object.fromEntries(Object.entries(params).map(([name, value]) => [prefix + name, value])) });
      await page.goto('about:blank');
      await page.goto(`${base}/?${search}`, { waitUntil: 'domcontentloaded' });
      // The tabs are there before any data. The page is ready once it shows the
      // project of the address, if there is such a project, or else any.
      await page.waitForFunction((wanted) => {
        const { projects = [], viewedProject } = window.appState || {};
        return document.querySelector('#tabBar .tab.active') && viewedProject
          && (viewedProject === wanted || !projects.some(({ name }) => name === wanted));
      }, WAIT, params.project || null);
    },
    address: () => page.evaluate(start => Object.fromEntries([...new URLSearchParams(location.search)]
      .filter(([name]) => (start ? name.startsWith(start) : !['agentId', 'theme'].includes(name))).map(([name, value]) => [name.slice(start.length), value])), prefix),
    addressIs: async (wanted) => {
      await page.waitForFunction((start, text) => {
        const found = Object.fromEntries([...new URLSearchParams(location.search)]
          .filter(([name]) => (start ? name.startsWith(start) : !['agentId', 'theme'].includes(name))).map(([name, value]) => [name.slice(start.length), value]).sort());
        return JSON.stringify(found) === text;
      }, WAIT, prefix, JSON.stringify(Object.fromEntries(Object.entries(wanted).sort()))).catch(async () => {
        assert.deepEqual(await d.address(), wanted);
      });
    },
    tab: id => page.evaluate(name => document.querySelector(`#tabBar .tab[data-tab="${name}"]`).click(), id),
    isTab: id => page.waitForSelector(`#tabBar .tab.active[data-tab="${id}"]`, WAIT),
    project: async (name) => {
      await page.waitForSelector(`[data-project="${name}"]`, WAIT);
      await page.evaluate(id => document.querySelector(`[data-project="${id}"]`).click(), name);
      await page.waitForFunction(id => window.appState?.viewedProject === id, WAIT, name);
    },
    back: () => page.evaluate(() => history.back()),
    forward: () => page.evaluate(() => history.forward()),
    title: text => has('.design-topic h1', text),
    // In sight and with the focus: that is where one reads on.
    at: id => page.waitForFunction((wanted) => {
      const node = document.activeElement;
      const box = node?.getBoundingClientRect();
      const area = document.querySelector('.design-scroll-inner')?.getBoundingClientRect();
      return node?.dataset.designElement === wanted && box.top >= area.top - 1 && box.top < area.bottom - 20;
    }, WAIT, id),
    // Until it no longer moves.
    settled: () => page.evaluate(async () => {
      const area = document.querySelector('.design-scroll-inner');
      let last = -1;
      let same = 0;
      while (same < 6) {
        await new Promise(requestAnimationFrame);
        same = area.scrollTop === last ? same + 1 : 0;
        last = area.scrollTop;
      }
      return last;
    }),
    scroll: async (top) => {
      await page.evaluate(async (to) => {
        document.querySelector('.design-scroll-inner').scrollTop = to;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, top);
    },
    scrolled: top => page.waitForFunction(wanted => Math.abs((document.querySelector('.design-scroll-inner')?.scrollTop ?? -9) - wanted) <= 1, WAIT, top),
    // Where a line is, seen from the top of the page area.
    line: text => page.evaluate((wanted) => {
      const node = [...document.querySelectorAll('.design-topic p')].find(p => p.textContent === wanted);
      return node.getBoundingClientRect().top - document.querySelector('.design-scroll-inner').getBoundingClientRect().top;
    }, text),
    // The dashboard looks for changes now; resolves when it has the answer.
    look: async () => {
      const answered = page.waitForResponse(response => d.isSnapshot(response.request()), WAIT);
      await page.evaluate(() => window.show(true));
      await (await answered).text().catch(() => {});
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    },
    pathOf: request => (new URL(request.url()).pathname === '/gateway' ? JSON.parse(request.postData() || '{}').params?.path || '' : new URL(request.url()).pathname),
    isSnapshot: request => d.pathOf(request).startsWith('/api/dashboard/snapshot'),
    toast: text => has('.toast', text),
    // Another address, as after a click on a link in the host or in the page.
    go: params => page.evaluate((wanted) => {
      if (window.hostPage) { window.hostPage.open(wanted); return; }
      history.pushState(null, '', `?${new URLSearchParams({ agentId: 'e2e', ...wanted })}`);
      dispatchEvent(new PopStateEvent('popstate'));
    }, params),
    // The panel with this task, and closing it.
    panel: title => page.waitForFunction(wanted => [...document.querySelectorAll('[data-detail-panel] *')].some(node => node.textContent === wanted), WAIT, title),
    closePanel: async () => {
      await page.evaluate(() => document.querySelector('[data-detail-panel]').previousElementSibling.click());
      await d.noPanel();
    },
    noPanel: () => page.waitForFunction(() => !document.querySelector('[data-detail-panel]'), WAIT),
    frames: () => page.evaluate(async () => { for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame); }),
    // The next request for this path waits: resolves to a function that lets it go on.
    hold: part => new Promise((resolve) => {
      d.answer = (request, url) => {
        if (!url.includes(part)) return false;
        d.answer = null;
        resolve(() => request.continue().catch(() => {}));
        return true;
      };
    }),
    // The next change of this task waits: resolves to the request.
    holdChange: (project, id) => new Promise((resolve) => {
      d.answer = (request, url) => {
        const changes = prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() !== 'GET';
        if (!changes || !url.startsWith(`/api/projects/${project}/tasks/${id}`)) return false;
        d.answer = null;
        resolve(request);
        return true;
      };
    }),
    // An answer of the test, in the envelope of the Gateway if it has to be.
    reply: (request, status, body) => {
      const text = JSON.stringify(body);
      const gateway = { status: 200, contentType: 'application/json', body: JSON.stringify({ status, headers: { 'content-type': 'application/json' }, body: text }) };
      request.respond(prefix ? gateway : { status, contentType: 'application/json', body: text }).catch(() => {});
      return true;
    },
    answer: null, // (request, path) => true if it took care of it
    toastsGone: () => page.evaluate(() => document.querySelectorAll('.toast').forEach(node => node.remove())),
    fits: async selector => assert.deepEqual(await page.evaluate((target) => {
      const wide = [...document.querySelectorAll(`${target}, ${target} *`)].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width && (box.right > window.innerWidth + 1 || box.left < -1);
      });
      return [document.documentElement.scrollWidth > window.innerWidth, wide.map(node => node.className).slice(0, 3)];
    }, selector), [false, []]),
    search: async (text) => {
      await page.click('button[aria-label="Search tasks"]');
      // The words of the last search are taken out just after it opens.
      await page.waitForFunction(() => document.activeElement?.matches('input[aria-label="Search query"]') && document.activeElement.value === '', WAIT);
      await page.type('input[aria-label="Search query"]', text);
    },
  };
  return d;
}

/**
 * The WCAG contrast of every text below `selector` against what is painted
 * behind it, the faintest first: `[[ratio, class, text]]`.
 */
const contrasts = (page, selector = '.design-view') => page.$eval(selector, root => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const paint = colors => {
    canvas.clearRect(0, 0, 1, 1);
    for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); }
    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = rgb => rgb.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const found = [];
  for (const node of root.querySelectorAll('*')) {
    const text = [...node.childNodes].filter(child => child.nodeType === 3).map(child => child.data).join('').trim();
    if (!text || !node.getClientRects().length || node.closest('.sr-only, :disabled, svg')) continue;
    const behind = [];
    let opacity = 1;
    for (let at = node; at; at = at.parentElement) {
      behind.unshift(getComputedStyle(at).backgroundColor);
      opacity *= Number(getComputedStyle(at).opacity);
    }
    const back = paint(behind);
    const front = paint([...behind, getComputedStyle(node).color]).map((value, i) => value * opacity + back[i] * (1 - opacity));
    const [a, b] = [front, back].map(light);
    found.push([Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100, node.className || node.tagName, text.slice(0, 30)]);
  }
  return found.sort((x, y) => x[0] - y[0]);
});

module.exports = { contrasts, driver, instrument, PHONE, WAIT, WIDE };
