'use strict';

/**
 * T-543-8: what the export and import dialogs say about design topics, in a real
 * browser. For the page inside OpenClaw the calls of the dashboard go through the
 * adapter the plugin uses in the Gateway, with its limits; the way the dialog
 * names for a project that is too large is then followed.
 *
 * Run: npx vite build && node test-project-bundle-design-e2e.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openProjectList, withDashboard, reporter } = require('./test-support/browser-harness.js');
const { png } = require('./test-support/images.js');

process.exitCode = 1;
const MB = 1024 * 1024;
const r = reporter('T-543-8 design topics in the bundle dialogs');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-bundle-design-'));

(async () => {
  const { createFlowBoardAdapter } = await import('../openclaw/adapter.js');
  const projects = path.join(work, 'projects');
  fs.mkdirSync(projects);
  const result = await withDashboard(async ({ api, page, base }) => {
    const must = async (...call) => {
      const { status, body } = await api(...call);
      if (status >= 300) throw new Error(`${call[0]} ${call[1]}: ${status} ${JSON.stringify(body)}`);
      return body;
    };
    const topic = files => `# Loans\n\nThe goal.\n\n## Screens\n\n### List\n\n${files.map(file => `- file: [x](${file})`).join('\n')}\n`;
    const upload = (project, filename, bytes) => must('POST', `/projects/${project}/design/D-001/assets`, { filename, contentBase64: bytes.toString('base64') });
    await must('POST', '/projects', { name: 'plain', displayName: 'Plain' });
    await must('POST', '/projects', { name: 'small', displayName: 'Small' });
    await must('POST', '/projects/small/design', { title: 'Loans', content: topic(['assets/D-001/a.png', 'gone.png', 'draft.html']) });
    await upload('small', 'a.png', png());
    await must('POST', '/projects/small/tasks', { title: 'Planned early', design: { topic: 'D-001' } });
    const { content, revision } = await must('GET', '/projects/small/design/D-001');
    await must('PUT', '/projects/small/design/D-001', { content: `${content}\n## Limits\n\nNone.\n`, expectedRevision: revision });
    await must('POST', '/projects', { name: 'large', displayName: 'Large' });
    await must('POST', '/projects/large/design', { title: 'Loans', content: topic([1, 2, 3].map(n => `assets/D-001/${n}.png`)) });
    for (const n of [1, 2, 3]) await upload('large', `${n}.png`, png({ size: 5 * MB, color: [n, n, n] }));

    const text = (selector = 'body') => page.$eval(selector, element => element.innerText);
    const press = label => page.evaluate(wanted => [...document.querySelectorAll('button')].find(button => button.textContent.includes(wanted))?.click(), label);
    const openExport = async (project) => {
      await page.goto(`${base}/?agentId=bundle-design&project=${project}`, { waitUntil: 'networkidle2' });
      await page.waitForSelector('.project-item');
      await page.evaluate(name => [...document.querySelectorAll('.project-item')].find(item => item.textContent.includes(name)).querySelector('.row-kebab').click(), project[0].toUpperCase() + project.slice(1));
      await press('Export project');
      await page.waitForFunction(() => ['ready', 'warnings', 'blocked'].includes(document.querySelector('[data-bundle-state]')?.dataset.bundleState), { timeout: 20000 });
    };
    const fits = () => page.$eval('#modalRoot [role="dialog"]', dialog => dialog.scrollWidth <= dialog.clientWidth + 1);
    const picture = async (name) => { if (process.env.FLOWBOARD_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.FLOWBOARD_TEST_SCREENSHOTS, `${name}.png`) }); };

    console.log('# 1. export');
    await openExport('small');
    let dialog = await text('[data-bundle-state]');
    r.ok(/1\s*Design topics/.test(dialog) && /1\s*Topic images/.test(dialog), 'the export counts topics and images');
    const omitted = await text('[data-testid="bundle-design-omitted"]');
    r.ok(/design\/gone\.png \(D-001\): the file is not there/.test(omitted) && /design\/draft\.html \(D-001\): only images, Markdown files and the HTML prototypes in design\/assets\//.test(omitted), `it names what is missing, with the reason: ${JSON.stringify(omitted)}`);
    r.ok(dialog.includes('Results of design checks') && dialog.includes('Texts of earlier versions'), 'it says that results of checks and earlier texts are not included');
    r.ok(await fits(), 'long names do not make the dialog wider');
    await picture('export');
    await openExport('plain');
    dialog = await text('[data-bundle-state]');
    r.ok(!/design/i.test(dialog) && !dialog.includes('Topic images'), 'a project without topics shows nothing of it');

    for (const file of ['intern.md', 'old/draft.md']) {
      const target = path.join(projects, 'plain/design', file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, '# Not a topic\n');
    }
    await openExport('plain');
    dialog = await text('[data-bundle-state]');
    r.ok(/2 Markdown files in design\/ are not in this bundle.*design\/intern\.md, design\/old\/draft\.md/.test(dialog), `files in design/ that stay out are counted and named: ${JSON.stringify(dialog.slice(-300))}`);

    console.log('# 2. import');
    const bundle = path.join(work, 'small.flowboard.json');
    fs.writeFileSync(bundle, await (await fetch(`${base}/api/projects/small/export`)).text());
    const openImport = async (file) => {
      await page.goto(`${base}/?agentId=bundle-design`, { waitUntil: 'networkidle2' });
      await page.waitForSelector('.sidebar-new');
      if (page.viewport().width <= 900) await openProjectList(page);
      await page.click('.sidebar-new');
      await press('Import project');
      await page.waitForSelector('#project-bundle-file');
      await (await page.$('#project-bundle-file')).uploadFile(file);
    };
    for (const [width, height] of [[1400, 900], [390, 844]]) {
      await page.setViewport({ width, height });
      await openImport(bundle);
      await page.waitForSelector('[data-testid="import-review"]');
      const review = await text('[data-testid="import-review"]');
      r.ok(review.includes('design/gone.png') && review.includes('design/draft.html'), `${width}px: the preview names every missing image and file`);
      r.ok(review.includes('Results of design checks'), `${width}px: the preview says that results of checks do not travel`);
      r.ok(/Tasks refer to earlier versions of D-001 \(1\)/.test(await text('[data-testid="bundle-design-references"]')), `${width}px: and which texts are not there`);
      r.ok(await fits(), `${width}px: nothing is cut off at the side`);
      await picture(`import-${width}`);
    }
    await page.setViewport({ width: 1400, height: 900 });
    // T-543-21: bundles of test versions, with topics or their images in context/.
    const SECRET_NAME = 'Text of the bundle';
    for (const [name, change, sentence] of [
      ['topic', copy => { copy.files.find(file => file.path.startsWith('design/')).path = `context/D-001-${SECRET_NAME}.md`; delete copy.designImages; }, /The bundle names a design topic, but its file is not in design\//],
      ['image', copy => { copy.designImages.images[0].path = `context/design-assets/D-001/${SECRET_NAME}.png`; }, /An image of a design topic is not in design\//],
    ]) {
      const copy = JSON.parse(fs.readFileSync(bundle, 'utf8'));
      change(copy);
      const old = path.join(work, `${name}.flowboard.json`);
      fs.writeFileSync(old, JSON.stringify(copy));
      await openImport(old);
      await page.waitForSelector('[data-testid="import-preview-error"]');
      const review = await text('[data-testid="import-review"]');
      r.ok(sentence.test(review) && /Export the project again/.test(review), `a bundle with the ${name} elsewhere is refused in words: ${JSON.stringify(review.slice(-500))}`);
      r.ok(!review.includes(SECRET_NAME), 'and nothing of the bundle is in them');
    }
    await openImport(bundle);
    await page.waitForSelector('#import-target');
    await page.focus('#import-target');
    await page.$eval('#import-target', input => input.select());
    await page.type('#import-target', 'small-copy');
    await page.click('[data-testid="import-submit"]');
    await page.waitForSelector('[data-testid="import-success"]', { timeout: 15000 });
    r.ok((await must('GET', '/projects/small-copy/design/D-001')).version === 2, 'the imported topic has the version of the source');

    console.log('# 3. inside OpenClaw');
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base });
    const viaGateway = async (request) => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/')) return request.continue();
      const isRead = request.method() === 'GET';
      const contentType = request.headers()['content-type']?.split(';')[0];
      const answer = await adapter.passthrough({}, {
        path: url.pathname + url.search, method: request.method(),
        ...(isRead ? {} : { body: request.hasPostData() ? await request.fetchPostData() : undefined, contentType }),
      }, { allowWrite: !isRead });
      return request.respond({ status: answer.status, headers: answer.headers, body: answer.body });
    };
    const listener = request => viaGateway(request).catch(() => request.abort().catch(() => {}));
    await page.setRequestInterception(true);
    page.on('request', listener);
    await openExport('small');
    r.ok((await text('[data-bundle-state]')).includes('Topic images'), 'a small project can be exported there');
    await openExport('large');
    const hint = await text('[data-testid="gateway-limit-hint"]');
    r.ok(/at most 16 MB/.test(hint) && /the export does not work here/.test(hint) && /own dashboard/.test(hint), 'over 16 MB it says that the export does not work there, and names the other way');
    const address = await page.waitForSelector('[data-testid="gateway-limit-address"]').then(link => link.evaluate(element => element.href));
    r.ok(!(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes('Try again')))), 'it does not offer to try the same again');
    r.ok(await fits(), 'the hint fits');
    await picture('too-large');
    page.off('request', listener);
    await page.setRequestInterception(false);

    // The way it names: that address in a browser, then the project's menu.
    r.ok(new URL(address).port === new URL(base).port, `the address is that of the dashboard (${address})`);
    await page.goto(address, { waitUntil: 'networkidle2' });
    await openExport('large');
    const downloads = path.join(work, 'downloads');
    const client = await page.createCDPSession();
    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await press('Download project bundle');
    let file = null;
    for (let i = 0; i < 100 && !file; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
      file = fs.existsSync(downloads) && fs.readdirSync(downloads).find(name => name.endsWith('.json'));
    }
    const saved = file && JSON.parse(fs.readFileSync(path.join(downloads, file), 'utf8'));
    r.ok(saved?.designImages.images.length === 3 && fs.statSync(path.join(downloads, file)).size > 16 * MB, 'that way the export works, with every image');

    if (file) {
      // Interception does not carry a body this large, so the refusal of the
      // adapter, checked here, is given as its answer.
      const body = fs.readFileSync(path.join(downloads, file), 'utf8');
      const refusal = await adapter.passthrough({}, { path: '/api/projects/import/preview', method: 'POST', body, contentType: 'application/vnd.flowboard.project+json' }, { allowWrite: true });
      r.ok(refusal.status === 413 && JSON.parse(refusal.body).code === 'GATEWAY_BODY_TOO_LARGE', 'the import of it is refused there too');
      await page.setRequestInterception(true);
      page.on('request', request => (request.url().includes('/import/preview')
        ? request.respond({ status: refusal.status, headers: refusal.headers, body: refusal.body }) : request.continue()));
      await openImport(bundle);
      await page.waitForSelector('[data-testid="gateway-limit-address"]');
      r.ok(/the import does not work here/.test(await text('[data-testid="gateway-limit-hint"]')), 'and names the same way');
      await picture('import-too-large');
    }
  }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
  fs.rmSync(work, { recursive: true, force: true });
  if (result.skipped) r.skip(result.reason);
  r.done();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
