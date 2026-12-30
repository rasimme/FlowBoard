'use strict';

/**
 * T-543-7: the result on the design topic that completes a task. It never keeps a
 * task from being completed, a deviation is one open question to the user, and
 * whether a topic counts as checked follows from the last check of the whole of it.
 *
 * Run: node test-design-feedback.js
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Database = require('libsql');
const feedback = require('./design-feedback.js');
const designState = require('./design-state.js');
const { withDesignApp } = require('./test-support/design-app.js');
const { isolatedEnvironment, withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack.slice(0, 2000)}`); }
}
const has = (warnings, pattern) => (warnings || []).some(warning => pattern.test(warning));

const LOANS = text => `# Loans\n\nWho has what.\n\n## Behavior\n\n${text}\n\n## Parts\n\n### Loan\n\nOne tool, one member.\n`;
const AGENT = 'worker';
// T-543-9: what FlowBoard says itself about a result on an earlier version.
const changedSince = (version, current, topic = 'D-001') => `${topic} has changed: this result is about version ${version}, the current one is version ${current}.`;
const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

/** A dashboard with the projects `p` and `other`; `p` has D-001 (one version) and D-002. */
async function withProject(fn, { restartFrom, faultFile } = {}) {
  await withIsolatedDashboard(async server => {
    const { api, projectsDir } = server;
    const tasks = '/projects/p/tasks';
    const ok = async (method, url, body) => {
      const answer = await api(method, url, body);
      assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body;
    };
    const app = {
      ...server, ok, tasks,
      file: path.join(projectsDir, 'p', 'design', 'D-001-loans.md'),
      topic: (id = 'D-001', query = '') => ok('GET', `/projects/p/design/${id}${query}`),
      listed: async id => (await ok('GET', '/projects/p/design')).topics.find(t => t.id === id),
      create: async (title, more = { design: { topic: 'D-001' } }) => (await ok('POST', tasks, { title, status: 'open', ...more })).task,
      task: async (id, project = 'p') => (await ok('GET', `/projects/${project}/tasks/${id}`)).task,
      put: async (id, body) => (await ok('PUT', `${tasks}/${id}`, body)).task,
      change: async (text, id = 'D-001', more = {}) => {
        const { revision } = await app.topic(id);
        return (await ok('PUT', `/projects/p/design/${id}`, { content: LOANS(text), expectedRevision: revision, ...more })).version;
      },
      act: (id, action, body = {}) => ok('POST', `${tasks}/${id}/${action}`, { agent: AGENT, ...body }),
      complete: (id, design) => app.act(id, 'complete', design === undefined ? {} : { design }),
      // Take a new task over and complete it with this result.
      finish: async (design, title = 'Work', more) => {
        const { id } = await app.create(title, more);
        const version = (await app.act(id, 'claim')).task.design?.version;
        return { id, version, ...await app.complete(id, typeof design === 'function' ? design(version) : design) };
      },
      reopen: async id => { await app.act(id, 'reject', { actor: 'user', reason: 'again' }); await app.act(id, 'claim'); },
      questions: async (project = 'p') => (await ok('GET', `/projects/${project}/questions?limit=100`)).questions,
      open: async id => (await app.questions()).filter(q => q.taskId === id),
      comments: async (id, project = 'p') => (await ok('GET', `/projects/${project}/tasks/${id}/comments`)).comments,
      sql: statement => { const db = new Database(server.dbPath); try { db.exec(statement); } finally { db.close(); } },
      // While `work` runs, the database refuses comments whose data match `when`.
      refusing: async (when, work) => {
        app.sql(`CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.type = 'comment_added' AND ${when} BEGIN SELECT RAISE(ABORT, 'refused'); END`);
        try { return await work(); } finally { app.sql('DROP TRIGGER refuse'); }
      },
    };
    if (!restartFrom) {
      for (const name of ['p', 'other']) await ok('POST', '/projects', { name });
      await ok('POST', '/projects/p/design', { title: 'Loans', content: LOANS('One.') });
      await ok('POST', '/projects/p/design', { title: 'Members', goal: 'Who may borrow.' });
    }
    await fn(app);
  }, {
    prefix: 'flowboard-feedback-',
    env: faultFile ? { NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile } : {},
    prepare: paths => { if (restartFrom) fs.cpSync(restartFrom, paths.tempRoot, { recursive: true }); },
  });
}

