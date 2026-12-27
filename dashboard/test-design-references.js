'use strict';

/**
 * T-543-4: the reference from a task to a design topic: what is stored, what a
 * request may ask for, what subtasks inherit, and that no way of changing,
 * moving or deleting tasks loses it silently.
 *
 * Run: node test-design-references.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const Database = require('libsql');
const { createDesignImages } = require('./design-images.js');
const { createDesignReader } = require('./design-reader.js');
const { NO_TASK_REFERENCES, createDesignVersions } = require('./design-versions.js');
const { createReferenceIndex, createReferenceRequests, ownReference, referencePatch, visibleReference } = require('./design-references.js');
const { png } = require('./test-support/images.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}
const has = (warnings, pattern) => (warnings || []).some(warning => pattern.test(warning));
const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

const LOANS = '# Loans\n\nWho has what.\n\n## Parts\n\n### Loan\n\n### Tool\n';

/**
 * A dashboard with the projects `p` and `other`. `p` has the topics D-001, at
 * version 3 (the element "tool" only since version 2), and D-002.
 */
async function withProject(fn, { restartFrom } = {}) {
  const faults = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-reference-faults-'));
  const faultFile = path.join(faults, 'armed');
  try {
    await withIsolatedDashboard(async server => {
      const { api, projectsDir } = server;
      const topicsDir = path.join(projectsDir, 'p', 'design');
      const tasks = '/projects/p/tasks';
      const ok = async (method, url, body) => {
        const answer = await api(method, url, body);
        assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
        return answer.body;
      };
      const app = {
        ...server, topicsDir, ok, tasks,
        topic: (id, query = '') => ok('GET', `/projects/p/design/${id}${query}`),
        create: async (title, more = {}) => ok('POST', tasks, { title, ...more }),
        put: (id, body) => ok('PUT', `${tasks}/${id}`, body),
        design: async (id, project = 'p') => (await ok('GET', `/projects/${project}/tasks/${id}`)).task.design,
        stored: id => {
          const db = new DatabaseSync(server.cacheDbPath, { readOnly: true });
          try {
            return JSON.parse(db.prepare("SELECT metadata FROM tasks_current WHERE json_extract(metadata, '$.flowboard.id') = ?").get(id).metadata).flowboard;
          } finally { db.close(); }
        },
        sql: (file, statement) => { const db = new DatabaseSync(file); try { db.exec(statement); } finally { db.close(); } },
        change: async (id, content) => {
          const { revision } = await app.topic(id);
          return (await ok('PUT', `/projects/p/design/${id}`, { content, expectedRevision: revision })).version;
        },
        trash: id => app.put(id, { trashedAt: new Date().toISOString() }),
        emptyTrash: () => ok('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' }),
        arm: fault => fs.writeFileSync(faultFile, fault),
      };
      if (!restartFrom) {
        for (const name of ['p', 'other']) await ok('POST', '/projects', { name });
        await ok('POST', '/projects/p/design', { title: 'Loans', content: '# Loans\n\n## Parts\n\n### Loan\n' });
        await app.change('D-001', LOANS);
        await app.change('D-001', `${LOANS}\nA thing.\n`);
        await ok('POST', '/projects/p/design', { title: 'Members' });
      }
      await fn(app);
    }, {
      prefix: 'flowboard-references-',
      env: { NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile },
      prepare: paths => { if (restartFrom) fs.cpSync(restartFrom, paths.tempRoot, { recursive: true }); },
    });
  } finally {
    fs.rmSync(faults, { recursive: true, force: true });
  }
}

async function units() {
  console.log('# 1. the stored value and the index');
  await check('a new reference replaces the old one as a whole, whatever that had', () => {
    const old = { topic: 'D-001', version: 2, element: 'loan', pinned: true, later: 'field' };
    assert.deepEqual(referencePatch(old, { topic: 'D-002', version: 1 }),
      { topic: 'D-002', version: 1, pinned: false, element: undefined, later: undefined });
    assert.equal(referencePatch(old, null), undefined);
  });
  await check('an inherited reference names the parent and is not pinned for the subtask', () => {
    const parent = { id: 'T-001', design: { topic: 'D-001', version: 2, element: 'loan', pinned: true } };
    assert.deepEqual(visibleReference(null, parent), { topic: 'D-001', version: 2, element: 'loan', pinned: false, inheritedFrom: 'T-001' });
    assert.deepEqual(visibleReference(parent.design, { id: 'T-9', design: { topic: 'D-009', version: 1 } }), parent.design);
    assert.equal(visibleReference(null, null), null);
    assert.deepEqual(ownReference({ topic: 'D-001', version: null, pinned: true }), { topic: 'D-001', version: null, pinned: false }, 'nothing to hold on to');
    for (const broken of [undefined, null, 'D-001', [], {}, { topic: 5 }, { topic: '' }]) assert.equal(ownReference(broken), null);
  });
  await check('the index answers the three questions of the versions, per project', () => {
    const index = createReferenceIndex();
    const { topicIds, highestVersion, holdsVersion } = index.questions;
    assert.deepEqual(Object.keys(index.questions), Object.keys(NO_TASK_REFERENCES));
    assert.deepEqual([topicIds('p'), highestVersion('p', 'D-001'), holdsVersion('p', 'D-001', 1)], [[], 0, false]);
    index.set('a', 'p', { topic: 'D-001', version: 2 });
    index.set('b', 'p', { topic: 'D-001', version: 5 });
    index.set('c', 'p', { topic: 'D-001', version: 5 });
    index.set('d', 'q', { topic: 'D-001', version: 9 });
    index.set('e', 'p', { topic: 'D-007', version: null });
    assert.deepEqual([topicIds('p'), highestVersion('p', 'D-001'), highestVersion('p', 'D-007')], [['D-001', 'D-007'], 5, 0]);
    index.remove('b');
    assert.ok(holdsVersion('p', 'D-001', 5), 'another task still holds it');
    index.set('c', 'p', null);
    assert.deepEqual([highestVersion('p', 'D-001'), holdsVersion('p', 'D-001', 5)], [2, false]);
    index.set('a', 'q', { topic: 'D-001', version: 2 });
    index.remove('e');
    assert.deepEqual([topicIds('p'), highestVersion('q', 'D-001')], [[], 9]);
  });
  await check('and as fast with thousands of tasks', () => {
    const index = createReferenceIndex();
    for (let i = 0; i < 20000; i++) index.set(`t${i}`, 'p', { topic: 'D-001', version: 1 + (i % 20) });
    const from = performance.now();
    for (let i = 0; i < 10000; i++) {
      index.questions.highestVersion('p', 'D-001');
      index.questions.holdsVersion('p', 'D-001', 21);
      index.questions.topicIds('p');
    }
    const took = performance.now() - from;
    assert.ok(took < 500, `${Math.round(took)} ms for 10000 texts`);
  });
  await check('versions that are out of reach are asked for once per request', async () => {
    let asked = 0;
    const { fromBody } = createReferenceRequests({
      reader: { identify: async topic => ({ id: topic, version: 3, gone: false }) }, projectFound: () => true,
      versions: { get: () => { asked += 1; throw Object.assign(new Error('locked'), { code: 'VERSIONS_UNAVAILABLE' }); } },
    });
    const items = ['D-001', 'D-002', 'D-003'].map(topic => ({ title: 'x', design: { topic, version: 2, element: 'loan' } }));
    const req = { params: { name: 'p' }, body: { parent: items[0], subtasks: items.slice(1) } };
    await fromBody()(req, null, () => {});
    assert.deepEqual(items.map(item => req.taskDesign.fields(item).design.version), [3, 3, 3]);
    assert.equal(asked, 1);
  });
  await check('the version is settled on what the task refers to when it is written', async () => {
    const { fromBody } = createReferenceRequests({
      reader: { identify: async () => ({ id: 'D-001', version: 3, gone: false }) }, versions: {}, projectFound: () => true,
    });
    const req = { params: { name: 'p' }, body: { design: { topic: 'D-001' } } };
    await fromBody(() => null)(req, null, () => {});
    assert.equal(req.taskDesign.fields(req.body, { topic: 'D-001', version: 2 }).design.version, 2);
  });
}

