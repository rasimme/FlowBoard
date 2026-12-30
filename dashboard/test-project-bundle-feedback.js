'use strict';

/**
 * T-543-7 beside T-543-8: results on design topics stay with the installation they
 * were made in. Over the API of a real dashboard: tasks are completed, exported,
 * imported under another name and looked at again after a real restart, which is
 * when FlowBoard asks about deviations that have no question.
 *
 * Run: node test-project-bundle-feedback.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

process.exitCode = 1; // until the end is reached

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack.slice(0, 2000)}`); }
}

const TOPIC = 'D-001';
const text = more => `# Loans\n\nWho has what.\n\n## Behavior\n\n${more}\n`;
const TARGETS = ['with-history', 'without-history'];

/** Requests to one dashboard, by project. */
function client({ api, base, projectsDir, dbPath }) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const act = (project, id, action, body = {}) => ok('POST', `/projects/${project}/tasks/${id}/${action}`, { agent: 'worker', ...body });
  return {
    ok, act,
    file: project => path.join(projectsDir, project, 'design', 'D-001-loans.md'),
    topic: project => ok('GET', `/projects/${project}/design/${TOPIC}`),
    listed: async project => (await ok('GET', `/projects/${project}/design`)).topics[0],
    tasks: async project => (await ok('GET', `/projects/${project}/tasks`)).tasks,
    questions: async project => (await ok('GET', `/projects/${project}/questions?limit=100`)).questions,
    comments: async (project, id) => (await ok('GET', `/projects/${project}/tasks/${id}/comments`)).comments,
    checkpoints: async (project, id) => (await ok('GET', `/projects/${project}/tasks/${id}/checkpoints`)).checkpoints,
    complete: (project, id, design) => act(project, id, 'complete', { design }),
    async start(title) {
      const { task } = await ok('POST', '/projects/source/tasks', { title, status: 'open', design: { topic: TOPIC } });
      await act('source', task.id, 'claim');
      return task.id;
    },
    send: async (url, bundle) => {
      const response = await fetch(`${base}/api/projects/import${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json' }, body: JSON.stringify(bundle),
      });
      const body = await response.json();
      assert.ok(response.status < 300, `${url}: ${response.status} ${JSON.stringify(body).slice(0, 800)}`);
      return body;
    },
    sql: statement => { const db = new Database(dbPath); try { db.exec(statement); } finally { db.close(); } },
  };
}

const visible = ({ message, author, kind }) => ({ message, author, kind });

async function run(state) {
  const ids = {};
  const expected = {};

  console.log('# 1. export and import');
  await withIsolatedDashboard(async server => {
    const app = client(server);
    const { ok, act, start, complete } = app;
    await ok('POST', '/projects', { name: 'source' });
    await ok('POST', '/projects/source/design', { title: 'Loans', content: text('One.') });
    const note = name => `NOTE-OF-A-RESULT ${name}`;

    ids.matches = await start('Matches');
    await act('source', ids.matches, 'checkpoint', { message: 'A checkpoint' });
    await act('source', ids.matches, 'comment', { message: 'An ordinary comment' });
    await act('source', ids.matches, 'comment', { message: 'Which color?', kind: 'question' });
    const { comment: size } = await act('source', ids.matches, 'comment', { message: 'Which size?', kind: 'question' });
    await act('source', ids.matches, 'comment', { agent: undefined, author: 'human', message: 'Large.', kind: 'answer', questionId: size.id });
    await complete('source', ids.matches, { result: 'matches', version: 1, note: note('matches') });

    ids.open = await start('Deviates, twice, still open');
    await complete('source', ids.open, { result: 'deviates', version: 1, note: note('first') });
    await act('source', ids.open, 'reject', { actor: 'human', reason: 'Look again.' });
    await act('source', ids.open, 'claim');
    await complete('source', ids.open, { result: 'deviates', version: 1, note: note('second') });

    ids.answered = await start('Deviates, answered');
    const { question } = await complete('source', ids.answered, { result: 'deviates', version: 1, note: note('answered') });
    await ok('POST', `/projects/source/design/${TOPIC}/answers`, { kind: 'reopen', target: question.id, text: 'As in the design.' });
    await act('source', ids.answered, 'claim');
    await complete('source', ids.answered, { result: 'unchecked', version: 1 });

    ids.unchecked = await start('Unchecked');
    await complete('source', ids.unchecked, { result: 'unchecked', version: 1, note: note('unchecked') });

    ids.whole = await start('Check of the whole topic');
    await complete('source', ids.whole, { result: 'matches', version: 1, scope: 'topic', note: note('whole') });

    // Nobody was asked about this one. The next start does, where it was made.
    ids.unasked = await start('Deviates, not asked');
    app.sql("CREATE TRIGGER refuse BEFORE INSERT ON events WHEN json_extract(NEW.data, '$.kind') = 'question' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    await complete('source', ids.unasked, { result: 'deviates', version: 1, note: note('unasked') });
    app.sql('DROP TRIGGER refuse');

    // The last task was finished after the check of the whole topic (T-576).
    const { state: how, lastCheck } = await app.topic('source');
    assert.deepEqual([how, lastCheck.task, lastCheck.result], ['built', ids.whole, 'matches']);
    assert.deepEqual((await app.questions('source')).map(q => q.taskId).sort(), [ids.matches, ids.open].sort());

    const bundles = {
      'with-history': await ok('GET', '/projects/source/export?includeHistory=true'),
      'without-history': await ok('GET', '/projects/source/export'),
    };
    await check('neither results nor their notes are in the bundle, and it says so', () => {
      for (const [name, bundle] of Object.entries(bundles)) {
        const all = JSON.stringify(bundle);
        for (const trace of ['designCheck', 'NOTE-OF-A-RESULT', 'The agent reports', 'Outdated: the task']) assert.ok(!all.includes(trace), `${trace}, ${name}`);
        assert.ok(bundle.manifest.redactions.includes('design-check-results'), name);
        assert.deepEqual(bundle.tasks.map(t => t.design?.topic), Object.keys(ids).map(() => TOPIC), 'the references are');
      }
      assert.equal(bundles['without-history'].history, undefined);
    });
    await check('the preview says that results of checks stay behind', async () => {
      for (const name of TARGETS) {
        const { canImport, design } = await app.send(`/preview?targetName=${name}`, bundles[name]);
        assert.ok(canImport);
        assert.ok(design.notIncluded.includes('check-results'), name);
      }
    });
    for (const name of TARGETS) await app.send(`?targetName=${name}`, bundles[name]);
    await check('the rest of the history is complete, and the answer of a person is an ordinary comment', async () => {
      for (const id of Object.values(ids)) {
        const before = await app.comments('source', id);
        const results = new Set(before.filter(c => c.design && c.kind !== 'answer').map(c => c.id));
        const rest = before.filter(c => !results.has(c.id) && !(c.author === 'system' && results.has(c.questionId)));
        expected[id] = rest.map(c => visible(results.has(c.questionId) ? { ...c, kind: 'comment' } : c));
        assert.deepEqual((await app.comments('with-history', id)).map(visible), expected[id], id);
        assert.deepEqual((await app.checkpoints('with-history', id)).map(c => c.message), (await app.checkpoints('source', id)).map(c => c.message), id);
        assert.deepEqual(await app.comments('without-history', id), []);
      }
      const [answer, ...more] = expected[ids.answered];
      assert.deepEqual([answer.author, answer.kind, more], ['human', 'comment', []]);
      assert.match(answer.message, /^The design stays as it is .*\n\nReason: As in the design\.$/);
      assert.deepEqual(expected[ids.matches].map(c => c.kind), ['comment', 'question', 'question', 'answer']);
      assert.match(expected[ids.open][0].message, /Look again/);
    });
    await check('the comment that only says the topic has a newer version stays behind too', async () => {
      await ok('POST', '/projects', { name: 'newer' });
      await ok('POST', '/projects/newer/design', { title: 'Loans', content: text('One.') });
      const { task } = await ok('POST', '/projects/newer/tasks', { title: 'Behind', status: 'open', design: { topic: TOPIC } });
      await act('newer', task.id, 'claim');
      await ok('PUT', `/projects/newer/design/${TOPIC}`, { content: text('Two.'), expectedRevision: (await app.topic('newer')).revision });
      await act('newer', task.id, 'comment', { message: 'An ordinary comment' });
      await complete('newer', task.id, { result: 'unchecked', version: 1 });
      const [, said] = await app.comments('newer', task.id);
      assert.ok(said?.design && /has changed: this result is about version 1, the current one is version 2/.test(said.message), JSON.stringify(said));
      const bundle = await ok('GET', '/projects/newer/export?includeHistory=true');
      assert.ok(!JSON.stringify(bundle).includes('has changed'));
      await app.send('?targetName=newer-copy', bundle);
      assert.deepEqual((await app.comments('newer-copy', task.id)).map(c => c.message), ['An ordinary comment']);
    });
    fs.cpSync(server.tempRoot, state, { recursive: true });
  }, { prefix: 'flowboard-bundle-feedback-' });

  console.log('# 2. after a restart');
  await withIsolatedDashboard(async server => {
    const app = client(server);
    const { act, complete, ok } = app;
    const imported = async () => {
      for (const name of TARGETS) {
        const [topic, entry] = [await app.topic(name), await app.listed(name)];
        assert.deepEqual([topic.state, topic.lastCheck, entry.state, entry.lastCheck], ['built', null, 'built', null], name);
        assert.deepEqual((await app.tasks(name)).map(t => [t.design.version, t.designCheck.result, t.designCheck.at]), Object.keys(ids).map(() => [1, 'unchecked', null]), name);
      }
      assert.deepEqual((await app.questions('with-history')).map(q => [q.taskId, q.message, q.design]), [[ids.matches, 'Which color?', undefined]]);
      assert.deepEqual(await app.questions('without-history'), []);
    };
    await check('the start asks where the deviation was reported, and not in the imported projects', async () => {
      const asked = async () => (await app.questions('source')).filter(q => q.taskId === ids.unasked);
      for (let i = 0; i < 100 && !(await asked()).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal((await asked()).length, 1, 'or this would prove nothing');
      await new Promise(resolve => setTimeout(resolve, 300));
      await imported();
      for (const id of Object.values(ids)) assert.deepEqual((await app.comments('with-history', id)).map(visible), expected[id], id);
      assert.equal((await app.topic('source')).lastCheck.task, ids.whole, 'the source keeps its check');
    });
    await check('a new deviation in an imported project is one question', async () => {
      for (const name of TARGETS) {
        await act(name, ids.open, 'reject', { actor: 'human', reason: 'x' });
        await act(name, ids.open, 'claim');
        const { question, warnings } = await complete(name, ids.open, { result: 'deviates', version: 1, note: 'New.' });
        assert.deepEqual(warnings, []);
        assert.deepEqual((await app.questions(name)).filter(q => q.design).map(q => [q.id, q.taskId, q.design.project]), [[question.id, ids.open, name]]);
      }
    });
    await check('a check of an imported version counts, and edits of the file do not replace that version', async () => {
      const name = 'with-history';
      const { task } = await ok('POST', `/projects/${name}/tasks`, { title: 'Check', status: 'open', design: { topic: TOPIC } });
      await act(name, task.id, 'claim');
      await complete(name, task.id, { result: 'matches', version: 1, scope: 'topic', note: 'x' });
      assert.deepEqual([(await app.topic(name)).state, (await app.topic(name)).lastCheck.task], ['checked', task.id]);
      for (const more of ['Two.', 'Two again.']) {
        fs.writeFileSync(app.file(name), text(more));
        const topic = await app.topic(name);
        assert.deepEqual([topic.version, topic.state, topic.lastCheck.version], [2, 'changed', 1]);
      }
      assert.equal((await ok('GET', `/projects/${name}/design/${TOPIC}?version=1`)).content, text('One.'));
      // The text of the checked version once more, as after a crash.
      await ok('PUT', `/projects/${name}/design/${TOPIC}`, { content: text('One.'), expectedRevision: (await app.topic(name)).revision });
      assert.deepEqual([(await app.topic(name)).version, (await app.topic(name)).state], [3, 'checked']);
      assert.equal((await app.topic('without-history')).state, 'built');
    });
  }, { prefix: 'flowboard-bundle-feedback-', prepare: paths => fs.cpSync(state, paths.tempRoot, { recursive: true }) });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-bundle-feedback-state-'));
run(path.join(root, 'state')).catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
