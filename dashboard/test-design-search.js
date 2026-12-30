'use strict';

/**
 * T-543-11: design topics in GET /api/search, and the stamp in the dashboard
 * snapshot that says they changed. Part one looks at the search alone, to see
 * which files it reads; part two asks a whole dashboard.
 *
 * Run: node test-design-search.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withDesignApp } = require('./test-support/design-app.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { png } = require('./test-support/images.js');

process.exitCode = 1; // until the end is reached

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.message}`); }
}

const LOANS = `# Loans

Volunteers see at any *time* which [tool](x.md) is out.

## Why

Paper cards get lost.

## Parts

### Loan period

### Rückmeldung

## Open questions

### Who may extend a loan?
`;

/** Asks until all topics were read. A search that never gets there fails. */
async function complete(ask, isPending) {
  const end = Date.now() + 60000;
  for (;;) {
    const answer = await ask();
    if (!isPending(answer)) return answer;
    assert.ok(Date.now() < end, 'topics are still missing after a minute');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// The search waits for all topics here, so that no result depends on the load.
const PATIENT = { settleMs: 0, search: { waitMs: 60000 } };

async function alone() {
  console.log('# The search alone');
  const looked = [];
  await withDesignApp(async ({ search, write, sql, topicsDir }) => {
    const find = async (q, options) => (await search(q, { projects: ['p'], ...options })).topics;
    write('D-001-members.md', '# Members\n\nEverybody has a card.\n');
    write('D-002-loans.md', LOANS);

    await check('a topic is found by title, by goal and by the heading of an element, which is named', async () => {
      const [byTitle, ...none] = await find('loans');
      assert.deepEqual(byTitle, { project: 'p', id: 'D-002', title: 'Loans', goal: 'Volunteers see at any time which tool is out.', element: null, exact: false });
      assert.equal(none.length, 0);
      assert.deepEqual((await find('everybody')).map(topic => [topic.id, topic.element]), [['D-001', null]]);
      assert.deepEqual((await find('extend'))[0].element, { id: 'who-may-extend-a-loan', title: 'Who may extend a loan?' });
      assert.deepEqual((await find('rückmeldung'))[0].element, { id: 'rückmeldung', title: 'Rückmeldung' });
    });
    await check('words may be spread over title, goal and elements, and all of them have to be there', async () => {
      assert.deepEqual((await find('loans period')).map(topic => topic.element?.id), ['loan-period']);
      assert.deepEqual(await find('loans submarine'), []);
    });
    await check('a typing mistake is forgiven and the number is found, as with tasks', async () => {
      assert.equal((await find('volunters'))[0].id, 'D-002');
      for (const written of ['D-002', 'd-2']) assert.deepEqual((await find(written)).map(topic => [topic.id, topic.exact]), [['D-002', true]]);
    });
    await check('filters: the project counts, those that only tasks have find no topic', async () => {
      assert.equal((await find('project:P loans')).length, 1);
      assert.equal((await find('project:other loans')).length, 0);
      assert.equal((await find('loans', { project: 'other' })).length, 0);
      for (const filter of ['status:open', 'agent:x', 'is:blocked', 'has:spec']) assert.deepEqual(await find(`${filter} loans`), [], filter);
      assert.deepEqual(await find('project:p'), []);
    });
    await check('only a changed file is read again, not every file with every key', async () => {
      await find('loans');
      looked.length = 0;
      for (const typed of ['l', 'lo', 'loa', 'loan']) await find(typed);
      assert.deepEqual(looked, []);
      write('D-001-members.md', '# Members\n\nEverybody has a badge.\n');
      assert.equal((await find('badge'))[0].id, 'D-001');
      assert.deepEqual([...new Set(looked)], ['design/D-001-members.md']);
      looked.length = 0;
      write('D-003-new.md', '# Workshops\n');
      assert.equal((await find('workshops'))[0].id, 'D-003');
      fs.rmSync(path.join(topicsDir, 'D-003-new.md'));
      assert.deepEqual(await find('workshops'), []);
      assert.deepEqual([...new Set(looked)], ['design/D-003-new.md']);
    });
    await check('searching records no version', () => {
      const tables = sql("SELECT name FROM sqlite_master WHERE name = 'design_versions'");
      assert.equal(tables.length ? sql('SELECT count(*) AS n FROM design_versions')[0].n : 0, 0);
    });
    await check('text of a topic arrives as one harmless line', async () => {
      write('D-004-odd.md', '# Odd \u202Egnp.exe <b>x</b>\n\nA goal\nin two [lines](javascript:alert(1)) \u2066hidden\u2069.\n\n## Parts\n\n### Oddity \u202Etxt\n');
      const [odd] = await find('odd');
      assert.equal(odd.title, 'Odd gnp.exe <b>x</b>');
      assert.doesNotMatch(odd.goal, /javascript|[\n\u2066\u2069]/);
      assert.equal((await find('oddity'))[0].element.title, 'Oddity txt');
    });
    await check('a file that cannot be interpreted is found by its name', async () => {
      write('D-005-warehouse.md', `# Other\n\n${'x '.repeat(300 * 1024)}`);
      assert.deepEqual((await find('warehouse')).map(topic => [topic.id, topic.title]), [['D-005', 'warehouse']]);
    });
  }, { limits: PATIENT, onResolve: file => looked.push(file) });

  const read = [];
  await withDesignApp(async ({ search, write }) => {
    await check('a file changed behind a run that has passed it is found by the searches that come then, which share one run', async () => {
      for (let i = 100; i < 160; i++) write(`D-${i}-t.md`, `# Topic ${i}\n`);
      const first = search('topic', { projects: ['p'] });
      const end = Date.now() + 60000;
      while (!read.some(file => file.includes('D-101')) && Date.now() < end) await new Promise(resolve => setImmediate(resolve));
      assert.ok(read.length < 60, 'the first run is still on its way');
      read.length = 0;
      write('D-100-t.md', '# Gooseberry\n');
      const later = await Promise.all(['gooseberry', 'gooseberry', 'gooseberry'].map(text => search(text, { projects: ['p'] })));
      assert.deepEqual(later.map(({ topics }) => topics[0]?.id), ['D-100', 'D-100', 'D-100']);
      assert.equal(read.filter(file => file.includes('D-100')).length, 1);
      await first;
    });
  }, { limits: PATIENT, onResolve: file => read.push(file) });

  await withDesignApp(async ({ search, write }) => {
    await check('a search does not wait for many new topics: it says that some are missing, and has them later', async () => {
      for (let i = 100; i < 160; i++) write(`D-${i}-t.md`, `# Topic ${i}\n`);
      const first = await search('topic', { projects: ['p'] });
      assert.equal(first.pending, true);
      const last = await complete(() => search('topic 159', { projects: ['p'] }), ({ pending }) => pending);
      assert.equal(last.topics[0].id, 'D-159');
    });
  }, { limits: { settleMs: 0, search: { waitMs: 0 } } });
}

async function whole({ api, projectsDir }) {
  console.log('# The dashboard');
  const files = {};
  for (const name of ['library', 'garden', 'attic']) {
    assert.equal((await api('POST', '/projects', { name })).status, 201);
    files[name] = path.join(projectsDir, name, 'design');
    fs.mkdirSync(files[name], { recursive: true });
  }
  const find = query => complete(async () => (await api('GET', `/search?${query}`)).body, ({ topicsPending }) => topicsPending);
  await api('POST', '/projects/library/tasks', { title: 'Loans in the app' });
  await api('POST', '/projects/library/canvas/notes', { text: 'loans, loosely', color: 'blue' });
  const before = await find('q=loans');
  fs.writeFileSync(path.join(files.library, 'D-002-loans.md'), LOANS);
  fs.writeFileSync(path.join(files.garden, 'D-001-loans.md'), '# Loans of seeds\n');
  fs.writeFileSync(path.join(files.attic, 'D-001-loans.md'), '# Loans of boxes\n');

  await check('GET /api/search has topics of every project beside what it had before', async () => {
    const { topics, ...rest } = await find('q=loans');
    const { topics: none, ...had } = before;
    assert.deepEqual(none, []);
    assert.deepEqual(rest, had);
    assert.equal(rest.tasks.length + rest.notes.length, 2);
    assert.deepEqual(topics.map(topic => `${topic.project} ${topic.id}`).sort(), ['attic D-001', 'garden D-001', 'library D-002']);
    assert.deepEqual((await find('q=loans&project=garden')).topics.map(topic => topic.project), ['garden']);
    assert.deepEqual((await find('q=status:backlog')).topics, []);
  });
  await check('topics of an archived or deleted project are not found', async () => {
    assert.equal((await api('PUT', '/projects/attic', { archived: true })).status, 200);
    assert.deepEqual((await find('q=boxes')).topics, []);
  });

  console.log('# The stamp in the snapshot');
  const stamp = async (project = 'library') => (await api('GET', `/dashboard/snapshot/v1?project=${project}`)).body.designStamp;
  // Runs `change` and says whether the stamp is another one afterwards.
  const moves = async (change) => {
    const from = await stamp();
    await change();
    return (await stamp()) !== from;
  };
  const topic = path.join(files.library, 'D-002-loans.md');
  await check('it is null without topics and stays the same while nothing changes', async () => {
    fs.rmSync(path.join(files.garden, 'D-001-loans.md'));
    assert.equal(await stamp('garden'), null);
    assert.match(await stamp(), /^[\w-]{16}$/);
    assert.equal(await moves(() => {}), false);
  });
  await check('reading topics does not change it: a view that reads never causes the next reading', async () => {
    fs.appendFileSync(topic, '\nNobody read this yet.\n');
    assert.equal(await moves(async () => {
      assert.equal((await api('GET', '/projects/library/design')).status, 200);
      assert.equal((await api('GET', '/projects/library/design/D-002')).status, 200);
      await find('q=loans');
    }), false);
  });
  await check('a file changed, added, renamed or removed outside FlowBoard changes it, also one of the same size and time', async () => {
    assert.equal(await moves(() => fs.appendFileSync(topic, '\nMore.\n')), true);
    assert.equal(await moves(() => {
      const { atime, mtime } = fs.statSync(topic);
      fs.writeFileSync(topic, fs.readFileSync(topic, 'utf8').replace('More.', 'Less.'));
      fs.utimesSync(topic, atime, mtime);
    }), true);
    const added = path.join(files.library, 'D-003-x.md');
    assert.equal(await moves(() => fs.writeFileSync(added, '# X\n')), true);
    assert.equal(await moves(() => fs.renameSync(added, path.join(files.library, 'D-003-y.md'))), true);
    assert.equal(await moves(() => fs.rmSync(path.join(files.library, 'D-003-y.md'))), true);
  });
  await check('a replaced image and a file that a topic can refer to change it, the text of other files does not', async () => {
    const image = path.join(files.library, 'assets/D-002/a.png');
    fs.mkdirSync(path.dirname(image), { recursive: true });
    assert.equal(await moves(() => fs.writeFileSync(image, png({ width: 10, height: 10 }))), true);
    assert.equal(await moves(() => fs.writeFileSync(image, png({ width: 20, height: 10 }))), true);
    const other = path.join(files.library, 'notes.md');
    assert.equal(await moves(() => fs.writeFileSync(other, 'a')), true);
    assert.equal(await moves(() => fs.writeFileSync(other, 'b')), false);
  });
  await check('what tasks say about a topic changes it, other work on tasks does not', async () => {
    let id;
    assert.equal(await moves(async () => { id = (await api('POST', '/projects/library/tasks', { title: 'Work', design: { topic: 'D-002' } })).body.task.id; }), true);
    assert.equal(await moves(() => api('PUT', `/projects/library/tasks/${id}`, { title: 'Other words' })), false);
    const claimed = await api('POST', `/projects/library/tasks/${id}/claim`, { agent: 'tester' });
    assert.equal(await moves(async () => {
      const done = await api('POST', `/projects/library/tasks/${id}/complete`, { agent: 'tester', design: { result: 'matches', scope: 'topic', version: claimed.body.task.design.version, note: 'Compared.' } });
      assert.equal(done.status, 200);
    }), true);
    assert.equal(await moves(() => api('PUT', `/projects/library/tasks/${id}`, { title: 'Read before it is approved' })), true, 'an approval of the topic names it (T-576)');
  });
}

(async () => {
  await alone();
  await withIsolatedDashboard(whole, { prefix: 'flowboard-design-search-' });
  console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
