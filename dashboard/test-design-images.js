'use strict';

/**
 * T-543-6: the images of design topics. What is accepted and delivered, that a
 * name is never written twice, the checksums versions keep, and the way through
 * the server and the Gateway passthrough.
 *
 * Run: node test-design-images.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Database = require('libsql');
const { createDesignReader } = require('./design-reader.js');
const { createDesignImages } = require('./design-images.js');
const { createDesignVersions, setAsideVersions } = require('./design-versions.js');
const { withDesignApp } = require('./test-support/design-app.js');
const { jpeg, png, webp } = require('./test-support/images.js');
const { onlyFetch } = require('./test-support/only-fetch.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const MB = 1024 * 1024;
const HOUR = 3600000;
const SECRET = 'outside-content-that-must-not-be-served';

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const has = (warnings, pattern) => warnings.some(warning => pattern.test(warning));
const about = warnings => warnings.filter(warning => /image|referenced file/i.test(warning));
const get = async (app, url) => {
  const answer = await app.api('GET', url);
  assert.equal(answer.status, 200, `${url}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const topicText = (...files) => `# T\n\n## Screens\n\n### One\n\nThe look.\n\n${files.map(file => `- file: [x](${file})`).join('\n')}\n`;
const upload = (app, filename, bytes, id = 'D-001') => app.api('POST', `/${id}/assets`, { filename, contentBase64: bytes.toString('base64') });
const asset = (app, file, id = 'D-001') => app.api('GET', `/${id}/assets?path=${encodeURIComponent(file)}`);
const bytesOf = answer => Buffer.from(answer.body.contentBase64, 'base64');
const put = (app, file, bytes) => {
  const target = path.join(app.context, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
};
// The table is there once something was noted.
const noted = app => (app.sql("SELECT 1 FROM sqlite_master WHERE name = 'design_images'").length
  ? app.sql('SELECT version, path FROM design_images ORDER BY version, path').map(row => `${row.version} ${row.path}`) : []);

async function uploading() {
  console.log('# 1. upload: PNG, JPEG and WebP up to 5 MB, by content');
  await withDesignApp(async app => {
    app.write('D-001-a.md', '# A\n');
    const folder = path.join(app.context, 'design-assets/D-001');

    await check('the three types are stored below design-assets/D-<number>/', async () => {
      for (const [name, bytes, mime] of [['a.png', png(), 'image/png'], ['b.jpg', jpeg(), 'image/jpeg'], ['c.webp', webp(), 'image/webp'], ['d.JPEG', jpeg(), 'image/jpeg']]) {
        const answer = await upload(app, name, bytes);
        assert.equal(answer.status, 201, JSON.stringify(answer.body));
        assert.deepEqual([answer.body.path, answer.body.file, answer.body.mime, answer.body.size, answer.body.warnings],
          [`design-assets/D-001/${name}`, `context/design-assets/D-001/${name}`, mime, bytes.length, []]);
        assert.ok(fs.readFileSync(path.join(folder, name)).equals(bytes));
      }
    });
    await check('the content decides, not the ending: the stored name ends in what it is', async () => {
      assert.equal((await upload(app, 'jpeg-inside.png', jpeg())).body.path, 'design-assets/D-001/jpeg-inside.jpg');
      assert.equal((await upload(app, 'no-ending', png())).body.path, 'design-assets/D-001/no-ending.png');
      const odd = await upload(app, 'drawing.svg', png());
      assert.equal(odd.body.path, 'design-assets/D-001/drawing.svg.png');
      assert.ok(has(odd.body.warnings, /stored as drawing\.svg\.png/));
    });
    await check('anything else is refused with a clear message and nothing is written', async () => {
      const before = fs.readdirSync(folder).sort();
      for (const content of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<!doctype html><script>1</script>', 'GIF89a......', 'plain text']) {
        const answer = await upload(app, 'x.png', Buffer.from(content));
        assert.equal(answer.status, 415, content);
        assert.equal(answer.body.code, 'ASSET_NOT_IMAGE');
        assert.match(answer.body.error, /PNG, JPEG or WebP/);
      }
      assert.deepEqual(fs.readdirSync(folder).sort(), before);
    });
    await check('5 MB is accepted, one byte more is not', async () => {
      assert.equal((await upload(app, 'full.png', png({ size: 5 * MB }))).status, 201);
      const answer = await upload(app, 'over.png', png({ size: 5 * MB + 1 }));
      assert.deepEqual([answer.status, answer.body.code], [413, 'ASSET_TOO_LARGE']);
      assert.match(answer.body.error, /5 MB/);
      assert.ok(!fs.existsSync(path.join(folder, 'over.png')));
    });
    await check('broken requests are refused', async () => {
      for (const contentBase64 of [undefined, '', 'not base64!', 'abc', 7]) {
        const answer = await app.api('POST', '/D-001/assets', { filename: 'x.png', contentBase64 });
        assert.deepEqual([answer.status, answer.body.code], [400, 'ASSET_CONTENT_INVALID'], String(contentBase64));
      }
      for (const filename of [undefined, '', '../x.png', 'a/b.png', 'a\\b.png', '.hidden.png', 'a\u0000.png', `${'n'.repeat(201)}.png`]) {
        const answer = await app.api('POST', '/D-001/assets', { filename, contentBase64: png().toString('base64') });
        assert.deepEqual([answer.status, answer.body.code], [400, 'ASSET_NAME_INVALID'], JSON.stringify(filename));
      }
      assert.equal((await upload(app, 'x.png', png(), 'D-009')).status, 404, 'no such topic');
      assert.equal((await upload(app, 'x.png', png(), 'nonsense')).status, 404);
      assert.ok(!fs.existsSync(path.join(app.context, 'x.png')));
    });
    await check('other characters become plain ones, so that the path can be written as a link', async () => {
      const answer = await upload(app, 'Über uns (neu) #2%20.png', png());
      assert.equal(answer.body.path, 'design-assets/D-001/Uber-uns-neu-2-20.png');
    });
  });

  console.log('# 2. a name is never written twice');
  await withDesignApp(async app => {
    app.write('D-001-a.md', '# A\n');
    const file = path.join(app.context, 'design-assets/D-001/list.png');
    await upload(app, 'list.png', png());

    await check('a taken name answers 409 with a free one, and the file stays', async () => {
      put(app, 'design-assets/D-001/list-2.png', png());
      const answer = await upload(app, 'list.png', png({ color: [0, 0, 250] }));
      assert.deepEqual([answer.status, answer.body.code, answer.body.suggestion], [409, 'ASSET_EXISTS', 'list-3.png']);
      assert.match(answer.body.error, /never overwritten/);
      assert.ok(fs.readFileSync(file).equals(png()));
      assert.equal((await upload(app, answer.body.suggestion, png())).status, 201);
    });
    await check('a name whose image a version knows stays taken after the file is gone, except for that image', async () => {
      app.write('D-001-a.md', topicText('design-assets/D-001/list.png'));
      await get(app, '/D-001');
      fs.rmSync(file);
      const other = await upload(app, 'list.png', png({ color: [0, 0, 250] }));
      assert.deepEqual([other.status, other.body.suggestion], [409, 'list-4.png']);
      assert.ok(!fs.existsSync(file));
      assert.equal((await upload(app, 'list.png', png())).status, 201, 'the image of that name may come back');
    });
    await check('a link in the place of the name is not written through', async () => {
      const outside = path.join(app.context, '..', 'outside.png');
      fs.symlinkSync(outside, path.join(app.context, 'design-assets/D-001/link.png'));
      const answer = await upload(app, 'link.png', png());
      assert.ok([403, 409].includes(answer.status), `${answer.status}`);
      assert.ok(!fs.existsSync(outside));
    });
    await check('a design-assets folder that leads out of context/ is refused', async () => {
      const away = path.join(app.context, '..', 'away');
      fs.mkdirSync(away);
      fs.rmSync(path.join(app.context, 'design-assets'), { recursive: true });
      fs.symlinkSync(away, path.join(app.context, 'design-assets'));
      const answer = await upload(app, 'x.png', png());
      assert.deepEqual([answer.status, answer.body.code], [403, 'ASSET_NOT_WRITABLE']);
      assert.ok(!answer.body.error.includes(app.context), 'no path of the server');
      assert.deepEqual(fs.readdirSync(away), []);
    });
  });
}

async function delivering() {
  console.log('# 3. delivery: only images a topic refers to');
  await withDesignApp(async app => {
    const project = path.dirname(app.context);
    put(app, 'shots/one.png', png());
    put(app, 'design-assets/D-001/two two.webp', webp());
    put(app, 'unused.png', png());
    put(app, 'big.png', png({ size: 5 * MB + 1 }));
    put(app, 'fake.png', Buffer.from(`<svg>${SECRET}</svg>`));
    put(app, 'notes.txt', Buffer.from(SECRET));
    put(app, 'photo.bin', jpeg());
    put(app, 'other.png', png());
    fs.writeFileSync(path.join(project, 'secret.png'), Buffer.concat([png(), Buffer.from(SECRET)]));
    fs.symlinkSync(path.join(project, 'secret.png'), path.join(app.context, 'leak.png'));
    fs.symlinkSync(path.join(project, 'nothing-there.png'), path.join(app.context, 'dangling.png'));
    fs.symlinkSync(project, path.join(app.context, 'up'));
    app.write('D-001-a.md', topicText('shots/one.png', 'design-assets/D-001/two%20two.webp#part', 'big.png', 'fake.png',
      'notes.txt', 'photo.bin', 'leak.png', 'dangling.png', 'up/secret.png', '../secret.png', 'gone.png'));
    app.write('D-002-b.md', topicText('other.png'));

    await check('a referenced image comes with type, size and content, wherever it lies in context/', async () => {
      for (const [file, bytes, mime] of [['shots/one.png', png(), 'image/png'], ['design-assets/D-001/two two.webp', webp(), 'image/webp'], ['photo.bin', jpeg(), 'image/jpeg']]) {
        const answer = await asset(app, file);
        assert.equal(answer.status, 200, `${file}: ${JSON.stringify(answer.body)}`);
        assert.deepEqual(Object.keys(answer.body).sort(), ['contentBase64', 'mime', 'replaced', 'size']);
        assert.deepEqual([answer.body.mime, answer.body.size], [mime, bytes.length]);
        assert.ok(bytesOf(answer).equals(bytes));
      }
      assert.equal((await asset(app, 'shots/../shots/one.png')).status, 200);
    });
    await check('a file no version of this topic refers to is not delivered, whether it exists or not', async () => {
      const answers = [];
      for (const file of ['unused.png', 'never-there.png', 'other.png', 'D-001-a.md', '../secret.png', '../../x', '/etc/hosts', 'shots']) {
        const answer = await asset(app, file);
        answers.push([answer.status, answer.body.code, answer.body.error]);
      }
      assert.deepEqual([...new Set(answers.map(String))], [String([404, 'ASSET_NOT_FOUND', 'This topic has no image at that path'])]);
      assert.equal((await asset(app, 'other.png', 'D-002')).status, 200);
    });
    await check('other files a topic refers to are not delivered', async () => {
      for (const file of ['notes.txt', 'fake.png']) {
        const answer = await asset(app, file);
        assert.deepEqual([answer.status, answer.body.code], [415, 'ASSET_NOT_IMAGE'], file);
        assert.ok(!JSON.stringify(answer.body).includes(SECRET));
      }
      const big = await asset(app, 'big.png');
      assert.deepEqual([big.status, big.body.code], [413, 'ASSET_TOO_LARGE']);
    });
    await check('nothing outside context/ is read, and the answer tells nothing about it', async () => {
      const answers = [];
      for (const file of ['leak.png', 'dangling.png', 'up/secret.png', 'gone.png']) {
        const answer = await asset(app, file);
        answers.push(String([answer.status, answer.body.code, answer.body.error]));
      }
      assert.deepEqual([...new Set(answers)], [String([404, 'ASSET_MISSING', 'The referenced image is not there'])]);
      assert.equal((await asset(app, '../secret.png')).status, 404);
    });
    await check('broken requests', async () => {
      assert.equal((await app.api('GET', '/D-001/assets')).body.code, 'ASSET_PATH_REQUIRED');
      assert.equal((await app.api('GET', '/D-001/assets?path=a&path=b')).body.code, 'ASSET_PATH_REQUIRED');
      assert.equal((await asset(app, 'one.png', 'D-009')).status, 404);
      assert.equal((await asset(app, 'one.png', 'nonsense')).status, 404);
    });
    await check('topic and list name the images; what cannot be shown has a notice', async () => {
      const topic = await get(app, '/D-001');
      const [listed] = (await get(app, '')).topics;
      assert.deepEqual(listed.images, topic.images);
      assert.deepEqual(topic.images.map(image => image.path),
        ['shots/one.png', 'design-assets/D-001/two two.webp', 'big.png', 'fake.png', 'photo.bin']);
      assert.ok(has(topic.warnings, /"big\.png" is larger than 5 MB/));
      assert.ok(has(topic.warnings, /"fake\.png" is not a PNG, JPEG or WebP image/));
      assert.ok(!has(topic.warnings, /notes\.txt/), 'other files are none of the images');
      assert.ok(!JSON.stringify(topic).includes(SECRET));
    });
  });

  console.log('# 4. an old version keeps showing its image');
  await withDesignApp(async app => {
    put(app, 'old.png', png());
    put(app, 'new.png', png({ color: [0, 0, 250] }));
    app.write('D-001-a.md', topicText('old.png'));
    await get(app, '/D-001');
    app.age(3);
    app.write('D-001-a.md', topicText('new.png'));
    await get(app, '/D-001');

    await check('the image of an earlier version is still delivered', async () => {
      assert.ok(bytesOf(await asset(app, 'old.png')).equals(png()));
      const version = await get(app, '/D-001?version=1');
      assert.deepEqual(version.images.map(image => image.path), ['old.png']);
    });
    await check('also from a version whose images were never noted', async () => {
      app.db.exec('DROP TABLE design_images');
      assert.equal((await asset(app, 'old.png')).status, 200);
    });
    await check('also after the topic file is gone', async () => {
      fs.rmSync(path.join(app.context, 'D-001-a.md'));
      assert.equal((await asset(app, 'old.png')).status, 200);
      assert.equal((await asset(app, 'new.png')).status, 200);
      assert.equal((await asset(app, 'never.png')).status, 404);
    });
  });

  await withDesignApp(async app => {
    await check('an image that only a replaced text named is not delivered any more', async () => {
      put(app, 'wrong.png', png());
      put(app, 'right.png', png());
      app.write('D-001-a.md', topicText('wrong.png'));
      const { revision } = await get(app, '/D-001');
      assert.equal((await asset(app, 'wrong.png')).status, 200);
      await app.api('PUT', '/D-001', { content: topicText('right.png'), expectedRevision: revision, editorial: true });
      assert.equal((await asset(app, 'right.png')).status, 200);
      assert.equal((await asset(app, 'wrong.png')).status, 404);
    });
  });
}

async function checksums() {
  console.log('# 5. versions keep the checksums of their images');
  await withDesignApp(async app => {
    const file = path.join(app.context, 'a.png');
    put(app, 'a.png', png());
    put(app, 'b.png', png({ color: [1, 2, 3] }));
    app.write('D-001-a.md', topicText('a.png', 'b.png'));

    await check('reading notes them with the version, once', async () => {
      const topic = await get(app, '/D-001');
      assert.deepEqual(about(topic.warnings), []);
      assert.deepEqual(noted(app), ['1 a.png', '1 b.png']);
      const changes = app.sql('SELECT total_changes() AS n')[0].n;
      await get(app, '/D-001');
      await get(app, '');
      assert.equal(app.sql('SELECT total_changes() AS n')[0].n, changes, 'reading again writes nothing');
    });
    await check('writing a topic notes the images of the new version', async () => {
      put(app, 'c.png', png({ color: [9, 9, 9] }));
      const { revision } = await get(app, '/D-001');
      const answer = await app.api('PUT', '/D-001', { content: topicText('a.png', 'c.png'), expectedRevision: revision });
      assert.equal(answer.body.version, 2);
      assert.deepEqual(noted(app), ['1 a.png', '1 b.png', '2 a.png', '2 c.png']);
    });
    await check('an edit that is only seen through the changes is noted too', async () => {
      app.age(3);
      put(app, 'd.png', png({ color: [4, 4, 4] }));
      app.write('D-001-a.md', topicText('a.png', 'c.png', 'd.png'));
      await get(app, '/D-001/changes?from=1');
      assert.ok(noted(app).includes('3 d.png'), noted(app).join(', '));
    });
    await check('a file that was only touched or written again with the same image gives no notice', async () => {
      fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
      assert.deepEqual(about((await get(app, '/D-001')).warnings), []);
      fs.writeFileSync(file, png());
      assert.deepEqual(about((await get(app, '/D-001')).warnings), []);
    });
    await check('an image replaced outside is reported by the topic and in the list, also with old times', async () => {
      const { atime, mtime } = fs.statSync(file);
      fs.writeFileSync(file, png({ color: [0, 200, 0] }));
      fs.utimesSync(file, atime, mtime);
      const topic = await get(app, '/D-001');
      assert.ok(has(topic.warnings, /"a\.png" was replaced .*new file name/), topic.warnings.join(' | '));
      assert.ok(has((await get(app, '')).topics[0].warnings, /"a\.png" was replaced/));
      assert.ok(has((await get(app, '/D-001?version=1')).warnings, /"a\.png" was replaced/));
    });
    await check('a later version does not take the new content for granted', async () => {
      app.age(3);
      app.write('D-001-a.md', `${topicText('a.png')}\nMore text.\n`);
      const topic = await get(app, '/D-001');
      assert.equal(topic.version, 4);
      assert.ok(has(topic.warnings, /"a\.png" was replaced/));
      assert.deepEqual([...new Set(app.sql("SELECT sha256 FROM design_images WHERE path = 'a.png'").map(row => row.sha256))].length, 1);
    });
    await check('putting the image back ends the notice', async () => {
      fs.writeFileSync(file, png());
      assert.deepEqual(about((await get(app, '/D-001')).warnings), []);
    });
    await check('something else under the name, or a link leading out, is reported', async () => {
      fs.writeFileSync(file, 'no image any more');
      assert.ok(has((await get(app, '/D-001')).warnings, /"a\.png" was replaced/));
      fs.writeFileSync(file, png({ size: 5 * MB + 1 }));
      assert.ok(has((await get(app, '/D-001')).warnings, /"a\.png" was replaced/));
      fs.rmSync(file);
      fs.symlinkSync(path.join(app.context, '..', 'x.png'), file);
      assert.ok(has((await get(app, '/D-001')).warnings, /"a\.png" that this topic had is gone/));
      fs.rmSync(file);
    });
    await check('a deleted image is reported', async () => {
      const topic = await get(app, '/D-001');
      assert.ok(has(topic.warnings, /"a\.png" that this topic had is gone/), topic.warnings.join(' | '));
      assert.ok(has((await get(app, '?')).topics[0].warnings, /"a\.png" that this topic had is gone/));
    });
    await check('a new project under an old name inherits no checksums', async () => {
      setAsideVersions(app.db, 'p');
      put(app, 'a.png', png({ color: [0, 200, 0] }));
      const topic = await get(app, '/D-001');
      assert.deepEqual([topic.version, about(topic.warnings)], [1, []]);
    });
  });

  console.log('# 6. reading does not depend on the table');
  await withDesignApp(async app => {
    put(app, 'a.png', png());
    app.write('D-001-a.md', topicText('a.png'));

    await check('without the tables a topic is read, listed and its image delivered', async () => {
      await get(app, '/D-001');
      app.db.exec('DROP TABLE design_images; DROP TABLE design_versions;');
      assert.equal((await asset(app, 'a.png')).status, 200);
      const topic = await get(app, '/D-001');
      assert.deepEqual([topic.images.length, about(topic.warnings)], [1, []]);
      assert.equal((await get(app, '')).topics[0].images.length, 1);
    });
    await check('while the database is locked they are read and uploaded', async () => {
      const lock = new Database(app.dbPath);
      lock.exec('BEGIN EXCLUSIVE');
      try {
        app.write('D-001-a.md', topicText('a.png', 'gone.png'));
        const topic = await get(app, '/D-001');
        assert.equal(topic.images.length, 1);
        assert.equal((await asset(app, 'a.png')).status, 200);
        assert.equal((await upload(app, 'new.png', png())).status, 201);
      } finally {
        lock.exec('ROLLBACK');
        lock.close();
      }
    });
    await check('if the stored checksums cannot be read, reading says so and nothing is uploaded', async () => {
      app.db.exec('DROP TABLE IF EXISTS design_images; CREATE TABLE design_images (something TEXT);');
      const topic = await get(app, '/D-001');
      assert.ok(has(topic.warnings, /cannot be compared/), topic.warnings.join(' | '));
      assert.equal(topic.images.length, 1);
      assert.equal((await asset(app, 'a.png')).status, 200);
      await new Promise(resolve => setTimeout(resolve, 2100));
      const answer = await upload(app, 'other.png', png());
      assert.deepEqual([answer.status, answer.body.code], [503, 'VERSIONS_UNAVAILABLE']);
      assert.ok(!fs.existsSync(path.join(app.context, 'design-assets/D-001/other.png')));
    });
  });
}

/** Asks until every image was looked at: on a busy computer one request does not wait for all of them. */
async function untilLooked(ask) {
  for (const started = performance.now(); performance.now() - started < 2 * 60 * 1000;) {
    const topic = await ask();
    if (!has(topic.warnings, /still being checked/)) return topic;
    await sleep(20);
  }
  throw new Error('the images are still being checked after 2 minutes');
}
const looked = (app, url) => untilLooked(() => get(app, url));

