'use strict';

/**
 * T-543-17: what waits for the user on a design topic is settled with one request.
 * The decision is in the file once, whatever fails and however often it is sent, the
 * rest of the file stays as it is, and the task has the answer.
 *
 * Run: node test-design-answers.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { withDesignApp } = require('./test-support/design-app.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

process.exitCode = 1; // until the end is reached

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack.slice(0, 2500)}`); }
}

const today = () => new Date().toISOString().slice(0, 10); // as every date FlowBoard writes
const AGENT = 'worker';
const LOANS = `# Loans

Volunteers see at any time which tool is out.

## Behavior

- A loan takes fourteen days.

## Parts

### Loan

One tool, one member.

## Decisions

### Counter only

2026-03-02, library team. No loans by mail.

## Assumptions

- 2026-03-10, planner: A member can have several loans. Nobody counts them.
- 2026-03-11, planner: Tools are never sold.

## Open questions

### Who may extend a loan?

The member, or only a volunteer?

- concerns: [Loan](#loan)

### May a loan start early?
`;

/** Lines that are only in the one or only in the other text, in their order. */
function difference(before, after) {
  const [a, b] = [before, after].map(text => text.split('\n'));
  const rows = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
  const [removed, added] = [[], []];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (i >= a.length || (j < b.length && rows[i][j + 1] >= rows[i + 1][j])) added.push(b[j++]);
    else removed.push(a[i++]);
  }
  return { removed: removed.filter(Boolean), added: added.filter(Boolean) };
}

const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

/** A dashboard with the project `p` and its topic D-001. */
async function withProject(fn, { restartFrom, faultFile } = {}) {
  await withIsolatedDashboard(async (server) => {
    const { api, projectsDir } = server;
    const ok = async (method, url, body) => {
      const answer = await api(method, url, body);
      assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body;
    };
    const tasks = '/projects/p/tasks';
    const app = {
      ...server, ok, tasks,
      file: path.join(projectsDir, 'p', 'design', 'D-001-loans.md'),
      text: () => fs.readFileSync(app.file, 'utf8'),
      topic: (id = 'D-001') => ok('GET', `/projects/p/design/${id}`),
      list: () => ok('GET', '/projects/p/design'),
      task: async id => (await ok('GET', `${tasks}/${id}`)).task,
      comments: async id => (await ok('GET', `${tasks}/${id}/comments`)).comments,
      answers: async id => (await app.comments(id)).filter(({ kind }) => kind === 'answer'),
      questions: async () => (await ok('GET', '/projects/p/questions?limit=100')).questions,
      act: (id, action, body = {}) => ok('POST', `${tasks}/${id}/${action}`, { agent: AGENT, ...body }),
      send: (body, topic = 'D-001') => api('POST', `/projects/p/design/${topic}/answers`, body),
      settle: async (body, topic) => {
        const { revision } = await app.topic(topic);
        const answer = await app.send({ expectedRevision: revision, ...body }, topic);
        assert.equal(answer.status, 200, JSON.stringify(answer.body));
        return answer.body;
      },
      write: text => fs.writeFileSync(app.file, text),
      // A task that built something else. Resolves to `{ id, question }`.
      deviate: async (note = 'Loans take 21 days.\nThe page says 14.', { title = 'Lend a tool', design = {}, scope } = {}) => {
        const { task } = await ok('POST', tasks, { title, description: 'One step.', status: 'open', design: { topic: 'D-001', ...design } });
        const { version } = (await app.act(task.id, 'claim')).task.design;
        const { question } = await app.act(task.id, 'complete', { design: { result: 'deviates', version, note, scope } });
        return { id: task.id, question: question.id };
      },
      trash: id => ok('PUT', `${tasks}/${id}`, { trashedAt: new Date().toISOString() }),
      emptyTrash: () => ok('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' }),
    };
    if (!restartFrom) {
      await ok('POST', '/projects', { name: 'p' });
      await ok('POST', '/projects/p/design', { title: 'Loans', content: LOANS });
    }
    await fn(app);
  }, {
    prefix: 'flowboard-answers-',
    env: faultFile ? { NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile } : {},
    prepare: (paths) => { if (restartFrom) fs.cpSync(restartFrom, paths.tempRoot, { recursive: true }); },
  });
}

