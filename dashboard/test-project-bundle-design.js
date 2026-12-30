'use strict';

/**
 * T-543-8: design topics in project bundles. Versions, images and the references
 * of tasks travel; whatever does not is named; a bundle from outside is not
 * trusted; the previous release still accepts it.
 *
 * Run: node test-project-bundle-design.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const zlib = require('node:zlib');
const Database = require('libsql');
const { MAX_ADOPTED_VERSION } = require('./design-versions.js');
const { stateOf } = require('./design-files.js');
const { createBundleDesign, scanImage } = require('./project-bundle-design.js');
const { canonicalJson, canonicalPieces, createBundle, sha256, sha256Canonical, toPortableTask } = require('./project-bundle-schema.js');
const { toPortableHistoryFromEvents } = require('./project-bundle-export.js');
const { sameTaskSemantics } = require('./project-bundle-import.js');
const { redactSensitiveContent, scanSensitiveContent } = require('./project-bundle-secrets.js');
const { validateBundle } = require('./project-bundle-validator.js');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');
const { withDesignApp } = require('./test-support/design-app.js');
const { jpeg, png, usualJpeg, webp } = require('./test-support/images.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const previous = {
  ...require('./test-fixtures/bundle-5.4.3/project-bundle-schema.js'),
  ...require('./test-fixtures/bundle-5.4.3/project-bundle-import-preview.js'),
  ...require('./test-fixtures/bundle-5.4.3/project-bundle-secrets.js'),
};

process.exitCode = 1; // until the end is reached

const MB = 1024 * 1024;
const TOKEN = createCredentialFixtures('project-bundle-design').githubToken;

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}

const topicText = (title, files, extra = '') => `# ${title}\n\nThe goal.\n\n## Screens\n\n### Counter list\n\nThe look.\n\n${files.map(file => `- file: [x](${file})`).join('\n')}\n${extra}`;
/** A PNG with a text in it, as programs write their comments. */
function pngSaying(text) {
  const image = png();
  const body = Buffer.concat([Buffer.from('tEXtComment\0', 'latin1'), Buffer.from(text, 'latin1')]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
  return Buffer.concat([image.subarray(0, 33), chunk, image.subarray(33)]);
}

/** The usual JPEG with a text, in a comment or right beside its code tables. */
function jpegSaying(text, place) {
  const bytes = usualJpeg();
  const said = Buffer.from(text, 'latin1');
  if (place === 'comment') {
    const head = Buffer.from([0xff, 0xfe, 0, said.length + 2]);
    return Buffer.concat([bytes.subarray(0, 2), head, said, bytes.subarray(2)]);
  }
  const table = bytes.indexOf('456789:CDEFGHIJ', 0, 'latin1');
  const at = place === 'before' ? table : bytes.indexOf('stuvwxyz', table, 'latin1') + 'stuvwxyz'.length;
  return Buffer.concat([bytes.subarray(0, at), said, bytes.subarray(at)]);
}

async function ok(answer, status = 200) {
  const { status: got, body } = await answer;
  assert.equal(got, status, JSON.stringify(body).slice(0, 600));
  return body;
}
async function send(ctx, url, bundle, headers = {}) {
  const response = await fetch(`${ctx.base}/api/projects/import${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.flowboard.project+json', ...headers },
    body: typeof bundle === 'string' ? bundle : JSON.stringify(bundle),
  });
  return { status: response.status, body: await response.json() };
}
const preview = (ctx, bundle, target = 'copy') => send(ctx, `/preview?targetName=${target}`, bundle);
const importAs = (ctx, bundle, target, query = '', headers) => send(ctx, `?targetName=${target}${query}`, bundle, headers);
const putFile = (ctx, project, file, content) => {
  const target = path.join(ctx.projectsDir, project, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
};
const taskOf = async (ctx, project, id) => (await ok(ctx.api('GET', `/projects/${project}/tasks/${id}`))).task;
const topicOf = (ctx, project, id) => ok(ctx.api('GET', `/projects/${project}/design/${id}`));
async function change(ctx, project, id, content) {
  const { revision } = await topicOf(ctx, project, id);
  return ok(ctx.api('PUT', `/projects/${project}/design/${id}`, { content, expectedRevision: revision }));
}
const rowsOf = (ctx, sql, ...values) => {
  const db = new Database(ctx.dbPath);
  try { return db.prepare(sql).all(...values); } finally { db.close(); }
};

/** A bundle made by hand. Its form is right unless `extra` says otherwise. */
const craft = ({ design = { topic: 'D-001', version: 2, pinned: false }, text = topicText('Loans', ['assets/D-001/list.png']), files = [], images, omitted = [], designTopics = [{ id: 'D-001', version: 2 }], slug = 'crafted' } = {}) => createBundle({
  project: { slug, displayName: 'Crafted', description: '', taskDiscipline: 'list' },
  tasks: [{
    id: 'T-001', title: 'A task', status: 'open', priority: 'medium', created: '2026-08-01', completed: null,
    enteredStatusAt: '2026-08-01T10:00:00.000Z', order: null, workState: 'working', design,
  }],
  files: [...(text === null ? [] : [{ path: 'design/D-001-loans.md', content: text }]), ...files],
  designTopics,
  ...(images || omitted.length ? { designImages: { images: images || [], omitted } } : {}),
}, { bundleId: 'crafted', createdAt: '2026-08-26T10:00:00.000Z' });
const image = (name, bytes = png()) => ({ path: name, encoding: 'base64', content: Buffer.isBuffer(bytes) ? bytes.toString('base64') : bytes });
// Changes what createBundle would not let through, and signs it again.
function tamper(bundle, fn) {
  const copy = JSON.parse(JSON.stringify(bundle));
  fn(copy);
  const { manifest, ...payload } = copy;
  manifest.checksums.payload = sha256(canonicalJson(payload));
  return copy;
}

async function units() {
  console.log('# 1. versions that come from another installation');
  await withDesignApp(async app => {
    const topic = (topicId, version, text = `# ${topicId}\n`) => ({ topicId, version, state: stateOf(Buffer.from(text)) });
    const all = () => app.sql('SELECT project, topic, version, source FROM design_versions ORDER BY project, topic, version').map(row => Object.values(row).join(' '));
    await check('the number is recorded with the text, and the next change counts on', async () => {
      app.versions.adopt('p', [topic('D-001', 7)]);
      app.write('D-001-a.md', '# D-001\n');
      assert.equal((await app.api('GET', '/D-001')).body.version, 7);
      app.write('D-001-a.md', '# D-001\n\nMore.\n');
      assert.equal((await app.api('GET', '/D-001')).body.version, 8, 'an edit right after the import is a version of its own');
    });
    await check('only a whole number from 1 to a million is accepted, and then nothing is written', async () => {
      const before = all();
      for (const version of [0, -1, 1.5, NaN, Infinity, '3', null, undefined, MAX_ADOPTED_VERSION + 1, Number.MAX_SAFE_INTEGER, 1e300]) {
        assert.throws(() => app.versions.adopt('p', [topic('D-002', 1), topic('D-003', version)]), { code: 'VERSION_NOT_ADOPTED' }, String(version));
      }
      assert.throws(() => app.versions.adopt('p', [topic('D-002', 1), topic('D-002', 2)]), { code: 'VERSION_NOT_ADOPTED' });
      assert.deepEqual(all(), before);
    });
    await check('versions that are there stay as they are: the same one is accepted again, another is not', async () => {
      app.versions.adopt('q', [topic('D-001', 4)]);
      const before = all();
      app.versions.adopt('q', [topic('D-001', 4)]);
      for (const other of [topic('D-001', 9), topic('D-001', 2), topic('D-001', 4, '# Another\n')]) {
        assert.throws(() => app.versions.adopt('q', [topic('D-005', 1), other]), { code: 'VERSION_NOT_ADOPTED' });
      }
      assert.deepEqual(all(), before, 'also nothing of what came with it');
    });
    await check('if they cannot be stored, none is', async () => {
      const before = all();
      await app.withoutCommit(() => assert.throws(() => app.versions.adopt('p', [topic('D-006', 1), topic('D-007', 1)]), { code: 'VERSIONS_UNAVAILABLE' }));
      assert.deepEqual(all(), before);
    });
  });

  console.log('# 2. the form of a bundle');
  await check('a reference travels field by field: results of checks and later fields stay behind', () => {
    const task = design => toPortableTask({ id: 'T-001', title: 'T', design }).design;
    assert.deepEqual(task({ topic: 'D-001', version: 3, element: 'a', pinned: true, result: 'deviates', lastCheck: { note: 'x' }, state: 'checked' }),
      { topic: 'D-001', version: 3, element: 'a', pinned: true });
    assert.equal(task({ topic: 'D-001', version: 3, pinned: true, inheritedFrom: 'T-000' }), undefined, 'an inherited one is inherited again');
    assert.deepEqual(task({ topic: 'D-001', version: MAX_ADOPTED_VERSION + 1, pinned: true }), { topic: 'D-001', version: null, pinned: false });
    assert.equal('design' in toPortableTask({ id: 'T-001', title: 'T', design: null }), false);
  });
  await check('checksums over images are those the previous release calculates', () => {
    const bundle = craft({ images: [image('design/assets/D-001/list.png'), image('design/"q".png')] });
    assert.equal(canonicalPieces(bundle).join(''), canonicalJson(bundle));
    assert.equal(sha256Canonical(bundle), previous.sha256(previous.canonicalJson(bundle)));
    assert.equal(bundle.manifest.checksums.payload, previous.sha256(previous.payloadForChecksum(bundle)));
  });
  await check('a bundle without topics is what it was before', () => {
    const input = { project: { slug: 'plain', displayName: 'Plain', taskDiscipline: 'list' }, tasks: [{ id: 'T-001', title: 'T', design: null }], files: [{ path: 'design/A.md', content: 'x' }] };
    const options = { bundleId: 'same', createdAt: '2026-08-26T10:00:00.000Z' };
    assert.deepEqual(createBundle(input, options), previous.createBundle(input, options));
  });
  await check('credentials are found and redacted exactly as before', () => {
    // Pieces of what the rules look for, put together at random but always alike.
    const pieces = ['eyJ', 'eyJabcdefghij', '.', '-', '_', 'a', 'A1b2C3d4E5', '-eyJ', ' ', '\n', 'é', '-----BEGIN ', 'RSA ', 'PRIVATE KEY-----', '-----END ',
      '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', 'x'.repeat(19), 'x'.repeat(20), '==', 'Bearer ', 'sk-proj-', 'ghp_', '123456:', 'AIza', 'xoxb-', 'https://u:', '@', 'password', '= '];
    let seed = 543;
    const random = below => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % below; };
    const marker = code => `[REDACTED: ${code}]`;
    const before = text => previous.RULES.reduce((current, { code, pattern }) => current
      .replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), marker(code)), text);
    let found = 0;
    for (let i = 0; i < 20000; i += 1) {
      const from = [pieces.slice(0, 11), pieces.slice(5, 19), pieces][i % 3];
      const text = Array.from({ length: 3 + random(22) }, () => from[random(from.length)]).join('');
      const findings = scanSensitiveContent(text);
      assert.deepEqual(findings, previous.scanSensitiveContent(text), JSON.stringify(text));
      assert.equal(redactSensitiveContent(text, marker), before(text), JSON.stringify(text));
      found += findings.length;
    }
    assert.ok(found > 1000, `the texts have to contain some: ${found}`);
  });
  await check('no prepared text makes the search or the redaction take more than linear time', () => {
    // Milliseconds each if linear, hours if not. So the limit says nothing about
    // how busy this computer is, and a process of its own can be stopped.
    const work = `const { redactSensitiveContent: redact, scanSensitiveContent: scan } = require('./project-bundle-secrets.js');
      const key = '-----BEGIN PRIVATE KEY-----' + 'A'.repeat(30) + '-----END PRIVATE KEY-----';
      for (const start of ['', key, 'eyJabcdefghij.abcdefghij.abcdefghij ']) {
        for (const piece of ['-eyJ', '-eyJabcdefghij', 'eyJabcdefghij.', '-eyJabcdefghij.abcdefghij', '-----BEGIN PRIVATE KEY-----', '-----BEGIN ', '-----END ', 'PRIVATE KEY',
          'Bearer ', 'Bearer', '=', ' ', '-', '-sk-ant-a', '-sk-', 'ghp_', '123456:', '-AIza', '-xoxb-', 'npm_', '-pypi-', 'http://', 'http://a:', 'token', 'token ', 'token:', 'secret= ']) {
          const text = start + piece.repeat(4e6 / piece.length);
          scan(text);
          redact(text, () => '');
        }
      }`;
    const { status, signal, stderr } = spawnSync(process.execPath, ['-e', work], { cwd: __dirname, timeout: 180000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.deepEqual([status, signal], [0, null], stderr);
  });
  await check('results of design checks do not travel in the history, everything else does', () => {
    const design = { topic: 'D-001', version: 2, result: 'deviates' };
    const event = (_eventRowId, taskId, body, more = {}) => ({ _eventRowId, taskId, type: 'comment', kind: 'comment', body, createdAt: '2026-08-01T10:00:00.000Z', authorLabel: 'maker', ...more });
    const events = [
      event(1, 'T-001', 'An ordinary comment'),
      event(2, 'T-001', 'An ordinary question', { kind: 'question' }),
      event(3, 'T-001', 'CHECK deviates', { kind: 'question', design }),
      event(4, 'T-001', 'An ordinary answer', { kind: 'answer', questionEventRowId: 2, authorLabel: 'system' }),
      event(5, 'T-001', 'CHECK outdated', { kind: 'answer', questionEventRowId: 3, authorLabel: 'system' }),
      event(6, 'T-002', 'Change the design', { kind: 'answer', questionEventRowId: 3, authorLabel: 'person' }),
      event(7, 'T-001', 'CHECK matches', { design: { ...design, result: 'matches' } }),
      { ...event(8, 'T-001'), type: 'checkpoint', message: 'A checkpoint' },
    ];
    const { comments, checkpoints } = toPortableHistoryFromEvents(events);
    assert.deepEqual(comments.map(({ taskId, body, kind, authorLabel }) => [taskId, body, kind, authorLabel]), [
      ['T-001', 'An ordinary comment', 'comment', 'maker'], ['T-001', 'An ordinary question', 'question', 'maker'],
      ['T-001', 'An ordinary answer', 'answer', 'system'], ['T-002', 'Change the design', 'comment', 'person'],
    ]);
    assert.equal(comments[2].questionId, comments[1].id);
    assert.equal('questionId' in comments[3], false);
    assert.deepEqual(checkpoints.map(({ message }) => message), ['A checkpoint']);
    const bundle = createBundle({ ...craft(), tasks: ['T-001', 'T-002'].map(id => ({ ...craft().tasks[0], id })), history: { comments, checkpoints } }, { includeHistory: true });
    assert.deepEqual(validateBundle(bundle).errors, []);
    const plain = events.filter(({ design: result, questionEventRowId }) => !result && questionEventRowId !== 3);
    assert.deepEqual(toPortableHistoryFromEvents(plain).comments, comments.slice(0, 3), 'without results nothing changes');
  });
  await check('a key at the very beginning or end of a text in an image is found, whatever stands beside it', () => {
    const with0 = (...parts) => Buffer.concat(parts.map(part => (Buffer.isBuffer(part) ? part : Buffer.from(part, 'latin1'))));
    const size16 = value => Buffer.from([value >> 8, value & 255]);
    const jpegWith = (marker, content) => {
      const bytes = usualJpeg();
      return with0(bytes.subarray(0, 2), Buffer.from([0xff, marker]), size16(content.length + 2), content, bytes.subarray(2));
    };
    const pngWith = (type, content) => {
      const head = Buffer.alloc(4);
      head.writeUInt32BE(content.length);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(zlib.crc32(with0(type, content)) >>> 0);
      return with0(png().subarray(0, 33), head, type, content, crc, png().subarray(33));
    };
    const webpWith = (type, content) => {
      const head = Buffer.alloc(4);
      head.writeUInt32LE(content.length);
      const padding = Buffer.alloc(content.length % 2);
      const bytes = with0(webp(), type, head, content, padding, 'EXIF', Buffer.alloc(4));
      bytes.writeUInt32LE(bytes.length - 8, 4);
      return bytes;
    };
    // Made up, and long enough that every length and many checksums occur.
    for (let extra = 0; extra < 60; extra += 1) {
      for (const [code, key] of [['GITHUB_TOKEN', `ghp_${'a1B2'.repeat(6)}${'c'.repeat(extra)}`], ['OPENAI_STYLE_TOKEN', `sk-${'a1B2'.repeat(6)}${'c'.repeat(extra)}`],
        ['COMMON_API_TOKEN', `${'x '.repeat(extra)}${['AK', 'IA'].join('')}${'Q7'.repeat(8)}`]]) {
        for (const [place, bytes, mime] of [
          ['JPEG comment', jpegWith(0xfe, Buffer.from(key)), 'image/jpeg'],
          ['JPEG application data', jpegWith(0xec, Buffer.from(key)), 'image/jpeg'],
          ['JPEG caption', jpegWith(0xed, with0('Photoshop 3.0\0', '8BIM\x04\x04\0\0', Buffer.alloc(2), size16(key.length + 5), '\x1c\x02x', size16(key.length), key, '\0')), 'image/jpeg'],
          ['PNG tEXt', pngWith('tEXt', with0('Comment\0', key)), 'image/png'],
          ['PNG iTXt', pngWith('iTXt', with0('Comment\0\0\0\0\0', key)), 'image/png'],
          ['WebP EXIF', webpWith('EXIF', Buffer.from(key)), 'image/webp'],
          ['WebP XMP', webpWith('XMP ', Buffer.from(key)), 'image/webp'],
        ]) assert.ok(scanImage(bytes, mime).some(finding => finding.code === code), `${place}, ${code}, ${key.length} characters`);
      }
    }
    // What only looks like the length of a segment can be the key itself.
    assert.equal(scanImage(jpegWith(0xec, with0('x\0\xff\xfe', TOKEN)), 'image/jpeg').length, 1);
    // A chunk that claims to be longer than the file hides nothing.
    assert.equal(scanImage(with0(png().subarray(0, 8), '\xff\xff\xff\xfftEXtComment\0', TOKEN), 'image/png').length, 1);
    // Nor do wrong lengths, or bytes that only look like the start of a field.
    for (const [place, bytes, mime] of [
      ['PNG', with0(png().subarray(0, 8), Buffer.from([0, 0, 0, 10]), 'tEXtComment\0', TOKEN, '\0'.repeat(20)), 'image/png'],
      ['WebP', with0('RIFF', Buffer.alloc(4), 'WEBPEXIF', Buffer.from([10, 0, 0, 0]), 'Comment\0', TOKEN, '\0'.repeat(20)), 'image/webp'],
      ['JPEG', jpegWith(0xec, with0('x\0\x1c\x02', TOKEN)), 'image/jpeg'],
    ]) assert.deepEqual(scanImage(bytes, mime).map(({ code }) => code), ['GITHUB_TOKEN'], place);
    // Found in both readings, it is still one finding.
    assert.equal(scanImage(pngWith('tEXt', with0('Comment\0', TOKEN, ' ')), 'image/png').length, 1);
    for (const [bytes, mime] of [[usualJpeg(), 'image/jpeg'], [jpeg(), 'image/jpeg'], [png(), 'image/png'], [webp(), 'image/webp']]) assert.deepEqual(scanImage(bytes, mime), []);
  });
  await check('tags and links leave as FlowBoard stores them, also if another program wrote them', () => {
    const { tags, links } = toPortableTask({ id: 'T-001', title: 'T', tags: [' a ', 'a', '', ' ', 'b c'], links: ['docs/x ', ''] });
    assert.deepEqual([tags, links], [['a', 'b c'], ['docs/x']]);
  });
  await check('a task that is there already is not the same one with another reference', () => {
    const task = { id: 'T-001', title: 'T', design: { topic: 'D-001', version: 2, pinned: true } };
    assert.equal(sameTaskSemantics(task, structuredClone(task)), true);
    for (const design of [null, { ...task.design, version: 1 }, { ...task.design, pinned: false }, { ...task.design, element: 'a' }]) {
      assert.equal(sameTaskSemantics(task, { ...task, design }), false, JSON.stringify(design));
    }
  });

  console.log('# 3. a prepared bundle is refused as a whole');
  const refused = (name, bundle, code) => check(name, () => {
    const { ok: accepted, errors } = validateBundle(bundle);
    assert.equal(accepted, false);
    assert.ok(errors.some(error => error.code === code), JSON.stringify(errors));
  });
  for (const name of ['../out.png', '/etc/a.png', 'design/../../a.png', 'context\\a.png', 'C:/a.png', 'design/./a.png', 'design//a.png',
    'specs/a.png', 'a.png', 'Design/a.png', 'context/a.png', 'design/a.svg', 'design/a.png/', 'design/.hidden.png', 'design/.x/a.png', 'design/a\u0000.png',
    'design/a\n.png', 'design/credentials/a.png', 'design/D-009-x.md', `design/${'n'.repeat(600)}.png`, '', 7, null]) {
    await check(`an image cannot be called ${JSON.stringify(String(name).slice(0, 40))}`, () => {
      const { ok: accepted } = validateBundle(tamper(craft({ images: [image('design/a.png')] }), copy => { copy.designImages.images[0].path = name; }));
      assert.equal(accepted, false);
    });
  }
  await refused('two images with one name', craft({ images: [image('design/a.png'), image('design/a.png')] }), 'DUPLICATE_CONTENT_PATH');
  await refused('names that are one file on some volumes', craft({ images: [image('design/\u00dc.png'), image('design/u\u0308.PNG')] }), 'DUPLICATE_CONTENT_PATH');
  await refused('a topic that is named twice', craft({ designTopics: [{ id: 'D-001', version: 2 }, { id: 'D-001', version: 5 }] }), 'DUPLICATE_ID');
  for (const version of [0, -3, 2.5, '2', null, MAX_ADOPTED_VERSION + 1, Number.MAX_SAFE_INTEGER]) {
    await check(`version ${JSON.stringify(version)} of a topic`, () => assert.equal(validateBundle(craft({ designTopics: [{ id: 'D-001', version }] })).ok, false));
    if (version === null) continue; // a reference may have none
    await check(`version ${JSON.stringify(version)} in a reference`, () => assert.equal(
      validateBundle(tamper(craft(), copy => { copy.tasks[0].design.version = version; })).ok, false));
  }
  for (const id of ['D-1', 'D-0001', 'd-001', '../D-001', 'D-001/x', `D-1${'0'.repeat(300)}`, '', 4]) {
    await check(`a topic called ${JSON.stringify(String(id).slice(0, 20))}`, () => assert.equal(validateBundle(craft({ designTopics: [{ id, version: 1 }] })).ok, false));
  }
  await refused('an image over 5 MB', craft({ images: [image('design/a.png', 'A'.repeat(Math.ceil(5 * MB / 3) * 4 + 4))] }), 'LIMIT_EXCEEDED');
  await refused('more images than allowed', craft({ images: Array.from({ length: 10001 }, (_, i) => image(`design/${i}.png`, 'AAAA')) }), 'LIMIT_EXCEEDED');
  await refused('sections of another form', tamper(craft(), copy => { copy.designImages = []; copy.designTopics = {}; }), 'TYPE_INVALID');
}

async function sourceProject(ctx) {
  await ok(ctx.api('POST', '/projects', { name: 'source', displayName: 'Source' }), 201);
  const text = extra => topicText('Loans', ['assets/D-001/list.png', 'screens/%C3%9Cber%20uns.jpg'], extra);
  await ok(ctx.api('POST', '/projects/source/design', { title: 'Loans', content: text('') }), 201);
  await ok(ctx.api('POST', '/projects/source/design', { title: 'Members', content: '# Members\n\n## Parts\n\n### Member\n' }), 201);
  await ok(ctx.api('POST', '/projects/source/design/D-001/assets', { filename: 'list.png', contentBase64: png().toString('base64') }), 201);
  await ok(ctx.api('POST', '/projects/source/design/D-001/assets', { filename: 'not-linked-yet.webp', contentBase64: webp().toString('base64') }), 201);
  putFile(ctx, 'source', 'design/screens/Über uns.jpg', jpeg());

  const task = async body => (await ok(ctx.api('POST', '/projects/source/tasks', body))).task.id;
  await task({ title: 'Pinned at version 1', design: { topic: 'D-001' } });
  await task({ title: 'Its subtask', parentId: 'T-001' });
  await ok(ctx.api('POST', '/projects/source/tasks/T-001-1/claim', { agent: 'maker' }));
  await change(ctx, 'source', 'D-001', text('\n## Limits\n\nNo loans over 14 days.\n'));
  await task({ title: 'Planned at version 2', design: { topic: 'D-001', element: 'counter-list' } });
  await change(ctx, 'source', 'D-001', text('\n## Limits\n\nNo loans over 30 days.\n'));
  await task({ title: 'Current', design: { topic: 'D-001', element: 'counter-list' } });
  await task({ title: 'The other topic', design: { topic: 'D-002' } });
  await task({ title: 'No topic' });
}

async function travelling() {
  let bundle;
  const before = {};
  await withIsolatedDashboard(async ctx => {
    await sourceProject(ctx);
    const answer = await ok(ctx.api('GET', '/projects/source/export?includeHistory=true'));
    bundle = answer;
    for (const { id, design } of (await ok(ctx.api('GET', '/projects/source/tasks'))).tasks) before[id] = design;
    before.versions = (await ok(ctx.api('GET', '/projects/source/design'))).topics.map(({ id, version }) => [id, version]);
  });

  console.log('# 4. versions, references and images travel');
  await check('the bundle has the version of every topic and its images in a section of their own', () => {
    assert.deepEqual(bundle.designTopics, [{ id: 'D-001', version: 3 }, { id: 'D-002', version: 1 }]);
    assert.deepEqual(bundle.designImages.images.map(({ path: name }) => name),
      ['design/assets/D-001/list.png', 'design/assets/D-001/not-linked-yet.webp', 'design/screens/Über uns.jpg']);
    assert.deepEqual(bundle.designImages.omitted, []);
    assert.equal(validateBundle(bundle).ok, true);
    assert.deepEqual([bundle.manifest.counts.designTopics, bundle.manifest.counts.designImages], [2, 3]);
  });
  await withIsolatedDashboard(async ctx => {
    // Versions of an earlier directory with the name of the new project, and of another project.
    await ok(ctx.api('POST', '/projects', { name: 'other', displayName: 'Other' }), 201);
    await ok(ctx.api('POST', '/projects/other/design', { title: 'Loans', content: '# Other loans\n' }), 201);
    const db = new Database(ctx.dbPath);
    db.prepare("INSERT INTO design_versions SELECT 'copy', topic, 40, content, revision, source, created_at FROM design_versions WHERE project = 'other'").run();
    db.close();

    await check('the preview names the topics and says what stays behind', async () => {
      const { design, counts, manifestWarnings } = await ok(preview(ctx, bundle));
      assert.deepEqual(design.topics, [{ id: 'D-001', file: 'design/D-001-loans.md', version: 3 }, { id: 'D-002', file: 'design/D-002-members.md', version: 1 }]);
      assert.deepEqual([design.images, design.omitted, counts.designImages], [3, [], 3]);
      assert.deepEqual(design.notIncluded, ['earlier-versions', 'check-results', 'approvals']);
      assert.deepEqual(design.warnings.map(({ code }) => code), ['DESIGN_EARLIER_VERSION']);
      assert.match(design.warnings[0].message, /D-001 \(1, 2\)/);
      assert.deepEqual(manifestWarnings, [], 'the note for previous releases is not shown by this one');
    });
    await check('the import takes everything over', async () => {
      const { counts, design } = await ok(importAs(ctx, bundle, 'copy'), 201);
      assert.deepEqual([counts.designTopics, counts.designImages, design.omitted], [2, 3, []]);
      for (const { path: name, content } of bundle.designImages.images) {
        assert.equal(fs.readFileSync(path.join(ctx.projectsDir, 'copy', name)).toString('base64'), content, name);
      }
    });
    await check('reading a topic afterwards does not count on: its version is that of the source', async () => {
      const { topics } = await ok(ctx.api('GET', '/projects/copy/design'));
      assert.deepEqual(topics.map(({ id, version }) => [id, version]), before.versions);
      assert.deepEqual(topics.flatMap(({ warnings }) => warnings), [], 'both referred images are there');
    });
    await check('every task has the reference it had, pinned or not, own or inherited', async () => {
      const { tasks } = await ok(ctx.api('GET', '/projects/copy/tasks'));
      assert.equal(tasks.length, 6);
      for (const { id, design } of tasks) assert.deepEqual(design, before[id], id);
      assert.equal(before['T-001-1'].pinned, true);
      assert.deepEqual(before['T-002'], { topic: 'D-001', version: 2, element: 'counter-list', pinned: false });
    });
    await check('a pinned version without its text: the current text and a notice (T-543-5)', async () => {
      await ok(ctx.api('PUT', '/projects/copy/tasks/T-001-1', { status: 'open' }));
      const { assignment: { design } } = await ok(ctx.api('POST', '/projects/copy/tasks/T-001-1/claim', { agent: 'next' }));
      assert.deepEqual([design.version, design.currentVersion, design.pinned], [1, 3, true]);
      assert.match(design.content, /30 days/);
      assert.ok(design.warnings.some(text => /version 1 of D-001.*not there any more/.test(text)), JSON.stringify(design.warnings));
    });
    await check('the current one is delivered without any notice of a change', async () => {
      const { assignment: { design } } = await ok(ctx.api('POST', '/projects/copy/tasks/T-003/claim', { agent: 'next' }));
      assert.deepEqual([design.version, design.currentVersion, design.changes, design.warnings], [3, 3, null, []]);
      assert.equal(design.screens.length, 2);
    });
    await check('the next change makes the next version', async () => {
      assert.equal((await change(ctx, 'copy', 'D-002', '# Members\n\nChanged.\n')).version, 2);
    });
    await check('nothing of an earlier project with that name, or of another one, is touched or shown', async () => {
      assert.deepEqual(rowsOf(ctx, "SELECT version FROM design_versions WHERE project = 'other'").map(row => row.version), [1]);
      assert.equal((await ctx.api('GET', '/projects/copy/design/D-001?version=40')).status, 404);
      assert.equal(rowsOf(ctx, "SELECT 1 FROM design_versions WHERE project LIKE 'copy#%' AND version = 40").length, 1);
    });
    await check('exported again it is the same', async () => {
      await ok(importAs(ctx, bundle, 'second'), 201);
      const again = await ok(ctx.api('GET', '/projects/second/export?includeHistory=true'));
      for (const key of ['designTopics', 'designImages', 'tasks']) assert.deepEqual(again[key], bundle[key], key);
    });
  });

  console.log('# 5. the previous release');
  const needs = ({ manifest }) => manifest.warnings.filter(({ code }) => code === 'DESIGN_NEEDS_TOPIC_SUPPORT').map(({ message }) => message);
  await check('it refuses the bundle instead of losing the topics, with its own code; the reason is only in the bundle', () => {
    const answer = previous.previewBundle(bundle, { targetName: 'copy' });
    assert.equal(answer.ok, false);
    const topicFiles = bundle.files.flatMap(({ path: name }, index) => (name.startsWith('design/') ? [{ code: 'IMPORT_PATH_FORBIDDEN', path: `files[${index}]` }] : []));
    assert.ok(topicFiles.length > 0);
    assert.deepEqual(answer.errors, topicFiles, 'and for no other reason');
    // What the documentation says of it: neither the warning nor any other word on topics.
    assert.ok(!('manifestWarnings' in answer) && !/DESIGN_|topic/i.test(JSON.stringify(answer)), JSON.stringify(answer));
    assert.match(needs(bundle)[0], /refuse this bundle.* design\//);
  });
  await check('a bundle without topics it still accepts, with tasks that refer to one, or with a design/ that is no concern of FlowBoard', async () => {
    await withIsolatedDashboard(async ctx => {
      for (const name of ['refers', 'own']) await ok(ctx.api('POST', '/projects', { name, displayName: name }), 201);
      putFile(ctx, 'refers', 'design/D-001-loans.md', '# Loans\n');
      await ok(ctx.api('POST', '/projects/refers/tasks', { title: 'Refers', design: { topic: 'D-001' } }));
      fs.rmSync(path.join(ctx.projectsDir, 'refers/design'), { recursive: true });
      const empty = await ok(ctx.api('GET', '/projects/own/export'));
      for (const [file, content] of [['design/notes.md', '# Notes\n'], ['design/assets/logo.png', png()], ['design/d-1-x.md', 'x'], ['design/.hidden.md', 'x']]) putFile(ctx, 'own', file, content);
      const own = await ok(ctx.api('GET', '/projects/own/export'));
      const refers = await ok(ctx.api('GET', '/projects/refers/export'));
      const still = ({ manifest: { bundleId, createdAt, checksums, ...manifest }, ...rest }) => ({ manifest, ...rest });
      const [leftOut, ...others] = own.manifest.warnings;
      assert.deepEqual(leftOut, { code: 'DESIGN_FILES_LEFT_OUT', message: '2 Markdown files in design/ are not in this bundle, because they are no design topic and no topic in the bundle links to them: design/d-1-x.md, design/notes.md' });
      assert.deepEqual([still({ ...own, manifest: { ...own.manifest, warnings: undefined } }), others], [still({ ...empty, manifest: { ...empty.manifest, warnings: undefined } }), empty.manifest.warnings || []], 'nothing of it is in the bundle, as before there were topics');
      assert.match(needs(refers)[0], /without the references of tasks/);
      for (const accepted of [own, refers]) assert.equal(previous.previewBundle(accepted, { targetName: 'copy' }).ok, true);
    });
  });
  await check('its own bundle can be imported, and a file of it in context/ is an ordinary one', async () => {
    const { designTopics, designImages, ...rest } = craft({ text: null, files: [{ path: 'context/D-001-loans.md', content: topicText('Loans', ['list.png']) }] });
    const old = previous.createBundle(rest, { bundleId: 'old', createdAt: '2026-08-26T10:00:00.000Z' });
    assert.ok(!('design' in old.tasks[0]) && !old.designTopics);
    await withIsolatedDashboard(async ctx => {
      const { design, canImport } = await ok(preview(ctx, old));
      assert.equal(canImport, true);
      assert.equal(design, null);
      await ok(importAs(ctx, old, 'copy'), 201);
      assert.deepEqual((await ok(ctx.api('GET', '/projects/copy/design'))).topics, []);
      assert.ok(fs.existsSync(path.join(ctx.projectsDir, 'copy/context/D-001-loans.md')) && !fs.existsSync(path.join(ctx.projectsDir, 'copy/design')));
    });
  });
  await check('a bundle that lacks an image and does not say so: the preview names it', async () => {
    await withIsolatedDashboard(async ctx => {
      const { design, canImport } = await ok(preview(ctx, craft()));
      assert.equal(canImport, true);
      assert.deepEqual(design.omitted, [{ path: 'design/assets/D-001/list.png', topic: 'D-001', reason: 'NOT_IN_BUNDLE' }]);
    });
  });
  await check('a bundle that has the version or the images of a topic, but its file elsewhere, is refused: nothing is lost silently (T-543-21)', async () => {
    await withIsolatedDashboard(async ctx => {
      const elsewhere = { text: null, files: [{ path: 'context/D-001-loans.md', content: topicText('Loans', ['design-assets/D-001/list.png']) }] };
      for (const [name, given, code] of [
        ['version', craft(elsewhere), 'DESIGN_TOPIC_FILE_MISSING'],
        ['images', craft({ ...elsewhere, designTopics: [], images: [image('context/design-assets/D-001/list.png')] }), 'PATH_INVALID'],
      ]) {
        const looked = await preview(ctx, given);
        assert.equal(looked.status, 422, name);
        assert.ok(JSON.stringify(looked.body).includes(code), JSON.stringify(looked.body));
        assert.equal((await importAs(ctx, given, name)).status, 422, name);
        assert.ok(!fs.existsSync(path.join(ctx.projectsDir, name)), 'nothing was written');
      }
    });
  });
  await check('of design/ only topics, their images and the Markdown they link to travel; the rest is counted and named (T-543-21)', async () => {
    await withIsolatedDashboard(async ctx => {
      const make = async (name, files, links = {}) => {
        await ok(ctx.api('POST', '/projects', { name, displayName: name }), 201);
        for (const [file, content] of Object.entries(files)) putFile(ctx, name, file, content);
        for (const [file, target] of Object.entries(links)) fs.symlinkSync(target, path.join(ctx.projectsDir, name, file));
        const bundle = await ok(ctx.api('GET', `/projects/${name}/export`));
        const warnings = (bundle.manifest.warnings || []).filter(({ code }) => code === 'DESIGN_FILES_LEFT_OUT').map(({ message }) => message);
        return { bundle, warnings, files: bundle.files.map(file => file.path).filter(file => file.startsWith('design/')) };
      };
      const intern = { 'design/intern.md': '# Intern\n', 'design/alt/entwurf.md': '# Draft\n' };

      const some = await make('some', {
        ...intern,
        'design/D-001-loans.md': `${topicText('Loans', ['reference.md', 'a.png', 'gone.md', 'sub/link.md', 'around/inner.md', 'sub/keys.md'])}\nSee [the text](sub/in-text.md#part), [the other](D-002-other.md) and [the web](https://example.org/web.md).\n`,
        'design/D-002-other.md': '# Other\n\nSee [this](by-other.md).\n',
        'design/reference.md': '# R\n\nSee [next](next.md).\n', 'design/next.md': '# Next\n', 'design/by-other.md': '# B\n',
        'design/sub/in-text.md': '# T\n', 'design/sub/keys.md': `token: ${TOKEN}\n`, 'design/D-3-folder.md/x.md': '# X\n', 'design/a.png': png(), 'context/free.md': '# Free\n',
      }, { 'design/sub/link.md': '../intern.md', 'design/around': 'alt', 'design/D-004-link.md': 'intern.md' });
      assert.deepEqual(some.files, ['design/by-other.md', 'design/D-001-loans.md', 'design/D-002-other.md', 'design/reference.md', 'design/sub/in-text.md']);
      assert.deepEqual(some.bundle.designImages.images.map(image => image.path), ['design/a.png']);
      assert.deepEqual(some.bundle.designImages.omitted.map(({ path: name, reason }) => [name, reason]), ['around/inner.md', 'gone.md', 'sub/keys.md', 'sub/link.md'].map(name => [`design/${name}`, 'NOT_IN_BUNDLE']));
      assert.deepEqual(some.warnings, ['5 Markdown files in design/ are not in this bundle, because they are no design topic and no topic in the bundle links to them: design/D-004-link.md, design/intern.md, design/next.md, design/D-3-folder.md/x.md, design/alt/entwurf.md']);
      assert.ok(some.bundle.files.some(file => file.path === 'context/free.md'), 'context/ is as before');
      assert.ok(!JSON.stringify(some.bundle).includes(TOKEN));
      await ok(importAs(ctx, some.bundle, 'some-copy'), 201);
      assert.equal(fs.readFileSync(path.join(ctx.projectsDir, 'some-copy/design/sub/in-text.md'), 'utf8'), '# T\n');

      // A name is not enough: neither a directory nor a link makes a project one with topics.
      for (const [name, files, links, count] of [['folder', { ...intern, 'design/D-1-folder.md/x.md': 'x' }, {}, 3], ['link', intern, { 'design/D-1-x.md': '../PROJECT.md' }, 3]]) {
        const { bundle, warnings, files: taken } = await make(name, files, links);
        assert.deepEqual(taken, [], name);
        assert.match(warnings.join(), new RegExp(`^${count} Markdown files in design/ are not`), name);
        assert.equal(previous.previewBundle(bundle, { targetName: 'copy' }).ok, true, name);
      }

      const many = await make('many', Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`design/${String(i).padStart(2, '0')}${i === 1 ? `-${TOKEN}` : ''}.md`, 'x'])));
      assert.match(many.warnings[0], /^30 Markdown files .*design\/00\.md, \[redacted\], .*design\/19\.md and 10 more$/);
      const long = await make('long', Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`design/${i}${'n'.repeat(200)}.md`, 'x'])));
      assert.ok(long.warnings[0].length <= 1024 && /and \d+ more$/.test(long.warnings[0]), long.warnings[0]);
      assert.match((await make('one', { 'design/only.md': 'x' })).warnings[0], /^1 Markdown file in design\/ is not .*because it is no .* links to it: design\/only\.md$/);
      assert.deepEqual((await make('none', { 'design/D-001-a.md': '# A\n', 'design/logo.svg': 'x', 'design/.hidden.md': 'x' })).warnings, []);
    });
  });
  await check('linked files that would make the bundle too large are named, and the export goes on', async () => {
    await withDesignApp(async app => {
      app.write('D-001-a.md', topicText('A', ['1.md', '2.md']));
      for (const name of ['1.md', '2.md']) app.write(name, 'x'.repeat(30000));
      const bundles = createBundleDesign({ projectsDir: app.projectsDir, reader: app.reader, images: app.images, limits: { bundleBytes: 60000 } });
      await bundles.ready();
      const bundle = createBundle({ project: { slug: 'p', displayName: 'P', taskDiscipline: 'list' }, files: [{ path: 'design/D-001-a.md', content: fs.readFileSync(path.join(app.topicsDir, 'D-001-a.md'), 'utf8') }] });
      await bundles.addImages('p', bundle);
      assert.deepEqual(bundle.files.map(file => file.path), ['design/1.md', 'design/D-001-a.md']);
      assert.deepEqual(bundle.designImages.omitted, [{ path: 'design/2.md', topic: 'D-001', reason: 'NOT_IN_BUNDLE' }]);
      assert.equal(validateBundle(bundle).ok, true);
    });
  });
  await check('what a topic links in context/ and specs/ travels, and a spec that does not is named', async () => {
    await withIsolatedDashboard(async ctx => {
      await ok(ctx.api('POST', '/projects', { name: 'links', displayName: 'Links' }), 201);
      const { task } = await ok(ctx.api('POST', '/projects/links/tasks', { title: 'Lend', spec: '# Lend\n' }));
      putFile(ctx, 'links', 'context/hours.md', '# Hours\n');
      putFile(ctx, 'links', 'specs/loose.md', '# Loose\n');
      putFile(ctx, 'links', 'context/plan.png', png());
      putFile(ctx, 'links', 'design/notes/more.md', '# More\n');
      putFile(ctx, 'links', 'design/D-001-loans.md', topicText('Loans', ['../context/hours.md', `../${task.specFile}`, '../specs/loose.md', '../context/plan.png', 'notes/more.md']));
      const linked = await ok(ctx.api('GET', '/projects/links/export'));
      assert.deepEqual(linked.designImages, { images: [], omitted: [
        { path: '../context/plan.png', topic: 'D-001', reason: 'OUTSIDE' },
        { path: 'specs/loose.md', topic: 'D-001', reason: 'NOT_IN_BUNDLE' },
      ] });
      assert.deepEqual(linked.files.map(file => file.path).filter(name => name.includes('/')).sort(), ['context/hours.md', 'design/D-001-loans.md', 'design/notes/more.md']);
      await ok(importAs(ctx, linked, 'links-copy'), 201);
      const { warnings } = await topicOf(ctx, 'links-copy', 'D-001');
      assert.deepEqual(warnings.map(text => text.replace(/^Line \d+: /, '')), [
        'The referenced file "../specs/loose.md" does not exist.', 'The reference "../context/plan.png" leads outside design/.',
      ]);
    });
  });
}