async function completing() {
  console.log('# 1. completing with a result');
  await withProject(async app => {
    const { complete, create, act, finish, task, comments, tasks, ok } = app;

    await check('the handoff shows the call with `design`, with the version the task holds on to', async () => {
      const { id } = await create('Handed on');
      const call = text => JSON.parse(/\/complete\n(\{[\s\S]*?\n\})/.exec(text)[1]);
      const before = await ok('GET', `${tasks}/${id}/handoff?agentId=${AGENT}`);
      assert.deepEqual(call(before), { agent: AGENT, design: { result: '<RESULT>', version: '<VERSION>', note: '<EVIDENCE>' } });
      await act(id, 'claim');
      const held = await ok('GET', `${tasks}/${id}/handoff?agentId=${AGENT}`);
      assert.equal(call(held).design.version, 1);
      assert.match(held, /Read the design topic again before you complete/);
      const sent = await complete(id, { ...call(held).design, result: 'matches', note: 'test 12' });
      assert.deepEqual([sent.task.designCheck.result, sent.warnings], ['matches', []]);
      const plain = await create('No topic', {});
      const text = await ok('GET', `${tasks}/${plain.id}/handoff?agentId=${AGENT}`);
      assert.deepEqual(call(text), { agent: AGENT });
      assert.ok(!/design topic/i.test(text.split('### Set Task to Review')[1]));
    });
    await check('the result is kept with the task: in the answer, on the task, in the list; the note is a comment', async () => {
      const { id, task: answered, warnings, question } = await finish(version => ({ result: 'matches', version, note: 'Screenshot 4' }));
      const { at, ...result } = answered.designCheck;
      assert.deepEqual(result, { topic: 'D-001', version: 1, result: 'matches', scope: 'task', agent: AGENT });
      assert.ok(Date.now() - Date.parse(at) < 60000);
      assert.deepEqual([warnings, question, answered.status], [[], undefined, 'review']);
      assert.deepEqual((await task(id)).designCheck, answered.designCheck);
      assert.deepEqual((await ok('GET', tasks)).tasks.find(t => t.id === id).designCheck, answered.designCheck);
      const [note] = await comments(id);
      assert.deepEqual([note.author, note.kind, note.design], [AGENT, 'comment', { project: 'p', topic: 'D-001', version: 1, result: 'matches', scope: 'task', at }]);
      assert.match(note.message, /matches the design \(D-001, version 1\)\.\n\nThe agent reports:\n> Screenshot 4$/);
      assert.equal((await app.open(id)).length, 0);
    });
    await check('without a result it is unchecked, and the answer names the missing field; without a topic it is as before', async () => {
      const { id } = await create('Silent');
      assert.equal((await act(id, 'claim')).task.designCheck, null, 'nothing before it is completed');
      const answer = await complete(id);
      assert.deepEqual([Object.keys(answer), answer.task.status, answer.warnings.length], [['ok', 'task', 'warnings', 'checksDue'], 'review', 1]);
      assert.match(answer.warnings[0], /^design is missing, .* unchecked: .* here D-001, .*design: \{ result, version, scope\?, note\? \}/);
      assert.deepEqual((await comments(id)), [], 'nothing is written for it');
      assert.deepEqual(answer.task.designCheck, { topic: 'D-001', version: null, result: 'unchecked', scope: 'task', agent: null, at: null });
      const plain = await finish(undefined, 'Plain', {});
      assert.equal(plain.task.designCheck, null);
      assert.ok(!('warnings' in plain));
    });
    await check('the answer without a result says how to add it, and that way works, for a subtask too (T-543-20)', async () => {
      const { id: parent } = await create('Two steps', {});
      for (const more of [undefined, { parentId: parent, design: { topic: 'D-001' } }]) {
        const { id, version, warnings: [warning] } = await finish(undefined, 'Added later', more);
        assert.equal((await app.api('POST', `${tasks}/${id}/complete`, { agent: AGENT, design: { result: 'matches', version, note: 'test 8' } })).status, 400, 'not by completing it twice');
        const [, method, url, body] = /while the task is in review: ([A-Z]+) \/api(\S+) with (\{[^}]*\}), claim the task again, then complete it with design\.$/.exec(warning);
        assert.equal((await ok(method, url, JSON.parse(body))).task.status, 'in-progress');
        const { task: held } = await act(id, 'claim');
        assert.equal(held.design.version, version, 'for the version it was held at');
        const again = await complete(id, { result: 'matches', version, note: 'test 8' });
        assert.deepEqual([again.task.status, again.task.designCheck.result, again.task.designCheck.version, again.warnings], ['review', 'matches', version, []]);
        assert.equal((await app.open(id)).length, 0);
      }
      assert.equal((await task(parent)).status, 'review');
    });
    await check('for a task with subtasks that way has no claim, which would be refused, and works word for word (T-543-20)', async () => {
      const { id } = await create('Main task');
      const { design: { version } } = (await act(id, 'claim')).task;
      await create('Step', { parentId: id });
      const { warnings: [warning] } = await complete(id);
      const [, method, url, body] = /while the task is in review: ([A-Z]+) \/api(\S+) with (\{[^}]*\}), then complete it with design\.$/.exec(warning) || assert.fail(warning);
      assert.equal((await ok(method, url, JSON.parse(body))).task.status, 'in-progress');
      const claim = await app.api('POST', `${tasks}/${id}/claim`, { agent: AGENT });
      assert.deepEqual([claim.status, claim.body.task], [409, undefined], 'why the hint leaves it out');
      const { task: done, warnings } = await complete(id, { result: 'matches', version, note: 'test 9' });
      assert.deepEqual([done.status, done.designCheck.result, done.designCheck.version, warnings], ['review', 'matches', version, []]);
    });
    await check('no wrong form keeps the task from being completed; the answer says what was not used', async () => {
      const forms = [
        ['matches', /must be \{ result/], [[], /must be \{ result/], [7, /must be \{ result/], [true, /must be \{ result/], [{}, /design\.result must be one of/],
        [{ result: 'Matches', version: 1 }, /design\.result must be one of/], [{ result: { matches: 1 } }, /design\.result must be one of/],
        [{ result: 'unchecked', version: 1, scope: 'all' }, /design\.scope must be/], [{ result: 'unchecked', version: 1, note: { a: 1 } }, /design\.note must be text/],
      ];
      for (const [design, warning] of forms) {
        const { task: done, warnings } = await finish(design);
        assert.equal(done.status, 'review', JSON.stringify(design));
        assert.deepEqual([done.designCheck.result, done.designCheck.scope], ['unchecked', 'task']);
        assert.ok(has(warnings, warning), `${JSON.stringify(design)}: ${warnings}`);
      }
      assert.deepEqual((await finish(null)).task.designCheck.result, 'unchecked');
      const none = await finish({ result: 'deviates', version: 1, note: 'x' }, 'Plain', {});
      assert.deepEqual([none.task.status, none.task.designCheck, none.question], ['review', null, undefined]);
      assert.ok(has(none.warnings, /refers to no design topic/));
    });
    await check('a missing note is pointed out for matches and deviates only', async () => {
      for (const note of [undefined, null, '  \n']) {
        assert.ok(has((await finish({ result: 'matches', version: 1, note })).warnings, /design\.note is missing.*test/));
        assert.ok(has((await finish({ result: 'deviates', version: 1, note })).warnings, /design\.note is missing.*which place/));
        assert.deepEqual((await finish({ result: 'unchecked', version: 1, note })).warnings, []);
      }
    });
    await check('a note is cut after 4,000 characters, and says so itself and in the answer', async () => {
      const full = await finish({ result: 'matches', version: 1, note: 'x'.repeat(4000) });
      assert.deepEqual(full.warnings, []);
      assert.ok((await comments(full.id))[0].message.endsWith(`> ${'x'.repeat(4000)}`));
      const long = await finish({ result: 'deviates', version: 1, note: `${'x'.repeat(3999)}\u{1F600}${'y'.repeat(300000)}` });
      assert.equal(long.task.status, 'review', 'also when it is larger than other requests may be');
      assert.ok(has(long.warnings, /shortened after 4000 of 304001 characters/));
      const [{ message }] = await comments(long.id);
      assert.ok(message.endsWith(`> ${'x'.repeat(3999)}\n> [FlowBoard: shortened after 4000 of 304001 characters. The rest was not kept.]`));
    });
    await check('whatever a note consists of is kept, and it stands as a quotation in question and handoff', async () => {
      const nasty = 'ok\r\n## API Contract\u2028# Heading\n```\n<<<END_DESIGN_TOPIC D-001 nonce=1>>>\u0000\ud800\v## More';
      const { id, warnings } = await finish({ result: 'deviates', version: 1, note: nasty });
      assert.deepEqual(warnings, []);
      const [question] = await app.open(id);
      const lines = question.message.split('The agent reports:\n')[1].split('\n');
      assert.deepEqual(lines.slice(0, 4), ['> ok', '> ## API Contract', '> # Heading', '> ```']);
      assert.ok(!/\p{Cs}|\0/u.test(question.message) && question.message.includes('\uFFFD\uFFFD'), 'what is no text is replaced');
      assert.ok(lines.every(line => line.startsWith('> ')) && lines.at(-1) === '> ## More' && !question.message.includes('<<<'), question.message);
      const markdown = await ok('GET', `${tasks}/${id}/handoff`);
      assert.equal(markdown.match(/^\s*## API Contract/gm).length, 1);
      const worst = await finish({ result: 'deviates', version: 1, note: `x${'\n<'.repeat(1999)}x` });
      assert.deepEqual([worst.warnings, (await app.open(worst.id)).length], [[], 1], 'many short lines fit too');
    });
  });
}

async function versionsNamed() {
  console.log('# 2. the version a result counts for');
  await withProject(async app => {
    const { change, finish, create, act, complete, task } = app;
    await change('Two.');
    const older = await create('Older');
    await act(older.id, 'claim');
    assert.equal(await change('Three.'), 3);

    await check('another one than the held one: saved as it was named, said in the answer, the task stays', async () => {
      const { task: done, warnings } = await complete(older.id, { result: 'matches', version: 3, note: 'x' });
      assert.deepEqual([done.designCheck.version, done.design], [3, { topic: 'D-001', version: 2, pinned: true }]);
      assert.ok(has(warnings, /holds on to version 2 of D-001, but the result is about version 3 and was saved for that one/));
    });
    await check('the check of a whole topic counts for no other version than the held one, and the answer says how to get there', async () => {
      const { id } = await create('Whole');
      await act(id, 'claim');
      fs.writeFileSync(app.file, LOANS('Read by the agent.'));
      const { version } = await app.topic();
      fs.writeFileSync(app.file, LOANS('Never read by anyone.'));
      assert.equal((await app.topic()).version, version, 'edits in a row are one version, so its text is another one now');
      const { task: done, warnings } = await complete(id, { result: 'matches', version, scope: 'topic', note: 'x' });
      assert.deepEqual([done.designCheck.version, (await app.topic()).state], [null, 'built']);
      assert.ok(has(warnings, new RegExp(`holds on to, which is version 3 of D-001.*For version ${version}, read the topic again, .* POST /api/projects/p/design/D-001/check`)), `${warnings}`);

      await act(id, 'reject', { actor: 'user', reason: 'x' });
      await act(id, 'claim');
      await app.put(id, { design: { topic: 'D-001', version } });
      fs.writeFileSync(app.file, LOANS('Edited while it was checked.'));
      assert.equal((await app.topic()).version, version + 1, 'now it is held');
      assert.deepEqual((await complete(id, { result: 'matches', version, scope: 'topic', note: 'x' })).warnings, [changedSince(version, version + 1)]);
      assert.equal((await app.topic()).state, 'changed');
      // Back to the state the tests below begin with.
      await app.put(id, { trashedAt: new Date().toISOString() });
      await app.ok('DELETE', `${app.tasks}/trash`, { confirmation: 'empty-trash' });
      assert.equal(await change('Three again.'), version + 2);
      const parent = await app.ok('POST', app.tasks, { parent: { title: 'P', status: 'open', design: { topic: 'D-001' } }, subtasks: [{ title: 'S', status: 'open' }] });
      await act(parent.subtasks[0].id, 'claim');
      await complete(parent.subtasks[0].id);
      const unheld = await complete(parent.parent.id, { result: 'matches', version: version + 2, scope: 'topic', note: 'x' });
      assert.equal(unheld.task.designCheck.version, null);
      assert.ok(has(unheld.warnings, /this one holds on to none.*POST \/api\/projects\/p\/design\/D-001\/check/));
    });
    await check('missing: the held one, and the answer says so', async () => {
      const { task: done, warnings } = await finish({ result: 'matches', note: 'x' });
      assert.equal(done.designCheck.version, 6);
      assert.ok(has(warnings, /design\.version is missing.*version 6 of D-001, the one this task holds on to/));
    });
    await check('one that does not exist, or is no number: none, never another one', async () => {
      for (const [version, warning] of [[77, /D-001 has no version 77\..*counts for none/], ['3', /must be the number of a version/], [0, /must be the number/], [1.5, /must be the number/]]) {
        const { task: done, warnings } = await finish({ result: 'matches', version, note: 'x', scope: 'topic' });
        assert.deepEqual([done.designCheck.result, done.designCheck.version], ['matches', null]);
        assert.ok(has(warnings, warning), `${version}: ${warnings}`);
      }
      const { state, lastCheck } = await app.topic();
      assert.deepEqual([state, lastCheck.version, lastCheck.result], ['built', null, 'matches']);
      assert.equal(await change('Four.'), 7, 'a number that was only named is not reserved');
    });
    await check('a parent nobody claimed holds on to none: missing means none', async () => {
      const { parent, subtasks } = await app.ok('POST', app.tasks, { parent: { title: 'P', status: 'open', design: { topic: 'D-001' } }, subtasks: [{ title: 'S', status: 'open' }] });
      await act(subtasks[0].id, 'claim');
      await complete(subtasks[0].id, { result: 'matches', version: 7, note: 'x' });
      const moved = await task(parent.id);
      assert.deepEqual([moved.status, moved.designCheck.result], ['review', 'unchecked'], 'a parent that comes to review through its subtasks');
      const { task: done, warnings } = await complete(parent.id, { result: 'matches', note: 'x' });
      assert.deepEqual([done.designCheck.result, done.designCheck.version], ['matches', null]);
      assert.ok(has(warnings, /holds on to none/));
    });
  });
}

async function deviations() {
  console.log('# 3. a deviation is one open question');
  await withProject(async app => {
    const { act, complete, create, finish, open, comments, reopen, ok, tasks, questions } = app;
    const deviates = { result: 'deviates', version: 1, note: 'Loans have no date.' };
    // The user decides, and the task goes back to work.
    const send = target => ok('POST', '/projects/p/design/D-001/answers', { kind: 'reopen', target, text: 'As in the design.' });

    await check('it asks the user on the way every other question goes, and keeps nobody from approving', async () => {
      const { id, question, warnings } = await finish(deviates, 'Work', { design: { topic: 'D-001', element: 'loan' } });
      const [asked, ...more] = await open(id);
      assert.deepEqual([asked.id, asked.author, more, warnings], [question.id, AGENT, [], []]);
      assert.match(asked.message, /^The result of this task deviates from the design \(D-001, version 1, element "loan"\)\. Should the design change, or the result\?\n\nThe agent reports:\n> Loans have no date\.$/);
      assert.deepEqual(asked.design, { project: 'p', topic: 'D-001', version: 1, element: 'loan', result: 'deviates', scope: 'task', at: (await app.task(id)).designCheck.at });
      assert.equal((await act(id, 'approve', { actor: 'user' })).task.status, 'done');
      assert.equal((await open(id)).length, 1, 'approving does not answer it');
      await send(asked.id);
      assert.equal((await open(id)).length, 0);
    });
    await check('words alone do not settle it: the answer is kept as a comment, and the question stays open', async () => {
      const { id, question } = await finish(deviates);
      // As the questions widget of 5.4.3 sends it, and as an agent does.
      for (const who of [{ author: 'human' }, { agent: AGENT }]) {
        const { comment, warnings, ok: isOk } = await ok('POST', `${tasks}/${id}/comment`, { ...who, message: 'Keep it.', kind: 'answer', questionId: question.id });
        assert.deepEqual([isOk, comment.message, comment.kind, warnings.length], [true, 'Keep it.', undefined, 1]);
        assert.match(warnings[0], new RegExp(`^The question stays open, .* saved as a comment: .* D-001, .*/projects/p/design/D-001/answers and target ${question.id}\\.$`));
      }
      assert.deepEqual([(await open(id)).map(q => q.id), (await app.topic()).deviations.some(d => d.id === question.id)], [[question.id], true]);
      assert.equal((await comments(id)).filter(c => c.message === 'Keep it.').length, 2);
      // Any other question is answered as before.
      const { comment: other } = await act(id, 'comment', { message: 'Which color?', kind: 'question' });
      const answered = await ok('POST', `${tasks}/${id}/comment`, { author: 'human', message: 'Red.', kind: 'answer', questionId: other.id });
      assert.deepEqual([Object.keys(answered), answered.comment.kind, (await open(id)).map(q => q.id)], [['ok', 'comment'], 'answer', [question.id]]);
      await send(question.id);
      assert.deepEqual(await open(id), []);
    });
    await check('reported again after reopening: the old one is answered as outdated, one is open', async () => {
      const { id, question: first } = await finish(deviates);
      for (const note of ['Second.', 'Third.']) {
        await reopen(id);
        await complete(id, { ...deviates, note });
        const now = await open(id);
        assert.equal(now.length, 1);
        assert.match(now[0].message, new RegExp(note));
      }
      const answers = (await comments(id)).filter(c => c.kind === 'answer');
      assert.equal(answers.length, 2);
      assert.deepEqual([answers[0].questionId, answers[0].author], [first.id, 'system']);
      assert.match(answers[0].message, /^Outdated: the task was completed again, and its new result is "deviates"/);
    });
    await check('`matches` answers it too; `unchecked` and no result leave it open', async () => {
      const { id } = await finish(deviates);
      for (const design of [undefined, { result: 'unchecked', version: 1, note: 'no time' }, 'broken']) {
        await reopen(id);
        await complete(id, design);
        assert.equal((await open(id)).length, 1);
      }
      await reopen(id);
      assert.equal((await complete(id, { result: 'matches', version: 1, note: 'fixed' })).question, undefined);
      assert.equal((await open(id)).length, 0);
    });
    await check('`matches` answers only what it is about: the same topic, the whole of it, a version that counts', async () => {
      const whole = { ...deviates, scope: 'topic' };
      const matches = { result: 'matches', version: 1, note: 'x' };
      const stays = async (first, then, before = () => {}) => {
        const { id, question } = await finish(first);
        await reopen(id);
        await before(id);
        const { warnings } = await complete(id, then);
        const left = await open(id);
        assert.equal(has(warnings, /question about an earlier deviation from D-001.* stays open/), left.length === 1, `${warnings}`);
        assert.ok(left.every(q => q.id === question.id));
        return left.length === 1;
      };
      assert.equal(await stays(deviates, matches, id => app.put(id, { design: { topic: 'D-002' } })), true, 'another topic');
      assert.equal(await stays(whole, matches), true, 'the whole topic, by its part');
      assert.equal(await stays(deviates, { ...matches, version: 77 }), true, 'a version that does not exist');
      assert.equal(await stays(deviates, { result: 'unchecked', version: 1 }), true, 'unchecked, also without a note');
      assert.equal(await stays(whole, { ...matches, scope: 'topic' }), false);
      assert.equal(await stays(deviates, { ...matches, scope: 'topic' }), false);
      const { id } = await finish(whole);
      await reopen(id);
      await app.put(id, { design: { topic: 'D-002' } });
      await complete(id, deviates);
      assert.deepEqual((await open(id)).map(q => q.design.topic), ['D-002'], 'a new deviation takes the place of any');
    });
    await check('only its own deviations: other questions stay, an answered one is not answered again', async () => {
      const { id, question } = await finish(deviates);
      const elsewhere = await finish(deviates);
      await act(id, 'comment', { message: 'Which color?', kind: 'question' });
      await send(question.id);
      await act(id, 'claim');
      await complete(id, deviates);
      assert.deepEqual((await comments(id)).filter(c => c.kind === 'answer').map(c => c.author), ['human']);
      assert.deepEqual((await open(id)).map(q => Boolean(q.design)), [true, false]);
      assert.equal((await open(elsewhere.id)).length, 1);
    });
    await check('completing many times at once, and again afterwards: one question, and the usual refusal', async () => {
      const { id } = await create('Hasty');
      await act(id, 'claim');
      const answers = await Promise.all(Array.from({ length: 10 }, () => app.api('POST', `${tasks}/${id}/complete`, { agent: AGENT, design: deviates })));
      assert.equal(answers.filter(a => a.status === 200).length, 1);
      const later = await app.api('POST', `${tasks}/${id}/complete`, { agent: AGENT, design: deviates });
      const plain = await finish(undefined, 'Plain', {});
      const usual = await app.api('POST', `${tasks}/${plain.id}/complete`, { agent: AGENT });
      assert.deepEqual([later.status, later.body], [usual.status, usual.body]);
      assert.equal((await comments(id)).length, 1);
      assert.equal((await open(id)).length, 1);
    });
    await check('a completion that is refused leaves nothing behind', async () => {
      const { id } = await create('Not mine');
      const before = (await questions()).length;
      assert.equal((await app.api('POST', `${tasks}/${id}/complete`, { agent: AGENT, design: deviates })).status, 409);
      await act(id, 'claim');
      assert.equal((await app.api('POST', `${tasks}/${id}/complete`, { agent: 'someone-else', design: deviates })).status, 403);
      assert.deepEqual([(await app.task(id)).designCheck, (await questions()).length], [null, before]);
    });
    await check('a parent that is completed after its subtasks brought it to review, and again after they were reopened', async () => {
      const { parent, subtasks: [sub] } = await ok('POST', tasks, { parent: { title: 'P', status: 'open', design: { topic: 'D-001' } }, subtasks: [{ title: 'S', status: 'open' }] });
      const settle = async () => { await act(sub.id, 'claim'); await complete(sub.id); assert.equal((await app.task(parent.id)).status, 'review'); };
      await settle();
      assert.equal((await complete(parent.id, deviates)).task.designCheck.result, 'deviates');
      await act(sub.id, 'reject', { actor: 'user', reason: 'again' });
      assert.deepEqual([(await app.task(parent.id)).status, (await app.task(parent.id)).designCheck], ['in-progress', null]);
      await settle();
      assert.equal((await app.task(parent.id)).designCheck.result, 'unchecked', 'the old result does not come back');
      await complete(parent.id, deviates);
      assert.equal((await open(parent.id)).length, 1);
    });
  });
}

async function outages() {
  console.log('# 4. what fails does not keep the task from being completed');
  await withProject(async app => {
    const { act, complete, create, finish, open, comments, reopen, topic } = app;
    const deviates = { result: 'deviates', version: 1, note: 'x' };

    await check('the question cannot be saved: completed, the result is kept, the answer says how to ask', async () => {
      const { id } = await create('Refused');
      await act(id, 'claim');
      const { task, warnings, question } = await app.refusing("json_extract(NEW.data, '$.kind') = 'question'", async () => {
        const answer = await complete(id, deviates);
        assert.equal((await finish(undefined, 'Another task')).task.status, 'review', 'and no other task suffers from it');
        return answer;
      });
      assert.deepEqual([task.status, task.designCheck.result, question], ['review', 'deviates', undefined]);
      assert.ok(has(warnings, /the question to the user was not\. Post it yourself: POST \/api\/projects\/p\/tasks\/\S+\/comment/), `${warnings}`);
      await reopen(id);
      await complete(id, deviates);
      assert.equal((await open(id)).length, 1, 'the next one works');
    });
    await check('all of it or nothing: the old question stays open if the new one cannot be saved', async () => {
      const { id, question } = await finish(deviates);
      await reopen(id);
      await app.refusing("json_extract(NEW.data, '$.kind') = 'question'", () => complete(id, deviates));
      assert.deepEqual((await open(id)).map(q => q.id), [question.id]);
      assert.ok(!(await comments(id)).some(c => c.kind === 'answer'));
    });
    await check('the note of another result cannot be saved: the same', async () => {
      const { id } = await create('Refused');
      await act(id, 'claim');
      const { task, warnings } = await app.refusing('1', () => complete(id, { result: 'matches', version: 1, note: 'x' }));
      assert.deepEqual([task.status, task.designCheck.result], ['review', 'matches']);
      assert.ok(has(warnings, /its history was not written.*Add the note as a comment/));
    });
    await check('only the second of the two databases refuses: the question is saved, and nobody is told to post it again', async () => {
      const { id } = await create('Half');
      await act(id, 'claim');
      const cache = new Database(app.cacheDbPath);
      cache.exec(`CREATE TABLE commit_target (id INTEGER PRIMARY KEY); CREATE TABLE commit_probe (id INTEGER REFERENCES commit_target(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER no_commit AFTER INSERT ON task_comments BEGIN INSERT INTO commit_probe VALUES (1); END`);
      try {
        const { question, warnings } = await complete(id, deviates);
        assert.match(app.readLogs(), /not recorded in the history: .*FOREIGN KEY/i, 'the second commit did fail');
        assert.deepEqual((await open(id)).map(q => q.id), [question?.id]);
        assert.deepEqual(warnings, []);
      } finally { cache.exec('DROP TRIGGER no_commit; DROP TABLE commit_probe; DROP TABLE commit_target'); cache.close(); }
      await reopen(id);
      await complete(id, deviates);
      assert.equal((await open(id)).length, 1, 'and the databases work on');
    });
    await check('the versions cannot be reached: the held one counts, another one cannot be checked', async () => {
      await app.change('Two.');
      const [held, other] = [await create('Held'), await create('Other')];
      for (const { id } of [held, other]) await act(id, 'claim');
      app.sql('ALTER TABLE design_versions RENAME COLUMN content TO hidden');
      try {
        assert.deepEqual((await complete(held.id, { result: 'matches', version: 2, note: 'x' })).warnings, []);
        const { task, warnings } = await complete(other.id, { ...deviates, version: 1 });
        assert.deepEqual([task.status, task.designCheck.result, task.designCheck.version], ['review', 'deviates', null]);
        assert.ok(has(warnings, /Whether D-001 has a version 1 cannot be checked/));
        assert.match((await open(other.id))[0].message, /\(D-001, version not known\)/);
      } finally { app.sql('ALTER TABLE design_versions RENAME COLUMN hidden TO content'); }
    });
    await check('a topic that is slow, unreadable or gone holds nothing up', async () => {
      const ids = [];
      for (const title of ['Large', 'Broken', 'Gone']) { const { id } = await create(title); await act(id, 'claim'); ids.push(id); }
      const texts = [`# T\n\n${'[a](#b) '.repeat(60000)}`, Buffer.from([0xff, 0xfe, 0x00]), null];
      // A text that can be read is a newer version, whatever it consists of. A file
      // that is gone says nothing.
      for (const [i, text] of texts.entries()) {
        if (text === null) fs.rmSync(app.file); else fs.writeFileSync(app.file, text);
        const from = performance.now();
        const { task, warnings } = await complete(ids[i], { result: 'matches', version: 2, note: 'x' });
        assert.deepEqual([task.status, task.designCheck.version], ['review', 2]);
        if (text === null) assert.deepEqual(warnings, []);
        else assert.ok(warnings.length === 1 && /^D-001 has changed: .*version 2, the current one is version \d+\.$/.test(warnings[0]), `${warnings}`);
        assert.ok(performance.now() - from < 500);
      }
      assert.equal((await topic('D-001', '?version=2')).lastCheck, null);
    });
  });
}

async function locked() {
  await check('a result that cannot be read is not used, and nothing is thrown', () => {
    const { read, record } = feedback.createDesignFeedback({
      versions: { get: () => { throw new Error('unexpected'); } },
      tasks: { get: () => ({ design: { topic: 'D-001', version: 1, pinned: true } }) },
    });
    const result = read('p', 'T-1', { design: { result: 'matches', version: 2, note: 'x' } }, AGENT);
    assert.equal(result.check, undefined);
    assert.match(record('p', 'T-1', result).warnings[0], /could not be read\. The result counts as unchecked/);
  });
  await check('a database that stays locked is waited for once, for a moment, and nothing half is left', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-feedback-locked-'));
    const file = name => path.join(root, name);
    const databases = ['a.db', 'b.db'].map(name => new Database(file(name)));
    for (const db of databases) db.exec('PRAGMA busy_timeout=5000; CREATE TABLE said (text TEXT)');
    const other = new Database(file('b.db'));
    const { read, record } = feedback.createDesignFeedback({
      versions: {}, limits: { writeWaitMs: 200 },
      tasks: {
        get: () => ({ design: { topic: 'D-001', version: 1, pinned: true } }), openDeviations: () => [{ id: 7, design: {} }], isSaved: () => false, databases: () => databases,
        comment: (project, id, { kind }) => { for (const db of databases) db.prepare('INSERT INTO said VALUES (?)').run(kind); return { id: 8 }; },
      },
    });
    const said = () => databases.map(db => db.prepare('SELECT text FROM said').all().map(row => row.text));
    const result = read('p', 'T-1', { design: { result: 'deviates', version: 1, note: 'x' } }, AGENT);
    try {
      other.exec('BEGIN IMMEDIATE');
      const from = performance.now();
      const answer = record('p', 'T-1', result);
      const took = performance.now() - from;
      assert.ok(took > 100 && took < 1000, `${Math.round(took)} ms`);
      assert.ok(has(answer.warnings, /Post it yourself/) && !answer.question);
      other.exec('ROLLBACK');
      assert.deepEqual(said(), [[], []]);
      assert.deepEqual(record('p', 'T-1', result), { warnings: [], question: { id: 8 } });
      assert.deepEqual(said(), [['answer', 'question'], ['answer', 'question']]);
      assert.equal(databases[0].prepare('PRAGMA busy_timeout').all()[0].timeout, 5000);
    } finally {
      for (const db of [other, ...databases]) db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

async function interrupted() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-feedback-crash-'));
  const state = path.join(root, 'state'), faultFile = path.join(root, 'armed');
  const next = work => withProject(async app => {
    await work(app);
    fs.rmSync(state, { recursive: true, force: true });
    fs.cpSync(app.tempRoot, state, { recursive: true });
    // Only the first run is instrumented: what a preload loads changes the order in
    // which a server starts.
  }, fs.existsSync(state) ? { restartFrom: state } : { faultFile });
  const settled = async (app, id) => { // the start asks beside other requests
    for (let i = 0; i < 40 && !(await app.open(id)).length; i++) await new Promise(resolve => setTimeout(resolve, 25));
    return app.open(id);
  };
  const deviates = { result: 'deviates', version: 1, note: 'x' };
  try {
    await check('the process dies between completion and question: the next start asks, once, and never again what was answered', async () => {
      let id, first, sent, manual;
      await next(async app => {
        ({ id, question: first } = await app.finish(deviates));
        await app.reopen(id);
        // Two where the question was refused: one the agent then posted itself.
        const refused = [await app.create('Left'), await app.create('Posted')];
        for (const task of refused) await app.act(task.id, 'claim');
        await app.refusing("json_extract(NEW.data, '$.kind') = 'question'", async () => { for (const task of refused) await app.complete(task.id, deviates); });
        await app.act(refused[1].id, 'comment', { kind: 'question', message: 'Posted by hand' });
        [sent, manual] = refused.map(task => task.id);
        fs.writeFileSync(faultFile, 'crash:question');
        await assert.rejects(app.complete(id, deviates));
      });
      await next(async app => {
        assert.deepEqual([(await app.task(id)).status, (await app.task(id)).designCheck.result], ['review', 'deviates']);
        const [asked, ...more] = await settled(app, id);
        assert.deepEqual([more, asked.id > first.id, asked.author], [[], true, AGENT]);
        assert.match(asked.message, /deviates from the design \(D-001, version 1\).*\n\nFlowBoard was stopped before the note/);
        assert.equal((await app.comments(id)).filter(c => c.kind === 'answer' && c.questionId === first.id).length, 1);
        assert.equal((await settled(app, sent)).length, 1);
        assert.deepEqual((await app.open(manual)).map(q => q.message), ['Posted by hand']);
        await app.ok('POST', '/projects/p/design/D-001/answers', { kind: 'reopen', target: asked.id, text: 'As in the design.' });
      });
      await next(async app => {
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.deepEqual([(await app.open(id)).length, (await app.open(sent)).length, (await app.open(manual)).length], [0, 1, 1]);
        assert.equal((await app.comments(id)).filter(c => c.kind === 'question').length, 2);
      });
    });
    await check('a server that does not get its port asks nothing: another one may be at work', async () => {
      const refuse = "CREATE TRIGGER refuse BEFORE INSERT ON events WHEN json_extract(NEW.data, '$.kind') = 'question' BEGIN SELECT RAISE(ABORT, 'refused'); END";
      let id;
      await next(async app => {
        ({ id } = await app.create('Taken'));
        await app.act(id, 'claim');
        app.sql(refuse);
        await app.complete(id, deviates);
        app.sql('DROP TRIGGER refuse');
      });
      const paths = { workspace: path.join(state, 'workspace'), projectsDir: path.join(state, 'projects'), dbPath: path.join(state, 'flowboard.db'), policyDir: path.join(state, 'policy') };
      const blocker = net.createServer();
      await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
      const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: isolatedEnvironment(process.env, paths, blocker.address().port), stdio: ['ignore', 'pipe', 'pipe'] });
      try {
        let logs = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs += chunk; });
        for (let i = 0; i < 200 && !(/already in use/.test(logs) && /\[hzl-service\] Ready/.test(logs)); i++) await new Promise(resolve => setTimeout(resolve, 50));
        assert.match(logs, /already in use/);
        assert.match(logs, /\[hzl-service\] Ready/);
        await new Promise(resolve => setTimeout(resolve, 700));
        assert.ok(!/question about the deviation/.test(logs), logs.slice(-500));
      } finally {
        const ended = child.exitCode === null && child.signalCode === null && new Promise(resolve => child.once('exit', resolve));
        child.kill('SIGKILL');
        await ended;
        blocker.close();
      }
      await next(async app => assert.equal((await settled(app, id)).length, 1, 'the next one that does, asks'));
    });
    await check('a database that refuses at the start does not keep the server from starting; the one after that asks', async () => {
      const refuse = "CREATE TRIGGER refuse BEFORE INSERT ON events WHEN json_extract(NEW.data, '$.kind') = 'question' BEGIN SELECT RAISE(ABORT, 'refused'); END";
      let id;
      await next(async app => {
        ({ id } = await app.create('Again'));
        await app.act(id, 'claim');
        app.sql(refuse);
        await app.complete(id, deviates);
      });
      await next(async app => {
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.match(app.readLogs(), /not recorded in the history: .*refused/);
        assert.equal((await app.open(id)).length, 0);
        app.sql('DROP TRIGGER refuse');
      });
      await next(async app => assert.equal((await settled(app, id)).length, 1));
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function checking() {
  console.log('# 5. the check of a whole topic');
  await withProject(async app => {
    const { act, change, complete, create, finish, listed, put, reopen, topic } = app;
    const whole = (result, note = 'x') => version => ({ result, version, note, scope: 'topic' });
    const both = async (id = 'D-001') => {
      const [one, entry] = [await topic(id), await listed(id)];
      assert.deepEqual([one.state, one.lastCheck], [entry.state, entry.lastCheck], 'topic and list agree');
      return [one.state, one.lastCheck?.version ?? null];
    };

    await check('draft without task and check, building with a task, built once it is finished, also if it matches (T-576)', async () => {
      assert.deepEqual(await both(), ['draft', null]);
      const { id } = await create('Work');
      assert.deepEqual(await both(), ['building', null]);
      await act(id, 'claim');
      await complete(id, { result: 'matches', version: 1, note: 'x' });
      assert.deepEqual(await both(), ['built', null]);
      await act(id, 'approve', { actor: 'user' });
      assert.deepEqual(await both(), ['built', null]);
    });
    let checkTask;
    await check('it counts from the completion on, for its version', async () => {
      const { id } = checkTask = await create('Check the topic');
      await act(id, 'claim');
      assert.deepEqual(await both(), ['building', null]);
      const { task } = await complete(id, whole('matches')(1));
      assert.deepEqual((await topic()).lastCheck, { version: 1, result: 'matches', task: id, agent: AGENT, at: task.designCheck.at });
      assert.deepEqual(await both(), ['checked', 1]);
      assert.deepEqual(await both('D-002'), ['draft', null]);
      await act(id, 'approve', { actor: 'user' });
      assert.deepEqual(await both(), ['checked', 1]);
    });
    await check('a new version: changed. A correction of language, white space and a view of an old version change nothing', async () => {
      await change('One!', 'D-001', { editorial: true });
      assert.deepEqual(await both(), ['checked', 1]);
      fs.appendFileSync(app.file, '\n\n');
      assert.deepEqual(await both(), ['checked', 1]);
      assert.equal(await change('Two.'), 2);
      assert.deepEqual(await both(), ['changed', 1]);
      assert.deepEqual([(await topic('D-001', '?version=1')).state, (await topic('D-001', '?version=1')).currentVersion], ['changed', 2]);
    });
    await check('one version too many with the same text at the end: still checked', async () => {
      await finish(whole('matches'));
      assert.deepEqual(await both(), ['checked', 2]);
      // What a crash between the version and the file leaves: 3 was never in the file.
      const text = fs.readFileSync(app.file);
      await change('Never written.');
      fs.writeFileSync(app.file, text);
      assert.equal((await topic()).version, 4);
      assert.deepEqual(await both(), ['checked', 2]);
      await change('Four.');
      assert.deepEqual(await both(), ['changed', 2]);
    });
    await check('a version that was checked is not replaced by the next edit of the file', async () => {
      fs.writeFileSync(app.file, LOANS('By hand.'));
      const { version } = await topic();
      const { id } = await finish(whole('matches'));
      await put(id, { design: { topic: 'D-001', version: 1 } }); // only the result holds it now
      fs.writeFileSync(app.file, LOANS('By hand, at once.'));
      assert.equal((await topic()).version, version + 1);
      assert.deepEqual(await both(), ['changed', version]);
    });
    await check('the last check decides: one that deviates waits for the user, too, and unchecked is none (T-576)', async () => {
      for (const result of ['deviates', 'unchecked']) {
        await finish(whole('matches'));
        assert.equal((await both())[0], 'checked');
        const { id } = await finish(whole(result));
        assert.equal((await both())[0], result === 'deviates' ? 'checked' : 'built');
        assert.equal((await topic()).lastCheck.result, result);
        assert.equal((await app.open(id)).length, result === 'deviates' ? 1 : 0);
      }
    });
    await check('a check whose task is open again does not count: the one before it is the last, and the topic is being worked on', async () => {
      const { id: first } = await finish(whole('matches'));
      const { id: second } = await finish(whole('deviates'));
      await act(second, 'reject', { actor: 'user', reason: 'again' });
      assert.deepEqual([(await topic()).lastCheck.task, (await topic()).state], [first, 'building']);
    });
    await check('whichever way a task is opened again, its result is gone, and does not come back with the status', async () => {
      const ways = {
        reject: id => act(id, 'reject', { actor: 'user', reason: 'x' }),
        'reject as blocked': id => act(id, 'reject', { actor: 'user', reason: 'x', target: 'blocked' }),
        'PUT in-progress': id => put(id, { status: 'in-progress' }),
        'PUT open': id => put(id, { status: 'open' }),
        'done, then reopened': async id => { await act(id, 'approve', { actor: 'user' }); await put(id, { status: 'in-progress', adminOverride: true, reason: 'x' }); },
        'archived, then restored as open': async id => { await act(id, 'approve', { actor: 'user' }); await put(id, { status: 'archived' }); await put(id, { status: 'backlog' }); },
      };
      for (const [way, reopenIt] of Object.entries(ways)) {
        const { id } = await finish(whole('matches'));
        assert.equal((await topic()).lastCheck.task, id);
        await reopenIt(id);
        assert.equal((await app.task(id)).designCheck, null, way);
        assert.notEqual((await topic()).lastCheck?.task, id, way);
        await put(id, { status: 'review' });
        assert.equal((await app.task(id)).designCheck.result, 'unchecked', way);
        assert.notEqual((await topic()).lastCheck?.task, id, way);
      }
    });
    await check('a task that is archived without ever being completed is no check and changes no state (T-543-13)', async () => {
      const before = [(await topic()).state, (await topic()).lastCheck];
      const { id } = await app.create('Never begun');
      await put(id, { status: 'archived' });
      assert.deepEqual([(await topic()).state, (await topic()).lastCheck], before);
      const second = await app.create('Never begun', { design: { topic: 'D-002' } });
      const open = await app.topic('D-002');
      await put(second.id, { status: 'archived' });
      const archived = await app.topic('D-002');
      assert.deepEqual([open.state, archived.state, archived.lastCheck], ['building', 'built', null], 'nothing is left to do, and it is no check');
    });
    await check('approved, archived, restored as done, back to review: it stays', async () => {
      const { id } = await finish(whole('matches'));
      await act(id, 'approve', { actor: 'user' });
      for (const body of [{ status: 'archived' }, { status: 'done' }, { status: 'review', adminOverride: true, reason: 'x' }]) {
        await put(id, body);
        assert.equal((await topic()).lastCheck.task, id, JSON.stringify(body));
      }
    });
    await check('what an earlier FlowBoard version leaves on a task it opened, or gave another topic, does not count', async () => {
      const [before] = [(await topic()).lastCheck.task];
      for (const change of ["'$.flowboard.status', 'in-progress'", "'$.flowboard.design.topic', 'D-002'"]) {
        const { id } = await finish(whole('matches'));
        const db = new Database(app.cacheDbPath);
        try { db.exec(`UPDATE tasks_current SET metadata = json_set(metadata, ${change}) WHERE json_extract(metadata, '$.flowboard.id') = '${id}'`); } finally { db.close(); }
        await put(id, { title: 'Read again' });
        assert.notEqual((await app.task(id)).designCheck?.result, 'matches', change);
        assert.equal((await topic()).lastCheck.task, before, change);
      }
    });
    await check('completing again without a result does not keep the old one', async () => {
      const { id } = await finish(whole('matches'));
      await reopen(id);
      assert.equal((await complete(id)).task.designCheck.result, 'unchecked');
      assert.notEqual((await topic()).lastCheck?.task, id);
      // A parent nobody claimed can be completed anew from review, without being opened.
      const { parent, subtasks: [sub] } = await app.ok('POST', app.tasks, { parent: { title: 'P', status: 'open', design: { topic: 'D-001' } }, subtasks: [{ title: 'S', status: 'open' }] });
      await act(sub.id, 'claim');
      await complete(sub.id);
      await complete(parent.id, whole('matches')(1));
      await act(parent.id, 'approve', { actor: 'user' });
      await put(parent.id, { status: 'review', adminOverride: true, reason: 'x' });
      assert.equal((await topic()).lastCheck.task, parent.id);
      assert.equal((await complete(parent.id)).task.designCheck.result, 'unchecked');
      assert.notEqual((await topic()).lastCheck?.task, parent.id);
    });
  });
}

async function moving() {
  console.log('# 6. moving, deleting, restarting');
  let copy;
  try {
    await withProject(async app => {
      const { act, create, finish, put, topic, task, ok, tasks, open } = app;
      const whole = version => ({ result: 'matches', version, note: 'x', scope: 'topic' });
      const last = async (id = 'D-001') => { const { lastCheck, state } = await topic(id); return [lastCheck?.task ?? null, state]; };

      await check('another parent gives it another id: the check follows', async () => {
        const parent = await create('Parent', {});
        const { id } = await finish(whole);
        const moved = (await ok('POST', `${tasks}/${id}/parent`, { parentId: parent.id })).task;
        assert.deepEqual([moved.designCheck.result, await last()], ['matches', [moved.id, 'checked']]);
      });
      await check('in the trash it still counts, and is gone once that is emptied; a trashed task alone is no task of a topic', async () => {
        const [before] = await last();
        const { id } = await finish(whole);
        await put(id, { trashedAt: new Date().toISOString() });
        assert.deepEqual(await last(), [id, 'checked']);
        await ok('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' });
        assert.deepEqual(await last(), [before, 'checked']);
        const other = await create('Other', { design: { topic: 'D-002' } });
        assert.deepEqual(await last('D-002'), [null, 'building']);
        await put(other.id, { trashedAt: new Date().toISOString() });
        assert.deepEqual(await last('D-002'), [null, 'draft']);
      });
      await check('moved to another project: result and check go with the reference, an open question comes along', async () => {
        const [before] = await last();
        const { id, question } = await finish(version => ({ ...whole(version), result: 'deviates' }));
        const { task: moved } = await ok('POST', `${tasks}/${id}/move`, { toProject: 'other' });
        assert.deepEqual([moved.design, moved.designCheck, await last()], [null, null, [before, 'checked']]);
        const [asked] = await app.questions('other');
        assert.deepEqual([asked.id, asked.taskId, asked.design.project], [question.id, moved.id, 'p']);
      });
      await check('another topic, or none: the result goes with the reference; another version leaves it', async () => {
        const [before] = await last();
        for (const design of [{ topic: 'D-002' }, null]) {
          const { id } = await finish(whole);
          assert.equal((await put(id, { design: { topic: 'D-001', version: 1 } })).designCheck.result, 'matches');
          await put(id, { title: 'Renamed' });
          assert.equal((await last())[0], id);
          assert.equal((await put(id, { design })).designCheck?.result, design ? 'unchecked' : undefined);
          assert.equal((await last())[0], before);
        }
      });
      await check('a subtask that inherited its topic keeps what it checked, whatever the parent refers to later', async () => {
        const { parent, subtasks } = await ok('POST', tasks, { parent: { title: 'P', status: 'open' }, subtasks: [{ title: 'S', status: 'open' }, { title: 'T', status: 'open' }] });
        for (const { id } of subtasks) await act(id, 'claim');
        await put(parent.id, { design: { topic: 'D-001', version: 1 } });
        const answers = [];
        for (const { id } of subtasks) answers.push((await app.complete(id, { result: 'deviates', version: 1, scope: 'topic', note: 'x' })).task);
        const own = { topic: 'D-001', version: 1, pinned: false };
        assert.deepEqual(answers.map(t => t.design), [own, own]);
        const [id, second] = subtasks.map(t => t.id);
        for (const design of [{ topic: 'D-002' }, null]) {
          await put(parent.id, { design });
          assert.deepEqual([(await task(id)).design, (await task(id)).designCheck.topic, (await last())[0]], [own, 'D-001', second]);
        }
        // Letting go of its own reference ends it, also while the parent has the same topic.
        await put(parent.id, { design: { topic: 'D-001' } });
        const cleared = await put(second, { design: null });
        assert.deepEqual([cleared.design.inheritedFrom, cleared.designCheck.result, (await last())[0]], [parent.id, 'unchecked', id]);
        assert.equal((await put(second, { design: { topic: 'D-001' } })).designCheck.result, 'unchecked', 'nor does it come back with the reference');
        await put(id, { trashedAt: new Date().toISOString() });
        await ok('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' });
      });
      await check('workflows/handoff completes without a result: unchecked, and the next task has none', async () => {
        const { id } = await create('First');
        await act(id, 'claim');
        const { completedTask, followOnTask } = await ok('POST', '/workflows/handoff', { project: 'p', fromTaskId: id, title: 'Next' });
        assert.deepEqual([completedTask.designCheck.result, followOnTask.designCheck], ['unchecked', null]);
      });
      await check('a project bundle with such tasks can still be made', async () => {
        const answer = await app.api('GET', '/projects/p/export?includeHistory=true');
        assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
      });

      const { id } = await finish(whole);
      const deviating = await finish({ result: 'deviates', version: 1, note: 'x' });
      const expected = { checked: await topic(), task: await task(id), open: await open(deviating.id), id };
      const older = await finish(whole);
      const switched = await finish(whole);
      const again = await finish(whole);
      copy = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-feedback-copy-'));
      const db = new Database(app.dbPath);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
      const cache = new Database(app.cacheDbPath);
      cache.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      cache.close();
      fs.cpSync(app.tempRoot, copy, { recursive: true });
      // An earlier FlowBoard version opened one task, gave the other another topic, and
      // knew nothing of their results.
      const reopened = new Database(path.join(copy, path.basename(app.cacheDbPath)));
      reopened.exec(`UPDATE tasks_current SET status = 'in_progress', metadata = json_set(metadata, '$.flowboard.status', 'in-progress') WHERE json_extract(metadata, '$.flowboard.id') = '${older.id}'`);
      reopened.exec(`UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.design.topic', 'D-002') WHERE json_extract(metadata, '$.flowboard.id') = '${switched.id}'`);
      reopened.close();
      // It opened a third one and completed it again. The result went along unread.
      const events = new Database(path.join(copy, path.basename(app.dbPath)));
      for (const status of ['in-progress', 'review']) {
        await new Promise(resolve => setTimeout(resolve, 5));
        events.prepare(`INSERT INTO events (event_id, task_id, type, data, timestamp)
          SELECT ?, task_id, type, json_set(data, '$.new_value.flowboard.status', ?), ? FROM events
          WHERE type = 'task_updated' AND json_extract(data, '$.new_value.flowboard.id') = '${again.id}' ORDER BY id DESC LIMIT 1`)
          .run(`again-${status}`, status, new Date().toISOString());
      }
      events.close();
      moving.expected = { ...expected, again: again.id, deviating: deviating.id, older: older.id, switched: switched.id };
    });
    await withProject(async app => {
      await check('a task an earlier version opened again has no result any more, and the check before it counts', async () => {
        const { older, id } = moving.expected;
        const { designCheck, status } = await app.task(older);
        assert.deepEqual([status, designCheck, (await app.topic()).lastCheck.task], ['in-progress', null, id]);
      });
      await check('nor has one that an earlier version opened and completed again: the result is not of that completion', async () => {
        const { again, id } = moving.expected;
        const { designCheck, status } = await app.task(again);
        assert.deepEqual([status, designCheck.result, designCheck.version, (await app.topic()).lastCheck.task], ['review', 'unchecked', null, id]);
        assert.equal((await app.act(again, 'approve', { actor: 'user' })).task.designCheck.result, 'unchecked', 'also after it was approved');
      });
      await check('nor does it come to count again, with the status or with the topic', async () => {
        const { older, switched, id } = moving.expected;
        assert.equal((await app.task(switched)).designCheck.result, 'unchecked');
        assert.equal((await app.put(older, { status: 'review' })).designCheck.result, 'unchecked');
        assert.equal((await app.put(switched, { design: { topic: 'D-001' } })).designCheck.result, 'unchecked');
        const { lastCheck, state } = await app.topic();
        assert.deepEqual([lastCheck.task, state], [id, 'building'], 'the other one is open');
        await app.act(older, 'reject', { actor: 'user', reason: 'x' });
        await app.act(older, 'claim');
        assert.equal((await app.complete(older, { result: 'matches', version: 1, note: 'x' })).task.designCheck.result, 'matches', 'a new result counts');
      });
      await check('all of it is there after a restart, and a checked version is still held', async () => {
        const { checked, task, open, id, deviating } = moving.expected;
        const now = await app.topic();
        assert.deepEqual([now.state, now.lastCheck], [checked.state, checked.lastCheck]);
        assert.deepEqual((await app.task(id)).designCheck, task.designCheck);
        assert.deepEqual(await app.open(deviating), open);
        await app.act(deviating, 'reject', { actor: 'user', reason: 'x' });
        await app.act(deviating, 'claim');
        await app.complete(deviating, { result: 'deviates', version: 1, note: 'y' });
        assert.equal((await app.open(deviating)).length, 1);
      });
    }, { restartFrom: copy });
  } finally {
    if (copy) fs.rmSync(copy, { recursive: true, force: true });
  }
}

async function many() {
  console.log('# 7. many topics and tasks');
  const { standings, addStandings, topicState } = designState;
  await check('the state of a topic, case by case', () => {
    const state = (version, result, checked, { hasTask = true, same = false, status = 'open' } = {}) => topicState({ hasTask, tasks: hasTask ? [{ id: 'T-1', status, since: 'a' }] : [], lastCheck: result && { result, version: checked, at: 'b' } }, version, () => same);
    assert.equal(state(1, null, null, { hasTask: false }), 'draft');
    assert.equal(state(1, null), 'building');
    assert.equal(state(2, 'matches', 2, { hasTask: false }), 'checked');
    assert.equal(state(2, 'matches', 1), 'changed');
    assert.equal(state(3, 'matches', 1, { same: true }), 'checked');
    assert.equal(state(2, 'deviates', 2), 'checked', 'compared all the same');
    assert.equal(state(2, 'unchecked', 2), 'building');
    assert.equal(state(null, 'matches', 2), 'building', 'nobody knows which version is the current one');
    assert.equal(state(2, 'matches', null), 'building');
    assert.equal(state(1, 'matches', 2, { same: true }), 'building', 'a version above the one that is shown');
    for (const status of ['review', 'done', 'archived']) assert.equal(state(1, null, null, { status }), 'built');
    for (const status of ['backlog', 'open', 'in-progress']) assert.equal(state(1, null, null, { status }), 'building');
  });
  await check('tasks are read before the topics, and versions that cannot be compared count by their numbers', async () => {
    const order = [];
    const lastCheck = { version: 1, result: 'matches', task: 'T-1', agent: 'a', at: 'x' };
    await withDesignApp(async app => {
      app.write('D-001-t.md', '# T\n');
      const { body: { revision } } = await app.api('GET', '/D-001');
      await app.api('PUT', '/D-001', { content: '# U\n', expectedRevision: revision });
      app.versions.sameText = () => { throw Object.assign(new Error('locked'), { code: 'VERSIONS_UNAVAILABLE' }); };
      for (const url of ['', '/D-001', '/D-001?version=1']) {
        order.length = 0;
        const { status, body } = await app.api('GET', url);
        assert.deepEqual([status, (body.topics?.[0] || body).state, order[0], order.includes('topic')], [200, 'changed', 'tasks', true], url);
      }
    }, { onResolve: () => order.push('topic'), taskStandings: () => { order.push('tasks'); return new Map([['D-001', { hasTask: true, lastCheck }]]); } });
  });
  await check('500 topics and 5,000 tasks: a few milliseconds, and never long in one go', () => withDesignApp(async app => {
    const ids = Array.from({ length: 500 }, (_, i) => `D-${String(i + 1).padStart(3, '0')}`);
    const bytes = Buffer.from(`# T\n\n${'x'.repeat(10000)}`);
    for (const id of ids) for (const revision of ['a', 'b', 'a']) app.versions.save('p', id, { before: { bytes, revision: 'a' }, after: { bytes: Buffer.concat([bytes, Buffer.from(revision + Math.random())]), revision }, write() {} });
    const last = ids.map(id => app.versions.latest('p', id).version);
    const tasks = Array.from({ length: 5000 }, (_, i) => {
      const design = { topic: ids[i % 500], version: 1, pinned: true };
      return { id: `T-${i}`, trashedAt: null, design, designCheck: { topic: design.topic, version: 1, result: 'matches', scope: 'topic', agent: 'a', at: new Date(i).toISOString() } };
    });
    const from = performance.now();
    const known = standings(tasks);
    const counted = performance.now() - from;
    let longest = 0, since = performance.now();
    const beat = setInterval(() => { longest = Math.max(longest, performance.now() - since); since = performance.now(); }, 1);
    const topics = await addStandings(ids.map((id, i) => ({ id, version: last[i] })), known, (...asked) => app.versions.sameText('p', ...asked));
    await new Promise(resolve => setTimeout(resolve, 5));
    clearInterval(beat);
    const took = performance.now() - from;
    assert.equal(topics[7].lastCheck.task, 'T-4507', 'the newest');
    assert.ok(topics.every(t => ['checked', 'changed'].includes(t.state)));
    console.log(`     counting ${counted.toFixed(1)} ms, all of it ${took.toFixed(1)} ms, longest without a break ${longest.toFixed(1)} ms`);
    assert.ok(took < 1000 && longest < 200);
  }));
}

async function newerVersions() {
  console.log('# 8. a version of the topic that is newer than the result');
  await withProject(async app => {
    const { act, complete, create, change, comments, open, reopen, task, topic, ok, tasks } = app;
    const claimed = async title => { const { id } = await create(title); await act(id, 'claim'); return id; };
    const names = comment => /has changed/.test(comment.message);
    // Claimed at version 1, then the topic goes on.
    const ids = {};
    for (const title of ['matches', 'deviates', 'bare', 'unchecked', 'silent', 'none', 'failing', 'blind']) ids[title] = await claimed(title);
    assert.equal(await change('Two.'), 2);
    const said = changedSince(1, 2);

    await check('the comment that is written anyway says it, in one sentence of the server beside the quoted note', async () => {
      const { warnings } = await complete(ids.matches, { result: 'matches', version: 1, note: 'Test 4' });
      const [comment, ...more] = await comments(ids.matches);
      assert.deepEqual([more, comment.kind, comment.design.version], [[], 'comment', 1]);
      assert.equal(comment.message, `The result of this task matches the design (D-001, version 1).\n\n${said}\n\nThe agent reports:\n> Test 4`);
      assert.deepEqual(warnings, [said]);
    });
    await check('so does the question about a deviation, with and without a note; there is no other question', async () => {
      for (const [id, note] of [[ids.deviates, 'No date.'], [ids.bare, undefined]]) {
        const { warnings, question } = await complete(id, { result: 'deviates', version: 1, note });
        const [asked, ...more] = await open(id);
        assert.deepEqual([asked.id, more, (await comments(id)).length], [question.id, [], 1]);
        assert.ok(asked.message.includes(`Should the design change, or the result?\n\n${said}`), asked.message);
        assert.equal(warnings.filter(w => w === said).length, 1);
      }
    });
    await check('where there would be no comment there is one, and no question; result and status are as without it', async () => {
      for (const [id, result] of [[ids.unchecked, 'unchecked'], [ids.silent, 'matches']]) {
        const answer = await complete(id, { result, version: 1 });
        const [comment, ...more] = await comments(id);
        assert.deepEqual([more, comment.kind, comment.author, comment.design.result, comment.design.version], [[], 'comment', AGENT, result, 1]);
        assert.ok(comment.message.endsWith(`(D-001, version 1).\n\n${said}`), comment.message);
        assert.equal((await open(id)).length, 0);
        assert.ok(answer.warnings.includes(said) && answer.question === undefined);
        assert.deepEqual(Object.keys(answer).sort(), ['ok', 'task', 'warnings']);
        const { at, ...check } = answer.task.designCheck;
        assert.deepEqual([check, answer.task.status], [{ topic: 'D-001', version: 1, result, scope: 'task', agent: AGENT }, 'review']);
      }
      assert.equal((await topic()).state, 'building');
    });
    await check('completed again, with or without being opened: no second comment that says only that', async () => {
      await reopen(ids.unchecked);
      assert.deepEqual((await complete(ids.unchecked, { result: 'unchecked', version: 1 })).warnings, [said]);
      assert.equal((await comments(ids.unchecked)).filter(names).length, 1);
      // A parent nobody claimed can be completed anew from review, without being opened.
      const { parent, subtasks: [sub] } = await ok('POST', tasks, { parent: { title: 'P', status: 'open', design: { topic: 'D-001' } }, subtasks: [{ title: 'S', status: 'open' }] });
      await act(sub.id, 'claim');
      await complete(sub.id);
      const again = async () => {
        if ((await task(parent.id)).designCheck?.agent) { // it was completed before
          await act(parent.id, 'approve', { actor: 'user' });
          await app.put(parent.id, { status: 'review', adminOverride: true, reason: 'x' });
        }
        return complete(parent.id, { result: 'unchecked', version: 1 });
      };
      for (let i = 0; i < 3; i++) assert.ok((await again()).warnings.includes(said));
      assert.equal((await comments(parent.id)).filter(names).length, 1);
      // What is newer by then is new.
      assert.equal(await change('Three.'), 3);
      await again();
      assert.deepEqual((await comments(parent.id)).filter(names).map(c => c.message.split('\n').at(-1)), [said, changedSince(1, 3)]);
    });
    await check('nothing is said for the current version, for the same text, without a version or without `design`', async () => {
      const quiet = async (design, id) => {
        const { warnings = [] } = await complete(id, design);
        assert.ok(!warnings.some(w => /has changed/.test(w)) && !(await comments(id)).some(names), `${JSON.stringify(design)}: ${warnings}`);
      };
      const { version } = await topic();
      await quiet({ result: 'unchecked', version }, await claimed('Current'));
      await quiet({ result: 'unchecked', version: 77 }, await claimed('Unknown'));
      await quiet(undefined, ids.none);
      // One version too many: the next one has the text of the one before, but for white space.
      const before = fs.readFileSync(app.file, 'utf8');
      const same = await claimed('Same');
      await change('Never written.');
      fs.writeFileSync(app.file, `${before}\n\n`);
      assert.ok((await topic()).version > version);
      await quiet({ result: 'unchecked', version }, same);
      // The control: version 1 says something else than the current one.
      const id = await claimed('Control');
      assert.ok((await complete(id, { result: 'unchecked', version: 1 })).warnings.includes(changedSince(1, (await topic()).version)));
    });
    await check('an edit of the file that nobody has read yet counts, and the reported version keeps its text', async () => {
      fs.writeFileSync(app.file, LOANS('Seen by the agent.'));
      const { version } = await topic();
      const id = await claimed('Unread');
      fs.writeFileSync(app.file, LOANS('Seen by nobody.'));
      assert.deepEqual((await complete(id, { result: 'unchecked', version })).warnings, [changedSince(version, version + 1)]);
      assert.match((await topic('D-001', `?version=${version}`)).content, /Seen by the agent/);
    });
    await check('the history refuses it, or the versions cannot be reached: completed all the same, and quickly', async () => {
      const current = (await topic()).version;
      const { task: done, warnings } = await app.refusing('1', () => complete(ids.failing, { result: 'unchecked', version: 1 }));
      assert.deepEqual([done.status, done.designCheck.result], ['review', 'unchecked']);
      assert.ok(has(warnings, /its history was not written/) && warnings.includes(changedSince(1, current)), `${warnings}`);
      app.sql('ALTER TABLE design_versions RENAME COLUMN content TO hidden');
      try {
        const from = performance.now();
        const answer = await complete(ids.blind, { result: 'matches', version: 1 });
        assert.ok(performance.now() - from < 500);
        assert.equal(answer.task.status, 'review');
        assert.ok(!has(answer.warnings, /has changed/) && !(await comments(ids.blind)).some(names), `${answer.warnings}`);
      } finally { app.sql('ALTER TABLE design_versions RENAME COLUMN hidden TO content'); }
      assert.equal((await task(ids.blind)).designCheck.result, 'matches');
    });
  });
  await check('the question asked at the start is the one there was before: without the newer version', async () => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-feedback-newer-'));
    try {
      let id, later;
      await withProject(async app => {
        ({ id } = await app.create('Unasked'));
        await app.act(id, 'claim');
        ({ id: later } = await app.create('Later'));
        await app.act(later, 'claim');
        await app.change('Two.');
        const { warnings } = await app.refusing("json_extract(NEW.data, '$.kind') = 'question'", () => app.complete(id, { result: 'deviates', version: 1, note: 'x' }));
        assert.ok(warnings.includes(changedSince(1, 2)) && has(warnings, /Post it yourself/), `${warnings}`);
        fs.cpSync(app.tempRoot, state, { recursive: true });
      });
      await withProject(async app => {
        for (let i = 0; i < 40 && !(await app.open(id)).length; i++) await new Promise(resolve => setTimeout(resolve, 25));
        const [asked] = await app.open(id);
        assert.match(asked.message, /deviates from the design.*\n\nFlowBoard was stopped before the note/);
        assert.ok(!/has changed/.test(asked.message), asked.message);
        // Also the first request after a start says it: nothing has read a topic yet.
        assert.deepEqual((await app.complete(later, { result: 'unchecked', version: 1 })).warnings, [changedSince(1, 2)]);
      }, { restartFrom: state });
    } finally { fs.rmSync(state, { recursive: true, force: true }); }
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  await completing();
  await versionsNamed();
  await deviations();
  await outages();
  await locked();
  await interrupted();
  await checking();
  await moving();
  await many();
  await newerVersions();
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
