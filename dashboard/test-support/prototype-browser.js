'use strict';

/** T-543-24: the browser for the tests of prototypes, and whether it isolates them. */

const fs = require('node:fs');
const path = require('node:path');
const { BROWSER } = require('./browser-harness.js');

/**
 * The browser as somebody runs it: Puppeteer switches off by itself that a sandboxed frame gets a
 * process of its own, and the popup blocker. `downloads` is what Browser.setDownloadBehavior
 * takes. Never leave that out: the usual folder belongs to whoever runs the test.
 */
async function launchEdge(root, downloads = { behavior: 'deny' }) {
  const browser = await require('puppeteer-core').launch({
    executablePath: BROWSER, ignoreDefaultArgs: true, userDataDir: fs.mkdtempSync(path.join(root, 'edge-')),
    args: ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--password-store=basic', '--use-mock-keychain', 'about:blank'],
  });
  const session = await browser.target().createCDPSession();
  await session.send('Browser.setDownloadBehavior', { ...downloads, eventsEnabled: true });
  const seen = { downloads: [], popups: [] };  // popups: the targets
  session.on('Browser.downloadWillBegin', event => seen.downloads.push(event.suggestedFilename || event.url));
  browser.on('targetcreated', target => { if (target.type() === 'page') seen.popups.push(target); });
  return { browser, seen };
}

/**
 * Whether prototypes run in this browser, asked of the page itself as FlowBoard does. If they do
 * not, that is a failure and no reason to skip: either the header is gone, or the
 * browser does not enforce it any more, and nobody could use a prototype.
 */
async function provesIsolation(r, page, base) {
  const header = (await fetch(`${base}/prototype-frame`)).headers.get('connection-allowlist');
  r.ok(header === '()', `the page for prototypes comes with an empty Connection-Allowlist (${header})`);
  await page.goto(`${base}/api/health`);
  const isolated = await page.evaluate(() => new Promise((resolve) => {
    addEventListener('message', ({ data }) => resolve(data.isolated));
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.src = '/prototype-frame';
    document.documentElement.append(frame);
    setTimeout(resolve, 8000, false);
  }));
  const version = (await (await page.createCDPSession()).send('Browser.getVersion')).userAgent.match(/(?:Edg|Chrome)\/[\d.]+/g)?.at(-1);
  r.ok(isolated === true, isolated === true ? `${version} proves that it enforces it`
    : `${version} does not enforce it, so no prototype runs in it and none is tested: use a current Microsoft Edge`);
  return header === '()' && isolated === true;
}

module.exports = { launchEdge, provesIsolation };