async function missing() {
  console.log('# 6. whatever is left out is named');
  await withIsolatedDashboard(async ctx => {
    await ok(ctx.api('POST', '/projects', { name: 'gaps', displayName: 'Gaps' }), 201);
    const secret = pngSaying(`token=${TOKEN}`);
    putFile(ctx, 'gaps', 'outside.png', png());
    putFile(ctx, 'gaps', 'design/D-001-loans.md', topicText('Loans', [
      'gone.png', '../outside.png', 'link.png', 'text.png', 'huge.png', 'credentials/form.png', 'secret-text.png', 'draft.html', 'manual.pdf', 'D-003-x.md', 'good.png',
    ]));
    putFile(ctx, 'gaps', 'design/D-002-keys.md', `# Keys\n\ntoken: ${TOKEN}\n\n## Screens\n\n### One\n\n- file: [x](assets/D-002/key.png)\n- file: [y](only-in-keys.png)\n- file: [z](good.png)\n`);
    putFile(ctx, 'gaps', 'design/D-003-x.md', '# X\n');
    putFile(ctx, 'gaps', 'design/D-004-long.md', `# Long\n\n${'word '.repeat(110 * 1024)}\n`);
    fs.symlinkSync(path.join(ctx.projectsDir, 'gaps', 'outside.png'), path.join(ctx.projectsDir, 'gaps', 'design', 'link.png'));
    for (const [name, content] of [['text.png', 'no image'], ['huge.png', png({ size: 5 * MB + 1 })], ['credentials/form.png', png()], ['secret-text.png', secret],
      ['draft.html', '<p>'], ['good.png', png()], ['only-in-keys.png', png()], ['assets/D-002/key.png', png()], ['assets/D-001/notes.txt', 'x'],
      ['assets/D-001/.draft.png', png()], [`assets/D-001/${TOKEN}.png`, png()]]) putFile(ctx, 'gaps', `design/${name}`, content);
    await ok(ctx.api('POST', '/projects/gaps/tasks', { title: 'Keys', design: { topic: 'D-002' } }));

    const response = await fetch(`${ctx.base}/api/projects/gaps/export`);
    const text = await response.text();
    const bundle = JSON.parse(text);
    const expected = [
      ['../outside.png', 'D-001', 'OUTSIDE'],
      ['[redacted]', 'D-001', 'SENSITIVE'],
      ['design/D-004-long.md', 'D-004', 'NOT_INTERPRETED'],
      ['design/assets/D-001/notes.txt', 'D-001', 'FILE_TYPE'],
      ['design/assets/D-002/key.png', 'D-002', 'NO_TOPIC'],
      ['design/credentials/form.png', 'D-001', 'NAME'],
      ['design/draft.html', 'D-001', 'FILE_TYPE'],
      ['design/gone.png', 'D-001', 'MISSING'],
      ['design/huge.png', 'D-001', 'TOO_LARGE'],
      ['design/link.png', 'D-001', 'MISSING'],
      ['design/manual.pdf', 'D-001', 'FILE_TYPE'],
      ['design/only-in-keys.png', 'D-002', 'NO_TOPIC'],
      ['design/secret-text.png', 'D-001', 'SENSITIVE'],
      ['design/text.png', 'D-001', 'NOT_AN_IMAGE'],
    ];
    const plain = list => list.map(({ path: name, topic, reason }) => [name, topic, reason]);
    await check('the export names every image and file with the reason', () => {
      assert.equal(response.status, 200, text.slice(0, 300));
      assert.deepEqual(plain(bundle.designImages.omitted), expected);
      assert.deepEqual(bundle.designImages.images.map(({ path: name }) => name), ['design/good.png']);
    });
    await check('a topic with a credential is left out like any other file, and the credential appears nowhere', () => {
      assert.ok(bundle.manifest.warnings.some(({ code, path: name }) => code === 'SENSITIVE_CONTENT_EXCLUDED' && name === 'design/D-002-keys.md'));
      assert.ok(!text.includes(TOKEN) && !text.includes(secret.toString('base64')));
      assert.ok(!ctx.readLogs().includes(TOKEN));
    });
    await check('the preview names the same, and the task whose topic is missing', async () => {
      const { design, canImport } = await ok(preview(ctx, bundle));
      assert.equal(canImport, true);
      assert.deepEqual(plain(design.omitted), expected);
      assert.ok(design.warnings.some(({ code, message }) => code === 'DESIGN_TOPIC_MISSING' && /T-001.*D-002/.test(message)));
    });
    await check('it can be imported: a broken reference never blocks', async () => {
      const { design } = await ok(importAs(ctx, bundle, 'gaps-copy'), 201);
      assert.deepEqual(plain(design.omitted), expected);
      assert.equal((await taskOf(ctx, 'gaps-copy', 'T-001')).design.topic, 'D-002');
    });
    await check('an image that is only linked to from outside design/ was not read', () => assert.ok(!bundle.designImages.images.some(({ path: name }) => name.includes('link'))));
  });

  await withIsolatedDashboard(async ctx => {
    const make = async (name, files) => {
      await ok(ctx.api('POST', '/projects', { name, displayName: name }), 201);
      for (const [file, content] of Object.entries(files)) putFile(ctx, name, `design/${file}`, content);
      return ok(ctx.api('GET', `/projects/${name}/export`));
    };
    await check('without any topic in the bundle the preview still names the images', async () => {
      for (const [name, topicFile] of [['no-file', {}], ['left-out', { 'D-001-a.md': topicText('A', ['assets/D-001/a.png', 'b.png'], `\ntoken: ${TOKEN}\n`) }]]) {
        const bundle = await make(name, { ...topicFile, 'assets/D-001/a.png': png(), 'b.png': png() });
        assert.ok(!bundle.designTopics && !bundle.tasks.length);
        const { design } = await ok(preview(ctx, bundle));
        const names = ['design/assets/D-001/a.png', ...(name === 'left-out' ? ['design/b.png'] : [])];
        assert.deepEqual(design?.omitted, names.map(file => ({ path: file, topic: 'D-001', reason: 'NO_TOPIC' })), name);
      }
      assert.equal((await ok(preview(ctx, await make('nothing', { 'NOTES.md': 'x' })))).design, null);
    });
    await check('an image that comes along with another topic is not called missing', async () => {
      const bundle = await make('shared', {
        'D-001-a.md': topicText('A', ['assets/D-001/linked.png']),
        'D-002-b.md': topicText('B', ['assets/D-001/linked.png', 'assets/D-001/extra.png', 'assets/D-001/gone.png', 'b.png'], `\ntoken: ${TOKEN}\n`),
        'assets/D-001/linked.png': png(), 'assets/D-001/extra.png': png(), 'b.png': png(),
      });
      assert.deepEqual(bundle.designImages.images.map(({ path: file }) => file), ['extra', 'linked'].map(file => `design/assets/D-001/${file}.png`));
      const missing = ['design/assets/D-001/gone.png', 'design/b.png'].map(file => ({ path: file, topic: 'D-002', reason: 'NO_TOPIC' }));
      assert.deepEqual(bundle.designImages.omitted, missing);
      assert.deepEqual((await ok(preview(ctx, bundle))).design.omitted, missing);
    });
    await check('two spellings of one name: one image travels, the other name is said', async () => {
      const bundle = await make('spelling', { 'D-001-a.md': topicText('A', ['a.png', 'A.PNG']), 'a.png': png() });
      assert.deepEqual(bundle.designImages.images.map(({ path: file }) => file), ['design/a.png']);
      assert.deepEqual(bundle.designImages.omitted, [{ path: 'design/A.PNG', topic: 'D-001', reason: 'NAME' }]);
      assert.equal((await ok(preview(ctx, bundle))).canImport, true);
    });

    const files = { 'usual.jpg': usualJpeg(), 'comment.jpg': jpegSaying(`made with ${TOKEN}`, 'comment'), 'before.jpg': jpegSaying(TOKEN, 'before'), 'after.jpg': jpegSaying(TOKEN, 'after') };
    await check('a JPEG with the usual code tables travels; a token in it is found, also right beside a table', async () => {
      assert.ok(scanSensitiveContent(usualJpeg().toString('latin1')).length, 'the image has to have what looks like a token');
      const bundle = await make('jpegs', { ...files, 'D-001-a.md': topicText('A', Object.keys(files)) });
      assert.deepEqual(bundle.designImages.images.map(({ path: file }) => file), ['design/usual.jpg']);
      assert.deepEqual(bundle.designImages.omitted.map(({ path: file, reason }) => [file, reason]),
        ['after', 'before', 'comment'].map(file => [`design/${file}.jpg`, 'SENSITIVE']));
    });
    await check('the same for the recommended import', async () => {
      const bundle = craft({ text: topicText('A', Object.keys(files)), images: Object.entries(files).map(([file, bytes]) => image(`design/${file}`, bytes)) });
      const { securityWarnings } = await ok(preview(ctx, bundle, 'jpegs-in'));
      assert.deepEqual([...new Set(securityWarnings.map(({ path: place }) => place))], [1, 2, 3].map(index => `designImages.images[${index}]`));
      const { design } = await ok(importAs(ctx, bundle, 'jpegs-in'), 201);
      assert.deepEqual([design.images, design.omitted.length], [1, 3]);
      assert.ok(fs.readFileSync(path.join(ctx.projectsDir, 'jpegs-in/design/usual.jpg')).equals(usualJpeg()));
    });
    await check('in a text, or in another kind of image, the same characters count', async () => {
      const table = `&'()*456789:CDEFGHIJSTUVWXYZcdefghijstuvwxyz\x83`;
      const bundle = craft({ text: topicText('A', ['a.png'], `\n${table}\n`), images: [image('design/a.png', pngSaying(table))] });
      const { securityWarnings } = await ok(preview(ctx, bundle, 'table'));
      assert.deepEqual(securityWarnings.map(({ path: place }) => place), ['designImages.images[0]', 'files[0].content']);
    });
  });

  await withDesignApp(async app => {
    app.write('D-001-a.md', topicText('A', ['1.png', '2.png', '3.png']));
    for (const name of ['1.png', '2.png', '3.png']) fs.writeFileSync(path.join(app.topicsDir, name), png({ size: 30000 }));
    const bundles = createBundleDesign({ projectsDir: app.projectsDir, reader: app.reader, images: app.images, limits: { bundleBytes: 100000 } });
    await check('images that would make the bundle too large to import are named, the others travel', async () => {
      await bundles.ready();
      const bundle = createBundle({ project: { slug: 'p', displayName: 'P', taskDiscipline: 'list' }, files: [{ path: 'design/D-001-a.md', content: fs.readFileSync(path.join(app.topicsDir, 'D-001-a.md'), 'utf8') }] });
      await bundles.addImages('p', bundle);
      assert.deepEqual(bundle.designImages.images.map(({ path: name }) => name), ['design/1.png', 'design/2.png']);
      assert.deepEqual(bundle.designImages.omitted, [{ path: 'design/3.png', topic: 'D-001', reason: 'NO_ROOM' }]);
      assert.ok(Buffer.byteLength(JSON.stringify(bundle)) < 100000);
    });
    await check('a topic that changes while it is read stops the export, not the server', () => {
      assert.throws(() => bundles.topicVersions('p', [{ path: 'design/D-001-a.md', content: '# Older\n' }]), { code: 'PROJECT_CHANGED' });
    });
  });
}