async function cost() {
  console.log('# 7. looking at many large images');
  await withDesignApp(async app => {
    const files = Array.from({ length: 40 }, (_, i) => `shots/${i}.png`);
    const image = png({ size: 5 * MB });
    for (const file of files) put(app, file, image);
    app.write('D-001-a.md', topicText(...files));

    // Which files are opened.
    const opened = [];
    const open = fs.promises.open;
    fs.promises.open = (file, ...rest) => { if (String(file).includes('shots')) opened.push(file); return open(file, ...rest); };
    try {
      await check('an unchanged image is read once, not again with every request', async () => {
        await looked(app, '/D-001');
        assert.equal(opened.length, files.length);
        await get(app, '/D-001');
        await get(app, '');
        assert.equal(opened.length, files.length);
      });
    } finally {
      fs.promises.open = open;
    }

    await check('a request does not wait long: the rest goes on and is there the next time', async () => {
      for (const file of files) fs.utimesSync(path.join(app.context, file), new Date(), new Date(Date.now() + 5000));
      const versions = createDesignVersions({ getDb: () => app.db });
      const reader = createDesignReader({
        projectsDir: path.dirname(path.dirname(app.context)),
        resolveFile: (projectDir, file) => ({ ok: true, resolved: path.join(projectDir, file) }),
        versions,
        images: createDesignImages({ resolveFile: () => null, versions }),
        limits: { imageMs: 1, listImageMs: 1 },
      });
      try {
        const first = await reader.getTopic('p', 'D-001');
        assert.ok(has(first.warnings, /still being checked/), first.warnings.join(' | '));
        assert.equal(first.images.length, files.length);
        assert.ok(has((await reader.listTopics('p'))[0].warnings, /still being checked/));
        assert.deepEqual(about((await untilLooked(() => reader.getTopic('p', 'D-001'))).warnings), []);
      } finally {
        reader.close();
      }
    });

    await check('the server keeps answering while it reads them', async () => {
      for (const file of files) fs.utimesSync(path.join(app.context, file), new Date(), new Date(Date.now() + 9000));
      const { most, hashed } = await bytesPerTurn(async () => {
        assert.deepEqual(about((await looked(app, '/D-001')).warnings), []);
      });
      assert.ok(hashed >= files.length * image.length, `only ${(hashed / MB).toFixed(0)} MB were seen being hashed`);
      // A few images between two turns, never all of them in one piece.
      assert.ok(most <= 4 * image.length, `${(most / MB).toFixed(0)} MB between two turns of the event loop`);
    });
  });
}

