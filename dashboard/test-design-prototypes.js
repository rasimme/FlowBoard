'use strict';

/**
 * T-543-24 (ADR-0052): HTML prototypes of design topics without a browser. What is stored
 * and delivered, that no address runs one, and that nothing of the HTML ever reaches an
 * agent with a task. What the browser does with one is in the two e2e tests beside this.
 *
 * Run: node test-design-prototypes.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PROTOTYPE_MAX_BYTES, isHtml, isPrototypePath } = require('./design-prototypes.js');
const { createBundleDesign } = require('./project-bundle-design.js');
const { createBundle } = require('./project-bundle-schema.js');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');
const { withDesignApp } = require('./test-support/design-app.js');
const { png } = require('./test-support/images.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

process.exitCode = 1; // until the end is reached

const MARK = 'markofthehtmlcontent';
const HTML = `<!doctype html><title>Loans</title><p>${MARK}</p><script>document.title='ran'</script>`;
const FIXTURES = createCredentialFixtures('design-prototypes');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}
const topicText = (...files) => `# Loans\n\nThe goal.\n\n## Screens\n\n### List\n\nThe look.\n\n${files.map(file => `- file: [x](${file})`).join('\n')}\n`;
const sized = (size, start = '<!doctype html>') => Buffer.concat([Buffer.from(start), Buffer.alloc(size - start.length, 'a')]);
const upload = (app, filename, content, kind = 'prototypes') => app.api('POST', `/D-001/${kind}`, { filename, contentBase64: Buffer.from(content).toString('base64') });
const get = (app, file, kind = 'prototypes', id = 'D-001') => app.api('GET', `/${id}/${kind}?path=${encodeURIComponent(file)}`);
const put = (app, file, content) => {
  const target = path.join(app.topicsDir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
};

async function storing() {
  console.log('# 1. storing and delivering');
  await withDesignApp(async app => {
    app.write('D-001-a.md', topicText('assets/D-001/list.html', 'assets/D-001/full.html', 'assets/D-001/list.png', '../context/page.html', 'near.html', 'assets/D-001/link.html', 'assets/D-001/image.html'));
    const folder = path.join(app.topicsDir, 'assets/D-001');

    await check('an upload goes beside the images and comes back as it was', async () => {
      const answer = await upload(app, 'list.html', HTML);
      assert.equal(answer.status, 201, JSON.stringify(answer.body));
      assert.deepEqual(answer.body, { ok: true, path: 'assets/D-001/list.html', file: 'design/assets/D-001/list.html', mime: 'text/html', size: HTML.length, warnings: [] });
      await app.api('GET', '/D-001'); // its checksum is noted with the version, as for images
      const { status, body } = await get(app, 'assets/D-001/list.html');
      assert.equal(status, 200);
      assert.deepEqual([body.mime, body.size, body.replaced], ['text/html', HTML.length, false]);
      assert.equal(Buffer.from(body.contentBase64, 'base64').toString(), HTML);
    });
    await check(`${PROTOTYPE_MAX_BYTES} bytes arrive, one more is refused with what to do instead`, async () => {
      const full = sized(PROTOTYPE_MAX_BYTES);
      assert.equal((await upload(app, 'full.html', full)).status, 201);
      assert.ok(Buffer.from((await get(app, 'assets/D-001/full.html')).body.contentBase64, 'base64').equals(full));
      for (const size of [PROTOTYPE_MAX_BYTES + 1, 3 * PROTOTYPE_MAX_BYTES]) { // also where the body itself is too large
        const answer = await upload(app, 'over.html', sized(size));
        assert.deepEqual([answer.status, answer.body.code], [413, 'PROTOTYPE_TOO_LARGE']);
        assert.match(answer.body.error, /up to 5 MB\. Link the original instead and add images of its most important screens/);
      }
      assert.ok(!fs.existsSync(path.join(folder, 'over.html')));
      put(app, 'assets/D-001/full.html', sized(PROTOTYPE_MAX_BYTES + 1));
      const answer = await get(app, 'assets/D-001/full.html');
      assert.deepEqual([answer.status, answer.body.code, answer.body.contentBase64], [413, 'PROTOTYPE_TOO_LARGE', undefined]);
    });
    await check('an existing file is never replaced, and a name stands for one prototype', async () => {
      const taken = await upload(app, 'list.html', `${HTML}2`);
      assert.deepEqual([taken.status, taken.body.code, taken.body.suggestion], [409, 'ASSET_EXISTS', 'list-2.html']);
      assert.equal(fs.readFileSync(path.join(folder, 'list.html'), 'utf8'), HTML);
      fs.rmSync(path.join(folder, 'list.html'));
      assert.equal((await upload(app, 'list.html', `${HTML}2`)).status, 409, 'the topic knows another one under this name');
      assert.equal((await upload(app, 'list.html', HTML)).status, 201, 'the same one can come back');
    });
    await check('only HTML in UTF-8 is accepted, and never as an image', async () => {
      const before = fs.readdirSync(folder).sort();
      for (const content of [png(), 'plain text', '', Buffer.from(`\uFEFF${HTML}`, 'utf16le'), `${HTML}\0`, Buffer.from([0x3c, 0x70, 0x3e, 0xff, 0xfe])]) {
        const { status, body } = await upload(app, 'x.html', content);
        assert.ok([400, 415].includes(status) && ['PROTOTYPE_NOT_HTML', 'ASSET_CONTENT_INVALID'].includes(body.code), JSON.stringify(body));
      }
      assert.deepEqual([(await upload(app, 'x.html', HTML, 'assets')).body.code, (await upload(app, 'x.png', HTML, 'assets')).body.code], ['ASSET_NOT_IMAGE', 'ASSET_NOT_IMAGE']);
      assert.deepEqual(fs.readdirSync(folder).sort(), before);
      const named = await upload(app, 'Übersicht (neu).htm', HTML);
      assert.equal(named.body.path, 'assets/D-001/Ubersicht-neu.html');
      for (const filename of ['../x.html', '.x.html', '']) assert.equal((await upload(app, filename, HTML)).body.code, 'ASSET_NAME_INVALID');
    });
    await check('the address of images never gives HTML, and that of prototypes never an image', async () => {
      assert.equal((await upload(app, 'list.png', png(), 'assets')).status, 201);
      const asImage = await get(app, 'assets/D-001/list.html', 'assets');
      assert.deepEqual([asImage.status, asImage.body.code], [415, 'ASSET_NOT_IMAGE']);
      assert.ok(!JSON.stringify(asImage.body).includes(MARK));
      assert.equal((await get(app, 'assets/D-001/list.png')).body.code, 'PROTOTYPE_NOT_HTML');
      put(app, 'assets/D-001/image.html', png());
      assert.equal((await get(app, 'assets/D-001/image.html')).body.code, 'PROTOTYPE_NOT_HTML');
    });
    await check('only what the topic refers to is delivered, and only from the folder for it', async () => {
      const outside = path.join(app.projectsDir, 'p', 'context');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'page.html'), HTML);
      put(app, 'near.html', HTML);
      put(app, 'assets/D-001/unused.html', HTML);
      fs.symlinkSync(path.join(outside, 'page.html'), path.join(folder, 'link.html'));
      for (const [file, code] of [['../context/page.html', 'ASSET_NOT_FOUND'], ['near.html', 'PROTOTYPE_NOT_HTML'], ['assets/D-001/unused.html', 'ASSET_NOT_FOUND'], ['assets/D-001/link.html', 'ASSET_MISSING'],
        ['assets/D-001/../../near.html', 'PROTOTYPE_NOT_HTML'], ['D-001-a.md', 'ASSET_NOT_FOUND'], ['', 'ASSET_PATH_REQUIRED']]) {
        const { status, body } = await get(app, file);
        assert.deepEqual([body.code, body.contentBase64], [code, undefined], file);
        assert.ok(status >= 400);
      }
      assert.equal((await get(app, 'assets/D-001/list.html', 'prototypes', 'D-009')).status, 404);
    });
    await check('the topic names its prototypes with their size, and what is wrong with one', async () => {
      const { prototypes, images, warnings } = (await app.api('GET', '/D-001')).body;
      const of = name => prototypes.find(prototype => prototype.path === `assets/D-001/${name}`);
      assert.deepEqual(of('list.html'), { path: 'assets/D-001/list.html', size: HTML.length, replaced: false, problem: null });
      assert.match(of('full.html').problem, /^The file has 5\.1 MB\. Prototypes can have up to 5 MB\. Link the original/);
      assert.ok(prototypes.every(({ path: file }) => isPrototypePath(file)), JSON.stringify(prototypes));
      assert.ok(images.every(({ path: file }) => /\.(?:png|html)$/.test(file)) && !images.some(({ path: file }) => file.endsWith('list.html')), JSON.stringify(images));
      assert.ok(warnings.some(text => /"near\.html" is not shown: a prototype ends in \.html and lies in design\/assets\/D-001\//.test(text)), JSON.stringify(warnings));
    });
    await check('one that was replaced or removed outside FlowBoard is noticed', async () => {
      put(app, 'assets/D-001/list.html', `${HTML}3`);
      let topic = (await app.api('GET', '/D-001')).body;
      assert.equal(topic.prototypes[0].replaced, true);
      assert.ok(topic.warnings.some(text => /The prototype "assets\/D-001\/list\.html" was replaced/.test(text)));
      assert.equal((await get(app, 'assets/D-001/list.html')).body.replaced, true);
      fs.rmSync(path.join(folder, 'list.html'));
      topic = (await app.api('GET', '/D-001')).body;
      assert.equal(topic.prototypes[0].problem, 'The file is not there.');
      assert.ok(topic.warnings.some(text => /The prototype .* that this topic had is gone/.test(text)));
    });
    await check('an earlier version keeps its prototype', async () => {
      put(app, 'assets/D-001/list.html', HTML);
      app.age(10);
      app.write('D-001-a.md', topicText());
      assert.deepEqual((await app.api('GET', '/D-001')).body.prototypes, []);
      assert.equal((await app.api('GET', '/D-001?version=1')).body.prototypes[0].path, 'assets/D-001/list.html');
      assert.equal((await get(app, 'assets/D-001/list.html')).status, 200);
    });
  });
}

async function framePage() {
  console.log('# 2. the page prototypes run in');
  const { PLUGIN_FRAME_PATH, PROTOTYPE_FRAME_PATH, frameHeaders } = await import('./prototype-frame.mjs');
  await withIsolatedDashboard(async ({ base }) => {
    await check('the dashboard serves it with its own headers, and nothing of a project', async () => {
      const response = await fetch(base + PROTOTYPE_FRAME_PATH);
      const text = await response.text();
      assert.equal(response.status, 200);
      for (const [name, value] of Object.entries(frameHeaders("'self' https://web.telegram.org"))) assert.equal(response.headers.get(name), value, name);
      assert.equal(response.headers.get('x-frame-options'), null);
      assert.ok(text.includes('This page only works inside FlowBoard.'));
    });
    await check('it only answers to reading', async () => {
      const head = await fetch(base + PROTOTYPE_FRAME_PATH, { method: 'HEAD' });
      assert.deepEqual([head.status, await head.text(), head.headers.get('connection-allowlist')], [200, '', '()']);
      const post = await fetch(base + PROTOTYPE_FRAME_PATH, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
      assert.deepEqual([post.status, await post.text()], [405, '']);
    });
  }, { env: { FLOWBOARD_FRAME_ANCESTORS: '' } });
  await check('no header or frame gives a prototype more than scripts', () => {
    const { 'Content-Security-Policy': policy, 'Permissions-Policy': permissions, 'Connection-Allowlist': allowlist } = frameHeaders("'self'");
    assert.equal(allowlist, '()');
    assert.match(policy, /^sandbox allow-scripts; default-src 'none'; /);
    for (const directive of ["connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "object-src 'none'", "form-action 'none'", 'base-uri about:']) assert.ok(policy.includes(`; ${directive}`), directive);
    assert.ok(permissions.split(', ').every(entry => entry.endsWith('=()')));
    const sources = ['prototype-frame.mjs', 'src/components/design/TopicPrototype.jsx', 'src/hooks/usePrototype.js', 'src/utils/prototype.mjs'].map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
    const granted = [...sources.matchAll(/sandbox(?:=|', )["']([^"']*)["']/g)].map(match => match[1]);
    assert.deepEqual([...new Set(granted)], ['allow-scripts']);
    const allowed = [...sources.matchAll(/\ballow(?:=|', ?)(["'{][^"'}]*)/g)].map(match => match[1]);
    assert.deepEqual(allowed, ['"'], 'the frame passes no permission on');
    assert.doesNotMatch(sources, /userAgent/i, 'the browser is not guessed by its name');
    // Its name is shown, and only in the notice that nothing runs: nothing else asks for it.
    const asked = sources.split('\n').filter(line => /browserName/.test(line) && !/^import /.test(line)).map(line => line.trim());
    assert.deepEqual(asked, ["const details = INSTEAD[phase] ? ` (${reason || (phase === 'silent' ? 'no-answer' : 'no-proof')}, ${browserName()})` : '';"]);
  });
  await check('inside OpenClaw the plugin serves the same page, only to the Control UI', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../openclaw/feature-entry.js'), 'utf8');
    assert.match(source, /registerHttpRoute\?\.\(\{\s*path: PLUGIN_FRAME_PATH,\s*auth: 'plugin',\s*match: 'exact',\s*handler: \(req, res\) => serveFrame\(req, res, "'self'"\)/);
    assert.equal(PLUGIN_FRAME_PATH, '/plugins/flowboard/prototype-frame');
    assert.match(fs.readFileSync(path.join(__dirname, '../openclaw/native-ui/index.jsx'), 'utf8'), /setPrototypeFrame\(PLUGIN_FRAME_PATH\)/);
  });
  await check('only the page in the frame is listened to, and only what it has to say', async () => {
    const { readMessage } = await import('./src/utils/prototype.mjs');
    const contentWindow = {};
    const read = (data, more = {}) => readMessage({ source: contentWindow, origin: 'null', data, ...more }, { contentWindow });
    const ready = { type: 'flowboard:prototype', state: 'ready', isolated: true };
    assert.deepEqual(read(ready), { state: 'ready', isolated: true });
    assert.deepEqual(read({ type: 'flowboard:prototype', state: 'shown', more: 1 }), { state: 'shown' });
    // The reason is only for the notice, and only one of those known.
    assert.deepEqual(read({ ...ready, isolated: false, reason: 'no-webrtc' }), { state: 'ready', isolated: false, reason: 'no-webrtc' });
    assert.deepEqual(read({ ...ready, isolated: false, reason: 'call this number' }), { state: 'ready', isolated: false });
    assert.deepEqual(read({ ...ready, reason: 'no-report' }), { state: 'ready', isolated: true });
    for (const [data, more] of [[ready, { source: {} }], [ready, { source: null }], [ready, { origin: 'http://127.0.0.1' }], [{ ...ready, isolated: 'true' }], [{ ...ready, type: 'x' }], [{ ...ready, state: 'x' }], [null], ['ready'], [undefined]]) {
      assert.equal(read(data, more), null, JSON.stringify([data, more]));
    }
    assert.equal(readMessage({ source: null, origin: 'null', data: ready }, null), null);
  });
  await check('the notice names the browser by what it says of itself', async () => {
    const { browserName } = await import('./src/utils/browserName.mjs');
    const chromium = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
    assert.deepEqual([`${chromium} Edg/159.0.0.0`, `${chromium} OPR/142.0.0.0`, chromium, 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0', 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15', ''].map(says => browserName(says)),
      ['Edge 159', 'Opera 142', 'Chrome 159', 'Firefox 162', 'Safari 27', 'unknown browser']);
  });
  await check('the first image of an element stands for its prototype', async () => {
    const { picturesOf } = await import('./src/utils/prototype.mjs');
    const file = name => ({ label: 'file', name, path: name, kind: /png$/.test(name) ? 'image' : 'file' });
    const prototypes = [{ path: 'a.html', size: 1, replaced: false, problem: null }];
    const shown = picturesOf([file('a.html'), file('1.png'), file('2.png'), file('x.pen')], { images: [], prototypes });
    assert.deepEqual([shown.images.map(image => image.path), shown.prototypes.map(prototype => [prototype.path, prototype.preview.path])], [['2.png'], [['a.html', '1.png']]]);
    assert.equal(picturesOf([file('a.html')], { images: [], prototypes }).prototypes[0].preview, null);
    assert.deepEqual(picturesOf([file('1.png'), file('x.html')], { images: [], prototypes }).images.length, 1, 'other HTML changes nothing');
  });
}

async function agents() {
  console.log('# 3. agents get a link, never the HTML');
  await check('an HTML document is recognized by its name, or by how it begins', () => {
    for (const [name, text] of [['a.html', ''], ['a.HTM', ''], ['a.xhtml', ''], ['a.shtml', ''], ['a.html.txt', ''], ['a.mht', ''], ['a.mhtml', ''],
      ['a.md', '<!DOCTYPE html>'], ['a.md', '\uFEFF\n <html lang="en">'], ['a.md', '<!-- x -->\n<!doctype html>'], ['a.txt', '<?xml version="1.0"?><html>'],
      ['a.md', '<head><title>x</title>'], ['a.md', '<BODY class="x">Loans'], ['a.md', '<style>\nh1 { color: red }\n</style>'], ['a.md', '<script> run() </script>'], ['a.md', '<script/src=x>'], ['a.md', '<meta charset="utf-8">'],
      ['a.md', `<!-- ${'x'.repeat(50000)} -->\n<!-- y -->\n<?xml version="1.0"?>\n<!-->\n<html>`]]) assert.ok(isHtml([name], text), name + text.slice(0, 80));
    for (const mark of ['', '\uFEFF']) {
      const bytes = Buffer.from(`${mark}<!doctype html><title>Größe</title>`, 'utf16le');
      for (const encoded of [bytes, Buffer.from(bytes).swap16()]) assert.ok(isHtml(['a.md'], encoded.toString('utf8')), 'UTF-16');
    }
  });
  await check('Markdown is not taken for HTML, however it begins', () => {
    for (const text of ['# Goal\n\n<html>', '<details>\n<summary>More</summary>\n\ntext\n</details>', '<!-- planned by team -->\n\n# Goal\n\n<body>', '<!-- never closed\n<html>', '```html\n<!doctype html>\n<html></html>\n```',
      '<header>Goal</header>', '<metadata>', '<p align="center">Goal</p>\n\n# Goal', '<!doctype html> is missing in the export.', '<head> needs a title, <body> does not.', '<body>, <head> and so on', '<style>: remove it', 'The end is missing: <html>', '<html>.',  '<https://example.org>', '---\ntitle: x\n---\n<html>', '', Buffer.from('\uFEFF# Goal\n\n<html>', 'utf16le').toString('utf8')]) assert.ok(!isHtml(['a.md'], text), text);
    // In doubt it is HTML (T-543-26): a mark that belongs to the code, or an end tag anywhere.
    for (const text of ['<style>:root{--a:1px}', '<script>;(() => {})()', '<style>.a{}</style>', '<body>, <head> and `</body>`', '<body> must scroll.\n\n```\n</div>\n```', '<body>\nmust scroll.']) assert.ok(isHtml(['a.md'], text), text);
    for (const name of ['html.md', 'html/a.md', 'a.html.md', 'whtml', 'a.txt']) assert.ok(!isHtml([name], 'x'), name);
  });
  await check('and that takes no time that grows faster than the file', () => {
    const size = 4 * 1024 * 1024;
    const started = performance.now();
    for (const part of ['<!--', '<!-- -->', '<?', '<?>', ' ', '-', '\0', '<!doctype ', '<html ', '\uFFFD']) for (const start of ['', '<!--', '<html', '<!doctype ']) isHtml(['a.md'], start + part.repeat(size / part.length));
    const took = performance.now() - started;
    assert.ok(took < 20000, `${Math.round(took)} ms for 40 files of 4 MB`); // about 2 seconds; one step that looks back would take hours
  });
  await withIsolatedDashboard(async ({ api, base, projectsDir }) => {
    const ok = async (...request) => { const { status, body } = await api(...request); assert.ok(status < 300, `${request[1]}: ${JSON.stringify(body).slice(0, 400)}`); return body; };
    const text = async (url) => { const response = await fetch(`${base}/api${url}`); assert.equal(response.status, 200, url); return response.text(); };
    await ok('POST', '/projects', { name: 'p' });
    const topic = await ok('POST', '/projects/p/design', { title: 'Loans', content: topicText('assets/D-001/list.html', 'assets/D-001/list.png') });
    const send = (kind, filename, bytes) => ok('POST', `/projects/p/design/D-001/${kind}`, { filename, contentBase64: Buffer.from(bytes).toString('base64') });
    await send('prototypes', 'list.html', HTML);
    await send('assets', 'list.png', png());
    const write = (file, content) => { const target = path.join(projectsDir, 'p', file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };
    const specs = {
      'context/page.html': HTML,
      'specs/draft.md': HTML,
      'specs/part.md': `<style>p{color:red}</style><p>${MARK}</p>`,
      'specs/comment.md': `<!-- ${'x'.repeat(3000)} -->${HTML}`,
      'specs/utf16.md': Buffer.from(`\uFEFF${HTML}`, 'utf16le'),
    };
    for (const [file, content] of Object.entries(specs)) write(file, content);
    fs.symlinkSync('page.html', path.join(projectsDir, 'p/context/named.md'));
    const task = async (title, more) => (await ok('POST', '/projects/p/tasks', { title, status: 'open', ...more })).task;
    const withTopic = await task('With a topic', { design: { topic: 'D-001' } });
    const linked = [];
    for (const file of [...Object.keys(specs), 'context/named.md']) {
      const { id } = await task(`Linked to ${file}`);
      await ok('PUT', `/projects/p/tasks/${id}`, { specFile: file });
      linked.push({ id, file });
    }
    const child = await task('Below one', { parentId: linked[0].id });
    const second = await ok('GET', '/projects/p/design/D-001');
    await ok('PUT', '/projects/p/design/D-001', { content: second.content.replace('The look.', 'Another look.'), expectedRevision: topic.revision });

    const claimed = await ok('POST', `/projects/p/tasks/${withTopic.id}/claim`, { agent: 'worker' });
    await check('the assignment has title, place and size of a prototype, and no address of it', () => {
      const { design } = claimed.assignment;
      assert.deepEqual(design.prototypes, [{ title: 'List', file: 'design/assets/D-001/list.html', path: path.join(projectsDir, 'p/design/assets/D-001/list.html'), size: HTML.length }]);
      assert.deepEqual(design.screens.map(({ file }) => file), ['design/assets/D-001/list.png']);
      assert.ok(!JSON.stringify(claimed).includes('/prototypes'));
    });
    await check('a spec that is HTML, by name, content or link, is only named with its size', async () => {
      for (const { id, file } of linked) {
        const { assignment, context } = JSON.parse(await text(`/projects/p/tasks/${id}/handoff?format=json`));
        const { spec } = assignment;
        assert.deepEqual([spec.file, spec.html, spec.truncated, spec.size], [file, true, false, Buffer.byteLength(specs[file] ?? HTML)]);
        assert.match(spec.content, /this spec is an HTML file of \d KB and is not included\. Search .* for single places/);
        assert.ok(!JSON.stringify(context ?? '').includes(MARK));
      }
      const { spec } = JSON.parse(await text(`/projects/p/tasks/${child.id}/handoff?format=json`)).assignment.parent;
      assert.equal(spec.html, true);
    });
    await check('the mark in the HTML is in nothing an agent gets', async () => {
      const answers = { claim: JSON.stringify(claimed) };
      for (const { id } of [withTopic, child, ...linked]) {
        for (const query of ['', '?format=json']) answers[`handoff ${id}${query}`] = await text(`/projects/p/tasks/${id}/handoff${query}`);
      }
      for (let n = 0; n < 3; n++) {
        const started = await ok('POST', '/workflows/start', { project: 'p', agent: `starter-${n}` });
        assert.ok(started.assignment, JSON.stringify(started));
        answers[`start ${started.assignment.id}`] = JSON.stringify(started);
      }
      for (const url of ['/projects/p/design', '/projects/p/design/D-001', '/projects/p/design/D-001?version=1', '/projects/p/design/D-001/changes?from=1', '/projects/p/bootstrap', '/projects/p/bootstrap?rules=full',
        '/projects/p/rules/design', '/projects/p/tasks', '/projects/p/files', '/projects/p/files?includeHidden=true', `/search?q=${MARK.slice(0, 12)}`, '/projects/p/questions', '/dashboard/snapshot/v1?project=p']) answers[url] = await text(url).catch(error => { if (url.includes('snapshot')) return ''; throw error; });
      for (const [name, answer] of Object.entries(answers)) assert.ok(!answer.replaceAll(/\\u0000|\0/g, '').includes(MARK) && !answer.includes(Buffer.from(HTML).toString('base64').slice(0, 60)), name);
      assert.match(answers[`handoff ${withTopic.id}`], /### Prototypes\nHTML files, here only as links\. Text and images count\.[\s\S]*> {3}path: .*list\.html\n> {3}size: \d+ bytes/);
    });
    await check('a deleted project keeps its prototypes in the trash, and has them again when it is restored', async () => {
      await ok('PUT', '/projects/p', { archived: true });
      const response = await fetch(`${base}/api/projects/p?confirm=p&hardDelete=true`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } });
      assert.ok(response.ok, await response.text());
      const folder = fs.readdirSync(path.join(projectsDir, '.trash')).find(name => name.startsWith('p-'));
      assert.equal(fs.readFileSync(path.join(projectsDir, '.trash', folder, 'design/assets/D-001/list.html'), 'utf8'), HTML);
      await ok('POST', '/projects/p/restore', {});
      const { prototypes } = await ok('GET', '/projects/p/design/D-001');
      assert.deepEqual([prototypes[0].size, prototypes[0].replaced], [HTML.length, false]);
    });
  });
  await withIsolatedDashboard(async ({ base }) => {
    await check('without signing in there is no HTML, and the page for prototypes has none', async () => {
      const url = '/api/projects/p/design/D-001/prototypes';
      for (const [method, query, body] of [['GET', '?path=assets%2FD-001%2Flist.html'], ['POST', '', '{}']]) {
        const response = await fetch(`${base}${url}${query}`, { method, body, headers: { 'Content-Type': 'application/json' } });
        assert.ok([401, 403].includes(response.status), `${method} ${response.status}`);
      }
      assert.equal((await fetch(`${base}/prototype-frame`)).status, 200);
    });
  }, { env: { AUTH_ALWAYS: 'true', TELEGRAM_BOT_TOKEN: FIXTURES.botToken, FLOWBOARD_TELEGRAM_AGENT_IDS: 'main', ALLOWED_USER_IDS: '1' } });
}

async function bundles() {
  console.log('# 4. project bundles');
  await withIsolatedDashboard(async ({ api, base, projectsDir }) => {
    const ok = async (...request) => { const { status, body } = await api(...request); assert.ok(status < 300, `${request[1]}: ${JSON.stringify(body).slice(0, 600)}`); return body; };
    const send = async (url, bundle) => {
      const response = await fetch(`${base}/api/projects/import${url}`, { method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json' }, body: JSON.stringify(bundle) });
      return { status: response.status, body: await response.json() };
    };
    await ok('POST', '/projects', { name: 'p' });
    const folder = path.join(projectsDir, 'p/design/assets/D-001');
    fs.mkdirSync(folder, { recursive: true });
    const full = sized(PROTOTYPE_MAX_BYTES);
    const files = { 'list.html': HTML, 'full.html': full, 'over.html': sized(PROTOTYPE_MAX_BYTES + 1), 'text.html': 'plain text', 'key.html': `<p>${FIXTURES.githubToken}</p>`, 'embedded.html': `<img src="data:image/png;base64,${'sk'}AAAA/ghp_${'A'.repeat(30)}">`.replace('_', '/'), 'list.png': png() };
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), content);
    fs.writeFileSync(path.join(projectsDir, 'p/design/D-001-loans.md'), topicText(...Object.keys(files).filter(name => name !== 'embedded.html').map(name => `assets/D-001/${name}`)));
    const bundle = await ok('GET', '/projects/p/export');
    const names = bundle.designImages.images.map(image => path.basename(image.path));
    await check('prototypes come along; what does not is named with the reason', () => {
      assert.deepEqual(names, ['embedded.html', 'full.html', 'list.html', 'list.png']);
      assert.deepEqual(bundle.designImages.omitted.map(entry => [path.basename(entry.path), entry.reason]), [['key.html', 'SENSITIVE'], ['over.html', 'PROTOTYPE_TOO_LARGE'], ['text.html', 'NOT_HTML']]);
      assert.ok(!JSON.stringify(bundle).includes(FIXTURES.githubToken));
    });
    await check('the import writes them as they were, and the topic shows them', async () => {
      const shown = await send('/preview?targetName=copy', bundle);
      assert.equal(shown.status, 200, JSON.stringify(shown.body).slice(0, 600));
      const answer = await send('?targetName=copy', bundle);
      assert.equal(answer.status, 201, JSON.stringify(answer.body).slice(0, 600));
      assert.ok(fs.readFileSync(path.join(projectsDir, 'copy/design/assets/D-001/full.html')).equals(full));
      const { prototypes } = await ok('GET', '/projects/copy/design/D-001');
      assert.deepEqual(prototypes.filter(({ problem }) => !problem).map(({ path: file }) => path.basename(file)), ['list.html', 'full.html']);
    });
    for (const [what, name, content, code] of [
      ['an image under the name of a prototype', 'design/assets/D-001/list.html', png(), 'PROTOTYPE_NOT_HTML'],
      ['HTML under the name of an image', 'design/assets/D-001/list.png', HTML, 'ASSET_NOT_IMAGE'],
      ['HTML in another place', 'design/list.html', HTML, 'PATH_INVALID'],
      ['HTML that leads out', 'design/assets/D-001/../../../list.html', HTML, null],
      ['one over the limit', 'design/assets/D-001/list.html', sized(PROTOTYPE_MAX_BYTES + 1), 'PROTOTYPE_TOO_LARGE'],
    ]) {
      await check(`a bundle from outside with ${what} is refused, and nothing is created`, async () => {
        const bad = JSON.parse(JSON.stringify(bundle));
        bad.designImages.images = [{ path: name, encoding: 'base64', content: Buffer.from(content).toString('base64') }];
        const { status, body } = await send('/preview?targetName=bad', bad);
        assert.equal(status, 422, JSON.stringify(body).slice(0, 300));
        if (code) assert.ok(body.errors.some(error => error.code === code), JSON.stringify(body.errors));
        assert.equal((await send('?targetName=bad', bad)).status, 422);
        assert.ok(!fs.existsSync(path.join(projectsDir, 'bad')));
      });
    }
  });
  await withDesignApp(async app => {
    await check('where there is not room for all, images go before prototypes, and what stays out is named', async () => {
      app.write('D-001-a.md', topicText('assets/D-001/a.html', 'assets/D-001/z.png'));
      put(app, 'assets/D-001/a.html', sized(40000));
      put(app, 'assets/D-001/z.png', png({ size: 40000 }));
      const design = createBundleDesign({ projectsDir: app.projectsDir, reader: app.reader, images: app.images, limits: { bundleBytes: 70000 } });
      await design.ready();
      const bundle = createBundle({ project: { slug: 'p', displayName: 'P', taskDiscipline: 'list' }, files: [{ path: 'design/D-001-a.md', content: fs.readFileSync(path.join(app.topicsDir, 'D-001-a.md'), 'utf8') }] });
      await design.addImages('p', bundle);
      assert.deepEqual(bundle.designImages.images.map(({ path: name }) => name), ['design/assets/D-001/z.png']);
      assert.deepEqual(bundle.designImages.omitted, [{ path: 'design/assets/D-001/a.html', topic: 'D-001', reason: 'NO_ROOM' }]);
    });
  });
}

(async () => {
  await storing();
  await framePage();
  await agents();
  await bundles();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
