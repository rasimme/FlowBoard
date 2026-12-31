'use strict';

/**
 * D-006: the colors of FlowBoard, measured in a real browser, in the dashboard and in the page
 * inside OpenClaw: a status can be told by its form, letters on the accent can be read whatever the
 * accent is, everything follows the theme while the page is open, planning steps back while a topic
 * waits for its approval, and the page inside OpenClaw uses all the room it has and no more.
 * The part inside OpenClaw needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-colors-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, WAIT } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { workshop } = require('./test-support/workshop.js');

const r = reporter('Colors, theme and room (D-006)');
const check = async (message, fn) => {
  try {
    const said = await fn();
    r.ok(true, said ? `${message} (${said})` : message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
};

const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 844 };
const PROJECT = 'tools';
// Ours, those of a light and a dark theme, very light, very dark, and two around the point where black and white are equal.
const ACCENTS = ['#ff5c5c', '#bd4531', '#5ab6d8', '#1f6f8f', '#ffb000', '#fff3b0', '#0b1f66', '#000000', '#ffffff', '#757575', '#777777', 'oklch(70% 0.2 150)'];
const wear = (page, tokens) => page.evaluate((all) => {
  for (const [name, value] of Object.entries(all)) document.documentElement.style.setProperty(name, value);
}, tokens);
const accent = value => ({ '--accent': value, '--accent-hover': `color-mix(in srgb, ${value} 82%, white 18%)`, '--accent-subtle': `color-mix(in srgb, ${value} 14%, transparent)` });

/** The color of `property` as it is painted, for the first element of each selector. */
const painted = (page, wanted) => page.evaluate((all) => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  return Object.fromEntries(Object.entries(all).map(([name, [selector, property]]) => {
    const node = document.querySelector(selector);
    if (!node) return [name, `no ${selector}`];
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = getComputedStyle(node)[property];
    canvas.fillRect(0, 0, 1, 1);
    return [name, [...canvas.getImageData(0, 0, 1, 1).data].join()];
  }));
}, wanted);

/** What a sign shows in its middle, between middle and edge, and in its upper and lower half: true where it is filled. */
async function form(page, selector, index = 0) {
  const boxes = await page.$$eval(selector, nodes => nodes.map((node) => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; }));
  const clip = boxes[index];
  assert.ok(clip?.width, `${selector} ${index} is not there`);
  const image = await page.screenshot({ clip: { ...clip, scale: 8 }, encoding: 'base64' });
  return page.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const [w, h] = [picture.width, picture.height];
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { width: w, height: h });
    const area = canvas.getContext('2d');
    area.drawImage(picture, 0, 0);
    const at = (x, y) => [...area.getImageData(Math.round(x * (w - 1)), Math.round(y * (h - 1)), 1, 1).data].slice(0, 3);
    const ground = at(0, 0); // the corner beside the ring, or the edge of a square
    const ink = at(0.5, 0.06); // the ring
    const near = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0);
    const filled = spot => near(spot, ink) < 60;
    return { ring: ink.join(), ground: ground.join(), middle: filled(at(0.5, 0.5)), beside: filled(at(0.5, 0.25)), above: filled(at(0.36, 0.3)), below: filled(at(0.64, 0.75)) };
  }, image);
}
const FORMS = {
  open: { middle: false, beside: false, above: false, below: false },
  'in-progress': { middle: true, beside: false, above: false, below: false },
  review: { beside: false, above: false, below: true },
  done: { middle: true, beside: true, above: true, below: true },
};
const shows = (found, status) => assert.deepEqual(Object.fromEntries(Object.keys(FORMS[status]).map(name => [name, found[name]])), FORMS[status], status);

