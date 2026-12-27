'use strict';

// T-543-27 — on a phone the header fits the window, also with the chip for a migration
// and a long project name. Otherwise the whole page is wider, and dialogs are cut off.

const { withDashboard, reporter } = require('./test-support/browser-harness.js');

const r = reporter('Phone header (T-543-27)');
const NAME = 'A project with quite a long name that never ends';

async function main() {
  const res = await withDashboard(async ({ api, page, base }) => {
    await api('POST', '/projects', { name: 'long', displayName: NAME });
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/migrations/canvas/status')) return request.continue();
      return request.respond({ contentType: 'application/json', body: JSON.stringify({ pending: [{ project: 'long', notes: 1, connections: 0 }], conflicts: [] }) });
    });
    for (const width of [360, 375, 390, 1280]) {
      const phone = width < 600;
      await page.setViewport({ width, height: 800, isMobile: phone, hasTouch: phone });
      await page.goto(`${base}/?project=long`, { waitUntil: 'networkidle2' });
      const chip = await page.waitForSelector('.migration-chip', { timeout: 8000 }).catch(() => null);
      await page.waitForFunction(name => document.querySelector('#headerRight')?.textContent.includes(name), { timeout: 8000 }, NAME).catch(() => {});
      const seen = await page.evaluate(() => {
        const button = document.querySelector('.migration-chip');
        const { width: wide, height, right } = button?.getBoundingClientRect() || {};
        return {
          page: document.documentElement.scrollWidth,
          name: button?.getAttribute('aria-label'),
          text: Boolean(button && [...button.querySelectorAll('span')].some(span => /required/i.test(span.textContent) && span.getClientRects().length)),
          wide, height, right,
          project: document.querySelector('#headerRight')?.textContent,
        };
      });
      r.ok(chip && seen.project?.includes(NAME), `${width}: chip and project name are there`);
      r.ok(seen.page <= width, `${width}: the page is not wider than the window (${seen.page})`);
      r.ok(/required/i.test(seen.name || ''), `${width}: the chip has a name (${seen.name})`);
      if (phone) r.ok(seen.wide >= 36 && seen.height >= 36 && seen.right <= width, `${width}: the chip can be tapped (${seen.wide}x${seen.height})`);
      else r.ok(seen.text, `${width}: the chip shows its text`);
    }
    await page.setViewport({ width: 375, height: 800, isMobile: true, hasTouch: true });
    // Another kind of window loads the page again.
    await page.waitForSelector('.migration-chip', { timeout: 15000 });
    await page.click('.migration-chip');
    const right = await page.waitForSelector('.snippet-modal-overlay', { timeout: 8000 }).then(handle => handle.evaluate(node => node.getBoundingClientRect().right)).catch(() => null);
    r.ok(right !== null && right <= 375, `the dialog it opens is not cut off (${right})`);
  });
  if (res?.skipped) r.skip(res.reason);
  r.done();
}

main().catch((error) => { console.error(error); process.exit(1); });