/** Puts `replacement` in place of `object[name]` while `fn` runs. */
async function replacing(object, name, replacement, fn) {
  const original = object[name];
  object[name] = replacement(original);
  try { return await fn(); } finally { object[name] = original; }
}

/**
 * Runs `fn` and counts the bytes it hashes: all of them, and the most that are
 * hashed, or read synchronously, between two turns of the event loop. Unlike
 * the time a turn takes, this does not depend on how busy the computer is.
 */
async function bytesPerTurn(fn) {
  let turn = { hashed: 0, read: 0 }, most = 0, hashed = 0, counting = true, inRead = false;
  const count = (kind, length) => { turn[kind] += length; most = Math.max(most, turn[kind]); };
  const next = () => { turn = { hashed: 0, read: 0 }; if (counting) setImmediate(next); };
  setImmediate(next);
  const hashes = create => (...args) => {
    const hash = create(...args);
    const update = hash.update.bind(hash);
    hash.update = (data, ...rest) => { hashed += data.length; count('hashed', data.length); update(data, ...rest); return hash; };
    return hash;
  };
  // readFileSync may call readSync itself: those bytes count once.
  const reads = read => (...args) => {
    if (inRead) return read(...args);
    inRead = true;
    try {
      const result = read(...args);
      count('read', typeof result === 'number' ? result : result.length);
      return result;
    } finally {
      inRead = false;
    }
  };
  try {
    await replacing(crypto, 'createHash', hashes, () =>
      replacing(fs, 'readFileSync', reads, () => replacing(fs, 'readSync', reads, fn)));
  } finally {
    counting = false;
  }
  return { most, hashed };
}

