'use strict';

/**
 * T-543-3: when a design topic gets a new version, which number it gets, and
 * that reading goes on without the versions. Uses the endpoints with a database
 * of their own, so that the references of tasks (T-543-4) can be put in place.
 *
 * Run: node test-design-versions.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('libsql');
const { stateOf } = require('./design-files.js');
const { NO_TASK_REFERENCES, createDesignVersions } = require('./design-versions.js');
const { withDesignApp } = require('./test-support/design-app.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}
const has = (warnings, pattern) => warnings.some(warning => pattern.test(warning));
const get = async (app, url) => {
  const answer = await app.api('GET', url);
  assert.equal(answer.status, 200, `${url}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const versionOf = async (app, id = 'D-001') => (await get(app, `/${id}`)).version;

async function editing() {
  console.log('# 1. editing the file');
  await withDesignApp(async app => {
    app.write('D-001-a.md', '# A\n\nOne.\n');
    await check('the first read gives version 1, list and topic agree', async () => {
      const topic = await get(app, '/D-001');
      const [listed] = (await get(app, '')).topics;
      assert.equal(topic.version, 1);
      assert.ok(Math.abs(Date.now() - Date.parse(topic.versionAt)) < 60000);
      assert.deepEqual([listed.version, listed.versionAt], [topic.version, topic.versionAt]);
    });
    await check('one edit gives one version, however many requests find it at once', async () => {
      for (let round = 2; round <= 6; round++) {
        app.write('D-001-a.md', `# A\n\nRound ${round}.\n`);
        const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => get(app, i % 3 ? '/D-001' : '')));
        assert.deepEqual([...new Set(answers.map(a => (a.topics?.[0] || a).version))], [round]);
        assert.equal(app.stored('D-001').length, round);
        app.age(3);
      }
      assert.deepEqual(app.stored('D-001').map(v => v.text.match(/(One|Round \d)/)[0]), ['One', 'Round 2', 'Round 3', 'Round 4', 'Round 5', 'Round 6']);
    });
    await check('reading again without an edit gives nothing', async () => {
      for (let i = 0; i < 5; i++) assert.equal(await versionOf(app), 6);
      assert.equal(app.stored('D-001').length, 6);
    });
    await check('a change of white space alone is no version, and the stored text follows it', async () => {
      const text = '\uFEFF# A\r\n\r\n\r\n  Round   6.\r\n';
      app.write('D-001-a.md', text);
      assert.equal(await versionOf(app), 6);
      assert.equal(app.stored('D-001')[5].text, text);
      app.write('D-001-a.md', '# A\n\nRou nd 6.\n');
      assert.equal(await versionOf(app), 7, 'a space inside a word changes the text');
    });
    await check('a file that is no text is compared byte by byte', async () => {
      app.write('D-002-b.md', Buffer.from([0x23, 0x20, 0xff, 0x00, 0x41]));
      assert.equal(await versionOf(app, 'D-002'), 1);
      app.write('D-002-b.md', Buffer.from([0x23, 0x20, 0xfe, 0x00, 0x42]));
      assert.equal(await versionOf(app, 'D-002'), 2);
      const { bytes } = app.versions.get('p', 'D-002', 1);
      assert.deepEqual([...bytes], [0x23, 0x20, 0xff, 0x00, 0x41]);
    });
  });

  await withDesignApp(async app => {
    await check('edits within two minutes are one version, a later one is the next', async () => {
      app.write('D-001-a.md', 'found\n');
      assert.equal(await versionOf(app), 1);
      for (const text of ['first', 'second', 'third']) {
        app.write('D-001-a.md', `${text}\n`);
        assert.equal(await versionOf(app), 2, text);
      }
      app.age(1.9);
      app.write('D-001-a.md', 'still\n');
      assert.equal(await versionOf(app), 2);
      app.age(0.2);
      app.write('D-001-a.md', 'later\n');
      assert.equal(await versionOf(app), 3);
      assert.deepEqual(app.stored('D-001').map(v => v.text), ['found\n', 'still\n', 'later\n']);
    });
    await check('an edit never takes the place of a text that was written through the API', async () => {
      const { revision } = await get(app, '/D-001');
      const saved = await app.api('PUT', '/D-001', { content: 'api\n', expectedRevision: revision });
      assert.equal(saved.body.version, 4);
      app.write('D-001-a.md', 'edit\n');
      assert.equal(await versionOf(app), 5);
      assert.deepEqual(app.stored('D-001').slice(2).map(v => v.text), ['later\n', 'api\n', 'edit\n']);
    });
  });
}

async function numbers() {
  console.log('# 2. what tasks refer to');
  const held = new Set();
  const refers = { topicIds: [], highest: 0 };
  const taskReferences = {
    topicIds: project => (assert.equal(project, 'p'), refers.topicIds),
    highestVersion: (project, topicId) => (assert.equal(project, 'p'), topicId === 'D-001' ? refers.highest : 0),
    holdsVersion: (project, topicId, version) => (assert.equal(project, 'p'), held.has(`${topicId}@${version}`)),
  };
  await check('the place where T-543-4 connects has these three questions', () => {
    assert.deepEqual(Object.keys(NO_TASK_REFERENCES), Object.keys(taskReferences));
    assert.deepEqual([NO_TASK_REFERENCES.topicIds('p'), NO_TASK_REFERENCES.highestVersion('p', 'D-001'), NO_TASK_REFERENCES.holdsVersion('p', 'D-001', 1)], [[], 0, false]);
  });
  await withDesignApp(async app => {
    await check('a version a task or check holds on to is not changed by the next edit', async () => {
      app.write('D-001-a.md', 'found\n');
      await versionOf(app);
      app.write('D-001-a.md', 'held\n');
      assert.equal(await versionOf(app), 2);
      held.add('D-001@2');
      app.write('D-001-a.md', 'next\n');
      assert.equal(await versionOf(app), 3);
      app.write('D-001-a.md', 'next, not held\n');
      assert.equal(await versionOf(app), 3);
      assert.deepEqual(app.stored('D-001').map(v => v.text), ['found\n', 'held\n', 'next, not held\n']);
    });
    await check('without the table reading goes on, and numbers start above the highest a task refers to', async () => {
      refers.highest = 7;
      app.db.exec('DROP TABLE design_versions');
      const topic = await get(app, '/D-001');
      assert.deepEqual([topic.version, topic.content, topic.warnings.filter(w => /version/.test(w))], [8, 'next, not held\n', []]);
      assert.equal((await app.api('GET', '/D-001?version=2')).status, 404);
    });
    await check('a new topic takes a number above files, versions and references', async () => {
      const create = async () => (await app.api('POST', '', { title: 'New' })).body.id;
      app.write('D-0005-spelled.md', '# Five\n');
      fs.mkdirSync(path.join(app.topicsDir, 'D-006-directory.md'));
      assert.equal(await create(), 'D-007');
      refers.topicIds = ['D-002', 'D-011', 'not a topic'];
      assert.equal(await create(), 'D-012');
      fs.rmSync(path.join(app.topicsDir, 'D-012-new.md'));
      refers.topicIds = [];
      assert.equal(await create(), 'D-013', 'a deleted topic keeps its number');
      app.write('D-99999999999999999999-far.md', '# Far\n');
      assert.equal(await create(), 'D-100000000000000000000');
    });
  }, { taskReferences });
}

async function outages() {
  console.log('# 3. when the versions cannot be reached');
  await withDesignApp(async app => {
    app.write('D-001-a.md', 'one\n');
    for (let n = 2; n <= 20; n++) app.write(`D-${String(n).padStart(3, '0')}-x.md`, `# ${n}\n`);
    await get(app, '');
    const revision = (await get(app, '/D-001')).revision;
    const other = new Database(app.dbPath);
    const locked = async fn => {
      other.exec('BEGIN IMMEDIATE');
      try { await fn(); } finally { other.exec('ROLLBACK'); }
    };
    await check('a locked database: known texts keep their version, new ones are read with a notice, quickly', async () => {
      for (let n = 2; n <= 20; n++) app.write(`D-${String(n).padStart(3, '0')}-x.md`, `# ${n} changed\n`);
      await locked(async () => {
        const from = performance.now();
        const { topics } = await get(app, '');
        const took = performance.now() - from;
        assert.equal(topics.length, 20);
        assert.deepEqual([topics[0].version, topics[0].warnings.filter(w => /stored versions/.test(w))], [1, []]);
        for (const topic of topics.slice(1)) {
          assert.deepEqual([topic.title, topic.version, topic.versionAt], [`${Number(topic.id.slice(2))} changed`, null, null]);
          assert.ok(has(topic.warnings, /version of this topic is not known/));
        }
        assert.ok(took < 1500, `${Math.round(took)} ms`);
      });
    });
    await check('and nothing is written: 503, the file as it was', async () => {
      await locked(async () => {
        for (const [method, url, body] of [['PUT', '/D-001', { content: 'two\n', expectedRevision: revision }], ['POST', '', { title: 'X' }]]) {
          const answer = await app.api(method, url, body);
          assert.deepEqual([answer.status, answer.body.code], [503, 'VERSIONS_UNAVAILABLE'], method);
        }
      });
      assert.equal(fs.readFileSync(path.join(app.topicsDir, 'D-001-a.md'), 'utf8'), 'one\n');
      assert.equal(fs.readdirSync(app.topicsDir).length, 20);
    });
    await check('once it is free again, the next read records what was missed', async () => {
      await new Promise(resolve => setTimeout(resolve, 2100));
      assert.ok((await get(app, '')).topics.slice(1).every(t => t.version === 2 && !has(t.warnings, /version of this topic/)));
      assert.equal(app.sql('PRAGMA busy_timeout')[0].timeout, 5000, 'the patience of the other tables is restored');
    });
    await check('two servers on one database record an edit once', async () => {
      const second = createDesignVersions({ getDb: () => other });
      const state = stateOf(Buffer.from('from both\n'));
      app.age(3);
      assert.equal(app.versions.observe('p', 'D-001', state).version, 2);
      assert.equal(second.observe('p', 'D-001', state).version, 2);
    });
    other.close();
    await check('a table that cannot be used', async () => {
      app.db.exec('DROP TABLE design_versions');
      app.db.exec('CREATE TABLE design_versions (something TEXT)');
      const topic = await get(app, '/D-001');
      assert.deepEqual([topic.content, topic.version], ['one\n', null]);
      assert.ok(has(topic.warnings, /version of this topic is not known/));
      assert.equal((await get(app, '')).topics.length, 20);
      for (const url of ['/D-001?version=1', '/D-001/changes?from=1']) assert.equal((await app.api('GET', url)).status, 503, url);
      assert.equal((await app.api('GET', '/D-999')).status, 404);
    });
  });
}

async function gone() {
  console.log('# 4. renamed and deleted files');
  await withDesignApp(async app => {
    app.write('D-001-old-name.md', '# Old\n\n## Parts\n\n### Tool\n');
    await versionOf(app);
    fs.renameSync(path.join(app.topicsDir, 'D-001-old-name.md'), path.join(app.topicsDir, 'D-001-new-name.md'));
    await check('a renamed file keeps its versions', async () => {
      const topic = await get(app, '/D-001');
      assert.deepEqual([topic.version, topic.file], [1, 'design/D-001-new-name.md']);
      app.write('D-001-new-name.md', '# New\n');
      assert.equal(await versionOf(app), 2);
      const old = await get(app, '/D-1?version=1');
      assert.deepEqual([old.id, old.title, old.version, old.currentVersion, old.elements[0].id], ['D-001', 'Old', 1, 2, 'tool']);
      assert.equal(old.content, '# Old\n\n## Parts\n\n### Tool\n');
    });
    await check('a deleted one too, and the answer says so', async () => {
      fs.rmSync(path.join(app.topicsDir, 'D-001-new-name.md'));
      const answer = await app.api('GET', '/D-001');
      assert.deepEqual([answer.status, answer.body.code, answer.body.version], [404, 'TOPIC_NOT_FOUND', 2]);
      const old = await get(app, '/D-001?version=2');
      assert.deepEqual([old.title, old.file, old.currentVersion], ['New', null, 2]);
      assert.ok(has(old.warnings, /file of D-001 is gone/));
      assert.equal((await get(app, '/D-001/changes?from=1')).to, 2);
      assert.deepEqual((await get(app, '')).topics, []);
    });
    await check('a new file with the number goes on counting', async () => {
      app.age(3);
      app.write('D-001-back.md', '# Back\n');
      assert.equal(await versionOf(app), 3);
    });
    await check('versions that do not exist, and numbers that are none', async () => {
      const missing = await app.api('GET', '/D-001?version=9');
      assert.deepEqual([missing.status, missing.body.code, missing.body.version], [404, 'VERSION_NOT_FOUND', 3]);
      for (const query of ['version=0', 'version=-1', 'version=1.5', 'version=x', 'version=', 'version=1&version=2', 'version=1e3', `version=${'9'.repeat(30)}`]) {
        const answer = await app.api('GET', `/D-001?${query}`);
        assert.deepEqual([answer.status, answer.body.code], [400, 'VERSION_INVALID'], query);
      }
      for (const url of ['/D-001/changes', '/D-001/changes?from=x', '/D-001/changes?from=1&to=0']) assert.equal((await app.api('GET', url)).status, 400, url);
      assert.equal((await app.api('GET', '/D-001/changes?from=1&to=9')).body.code, 'VERSION_NOT_FOUND');
      assert.equal((await app.api('GET', '/D-404/changes?from=1')).body.code, 'TOPIC_NOT_FOUND');
    });
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  await editing();
  await numbers();
  await outages();
  await gone();
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