async function settling() {
  console.log('# 1. every kind of answer');
  await withProject(async (app) => {
    const { settle, topic, text, task, answers, questions, list, deviate } = app;
    await check('list and page name what waits: deviations, assumptions, open questions, and the revision to answer with', async () => {
      const { id, question } = await deviate('Loans take 21 days.\n\n> The page says 14.', { design: { element: 'loan' } });
      const page = await topic();
      const { topics: [entry], deviations } = await list();
      assert.deepEqual([entry.deviations, entry.assumptions, entry.openQuestions, entry.revision], [page.deviations, page.assumptions, page.openQuestions, page.revision]);
      const [{ at, ...deviation }] = page.deviations;
      assert.deepEqual(deviation, {
        id: question, topic: 'D-001', version: 1, scope: 'task', element: 'loan', agent: AGENT, note: 'Loans take 21 days.\n\n> The page says 14.', screenshots: [],
        task: { id, title: 'Lend a tool', status: 'review', sharesId: false }, finished: true, keptClosed: null,
      });
      assert.ok(Date.parse(at));
      assert.deepEqual([page.deviations.length, page.assumptions.length, page.openQuestions.length, deviations], [1, 2, 2, []]);
      assert.deepEqual((await questions()).map(q => q.id), [question], 'GET /questions has the same one');
    });
    await check('accept: a dated decision with task and part, and an answer on the task; the task stays as it is', async () => {
      const before = text();
      const [deviation] = (await topic()).deviations;
      const answer = await settle({ kind: 'accept', target: deviation.id });
      const { removed, added } = difference(before, text());
      assert.deepEqual(removed, []);
      assert.deepEqual(added, [
        `### Accepted as built in ${deviation.task.id}: Lend a tool`,
        `${today()}, user. What ${deviation.task.id} built counts, also where this topic says something else. The agent compared it with version 1 and reported:`,
        'Loans take 21 days.', '\\> The page says 14.', '- concerns: [Loan](#loan)',
      ]);
      const page = await topic();
      const decision = page.elements.find(({ id }) => id === answer.decision.id);
      assert.deepEqual([decision.kind, decision.relations, answer.version, page.version], ['decision', [{ label: 'concerns', name: 'Loan', target: '#loan' }], 2, 2]);
      assert.deepEqual([page.deviations, page.warnings, await questions()], [[], [], []]);
      const [said] = await answers(deviation.task.id);
      assert.equal(said.questionId, deviation.id);
      assert.match(said.message, /counts: the design has it as a decision now \(D-001, version 2, “Accepted as built in T-\d+: Lend a tool”\)\./);
      assert.deepEqual([(await task(deviation.task.id)).status, answer.task.status], ['review', 'review']);
    });
    await check('confirm: the assumption is a decision, in its own words, and no assumption any more', async () => {
      const before = text();
      const [{ id }] = (await topic()).assumptions;
      const answer = await settle({ kind: 'confirm', target: id });
      const { removed, added } = difference(before, text());
      assert.deepEqual(removed, ['- 2026-03-10, planner: A member can have several loans. Nobody counts them.']);
      assert.deepEqual(added, [
        '### A member can have several loans', `${today()}, user. This was an assumption, now it is decided:`,
        '2026-03-10, planner: A member can have several loans. Nobody counts them.',
      ]);
      assert.deepEqual([answer.decision, answer.version], [{ id: 'a-member-can-have-several-loans', title: 'A member can have several loans' }, 2]);
    });
    await check('decide: the answer takes the place of the assumption', async () => {
      const before = text();
      const [{ id }] = (await topic()).assumptions;
      await settle({ kind: 'decide', target: id, text: 'Old tools are sold once a year.' });
      const { removed, added } = difference(before, text());
      assert.deepEqual(removed, ['- 2026-03-11, planner: Tools are never sold.']);
      assert.deepEqual(added, ['### Instead of “Tools are never sold”', `${today()}, user. Old tools are sold once a year.`]);
      assert.deepEqual((await topic()).assumptions, []);
    });
    await check('answer: the question is a decision with date and answer, and links to it still lead there', async () => {
      const before = text();
      await settle({ kind: 'answer', target: 'who-may-extend-a-loan', text: 'Only a volunteer.' });
      const { removed, added } = difference(before, text());
      assert.deepEqual(added.filter(line => !removed.includes(line)), [`${today()}, user. Only a volunteer.`]);
      const page = await topic();
      assert.deepEqual(page.openQuestions.map(({ id }) => id), ['may-a-loan-start-early']);
      const decision = page.elements.find(({ id }) => id === 'who-may-extend-a-loan');
      assert.deepEqual([decision.kind, decision.relations.length, decision.text.startsWith(`${today()}, user. Only a volunteer.`)], ['decision', 1, true]);
      assert.deepEqual(page.warnings, []);
      assert.ok(before.split('\n').filter(Boolean).every(line => text().includes(line)), 'no line is lost');
    });
    await check('reopen: the task goes back to work with the reason, the file stays', async () => {
      const { id, question } = await deviate();
      const before = text();
      const { body } = await app.send({ kind: 'reopen', target: question, text: 'Members were told\nfourteen days.' });
      assert.deepEqual([body.ok, body.reopened, body.task.status, body.task.workState], [true, true, 'in-progress', 'working']);
      assert.equal(text(), before);
      const [said] = await answers(id);
      assert.match(said.message, /^The design stays as it is \(D-001, version \d+\)\. This task goes back to work \(review -> in-progress\)\.\n\nReason: Members were told\nfourteen days\.$/);
      assert.deepEqual([(await topic()).deviations, await questions()], [[], []]);
    });
    await check('a project bundle keeps the reason as a comment, and nothing of the design results', async () => {
      const all = JSON.stringify((await app.api('GET', '/projects/p/export?includeHistory=true')).body);
      assert.match(all, /Reason: Members were told/);
      assert.ok(!all.includes('"answer":"reopen"') && !all.includes('Loans take 21 days.\\nThe page'), 'neither the structure nor the report');
    });
    await check('a deviation of the whole topic names no part, and one from a part that is gone says so', async () => {
      const whole = await deviate('Nothing fits.', { title: 'Check it all', design: { element: 'loan' }, scope: 'topic' });
      await settle({ kind: 'accept', target: whole.question });
      const gone = await deviate('No page for it.', { title: 'Counter', design: { element: 'loan' } });
      app.write(text().replace('### Loan\n', '### Lending\n').replace(/\(#loan\)/g, '(#lending)'));
      const known = (await topic()).warnings;
      await settle({ kind: 'accept', target: gone.question });
      const page = await topic();
      assert.deepEqual(page.warnings, known);
      const entry = name => page.elements.find(({ title }) => title.endsWith(name));
      assert.deepEqual([entry(': Check it all').relations, entry(': Counter').relations], [[], []]);
      assert.match(entry(': Counter').text, /It was about the part “loan”, which this topic no longer has\./);
    });
  });
}

async function reopening() {
  console.log('# 2. sending a task back');
  await withProject(async (app) => {
    const { api, ok, act, deviate, send, task, answers, tasks, topic, trash, emptyTrash, settle, questions } = app;
    const reopen = question => send({ kind: 'reopen', target: question, text: 'Fourteen days, please.' });

    await check('whoever takes it next gets the reason with claim, start and handoff, until it is completed again', async () => {
      const { id, question } = await deviate();
      await act(id, 'approve', { actor: 'user' });
      assert.equal((await task(id)).status, 'done');
      const { body } = await reopen(question);
      assert.deepEqual([body.task.status, body.task.completed, body.reopened], ['in-progress', null, true], 'also when it was approved');
      const { assignment } = await act(id, 'claim');
      assert.deepEqual([assignment.sentBack.topic, assignment.sentBack.reason, assignment.sentBack.project], ['D-001', 'Fourteen days, please.', undefined]);
      const started = await ok('POST', '/workflows/start', { agent: AGENT, project: 'p' });
      assert.equal(started.assignment.sentBack.reason, 'Fourteen days, please.');
      const handoff = await ok('GET', `${tasks}/${id}/handoff?agentId=${AGENT}`);
      assert.match(handoff, /## Sent Back by the User\n[^\n]*design topic `D-001`[^\n]*\n> Fourteen days, please\./);
      await act(id, 'complete', { design: { result: 'matches', version: 1, note: 'test 4' } });
      await act(id, 'reject', { actor: 'user', reason: 'typo' });
      assert.equal((await act(id, 'claim')).assignment.sentBack, undefined);
      await act(id, 'complete', {});
    });
    await check('the reason names its topic, also if the task refers to another one or to none by now, or is in another project', async () => {
      await ok('POST', '/projects/p/design', { title: 'Members' });
      for (const design of [{ topic: 'D-002' }, null]) {
        const { id, question } = await deviate();
        await reopen(question);
        await ok('PUT', `${tasks}/${id}`, { design });
        const { assignment } = await act(id, 'claim');
        assert.deepEqual([assignment.design?.topic ?? null, assignment.sentBack.topic, assignment.sentBack.reason], [design?.topic ?? null, 'D-001', 'Fourteen days, please.']);
        assert.match(await ok('GET', `${tasks}/${id}/handoff?agentId=${AGENT}`), /deviated from design topic `D-001`[^\n]*\n> Fourteen days, please\./);
        await act(id, 'complete', {});
      }
      await ok('POST', '/projects', { name: 'away' });
      const { id, question } = await deviate();
      await reopen(question);
      const { task: moved } = await ok('POST', `${tasks}/${id}/move`, { toProject: 'away' });
      const { assignment } = await ok('POST', `/projects/away/tasks/${moved.id}/claim`, { agent: AGENT });
      assert.deepEqual([assignment.sentBack.project, assignment.sentBack.topic, assignment.design], ['p', 'D-001', null]);
    });
    await check('another agent has it already: it keeps it, and the answer is there', async () => {
      const { id, question } = await deviate();
      await act(id, 'reject', { actor: 'user', reason: 'again' });
      await ok('POST', `${tasks}/${id}/release`, { agent: AGENT, force: true });
      const { task: held } = await ok('POST', `${tasks}/${id}/claim`, { agent: 'second' });
      assert.equal((await topic()).deviations.find(({ id: q }) => q === question).finished, false);
      const { body } = await reopen(question);
      assert.deepEqual([body.reopened, body.task.agent, body.task.leaseUntil, body.task.status], [false, 'second', held.leaseUntil, 'in-progress']);
      assert.match((await answers(id))[0].message, /^The design stays as it is \(D-001, version 1\)\.\n\nReason: /);
      await ok('POST', `${tasks}/${id}/complete`, { agent: 'second' });
    });
    await check('archived: it goes back to work; together with its parent it cannot, and says why', async () => {
      const { id, question } = await deviate();
      await act(id, 'approve', { actor: 'user' });
      await ok('PUT', `${tasks}/${id}`, { status: 'archived' });
      assert.equal((await reopen(question)).body.task.status, 'in-progress');
      await ok('PUT', `${tasks}/${id}`, { status: 'review' });

      const { task: parent } = await ok('POST', tasks, { title: 'Parent', description: 'Two steps.', status: 'open' });
      const { task: child } = await ok('POST', tasks, { title: 'Child', description: 'One step.', status: 'open', parentId: parent.id, design: { topic: 'D-001' } });
      await act(child.id, 'claim');
      const done = await act(child.id, 'complete', { design: { result: 'deviates', version: 1, note: 'other' } });
      await act(child.id, 'approve', { actor: 'user' });
      await act(parent.id, 'approve', { actor: 'user' });
      await ok('PUT', `${tasks}/${parent.id}`, { status: 'archived' });
      assert.equal((await topic()).deviations.find(({ id: q }) => q === done.question.id).keptClosed, 'archive');
      const refused = await reopen(done.question.id);
      assert.deepEqual([refused.status, refused.body.code], [409, 'TASK_NOT_REOPENABLE']);
      assert.match(refused.body.error, /archived together with its parent task/);
      await settle({ kind: 'accept', target: done.question.id });
      assert.equal((await task(child.id)).status, 'archived');
    });
    await check('a subtask brings its parent back to work, and the answer says so', async () => {
      const { task: parent } = await ok('POST', tasks, { title: 'Parent two', description: 'Two steps.', status: 'open' });
      const { task: child } = await ok('POST', tasks, { title: 'Child two', description: 'One step.', status: 'open', parentId: parent.id, design: { topic: 'D-001' } });
      await act(child.id, 'claim');
      const { question } = await act(child.id, 'complete', { design: { result: 'deviates', version: 1, note: 'other' } });
      assert.equal((await task(parent.id)).status, 'review');
      const { body } = await reopen(question.id);
      assert.deepEqual([body.parentUpdated.id, body.parentUpdated.status, (await task(parent.id)).status], [parent.id, 'in-progress', 'in-progress']);
    });
    await check('in the trash: it still waits here, not in GET /questions; only accept is left; gone once the trash is emptied', async () => {
      const [first, second] = [await deviate('One.', { title: 'First' }), await deviate('Two.', { title: 'Second' })];
      for (const { id } of [first, second]) await trash(id);
      assert.deepEqual((await topic()).deviations.map(({ id, keptClosed }) => [id, keptClosed]), [[second.question, 'trash'], [first.question, 'trash']]);
      assert.deepEqual(await questions(), []);
      const refused = await reopen(first.question);
      assert.deepEqual([refused.status, refused.body.code], [409, 'TASK_NOT_REOPENABLE']);
      await settle({ kind: 'accept', target: first.question });
      assert.ok((await task(first.id)).trashedAt);
      assert.equal((await answers(first.id)).length, 1);
      await emptyTrash();
      assert.deepEqual([(await topic()).deviations, (await app.list()).deviations], [[], []]);
      const late = await settleStatus(app, { kind: 'accept', target: second.question });
      assert.deepEqual([late.status, late.body.code], [404, 'POINT_NOT_FOUND']);
    });
    await check('its topic has no file any more: it is listed all the same, and can only go back to work', async () => {
      const { question, id } = await deviate('Three.', { title: 'Third' });
      const text = app.text();
      fs.rmSync(app.file);
      const { topics, deviations } = await app.list();
      assert.deepEqual([topics.filter(t => t.id === 'D-001'), deviations.map(d => [d.id, d.topic])], [[], [[question, 'D-001']]]);
      const page = await app.api('GET', '/projects/p/design/D-001');
      assert.deepEqual([page.status, page.body.code, page.body.deviations.map(d => d.id)], [404, 'TOPIC_NOT_FOUND', [question]]);
      const refused = await send({ kind: 'accept', target: question, expectedRevision: 'x' });
      assert.deepEqual([refused.status, refused.body.code], [404, 'TOPIC_NOT_FOUND']);
      assert.equal((await reopen(question)).status, 200);
      assert.equal((await task(id)).status, 'in-progress');
      app.write(text);
    });
    await check('a task that moved to another project leaves its deviation behind, also where that has a topic of the same number', async () => {
      await ok('POST', '/projects', { name: 'other' });
      await ok('POST', '/projects/other/design', { title: 'Something else' });
      const { id, question } = await deviate('Five.', { title: 'Moving' });
      await ok('POST', `${tasks}/${id}/move`, { toProject: 'other' });
      const { topics, deviations } = await ok('GET', '/projects/other/design');
      assert.deepEqual([topics[0].id, topics[0].deviations, deviations, (await topic()).deviations.some(d => d.id === question)], ['D-001', [], [], false]);
    });
  });

  // Two tasks with one id, as an earlier version could leave them (T-545).
  const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flowboard-answers-shared-'));
  try {
    const kept = path.join(scratch, 'kept');
    await withProject(async (app) => {
      const { id } = await app.deviate('Four.', { title: 'First of two' });
      await app.deviate('Five.', { title: 'Second of two' });
      await app.deviate('Six.', { title: 'Third of them' });
      fs.cpSync(app.tempRoot, kept, { recursive: true });
      const db = new (require('libsql'))(path.join(kept, 'flowboard-cache.db'));
      db.prepare("UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.id', ?) WHERE project = 'p'").run(id);
      db.close();
    });
    await withProject(async (app) => {
      await check('a task whose id is shared is named by its title only (T-545), and can be answered like any other', async () => {
        const shared = (await app.topic()).deviations.filter(({ task }) => task.sharesId);
        assert.equal(shared.length, 2);
        assert.ok(shared.every(({ task }) => /\.dup_/.test(task.id)));
        await app.settle({ kind: 'accept', target: shared[0].id });
        assert.match(app.text(), new RegExp(`### Accepted as built: ${shared[0].task.title}\n\n[^\n]+ What the task built counts`));
        assert.ok(!/T-\d|dup_/.test(app.text()));
        const { status, body } = await app.send({ kind: 'reopen', target: shared[1].id, text: 'As it was.' });
        assert.deepEqual([status, body.task.id, body.task.status, body.task.title], [200, shared[1].task.id, 'in-progress', shared[1].task.title]);
        assert.equal((await app.topic()).deviations.length, 1, 'the one that kept the id still waits');
      });
    }, { restartFrom: kept });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
const settleStatus = async (app, body) => app.send({ expectedRevision: (await app.topic()).revision, ...body });

async function once() {
  console.log('# 3. once, whatever happens in between');
  const entered = text => (text.match(/^### Accepted as built/gm) || []).length;
  await withProject(async (app) => {
    const { deviate, send, topic, text, answers, act, task, list } = app;
    await check('the same request again, at once and later: one entry, one answer, the same decision', async () => {
      const { id, question } = await deviate();
      const { revision } = await topic();
      const request = { kind: 'accept', target: question, expectedRevision: revision };
      const all = await Promise.all([send(request), send(request), send(request)]);
      all.push(await send(request));
      assert.deepEqual(all.map(({ status, body }) => [status, body.decision, body.repeated || false]), all.map((_, i) => [200, all[0].body.decision, i > 0]));
      assert.deepEqual([entered(text()), (await answers(id)).length], [1, 1]);
    });
    await check('confirm, decide and answer too, also where the same text is there twice', async () => {
      app.write(`${text()}\n## Assumptions\n\n- Nobody pays.\n- Nobody pays.\n`);
      const { revision, assumptions } = await topic();
      const same = assumptions.filter(item => item.text === 'Nobody pays.');
      assert.equal(same.length, 2);
      const request = { kind: 'confirm', target: same[0].id, expectedRevision: revision };
      const [first, second] = [await send(request), await send(request)];
      assert.deepEqual([first.status, second.status, second.body.repeated, second.body.decision], [200, 200, true, first.body.decision]);
      assert.equal((await topic()).assumptions.filter(item => item.text === 'Nobody pays.').length, 1, 'the other one is not touched');
      const answer = { kind: 'answer', target: 'may-a-loan-start-early', text: 'No.', expectedRevision: (await topic()).revision };
      await Promise.all([send(answer), send(answer)]);
      assert.equal(text().match(/user\. No\./g).length, 1);
      // Also after somebody has worked on the text since.
      app.write(text().replace('### May a loan start early?', '### Loans never start early').replace(/user\. No\./, 'user. Never.'));
      const late = await send(answer);
      assert.deepEqual([late.status, late.body.repeated], [200, true]);
      assert.ok(!text().includes('user. No.'));
    });
    await check('whoever only asks learns what became of a request, and nothing is written', async () => {
      const { id, question } = await deviate('Asked.', { title: 'Asked' });
      const page = await topic();
      const before = text();
      const requests = [{ kind: 'accept', target: question, expectedRevision: page.revision }, { kind: 'reopen', target: question, text: 'No.' }, { kind: 'confirm', target: page.assumptions[0].id, expectedRevision: page.revision }];
      for (const request of requests) {
        const { status, body } = await send({ ...request, ask: true });
        assert.deepEqual([status, body.code, body.error], [409, 'NOT_ENTERED', 'This request has entered nothing'], request.kind);
      }
      assert.deepEqual([text() === before, (await answers(id)).length, (await task(id)).status], [true, 0, 'review']);
      const [first] = requests;
      const { decision } = (await send(first)).body;
      const asked = await send({ ...first, ask: true });
      assert.deepEqual([asked.status, asked.body.repeated, asked.body.decision], [200, true, decision]);
      assert.equal((await send({ ...first, ask: 'yes' })).body.code, 'ANSWER_INVALID');
    });
    await check('sent back twice: one answer; accepted after that: refused', async () => {
      const { id, question } = await deviate();
      const request = { kind: 'reopen', target: question, text: 'No.' };
      const both = await Promise.all([send(request), send(request)]);
      assert.deepEqual(both.map(({ status }) => status), [200, 200]);
      assert.equal((await answers(id)).length, 1);
      const before = text();
      const other = await settleStatus(app, { kind: 'accept', target: question });
      assert.deepEqual([other.status, other.body.code, text() === before], [409, 'POINT_SETTLED', true]);
      const reason = await send({ ...request, text: 'Another reason.' });
      assert.deepEqual([reason.status, reason.body.code], [409, 'POINT_SETTLED']);
      await act(id, 'claim');
    });
    await check('completed again meanwhile: the old deviation is settled, the new one counts', async () => {
      const { id, question } = await deviate();
      await act(id, 'reject', { actor: 'user', reason: 'again' });
      await act(id, 'claim');
      const next = await act(id, 'complete', { design: { result: 'deviates', version: 3, note: 'Still.' } });
      const old = await settleStatus(app, { kind: 'accept', target: question });
      assert.deepEqual([old.status, old.body.code], [409, 'POINT_SETTLED']);
      assert.deepEqual((await topic()).deviations.map(d => d.id), [next.question.id]);
      assert.equal((await task(id)).status, 'review');
    });
    await check('another revision: refused with the current one, nothing written; without one too', async () => {
      const { question } = await deviate();
      const { revision, assumptions: [{ id }] } = await topic();
      app.write(text().replace('One tool, one member.', 'One tool, one member, one card.'));
      const before = text();
      for (const request of [{ kind: 'accept', target: question }, { kind: 'confirm', target: id }, { kind: 'decide', target: id, text: 'No.' }]) {
        const stale = await send({ ...request, expectedRevision: revision });
        assert.deepEqual([stale.status, stale.body.code, stale.body.revision === (await topic()).revision], [409, 'TOPIC_REVISION_CONFLICT', true]);
        const none = await send(request);
        assert.deepEqual([none.status, none.body.code], [400, 'TOPIC_REVISION_REQUIRED']);
      }
      assert.equal(text(), before);
    });
    await check('twenty answers at once with the same revision: one is entered, no text is lost', async () => {
      const questions = Array.from({ length: 20 }, (_, i) => `### Question ${i}?\n`);
      await app.ok('POST', '/projects/p/design', { title: 'Many', content: `# Many\n\n## Open questions\n\n${questions.join('\n')}` });
      const { revision } = await topic('D-002');
      const all = await Promise.all(questions.map((_, i) => send({ kind: 'answer', target: `question-${i}`, text: `Answer ${i}`, expectedRevision: revision }, 'D-002')));
      assert.equal(all.filter(({ status }) => status === 200).length, 1);
      assert.ok(all.every(({ status, body }) => status === 200 || body.code === 'TOPIC_REVISION_CONFLICT'));
      const page = await topic('D-002');
      assert.deepEqual([page.openQuestions.length, page.elements.length, page.version], [19, 20, 2]);
    });
    await check('the stamp changes with every deviation and every answer, and not by reading', async () => {
      const stamp = async () => (await app.ok('GET', '/dashboard/snapshot/v1?project=p')).data?.designStamp ?? (await app.ok('GET', '/dashboard/snapshot/v1?project=p')).designStamp;
      const first = await stamp();
      assert.ok(first);
      const { question } = await deviate();
      const second = await stamp();
      await list();
      assert.deepEqual([second !== first, await stamp()], [true, second]);
      await send({ kind: 'reopen', target: question, text: 'No.' });
      assert.notEqual(await stamp(), second);
    });
  });

  await withProject(async (app) => {
    const { deviate, send, topic, text, answers, act } = app;
    const Database = require('libsql');
    const refusing = async (file, sql, undo, work) => {
      const db = new Database(file);
      try {
        db.exec(sql);
        return await work();
      } finally { db.exec(undo); db.close(); }
    };
    await check('the database itself refuses the answer: every later event can be written all the same', async () => {
      const { id, question } = await deviate();
      const request = { kind: 'accept', target: question, expectedRevision: (await topic()).revision };
      const first = await refusing(app.dbPath, "CREATE TRIGGER refuse BEFORE INSERT ON events WHEN json_extract(NEW.data, '$.kind') = 'answer' BEGIN SELECT RAISE(ABORT, 'refused'); END", 'DROP TRIGGER refuse', async () => {
        const answer = await send(request);
        await act(id, 'comment', { message: 'Goes on.' }); // as long as the reason for the refusal is there
        return answer;
      });
      assert.deepEqual([first.status, first.body.code], [503, 'ANSWER_NOT_SAVED']);
      assert.equal((await send(request)).status, 200);
      assert.deepEqual([entered(text()), (await answers(id)).length], [1, 1]);
    });
    await check('only the second of the two databases refuses: the answer is saved, and is not called missing', async () => {
      const { id, question } = await deviate('Other.', { title: 'Half' });
      const { revision } = await topic();
      const { status, body } = await refusing(app.cacheDbPath, `CREATE TABLE commit_target (id INTEGER PRIMARY KEY); CREATE TABLE commit_probe (id INTEGER REFERENCES commit_target(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER no_commit AFTER INSERT ON task_comments BEGIN INSERT INTO commit_probe VALUES (1); END`, 'DROP TRIGGER no_commit; DROP TABLE commit_probe; DROP TABLE commit_target',
      () => send({ kind: 'accept', target: question, expectedRevision: revision }));
      assert.match(app.readLogs(), /answer not saved: .*FOREIGN KEY/i, 'the second commit did fail');
      assert.deepEqual([status, body.repeated, (await answers(id)).length, (await topic()).deviations], [200, undefined, 1, []], JSON.stringify(body));
    });
    await check('an answer typed in the questions widget cannot reach a question of another project', async () => {
      await app.ok('POST', '/projects', { name: 'other' });
      await app.ok('POST', '/projects/other/tasks', { title: 'Same number', description: 'x', status: 'open' });
      const { id, question } = await deviate('Other.', { title: 'Here' });
      const answer = await app.api('POST', '/projects/other/tasks/T-001/comment', { author: 'human', message: 'Yes.', kind: 'answer', questionId: question });
      assert.equal(answer.status, 400);
      assert.deepEqual([(await app.ok('GET', '/projects/other/tasks/T-001/comments')).comments, (await answers(id)).length], [[], 0]);
    });
  });

  const os = require('node:os');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-answers-fault-'));
  const faultFile = path.join(scratch, 'fault');
  try {
    await withProject(async (app) => {
      const { deviate, topic, text, send, answers, task, questions } = app;
      await check('the answer on the task cannot be saved: 503, the file has it, sending again finishes it', async () => {
        const { id, question } = await deviate();
        const { revision } = await topic();
        fs.writeFileSync(faultFile, 'answer');
        const first = await send({ kind: 'accept', target: question, expectedRevision: revision });
        assert.deepEqual([first.status, first.body.code, first.body.version, entered(text())], [503, 'ANSWER_NOT_SAVED', 2, 1]);
        assert.equal((await topic()).deviations.length, 1, 'it still waits');
        const asked = await send({ kind: 'accept', target: question, expectedRevision: revision, ask: true });
        assert.deepEqual([asked.status, asked.body.code, (await answers(id)).length], [503, 'ANSWER_NOT_SAVED', 0], 'asking does not finish it');
        // The other answer would contradict the file.
        const other = await send({ kind: 'reopen', target: question, text: 'No.' });
        assert.deepEqual([other.status, other.body.code, (await task(id)).status], [409, 'POINT_ENTERED', 'review']);
        // An agent has worked on the decision meanwhile, so neither revision nor heading are the same.
        app.write(text().replace(/^### Accepted as built.*$/m, '### Loans take 21 days'));
        const second = await send({ kind: 'accept', target: question, expectedRevision: (await topic()).revision });
        assert.deepEqual([second.status, second.body.repeated], [200, true]);
        assert.deepEqual([entered(text()), (await answers(id)).length, (await questions()).length], [0, 1, 0]);
      });
      await check('the decision is not in the topic any more: neither the answer nor the task claims that it is', async () => {
        const { id, question } = await deviate('Other.', { title: 'Taken out' });
        const before = text();
        fs.writeFileSync(faultFile, 'answer');
        assert.equal((await send({ kind: 'accept', target: question, expectedRevision: (await topic()).revision })).status, 503);
        app.write(before.replace('One tool, one member.', 'One tool, one card.'));
        const again = { kind: 'accept', target: question, expectedRevision: (await topic()).revision };
        for (const { status, body } of [await send(again), await send(again)]) {
          assert.deepEqual([status, body.repeated, body.decision], [200, true, null]);
          assert.match(body.warnings.join(), /changed or removed since/);
        }
        const [said, ...more] = await answers(id);
        assert.match(said.message, /was changed or removed there since\.$/);
        assert.deepEqual([more, entered(text())], [[], 0]);
      });
      await check('the reason cannot be saved: the question still waits, and the next attempt adds it', async () => {
        const { id, question } = await deviate();
        fs.writeFileSync(faultFile, 'answer');
        const first = await send({ kind: 'reopen', target: question, text: 'No.' });
        assert.deepEqual([first.status, first.body.code, (await task(id)).status], [503, 'ANSWER_NOT_SAVED', 'in-progress']);
        assert.match(first.body.error, /is open again, but the reason was not saved/);
        assert.deepEqual((await topic()).deviations.map(d => [d.id, d.finished]), [[question, false]], 'it still waits');
        const asked = await send({ kind: 'reopen', target: question, text: 'No.', ask: true });
        assert.deepEqual([asked.status, asked.body.code, asked.body.error], [409, 'NOT_ENTERED', `The reason is not saved, but ${id} is open already`]);
        const second = await send({ kind: 'reopen', target: question, text: 'No.' });
        assert.deepEqual([second.status, (await task(id)).status, (await answers(id)).length], [200, 'in-progress', 1]);
      });
    }, { faultFile });

    const kept = path.join(scratch, 'kept');
    let left = null;
    await withProject(async (app) => {
      const { id, question } = await app.deviate();
      const { revision } = await app.topic();
      fs.writeFileSync(faultFile, 'crash:answer');
      await assert.rejects(app.send({ kind: 'accept', target: question, expectedRevision: revision }));
      left = { id, question, revision };
      fs.cpSync(app.tempRoot, kept, { recursive: true });
    }, { faultFile });
    await withProject(async (app) => {
      await check('the process dies between file and task: after the restart it waits, and sending again finishes it', async () => {
        assert.equal(entered(app.text()), 1);
        assert.deepEqual((await app.topic()).deviations.map(d => d.id), [left.question]);
        const again = await app.send({ kind: 'accept', target: left.question, expectedRevision: left.revision });
        assert.deepEqual([again.status, again.body.repeated], [200, true], JSON.stringify(again.body));
        assert.deepEqual([entered(app.text()), (await app.answers(left.id)).length, (await app.topic()).deviations], [1, 1, []]);
      });
    }, { restartFrom: kept });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  await withDesignApp(async ({ api, topicsDir, write, db, writer }) => {
    const file = path.join(topicsDir, 'D-001-loans.md');
    write('D-001-loans.md', LOANS);
    const revisionNow = async () => (await api('GET', '/D-001')).body.revision;
    await check('it stops after the note and before the file: the next attempt enters it', async () => {
      const request = { kind: 'answer', target: 'may-a-loan-start-early', text: 'No.', expectedRevision: await revisionNow() };
      const { updateTopic } = writer;
      writer.updateTopic = async () => { throw Object.assign(new Error('stopped'), { status: 500, code: 'TOPIC_WRITE_FAILED', details: {} }); };
      assert.equal((await api('POST', '/D-001/answers', request)).status, 500);
      writer.updateTopic = updateTopic;
      assert.deepEqual([fs.readFileSync(file, 'utf8') === LOANS, db.prepare('SELECT written FROM design_answers').all().map(row => row.written)], [true, [0]]);
      const again = await api('POST', '/D-001/answers', request);
      assert.deepEqual([again.status, again.body.repeated], [200, undefined]);
      assert.equal(fs.readFileSync(file, 'utf8').match(/user\. No\./g).length, 1);
    });
    await check('somebody goes back to the text before: the same request counts again', async () => {
      const { revision, openQuestions } = (await api('GET', '/D-001')).body;
      assert.deepEqual(openQuestions.map(({ id }) => id), ['who-may-extend-a-loan']);
      const before = fs.readFileSync(file, 'utf8');
      const request = { kind: 'answer', target: 'who-may-extend-a-loan', text: 'Nobody.', expectedRevision: revision };
      assert.equal((await api('POST', '/D-001/answers', request)).status, 200);
      fs.writeFileSync(file, before);
      const again = await api('POST', '/D-001/answers', request);
      assert.deepEqual([again.status, again.body.repeated, /user\. Nobody\./.test(fs.readFileSync(file, 'utf8'))], [200, undefined, true]);
    });
    await check('what was entered goes with the versions when a project of that name starts anew', async () => {
      const kept = () => db.prepare("SELECT count(*) AS n FROM design_answers WHERE project = 'p'").all()[0].n;
      assert.ok(kept() > 0);
      db.exec('BEGIN');
      require('./design-versions.js').setAsideVersions(db, 'p');
      assert.equal(kept(), 0);
      db.exec('ROLLBACK');
    });
    await check('the file changes while the answer is prepared: refused, the other change stays', async () => {
      const { updateTopic } = writer;
      writer.updateTopic = async (...args) => {
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('No loans by mail.', 'Never by mail.'));
        return updateTopic(...args);
      };
      const { assumptions: [{ id }], revision } = (await api('GET', '/D-001')).body;
      const answer = await api('POST', '/D-001/answers', { kind: 'confirm', target: id, expectedRevision: revision });
      writer.updateTopic = updateTopic;
      assert.deepEqual([answer.status, answer.body.code], [409, 'TOPIC_REVISION_CONFLICT']);
      assert.match(fs.readFileSync(file, 'utf8'), /Never by mail\./);
      const next = await api('POST', '/D-001/answers', { kind: 'confirm', target: id, expectedRevision: await revisionNow() });
      assert.equal(next.status, 200);
      assert.match(fs.readFileSync(file, 'utf8'), /Never by mail\./);
    });
    await check('the versions cannot be reached: refused before anything is written', async () => {
      const before = fs.readFileSync(file, 'utf8');
      const { assumptions: [{ id }], revision } = (await api('GET', '/D-001')).body;
      const other = new (require('libsql'))(db.name || db.prepare('PRAGMA database_list').all()[0].file);
      other.exec('BEGIN IMMEDIATE');
      const answer = await api('POST', '/D-001/answers', { kind: 'confirm', target: id, expectedRevision: revision });
      other.exec('ROLLBACK');
      other.close();
      assert.deepEqual([answer.status, answer.body.code, fs.readFileSync(file, 'utf8') === before], [503, 'VERSIONS_UNAVAILABLE', true]);
    });
  });
}

/** A question on a task that is settled elsewhere after it was asked for `times` times. */
async function overtaken() {
  console.log('# 3b. the question is settled while the answer is on its way');
  let left = 0;
  const comments = [];
  const deviation = { id: 7, topic: 'D-001', version: 1, scope: 'task', element: null, note: 'Other.', task: { id: 'T-1', title: 'Lend', status: 'review', sharesId: false }, finished: true, keptClosed: null };
  await withDesignApp(async ({ api, topicsDir, write }) => {
    write('D-001-loans.md', LOANS);
    const { revision } = (await api('GET', '/D-001')).body;
    const text = () => fs.readFileSync(path.join(topicsDir, 'D-001-loans.md'), 'utf8');
    await check('before the file is written: refused, the file stays', async () => {
      left = 1;
      const answer = await api('POST', '/D-001/answers', { kind: 'accept', target: 7, expectedRevision: revision });
      assert.deepEqual([answer.status, answer.body.code, text() === LOANS], [409, 'POINT_SETTLED', true]);
    });
    await check('after that: the decision stays, the answer says so, and the task gets no second answer', async () => {
      left = 2;
      const answer = await api('POST', '/D-001/answers', { kind: 'accept', target: 7, expectedRevision: revision });
      assert.equal(answer.status, 200);
      assert.match(answer.body.warnings.at(-1), /settled or deleted meanwhile/);
      assert.deepEqual([comments, /Accepted as built in T-1: Lend/.test(text())], [[], true]);
    });
  }, {
    answerTasks: {
      deviation: () => (left-- > 0 ? deviation : null), answerTo: () => ({ message: 'Outdated', design: null }), databases: () => [],
      comment: (...given) => { comments.push(given); return { id: 1 }; }, isSaved: () => true, get: () => ({ id: 'T-1' }),
    },
  });
}

/** T-543-20: confirming an assumption changes nothing of what is wanted. */
async function confirming() {
  console.log('# 3c. a confirmed assumption makes no version');
  const checkedAt = version => new Map([['D-001', { hasTask: true, lastCheck: { version, result: 'matches', task: 'T-1', agent: AGENT, at: '2026-03-12T10:00:00.000Z' } }]]);
  await withProject(async (app) => {
    const { ok, act, tasks, topic, settle, send, text, deviate } = app;
    const create = async title => (await ok('POST', tasks, { title, description: 'One step.', status: 'open', design: { topic: 'D-001' } })).task.id;
    const standing = async () => { const { version, versionAt, state } = await topic(); return { version, versionAt, state }; };
    const [check1, running] = [await create('Check it all'), await create('Lend a tool')];
    await act(check1, 'claim');
    await act(running, 'claim');
    await act(check1, 'complete', { design: { result: 'matches', version: 1, scope: 'topic', note: 'test 1' } });
    const before = await standing();
    const requests = [];
    await check('one after the other: the topic stays checked, with its version and date, and no task hears of a change', async () => {
      assert.deepEqual([before.version, before.state], [1, 'checked']);
      for (let left = 2; left > 0; left--) {
        const { revision, assumptions } = await topic();
        assert.equal(assumptions.length, left);
        const request = { kind: 'confirm', target: assumptions[0].id, expectedRevision: revision };
        const { status, body } = await send(request);
        assert.deepEqual([status, body.version, body.repeated], [200, 1, undefined], JSON.stringify(body));
        assert.equal(body.revision, (await topic()).revision);
        requests.push({ request, decision: body.decision });
        assert.deepEqual(await standing(), before);
      }
      const { assignment } = await act(running, 'claim');
      assert.deepEqual([assignment.design.version, assignment.design.currentVersion, assignment.design.changes ?? null], [1, 1, null]);
      assert.equal(assignment.design.content, text(), 'and whoever reads it again has the decisions');
      assert.equal((await topic('D-001?version=1')).content, text());
      assert.deepEqual((await ok('GET', '/projects/p/design/D-001/changes?from=1')).changes, []);
      assert.deepEqual((await act(running, 'complete', { design: { result: 'matches', version: 1, note: 'test 2' } })).warnings, []);
    });
    await check('export and import: the copy has the same version and text, and confirms without a new one too', async () => {
      app.write(text().replace('## Assumptions\n', '## Assumptions\n\n- One card for each member.\n- Cards are blue.\n'));
      await settle({ kind: 'confirm', target: (await topic()).assumptions[0].id });
      const { version, content } = await topic();
      assert.match(content, /### One card for each member/);
      const bundle = await ok('GET', '/projects/p/export');
      const response = await fetch(`${app.base}/api/projects/import?targetName=copy`, { method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json' }, body: JSON.stringify(bundle) });
      assert.equal(response.status, 201, JSON.stringify(await response.json()).slice(0, 500));
      const copy = await ok('GET', '/projects/copy/design/D-001');
      assert.deepEqual([copy.version, copy.content], [version, content]);
      const { body } = await app.api('POST', '/projects/copy/design/D-001/answers', { kind: 'confirm', target: copy.assumptions[0].id, expectedRevision: copy.revision });
      assert.deepEqual([body.ok, body.version, (await ok('GET', '/projects/copy/design/D-001')).version], [true, version, version]);
    });
    await check('sent again after a lost answer, also when the topic has gone on since: the version it was entered in', async () => {
      const { version } = await settle({ kind: 'answer', target: 'may-a-loan-start-early', text: 'No.' });
      assert.ok(version > 1);
      const whole = text();
      for (const { request, decision } of requests) {
        for (const ask of [true, false]) {
          const { status, body } = await send({ ...request, ask });
          assert.deepEqual([status, body.repeated, body.version, body.decision], [200, true, 1, decision]);
        }
      }
      assert.equal(text(), whole, 'nothing is entered twice');
    });
    await check('decided differently, answered, or accepted as built: a new version each time; only the last one leaves the topic checked', async () => {
      const { question } = await deviate();
      const page = await topic();
      const answers = [{ kind: 'decide', target: page.assumptions[0].id, text: 'Cards are red.' }, { kind: 'answer', target: 'who-may-extend-a-loan', text: 'A volunteer.' }, { kind: 'accept', target: question }];
      let { version } = page;
      for (const answer of answers) {
        const now = await create(`Check before ${answer.kind}`);
        await act(now, 'claim');
        await act(now, 'complete', { design: { result: 'matches', version, scope: 'topic', note: 'test 3' } });
        assert.equal((await topic()).state, 'checked');
        assert.equal((await settle(answer)).version, version += 1, answer.kind);
        // What was built counts now, so there is nothing to compare anew (T-576).
        assert.deepEqual([(await topic()).version, (await topic()).state], [version, answer.kind === 'accept' ? 'checked' : 'changed'], answer.kind);
      }
    });
  });

  await withDesignApp(async ({ api, topicsDir, write, db, writer, versions, stored }) => {
    const file = path.join(topicsDir, 'D-001-loans.md');
    const text = () => fs.readFileSync(file, 'utf8');
    const page = async () => (await api('GET', '/D-001')).body;
    const request = async () => { const { revision, assumptions: [{ id }] } = await page(); return { kind: 'confirm', target: id, expectedRevision: revision }; };
    const confirm = body => api('POST', '/D-001/answers', body);
    const noteIsMissing = body => db.prepare('UPDATE design_answers SET written = 0, version = NULL WHERE before = ?').run(body.expectedRevision);
    write('D-001-loans.md', LOANS);
    assert.deepEqual([(await page()).version, (await page()).state], [1, 'checked']);

    await check('it stops after the file and before the note about it: nothing is entered twice, and the version is right', async () => {
      const body = await request();
      const first = await confirm(body);
      assert.deepEqual([first.status, first.body.version], [200, 1]);
      noteIsMissing(body);
      const whole = text();
      for (const ask of [true, false]) {
        const again = await confirm({ ...body, ask });
        assert.deepEqual([again.status, again.body.repeated, again.body.version, again.body.decision], [200, true, 1, first.body.decision]);
      }
      assert.deepEqual([text(), (await page()).state], [whole, 'checked']);
    });
    await check('it stops after the version and before the file: sent again it is entered once, and the topic is checked as before', async () => {
      const [before, body] = [text(), await request()];
      const { save } = versions;
      versions.save = (project, topic, change) => save(project, topic, { ...change, write: () => {} }); // committed, and no file
      await confirm(body);
      versions.save = save;
      noteIsMissing(body);
      assert.equal(text(), before);
      write('D-001-loans.md', before); // a server that starts anew knows nothing of the file
      assert.equal((await page()).version, 2, 'the text of the file is one version too many');
      const again = await confirm(body);
      assert.deepEqual([again.status, again.body.repeated, again.body.version], [200, undefined, 2]);
      assert.equal(text().match(/now it is decided/g).length, 2);
      assert.deepEqual([(await page()).assumptions, (await page()).state], [[], 'checked']);
    });
    await check('somebody changes what the file says, whenever that is: refused, and their text is a new version, never this one', async () => {
      const theirs = name => write('D-001-loans.md', text().replace(/^- A loan takes.*$/m, `- A loan takes ${name} days.`));
      const { save } = versions;
      const { updateTopic } = writer;
      const moments = {
        'before it is sent': change => { change(); },
        'while the decision is worked out': (change) => { writer.updateTopic = (...args) => { change(); return updateTopic(...args); }; },
        'right before the file is replaced': (change) => {
          versions.save = (project, topic, all) => save(project, topic, { ...all, write: (...args) => { change(); return all.write(...args); } });
        },
      };
      for (const [name, at] of Object.entries(moments)) {
        // Saved through the API, so that no edit of the file can go into its version.
        const { revision, content } = await page();
        await api('PUT', '/D-001', { content: content.replace('## Assumptions\n', `## Assumptions\n\n- Asked ${name}.\n`), expectedRevision: revision });
        const { version } = await page();
        const body = await request();
        at(() => theirs(name));
        const answer = await confirm(body);
        Object.assign(versions, { save });
        Object.assign(writer, { updateTopic });
        assert.deepEqual([answer.status, answer.body.code, answer.body.version], [409, 'TOPIC_REVISION_CONFLICT', version + 1], name);
        assert.match(text(), new RegExp(`takes ${name} days`));
        const now = await page();
        assert.deepEqual([now.version, now.state, now.content], [version + 1, 'changed', text()], name);
        assert.ok(!stored('D-001').find(row => row.version === version).text.includes(`takes ${name} days`), name);
        // Read again and confirmed: their version stays one, with the decision in it.
        const next = await confirm(await request());
        assert.deepEqual([next.status, next.body.version, (await page()).state], [200, version + 1, 'changed'], name);
        assert.match(text(), new RegExp(`takes ${name} days`));
      }
    });
  }, { taskStandings: () => checkedAt(1), answerTasks: { deviation: () => null, answerTo: () => null } });
}

async function forms() {
  console.log('# 4. files and texts as they come');
  await withDesignApp(async ({ api, topicsDir, write }) => {
    let number = 1;
    /** Settle one point of `text`: `{ status, body, before, after, page }`. */
    async function settle(text, pick) {
      const name = `D-${String(++number).padStart(3, '0')}`;
      write(`${name}-case.md`, text);
      const file = path.join(topicsDir, `${name}-case.md`);
      const page = (await api('GET', `/${name}`)).body;
      const answer = await api('POST', `/${name}/answers`, { expectedRevision: page.revision, ...pick(page) });
      return { ...answer, before: Buffer.from(text), after: fs.readFileSync(file), was: page, page: (await api('GET', `/${name}`)).body };
    }
    const first = kind => ({ assumptions: [{ id }] }) => ({ kind, target: id, ...(kind === 'decide' ? { text: 'Another way.' } : {}) });
    const question = text => ({ openQuestions: [{ id }] }) => ({ kind: 'answer', target: id, text });

    await check('without Decisions the section is added where the format has it; line ends, byte order mark and the end of the file stay', async () => {
      const crlf = '\uFEFF# T\r\n\r\nGoal.\r\n\r\n## Assumptions\r\n\r\n- One thing.\r\n- Another.\r\n\r\n## Open questions\r\n\r\n### Why?';
      const { status, after, page } = await settle(crlf, first('decide'));
      assert.equal(status, 200);
      assert.equal(after.toString('utf8'), `\uFEFF# T\r\n\r\nGoal.\r\n\r\n## Decisions\r\n\r\n### Instead of “One thing”\r\n\r\n${today()}, user. Another way.\r\n\r\n## Assumptions\r\n\r\n- Another.\r\n\r\n## Open questions\r\n\r\n### Why?`);
      assert.deepEqual(page.warnings, []);
      const last = await settle('# T\n\n## Open questions\n\n### Why?', question('Because.'));
      assert.equal(last.after.toString('utf8'), `# T\n\n## Decisions\n\n### Why?\n\n${today()}, user. Because.\n\n## Open questions\n\n`);
    });
    await check('a decision has a heading of its own, whatever is there already, and no other part gets another id', async () => {
      const { page, was } = await settle('# T\n\n## Parts\n\n### Why not\n\n### Late\n\nText.\n\n## Decisions\n\n### Early\n\nx\n\n## Open questions\n\n### Early\n\n### Late\n', page => ({ kind: 'answer', target: 'early-1', text: 'No.' }));
      assert.deepEqual(page.elements.map(({ id, kind }) => [id, kind]), [['why-not', 'part'], ['late', 'part'], ['early', 'decision'], ['early-1', 'decision'], ['late-1', 'question']]);
      assert.ok(page.warnings.length < was.warnings.length, 'the notice about the doubled heading is gone');
      const names = await settle('# Title\n\n## Decisions\n\n## Assumptions\n\n- Title\n', first('confirm'));
      assert.deepEqual(names.page.elements.map(({ id, title }) => [id, title]), [['title-1', 'Title (1)']]);
      assert.deepEqual(names.page.warnings, []);
      const wordless = await settle('# T\n\n## Assumptions\n\n- ???\n', first('confirm'));
      assert.deepEqual([wordless.status, wordless.page.warnings], [200, []]);
    });
    await check('an assumption with Markdown keeps it where it means the same, and is text where it does not', async () => {
      const kept = await settle('# T\n\n## Assumptions\n\n- 2026-01-02, a: **Two** kinds:\n  - small, `x`\n  - large\n- Other\n', first('confirm'));
      assert.match(kept.after.toString(), /\*\*Two\*\* kinds:\n- small, `x`\n- large\n/);
      for (const text of ['- One\n\n  ### Not a heading here\n', '- One\n\n  - file: [gone](gone.txt)\n']) {
        const { status, page, was } = await settle(`# T\n\n## Assumptions\n\n${text}`, first('confirm'));
        assert.equal(status, 200);
        assert.deepEqual([page.elements.length, page.elements[0].relations, page.warnings], [1, [], was.warnings]);
      }
    });
    await check('a confirmed assumption keeps its links as those of the decision, and its heading is without them (T-543-28)', async () => {
      const text = '# T\n\n## Screens\n\n### List\n\n- file: [list.png](list.png)\n\n## Assumptions\n\n- 2026-01-02, a: Rows, not cards\n  - shows: [List](#list)\n- Other\n';
      const { status, page } = await settle(text, first('confirm'));
      const decision = page.elements.find(({ kind }) => kind === 'decision');
      assert.deepEqual([status, decision.title, decision.relations], [200, 'Rows, not cards', [{ label: 'shows', name: 'List', target: '#list' }]]);
      assert.equal((await settle(text, first('decide'))).page.elements.find(({ kind }) => kind === 'decision').title, 'Instead of “Rows, not cards”');
    });
    await check('what cannot be entered without changing more is refused, and nothing is changed', async () => {
      const cases = [
        ['# T\n\n## Assumptions\n\n- One\n\n## Decisions\n\n```\nnever closed\n', first('confirm'), 'ENTRY_NOT_POSSIBLE'],
        [Buffer.concat([Buffer.from('# T\n\n'), Buffer.from([0xff, 0xfe]), Buffer.from('\n\n## Assumptions\n\n- One\n')]), first('confirm'), 'TOPIC_NOT_TEXT'],
        [`# T\n\n${'word '.repeat(21000)}\n\n## Assumptions\n\n- One\n`, first('confirm'), 'TOPIC_TOO_LARGE'],
        ['# T\n\n## Assumptions\n\n- One\n', () => ({ kind: 'confirm', target: 'constructor' }), 'POINT_NOT_FOUND'],
        ['# T\n\n## Parts\n\n### Part\n', () => ({ kind: 'answer', target: 'part', text: 'x' }), 'POINT_NOT_FOUND'],
      ];
      for (const [text, pick, code] of cases) {
        const { status, body, after, before } = await settle(text, pick);
        assert.ok(status >= 400, code);
        assert.deepEqual([body.code, after.equals(before)], [code, true]);
      }
    });
    await check('requests that make no sense are refused, and say what is wrong', async () => {
      const wrong = [[{}, 'ANSWER_INVALID'], [{ kind: 'toString', target: 'x' }, 'ANSWER_INVALID'], [{ kind: 'accept', target: 'x' }, 'ANSWER_INVALID'], [{ kind: 'confirm', target: 4 }, 'ANSWER_INVALID'],
        [{ kind: 'confirm', target: 'x', text: 'But only in May.' }, 'ANSWER_INVALID'], [{ kind: 'answer', target: 'x' }, 'ANSWER_TEXT_REQUIRED'], [{ kind: 'answer', target: 'x', text: ' \n\u200b ' }, 'ANSWER_TEXT_REQUIRED'],
        [{ kind: 'reopen', target: 4, text: '' }, 'ANSWER_TEXT_REQUIRED'], [{ kind: 'answer', target: 'x', text: 'y'.repeat(10001) }, 'ANSWER_TOO_LONG']];
      for (const [body, code] of wrong) {
        const answer = await api('POST', '/D-002/answers', body);
        assert.deepEqual([answer.status, answer.body.code], [400, code], JSON.stringify(body).slice(0, 80));
      }
      assert.equal((await api('POST', '/D-999/answers', { kind: 'confirm', target: 'x' })).status, 404);
    });
  }, { answerTasks: { deviation: () => null, answerTo: () => null } });

  await check('each part of the text is compared for itself: only the decision may be new, only the point may be gone', async () => {
    const { parseTopic } = await import('./design-format.mjs');
    const { onlyThat } = await import('./design-entries.mjs');
    const before = '[top]: #x\n\n# T\n\nGoal.\n\n## Behavior\n\nOne.\n\n## Parts\n\n### Part\n\nText.\n\n#### Steps\n\n## Decisions\n\n## Assumptions\n\n- First\n- Second\n';
    const parsed = parseTopic(before);
    const wanted = { id: 'new', taken: parsed.assumptions[0].id, relations: 0 };
    const right = before.replace('## Decisions\n', '## Decisions\n\n### New\n\nBody.\n').replace('- First\n', '');
    const fits = (text, more) => onlyThat(parsed, parseTopic(text), { ...wanted, ...more });
    assert.equal(fits(right), true);
    const changes = {
      'the title': ['# T\n', '# t\n'], 'the goal': ['Goal.', 'Aim.'], 'what is outside': ['#x', '#y'], 'a section': ['One.', 'Two.'], 'an element': ['Text.', 'Other.'],
      'another assumption': ['- Second', '- Third'], 'an entry that is missing': ['### New\n\nBody.', ''], 'a relation in the entry': ['Body.', '- shows: [Part](#part)'], 'a reference in the entry': ['Body.', '- file: [a](a.pdf)'],
      'a notice': ['Body.', '![i](j.png)'],
    };
    for (const [what, [from, to]] of Object.entries(changes)) {
      const text = right.replace(from, to);
      assert.notEqual(text, right, what);
      assert.equal(fits(text), false, what);
    }
    const elsewhere = right.replace('\n### New\n\nBody.\n', '').replace('#### Steps\n', '#### Steps\n\n### New\n\nBody.\n');
    assert.equal(fits(elsewhere), false, 'an entry in another section');
    // More notices than are kept: the entry can only be seen to add one by their number.
    const [few, more] = ['Body.', '![i](j.png)'].map(body => parseTopic(`# T\n\n## Behavior\n\n${'![i](j.png)\n\n'.repeat(210)}## Decisions\n\n### New\n\n${body}\n`));
    const none = parseTopic(`# T\n\n## Behavior\n\n${'![i](j.png)\n\n'.repeat(210)}## Decisions\n`);
    assert.deepEqual([few, more].map(after => onlyThat(none, after, { id: 'new', taken: null, relations: 0 })), [true, false], 'a notice that is not kept');
    // The text of every part is the same here, but a heading in one has another id now.
    const [open, settled] = ['### Foo\n\n', ''].map(gone => parseTopic(`# T\n\n## Decisions\n${gone ? '' : '\n### New\n\nBody.\n'}\n## Open questions\n\n${gone}### Bar\n\n#### Foo\n`));
    assert.equal(onlyThat(open, settled, { id: 'new', taken: 'foo', relations: 0 }), false, 'an id');
  });
  await check('whatever is typed or reported stays text: nothing else changes, no notice, and it reads as it was typed', async () => {
    const { parseTopic } = await import('./design-format.mjs');
    const { entryFor, textsWith, onlyThat, plainText } = await import('./design-entries.mjs');
    const { fromMarkdown } = await import('mdast-util-from-markdown');
    const { gfm } = await import('micromark-extension-gfm');
    const { gfmFromMarkdown } = await import('mdast-util-gfm');
    const pieces = ['# ', '## Decisions', '### x', '- ', '* ', '1. ', '> ', '```', '~~~', '    ', '\t', '[a](#b)', '[a]: http://x.y', '![i](j.png)', '<b>', '<!--', '-->', '---', '===', '***', '| a | b |', '| - | - |', '|-|-|', '~~s~~',
      '&amp;', '&#35;', '\\', '\\*', '`', '*', '_', '__x__', 'a_b', '[', ']', '(', ')', ':', 'code: `x`', 'word', 'ü', '🙂', '\n', '\n\n', '\r\n', '\u2028', '\0', '\ud800', ' ', '  ', '.', '1)', '+', '=', '[^1]', '[^1]: note', '- [ ] x', '<a href="x">', 'D-001#x'];
    let seed = 543;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const parsed = parseTopic(LOANS);
    const targets = { answer: 'who-may-extend-a-loan', decide: parsed.assumptions[0].id };
    const seen = tree => {
      const out = [];
      const walk = (node) => {
        if (node.type === 'text') out.push(node.value);
        else if (node.type === 'break') out.push('\n');
        else if (node.type === 'paragraph') { node.children.forEach(walk); out.push('\n'); }
        else if (node.type === 'root' || node.type === 'link') node.children.forEach(walk); // a web address typed as text
        else throw new Error(`there is a ${node.type}`);
      };
      walk(tree);
      return out.join('').replace(/\s+/g, ' ').trim();
    };
    for (let round = 0; round < 1500; round++) {
      const typed = Array.from({ length: 1 + random(9) }, () => pieces[random(pieces.length)]).join(random(3) ? '' : '\n');
      const kind = ['answer', 'decide', 'accept'][round % 3];
      const deviation = { task: 'T-1', title: typed.slice(0, 40), version: 1, element: 'loan', note: typed };
      if (kind !== 'accept' && !/[^\s\0\ud800\u2028]/.test(typed)) continue;
      const entry = entryFor(parsed, LOANS, { kind, target: targets[kind], text: typed, date: '2026-03-02', deviation });
      const fits = [...textsWith(parsed, LOANS, entry)].find(text => onlyThat(parsed, parseTopic(text.content), { ...entry, id: text.id }));
      assert.ok(fits, `${kind}: ${JSON.stringify(typed)}`);
      const shown = seen(fromMarkdown(plainText(typed), { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }));
      const wanted = typed.replace(/[\0\ud800]/g, '\uFFFD').replace(/\s+/g, ' ').trim();
      assert.equal(shown, wanted, JSON.stringify(typed));
    }
  });
}

(async () => {
  const only = process.argv[2];
  for (const part of [settling, reopening, once, overtaken, confirming, forms]) if (!only || part.name === only) await part();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