async function halfCopies() {
  console.log('# 8. a checksum is only noted of a whole file that stays as it is');
  // The waiting time passes when the test says so, not while a busy computer is slow.
  let ahead = 0;
  const wait = () => { ahead += HOUR; };
  await replacing(performance, 'now', now => () => now.call(performance) + ahead, () => withDesignApp(async app => {
    const whole = png({ size: 4000 });
    put(app, 'a.png', whole.subarray(0, 2000));
    app.write('D-001-a.md', topicText('a.png'));
    const read = () => get(app, '/D-001');

    await check('a copy that pauses halfway is never taken for the image', async () => {
      await read();
      wait();
      const paused = await read();
      assert.deepEqual(noted(app), []);
      assert.ok(has(paused.warnings, /"a\.png" is not complete yet/), paused.warnings.join(' | '));
      put(app, 'a.png', whole);
      await read();
      assert.deepEqual(noted(app), [], 'it has only just changed');
      wait();
      const done = await read();
      assert.deepEqual([noted(app), about(done.warnings), done.images[0].replaced], [['1 a.png'], [], false]);
    });
    await check('the same for the other types', async () => {
      put(app, 'b.jpg', jpeg().subarray(0, 20));
      put(app, 'c.webp', webp().subarray(0, 20));
      app.write('D-002-b.md', topicText('b.jpg', 'c.webp'));
      await get(app, '/D-002');
      wait();
      const topic = await get(app, '/D-002');
      assert.equal(topic.warnings.filter(warning => /not complete yet or is damaged/.test(warning)).length, 2, topic.warnings.join(' | '));
      put(app, 'b.jpg', jpeg());
      put(app, 'c.webp', webp());
      await get(app, '/D-002');
      wait();
      assert.deepEqual(about((await get(app, '/D-002')).warnings), []);
      assert.equal(app.sql("SELECT count(*) AS n FROM design_images WHERE topic = 'D-002'")[0].n, 2);
    });
    await check('a file that changes again within the waiting time is not noted as it was', async () => {
      put(app, 'd.png', png({ color: [1, 1, 1] }));
      app.write('D-003-c.md', topicText('d.png'));
      await get(app, '/D-003');
      put(app, 'd.png', png({ color: [2, 2, 2] }));
      wait();
      await get(app, '/D-003');
      assert.ok(!noted(app).some(row => row.endsWith(' d.png')), 'it has only just changed');
      wait();
      const topic = await get(app, '/D-003');
      assert.deepEqual([about(topic.warnings), topic.images[0].replaced], [[], false]);
      assert.equal(app.sql("SELECT count(*) AS n FROM design_images WHERE topic = 'D-003'")[0].n, 1);
    });
    await check('times ahead of the clock do not keep a file from ever being noted', async () => {
      await replacing(Date, 'now', now => () => now() - 1000 * HOUR, async () => {
        put(app, 'e.png', png({ color: [3, 3, 3] }));
        app.write('D-004-d.md', topicText('e.png'));
        const count = () => noted(app).filter(row => row.endsWith(' e.png')).length;
        await get(app, '/D-004');
        assert.equal(count(), 0);
        wait();
        await get(app, '/D-004');
        assert.equal(count(), 1);
      });
    });
    const rowsOf = topic => app.sql('SELECT count(*) AS n FROM design_images WHERE topic = ?', topic)[0].n;
    // Read, wait, read: what a file that stays as it is gets.
    const settled = async id => {
      await get(app, `/${id}`);
      wait();
      return get(app, `/${id}`);
    };
    const video = Buffer.from('....ftypmp42 the video of a motion photo');

    await check('data behind the end of an image is no defect, and a replaced image is still seen', async () => {
      const cases = {
        'motion.jpg': Buffer.concat([jpeg(), video]),
        'maker.jpg': Buffer.concat([jpeg(), Buffer.from('maker data SEFT')]),
        'zeros.jpg': Buffer.concat([jpeg(), Buffer.alloc(64)]),
        'more.png': Buffer.concat([png(), video]),
        'more.webp': Buffer.concat([webp(), video]),
      };
      for (const [name, bytes] of Object.entries(cases)) put(app, name, bytes);
      app.write('D-005-e.md', topicText(...Object.keys(cases)));
      const topic = await settled('D-005');
      assert.deepEqual([about(topic.warnings), rowsOf('D-005')], [[], 5]);
      assert.deepEqual(topic.images.map(image => image.replaced), [false, false, false, false, false]);

      put(app, 'motion.jpg', Buffer.concat([jpeg({ fill: 0x55 }), video]));
      put(app, 'maker.jpg', Buffer.concat([jpeg(), Buffer.from('other data behind it')]));
      const later = await get(app, '/D-005');
      assert.deepEqual(later.images.map(image => image.replaced), [true, false, false, false, false]);
      assert.deepEqual([(await asset(app, 'motion.jpg', 'D-005')).body.replaced, (await asset(app, 'maker.jpg', 'D-005')).body.replaced], [true, false]);
    });
    await check('a JPEG cut off right behind the preview inside it is not taken for the image', async () => {
      const photo = jpeg();
      put(app, 'cut.jpg', photo.subarray(0, photo.indexOf(Buffer.from([0xff, 0xd9])) + 2));
      app.write('D-006-f.md', topicText('cut.jpg'));
      await settled('D-006');
      assert.equal(rowsOf('D-006'), 0);
      put(app, 'cut.jpg', photo);
      assert.deepEqual([about((await settled('D-006')).warnings), rowsOf('D-006')], [[], 1]);
    });
    await check('a copy that pauses behind the image raises no false alarm later', async () => {
      put(app, 'paused.jpg', Buffer.concat([jpeg(), video.subarray(0, 10)]));
      app.write('D-007-g.md', topicText('paused.jpg'));
      await settled('D-007');
      put(app, 'paused.jpg', Buffer.concat([jpeg(), video]));
      const topic = await settled('D-007');
      assert.deepEqual([about(topic.warnings), topic.images[0].replaced, rowsOf('D-007')], [[], false, 1]);
    });
  }, { limits: { settleMs: HOUR } }));

  await withDesignApp(async app => {
    await check('an uploaded photo with data behind it stays the same image when read from disk', async () => {
      app.write('D-001-a.md', '# A\n');
      const photo = Buffer.concat([jpeg(), Buffer.from('maker data')]);
      await upload(app, 'photo.jpg', photo);
      app.write('D-001-a.md', topicText('design-assets/D-001/photo.jpg'));
      await get(app, '/D-001');
      fs.utimesSync(path.join(app.context, 'design-assets/D-001/photo.jpg'), new Date(), new Date(Date.now() + 5000));
      const topic = await get(app, '/D-001');
      assert.deepEqual([topic.images[0].replaced, (await asset(app, 'design-assets/D-001/photo.jpg')).body.replaced], [false, false]);
    });
  });

  await withDesignApp(async app => {
    await check('an uploaded image is complete and noted at once, a copied one waits', async () => {
      app.write('D-001-a.md', '# A\n');
      await upload(app, 'up.png', png());
      put(app, 'copied.png', png());
      app.write('D-001-a.md', topicText('design-assets/D-001/up.png', 'copied.png'));
      await get(app, '/D-001');
      assert.deepEqual(noted(app), ['1 design-assets/D-001/up.png']);
    });
  }, { limits: { settleMs: 60000 } });

  await withDesignApp(async app => {
    const file = path.join(app.context, 'a.png');
    app.write('D-001-a.md', topicText('a.png'));
    const changedOnce = async (when) => {
      let changed = false;
      const change = () => { if (!changed) { changed = true; fs.writeFileSync(file, png({ size: 3000 })); } };
      put(app, 'a.png', png({ size: 2000 }));
      await replacing(fs.promises, 'open', open => async (target, ...rest) => {
        if (String(target) !== file) return open(target, ...rest);
        if (when === 'before it is opened') change();
        const handle = await open(target, ...rest);
        const read = handle.read.bind(handle);
        // The piece that is hashed: longer than the header and the end.
        handle.read = async (buffer, offset, length, position) => {
          const result = await read(buffer, offset, length, position);
          if (when === 'while it is read' && length > 100) change();
          return result;
        };
        return handle;
      }, () => get(app, '/D-001'));
      assert.ok(changed);
      assert.deepEqual(noted(app), [], when);
    };

    await check('a file that changes while it is read gives no checksum', async () => {
      await changedOnce('while it is read');
      await changedOnce('before it is opened');
      await get(app, '/D-001');
      assert.deepEqual(noted(app), ['1 a.png']);
    });
  });
}