/** Reading `design` alone, over throwaway topics, with a parser that can be slow. */
async function withRequests(fn, { checkMs, writeWaitMs = 1000, onResolve, limits } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-reference-requests-'));
  const topicsDir = path.join(root, 'p', 'design');
  fs.mkdirSync(topicsDir, { recursive: true });
  const dbPath = path.join(root, 'flowboard.db');
  const db = new Database(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  const versions = createDesignVersions({ getDb: () => db, limits: { writeWaitMs } });
  const resolveFile = (dir, file) => {
    onResolve?.();
    return fs.existsSync(path.join(dir, file)) ? { ok: true, resolved: path.join(dir, file) } : { ok: false, code: 404 };
  };
  const reader = createDesignReader({
    projectsDir: root, versions, resolveFile, images: createDesignImages({ resolveFile, versions, settleMs: 0 }),
    limits: { script: path.join(__dirname, 'test-support', 'design-parser-fake.mjs'), ...limits },
  });
  const ask = async (body, before, reading = reader) => {
    const { fromBody } = createReferenceRequests({ reader: reading, versions, projectFound: () => true, checkMs });
    const req = { params: { name: 'p' }, body };
    await fromBody(() => before)(req, null, () => {});
    const items = body.parent ? [body.parent, ...body.subtasks] : [body];
    return { designs: items.map(item => req.taskDesign.fields(item, before).design), warnings: req.taskDesign.answer().warnings };
  };
  try {
    await fn({ topicsDir, db, dbPath, reader, versions, ask, write: (id, text) => fs.writeFileSync(path.join(topicsDir, `${id}-x.md`), text) });
  } finally {
    reader.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function reading() {
  console.log('# 2. slow topics, topics that change meanwhile, a locked database');
  const LOAN = '# T\n\n### Loan\n';
  const ids = Array.from({ length: 12 }, (_, i) => `D-${String(i + 1).padStart(3, '0')}`);
  const wanting = topic => ({ title: 'x', design: { topic, element: 'loan' } });
  await withRequests(async ({ ask, reader, write }) => {
    for (const id of ids) write(id, `${LOAN}\nfake:slow:300 ${id}\n`);
    write('D-900', LOAN);
    write('D-901', `${LOAN}\nAnother.\n`);
    // One slow text may be with the parser already; none of the others comes first.
    const healthy = async id => {
      const from = performance.now();
      assert.equal((await reader.getTopic('p', id)).elements.length, 1);
      const took = performance.now() - from;
      assert.ok(took < 1000, `${Math.round(took)} ms`);
    };
    await check('one request with many slow topics: the task gets its reference, and the parser is free afterwards', async () => {
      const { designs, warnings } = await ask({ parent: wanting(ids[0]), subtasks: ids.slice(1).map(wanting) });
      assert.deepEqual(designs.map(d => [d.topic, d.version]), ids.map(id => [id, 1]));
      assert.equal(designs.at(-1).element, undefined);
      assert.match(warnings.at(-1), /^Subtask 11: Whether D-012 has an element "loan" cannot be checked/);
      await healthy('D-900');
    });
    await check('many requests at once leave none behind either', async () => {
      for (const id of ids) write(id, `${LOAN}\nfake:slow:300 again ${id}\n`);
      await Promise.all(ids.map(id => ask(wanting(id))));
      await healthy('D-901');
    });
    await check('but a text somebody else waits for is read to the end', async () => {
      for (const id of ids.slice(0, 5)) write(id, `${LOAN}\nfake:slow:300 shared ${id}\n`);
      const asked = Promise.all(ids.slice(0, 5).map(id => ask(wanting(id))));
      const topics = await Promise.all(ids.slice(0, 5).map(id => reader.getTopic('p', id)));
      assert.deepEqual(topics.map(t => t.elements.length), [1, 1, 1, 1, 1]);
      await asked;
    });
    await check('whichever way it is read: a version, changes, an image, and the noting of images', async () => {
      const image = '- file: [x](x.png)\n';
      const some = ids.slice(5, 9);
      const text = (id, more) => `${LOAN}\n${image}\nfake:slow:300 ${more} ${id}\n`;
      for (const id of some) write(id, text(id, 'older'));
      await reader.listTopics('p');
      const numbers = [];
      for (const id of some) {
        write(id, text(id, 'newer'));
        const { version } = await reader.identify('p', id, { patient: true });
        numbers.push(version);
      }
      const asked = Promise.all(some.map(id => ask(wanting(id))));
      const [a, b, c, d] = some;
      const [version, changes, referring, topic] = await Promise.all([
        reader.getVersion('p', a, numbers[0]), reader.getChanges('p', b, numbers[1] - 1), reader.referring('p', c, 'x.png'), reader.getTopic('p', d),
      ]);
      assert.deepEqual([version.elements.length, version.version, version.currentVersion], [1, numbers[0], numbers[0]]);
      assert.deepEqual([changes.to, changes.warnings, changes.changes.every(x => x.kind !== 'topic')], [numbers[1], [], true]);
      assert.equal(referring?.id, c);
      assert.equal(topic.elements.length, 1);
      await asked;
    });
    await check('an element the task already refers to in that version stays, a new one is left out', async () => {
      write('D-001', `${LOAN}\nfake:slow:1500\n`);
      const { version } = await reader.identify('p', 'D-001', { patient: true });
      const same = await ask(wanting('D-001'), { topic: 'D-001', version, element: 'loan' });
      assert.deepEqual([same.designs[0], same.warnings], [{ topic: 'D-001', version, element: 'loan', pinned: false }, []]);
      const other = await ask(wanting('D-001'), { topic: 'D-001', version, element: 'tool' });
      assert.deepEqual(other.designs[0], { topic: 'D-001', version, pinned: false });
      assert.ok(has(other.warnings, /cannot be checked/));
    });
  }, { checkMs: 500 });

  await check('nobody joins a text whose time ran out just when it was to be started', () => withRequests(async ({ reader, versions, write }) => {
    write('D-001', LOAN);
    // Read to the end, so that the parser has nothing to do and asks at once
    // whether the next text is still wanted, before it is kept for others.
    await reader.getTopic('p', 'D-001');
    const row = { ...versions.get('p', 'D-001', 1), revision: 'not read yet' };
    const { now } = Date;
    const start = now();
    let calls = 0;
    Date.now = () => start + calls++; // in time when the request looks, too late for the parser
    try {
      const gaveUp = reader.elementIds(row, 'D-001', start + 1);
      const waits = reader.elementIds(row, 'D-001', start + 1e6);
      assert.equal(await gaveUp, null);
      assert.deepEqual([...await waits || []], ['loan']);
    } finally { Date.now = now; }
  }));
  await check('a version that is first seen when a task refers to it keeps the checksums of its images', () => withRequests(async ({ ask, topicsDir, db, reader, write }) => {
    const image = path.join(topicsDir, 'x.png');
    const rows = () => { try { return db.prepare('SELECT version, path FROM design_images').all().map(r => `${r.version} ${r.path}`); } catch { return []; } };
    write('D-001', LOAN);
    await reader.getTopic('p', 'D-001');
    fs.writeFileSync(image, png());
    write('D-001', `${LOAN}\n- file: [x](x.png)\n\nfake:slow:200\n`);
    const from = performance.now();
    const { designs, warnings } = await ask({ title: 'x', design: { topic: 'D-001' } });
    assert.ok(performance.now() - from < 150, 'the task does not wait for it');
    assert.deepEqual([designs[0].version, warnings], [2, []]);
    for (let i = 0; i < 100 && !rows().length; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(rows(), ['2 x.png']);
    fs.writeFileSync(image, png({ size: 5000 }));
    assert.equal((await reader.getTopic('p', 'D-001')).images[0].replaced, true);
  }));
  await check('noting thousands of references lets other requests in between', async () => {
    const count = 10000;
    let inOneGo = 0, most = 0, all = 0;
    await withRequests(async ({ ask, reader, write }) => {
      write('D-001', `${LOAN}\n${Array.from({ length: count }, (_, i) => `- file: [x](i/${i}.png)`).join('\n')}\n`);
      await ask({ title: 'x', design: { topic: 'D-001' } });
      const until = Date.now() + 60000;
      while (all < count) {
        assert.ok(Date.now() < until, `only ${all} of ${count} files looked up in a minute`);
        inOneGo = 0;
        await new Promise(resolve => setImmediate(resolve));
        most = Math.max(most, inOneGo);
      }
      await reader.getTopic('p', 'D-001');
      // The reader gives up interpreting and noting after a while, which a busy
      // computer can reach.
    }, { onResolve: () => { inOneGo += 1; all += 1; }, limits: { noteMs: 60000, parseMs: 60000 } });
    assert.ok(most < count, `${most} files looked up in one go`);
  });
  await check('edits, tasks and every way of reading at once: all are answered, no version is above the current one', () => withRequests(async ({ ask, topicsDir, reader, versions, write }) => {
    fs.writeFileSync(path.join(topicsDir, 'x.png'), png());
    const text = n => `${LOAN}\nText ${n}.\n\n- file: [x](x.png)\n\nfake:slow:${n % 5 ? 1 : 60}\n`;
    write('D-001', text(0));
    await reader.getTopic('p', 'D-001');
    const work = [];
    for (let n = 1; n <= 60; n++) {
      write('D-001', text(n));
      const { version } = versions.latest('p', 'D-001');
      work.push(
        ask(wanting('D-001'), n % 2 ? null : { topic: 'D-001', version: 1 }).then(({ designs }) => assert.ok(designs[0].version >= 1)),
        reader.getVersion('p', 'D-001', version).then(v => assert.ok(v.currentVersion >= v.version && v.elements.length === 1, `${v.version} of ${v.currentVersion}`)),
        reader.getChanges('p', 'D-001', 1).then(c => assert.ok(c.currentVersion >= c.to && !c.warnings.length)),
        reader.referring('p', 'D-001', 'x.png').then(found => assert.ok(found)),
        reader.getTopic('p', 'D-001').then(t => assert.equal(t.elements.length, 1)),
      );
      if (n % 3 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(reject, 20000, new Error('not all are answered')); });
    await Promise.race([Promise.all(work), late]).finally(() => clearTimeout(timer));
  }, { checkMs: 30 }));
  await check('a topic that changes while its element is checked: saved without the element, with a notice', () => withRequests(async ({ ask, reader, write }) => {
    write('D-001', 'found\n');
    await reader.getTopic('p', 'D-001');
    write('D-001', LOAN);
    const changing = { ...reader, elementIds: async (...given) => {
      const found = await reader.elementIds(...given);
      write('D-001', '# T\n\nNo part any more.\n');
      assert.equal((await reader.getTopic('p', 'D-001')).version, 2, 'the same version has another text now');
      return found;
    } };
    const { designs, warnings } = await ask(wanting('D-001'), null, changing);
    assert.deepEqual(designs, [{ topic: 'D-001', version: 2, pinned: false }]);
    assert.ok(has(warnings, /D-001 changed while its element "loan" was checked/));
  }));
  await check('a locked database is waited for once per request, not once per topic', () => withRequests(async ({ ask, dbPath, reader, write }) => {
    for (const id of ids) write(id, LOAN);
    await reader.listTopics('p');
    for (const id of ids) write(id, `${LOAN}\nEdited.\n`);
    const other = new Database(dbPath);
    other.exec('BEGIN IMMEDIATE');
    try {
      const from = performance.now();
      const { designs, warnings } = await ask({ parent: wanting(ids[0]), subtasks: ids.slice(1).map(wanting) });
      const took = performance.now() - from;
      assert.ok(took < 1200, `${Math.round(took)} ms`);
      assert.deepEqual(designs, ids.map(topic => ({ topic, version: null, pinned: false })));
      assert.equal(warnings.filter(w => /version of D-\d+ is not known/.test(w)).length, ids.length);
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
  }, { writeWaitMs: 400 }));
}

async function requests() {
  console.log('# 3. creating and changing');
  await withProject(async app => {
    const { create, put, design, topic, ok, tasks, stored } = app;
    await check('a task without design has null and an answer without warnings', async () => {
      const body = await create('Plain');
      assert.equal(body.task.design, null);
      assert.ok(!('warnings' in body) && !('design' in stored(body.task.id)));
      assert.ok(!('warnings' in await put(body.task.id, { title: 'Still plain' })));
    });
    await check('create: without version the current one, read and list agree', async () => {
      const { task, warnings } = await create('One', { design: { topic: 'D-1' } });
      assert.deepEqual([task.design, warnings], [{ topic: 'D-001', version: 3, pinned: false }, []]);
      assert.deepEqual(await design(task.id), task.design);
      assert.deepEqual((await ok('GET', tasks)).tasks.find(t => t.id === task.id).design, task.design);
      assert.deepEqual((await create('Two', { design: { topic: 'D-001', version: 2, element: 'tool' } })).task.design,
        { topic: 'D-001', version: 2, element: 'tool', pinned: false });
    });
    await check('the current version is that of the file, also if nobody has read the edit yet', async () => {
      fs.appendFileSync(path.join(app.topicsDir, 'D-002-members.md'), '\nEdited by hand.\n');
      assert.equal((await create('After an edit', { design: { topic: 'D-002' } })).task.design.version, 2);
      // Now a task holds on to it, so the next edit is a version of its own at once.
      fs.appendFileSync(path.join(app.topicsDir, 'D-002-members.md'), '\nAnd again.\n');
      assert.equal((await topic('D-002')).version, 3);
      assert.match((await topic('D-002', '?version=2')).content, /Edited by hand\.\n$/);
    });
    await check('several at once: parent and each subtask, warnings name the item', async () => {
      const body = await ok('POST', tasks, {
        parent: { title: 'Parent', design: { topic: 'D-001', version: 1 } },
        subtasks: [{ title: 'Inherits' }, { title: 'Own', design: { topic: 'D-002', version: 77 } }, { title: 'Null', design: null }],
      });
      const { id } = body.parent;
      assert.deepEqual(body.parent.design, { topic: 'D-001', version: 1, pinned: false });
      const inherited = { topic: 'D-001', version: 1, pinned: false, inheritedFrom: id };
      assert.deepEqual(body.subtasks.map(t => t.design), [inherited, { topic: 'D-002', version: 3, pinned: false }, inherited]);
      assert.equal(body.warnings.length, 1);
      assert.match(body.warnings[0], /^Subtask 2: D-002 has no version 77/);
      const refused = await app.api('POST', tasks, { parent: { title: 'x', design: { topic: 'D-001' } }, subtasks: 'none' });
      assert.equal(refused.status, 400);
    });

    const { id } = (await create('Changing', { design: { topic: 'D-001', version: 2, element: 'loan' } })).task;
    await check('the same topic without version keeps the stored one', async () => {
      assert.deepEqual((await put(id, { design: { topic: 'D-001', element: 'tool' } })).task.design, { topic: 'D-001', version: 2, element: 'tool', pinned: false });
      assert.equal((await put(id, { title: 'Changed' })).task.design.element, 'tool', 'another change leaves it alone');
    });
    await check('a new reference replaces the old one whole: element and pinned go', async () => {
      assert.deepEqual((await put(id, { design: { topic: 'D-001' } })).task.design, { topic: 'D-001', version: 2, pinned: false });
      app.sql(app.cacheDbPath, `UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.design', json('{"topic":"D-001","version":2,"element":"loan","pinned":true}')) WHERE json_extract(metadata, '$.flowboard.id') = '${id}'`);
      assert.equal((await put(id, { title: 'Pinned' })).task.design.pinned, true);
      const { task } = await put(id, { design: { topic: 'D-002', pinned: true, inheritedFrom: 'T-001' } });
      assert.deepEqual(task.design, { topic: 'D-002', version: 3, pinned: false });
      assert.deepEqual(stored(id).design, task.design);
    });
    await check('a version is moved to on purpose, forward and back', async () => {
      assert.equal((await put(id, { design: { topic: 'D-001', version: 1 } })).task.design.version, 1);
      assert.equal((await put(id, { design: { topic: 'D-001', version: 3 } })).task.design.version, 3);
    });
    await check('a version that does not exist: the current one, a notice, and the count does not rise', async () => {
      for (const version of [4, 999999, Number.MAX_SAFE_INTEGER, 1e300, 0, -1, 1.5, '3', {}, true]) {
        const { task, warnings } = await create('Too high', { design: { topic: 'D-001', version } });
        assert.equal(task.design.version, 3, String(version));
        assert.ok(has(warnings, /version/), String(version));
      }
      assert.equal((await put(id, { design: { topic: 'D-001', version: 500 } })).task.design.version, 3);
      assert.equal(await app.change('D-001', `${LOANS}\nFour.\n`), 4);
    });
    await check('a version is held from the PUT that names it until the one that lets it go', async () => {
      const { id: held } = (await create('Holds')).task;
      const made = await ok('POST', '/projects/p/design', { title: 'Edited' });
      const edit = async text => {
        fs.writeFileSync(path.join(app.projectsDir, 'p', made.file), `# Edited\n\n${text}\n`);
        return (await topic(made.id)).version;
      };
      assert.deepEqual([await edit('a'), await edit('b')], [2, 2], 'edits in a row are one version');
      await put(held, { design: { topic: made.id } });
      assert.deepEqual([await edit('c'), await edit('d')], [3, 3], 'but not one a task refers to');
      await put(held, { design: { topic: made.id, version: 3 } });
      await put(held, { design: null });
      assert.equal(await edit('e'), 3);
    });
    await check('null removes it', async () => {
      const { task, warnings } = await put(id, { design: null });
      assert.deepEqual([task.design, warnings], [null, []]);
      assert.ok(!('design' in stored(id)));
    });
    await check('unknown topic, unknown element, wrong form: saved, with warnings', async () => {
      const wrong = [{ topic: 'D-404' }, { topic: 'loans' }, { topic: ['D-001'] }, {}, 'D-001', 5, [], true];
      for (const value of wrong) {
        const { task, warnings } = await create('Wrong', { design: value });
        assert.deepEqual([task.title, task.design], ['Wrong', null], JSON.stringify(value));
        assert.ok(has(warnings, /^design was not used: /), JSON.stringify(value));
      }
      await put(id, { design: { topic: 'D-001', version: 2 } });
      for (const value of wrong) {
        const { task, warnings } = await put(id, { title: 'Kept', design: value });
        assert.deepEqual([task.title, task.design], ['Kept', { topic: 'D-001', version: 2, pinned: false }], JSON.stringify(value));
        assert.equal(warnings.length, 1);
      }
      for (const element of ['nowhere', 'Loan', '', 5, {}]) {
        const { task, warnings } = await put(id, { design: { topic: 'D-001', element } });
        assert.deepEqual(task.design, { topic: 'D-001', version: 2, pinned: false }, String(element));
        assert.ok(has(warnings, /element/), String(element));
      }
      const early = await create('Not there yet', { design: { topic: 'D-001', version: 1, element: 'tool' } });
      assert.ok(has(early.warnings, /no element "tool" in version 1/));
    });
    await check('a topic no task may count: an unknown number is not reserved', async () => {
      await create('Typo', { design: { topic: 'D-900' } });
      assert.equal((await ok('POST', '/projects/p/design', { title: 'Next' })).id, 'D-004');
    });
    await check('a request that is refused changes nothing', async () => {
      const refused = await app.api('PUT', `${tasks}/${id}`, { design: null, status: 'nonsense' });
      assert.equal(refused.status, 400);
      assert.equal((await design(id)).topic, 'D-001');
      assert.equal((await app.api('PUT', `${tasks}/T-999`, { design: { topic: 'D-001' } })).status, 404);
      assert.equal((await app.api('POST', '/projects/nothing/tasks', { title: 'x', design: { topic: 'D-001' } })).status, 404);
    });
    await check('the spec link is another thing: neither touches the other', async () => {
      const { task } = await create('Both', { spec: '# Spec', design: { topic: 'D-001' } });
      const { specFile } = task;
      assert.match(specFile, /^specs\//);
      for (const value of [{ topic: 'D-002' }, { topic: 'D-404' }, null]) assert.equal((await put(task.id, { design: value })).task.specFile, specFile);
      await put(task.id, { design: { topic: 'D-001' } });
      const unlinked = (await put(task.id, { specFile: null })).task;
      assert.deepEqual([unlinked.specFile, unlinked.design.topic], [null, 'D-001']);
      const linked = (await put(task.id, { specFile })).task;
      assert.deepEqual([linked.specFile, linked.design.topic], [specFile, 'D-001']);
      const refused = await app.api('PUT', `${tasks}/${task.id}`, { specFile: 'design/D-002-members.md' });
      assert.equal(refused.status, 400, 'a topic belongs to no single task');
      assert.match(refused.body.error, /specs\/ or context\//);
    });
  });
}

async function family() {
  console.log('# 4. what subtasks inherit, and when it becomes their own');
  await withProject(async app => {
    const { create, put, design, ok, tasks, stored } = app;
    const LOAN = { topic: 'D-001', version: 2, element: 'loan', pinned: false };
    const parentWith = async (value = LOAN) => (await create('Parent', { design: value })).task.id;
    const child = async (parentId, more) => (await create('Child', { parentId, ...more })).task.id;

    await check('a subtask shows the reference of its parent, follows it, and inherits again after null', async () => {
      const parent = await parentWith();
      const sub = await child(parent);
      const inherited = { ...LOAN, inheritedFrom: parent };
      assert.deepEqual(await design(sub), inherited);
      assert.ok(!('design' in stored(sub)));
      await put(parent, { design: { topic: 'D-002' } });
      assert.deepEqual(await design(sub), { topic: 'D-002', version: 1, pinned: false, inheritedFrom: parent });
      await put(sub, { design: { topic: 'D-001', version: 1 } });
      assert.deepEqual(await design(sub), { topic: 'D-001', version: 1, pinned: false });
      const { task } = await put(sub, { design: null });
      assert.deepEqual(task.design, { topic: 'D-002', version: 1, pinned: false, inheritedFrom: parent });
      await put(parent, { design: null });
      assert.equal(await design(sub), null);
    });
    await check('an inherited reference sent back as it was read changes nothing', async () => {
      for (const value of [LOAN, { topic: 'D-001' }]) {
        const parent = await parentWith(value);
        const sub = await child(parent);
        const shown = await design(sub);
        const { task, warnings } = await put(sub, { title: 'Sent back', design: shown });
        assert.deepEqual([task.title, task.design, warnings], ['Sent back', shown, []]);
        assert.ok(!('design' in stored(sub)));
        await put(parent, { design: { topic: 'D-002' } });
        assert.equal((await design(sub)).topic, 'D-002', 'it still follows the parent');
      }
      const sub = await child(await parentWith());
      const { task } = await put(sub, { design: { ...await design(sub), version: 1 } });
      assert.deepEqual(task.design, { ...LOAN, version: 1 }, 'with another version it is a reference of its own');
    });
    await check('one that is no longer what the parent has becomes its own, and the answer says so', async () => {
      for (const now of [{ topic: 'D-002' }, null]) {
        const parent = await parentWith();
        const sub = await child(parent);
        const shown = await design(sub);
        await put(parent, { design: now });
        const { task, warnings } = await put(sub, { design: shown });
        assert.deepEqual(task.design, LOAN);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /saved as the task's own reference/);
        assert.equal(/Send null to inherit again/.test(warnings[0]), now !== null, 'only if there is something to inherit');
      }
    });
    await check('the notice does not advise to remove what is the only reference left', async () => {
      const parent = await parentWith();
      const sub = await child(parent);
      const shown = await design(sub);
      await ok('DELETE', `${tasks}/${parent}?mode=keep-children`);
      const { task, warnings } = await put(sub, { design: shown });
      assert.deepEqual([task.design, warnings.length], [LOAN, 1]);
      assert.match(warnings[0], /saved as the task's own reference/);
      assert.doesNotMatch(warnings[0], /null/);
    });
    await check('nor does it when a subtask is created as a copy of another', async () => {
      const parent = await parentWith();
      const { task, warnings } = await create('Copy', { parentId: parent, design: await design(await child(parent)) });
      assert.deepEqual([task.design, warnings.length], [LOAN, 1]);
      assert.match(warnings[0], /saved as the task's own reference/);
      assert.doesNotMatch(warnings[0], /null|inherits now/);
    });
    await check('naming the inherited topic without a version stays with the version it showed', async () => {
      const sub = await child(await parentWith());
      assert.deepEqual((await put(sub, { design: { topic: 'D-001', element: 'tool' } })).task.design, { ...LOAN, element: 'tool' });
    });
    await check('another parent, or none: the inherited reference becomes its own', async () => {
      const [from, to] = [await parentWith(), await parentWith({ topic: 'D-002' })];
      const [moved, detached, own, none] = [await child(from), await child(from), await child(from, { design: { topic: 'D-002' } }), (await create('Free')).task.id];
      const reparent = async (id, parentId) => (await ok('POST', `${tasks}/${id}/parent`, { parentId })).task;
      const a = await reparent(moved, to);
      assert.deepEqual([a.parentId, a.design], [to, LOAN]);
      assert.deepEqual(stored(a.id).design, LOAN);
      assert.deepEqual((await reparent(detached, null)).design, LOAN);
      assert.equal((await reparent(own, null)).design.topic, 'D-002');
      const b = await reparent(none, from);
      assert.deepEqual(b.design, { ...LOAN, inheritedFrom: from }, 'without one it inherits from the new parent');
    });
    await check('a re-parent that fails leaves the reference inherited', async () => {
      const parent = await parentWith();
      const sub = await child(parent);
      for (const fault of ['setParent', 'metadata:1']) {
        app.arm(fault);
        assert.ok((await app.api('POST', `${tasks}/${sub}/parent`, { parentId: null })).status >= 400, fault);
        assert.deepEqual(await design(sub), { ...LOAN, inheritedFrom: parent }, fault);
        assert.ok(!('design' in stored(sub)), fault);
      }
    });
    await check('deleting the parent and keeping the subtasks: own, also for a trashed one', async () => {
      const parent = await parentWith();
      const [kept, trashed, own] = [await child(parent), await child(parent), await child(parent, { design: { topic: 'D-002' } })];
      await app.trash(trashed);
      await ok('DELETE', `${tasks}/${parent}?mode=keep-children`);
      assert.deepEqual([await design(kept), await design(trashed)], [LOAN, LOAN]);
      assert.equal((await design(own)).topic, 'D-002');
      assert.deepEqual(stored(kept).design, LOAN);
    });
    await check('emptying the trash: own before the parent is gone', async () => {
      const parent = await parentWith();
      const [kept, gone] = [await child(parent), await child(parent)];
      await app.trash(parent);
      await app.trash(gone);
      assert.deepEqual(await design(kept), { ...LOAN, inheritedFrom: parent }, 'a parent in the trash still counts');
      const { removed } = await app.emptyTrash();
      assert.ok(removed.includes(parent) && removed.includes(gone) && !removed.includes(kept));
      assert.deepEqual(await design(kept), LOAN);
    });

    await check('moved to another project: removed, with a line in the history', async () => {
      const parent = await parentWith();
      const [, second] = [await child(parent), await child(parent, { design: { topic: 'D-002' } })];
      const { task } = await ok('POST', `${tasks}/${parent}/move`, { toProject: 'other' });
      assert.equal(task.design, null);
      const there = (await ok('GET', '/projects/other/tasks')).tasks;
      assert.deepEqual(there.map(t => t.design), [null, null, null]);
      const { comments } = await ok('GET', `/projects/other/tasks/${task.id}/comments`);
      const text = comments.map(c => c.message).join('\n');
      assert.match(text, new RegExp(`design reference of ${parent} \\(D-001, version 2, element "loan"\\) was removed`));
      assert.match(text, new RegExp(`design reference of ${second} \\(D-002, version 1\\) was removed`));
      const plain = (await create('No topic')).task.id;
      const moved = (await ok('POST', `${tasks}/${plain}/move`, { toProject: 'other' })).task.id;
      assert.doesNotMatch(JSON.stringify((await ok('GET', `/projects/other/tasks/${moved}/comments`)).comments), /design reference/);
    });
    await check('a move that fails puts it back', async () => {
      const parent = await parentWith();
      const sub = await child(parent, { design: { topic: 'D-002' } });
      for (const fault of ['moveWithSubtasks', 'metadata:1', 'metadata:2']) {
        app.arm(fault);
        assert.ok((await app.api('POST', `${tasks}/${parent}/move`, { toProject: 'other' })).status >= 400, fault);
        assert.deepEqual([await design(parent), (await design(sub)).topic], [LOAN, 'D-002'], fault);
      }
    });

    await check('handoff and delegate pass it on, also from a subtask that inherits', async () => {
      const follow = async (kind, fromTaskId, more) => ok('POST', `/workflows/${kind}`, { project: 'p', fromTaskId, title: 'Next', agent: 'worker', ...more });
      const running = async id => { await ok('POST', `${tasks}/${id}/claim`, { agent: 'worker' }); return id; };
      const top = await running(await parentWith());
      // Running tasks hold on to the version that was current at the claim (T-543-5).
      const held = { ...LOAN, version: 3 };
      assert.deepEqual((await follow('handoff', top)).followOnTask.design, held);
      const sub = await running(await child(await parentWith()));
      assert.deepEqual((await follow('handoff', sub)).followOnTask.design, held);
      const source = await parentWith();
      assert.deepEqual((await follow('delegate', source)).delegatedTask.design, { ...LOAN, inheritedFrom: source });
      assert.deepEqual((await follow('delegate', source, { noDepends: true })).delegatedTask.design, LOAN);
      const none = await running((await create('None')).task.id);
      assert.equal((await follow('handoff', none)).followOnTask.design, null);
    });
    await check('delegate passes it on from an archived source too; handoff refuses one and makes nothing', async () => {
      const archived = async () => {
        const id = await parentWith();
        await put(id, { status: 'done' });
        await put(id, { status: 'archived' });
        return id;
      };
      const next = { project: 'p', title: 'Next' };
      const { delegatedTask } = await ok('POST', '/workflows/delegate', { ...next, fromTaskId: await archived(), noDepends: true });
      assert.deepEqual(delegatedTask.design, LOAN);
      const before = new Set((await ok('GET', tasks)).tasks.map(t => t.id));
      const answer = await app.api('POST', '/workflows/handoff', { ...next, fromTaskId: await archived() });
      assert.equal(answer.status, 400);
      assert.deepEqual((await ok('GET', tasks)).tasks.filter(t => !before.has(t.id)), []);
    });
    await check('Specify creates tasks without a reference and links its spec as before', async () => {
      const { session } = await ok('POST', '/specify/sessions', { project: 'p', agentId: 'writer', origin: 'chat' });
      await ok('POST', `/specify/sessions/${session.id}/answer`, {
        action: 'proposal', summary: 's', specContent: '# Spec', taskStructure: 'Parent + subtasks',
        taskBreakdown: [{ title: 'Specified', role: 'parent' }, { title: 'Part', role: 'subtask', design: { topic: 'D-001', version: 99 } }],
      });
      const { createdTasks } = await ok('POST', `/specify/sessions/${session.id}/confirm`, { approved: true });
      const [parent, sub] = await Promise.all(createdTasks.map(async id => (await ok('GET', `${tasks}/${id}`)).task));
      assert.deepEqual([parent.design, sub.design, Boolean(parent.specFile)], [null, null, true]);
      await put(parent.id, { design: LOAN });
      assert.equal((await design(sub.id)).inheritedFrom, parent.id);
    });
    await check('claim holds on to the current version; release, complete and approve leave it alone', async () => {
      const { id } = (await create('Life', { design: LOAN, status: 'open' })).task;
      for (const [action, body] of [['claim', { agent: 'w2' }], ['release', { agent: 'w2' }], ['claim', { agent: 'w2' }], ['checkpoint', { agent: 'w2', message: 'm' }], ['complete', { agent: 'w2' }], ['reject', { reason: 'r' }]]) {
        await ok('POST', `${tasks}/${id}/${action}`, body);
        assert.deepEqual(await design(id), { ...LOAN, version: 3, pinned: true }, action);
      }
      await put(id, { status: 'done' });
      await put(id, { status: 'archived' });
      assert.deepEqual(await design(id), { ...LOAN, version: 3, pinned: true });
    });

    await check('deleting tasks touches neither topic, versions nor images', async () => {
      const image = path.join(app.topicsDir, 'assets', 'D-001', 'loan.png');
      fs.mkdirSync(path.dirname(image), { recursive: true });
      fs.writeFileSync(image, 'png');
      const before = await app.topic('D-001');
      const files = () => fs.readdirSync(app.topicsDir, { recursive: true }).sort();
      const listed = files();
      const [single, parent] = [await parentWith(), await parentWith()];
      await child(parent);
      await ok('DELETE', `${tasks}/${single}`);
      await ok('DELETE', `${tasks}/${parent}?mode=all`, { confirmation: 'delete-task-cascade' });
      const thrown = await parentWith();
      await app.trash(thrown);
      await app.emptyTrash();
      assert.deepEqual(files(), listed);
      assert.deepEqual(await app.topic('D-001'), before);
      for (const version of [1, 2, 3]) await app.topic('D-001', `?version=${version}`);
    });
  });
}

async function outages() {
  console.log('# 5. a missing topic or missing versions never block a task');
  await withProject(async app => {
    const { create, put, sql, dbPath, topicsDir } = app;
    const { id } = (await create('Before', { design: { topic: 'D-001', version: 2, element: 'loan' } })).task;
    await check('a topic whose file is gone: its last version, with a notice', async () => {
      fs.rmSync(path.join(topicsDir, 'D-002-members.md'));
      const { task, warnings } = await create('Gone', { design: { topic: 'D-002' } });
      assert.deepEqual(task.design, { topic: 'D-002', version: 1, pinned: false });
      assert.ok(has(warnings, /file of D-002 is gone or cannot be read/));
    });
    await check('a file that cannot be read: the last version FlowBoard has', async () => {
      fs.renameSync(path.join(topicsDir, 'D-001-loans.md'), path.join(topicsDir, 'aside'));
      fs.writeFileSync(path.join(topicsDir, 'D-001-loans.md'), Buffer.alloc(6 * 1024 * 1024, 'x'));
      const large = await create('Large', { design: { topic: 'D-001', element: 'loan' } });
      assert.equal(large.task.design.version, 3);
      assert.ok(has(large.warnings, /file of D-001 is gone or cannot be read/));
      fs.renameSync(path.join(topicsDir, 'aside'), path.join(topicsDir, 'D-001-loans.md'));
    });
    await check('versions out of reach: saved with a notice, what the task had stays', async () => {
      sql(dbPath, 'ALTER TABLE design_versions RENAME TO aside; CREATE TABLE design_versions (something TEXT)');
      const made = await create('Meanwhile', { design: { topic: 'D-001', element: 'loan' } });
      assert.deepEqual(made.task.design, { topic: 'D-001', version: null, pinned: false });
      assert.ok(has(made.warnings, /version of D-001 is not known/) && has(made.warnings, /element "loan" cannot be checked/));
      const asked = await create('Asked', { design: { topic: 'D-001', version: 2 } });
      assert.equal(asked.task.design.version, null);
      assert.ok(has(asked.warnings, /version 2 cannot be checked/));
      const same = await put(id, { title: 'Same', design: { topic: 'D-001', element: 'loan' } });
      assert.deepEqual([same.task.title, same.task.design, same.warnings], ['Same', { topic: 'D-001', version: 2, element: 'loan', pinned: false }, []]);
      assert.equal((await create('Unknown', { design: { topic: 'D-404' } })).task.design, null);
      sql(dbPath, 'DROP TABLE design_versions; ALTER TABLE aside RENAME TO design_versions');
      await new Promise(resolve => setTimeout(resolve, 2100)); // the versions rest after a failure
      const later = await put(made.task.id, { design: { topic: 'D-001' } });
      assert.deepEqual([later.task.design.version, later.warnings], [3, []], 'the version is added later');
    });
  });
}

async function restarts() {
  console.log('# 6. restart, rebuild from the events, and the numbers of versions');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-references-kept-'));
  const names = ['parent', 'sub', 'archivedSub', 'trashed', 'deleted'];
  const ids = {};
  let before;
  const LOAN = { topic: 'D-001', version: 3, element: 'loan', pinned: false };
  const read = async app => Object.fromEntries(await Promise.all(names.map(async name => {
    const { status, body } = await app.api('GET', `${app.tasks}/${ids[name]}`);
    return [name, status === 200 ? body.task.design : status];
  })));
  // Versions are numbered above what any task refers to, once the table is lost.
  const countsOn = async app => {
    app.sql(app.dbPath, 'DROP TABLE design_versions');
    assert.equal((await app.topic('D-001')).version, 4);
    assert.equal((await app.topic('D-002')).version, 2, 'the trash counts');
    fs.rmSync(path.join(app.topicsDir, 'D-003-short.md'));
    assert.equal((await app.ok('POST', '/projects/p/design', { title: 'New' })).id, 'D-004', 'so does a deleted task');
  };
  try {
    await withProject(async app => {
      const { create, ok, tasks } = app;
      await ok('POST', '/projects/p/design', { title: 'Short' });
      const make = async (name, more) => { ids[name] = (await create(name, more)).task.id; };
      await make('parent', { design: { topic: 'D-001', element: 'loan' } });
      await make('sub', { parentId: ids.parent });
      await make('trashed', { design: { topic: 'D-002' } });
      await make('deleted', { design: { topic: 'D-003' } });
      // An archived subtask is not listed under its parent after a restart.
      await make('archivedSub', { parentId: ids.parent });
      await app.trash(ids.archivedSub);
      await app.trash(ids.trashed);
      await ok('DELETE', `${tasks}/${ids.deleted}`);
      before = await read(app);
      assert.deepEqual([before.parent, before.sub, before.archivedSub], [LOAN, { ...LOAN, inheritedFrom: ids.parent }, { ...LOAN, inheritedFrom: ids.parent }]);
      for (const name of ['projects', 'workspace', 'policy']) fs.cpSync(path.join(app.tempRoot, name), path.join(dir, name), { recursive: true });
      for (const [from, to] of [[app.dbPath, 'flowboard.db'], [app.cacheDbPath, 'flowboard-cache.db']]) {
        app.sql(from, `VACUUM INTO '${path.join(dir, to)}'`);
      }
    });
    const same = async app => {
      const now = await read(app);
      for (const name of ['parent', 'sub', 'archivedSub', 'trashed']) assert.deepEqual(now[name], before[name], name);
    };
    await check('after a restart every reference is there, and trashed and deleted tasks still count', () => withProject(async app => {
      await same(app);
      await countsOn(app);
    }, { restartFrom: dir }));
    await check('and after the task table was rebuilt from the events', async () => {
      const { createDatastore } = await import('hzl-core/db/datastore.js');
      const { ProjectionEngine } = await import('hzl-core/projections/engine.js');
      const { TasksCurrentProjector } = await import('hzl-core/projections/tasks-current.js');
      const { rebuildAllProjections } = await import('hzl-core/projections/rebuild.js');
      const store = createDatastore({ events: { path: path.join(dir, 'flowboard.db') }, cache: { path: path.join(dir, 'flowboard-cache.db') } });
      const engine = new ProjectionEngine(store.cacheDb, store.eventsDb);
      engine.register(new TasksCurrentProjector());
      store.cacheDb.exec("UPDATE tasks_current SET metadata = json_remove(metadata, '$.flowboard.design')");
      rebuildAllProjections(store.cacheDb, engine);
      store.close();
      await withProject(async app => {
        await same(app);
        await countsOn(app);
      }, { restartFrom: dir });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function duplicates() {
  console.log('# 7. tasks that share a stored id');
  await withProject(async app => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-references-dup-'));
    try {
      const { create } = app;
      const [a, b] = [(await create('First', { design: { topic: 'D-001' } })).task.id, (await create('Second', { design: { topic: 'D-002' } })).task.id];
      const [ofA, ofB] = [(await create('Of first', { parentId: a })).task.id, (await create('Of second', { parentId: b })).task.id];
      for (const name of ['projects', 'workspace', 'policy']) fs.cpSync(path.join(app.tempRoot, name), path.join(dir, name), { recursive: true });
      for (const [from, to] of [[app.dbPath, 'flowboard.db'], [app.cacheDbPath, 'flowboard-cache.db']]) app.sql(from, `VACUUM INTO '${path.join(dir, to)}'`);
      app.sql(path.join(dir, 'flowboard-cache.db'), `UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.id', '${a}') WHERE title = 'Second'`);
      await withProject(async again => {
        const list = (await again.ok('GET', again.tasks)).tasks;
        const second = list.find(t => t.title === 'Second');
        await check('each subtask inherits from its own parent, whatever that is listed as', () => {
          assert.match(second.id, /\.dup_/);
          assert.deepEqual([list.find(t => t.id === ofA).design.topic, list.find(t => t.id === ofA).design.inheritedFrom], ['D-001', a]);
          assert.deepEqual([list.find(t => t.id === ofB).design.topic, list.find(t => t.id === ofB).design.inheritedFrom], ['D-002', second.id]);
        });
        await check('a duplicate can be given a reference, and deleting it leaves its subtask the inherited one', async () => {
          assert.equal((await again.put(second.id, { design: { topic: 'D-001', version: 1 } })).task.design.version, 1);
          assert.equal((await again.design(a)).version, 3);
          await again.ok('DELETE', `${again.tasks}/${second.id}?mode=keep-children`);
          assert.deepEqual(await again.design(ofB), { topic: 'D-001', version: 1, pinned: false });
          assert.equal((await again.design(ofA)).inheritedFrom, a);
        });
      }, { restartFrom: dir });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function indexed() {
  console.log('# 8. the index says what the database says');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-reference-index-'));
  // Read when the service is loaded, which is why it is loaded only here.
  process.env.OPENCLAW_WORKSPACE = root;
  process.env.FLOWBOARD_POLICY_LEDGER_DIR = path.join(root, 'policy');
  const hzl = require('./hzl-service.js');
  const { EventStore } = await import('hzl-core/events/store.js');
  try {
    await hzl.init(path.join(root, 'flowboard.db'));
    for (const name of ['p', 'other', 'third']) { fs.mkdirSync(path.join(root, 'projects', name, 'specs'), { recursive: true }); hzl.createProject(name); }
    const compare = () => {
      const { topicIds, highestVersion, holdsVersion } = hzl.designReferenceQuestions;
      for (const project of ['p', 'other', 'third']) {
        const rows = hzl.getCacheDb().prepare("SELECT json_extract(metadata, '$.flowboard.design') AS design FROM tasks_current WHERE project = ?").all(project)
          .filter(row => row.design).map(row => JSON.parse(row.design));
        assert.deepEqual(topicIds(project).sort(), [...new Set(rows.map(r => r.topic))].sort(), project);
        for (const topic of ['D-001', 'D-002', 'D-003']) {
          const held = rows.filter(r => r.topic === topic).map(r => r.version);
          assert.equal(highestVersion(project, topic), Math.max(0, ...held), `${project} ${topic}`);
          for (let v = 1; v <= 9; v++) assert.equal(holdsVersion(project, topic, v), held.includes(v), `${project} ${topic}@${v}`);
        }
      }
    };
    const make = (title, topic, version, more) => hzl.createTask('p', { title, design: { topic, version }, ...more }).id;
    const failing = (nth, work) => {
      const { append } = EventStore.prototype;
      let writes = 0;
      EventStore.prototype.append = function (input) {
        if (input.data?.field === 'metadata' && ++writes === nth) throw new Error('injected');
        return append.call(this, input);
      };
      try { assert.throws(work, /injected/); } finally { EventStore.prototype.append = append; }
    };
    const kept = make('Kept', 'D-001', 2);

    await check('after a move that is taken back, wherever it failed', () => {
      const parent = make('Parent', 'D-001', 5);
      make('Child', 'D-002', 4, { parentId: parent });
      for (const nth of [1, 2]) {
        failing(nth, () => hzl.moveTaskToProject('p', parent, 'other'));
        compare();
        assert.ok(hzl.designReferenceQuestions.holdsVersion('p', 'D-001', 5) && hzl.designReferenceQuestions.holdsVersion('p', 'D-002', 4));
      }
      hzl.moveTaskToProject('p', parent, 'other');
      compare();
      assert.deepEqual(hzl.designReferenceQuestions.topicIds('p'), ['D-001']);
    });
    await check('after such a move with a subtask that was in another project than its parent', async () => {
      const parent = make('Parent of a stray', 'D-001', 8);
      const stray = make('Stray', 'D-003', 9, { parentId: parent });
      hzl.getCacheDb().prepare("UPDATE tasks_current SET project = 'third' WHERE task_id = ?").run(hzl.getTaskUlid('p', stray));
      await hzl.rebuildCache();
      compare();
      assert.ok(hzl.designReferenceQuestions.holdsVersion('third', 'D-003', 9));
      failing(1, () => hzl.moveTaskToProject('p', parent, 'other'));
      compare();
      hzl.moveTaskToProject('p', parent, 'other');
      compare();
    });
    await check('after a re-parent that is taken back', () => {
      const parent = make('Second parent', 'D-002', 3);
      const { id } = hzl.createTask('p', { title: 'Inherits', parentId: parent });
      failing(1, () => hzl.setTaskParent('p', id, null));
      compare();
      const own = hzl.setTaskParent('p', id, null);
      compare();
      hzl.updateTask('p', own.id, { design: null });
      hzl.updateTask('p', parent, { design: null });
      compare();
    });
    await check('after a creation that is undone', () => {
      const notADirectory = path.join(root, 'file');
      fs.writeFileSync(notADirectory, '');
      assert.throws(() => hzl.createTaskWithPolicy('p', { title: 'Undone', design: { topic: 'D-003', version: 7 } },
        { origin: 'tasks-api', policyLedgerOptions: { dir: notADirectory } }));
      assert.ok(!hzl.listTasks('p').some(t => t.title === 'Undone'));
      compare();
      assert.equal(hzl.designReferenceQuestions.highestVersion('p', 'D-003'), 0);
    });
    await check('after deleting, and after the trash was emptied', () => {
      const [deleted, thrown] = [make('Deleted', 'D-002', 6), make('Thrown', 'D-003', 8)];
      hzl.deleteTask('p', deleted);
      hzl.updateTask('p', thrown, { trashedAt: new Date().toISOString() });
      compare();
      assert.ok(hzl.designReferenceQuestions.holdsVersion('p', 'D-003', 8), 'the trash counts');
      hzl.emptyTrash('p');
      compare();
      assert.ok(!hzl.designReferenceQuestions.holdsVersion('p', 'D-003', 8));
    });
    await check('and after the cache was built again', async () => {
      await hzl.rebuildCache();
      compare();
      assert.equal(hzl.getTask('p', kept).design.version, 2);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  await units();
  await reading();
  await requests();
  await family();
  await outages();
  await restarts();
  await duplicates();
  await indexed();
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
