'use strict';

/**
 * T-543-3: creating and changing design topics through the API: conflicts, what
 * is kept of a text that is replaced, sizes, unusual files, and writers that
 * meet each other, readers and edits made on disk.
 *
 * Run: node test-design-write.js
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { stateOf } = require('./design-files.js');
const { withDesignApp } = require('./test-support/design-app.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}
const has = (warnings, pattern) => warnings.some(warning => pattern.test(warning));
const sha = text => stateOf(Buffer.from(text)).revision;
const LIMIT = 100 * 1024;

async function dashboard({ api, base, projectsDir, dbPath, cacheDbPath }) {
  await api('POST', '/projects', { name: 'demo' });
  const topicsDir = path.join(projectsDir, 'demo', 'design');
  const read = file => fs.readFileSync(path.join(topicsDir, file), 'utf8');
  const url = '/projects/demo/design';
  const put = (id, body) => api('PUT', `${url}/${id}`, body);
  const get = async id => (await api('GET', `${url}/${id}`)).body;

  console.log('# 1. creating');
  await check('title and goal make a topic without notices, also in a project without design/', async () => {
    fs.rmSync(topicsDir, { recursive: true, force: true });
    const answer = await api('POST', url, { title: '  Über die Ausleihe  ', goal: 'See which tool is out.\n' });
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    const { versionAt, ...rest } = answer.body;
    assert.deepEqual(rest, {
      ok: true, id: 'D-001', title: 'Über die Ausleihe', file: 'design/D-001-uber-die-ausleihe.md',
      revision: sha(read('D-001-uber-die-ausleihe.md')), version: 1, warnings: [],
    });
    assert.ok(Date.parse(versionAt));
    assert.equal(read('D-001-uber-die-ausleihe.md'), '# Über die Ausleihe\n\nSee which tool is out.\n');
    const topic = await get('D-001');
    assert.deepEqual([topic.goal, topic.version, topic.versionAt, topic.revision], ['See which tool is out.', 1, versionAt, rest.revision]);
  });
  await check('a title is plain text, whatever Markdown would make of it', async () => {
    const titles = ['C#', 'F #', '*Star* and _line_', 'snake_case', '<b>Bold</b> & [link](x)', '# 1. ???', '&amp; `code`', 'हिन्दी', 'Two\nlines\u0000'];
    for (const title of titles) {
      const { status, body } = await api('POST', url, { title });
      assert.equal(status, 201, title);
      assert.equal(body.title, title.replace(/[\s\u0000]+/g, ' ').trim());
      assert.deepEqual(body.warnings, [], title);
      assert.match(body.file, /^design\/D-\d{3}-[a-z0-9-]+\.md$/);
    }
    assert.equal(read('D-005-snake-case.md'), '# snake_case\n');
  });
  await check('content is the whole text of the new topic', async () => {
    const content = '# Loans\n\n## Why\n\nBecause.\n';
    const { body } = await api('POST', url, { title: 'Loans', content });
    assert.equal(read(path.basename(body.file)), content);
    assert.deepEqual([body.title, body.warnings], ['Loans', []]);
    const both = (await api('POST', url, { title: 'Both', goal: 'G', content: 'No heading.\n' })).body;
    assert.ok(has(both.warnings, /goal was not used/) && has(both.warnings, /no title/));
  });
  await check('what cannot be a topic is refused and leaves nothing behind', async () => {
    const before = fs.readdirSync(topicsDir).sort();
    for (const body of [undefined, {}, [], 'x', { title: ' \n' }, { title: 5 }, { title: 'x'.repeat(201) }, { title: 'x', goal: 5 }, { title: 'x', content: {} }]) {
      const answer = await api('POST', url, body);
      assert.equal(answer.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(fs.readdirSync(topicsDir).sort(), before);
    assert.equal((await api('POST', '/projects/nothing/design', { title: 'x' })).status, 404);
  });

  console.log('# 2. changing');
  const topic = (await api('POST', url, { title: 'Change me' })).body;
  const file = path.basename(topic.file);
  await check('without expectedRevision: 400 with the current revision and version', async () => {
    for (const expectedRevision of [undefined, null, '', 5]) {
      const { status, body } = await put(topic.id, { content: 'x', expectedRevision });
      assert.deepEqual([status, body.code, body.revision, body.version], [400, 'TOPIC_REVISION_REQUIRED', topic.revision, 1]);
    }
    assert.equal(sha(read(file)), topic.revision);
  });
  let last;
  await check('a change is a new version, the old text stays', async () => {
    const content = '# Changed\n\n## Parts\n\n### Tool\n';
    const { status, body } = await put(topic.id, { content, expectedRevision: topic.revision });
    assert.deepEqual([status, body.version, body.revision, body.title, body.warnings], [200, 2, sha(content), 'Changed', []]);
    assert.equal(read(file), content);
    const first = (await api('GET', `${url}/${topic.id}?version=1`)).body;
    assert.deepEqual([first.content, first.version, first.currentVersion, first.revision], ['# Change me\n', 1, 2, topic.revision]);
    last = body;
  });
  await check('an old revision: 409 with the current one, nothing written', async () => {
    const { status, body } = await put(topic.id, { content: 'x', expectedRevision: topic.revision });
    assert.deepEqual([status, body.code, body.revision, body.version], [409, 'TOPIC_REVISION_CONFLICT', last.revision, 2]);
    assert.equal(sha(read(file)), last.revision);
  });
  await check('the same content writes nothing', async () => {
    const before = fs.statSync(path.join(topicsDir, file));
    const { body } = await put(topic.id, { content: read(file), expectedRevision: last.revision });
    assert.deepEqual([body.version, body.revision, body.versionAt], [2, last.revision, last.versionAt]);
    const after = fs.statSync(path.join(topicsDir, file));
    assert.deepEqual([after.mtimeMs, after.ino], [before.mtimeMs, before.ino]);
  });
  await check('editorial: the text of the version is replaced, its number and date stay', async () => {
    const content = '# Changed\n\n## Parts\n\n### Tool\n\nSpelled right.\n';
    const { body } = await put(topic.id, { content, expectedRevision: last.revision, editorial: true });
    assert.deepEqual([body.version, body.versionAt, body.revision], [2, last.versionAt, sha(content)]);
    assert.equal((await api('GET', `${url}/${topic.id}?version=2`)).body.content, content);
    assert.equal((await get(topic.id)).version, 2);
    for (const editorial of ['true', 1, null]) {
      assert.equal((await put(topic.id, { content: 'x', expectedRevision: body.revision, editorial })).status, 400, String(editorial));
    }
    last = body;
  });
  await check('white space alone is written but is no version', async () => {
    const content = read(file).replace(/\n\n/g, '\n\n\n');
    const { body } = await put(topic.id, { content, expectedRevision: last.revision });
    assert.deepEqual([body.version, read(file)], [2, content]);
    last = body;
  });
  await check('mistakes in the format are written and named', async () => {
    const content = 'No title\n\n## Wishes\n\n### A\n\n- on: [x](#nowhere)\n';
    const { status, body } = await put(topic.id, { content, expectedRevision: last.revision });
    assert.equal(status, 200);
    for (const notice of [/no title/, /Unknown section "Wishes"/, /leads to no element/]) assert.ok(has(body.warnings, notice), String(notice));
    assert.deepEqual((await get(topic.id)).warnings, body.warnings);
    const empty = await put(topic.id, { content: '', expectedRevision: body.revision });
    assert.deepEqual([empty.status, empty.body.version, read(file)], [200, 4, '']);
    for (const wrong of [undefined, null, 5, ['x']]) {
      assert.equal((await put(topic.id, { content: wrong, expectedRevision: empty.body.revision })).status, 400);
    }
    last = empty.body;
  });

  console.log('# 3. size');
  await check('exactly 100 KB is written, also when every character is escaped', async () => {
    for (const content of ['ü'.repeat(LIMIT / 2), '\u0001'.repeat(LIMIT), `# Big\n${'\n'.repeat(LIMIT - 6)}`]) {
      assert.equal(Buffer.byteLength(content), LIMIT);
      const created = await api('POST', url, { title: 'Big', content });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const changed = await put(topic.id, { content, expectedRevision: last.revision });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(read(file), content);
      last = changed.body;
    }
  });
  await check('one byte more is refused with a clear message, and so is a body the server does not read', async () => {
    for (const content of ['x'.repeat(LIMIT + 1), 'x'.repeat(3 * 1024 * 1024)]) {
      for (const answer of [await api('POST', url, { title: 'Big', content }), await put(topic.id, { content, expectedRevision: last.revision })]) {
        assert.deepEqual([answer.status, answer.body.code], [413, 'TOPIC_TOO_LARGE']);
        assert.match(answer.body.error, /up to 100 KB/);
      }
    }
    assert.equal(sha(read(file)), last.revision);
  });
  await check('other requests keep their limit, and a broken body its message', async () => {
    assert.equal((await api('POST', '/projects/demo/tasks', { title: 'x', description: 'x'.repeat(LIMIT + 1) })).status, 413);
    const broken = await fetch(`${base}/api${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    assert.deepEqual([broken.status, (await broken.json()).code], [400, 'BODY_INVALID_JSON']);
  });
  await check('through the Gateway: exactly 100 KB passes, more gets the same message', async () => {
    const load = (...parts) => import(pathToFileURL(path.join(__dirname, '..', 'openclaw', ...parts)).href);
    const { createFlowBoardAdapter } = await load('adapter.js');
    const { createGatewayTransport } = await load('native-ui', 'gateway-transport.js');
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base }, { fetch: require('./test-support/only-fetch.js').onlyFetch(base) });
    const transport = createGatewayTransport((method, params) => adapter.passthrough(null, params, { allowWrite: method === 'flowboard.api.write' }));
    const send = async (method, end, body) => {
      const response = await transport(`/api${url}${end}`, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
      return { status: response.status, body: await response.json() };
    };
    const content = '\u0002'.repeat(LIMIT);
    const created = await send('POST', '', { title: 'Gateway', content });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const changed = await send('PUT', `/${topic.id}`, { content, expectedRevision: last.revision });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await (await transport(`/api${url}/${created.body.id}`)).json()).content, content);
    assert.equal((await transport(`/api${url}/${topic.id}/changes?from=1`)).status, 200);
    for (const more of [LIMIT + 1, 3 * 1024 * 1024]) {
      const refused = await send('POST', '', { title: 'Gateway', content: 'x'.repeat(more) });
      assert.deepEqual([refused.status, refused.body.code], [413, 'TOPIC_TOO_LARGE']);
    }
    last = changed.body;
  });

  console.log('# 4. where it is kept');
  await check('the versions lie in flowboard.db, not in the cache, and are no events', async () => {
    const tables = target => {
      const db = new DatabaseSync(target, { readOnly: true });
      try { return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name); } finally { db.close(); }
    };
    assert.ok(tables(dbPath).includes('design_versions'));
    assert.ok(!tables(cacheDbPath).includes('design_versions'));
    const events = () => {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try { return db.prepare('SELECT count(*) AS n FROM events').get().n; } finally { db.close(); }
    };
    const before = events();
    await put(topic.id, { content: '# No event\n', expectedRevision: last.revision });
    await api('POST', url, { title: 'No event' });
    assert.equal(events(), before);
  });
}

async function unusual() {
  console.log('# 5. files on disk');
  await withDesignApp(async app => {
    app.write('real.md', '# Real\n');
    fs.symlinkSync('real.md', path.join(app.topicsDir, 'D-001-link.md'));
    app.write('D-002-huge.md', 'x'.repeat(5 * 1024 * 1024 + 1));
    const get = async id => (await app.api('GET', `/${id}`)).body;
    await check('a link is read but not written through', async () => {
      const topic = await get('D-001');
      assert.deepEqual([topic.title, topic.version], ['Real', 1]);
      const answer = await app.api('PUT', '/D-001', { content: 'x', expectedRevision: topic.revision });
      assert.deepEqual([answer.status, answer.body.code], [403, 'TOPIC_NOT_WRITABLE']);
      assert.equal(fs.readFileSync(path.join(app.topicsDir, 'real.md'), 'utf8'), '# Real\n');
    });
    await check('a file that is not read has no version and is not replaced', async () => {
      const topic = await get('D-002');
      assert.deepEqual([topic.version, topic.versionAt, topic.revision], [null, null, null]);
      const answer = await app.api('PUT', '/D-002', { content: 'x', expectedRevision: 'x' });
      assert.deepEqual([answer.status, answer.body.code], [409, 'TOPIC_NOT_READABLE']);
    });
    await check('a topic without a file is not written, its versions stay', async () => {
      app.write('D-003-x.md', '# X\n');
      const { revision } = await get('D-003');
      fs.rmSync(path.join(app.topicsDir, 'D-003-x.md'));
      const answer = await app.api('PUT', '/D-003', { content: 'x', expectedRevision: revision });
      assert.deepEqual([answer.status, answer.body.code, answer.body.version], [404, 'TOPIC_NOT_FOUND', 1]);
    });
    await check('a name that is taken by another file is passed over', async () => {
      const taken = path.join(app.topicsDir, 'd-004-same.md');
      fs.writeFileSync(taken, 'not a topic\n');
      const insensitive = fs.existsSync(path.join(app.topicsDir, 'D-004-same.md'));
      const { status, body } = await app.api('POST', '', { title: 'Same' });
      assert.deepEqual([status, body.id], [201, insensitive ? 'D-005' : 'D-004']);
      assert.equal(fs.readFileSync(taken, 'utf8'), 'not a topic\n');
    });
    await check('a disk that refuses: 500 without a path, no version, no leftovers', async () => {
      if (process.getuid?.() === 0) return;
      app.write('D-010-y.md', '# Y\n');
      const { revision } = await get('D-010');
      const [names, rows] = [fs.readdirSync(app.topicsDir), app.sql('SELECT count(*) AS n FROM design_versions')[0].n];
      fs.chmodSync(app.topicsDir, 0o500);
      try {
        for (const [method, url, body] of [['POST', '', { title: 'Z' }], ['PUT', '/D-010', { content: 'z', expectedRevision: revision }]]) {
          const answer = await app.api(method, url, body);
          assert.deepEqual([answer.status, answer.body.code], [500, 'TOPIC_WRITE_FAILED'], method);
          assert.ok(!answer.body.error.includes(app.topicsDir) && /EACCES|EPERM/.test(answer.body.error), answer.body.error);
        }
      } finally {
        fs.chmodSync(app.topicsDir, 0o700);
      }
      assert.deepEqual(fs.readdirSync(app.topicsDir), names);
      assert.equal(app.sql('SELECT count(*) AS n FROM design_versions')[0].n, rows);
    });
    await check('a design/ that leads elsewhere is not written to', async () => {
      const elsewhere = path.join(app.topicsDir, '..', '..', '..', 'elsewhere');
      fs.renameSync(app.topicsDir, `${app.topicsDir}-kept`);
      fs.mkdirSync(elsewhere);
      fs.symlinkSync(elsewhere, app.topicsDir);
      const answer = await app.api('POST', '', { title: 'Out' });
      assert.deepEqual([answer.status, fs.readdirSync(elsewhere)], [403, []]);
    });
  });
}

async function together() {
  console.log('# 6. at the same time');
  const during = { edit: null };
  // Asked while a version is being recorded, after the file was read and before
  // it is replaced: the moment in which an edit on disk is hardest to notice.
  const taskReferences = {
    topicIds: () => [],
    highestVersion: () => { during.edit?.(); during.edit = null; return 0; },
    holdsVersion: () => false,
  };
  await withDesignApp(async app => {
    const file = path.join(app.topicsDir, 'D-001-a.md');
    const disk = () => fs.readFileSync(file, 'utf8');
    const get = async () => (await app.api('GET', '/D-001')).body;
    const put = (content, expectedRevision) => app.api('PUT', '/D-001', { content, expectedRevision });
    app.write('D-001-a.md', 'start\n');

    await check('of two writers one wins, the other gets 409 and what is true now', async () => {
      for (let round = 0; round < 15; round++) {
        const { revision, version } = await get();
        const texts = ['left', 'right'].map(side => `${side} ${round}\n`);
        const answers = await Promise.all(texts.map(text => put(text, revision)));
        assert.deepEqual(answers.map(a => a.status).sort(), [200, 409]);
        const won = answers.findIndex(a => a.status === 200);
        assert.equal(disk(), texts[won]);
        assert.deepEqual([answers[1 - won].body.revision, answers[1 - won].body.version], [sha(texts[won]), version + 1]);
        assert.equal(app.stored('D-001').at(-1).text, texts[won]);
      }
      assert.equal(app.stored('D-001').length, 16);
    });
    await check('an edit nobody has read yet: 409, and it is a version', async () => {
      const { revision, version } = await get();
      app.write('D-001-a.md', 'edited on disk\n');
      const answer = await put('lost?\n', revision);
      assert.deepEqual([answer.status, answer.body.revision, answer.body.version], [409, sha('edited on disk\n'), version + 1]);
      assert.equal(disk(), 'edited on disk\n');
      const next = await put('after it\n', answer.body.revision);
      assert.equal(next.status, 200);
      assert.deepEqual(app.stored('D-001').slice(-2).map(v => v.text), ['edited on disk\n', 'after it\n']);
    });
    await check('an edit between the check and the write: 409, the edit stays, the refused text is no version', async () => {
      const { revision, version } = await get();
      during.edit = () => app.write('D-001-a.md', 'at the last moment\n');
      const answer = await put('too late\n', revision);
      assert.deepEqual([answer.status, answer.body.code, answer.body.version], [409, 'TOPIC_REVISION_CONFLICT', version + 1]);
      assert.equal(disk(), 'at the last moment\n');
      assert.equal(answer.body.revision, sha('at the last moment\n'));
      assert.ok(!app.stored('D-001').some(v => v.text === 'too late\n'));
    });
    await check('readers beside a writer never bring back a text it has replaced', async () => {
      const from = app.stored('D-001').length;
      let { revision } = await get();
      let writing = true;
      const readers = Array.from({ length: 8 }, async (_, i) => {
        while (writing) assert.equal((await app.api('GET', i % 2 ? '/D-001' : '')).status, 200);
      });
      try {
        for (let n = 0; n < 60; n++) {
          const answer = await put(`# Write ${n}\n`, revision);
          assert.equal(answer.status, 200, `write ${n}`);
          ({ revision } = answer.body);
        }
      } finally { writing = false; }
      await Promise.all(readers);
      assert.deepEqual(app.stored('D-001').slice(from).map(v => v.text), Array.from({ length: 60 }, (_, n) => `# Write ${n}\n`));
    });
    await check('writers and an editor in another process: every accepted text is kept', async () => {
      const editor = spawn(process.execPath, ['-e', `
        const fs = require('fs'); let n = 0;
        setInterval(() => fs.writeFileSync(process.argv[1], 'disk ' + n++ + '\\n'), 3);
      `, file], { stdio: 'ignore' });
      const accepted = new Map();
      let refused = 0;
      const until = Date.now() + 2500;
      const writer = async name => {
        for (let n = 0; Date.now() < until; n++) {
          const text = `${name} ${n}\n`;
          const answer = await put(text, (await get()).revision);
          if (answer.status === 200) accepted.set(text, answer.body.version);
          else { assert.equal(answer.status, 409); refused += 1; }
        }
      };
      try { await Promise.all(['one', 'two', 'three'].map(writer)); } finally {
        const ended = new Promise(resolve => editor.once('exit', resolve));
        editor.kill('SIGKILL');
        await ended;
      }
      console.log(`     ${accepted.size} accepted, ${refused} refused`);
      const stored = new Map(app.stored('D-001').map(v => [v.version, v.text]));
      assert.ok(accepted.size > 0 && refused > 0);
      for (const [text, version] of accepted) assert.equal(stored.get(version), text);
      assert.equal(stored.size, Math.max(...stored.keys()), 'every number is used once');
      await get();
      assert.equal(app.stored('D-001').at(-1).text, disk());
    });
    await check('topics created at the same time get numbers of their own', async () => {
      const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => app.api('POST', '', { title: i % 2 ? 'Same' : `Other ${i}` })));
      assert.ok(answers.every(a => a.status === 201 && a.body.version === 1));
      assert.deepEqual(answers.map(a => a.body.id).sort(), Array.from({ length: 12 }, (_, i) => `D-${String(i + 2).padStart(3, '0')}`));
      for (const { body } of answers) assert.deepEqual((await app.api('GET', `/${body.id}`)).body.warnings, []);
    });
    await check('no drafts are left behind', () => assert.ok(fs.readdirSync(app.topicsDir).every(name => /^D-/.test(name))));
  }, { taskReferences });
}

// A topic with many references lets other requests in while they are looked up.
async function whileLookingUp() {
  console.log('# 7. while the references of a topic are looked up');
  const during = { first: null };
  const onResolve = filePath => {
    if (!filePath.startsWith('design/ref-')) return;
    // Slow enough that the lookups are interrupted several times.
    for (const until = performance.now() + 1; performance.now() < until;);
    const act = during.first;
    during.first = null;
    act?.();
  };
  await withDesignApp(async app => {
    const text = n => `# Text ${n}\n\n## Parts\n\n### A\n\n${Array.from({ length: 200 }, (_, i) => `- file: [x](ref-${i}.md)`).join('\n')}\n`;
    const shown = ({ content, revision, version }) => ({ content, revision, version });
    const state = (content, version) => ({ content, revision: sha(content), version });
    const order = [];
    const noted = (name, request) => request.then(answer => { order.push(name); return answer.body; });
    app.write('D-001-a.md', text(1));

    await check('a text written meanwhile does not mix with the one being answered', async () => {
      let put;
      during.first = () => { put = noted('put', app.api('PUT', '/D-001', { content: '# Text 2\n', expectedRevision: sha(text(1)) })); };
      const first = await noted('get', app.api('GET', '/D-001'));
      assert.equal((await put).version, 2);
      assert.deepEqual(order, ['put', 'get'], 'the write really came in between');
      assert.deepEqual(shown(first), state(text(1), 1));
      assert.deepEqual(app.stored('D-001').map(v => v.text), [text(1), '# Text 2\n']);
    });
    await check('nor does an edit on disk that another request finds first', async () => {
      order.length = 0;
      app.age(3);
      app.write('D-001-a.md', text(3));
      let other;
      during.first = () => {
        app.age(3);
        app.write('D-001-a.md', '# Text 4\n');
        other = noted('other', app.api('GET', '/D-001'));
      };
      const list = await noted('list', app.api('GET', ''));
      assert.deepEqual(shown(await other), state('# Text 4\n', 4));
      assert.deepEqual(order, ['other', 'list']);
      assert.deepEqual([list.topics[0].title, list.topics[0].version], ['Text 3', 3]);
      assert.equal((await app.api('GET', '/D-001')).body.version, 4);
      assert.deepEqual(app.stored('D-001').map(v => v.text), [text(1), '# Text 2\n', text(3), '# Text 4\n']);
    });
  }, { onResolve });
}

async function nothingLost() {
  console.log('# 8. a saved text stays in the history');
  await withDesignApp(async app => {
    const file = path.join(app.topicsDir, 'D-001-a.md');
    const disk = () => fs.readFileSync(file, 'utf8');
    const edit = async text => { app.write('D-001-a.md', text); return (await app.api('GET', '/D-001')).body; };
    const put = (content, revision, more) => app.api('PUT', '/D-001', { content, expectedRevision: revision, ...more });
    const kept = (...texts) => {
      const stored = app.stored('D-001').map(v => v.text);
      for (const text of texts) assert.ok(stored.includes(text), `${text.trim()} is not in ${JSON.stringify(stored)}`);
    };
    // A direct edit that is still open for the next one.
    const openEdit = async text => {
      app.age(3);
      const topic = await edit(text);
      assert.equal(app.stored('D-001').at(-1).source, 'file');
      return topic;
    };
    await edit('found\n');

    await check('an editorial text is not replaced by the next edit on disk', async () => {
      const { revision, version } = await openEdit('by hand\n');
      const saved = await put('by hand, spelled right\n', revision, { editorial: true });
      assert.equal(saved.body.version, version);
      assert.equal((await edit('and by hand again\n')).version, version + 1);
      kept('by hand, spelled right\n', 'and by hand again\n');
    });
    await check('nor one that only changed white space', async () => {
      const { revision, version } = await openEdit('spaced\n');
      await put('spaced\n\n\n', revision);
      assert.equal((await edit('not spaced any more\n')).version, version + 1);
      kept('spaced\n\n\n');
    });
    await check('if the version cannot be committed nothing is written: PUT', async () => {
      const { revision, version } = await openEdit('before the failure\n');
      await app.withoutCommit(async () => {
        for (const editorial of [false, true]) {
          const answer = await put('never saved\n', revision, { editorial });
          assert.deepEqual([answer.status, answer.body.code], [503, 'VERSIONS_UNAVAILABLE']);
        }
      });
      assert.equal(disk(), 'before the failure\n');
      assert.equal(app.stored('D-001').at(-1).text, disk());
      const again = await put('saved now\n', revision);
      assert.deepEqual([again.status, again.body.version], [200, version + 1]);
      await edit('by hand after it\n');
      kept('before the failure\n', 'saved now\n', 'by hand after it\n');
    });
    await check('and POST: no topic is made that nobody can name', async () => {
      const names = fs.readdirSync(app.topicsDir);
      await app.withoutCommit(async () => {
        const answer = await app.api('POST', '', { title: 'Once' });
        assert.deepEqual([answer.status, answer.body.code], [503, 'VERSIONS_UNAVAILABLE']);
      });
      assert.deepEqual(fs.readdirSync(app.topicsDir), names);
      const { status, body } = await app.api('POST', '', { title: 'Once' });
      assert.deepEqual([status, body.id, body.title, body.file, body.version], [201, 'D-002', 'Once', 'design/D-002-once.md', 1]);
      assert.equal(body.revision, sha('# Once\n'));
    });
    await check('a process that dies right before or after the file is replaced loses nothing', async () => {
      const script = `
        const fs = require('fs');
        const [dir, dbPath, file, moment, before, after, editorial] = process.argv.slice(1);
        const Database = require(require.resolve('libsql', { paths: [dir] }));
        const { createDesignVersions } = require(dir + '/design-versions.js');
        const { stateOf } = require(dir + '/design-files.js');
        const db = new Database(dbPath);
        const die = () => { process.kill(process.pid, 'SIGKILL'); for (;;); };
        createDesignVersions({ getDb: () => db }).save('p', 'D-001', {
          before: stateOf(Buffer.from(before)), after: stateOf(Buffer.from(after)), editorial: editorial === 'true',
          write: () => { if (moment === 'before') die(); fs.writeFileSync(file, after); die(); },
        });
      `;
      for (const moment of ['before', 'after']) {
        for (const editorial of ['false', 'true']) {
          // Read by nobody between the crash and the next edit, or read.
          for (const read of [true, false]) {
            const name = `${moment} ${editorial} ${read}`;
            const [before, after, later] = [`hand ${name}\n`, `api ${name}\n`, `later ${name}\n`];
            await openEdit(before);
            const child = spawn(process.execPath, ['-e', script, __dirname, app.dbPath, file, moment, before, after, editorial], { stdio: ['ignore', 'ignore', 'inherit'] });
            const signal = await new Promise(resolve => child.once('exit', (_, by) => resolve(by)));
            assert.equal(signal, 'SIGKILL', name);
            assert.equal(disk(), moment === 'before' ? before : after, name);
            if (read) {
              await app.api('GET', '/D-001');
              assert.equal(app.stored('D-001').at(-1).text, disk(), name);
              if (editorial === 'false') kept(before);
            }
            await edit(later);
            kept(later);
            if (moment === 'after') kept(after);
            if (editorial === 'false') kept(before);
          }
        }
      }
    });
    await check('an editorial text that cannot be written is taken back: the version has the old one', async () => {
      if (process.getuid?.() === 0) return;
      const { revision, version } = await openEdit('as it was\n');
      const before = app.stored('D-001');
      fs.chmodSync(app.topicsDir, 0o500);
      try {
        assert.equal((await put('as it was, corrected\n', revision, { editorial: true })).body.code, 'TOPIC_WRITE_FAILED');
      } finally {
        fs.chmodSync(app.topicsDir, 0o700);
      }
      // Before anything reads the file: a read would record its text again.
      assert.deepEqual(app.stored('D-001'), before);
      const now = (await app.api('GET', '/D-001')).body;
      assert.deepEqual([now.content, now.version, now.revision], ['as it was\n', version, revision]);
    });
    await check('a refused text that cannot be taken back does not hide the one in the file', async () => {
      if (process.getuid?.() === 0) return;
      const { revision } = await openEdit('in the file\n');
      app.db.exec("CREATE TRIGGER no_delete BEFORE DELETE ON design_versions BEGIN SELECT RAISE(ABORT, 'no'); END");
      fs.chmodSync(app.topicsDir, 0o500);
      try {
        assert.equal((await put('refused\n', revision)).body.code, 'TOPIC_WRITE_FAILED');
      } finally {
        fs.chmodSync(app.topicsDir, 0o700);
        app.db.exec('DROP TRIGGER no_delete');
      }
      assert.equal((await app.api('GET', '/D-001?version=1')).body.currentVersion, app.stored('D-001').at(-1).version);
      assert.equal(app.stored('D-001').at(-1).text, 'in the file\n');
    });
  });
}

async function projects({ api, base, projectsDir, dbPath }) {
  console.log('# 9. deleted, restored and new projects');
  const design = (name, end = '') => `/projects/${name}/design${end}`;
  const exists = async (name, end) => (await api('GET', design(name, end))).status;
  const hardDelete = async name => {
    await api('PUT', `/projects/${name}`, { archived: true });
    const answer = await api('DELETE', `/projects/${name}?confirm=${name}&hardDelete=true`);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  };
  await api('POST', '/projects', { name: 'demo' });
  const { revision } = (await api('POST', design('demo'), { title: 'Old' })).body;
  await api('PUT', design('demo', '/D-001'), { content: '# Old two\n', expectedRevision: revision });
  await api('POST', design('demo'), { title: 'Gone' });
  fs.rmSync(path.join(projectsDir, 'demo/design/D-002-gone.md'));
  const bundle = await (await fetch(`${base}/api/projects/demo/export`)).text();
  const importAs = async (name, headers = {}) => {
    const response = await fetch(`${base}/api/projects/import?targetName=${name}`, {
      method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json', ...headers }, body: bundle,
    });
    return { status: response.status, body: await response.json() };
  };
  await hardDelete('demo');

  await check('the name of a deleted project is not given to a new one, nor to an import', async () => {
    assert.equal((await api('POST', '/projects', { name: 'demo' })).status, 409);
    const refused = await importAs('demo');
    assert.deepEqual([refused.status, refused.body.code], [409, 'IMPORT_TARGET_CONFLICT']);
    assert.ok(!fs.existsSync(path.join(projectsDir, 'demo')));
  });
  await check('a directory made by hand under that name shows and continues nothing', async () => {
    fs.mkdirSync(path.join(projectsDir, 'demo/design'), { recursive: true });
    for (const end of ['', '/D-001?version=1', '/D-001/changes?from=1&to=2']) assert.equal(await exists('demo', end), 404, end);
    assert.equal((await api('POST', design('demo'), { title: 'New' })).status, 404);
    fs.rmSync(path.join(projectsDir, 'demo'), { recursive: true });
  });
  await check('a restored project has every version, also of a deleted topic, and counts on', async () => {
    assert.equal((await api('POST', '/projects/demo/restore')).status, 200);
    const now = (await api('GET', design('demo', '/D-001'))).body;
    assert.deepEqual([now.content, now.version], ['# Old two\n', 2]);
    assert.equal((await api('GET', design('demo', '/D-001?version=1'))).body.content, '# Old\n');
    assert.equal((await api('GET', design('demo', '/D-002?version=1'))).body.content, '# Gone\n');
    assert.equal((await api('PUT', design('demo', '/D-001'), { content: '# Three\n', expectedRevision: now.revision })).body.version, 3);
    assert.equal((await api('POST', design('demo'), { title: 'Next' })).body.id, 'D-003');
  });
  const leaveVersions = async name => {
    const topicsDir = path.join(projectsDir, name, 'design');
    fs.mkdirSync(topicsDir, { recursive: true });
    fs.writeFileSync(path.join(topicsDir, 'D-001-a.md'), '# Not yours\n');
    assert.equal(await exists(name, '/D-001'), 200);
    fs.rmSync(path.dirname(topicsDir), { recursive: true });
  };
  // Makes setting versions aside fail and nothing else.
  const cannotSetAside = async fn => {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("CREATE TRIGGER no_move BEFORE UPDATE OF project ON design_versions BEGIN SELECT RAISE(ABORT, 'no'); END");
      try { await fn(); } finally { db.exec('DROP TRIGGER no_move'); }
    } finally { db.close(); }
  };
  await check('if they cannot be set aside no project is created, and the message says why', async () => {
    await leaveVersions('stuck');
    await cannotSetAside(async () => {
      const refused = await api('POST', '/projects', { name: 'stuck' });
      assert.deepEqual([refused.status, refused.body.code], [503, 'VERSIONS_UNAVAILABLE']);
      assert.match(refused.body.error, /"stuck" was not created: .*versions/);
    });
    assert.ok(!fs.existsSync(path.join(projectsDir, 'stuck')));
    assert.ok(!(await api('GET', '/projects')).body.projects.some(p => p.name === 'stuck'));
    assert.equal((await api('POST', '/projects', { name: 'stuck' })).status, 201);
    assert.equal(await exists('stuck', '/D-001?version=1'), 404);
  });
  // The bundle was made when the topic had version 2, and brings that number
  // (T-543-8). Version 1 would be one that was left under the name.
  await check('an import that is stopped and continued inherits nothing either', async () => {
    const whole = async name => {
      const topic = (await api('GET', design(name, '/D-001'))).body;
      assert.deepEqual([topic.content, topic.version], ['# Old two\n', 2], name);
      assert.equal(await exists(name, '/D-001?version=1'), 404, name);
    };
    await leaveVersions('stopped');
    await cannotSetAside(async () => assert.equal((await importAs('stopped')).status, 503));
    assert.equal(await exists('stopped'), 404);
    assert.equal((await importAs('stopped')).status, 201);
    await whole('stopped');
    for (const phase of ['project', 'task', 'file', 'finalize']) {
      const name = `stopped-${phase}`;
      await leaveVersions(name);
      assert.ok((await importAs(name, { 'x-flowboard-test-import-failure': phase })).status >= 500, phase);
      assert.equal(await exists(name, '/D-001?version=1'), 404, phase);
      assert.equal((await importAs(name)).status, 201, phase);
      await whole(name);
    }
  });
  await check('a new project inherits nothing from a directory that had its name', async () => {
    await leaveVersions('loose');
    const created = await api('POST', '/projects', { name: 'loose' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(await exists('loose', '/D-001?version=1'), 404);
    const topic = (await api('POST', design('loose'), { title: 'Mine' })).body;
    assert.deepEqual([topic.id, topic.version], ['D-001', 1]);
    assert.equal((await api('GET', design('loose', '/D-001?version=1'))).body.content, '# Mine\n');
    // Set aside, not destroyed.
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const kept = db.prepare("SELECT content FROM design_versions WHERE project LIKE 'loose#%'").all();
      assert.deepEqual(kept.map(row => Buffer.from(row.content).toString()), ['# Not yours\n']);
    } finally { db.close(); }
  });
  await check('neither does an imported one', async () => {
    await leaveVersions('copy');
    const imported = await importAs('copy');
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    const topic = (await api('GET', design('copy', '/D-001'))).body;
    assert.deepEqual([topic.content, topic.version], ['# Old two\n', 2]);
    assert.equal(await exists('copy', '/D-001?version=1'), 404);
  });
  await check('tables that cannot be used do not keep a project without topics from being created or imported', async () => {
    const db = new DatabaseSync(dbPath);
    try {
      for (const table of ['design_versions', 'design_images', 'design_answers', 'design_plans']) db.exec(`DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table} (something TEXT)`);
    } finally { db.close(); }
    const created = await api('POST', '/projects', { name: 'plain' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.ok((await api('POST', '/projects/plain/tasks', { title: 'A task' })).status < 300);
    const plain = await (await fetch(`${base}/api/projects/plain/export`)).text();
    const response = await fetch(`${base}/api/projects/import?targetName=plain-too`, { method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json' }, body: plain });
    assert.equal(response.status, 201, await response.text());
    assert.deepEqual((await api('GET', '/projects/plain-too/tasks')).body.tasks.map(({ title }) => title), ['A task']);
    // With a topic it is still refused: its version could not be kept.
    const refused = await importAs('with-topic');
    assert.deepEqual([refused.status, refused.body.code], [503, 'VERSIONS_UNAVAILABLE'], JSON.stringify(refused.body));
    assert.ok(!fs.existsSync(path.join(projectsDir, 'with-topic')), 'and nothing of it is there');
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  await withIsolatedDashboard(dashboard, { prefix: 'flowboard-design-write-' });
  await unusual();
  await together();
  await whileLookingUp();
  await nothingLost();
  await withIsolatedDashboard(projects, { prefix: 'flowboard-design-projects-' });
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