async function afterReview() {
  console.log('# 9. a version and what is current belong together; replaced images are marked');
  await withDesignApp(async app => {
    put(app, 'a.png', png());
    app.write('D-001-a.md', topicText('a.png'));
    let { revision } = await get(app, '/D-001');

    // While one request looks at the image, another writes the topic.
    const whileWriting = async (url, text) => {
      let release, entered;
      const gate = new Promise(resolve => { release = resolve; });
      const held = new Promise(resolve => { entered = resolve; });
      let holding = true;
      return replacing(fs.promises, 'stat', stat => async (target, ...rest) => {
        if (holding && String(target).endsWith('a.png')) { holding = false; entered(); await gate; }
        return stat(target, ...rest);
      }, async () => {
        const answer = app.api('GET', url);
        await Promise.race([held, answer]);
        holding = false;
        const written = await app.api('PUT', '/D-001', { content: `${topicText('a.png')}\n${text}\n`, expectedRevision: revision });
        assert.equal(written.status, 200, JSON.stringify(written.body));
        revision = written.body.revision;
        release();
        return answer;
      });
    };

    await check('currentVersion of a version is never below it, also while the topic is written', async () => {
      const answer = await whileWriting('/D-001?version=2', 'Second.');
      if (answer.status !== 404) assert.ok(answer.body.currentVersion >= answer.body.version, `version ${answer.body.version}, current ${answer.body.currentVersion}`);
      const later = await whileWriting('/D-001?version=2', 'Third.');
      assert.deepEqual([later.status, later.body.version], [200, 2]);
      assert.ok(later.body.currentVersion >= later.body.version);
    });
    await check('changes are never newer than what they call current', async () => {
      const next = (await get(app, '/D-001')).version + 1;
      const answer = await whileWriting(`/D-001/changes?from=${next}`, 'Fourth.');
      if (answer.status !== 404) assert.ok(answer.body.currentVersion >= Math.max(answer.body.from, answer.body.to), JSON.stringify(answer.body));
    });
  });

  await withDesignApp(async app => {
    put(app, 'a.png', png());
    put(app, 'b.png', png({ color: [5, 5, 5] }));
    app.write('D-001-a.md', topicText('a.png', 'b.png'));
    const marks = async (url = '/D-001') => (await get(app, url)).images.map(image => image.replaced);
    const delivered = async file => (await asset(app, file)).body.replaced;

    await check('images and the delivery say whether an image was replaced', async () => {
      assert.equal(await delivered('a.png'), null, 'nothing noted yet');
      assert.deepEqual(await marks(), [false, false]);
      put(app, 'a.png', png({ color: [0, 200, 0] }));
      assert.deepEqual(await marks(), [true, false]);
      assert.deepEqual((await get(app, '')).topics[0].images.map(image => image.replaced), [true, false]);
      assert.deepEqual(await marks('/D-001?version=1'), [true, false]);
      assert.deepEqual([await delivered('a.png'), await delivered('b.png')], [true, false]);
      put(app, 'a.png', png());
      assert.deepEqual([await marks(), await delivered('a.png')], [[false, false], false]);
    });
    await check('it is unknown while the stored checksums cannot be read', async () => {
      app.db.exec('DROP TABLE design_images; CREATE TABLE design_images (something TEXT);');
      assert.deepEqual(await marks(), [null, null]);
      assert.equal(await delivered('a.png'), null);
    });
  });

  await withDesignApp(async app => {
    const text = more => `${topicText('a.png')}\n${more}\n`;
    const marks = async (url = '/D-001') => (await get(app, url)).images.map(image => image.replaced);
    await check('an image that was replaced before its checksum was noted is unknown, not unchanged', async () => {
      put(app, 'a.png', png({ color: [7, 7, 7] }));
      app.write('D-001-a.md', text('One.'));
      assert.deepEqual([await marks(), (await asset(app, 'a.png')).body.replaced], [[null], null], 'not noted yet');
      put(app, 'a.png', png({ color: [8, 8, 8] }));
      const { revision } = await get(app, '/D-001');
      assert.equal((await app.api('PUT', '/D-001', { content: text('Two.'), expectedRevision: revision })).body.version, 2);
      await replacing(Date, 'now', now => () => now() + HOUR, async () => { // the file has long been as it is
        for (let i = 0; i < 2; i++) assert.deepEqual([await marks('/D-001?version=1'), await marks()], [[null], [false]], 'nobody knows what version 1 showed');
        assert.deepEqual([noted(app), (await asset(app, 'a.png')).body.replaced], [['2 a.png'], false]);
        put(app, 'a.png', png({ color: [9, 9, 9] }));
        assert.deepEqual([await marks('/D-001?version=1'), await marks()], [[true], [true]]);
      });
    });
  }, { limits: { settleMs: 60000 } });

  console.log('# 10. smaller gaps');
  await withDesignApp(async app => {
    const file = path.join(app.context, 'locked.png');
    put(app, 'locked.png', png());
    app.write('D-001-a.md', topicText('locked.png'));
    // Root and Windows read it anyway.
    if (process.platform !== 'win32' && process.getuid() !== 0) {
      await check('an image that cannot be read has a notice', async () => {
        fs.chmodSync(file, 0);
        try {
          const topic = await get(app, '/D-001');
          assert.ok(has(topic.warnings, /"locked\.png" cannot be read/), topic.warnings.join(' | '));
          const answer = await asset(app, 'locked.png');
          assert.deepEqual([answer.status, answer.body.error], [404, 'The referenced image cannot be read']);
        } finally {
          fs.chmodSync(file, 0o644);
        }
      });
    }
    await check('an upload that fails leaves no draft and names no path of the server', async () => {
      const failing = call => () => (from, to) => {
        throw Object.assign(new Error(`ENOSPC: no space left on device, ${call} '${from}' -> '${to}'`), { code: 'ENOSPC', syscall: call });
      };
      const answer = await replacing(fs, 'linkSync', failing('link'), () => replacing(fs, 'renameSync', failing('rename'),
        () => upload(app, 'full.png', png())));
      assert.deepEqual([answer.status, answer.body.code], [500, 'ASSET_WRITE_FAILED']);
      assert.ok(!JSON.stringify(answer.body).includes(path.dirname(path.dirname(app.context))), answer.body.error);
      assert.deepEqual(fs.readdirSync(path.join(app.context, 'design-assets/D-001')), []);
    });
  });

  await withDesignApp(async app => {
    for (let i = 0; i < 5; i++) {
      put(app, `shots/${i}.png`, png());
      app.write(`D-00${i + 1}-t.md`, topicText(`shots/${i}.png`));
    }
    await check('a list waits for images once, not once for every topic', async () => {
      // No image can be read before the list is there, so each wait takes all of its time.
      const { promise: answered, resolve: release } = Promise.withResolvers();
      const waits = [];
      await replacing(fs.promises, 'open', open => async (target, ...rest) => {
        if (String(target).includes('shots')) await answered;
        return open(target, ...rest);
      }, () => replacing(app.images, 'check', look => (state, references, quote, waitMs) => {
        waits.push(waitMs);
        return look(state, references, quote, waitMs);
      }, async () => {
        const { topics } = await get(app, '');
        release();
        assert.equal(topics.filter(topic => has(topic.warnings, /still being checked/)).length, 5);
        assert.deepEqual(waits, [200, 25, 25, 25, 25], 'the first one has used the time of all');
        for (let i = 1; i <= 5; i++) await looked(app, `/D-00${i}`);
      }));
    });
  }, { limits: { settleMs: 0, imageMs: 5000, listImageMs: 200 } });

  await withDesignApp(async app => {
    put(app, 'old.png', png());
    put(app, 'new.png', png());
    app.write('D-001-a.md', topicText('old.png'));
    await get(app, '/D-001');
    app.age(3);
    app.write('D-001-a.md', topicText('new.png'));
    await get(app, '/D-001');
    app.db.exec('DROP TABLE design_images');

    await check('a search through the versions that takes too long does not say there is no such image', async () => {
      for (const wanted of ['old.png', 'never.png']) {
        const answer = await asset(app, wanted);
        assert.deepEqual([answer.status, answer.body.code], [503, 'ASSET_SEARCH_INCOMPLETE'], wanted);
        assert.match(answer.body.error, /not known whether/);
      }
      assert.equal((await asset(app, 'new.png')).status, 200, 'the current text needs no search');
    });
  }, { limits: { settleMs: 0, referMs: 0 } });
}

