'use strict';

// T-557 — the widget "Since your last visit" shares the time of the visit with other widgets
// now (src/utils/lastVisit.mjs). What it does alone stays: it asks for what happened since the
// noted visit, or for the last 24 hours without one, and notes the time when somebody leaves.

const { withDashboard, reporter } = require('./test-support/browser-harness.js');

const EARLIER = '2026-03-10T10:00:00.000Z';

async function run() {
  const r = reporter('Since your last visit (T-557)');
  const res = await withDashboard(async ({ api, page, base }) => {
    for (const name of ['fresh', 'visited']) {
      await api('POST', '/projects', { name });
      await api('PUT', `/projects/${name}/overview`, { version: 1, layout: 'grid', widgets: [{ type: 'since-last-visit', id: 's', grid: { x: 0, y: 0, w: 4, h: 3 } }] });
    }
    // Before FlowBoard runs, and only once.
    await page.evaluateOnNewDocument((time) => {
      if (!localStorage.getItem('ov-visit:visited')) localStorage.setItem('ov-visit:visited', time);
    }, EARLIER);
    /** Opens the overview of a project and gives the time its widget asks for. */
    const open = async (name) => {
      const asked = page.waitForRequest((request) => {
        const { pathname, searchParams } = new URL(request.url());
        return pathname === `/api/projects/${name}/activity` && searchParams.has('since');
      }, { timeout: 8000 });
      await page.goto(`${base}/?agentId=e2e&project=${name}`, { waitUntil: 'networkidle2' });
      return new URL((await asked).url()).searchParams.get('since');
    };
    const noted = name => page.evaluate(of => localStorage.getItem(`ov-visit:${of}`), name);

    await page.setViewport({ width: 1200, height: 800 });
    const start = new Date().toISOString();
    r.ok(await open('visited') === EARLIER, 'it asks for what happened since the noted visit');
    r.ok(await noted('visited') === EARLIER, 'the time stays while somebody is there');

    const day = Date.now() - Date.parse(await open('fresh'));
    r.ok(Math.abs(day - 24 * 60 * 60 * 1000) < 60000, 'without a visit it asks for the last 24 hours');
    r.ok(await noted('visited') >= start, 'leaving the page ends the visit');
    r.ok(await noted('fresh') === null, 'the visit of the other project is not noted yet');
    await page.click('#tabBar .tab[data-tab="tasks"]');
    const left = await page.waitForFunction(() => localStorage.getItem('ov-visit:fresh'), { timeout: 8000 }).then(() => true, () => false);
    r.ok(left, 'another tab ends it');

    // The overview takes the widgets of the new project away while its layout loads, and puts
    // them back: for the widget that is no second visit (T-557).
    await open('fresh');
    await page.evaluate((time) => { localStorage.setItem('ov-visit:visited', time); }, EARLIER);
    const asked = [];
    page.on('request', (request) => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === '/api/projects/visited/activity' && searchParams.has('since')) asked.push(searchParams.get('since'));
    });
    // The layout takes a moment, so that the widget of the project before is there meanwhile.
    await page.setRequestInterception(true);
    let layout = null;
    page.on('request', (request) => {
      if (!layout && new URL(request.url()).pathname === '/api/projects/visited/overview') layout = request;
      else request.continue().catch(() => {});
    });
    await page.click('[data-project="visited"]');
    await page.waitForFunction(() => window.appState?.viewedProject === 'visited' && !document.querySelector('.ov-widget'), { timeout: 8000 });
    layout.continue();
    await page.waitForSelector('.ov-widget', { timeout: 8000 });
    await page.waitForNetworkIdle({ idleTime: 300, timeout: 8000 });
    r.ok(asked.length > 0 && asked.at(-1) === EARLIER, `after a change of the project it still asks for what happened since the noted visit (${asked.join(', ')})`);
  });
  if (res?.skipped) { r.skip(res.reason); return; }
  r.done();
}

run().catch((error) => { console.error(error); process.exit(1); });