withDashboard(async ({ api, page, base }) => {
  const { ok } = workshop(api);
  const T = `/projects/${PROJECT}/tasks`;
  await ok('POST', '/projects', { name: PROJECT });
  const topic = async (title, goal) => {
    const made = await ok('POST', `/projects/${PROJECT}/design`, { title, content: `# ${title}\n\n${goal}\n` });
    return made.id || made.topic.id;
  };
  const add = async (title, fields = {}) => (await ok('POST', T, { title, description: 'One step.', status: 'open', ...fields })).task.id;
  const act = (id, action, body = {}) => ok('POST', `${T}/${id}/${action}`, { agent: 'worker', ...body });
  const labels = await topic('Shelf labels', 'Every tool has a label.');
  const lending = await topic('Tool lending', 'Volunteers see which tool is out.');
  const build = async (id) => { await act(id, 'claim'); await act(id, 'complete', { design: { result: 'matches', version: 1 } }); };
  const main = await add('First usable version', { design: { topic: lending } });
  const parts = [];
  for (const title of ['Plan', 'Shelf', 'Late loans', 'Tablet']) parts.push(await add(title, { parentId: main }));
  for (const id of parts.slice(0, 2)) await build(id);
  await ok('POST', `${T}/${parts[0]}/approve`, { actor: 'human' });
  await act(parts[2], 'claim');
  await act(parts[2], 'checkpoint', { message: 'Half way', progress: 50 });
  await ok('PUT', `${T}/${parts[3]}`, { workState: 'blocked', workStateDetails: { reason: 'No tablet yet.' } });
  await build(await add('Draw the label', { design: { topic: labels } }));
  await ok('POST', `/projects/${PROJECT}/design/${labels}/check`, { agent: 'reviewer', result: 'matches', version: 1 });

  const dir = bundleDir(r);
  const host = dir && await pageHost(dir, base);
  const views = {
    dashboard: params => `${base}/?${new URLSearchParams({ agentId: 'e2e', ...params })}`,
    ...(host && { 'inside OpenClaw': ({ shell = 'open', theme = 'dark', ...params }) => `http://127.0.0.1:${host.address().port}/?${new URLSearchParams({ theme, shell, ...Object.fromEntries(Object.entries(params).map(([name, value]) => [`p.${name}`, value])) })}` }),
  };
  const open = async (view, params = {}, { viewport = WIDE } = {}) => {
    await page.goto('about:blank');
    await page.setViewport(viewport);
    await page.goto(views[view]({ project: PROJECT, ...params }), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(name => document.querySelector('#tabBar .tab.active') && window.appState?.viewedProject === name && window.appState.tasks?.length, WAIT, PROJECT);
    // Colors change slowly; what is measured is where they arrive.
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
  };
  const tab = name => page.evaluate(id => document.querySelector(`#tabBar .tab[data-tab="${id}"]`).click(), name);
  const has = selector => page.waitForSelector(selector, WAIT);

  try {
    for (const view of Object.keys(views)) {
      console.log(`# ${view}`);
      await open(view);
      await tab('tasks');
      await has('.progress-bar');
      await page.evaluate(id => window.openTaskDetail(id), parts[2]);
      await has('[data-task-progress]');
      await page.evaluate(() => document.querySelector('[aria-label="Change status"]').click());
      await page.waitForFunction(() => document.querySelectorAll('.status-dot').length >= 6, WAIT);
      await check('a status can be told by its form alone', async () => {
        const inMenu = (await page.$$eval('.status-dot', nodes => nodes.map(node => [...node.classList].find(name => /^status-dot-/.test(name)).slice(11)))).lastIndexOf('backlog');
        const rings = {};
        for (const [i, status] of ['backlog', 'open', 'in-progress', 'review', 'done'].entries()) {
          if (status === 'backlog') continue; // dotted, see below
          const found = await form(page, '.status-dot', inMenu + i);
          shows(found, status);
          rings[status] = found.ring;
        }
        assert.equal(rings['in-progress'], rings.done);
        assert.notEqual(rings.open, rings.done);
        assert.deepEqual(await page.$$eval('.status-dot', (nodes, at) => [0, 1].map(i => getComputedStyle(nodes[at + i]).borderTopStyle), inMenu), ['dotted', 'solid']);
      });
      await check('progress in the task panel has the accent', async () => {
        const found = await painted(page, { bar: ['[data-task-progress] .bg-accent', 'backgroundColor'], tab: ['#tabBar .tab.active', 'backgroundColor'] });
        assert.equal(found.bar, found.tab);
      });

      await open(view);
      await tab('ideas');
      await has('.design-legend .design-mark');
      await check('so can the marks of a topic, and its state', async () => {
        for (const [index, status] of ['done', 'review', 'in-progress', 'open'].entries()) shows(await form(page, '.design-legend .design-mark', index), status);
        const marks = await page.$$eval('.design-card .design-state', nodes => nodes.map((node) => {
          const { backgroundImage, borderTopWidth } = getComputedStyle(node, '::before');
          return [node.textContent, backgroundImage.includes('radial') ? 'point' : backgroundImage === 'none' ? 'full' : 'half', borderTopWidth !== '0px'];
        }));
        assert.deepEqual(marks.find(([text]) => text === 'Building'), ['Building', 'point', true]);
        assert.deepEqual(marks.find(([text]) => text.startsWith('Checked')).slice(1), ['full', false]);
      });

      await open(view, { topic: labels });
      await has('.design-main');
      const button = text => page.evaluateHandle(wanted => [...document.querySelectorAll('.design-topic button')].find(node => node.textContent === wanted), text);
      const inAccent = () => page.evaluate(() => {
        const main = getComputedStyle(document.querySelector('#tabBar .tab.active')).backgroundColor;
        return [...document.querySelectorAll('.design-topic button')].filter(node => getComputedStyle(node).backgroundColor === main).map(node => node.textContent);
      });
      await check('while a topic waits for its approval, only “Looks good” has the accent, and planning is still possible', async () => {
        assert.deepEqual(await inAccent(), ['Looks good']);
        const plan = await button('Plan tasks');
        assert.deepEqual(await plan.evaluate(node => [node.disabled, getComputedStyle(node).opacity]), [false, '1']);
        const [mine, other] = await Promise.all(['Plan tasks', 'Discuss with agent'].map(async text => (await button(text)).evaluate(node => getComputedStyle(node).backgroundColor)));
        assert.equal(mine, other);
      });
      await check('letters on the accent can be read with every accent, hovered too', async () => {
        const least = [21, ''];
        for (const value of ACCENTS) {
          await wear(page, accent(value));
          for (const [selector, text] of [['.design-main', 'Looks good'], ['#tabBar .tab.active', 'Design']]) {
            for (const hovered of [false, true]) {
              if (hovered) await page.hover(selector);
              else await page.mouse.move(1, 1);
              const [ratio] = (await contrasts(page, selector.includes('tab') ? '#tabBar' : '.design-approval')).find(([, , said]) => said === text);
              assert.ok(ratio >= 4.5, `${text} on ${value}${hovered ? ', hovered' : ''}: ${ratio}`);
              if (ratio < least[0]) least.splice(0, 2, ratio, `${value}${hovered ? ' hovered' : ''}`);
            }
          }
        }
        return `at least ${least[0]}, with ${least[1]}`;
      });
      await check('without them, on our red, the letters are black', async () => {
        await wear(page, accent('#ff5c5c'));
        assert.deepEqual(await painted(page, { letters: ['.design-main', 'color'] }), { letters: '0,0,0,255' });
      });

      await open(view, { topic: lending });
      await page.waitForFunction(() => [...document.querySelectorAll('.design-topic button')].some(node => node.textContent === 'Plan tasks'), WAIT);
      await check('otherwise “Plan tasks” is the main button', async () => assert.deepEqual(await inAccent(), ['Plan tasks']));
      const locked = rows => page.$$eval(rows, nodes => nodes.filter(node => node.querySelector('svg.lucide-lock') && /blocked/.test(node.textContent)).map(node => /T-\d+(?:-\d+)*/.exec(node.textContent)[0]));
      await check('a blocked task has a lock and the word in the list of its topic', async () => {
        await has('.design-tasks li');
        assert.deepEqual(await locked('.design-tasks li'), [parts[3]]);
      });
      await open(view);
      await page.evaluate(id => window.openTaskDetail(id), main);
      await check('and among the subtasks in the task panel', async () => {
        await page.waitForFunction(id => [...document.querySelectorAll('.space-y-1 > div')].some(node => node.textContent.includes(id)), WAIT, parts[3]);
        assert.deepEqual(await locked('.space-y-1 > div'), [parts[3]]);
      });
      await open(view, {}, { viewport: { width: 390, height: 844 } });
      await tab('tasks');
      await has('.kanban');
      await check('on a phone the board starts at its edge', async () => {
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await page.$eval('.kanban', node => node.scrollLeft), 0);
      });
    }

    if (host) {
      console.log('# The theme of OpenClaw');
      await open('inside OpenClaw');
      await tab('tasks');
      await has('.progress-bar .progress-done');
      const SIGNS = {
        tab: ['#tabBar .tab.active', 'backgroundColor'], done: ['.progress-bar .progress-done', 'backgroundColor'],
        active: ['.active-agents-health--current .active-agents-health__dot', 'borderTopColor'],
      };
      await page.evaluate(() => { window.sameDocument = true; });
      await check('a theme that is chosen while the page is open is there at once, light, dark or made by somebody', async () => {
        for (const [value, rgb] of [['#ff5c5c', '255,92,92,255'], ['#1f6f8f', '31,111,143,255'], ['#ffb000', '255,176,0,255']]) {
          await wear(page, accent(value));
          assert.deepEqual(await painted(page, SIGNS), Object.fromEntries(Object.keys(SIGNS).map(name => [name, rgb])), value);
        }
        assert.equal(await page.evaluate(() => window.sameDocument), true, 'the page was loaded anew');
      });
      for (const theme of ['light', 'dark', 'own']) {
        await check(`${theme}: what is said beside a sign can be read`, async () => {
          await open('inside OpenClaw', { theme });
          await tab('ideas');
          await has('.design-legend');
          const [least] = await contrasts(page, '.design-overview');
          assert.ok(least[0] >= 4.5, least.join(' '));
          return `at least ${least[0]}`;
        });
      }

      console.log('# Its room inside OpenClaw');
      const place = () => page.evaluate(() => {
        const { left, top, right, bottom } = document.querySelector('.fb-native-root').getBoundingClientRect();
        return [left, top, innerWidth - right, innerHeight - bottom].map(Math.round);
      });
      const padding = () => page.$eval('main.content', node => getComputedStyle(node).padding);
      for (const [shell, viewport, wanted, what] of [
        ['open', WIDE, [258, 0, 0, 0], 'beside the navigation the page has all the room'],
        ['closed', WIDE, [0, 48, 0, 0], 'with the navigation closed, only the buttons at the top left keep theirs'],
        ['phone', PHONE, [0, 58, 0, 0], 'on a phone it begins below the head'],
        ['floats', PHONE, [0, 64, 0, 0], 'also below one that floats'],
        ['app', WIDE, [258, 52, 0, 0], 'the title bar of the app stays free'],
      ]) {
        await check(what, async () => {
          await open('inside OpenClaw', { shell }, { viewport });
          assert.deepEqual(await place(), wanted);
          assert.equal(await page.$eval('main.content', node => node.scrollHeight - node.clientHeight), 0, 'the page can be scrolled as a whole');
        });
      }
      await check('a chat and every other page keep theirs, also while FlowBoard is only hidden', async () => {
        await open('inside OpenClaw');
        assert.equal(await padding(), '0px');
        await page.evaluate(() => window.hostPage.chat());
        assert.equal(await padding(), '0px 20px');
        await page.evaluate(() => document.querySelector('main.content').classList.remove('content--chat'));
        assert.equal(await padding(), '16px 20px 32px');
        await page.evaluate(() => window.hostPage.chat(false));
        assert.equal(await padding(), '0px');
        await page.evaluate(() => window.hostPage.leave());
        assert.equal(await padding(), '16px 20px 32px');
      });
      await check('nothing beside a chat changes the room of the chat', async () => {
        await open('inside OpenClaw');
        await page.evaluate(() => {
          window.hostPage.leave();
          document.getElementById('page').innerHTML = '<div class="fb-native-root fb-native-view"></div><div class="fb-native-root fb-native-sign"></div>';
        });
        assert.equal(await padding(), '16px 20px 32px');
      });
    }
  } finally {
    if (host) await close(host);
  }
}, { port: 18868, viewport: WIDE }).then((result) => {
  if (result?.skipped) r.skip(result.reason);
  r.done();
}, (error) => {
  console.error('# fatal:', error.stack || error.message);
  process.exitCode = 1;
});