async function throughTheServer() {
  console.log('# 11. through the dashboard and the Gateway passthrough');
  const load = file => import(pathToFileURL(path.join(__dirname, '..', 'openclaw', file)).href);
  const { createFlowBoardAdapter } = await load('adapter.js');
  const { createGatewayTransport } = await load('native-ui/gateway-transport.js');
  const limits = await load('api-passthrough.js');
  // What one frame to the Gateway may hold (25 MiB in the host this was read from).
  const HOST_FRAME = 25 * MB;

  await withIsolatedDashboard(async ({ api, base, projectsDir }) => {
    assert.ok((await api('POST', '/projects', { name: 'shots' })).status < 300);
    assert.equal((await api('POST', '/projects/shots/design', { title: 'Screens' })).status, 201);
    const full = png({ size: 5 * MB });
    const body = { filename: 'full.png', contentBase64: full.toString('base64') };

    await check('the server takes a 5 MB upload: it has its own parser', async () => {
      const answer = await api('POST', '/projects/shots/design/D-001/assets', body);
      assert.equal(answer.status, 201, JSON.stringify(answer.body).slice(0, 200));
      const trailing = await api('POST', '/projects/shots/design/D-001/assets/', { ...body, filename: 'slash.png' });
      assert.equal(trailing.status, 201);
    });
    await check('a body over 8 MB is refused', async () => {
      const answer = await api('POST', '/projects/shots/design/D-001/assets', { filename: 'x.png', contentBase64: 'A'.repeat(8 * MB) });
      assert.deepEqual([answer.status, answer.body.code], [413, 'ASSET_TOO_LARGE']);
    });
    await check('a hidden or unknown project has no images', async () => {
      assert.equal((await api('GET', '/projects/nothing/design/D-001/assets?path=a.png')).status, 404);
      assert.equal((await api('POST', '/projects/nothing/design/D-001/assets', body)).status, 404);
    });

    const file = path.join(projectsDir, 'shots/context/D-001-screens.md');
    fs.writeFileSync(file, topicText('design-assets/D-001/full.png'));

    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base }, { fetch: onlyFetch(base) });
    assert.equal(adapter.dashboardUrl(), base);
    const sizes = [];
    const transport = createGatewayTransport(async (method, params) => {
      const result = await adapter.passthrough({}, params, { allowWrite: method === limits.API_WRITE_METHOD });
      sizes.push({ method, request: JSON.stringify(params).length, response: JSON.stringify(result).length });
      return result;
    });

    await check('a 5 MB image goes through the passthrough in both directions', async () => {
      const stored = await transport('/api/projects/shots/design/D-001/assets', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, filename: 'again.png' }),
      });
      assert.equal(stored.status, 201, await stored.clone().text().then(text => text.slice(0, 200)));
      const answer = await transport('/api/projects/shots/design/D-001/assets?path=design-assets%2FD-001%2Ffull.png');
      assert.equal(answer.status, 200);
      assert.ok(Buffer.from((await answer.json()).contentBase64, 'base64').equals(full));
      const [sent, received] = sizes;
      console.log(`     upload frame ${(sent.request / MB).toFixed(2)} M characters, image answer ${(received.response / MB).toFixed(2)} M; passthrough allows ${limits.MAX_REQUEST_BODY / MB} M, the host ${HOST_FRAME / MB} MiB per frame`);
      assert.ok(received.response < limits.MAX_RESPONSE_BODY && sent.request < HOST_FRAME);
    });
    await check('a response over the passthrough limit is refused with a message, not cut off', async () => {
      const huge = createFlowBoardAdapter({ dashboardBaseUrl: base }, {
        fetch: async () => new Response('x'.repeat(limits.MAX_RESPONSE_BODY + 1), { status: 200 }),
      });
      const answer = await huge.passthrough({}, { path: '/api/projects/shots/design/D-001/assets?path=a.png' });
      assert.equal(answer.status, 502);
      assert.equal(JSON.parse(answer.body).code, 'GATEWAY_RESPONSE_TOO_LARGE');
    });
  }, { prefix: 'flowboard-design-images-' });
}

(async () => {
  await uploading();
  await delivering();
  await checksums();
  await cost();
  await halfCopies();
  await afterReview();
  await throughTheServer();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
