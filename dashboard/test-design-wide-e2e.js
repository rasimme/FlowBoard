'use strict';

/**
 * D-006: on a wide screen the tab "Design" stands in the middle, like the board: the list and the
 * page of a topic with everything that belongs to them, also while they load, if they cannot be
 * shown and if there is nothing yet, so that nothing jumps between these. The list has the edges of
 * the board. Where there is no room to spare, it is as before.
 * The part inside OpenClaw needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-wide-e2e.js
 */

const assert = require('node:assert/strict');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { WAIT } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');
const { workshop } = require('./test-support/workshop.js');

const r = reporter('The tab Design on a wide screen (D-006)');
const check = async (message, fn) => {
  try {
    const said = await fn();
    r.ok(true, said ? `${message} (${said})` : message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
};
const PROJECT = 'tools';
const [LIST, TOPIC] = [1748, 1240]; // the list is as wide as five columns of the board

withDashboard(async ({ api, page, base }) => {
  const { ok } = workshop(api);
  for (const name of [PROJECT, 'empty']) await ok('POST', '/projects', { name });
  for (const title of ['Shelf labels', 'Tool lending']) await ok('POST', `/projects/${PROJECT}/design`, { title, content: `# ${title}\n\nEvery tool has its place.\n\n## Behavior\n\n- The list shows every tool that is out.\n` });
  await ok('POST', `/projects/${PROJECT}/tasks`, { title: 'Draw the label', description: 'One step.', status: 'open' });

  const dir = bundleDir(r);
  const host = dir && await pageHost(dir, base);
  const views = {
    dashboard: params => `${base}/?${new URLSearchParams({ agentId: 'e2e', ...params })}`,
    ...(host && { 'inside OpenClaw': params => `http://127.0.0.1:${host.address().port}/?${new URLSearchParams({ theme: 'dark', shell: 'open', ...Object.fromEntries(Object.entries(params).map(([name, value]) => [`p.${name}`, value])) })}` }),
  };
  let answer = null; // for requests about design topics: 'never' or a status
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (!answer || !/\/api\/projects\/[^/]+\/design/.test(request.url())) return request.continue();
    if (answer === 'never') return undefined;
    return request.respond({ status: answer, contentType: 'application/json', body: JSON.stringify({ error: 'The disk is full.' }) });
  });
  const open = async (view, params, width, project = PROJECT) => {
    await page.goto('about:blank');
    await page.setViewport({ width, height: 900 });
    await page.goto(views[view]({ project, ...params }), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(name => document.querySelector('#tabBar .tab.active') && window.appState?.viewedProject === name, WAIT, project);
  };
  const tab = id => page.evaluate(name => document.querySelector(`#tabBar .tab[data-tab="${name}"]`).click(), id);
  /** Without topics the tab begins with the ideas. */
  const topics = async () => {
    await tab('ideas');
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('.design-switch-option')].find(node => node.textContent === 'Topics');
      button?.click();
      return button;
    }, WAIT);
  };
  /** How much is free at the left and at the right of each of these, inside the place of the tab. */
  const room = async (selectors) => {
    // While a part of the page is fetched, what was there stays hidden beside the new, and some of it is not there yet.
    await page.waitForFunction(all => all.every(selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length)), WAIT, selectors);
    return page.evaluate((all) => {
    const area = document.querySelector('.design-view').getBoundingClientRect();
    return all.map((selector) => {
      const { left, right } = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length).getBoundingClientRect();
      return [Math.round(left - area.left), Math.round(area.right - right)];
    });
    }, selectors);
  };
  const middle = async (selectors, width) => {
    const all = await room(selectors);
    const [[side]] = all;
    assert.ok(side > 100, `nothing is free: ${JSON.stringify(all)}`);
    assert.deepEqual(all, selectors.map(() => [side, side]));
    assert.equal(await page.$$eval(selectors[0], nodes => Math.round(nodes.find(node => node.getClientRects().length).getBoundingClientRect().width)), width);
    return `${side} pixels on both sides`;
  };

  try {
    for (const view of Object.keys(views)) {
      console.log(`# ${view}, 2560 pixels`);
      await open(view, {}, 2560);
      await tab('ideas');
      await page.waitForSelector('.design-card', WAIT);
      await check('the list, and the line above it', () => middle(['.design-overview', '.design-bar'], LIST));
      const [, list] = await page.$$eval('.design-view, .design-overview', nodes => nodes.map(node => [node.getBoundingClientRect().left, node.getBoundingClientRect().right]));
      await check('they begin and end where the board does', async () => {
        await tab('tasks');
        await page.waitForSelector('.kanban', WAIT);
        assert.deepEqual(await page.$eval('.kanban', node => [node.getBoundingClientRect().left, node.getBoundingClientRect().right]), list);
      });
      await open(view, { topic: 'D-001' }, 2560);
      await page.waitForSelector('.design-topic h1', WAIT);
      await check('the page of a topic, its path and its head', () => middle(['.design-topic', '.design-crumbs', '.design-topic-head'], TOPIC));
      await check('texts begin at the left', async () => assert.deepEqual(await page.$$eval('.design-topic h1, .design-topic p, .design-crumbs', nodes => [...new Set(nodes.map(node => getComputedStyle(node).textAlign))]), ['start']));
    }

    console.log('# while it loads, if it fails, and without topics');
    for (const [params, width, frame, loaded] of [[{}, LIST, '.design-bar', '.design-card'], [{ topic: 'D-001' }, TOPIC, '.design-crumbs', '.design-topic h1']]) {
      const what = params.topic ? 'a topic' : 'the list';
      for (const [state, given, selector] of [['loading', 'never', '.design-status'], ['refused', 500, '.design-view [role="alert"]']]) {
        await check(`${what}, ${state}`, async () => {
          answer = given;
          try {
            await open('dashboard', params, 2560);
            if (!params.topic) await topics();
            await page.waitForSelector(selector, WAIT);
            return await middle([selector, frame], width);
          } finally { answer = null; }
        });
      }
      await check(`${what}: what is above it stays where it was once it is there`, async () => {
        const before = await page.$eval(frame, node => node.getBoundingClientRect().left);
        await open('dashboard', params, 2560);
        if (!params.topic) await tab('ideas');
        await page.waitForSelector(loaded, WAIT);
        assert.equal(await page.$eval(frame, node => node.getBoundingClientRect().left), before);
      });
    }
    await check('a topic that is not there', async () => {
      await open('dashboard', { topic: 'D-099' }, 2560);
      await page.waitForSelector('.design-gone', WAIT);
      return middle(['.design-gone', '.design-crumbs'], TOPIC);
    });
    await check('a project without topics', async () => {
      await open('dashboard', {}, 2560, 'empty');
      await topics();
      await page.waitForSelector('.design-empty', WAIT);
      const [[left], [bar]] = await room(['.design-empty', '.design-bar']);
      assert.ok(bar > 100);
      assert.equal(left, bar);
    });

    console.log('# without room to spare');
    for (const width of [1400, 390]) {
      await check(`${width} pixels: from edge to edge, with the place of the scrollbar`, async () => {
        await open('dashboard', {}, width);
        await tab('ideas');
        await page.waitForSelector('.design-card', WAIT);
        assert.deepEqual(await room(['.design-overview', '.design-bar']), [[0, 14], [0, 0]]);
        await open('dashboard', { topic: 'D-001' }, width);
        await page.waitForSelector('.design-topic h1', WAIT);
        const [topic, crumbs] = await room(['.design-topic', '.design-crumbs']);
        assert.deepEqual([topic, crumbs], [width === 390 ? [0, 14] : topic, [topic[0], topic[0]]]);
      });
    }
  } finally {
    answer = null;
    if (host) await close(host);
  }
}, { port: 18869, viewport: { width: 2560, height: 900 } }).then((result) => {
  if (result?.skipped) r.skip(result.reason);
  r.done();
}, (error) => {
  console.error('# fatal:', error.stack || error.message);
  process.exitCode = 1;
});
