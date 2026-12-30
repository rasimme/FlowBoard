'use strict';

/**
 * T-576: the end of a design topic. Its tasks are built, an agent compares the result with
 * the whole topic, the user approves it. No task has to be opened for that, an approval
 * takes along only tasks in review that were named, and nothing of it is lost.
 *
 * Run: node test-design-approval.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const { looksThatCount, topicState, workOf } = require('./design-state.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack.slice(0, 2000)}`); }
}
const says = (warnings, pattern) => warnings.some(warning => pattern.test(warning));

const TEXT = (text, more = '') => `# Loans\n\nWho has what.\n\n## Behavior\n\n${text}\n${more}`;
const OPEN_POINTS = '\n## Assumptions\n\n- 2026-03-10, planner: One each.\n\n## Open questions\n\n### Who may extend?\n\nNobody can.\n';
const AGENT = 'worker';

async function withProject(fn, { from = null } = {}) {
  await withIsolatedDashboard(async (server) => {
    const { api } = server;
    const ok = async (method, url, body) => {
      const answer = await api(method, url, body);
      assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body;
    };
    const app = {
      ...server, ok,
      topic: (id = 'D-001', project = 'p') => ok('GET', `/projects/${project}/design/${id}`),
      state: async (id = 'D-001', project = 'p') => {
        const { state } = await app.topic(id, project);
        assert.equal((await ok('GET', `/projects/${project}/design`)).topics.find(topic => topic.id === id).state, state, 'topic and list agree');
        return state;
      },
      // A topic of its own for each check: `{ id, task(title, more), built(title, more), … }`.
      fresh: async (text = TEXT('One.')) => {
        const { id } = await ok('POST', '/projects/p/design', { title: 'Loans', content: text });
        const t = {
          id,
          url: `/projects/p/design/${id}`,
          task: async (title, more = {}) => (await ok('POST', '/projects/p/tasks', { title, status: 'open', design: { topic: id }, ...more })).task,
          built: async (title, more) => {
            const task = await t.task(title, more);
            await app.act(task.id, 'claim');
            return { ...await app.act(task.id, 'complete', { design: { result: 'matches', version: (await app.topic(id)).version, note: 'x' } }), id: task.id };
          },
          state: () => app.state(id),
          read: () => app.topic(id),
          check: async (body = {}) => api('POST', `${t.url}/check`, { agent: 'reviewer', result: 'matches', version: (await app.topic(id)).version, note: 'test 7', ...body }),
          approve: async (body = {}) => {
            const { revision, work } = await app.topic(id);
            return api('POST', `${t.url}/approval`, { expectedRevision: revision, tasks: work.review.map(task => task.id), actor: 'human', ...body });
          },
          // As a page sends it: what was looked at, and what was known of the work then.
          look: async () => { const { revision, work } = await app.topic(id); return { expectedRevision: revision, tasks: work.review.map(task => task.id), expectedWork: work.seen }; },
          link: taskId => app.put(taskId, { design: { topic: id } }),
          withdraw: (body = { actor: 'human' }) => api('POST', `${t.url}/approval/withdraw`, body),
          rework: body => api('POST', `${t.url}/answers`, { kind: 'rework', ...body }),
          write: async (content, more = {}) => ok('PUT', t.url, { content, expectedRevision: (await app.topic(id)).revision, ...more }),
          file: async () => path.join(server.projectsDir, 'p', (await app.topic(id)).file),
        };
        return t;
      },
      act: (id, action, body = {}) => ok('POST', `/projects/p/tasks/${id}/${action}`, { agent: AGENT, ...body }),
      put: async (id, body) => (await ok('PUT', `/projects/p/tasks/${id}`, body)).task,
      status: async id => (await ok('GET', `/projects/p/tasks/${id}`)).task.status,
      statuses: async ids => Promise.all(ids.map(app.status)),
      comments: async id => (await ok('GET', `/projects/p/tasks/${id}/comments`)).comments,
      questions: async () => (await ok('GET', '/projects/p/questions?limit=100')).questions,
      sql: (statement) => { const db = new Database(server.dbPath); try { db.exec(statement); } finally { db.close(); } },
      rows: (statement) => { const db = new Database(server.dbPath); try { return db.prepare(statement).all(); } finally { db.close(); } },
    };
    if (!from) await ok('POST', '/projects', { name: 'p' });
    await fn(app);
  }, { prefix: 'flowboard-approval-', prepare: (paths) => { if (from) fs.cpSync(from, paths.tempRoot, { recursive: true }); } });
}

async function states() {
  console.log('# 1. how far a topic is');
  const tasks = (...list) => list.map(([status, since, more], i) => ({ id: `T-${i + 1}`, title: `Task ${i + 1}`, status, since, blocked: false, isSubtask: false, hasSubtasks: false, closed: false, ...more }));
  const state = (standing, version = 2, same = false) => topicState({ hasTask: true, lastCheck: null, approval: null, tasks: [], ...standing }, version, () => same);
  const look = (at, version = 2, more = {}) => ({ version, at, result: 'matches', ...more });

  await check('finished tasks alone are built; one in the backlog is enough to be building', () => {
    assert.equal(state({ tasks: tasks(['review', '1'], ['done', '1'], ['archived', '1']) }), 'built');
    for (const open of ['backlog', 'open', 'in-progress']) assert.equal(state({ tasks: tasks(['done', '1'], [open, '1']) }), 'building', open);
  });
  await check('a comparison and an approval count until somebody works on a task again', () => {
    for (const [field, reached] of [['lastCheck', 'checked'], ['approval', 'done']]) {
      const given = { [field]: look('5') };
      assert.equal(state({ ...given, tasks: tasks(['done', '4']) }), reached);
      assert.equal(state({ ...given, tasks: tasks(['done', '4'], ['backlog', '3']) }), reached, 'it was there already');
      assert.equal(state({ ...given, tasks: tasks(['done', '4'], ['open', '6']) }), 'building');
      assert.equal(state({ ...given, tasks: tasks(['done', '4'], ['review', '6']) }), 'built', 'built since, and nobody has looked at it');
    }
    assert.equal(state({ lastCheck: look('5', 2, { task: 'T-1' }), tasks: tasks(['review', '6']) }), 'checked', 'the task that brought the comparison was completed with it');
  });
  await check('another text overtakes both; the same text under another number does not', () => {
    for (const field of ['lastCheck', 'approval']) {
      assert.equal(state({ [field]: look('5', 1), tasks: tasks(['done', '4']) }), 'changed');
      assert.notEqual(state({ [field]: look('5', 1), tasks: tasks(['done', '4']) }, 2, true), 'changed');
      assert.equal(state({ [field]: look('5', 1), tasks: tasks(['open', '6']) }), 'building', 'the change is being built');
    }
    assert.deepEqual(looksThatCount({ lastCheck: look('5', 2), approval: look('4', 1), tasks: [] }, 2, () => false), { approved: false, compared: true, changed: true });
  });
  await check('what an approval takes along, what stays, and what can go back to work', () => {
    const work = workOf({ tasks: tasks(['review', '3'], ['review', '9', { blocked: true }], ['in-progress', '1'], ['done', '5'], ['archived', '7', { closed: true }], ['review', null, { hasSubtasks: true }]) });
    assert.deepEqual(work.review.map(({ id }) => id), ['T-1', 'T-6']);
    assert.deepEqual(work.open, [{ id: 'T-2', title: 'Task 2', status: 'review', blocked: true }, { id: 'T-3', title: 'Task 3', status: 'in-progress', blocked: false }]);
    assert.deepEqual(work.sendBack.map(({ id }) => id), ['T-2', 'T-4', 'T-1'], 'the last one first, no main task, none that is put away with it');
  });
  await check('a main task goes along only if each of its parts is over or goes along, too', () => {
    const work = (left, ...parts) => workOf({ tasks: tasks(['review', null, { hasSubtasks: true, left }], ...parts) });
    assert.deepEqual(work([], ['done', '1']).review.map(({ id }) => id), ['T-1']);
    assert.deepEqual(work(['T-2'], ['review', '1']).review.map(({ id }) => id), ['T-1', 'T-2']);
    for (const [left, ...parts] of [[['T-2'], ['review', '1', { blocked: true }]], [['T-9']]]) {
      const { review, open } = work(left, ...parts);
      assert.deepEqual([review, open[0]], [[], { id: 'T-1', title: 'Task 1', status: 'review', blocked: false, left }], 'blocked, or a task of another topic');
    }
  });
  await check('one that was archived unfinished is named apart, cannot go back to work, and counts for the last time', () => {
    const work = workOf({ tasks: tasks(['done', '3'], ['archived', '1', { droppedAt: '7' }], ['archived', '5']) });
    assert.deepEqual([work.dropped, work.sendBack.map(({ id }) => id), work.workedAt], [[{ id: 'T-2', title: 'Task 2' }], ['T-3', 'T-1'], '7']);
    assert.equal(workOf({ tasks: tasks(['done', null]) }).workedAt, null, 'nobody knows');
  });
  await check('what an approval is about is another thing after work or a comparison, not after an approval', () => {
    const seen = (list, more) => workOf({ tasks: tasks(...list), lastCheck: look('5'), ...more }).seen;
    const before = seen([['review', '3'], ['backlog', '2']]);
    assert.equal(seen([['done', '3'], ['backlog', '2']]), before, 'approved');
    for (const other of [seen([['review', '4'], ['backlog', '2']]), seen([['review', '3'], ['in-progress', '6']]), seen([['review', '3', { blocked: true }], ['backlog', '2']]), seen([['review', '3']]),
      seen([['review', '3'], ['archived', '2', { droppedAt: '6' }]]), seen([['review', '3'], ['backlog', '2']], { lastCheck: look('6') }), seen([['review', '3'], ['backlog', '2']], { lastCheck: look('5', 2, { result: 'deviates' }) })]) assert.notEqual(other, before);
  });
  await check('a task that was linked since is new to the topic until it is over, however old it is', () => {
    for (const [field, kind, reached] of [['lastCheck', 'check', 'checked'], ['approval', 'approval', 'done']]) {
      const linked = (status, there) => state({ [field]: look('5'), seen: { [kind]: there }, tasks: tasks(['done', '4', { key: 'a' }], [status, '1', { key: 'b' }]) });
      assert.deepEqual(['backlog', 'open', 'in-progress', 'review', 'done', 'archived'].map(status => linked(status, ['a'])), ['building', 'building', 'building', 'built', reached, reached], field);
      assert.equal(linked('backlog', ['a', 'b']), reached, 'it was there');
      assert.equal(linked('backlog', null), reached, 'not noted by an earlier build');
    }
  });
}

async function comparing() {
  console.log('# 2. the comparison with the whole topic');
  await withProject(async (app) => {
    const { act, fresh, ok, status } = app;
    await check('whoever completes the last open task hears that the comparison is due, and how; nobody before', async () => {
      const t = await fresh();
      const other = await t.task('Second');
      const first = await t.built('First');
      assert.ok(!('checksDue' in first), 'another task is open');
      assert.equal(await t.state(), 'building');
      await act(other.id, 'claim');
      const { checksDue, task } = await act(other.id, 'complete');
      assert.equal(task.status, 'review');
      assert.deepEqual(checksDue.map(({ message, ...due }) => due), [{ topic: t.id, version: 1, url: `/api/projects/p/design/${t.id}/check` }]);
      assert.match(checksDue[0].message, new RegExp(`All tasks of design topic ${t.id} are built.*fresh agent.*No task has to be opened`));
      assert.equal(await t.state(), 'built');
      // The address works as it stands there.
      const answer = await app.api('POST', checksDue[0].url.replace(/^\/api/, ''), { agent: AGENT, result: 'matches', version: checksDue[0].version, note: 'test 1' });
      assert.deepEqual([answer.status, answer.body.state], [200, 'checked']);
    });
    await check('also with the last subtask, for the topic of the main task as well', async () => {
      const [t, u] = [await fresh(), await fresh()];
      const { parent, subtasks: [one, two] } = await ok('POST', '/projects/p/tasks', { parent: { title: 'P', status: 'open', design: { topic: t.id } }, subtasks: [{ title: 'S', status: 'open' }, { title: 'U', status: 'open', design: { topic: u.id } }] });
      await act(one.id, 'claim');
      assert.ok(!('checksDue' in await act(one.id, 'complete')));
      await act(two.id, 'claim');
      const { checksDue } = await act(two.id, 'complete');
      assert.deepEqual([checksDue.map(({ topic }) => topic), await status(parent.id)], [[u.id, t.id], 'review']);
    });
    await check('the way over `scope: "topic"` still works, and nothing is due then', async () => {
      const t = await fresh();
      const { id } = await t.task('Work');
      await act(id, 'claim');
      const answer = await act(id, 'complete', { design: { result: 'matches', scope: 'topic', version: 1, note: 'x' } });
      assert.ok(!('checksDue' in answer));
      assert.deepEqual([await t.state(), (await t.read()).lastCheck.task], ['checked', id]);
      // Also with the last subtask: the main task follows it after the comparison.
      const u = await fresh();
      const { subtasks: [sub] } = await ok('POST', '/projects/p/tasks', { parent: { title: 'P', status: 'open', design: { topic: u.id } }, subtasks: [{ title: 'S', status: 'open' }] });
      await act(sub.id, 'claim');
      await act(sub.id, 'complete', { design: { result: 'matches', scope: 'topic', version: 1, note: 'x' } });
      assert.equal(await u.state(), 'checked');
    });
    await check('a comparison is entered without touching a task, and counts until work goes on', async () => {
      const t = await fresh();
      const { id } = await t.built('Work');
      const before = JSON.stringify([(await ok('GET', '/projects/p/tasks')).tasks, await app.comments(id)]);
      const { status: code, body } = await t.check();
      assert.deepEqual([code, body.state, body.warnings, body.question], [200, 'checked', [], undefined]);
      const { lastCheck } = await t.read();
      const { at, ...result } = lastCheck;
      assert.deepEqual(result, { version: 1, result: 'matches', task: null, agent: 'reviewer', note: 'test 7' });
      assert.ok(Math.abs(Date.now() - Date.parse(at)) < 60000);
      assert.equal(JSON.stringify([(await ok('GET', '/projects/p/tasks')).tasks, await app.comments(id)]), before);
      await act(id, 'approve', { actor: 'user' });
      assert.equal(await t.state(), 'checked', 'an approved task is no work');
      await act(id, 'claim').catch(() => {});
      await app.put(id, { status: 'in-progress', adminOverride: true, reason: 'x' });
      assert.equal(await t.state(), 'building');
      await act(id, 'claim');
      assert.equal((await act(id, 'complete')).checksDue.length, 1, 'due again');
      assert.equal(await t.state(), 'built');
    });
    await check('what cannot be a comparison is refused, and nothing is saved', async () => {
      const t = await fresh();
      await t.built('Work');
      for (const [body, code, error] of [
        [{ agent: undefined }, 400, 'AGENT_INVALID'], [{ agent: 'Not An Id' }, 400, 'AGENT_INVALID'],
        [{ result: 'unchecked' }, 400, 'CHECK_INVALID'], [{ result: undefined }, 400, 'CHECK_INVALID'],
        [{ version: undefined }, 400, 'VERSION_INVALID'], [{ version: '1' }, 400, 'VERSION_INVALID'], [{ version: 9 }, 404, 'VERSION_NOT_FOUND'],
        [{ result: 'deviates', task: 'T-999' }, 400, 'CHECK_INVALID'],
      ]) {
        const answer = await t.check(body);
        assert.deepEqual([answer.status, answer.body.code], [code, error], JSON.stringify(body));
      }
      assert.equal((await app.api('POST', '/projects/p/design/D-999/check', { agent: AGENT, result: 'matches', version: 1 })).status, 404);
      assert.deepEqual([await t.state(), (await t.read()).lastCheck], ['built', null]);
      assert.ok(says((await t.check({ note: '' })).body.warnings, /^note is missing/));
    });
    await check('a comparison with an earlier version counts for that one, and its version is held', async () => {
      const t = await fresh();
      await t.built('Work');
      await t.write(TEXT('Two.'));
      const { body } = await t.check({ version: 1 });
      assert.equal(body.state, 'changed');
      assert.ok(says(body.warnings, /has changed: this result is about version 1, the current one is version 2/));
      // Two edits of the file in a row are one version, unless somebody compared it.
      const file = await t.file();
      fs.writeFileSync(file, TEXT('By hand.'));
      const { version } = await t.read();
      assert.equal((await t.check()).body.state, 'checked');
      fs.writeFileSync(file, TEXT('By hand, at once.'));
      assert.deepEqual([(await t.read()).version, await t.state()], [version + 1, 'changed']);
    });
    await check('if the file was edited under the same version, the revision says which text was compared', async () => {
      const t = await fresh();
      await t.built('Work');
      const file = await t.file();
      fs.writeFileSync(file, TEXT('Read by the agent.'));
      const { version, revision } = await t.read();
      fs.writeFileSync(file, TEXT('Never read by it.'));
      const now = await t.read();
      assert.equal(now.version, version);
      for (const body of [{}, { revision }]) assert.deepEqual([(await t.check(body)).status, await t.state()], [409, 'built']);
      assert.equal((await t.check({ revision: now.revision })).body.state, 'checked');
    });
    await check('one that deviates is a question to the user on the task that was finished last, and is settled like every other one', async () => {
      const t = await fresh();
      const first = await t.built('First');
      const last = await t.built('Last');
      const { body } = await t.check({ result: 'deviates', note: 'No date.' });
      assert.deepEqual([body.state, body.question.task], ['checked', last.id]);
      const [asked] = (await t.read()).deviations;
      assert.deepEqual([asked.id, asked.task.id, asked.scope, asked.agent, asked.note], [body.question.id, last.id, 'topic', 'reviewer', 'No date.']);
      assert.ok((await app.questions()).some(({ id }) => id === asked.id));
      // Another one takes its place, on the task that was named.
      const again = await t.check({ result: 'deviates', note: 'Still none.', task: first.id });
      assert.deepEqual((await t.read()).deviations.map(({ id, task }) => [id, task.id]), [[again.body.question.id, first.id]]);
      // The design stays: the task goes back to work, and after that a comparison is due.
      const reason = 'The date is needed.';
      const answer = await ok('POST', `${t.url}/answers`, { kind: 'reopen', target: again.body.question.id, text: reason });
      assert.deepEqual([answer.task.status, await t.state()], ['in-progress', 'building']);
      assert.equal((await act(first.id, 'claim')).assignment.sentBack.reason, reason);
      assert.equal((await act(first.id, 'complete')).checksDue.length, 1);
      // One that matches answers what an earlier one asked.
      await t.check({ result: 'deviates', note: 'A detail.' });
      assert.equal((await t.read()).deviations.length, 1);
      assert.equal((await t.check()).body.state, 'checked');
      assert.equal((await t.read()).deviations.length, 0);
    });
    await check('one that matches answers no deviation a task has reported for itself', async () => {
      const t = await fresh();
      const { id } = await t.task('Work');
      await act(id, 'claim');
      await act(id, 'complete', { design: { result: 'deviates', version: 1, note: 'Red.' } });
      await t.check();
      assert.equal((await t.read()).deviations.length, 1);
    });
    await check('without a task it can match, but a deviation has nobody to go back to', async () => {
      const t = await fresh();
      assert.equal(await t.state(), 'draft');
      const refused = await t.check({ result: 'deviates' });
      assert.deepEqual([refused.status, refused.body.code], [409, 'TOPIC_HAS_NO_TASK']);
      assert.equal((await t.check()).body.state, 'checked');
    });
    await check('if the question cannot be written, nothing is saved, and the answer says so', async () => {
      const t = await fresh();
      await t.built('Work');
      app.sql("CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.type = 'comment_added' BEGIN SELECT RAISE(ABORT, 'refused'); END");
      try {
        const { status: code, body } = await t.check({ result: 'deviates' });
        assert.deepEqual([code, body.code], [503, 'CHECK_NOT_SAVED']);
      } finally { app.sql('DROP TRIGGER refuse'); }
      assert.deepEqual([await t.state(), (await t.read()).lastCheck], ['built', null]);
    });
  });
}

async function approving() {
  console.log('# 3. the approval');
  await withProject(async (app) => {
    const { act, fresh, ok, put, status, statuses } = app;
    await check('the topic is done, and its tasks in review are approved, each with a note in its history', async () => {
      const t = await fresh();
      const [a, b] = [await t.built('A'), await t.built('B')];
      await act(b.id, 'approve', { actor: 'user' });
      await t.check();
      assert.deepEqual((await t.read()).work.review, [{ id: a.id, title: 'A' }]);
      const { status: code, body } = await t.approve({ actor: 'alice' });
      assert.deepEqual([code, body.approved, body.warnings, body.approval.compared, body.approval.by], [200, [a.id], [], true, 'alice']);
      assert.deepEqual([await t.state(), await status(a.id)], ['done', 'done']);
      assert.ok((await app.comments(a.id)).some(({ message, author }) => author === 'alice' && new RegExp(`Approved by alice .*design topic ${t.id}, version 1`).test(message)));
      const again = await t.approve();
      assert.deepEqual([again.body.repeated, again.body.approved, (await t.read()).approval.by], [true, [], 'alice'], 'a second click changes nothing');
    });
    await check('never approved: what is at work, open, blocked or in the trash, and a main task that only has a subtask in the topic', async () => {
      const t = await fresh();
      const ready = await t.built('Ready');
      const blocked = await t.built('Blocked');
      await put(blocked.id, { workState: 'blocked', workStateDetails: { reason: 'Waits.' } });
      const trashed = await t.built('Trashed');
      await put(trashed.id, { trashedAt: new Date().toISOString() });
      const working = await t.task('Working');
      await act(working.id, 'claim');
      const open = await t.task('Open');
      const { parent, subtasks: [sub] } = await ok('POST', '/projects/p/tasks', { parent: { title: 'Elsewhere', status: 'open' }, subtasks: [{ title: 'Sub', status: 'open', design: { topic: t.id } }] });
      await act(sub.id, 'claim');
      await act(sub.id, 'complete');
      assert.equal(await status(parent.id), 'review');
      const { body } = await t.approve();
      assert.deepEqual(body.approved.sort(), [ready.id, sub.id].sort());
      assert.deepEqual(await statuses([ready.id, sub.id, blocked.id, trashed.id, working.id, open.id, parent.id]), ['done', 'done', 'review', 'review', 'in-progress', 'open', 'review']);
      assert.ok(says(body.warnings, new RegExp(`Not approved.*${blocked.id} \\(blocked\\), ${working.id} \\(in-progress\\), ${open.id} \\(open\\)`)), `${body.warnings}`);
      // What was there already does not take the approval back, what goes on does.
      assert.equal(await t.state(), 'done');
      await act(working.id, 'complete');
      assert.equal(await t.state(), 'building', 'nobody has looked at that');
      await put(open.id, { trashedAt: new Date().toISOString() });
      assert.equal(await t.state(), 'built');
    });
    await check('a main task of the topic is approved with it once all its subtasks are finished', async () => {
      const t = await fresh();
      const { parent, subtasks: [one, two] } = await ok('POST', '/projects/p/tasks', { parent: { title: 'P', status: 'open', design: { topic: t.id } }, subtasks: [{ title: 'S', status: 'open' }, { title: 'T', status: 'open' }] });
      await act(one.id, 'claim');
      await act(one.id, 'complete');
      const first = await t.approve();
      assert.deepEqual([first.body.approved, await status(parent.id)], [[one.id], 'in-progress']);
      await act(two.id, 'claim');
      await act(two.id, 'complete');
      const second = await t.approve();
      assert.deepEqual([second.body.approved, await status(parent.id), await t.state()], [[two.id, parent.id], 'done', 'done']);
    });
    await check('nothing is approved that nobody has seen: another text, another task in review, one that went back', async () => {
      const t = await fresh();
      const a = await t.built('A');
      const seen = await t.read();
      const body = { expectedRevision: seen.revision, tasks: seen.work.review.map(({ id }) => id) };
      const refused = async (code, error, more = {}) => {
        const answer = await t.approve({ ...body, ...more });
        assert.deepEqual([answer.status, answer.body.code], [code, error]);
        assert.notEqual(await t.state(), 'done');
        return answer.body;
      };
      await refused(400, 'APPROVAL_INVALID', { tasks: undefined });
      await refused(400, 'APPROVAL_INVALID', { tasks: 'T-001' });
      await refused(400, 'TOPIC_REVISION_REQUIRED', { expectedRevision: undefined });
      const b = await t.built('B');
      const { error, work } = await refused(409, 'APPROVAL_CHANGED');
      assert.ok(error.includes(`${b.id} came to review`) && work.review.length === 2);
      await act(b.id, 'approve', { actor: 'user' });
      await put(a.id, { status: 'in-progress' });
      assert.match((await refused(409, 'APPROVAL_CHANGED')).error, new RegExp(`${a.id} cannot be approved any more`));
      await put(a.id, { status: 'review' });
      await t.write(TEXT('Two.'));
      await refused(409, 'TOPIC_REVISION_CONFLICT');
      assert.deepEqual(await statuses([a.id]), ['review']);
    });
    // What somebody saw, and what happened before they pressed the button (M1).
    for (const [name, happens, ends] of [
      ['another comparison says that it deviates', t => t.check({ result: 'deviates', note: 'Red.' }), 'checked'],
      ['a task was rejected and finished anew', async (t, a) => {
        await ok('POST', `/projects/p/tasks/${a.id}/reject`, { actor: 'human', reason: 'Not yet.' });
        await act(a.id, 'claim');
        await act(a.id, 'complete');
      }, 'built'],
      ['another task of the topic was begun', async (t) => { const { id } = await t.task('Late'); await act(id, 'claim'); }, 'building'],
    ]) {
      await check(`nothing is approved if ${name} since`, async () => {
        const t = await fresh();
        const [a, b] = [await t.built('A'), await t.built('B')];
        await t.check();
        const request = await t.look();
        await happens(t, a);
        const { status: code, body } = await t.approve(request);
        assert.deepEqual([code, body.code], [409, 'APPROVAL_CHANGED']);
        assert.match(body.error, /somebody has worked on a task or compared the result\. Nothing was approved/);
        const now = await t.read();
        assert.deepEqual([body.work, await statuses([a.id, b.id]), now.approval, now.state], [now.work, ['review', 'review'], null, ends]);
        assert.equal((await t.approve(await t.look())).status, 200, 'after another look it works');
      });
    }
    await check('without expectedWork a request is taken as before, and one that is no text is refused', async () => {
      const t = await fresh();
      const { id } = await t.built('A');
      await t.check();
      const { expectedWork, ...earlier } = await t.look();
      assert.deepEqual([(await t.approve({ ...earlier, expectedWork: 7 })).body.code, await status(id)], ['APPROVAL_INVALID', 'review']);
      await t.check();
      assert.notEqual((await t.look()).expectedWork, expectedWork);
      assert.deepEqual([(await t.approve(earlier)).status, await t.state()], [200, 'done']);
    });
    await check('a task of another topic is named as such', async () => {
      const [t, u] = [await fresh(), await fresh()];
      const [mine, other, back] = [await t.built('A'), await u.built('B'), await t.built('C')];
      const refused = async more => (await t.approve({ tasks: [mine.id, back.id, ...more] })).body;
      assert.match((await refused([other.id])).error, new RegExp(`: ${other.id} does not belong to ${t.id}\\. Nothing`));
      await put(back.id, { trashedAt: new Date().toISOString() });
      assert.match((await refused([other.id, 'T-999'])).error, new RegExp(`${back.id} cannot be approved any more, and ${other.id}, T-999 do not belong to ${t.id}`));
      assert.deepEqual(await statuses([mine.id, other.id]), ['review', 'review']);
    });
    await check('a main task stays in review with a part that is blocked or belongs to another topic', async () => {
      for (const apart of ['blocked', 'elsewhere']) {
        const [t, u] = [await fresh(), await fresh()];
        const { parent, subtasks: [one, two] } = await ok('POST', '/projects/p/tasks', { parent: { title: 'P', status: 'open', design: { topic: t.id } }, subtasks: [{ title: 'S', status: 'open' }, { title: 'T', status: 'open', ...(apart === 'elsewhere' && { design: { topic: u.id } }) }] });
        for (const { id } of [one, two]) { await act(id, 'claim'); await act(id, 'complete'); }
        if (apart === 'blocked') await put(two.id, { workState: 'blocked', workStateDetails: { reason: 'Waits.' } });
        assert.deepEqual((await t.read()).work.open.find(({ id }) => id === parent.id), { id: parent.id, title: 'P', status: 'review', blocked: false, left: [two.id] }, apart);
        const { body } = await t.approve(await t.look());
        assert.deepEqual([body.approved, await statuses([parent.id, two.id])], [[one.id], ['review', 'review']], apart);
        assert.ok(says(body.warnings, new RegExp(`${parent.id} \\(waits for ${two.id}\\)`)), `${body.warnings}`);
        if (apart === 'blocked') await put(two.id, { workState: 'working' });
        await act(two.id, 'approve', { actor: 'user' });
        assert.deepEqual((await t.approve(await t.look())).body.approved, [parent.id], 'once the part is over it goes along');
      }
    });
    await check('putting a task away that nobody finished is no work: the topic stays checked, and done', async () => {
      const t = await fresh();
      const [built, never, later] = [await t.built('Built'), await t.task('Never', { status: 'backlog' }), await t.task('Later', { status: 'backlog' })];
      await t.check();
      await put(never.id, { status: 'archived' });
      assert.equal(await t.state(), 'checked');
      const { work } = await t.read();
      assert.deepEqual([work.dropped, work.sendBack], [[{ id: never.id, title: 'Never' }], [{ id: built.id, title: 'Built' }]], 'it is named, and is nothing to send back');
      await t.approve();
      await put(later.id, { status: 'archived' });
      assert.equal(await t.state(), 'done');
      await put(built.id, { status: 'archived' });
      assert.deepEqual([await t.state(), (await t.read()).work.dropped.length, (await t.read()).work.sendBack[0].id], ['done', 2, built.id], 'a finished one in the archive can go back');
      // One that somebody began after that is work, also if it is put away.
      const begun = await t.task('Begun');
      await act(begun.id, 'claim');
      await put(begun.id, { status: 'archived' });
      assert.equal(await t.state(), 'built');
    });
    await check('without the last open task the topic is built as well, and whoever puts that away hears it', async () => {
      const t = await fresh();
      const [built, open] = [await t.built('Built'), await t.task('Open')];
      const before = Date.now();
      const { checksDue } = await ok('PUT', `/projects/p/tasks/${open.id}`, { status: 'archived' });
      assert.deepEqual([checksDue.map(({ topic, version }) => [topic, version]), await t.state()], [[[t.id, 1]], 'built']);
      assert.ok(Date.parse((await t.read()).work.workedAt) >= before, 'and it is built since then only');
      await act(built.id, 'approve', { actor: 'user' });
      assert.ok(!('checksDue' in await ok('PUT', `/projects/p/tasks/${built.id}`, { status: 'archived' })), 'not with one that was finished');
      const u = await fresh();
      await u.built('Built');
      const last = await u.task('Open');
      await u.approve();
      assert.ok(!('checksDue' in await ok('PUT', `/projects/p/tasks/${last.id}`, { status: 'archived' })), 'nor in a topic that is done');
      const v = await fresh();
      const never = await v.task('Never begun');
      assert.ok(!('checksDue' in await ok('PUT', `/projects/p/tasks/${never.id}`, { status: 'archived' })), 'nor if nothing was built');
    });
    await check('an older task that is linked after the approval makes the topic “building” again; a finished one does not', async () => {
      const t = await fresh();
      const old = async (title, more) => (await ok('POST', '/projects/p/tasks', { title, status: 'backlog', ...more })).task.id;
      const [backlog, review, done, main] = [await old('Old'), await old('In review'), await old('Finished'), await old('Main')];
      const part = await old('Part', { parentId: main });
      for (const id of [review, done]) { await act(id, 'claim'); await act(id, 'complete'); }
      await act(done, 'approve', { actor: 'user' });
      await t.built('A');
      await t.check();
      await t.approve();
      await t.link(done);
      assert.equal(await t.state(), 'done', 'it was approved before');
      await t.link(backlog);
      assert.equal(await t.state(), 'building');
      await put(backlog, { design: null });
      assert.equal(await t.state(), 'done', 'as if it had never been there');
      await t.link(main);
      assert.deepEqual([await t.state(), (await t.read()).work.open.map(({ id }) => id)], ['building', [main, part]], 'with its parts');
      await put(main, { design: null });
      await t.link(review);
      assert.equal(await t.state(), 'built', 'nobody has compared or approved that');
      assert.deepEqual([(await t.approve(await t.look())).body.approved, await t.state()], [[review], 'done']);
    });
    await check('what the user took as built is no change to compare or approve anew; anything beside it is', async () => {
      const accept = async (t, target) => ok('POST', `${t.url}/answers`, { kind: 'accept', target, expectedRevision: (await t.read()).revision });
      const deviating = async (t, title) => { const { id } = await t.task(title); await act(id, 'claim'); return (await act(id, 'complete', { design: { result: 'deviates', version: (await t.read()).version, note: `${title} is red.` } })).question.id; };
      const t = await fresh();
      const [one, two] = [await deviating(t, 'One'), await deviating(t, 'Two')];
      const { body: { question: { id: whole } } } = await t.check({ result: 'deviates', note: 'No date.' });
      const states = [await t.state()];
      for (const target of [one, two, whole]) { await accept(t, target); states.push(await t.state()); }
      assert.deepEqual([states, (await t.read()).version], [['checked', 'changed', 'changed', 'checked'], 4], 'only once none of them is open');
      assert.equal((await t.approve(await t.look())).body.approval.compared, true);

      // The same after the approval, which leaves deviations open.
      const u = await fresh();
      const [red, blue] = [await deviating(u, 'Red'), await deviating(u, 'Blue')];
      await u.approve();
      assert.equal(await u.state(), 'done');
      await accept(u, red);
      assert.equal(await u.state(), 'changed');
      await accept(u, blue);
      assert.deepEqual([await u.state(), (await u.read()).approval.version, (await u.read()).version], ['done', 1, 3]);
      await u.write((await u.read()).content.replace('One.', 'One and a half.'));
      assert.equal(await u.state(), 'changed', 'another change of the content');
      await u.write((await u.read()).content.replace('One and a half.', 'One.'));
      assert.equal(await u.state(), 'done', 'taken back');

      // Another change before the acceptance counts, too.
      const v = await fresh();
      const green = await deviating(v, 'Green');
      await v.check();
      await v.write((await v.read()).content.replace('One.', 'Two.'));
      await accept(v, green);
      assert.equal(await v.state(), 'changed');
    });
    await check('who approves follows the rules for approving a task', async () => {
      const t = await fresh();
      const { id } = await t.built('A');
      for (const [actor, code] of [['alice (gateway:alice-1)', 'GATEWAY_NAME_RESERVED'], [7, 'ACTOR_INVALID']]) {
        for (const answer of [await t.approve({ actor }), await t.withdraw({ actor })]) assert.deepEqual([answer.status, answer.body.code], [400, code]);
      }
      assert.deepEqual([await status(id), await t.state()], ['review', 'built']);
    });
    await check('without a comparison it works, and says so for good', async () => {
      const t = await fresh();
      await t.built('A');
      const { body } = await t.approve();
      assert.ok(says(body.warnings, /Nobody had compared the result with version 1/));
      assert.deepEqual([body.approval.compared, (await t.read()).approval.compared, await t.state()], [false, false, 'done']);
    });
    await check('open questions, assumptions and deviations are named, and stay open', async () => {
      const t = await fresh(TEXT('One.', OPEN_POINTS));
      await t.built('A');
      await t.check({ result: 'deviates', note: 'Red.' });
      const { body } = await t.approve();
      assert.ok(says(body.warnings, /Still open on D-\d+: 1 deviation, 1 open question, 1 assumption\. The approval answers none of it/), `${body.warnings}`);
      assert.deepEqual([body.open.deviations.length, body.open.questions[0].text, body.open.assumptions.length], [1, 'Who may extend?', 1]);
      const { deviations, openQuestions, assumptions, state } = await t.read();
      assert.deepEqual([deviations.length, openQuestions.length, assumptions.length, state], [1, 1, 1, 'done']);
    });
    await check('a change of the content overtakes it; one of the language, white space and a confirmed assumption do not', async () => {
      const t = await fresh(TEXT('One.', OPEN_POINTS));
      await t.built('A');
      await t.check();
      await t.approve();
      await t.write(TEXT('One!', OPEN_POINTS), { editorial: true });
      assert.equal(await t.state(), 'done');
      fs.appendFileSync(await t.file(), '\n\n');
      assert.equal(await t.state(), 'done');
      const { assumptions: [{ id }], revision } = await t.read();
      await ok('POST', `${t.url}/answers`, { kind: 'confirm', target: id, expectedRevision: revision });
      assert.equal(await t.state(), 'done');
      await t.write((await t.read()).content.replace('One!', 'Two.'));
      const now = await t.read();
      assert.deepEqual([now.state, now.version, now.approval.version], ['changed', 2, 1], 'the approval can still be seen');
      assert.equal((await t.approve()).body.approval.version, 2);
      assert.equal(await t.state(), 'done');
    });
    await check('new work overtakes it, too, and after that a comparison is due', async () => {
      const t = await fresh();
      await t.built('A');
      await t.check();
      await t.approve();
      const { id } = await t.task('More');
      assert.equal(await t.state(), 'building');
      await act(id, 'claim');
      assert.equal((await act(id, 'complete')).checksDue.length, 1);
      assert.equal(await t.state(), 'built');
    });
    await check('it can be taken back, and no task changes by that', async () => {
      const t = await fresh();
      const { id } = await t.built('A');
      await t.check();
      assert.deepEqual([(await t.withdraw()).status, (await t.withdraw()).body.code], [409, 'NOT_APPROVED']);
      await t.approve();
      const before = JSON.stringify([(await ok('GET', '/projects/p/tasks')).tasks, await app.comments(id)]);
      assert.equal((await t.withdraw()).body.withdrawn, true);
      assert.deepEqual([await t.state(), (await t.read()).approval], ['checked', null]);
      assert.equal(JSON.stringify([(await ok('GET', '/projects/p/tasks')).tasks, await app.comments(id)]), before);
      assert.equal((await t.withdraw()).body.code, 'NOT_APPROVED');
      assert.equal((await t.approve()).body.approval.compared, true);
      assert.equal(await t.state(), 'done');
    });
    await check('if it stops halfway, the answer says what is approved, the topic is not done, and the same request goes on', async () => {
      const t = await fresh();
      const [a, b, c] = [await t.built('A'), await t.built('B'), await t.built('C')];
      const { revision, work } = await t.read();
      const request = { expectedRevision: revision, tasks: work.review.map(({ id }) => id), expectedWork: work.seen };
      const [{ task_id: row }] = app.rows(`SELECT task_id FROM events WHERE type = 'task_updated' AND json_extract(data, '$.new_value.flowboard.id') = '${b.id}' LIMIT 1`);
      app.sql(`CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.task_id = '${row}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
      try {
        const { status: code, body } = await t.approve(request);
        assert.deepEqual([code, body.code, body.approved, body.left], [503, 'APPROVAL_NOT_FINISHED', [a.id], [b.id, c.id]]);
        assert.ok(body.error.includes(`Approved so far: ${a.id}. ${b.id} could not be approved`), body.error);
      } finally { app.sql('DROP TRIGGER refuse'); }
      assert.deepEqual([await statuses([a.id, b.id, c.id]), await t.state()], [['done', 'review', 'review'], 'built']);
      const { body } = await t.approve(request);
      assert.deepEqual([body.approved, await t.state()], [[b.id, c.id], 'done']);
      // The other half: the tasks are approved, and only the topic is not.
      const u = await fresh();
      const { id } = await u.built('A');
      app.sql("CREATE TRIGGER refuse BEFORE INSERT ON design_reviews BEGIN SELECT RAISE(ABORT, 'refused'); END");
      try {
        const refused = await u.approve({ tasks: [id] });
        assert.deepEqual([refused.status, refused.body.code, refused.body.approved], [503, 'APPROVAL_NOT_FINISHED', [id]]);
      } finally { app.sql('DROP TRIGGER refuse'); }
      assert.deepEqual([await status(id), await u.state()], ['done', 'built']);
      assert.equal((await u.approve({ tasks: [id] })).status, 200);
      assert.equal(await u.state(), 'done');
    });
  });
}

async function sendingBack() {
  console.log('# 4. something is off');
  await withProject(async (app) => {
    const { act, fresh, ok, put, status } = app;
    await check('a finished task goes back to work with what the user wrote, and nothing waits for the user', async () => {
      const t = await fresh();
      const { id } = await t.built('A');
      await t.check();
      await t.approve();
      const text = 'The date is missing on the phone.';
      const { status: code, body } = await t.rework({ target: id, text });
      assert.deepEqual([code, body.reopened, body.task.status, await t.state()], [200, true, 'in-progress', 'building']);
      assert.deepEqual([(await t.read()).deviations, (await app.questions()).filter(({ taskId }) => taskId === id)], [[], []]);
      const count = (await app.comments(id)).length;
      const again = await t.rework({ target: id, text });
      assert.deepEqual([again.body.repeated, (await app.comments(id)).length], [true, count], 'sent twice, entered once');
      const { assignment } = await act(id, 'claim');
      assert.deepEqual([assignment.sentBack.topic, assignment.sentBack.reason], [t.id, text]);
      assert.equal((await act(id, 'complete')).checksDue.length, 1);
      assert.equal(await t.state(), 'built', 'what was compared before does not count any more');
    });
    await check('it needs words, and a task of this topic that can go back', async () => {
      const [t, u] = [await fresh(), await fresh()];
      const { id } = await t.built('A');
      const { id: other } = await u.built('B');
      for (const [body, code, error] of [
        [{ target: id }, 400, 'ANSWER_TEXT_REQUIRED'], [{ target: id, text: '  ' }, 400, 'ANSWER_TEXT_REQUIRED'], [{ text: 'x' }, 400, 'ANSWER_INVALID'],
        [{ target: other, text: 'x' }, 404, 'POINT_NOT_FOUND'], [{ target: 'T-999', text: 'x' }, 404, 'POINT_NOT_FOUND'], [{ target: id, text: 'x', ask: true }, 409, 'NOT_ENTERED'],
      ]) {
        const answer = await t.rework(body);
        assert.deepEqual([answer.status, answer.body.code], [code, error], JSON.stringify(body));
      }
      await put(id, { trashedAt: new Date().toISOString() });
      assert.equal((await t.rework({ target: id, text: 'x' })).body.code, 'TASK_NOT_REOPENABLE');
      assert.equal(await status(id), 'review');
    });
    await check('if the reason is not saved, it is said, and the next try adds it', async () => {
      const t = await fresh();
      const { id } = await t.built('A');
      app.sql("CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.type = 'comment_added' BEGIN SELECT RAISE(ABORT, 'refused'); END");
      try {
        assert.equal((await t.rework({ target: id, text: 'Red.' })).body.code, 'ANSWER_NOT_SAVED');
      } finally { app.sql('DROP TRIGGER refuse'); }
      assert.equal(await status(id), 'in-progress');
      assert.equal((await t.rework({ target: id, text: 'Red.' })).body.reopened, false);
      assert.equal((await act(id, 'claim')).assignment.sentBack.reason, 'Red.');
      await ok('GET', '/projects/p/questions');
    });
  });
}

async function keeping() {
  console.log('# 5. nothing is lost');
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-approval-copy-'));
  let expected;
  const seen = async (app, ids) => Promise.all(ids.map(async (id) => { const { state, lastCheck, approval } = await app.topic(id); return { id, state, lastCheck, approval }; }));
  try {
    await withProject(async (app) => {
      const { fresh, ok } = app;
      const [done, checked, building] = [await fresh(), await fresh(), await fresh()];
      for (const t of [done, checked]) { await t.built('A'); await t.check(); }
      await done.approve();
      await building.built('A');
      await building.check();
      await building.task('Later');
      const ids = [done.id, checked.id, building.id];
      const before = await seen(app, ids);
      assert.deepEqual(before.map(({ state }) => state), ['done', 'checked', 'building']);

      await check('the snapshot of the dashboard changes with a comparison, an approval, and when it is taken back', async () => {
        const stamp = async () => (await ok('GET', '/dashboard/snapshot/v1?project=p')).designStamp;
        const values = [await stamp()];
        const t = await fresh();
        await t.built('A');
        for (const step of [() => t.check(), () => t.approve(), () => t.withdraw()]) { await step(); values.push(await stamp()); }
        assert.equal(new Set(values.map(value => JSON.stringify(value))).size, values.length, JSON.stringify(values));
        assert.deepEqual(await stamp(), await stamp());
      });
      await check('another display name keeps them', async () => {
        await ok('PUT', '/projects/p', { displayName: 'Another name' });
        assert.deepEqual(await seen(app, ids), before);
      });
      await check('a project that is deleted and restored has them again', async () => {
        await ok('PUT', '/projects/p', { archived: true });
        await ok('DELETE', '/projects/p?hardDelete=true&confirm=p');
        await ok('POST', '/projects/p/restore', {});
        await ok('PUT', '/projects/p', { archived: false });
        assert.deepEqual(await seen(app, ids), before);
      });
      await check('an export says that they stay, and names how many; the imported topic starts anew', async () => {
        const bundle = await ok('GET', '/projects/p/export');
        const warning = bundle.manifest.warnings.find(({ code }) => code === 'DESIGN_REVIEWS_LEFT_OUT');
        assert.match(warning?.message || '', /^The last comparison or approval of 4 design topics stays in this project/);
        const preview = await (await fetch(`${app.base}/api/projects/import/preview`, { method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json' }, body: JSON.stringify(bundle) })).json();
        assert.ok(JSON.stringify(preview).includes('"approvals"'), JSON.stringify(preview).slice(0, 500));
      });
      expected = { before: await seen(app, ids), ids };
      for (const file of [app.dbPath, app.cacheDbPath]) { const db = new Database(file); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); }
      fs.cpSync(app.tempRoot, copy, { recursive: true });
    });
    await withProject(app => check('they are there after a restart', async () => assert.deepEqual(await seen(app, expected.ids), expected.before)), { from: copy });
    await check('a new project under the name of another one does not see them', () => {
      const db = new Database(path.join(copy, 'flowboard.db'));
      try {
        const count = () => db.prepare("SELECT count(*) AS n FROM design_reviews WHERE project = 'p'").all()[0].n;
        assert.ok(count() > 0);
        require('./design-versions.js').setAsideVersions(db, 'p');
        assert.equal(count(), 0);
      } finally { db.close(); }
    });
  } finally { fs.rmSync(copy, { recursive: true, force: true }); }
}

(async () => {
  await states();
  await comparing();
  await approving();
  await sendingBack();
  await keeping();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