async function hostile() {
  console.log('# 7. a bundle from outside is not trusted');
  await withIsolatedDashboard(async ctx => {
    const list = 'design/assets/D-001/list.png';
    const gone = name => assert.ok(!fs.existsSync(path.join(ctx.projectsDir, name)), `${name} must not be there`);

    for (const [what, content, code] of [
      ['HTML', Buffer.from('<html><script>1</script>'), 'ASSET_NOT_IMAGE'],
      ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'ASSET_NOT_IMAGE'],
      ['nothing', '', 'ASSET_CONTENT_INVALID'],
      ['no base64', '../../x', 'ASSET_CONTENT_INVALID'],
    ]) {
      await check(`${what} in the place of an image: preview and import refuse, nothing is created`, async () => {
        const bad = craft({ images: [image(list, content)] });
        const shown = await ok(preview(ctx, bad, 'bad'), 422);
        assert.ok(shown.errors.some(error => error.code === code && error.path === 'designImages.images[0].content'), JSON.stringify(shown.errors));
        assert.equal((await importAs(ctx, bad, 'bad')).status, 422);
        gone('bad');
      });
    }
    await check('a changed image does not match the checksum', async () => {
      const bad = craft({ images: [image(list)] });
      bad.designImages.images[0].content = jpeg().toString('base64');
      assert.equal((await preview(ctx, bad)).status, 422);
      assert.equal((await importAs(ctx, bad, 'bad')).status, 422);
      // Also not if something in it is redacted, which makes new checksums.
      bad.tasks[0].description = `token: ${TOKEN}`;
      assert.equal((await importAs(ctx, bad, 'bad')).status, 422);
      gone('bad');
    });
    await check('an image no topic refers to is not written, and is named', async () => {
      const bundle = craft({ images: [image(list), image('design/elsewhere.png'), image('design/assets/D-009/x.png')] });
      const { design } = await ok(importAs(ctx, bundle, 'places'), 201);
      assert.deepEqual(design.omitted.map(({ path: name, reason }) => [name, reason]),
        [['design/assets/D-009/x.png', 'NO_TOPIC'], ['design/elsewhere.png', 'NO_TOPIC']]);
      gone('places/design/elsewhere.png');
      gone('places/design/assets/D-009');
      assert.ok(fs.existsSync(path.join(ctx.projectsDir, 'places', list)));
    });
    await check('references that lead nowhere are named, and a version the topic does not have raises nothing', async () => {
      const base = craft({ design: { topic: 'D-001', version: 900000, element: 'nowhere', pinned: true } });
      const bundle = tamper(base, copy => {
        const [task] = copy.tasks;
        copy.tasks.push({ ...task, id: 'T-002', design: { topic: 'D-077', version: 4, pinned: true } }, { ...task, id: 'T-003', design: { topic: 'D-001', version: 2, element: 'nowhere', pinned: false } });
        copy.manifest.counts.tasks = 3;
      });
      const { design } = await ok(preview(ctx, bundle, 'refs'));
      assert.deepEqual(design.warnings.map(({ code }) => code), ['DESIGN_VERSION_UNKNOWN', 'DESIGN_TOPIC_MISSING', 'DESIGN_ELEMENT_MISSING']);
      await ok(importAs(ctx, bundle, 'refs'), 201);
      assert.deepEqual((await taskOf(ctx, 'refs', 'T-001')).design, { topic: 'D-001', version: null, element: 'nowhere', pinned: false });
      assert.equal((await topicOf(ctx, 'refs', 'D-001')).version, 2);
      assert.equal((await change(ctx, 'refs', 'D-001', '# Next\n')).version, 3);
    });
    await check('two files with the number of a topic: the first counts, and it is said', async () => {
      const bundle = craft({ files: [{ path: 'design/D-001-zebra.md', content: '# Zebra\n' }] });
      const { design } = await ok(importAs(ctx, bundle, 'twice'), 201);
      assert.ok(design.warnings.some(({ code, message }) => code === 'DESIGN_TOPIC_NUMBER_TWICE' && message.includes('design/D-001-loans.md')));
      const topic = await topicOf(ctx, 'twice', 'D-001');
      assert.deepEqual([topic.title, topic.version], ['Loans', 2]);
    });
    await check('a version without its text is refused, and nothing is entered', async () => {
      const answer = await importAs(ctx, craft({ text: null, designTopics: [{ id: 'D-001', version: 2 }] }), 'no-text');
      assert.deepEqual([answer.status, fs.existsSync(path.join(ctx.projectsDir, 'no-text'))], [422, false]);
      assert.deepEqual(rowsOf(ctx, "SELECT 1 FROM design_versions WHERE project = 'no-text'"), []);
    });
    await check('the highest number that is accepted leaves room for changes and for the next export', async () => {
      await ok(importAs(ctx, craft({ designTopics: [{ id: 'D-001', version: MAX_ADOPTED_VERSION }] }), 'high'), 201);
      assert.equal((await change(ctx, 'high', 'D-001', '# Next\n')).version, MAX_ADOPTED_VERSION + 1);
      const again = await ok(ctx.api('GET', '/projects/high/export'));
      assert.equal(again.designTopics, undefined);
      assert.ok(again.manifest.warnings.some(({ code }) => code === 'DESIGN_VERSION_UNKNOWN'));
    });

    await check('what the store cannot hold is refused before anything is created, and the name stays free', async () => {
      const long = fn => tamper(craft({ slug: 'sizes' }), copy => fn(copy.tasks[0], copy));
      const history = item => (task, copy) => {
        copy.history = { comments: [], checkpoints: [{ id: 'c', taskId: 'T-001', createdAt: '2026-08-01T10:00:00.000Z', sequence: 0, ...item }] };
        copy.manifest.options.includeHistory = true;
        copy.manifest.counts.historyCheckpoints = 1;
      };
      const cases = {
        element: [size => task => { task.design.element = 'e'.repeat(size); }, 60 * 1024 - 400, 60 * 1024],
        title: [size => task => { task.title = 't'.repeat(size); }, 128, 129],
        links: [size => task => { task.links = ['l'.repeat(size)]; }, 2048, 2049],
        tags: [size => task => { task.tags = ['t'.repeat(size)]; }, 64, 65],
        checkpoint: [size => history({ message: 'c'.repeat(size) }), 256, 257],
      };
      for (const [what, [change, fits, tooLong]] of Object.entries(cases)) {
        const target = `sizes-${what}`;
        const shown = await ok(preview(ctx, long(change(tooLong)), target), 422);
        assert.ok(shown.errors.some(({ code }) => code === 'LIMIT_EXCEEDED'), what);
        assert.equal((await importAs(ctx, long(change(tooLong)), target)).status, 422, what);
        gone(target);
        await ok(importAs(ctx, long(change(fits)), target), 201);
      }
      for (const key of ['tags', 'links']) {
        for (const [index, value] of ['', '  ', ' a', 'a ', 'a\n', `${' '.repeat(60)}abcdef`].entries()) {
          const target = `space-${key}-${index}`;
          const bad = long(task => { task[key] = [value]; });
          assert.ok((await ok(preview(ctx, bad, target), 422)).errors.some(({ code }) => code === 'FORMAT_INVALID'), JSON.stringify(value));
          assert.equal((await importAs(ctx, bad, target)).status, 422, JSON.stringify(value));
          gone(target);
          await ok(importAs(ctx, craft(), target), 201);
        }
      }
    });
    await check('files in the place of a folder and names that are too long are refused by the preview', async () => {
      const name = size => `design/assets/D-001/${'n'.repeat(size - 4)}.png`;
      for (const [what, bundle, code] of [
        ['images', craft({ images: [image('design/a.png'), image('design/a.png/b.png')] }), 'PATH_CONFLICT'],
        ['a text and an image', craft({ files: [{ path: 'design/A.md', content: 'x' }], images: [image('design/a.md/b.png')] }), 'PATH_CONFLICT'],
        ['texts', craft({ files: [{ path: 'design/a.md', content: 'x' }, { path: 'design/a.md/b.md', content: 'x' }] }), 'PATH_CONFLICT'],
        ['a file of the server', craft({ files: [{ path: 'specs/_index.json/b.md', content: 'x' }] }), 'PATH_CONFLICT'],
        ['an image', craft({ images: [image(name(256))] }), 'PATH_TOO_LONG'],
        ['a text', craft({ files: [{ path: `design/${'n'.repeat(253)}.md`, content: 'x' }] }), 'PATH_TOO_LONG'],
        ['a folder', craft({ files: [{ path: `design/${'n'.repeat(256)}/a.md`, content: 'x' }] }), 'PATH_TOO_LONG'],
      ]) {
        const { errors } = await ok(preview(ctx, bundle, 'places-no'), 422);
        assert.ok(errors.some(error => error.code === code), `${what}: ${JSON.stringify(errors)}`);
      }
      const longest = `design/${'n'.repeat(252)}.md`;
      await ok(importAs(ctx, craft({ files: [{ path: longest, content: 'x' }], images: [image(name(255))] }), 'places-yes'), 201);
      for (const file of [longest, name(255)]) assert.ok(fs.existsSync(path.join(ctx.projectsDir, 'places-yes', file)), file.slice(0, 40));
    });

    console.log('# 8. credentials in a bundle');
    const secret = pngSaying(`token=${TOKEN}`);
    const leaking = craft({
      text: topicText('Loans', ['assets/D-001/list.png', 'assets/D-001/ok.png'], `\napi_key: ${TOKEN}\n`),
      design: { topic: 'D-001', version: 2, element: TOKEN, pinned: false },
      images: [image(list, secret), image('design/assets/D-001/ok.png'), image(`design/assets/D-001/${TOKEN}.png`)],
      omitted: [{ path: `design/${TOKEN}.png`, topic: 'D-001', reason: 'MISSING' }],
    });
    await check('the preview says where, never what', async () => {
      const answer = await ok(preview(ctx, leaking, 'leak'));
      const places = answer.securityWarnings.map(({ path: place }) => place);
      for (const place of ['files[0].content', 'tasks[0].design.element', 'designImages.images[0]', 'designImages.images[2].path', 'designImages.omitted[0].path']) {
        assert.ok(places.includes(place), `${place}: ${places}`);
      }
      assert.ok(!JSON.stringify(answer).includes(TOKEN));
      assert.ok(answer.design.omitted.some(({ path: name, reason }) => name === list && reason === 'SENSITIVE'));
    });
    await check('the preview of an unchanged import counts the image it brings along (T-503)', async () => {
      const only = craft({ images: [image(list, secret)] });
      const images = async mode => {
        const { design, canImport } = await ok(preview(ctx, only, `look${mode}`));
        return [design.images, design.omitted.some(({ path: name }) => name === list), canImport];
      };
      assert.deepEqual(await images(''), [0, true, true]);
      assert.deepEqual(await images('&sensitiveMode=redact'), [0, true, true]);
      assert.deepEqual(await images('&sensitiveMode=allow'), [1, false, true]);
      const loud = await ok(preview(ctx, leaking, 'leak&sensitiveMode=allow'));
      assert.ok(!JSON.stringify(loud).includes(TOKEN));
    });
    await check('imported as recommended: the text is redacted, such images are left out and named', async () => {
      const answer = await ok(importAs(ctx, leaking, 'leak'), 201);
      assert.ok(!JSON.stringify(answer).includes(TOKEN));
      gone(`leak/${list}`);
      assert.ok(fs.existsSync(path.join(ctx.projectsDir, 'leak', 'design/assets/D-001/ok.png')));
      const { content, version } = await topicOf(ctx, 'leak', 'D-001');
      assert.ok(!content.includes(TOKEN) && /REDACTED/.test(content));
      assert.equal(version, 2);
      assert.deepEqual(fs.readdirSync(path.join(ctx.projectsDir, 'leak/design/assets/D-001')), ['ok.png']);
    });
    await check('unchanged only with the confirmation', async () => {
      const only = craft({ images: [image(list, secret)] });
      const refused = await importAs(ctx, only, 'allowed', '&sensitiveMode=allow');
      assert.deepEqual([refused.status, refused.body.code], [422, 'SENSITIVE_CONFIRMATION_REQUIRED']);
      await ok(importAs(ctx, only, 'allowed', '&sensitiveMode=allow', { 'X-FlowBoard-Sensitive-Confirmation': 'I UNDERSTAND AND WANT TO IMPORT UNCHANGED' }), 201);
      assert.ok(fs.readFileSync(path.join(ctx.projectsDir, 'allowed', list)).equals(secret));
    });
    await check('nothing of it is in the log', () => assert.ok(!ctx.readLogs().includes(TOKEN)));

    console.log('# 9. an import that fails leaves no half project');
    for (const phase of ['staging', 'project', 'task', 'file', 'images', 'canvas', 'finalize']) {
      await check(`stopped at ${phase}: not visible, and repeating it completes it`, async () => {
        const target = `stop-${phase}`;
        const bundle = craft({ images: [image(list)] });
        const stopped = await importAs(ctx, bundle, target, '', { 'X-FlowBoard-Test-Import-Failure': phase });
        assert.deepEqual([stopped.status, stopped.body.state], [500, 'failed']);
        assert.ok(!(await ok(ctx.api('GET', '/projects'))).projects.some(({ name }) => name === target));
        assert.equal((await ctx.api('GET', `/projects/${target}/design`)).status, 404);
        assert.deepEqual(fs.readdirSync(path.join(ctx.projectsDir, '.flowboard-import-staging')), []);
        await ok(importAs(ctx, bundle, target), 201);
        assert.equal((await topicOf(ctx, target, 'D-001')).version, 2);
        assert.equal((await taskOf(ctx, target, 'T-001')).design.version, 2);
        assert.deepEqual(fs.readdirSync(path.join(ctx.projectsDir, target, 'design/assets/D-001')), ['list.png']);
      });
    }
    await check('another image that took the place meanwhile is not accepted as the one of the bundle', async () => {
      const bundle = craft({ images: [image(list)] });
      await importAs(ctx, bundle, 'taken', '', { 'X-FlowBoard-Test-Import-Failure': 'images' });
      fs.writeFileSync(path.join(ctx.projectsDir, 'taken', list), jpeg());
      const answer = await importAs(ctx, bundle, 'taken');
      assert.deepEqual([answer.status, answer.body.code], [409, 'IMPORT_FILE_CONFLICT']);
      assert.ok(fs.readFileSync(path.join(ctx.projectsDir, 'taken', list)).equals(jpeg()), 'and it is not replaced');
    });
    await check('an import whose topic ends up with another version is not finished', async () => {
      const db = new Database(ctx.dbPath);
      try {
        db.exec("CREATE TRIGGER shift AFTER INSERT ON design_versions WHEN NEW.project = 'shifted' BEGIN UPDATE design_versions SET version = 9 WHERE rowid = NEW.rowid; END");
        const answer = await importAs(ctx, craft({ images: [image(list)] }), 'shifted');
        assert.deepEqual([answer.status, answer.body.code, answer.body.state], [500, 'DESIGN_VERSION_VERIFY_FAILED', 'failed']);
        assert.equal((await ctx.api('GET', '/projects/shifted/design')).status, 404);
      } finally {
        db.exec('DROP TRIGGER IF EXISTS shift');
        db.close();
      }
    });
    await check('a link put in the way meanwhile is not followed', async () => {
      const bundle = craft({ images: [image(list)] });
      for (const [name, link] of [['linked', 'design/assets'], ['linked-all', 'design']]) {
        await importAs(ctx, bundle, name, '', { 'X-FlowBoard-Test-Import-Failure': 'file' });
        const away = path.join(ctx.tempRoot, `away-${name}`);
        fs.mkdirSync(away);
        const inTheWay = path.join(ctx.projectsDir, name, link);
        fs.mkdirSync(path.dirname(inTheWay), { recursive: true });
        fs.symlinkSync(away, inTheWay);
        const answer = await importAs(ctx, bundle, name);
        assert.deepEqual([answer.status, answer.body.code], [422, 'PATH_SYMLINK'], link);
        assert.deepEqual(fs.readdirSync(away), [], link);
      }
    });
  }, { env: { NODE_ENV: 'test' } });
}

(async () => {
  await units();
  await travelling();
  await missing();
  await hostile();
  console.log(`\nT-543-8 design topics in bundles: ${passed} passed, ${failed} failed`);
  if (!failed) process.exitCode = 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
