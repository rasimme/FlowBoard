'use strict';

/**
 * T-552: one request must not stop the others. A write the database refuses once was refused
 * for every project until the next start, and a boolean where a name belongs ended the server.
 * Over HTTP, with a server of its own and two projects.
 *
 * Run: node test-refused-writes.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0;
const failures = [];
const nested = (depth, core = '1') => '['.repeat(depth) + core + ']'.repeat(depth);
const T = '/projects/alpha/tasks';
const FIELD = { status: 'review' };

// [name, status the task starts with, method, path, body as JSON text, what the message names]
const task = id => `${T}/${id}`;
const on = action => id => `${T}/${id}/${action}`;
const json = value => JSON.stringify(value);
const REFUSED = [
  ['PUT completed nested 1100 levels deep', {}, 'PUT', task, `{"completed":${nested(1100)}}`, /completed/],
  ['PUT completed nested, with a title', {}, 'PUT', task, `{"title":"Other","completed":${nested(1100)}}`, /completed/],
  ['PUT completed nested, on the way to done', {}, 'PUT', task, `{"status":"done","completed":${nested(1100)}}`, /completed/],
  ...[true, 5, {}, 'soon', '2026-02-30', ''].map(value => [`PUT completed ${json(value)}`, {}, 'PUT', task, json({ completed: value }), /completed/]),
  ['POST structuredDecisions nested 1100 levels deep', {}, 'POST', () => T, `{"title":"x","structuredDecisions":{"a":${nested(1100)}}}`, /structuredDecisions/],
  ...['question', 'answer', null].flatMap(kind => [true, false, 5, {}, ['human']].map(author => (
    [`comment, kind ${kind}, author ${json(author)}`, {}, 'POST', on('comment'), json({ message: 'm', kind, author, questionId: 1 }), /author/]))),
  ['comment, agent true', {}, 'POST', on('comment'), json({ message: 'm', kind: 'question', agent: true }), /agent/],
  ...[true, 5, {}, ['a']].flatMap(actor => [
    [`approve, actor ${json(actor)}`, FIELD, 'POST', on('approve'), json({ actor }), /actor/],
    [`reject, actor ${json(actor)}`, FIELD, 'POST', on('reject'), json({ actor, reason: 'r' }), /actor/],
  ]),
];

async function session(fn, options) {
  await withIsolatedDashboard(async (server) => {
    const send = async (method, url, body) => {
      const response = await fetch(`${server.base}/api${url}`, {
        method, body, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const ok = async (method, url, body) => {
      const answer = await server.api(method, url, body);
      assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${json(answer.body)}`);
      return answer.body;
    };
    for (const name of ['alpha', 'beta']) await ok('POST', '/projects', { name });
    // Every kind of write, in both projects.
    const goesOn = async () => {
      assert.equal(server.child.exitCode ?? server.child.signalCode, null, `the server has ended: ${server.readLogs().slice(-300)}`);
      for (const project of ['alpha', 'beta']) {
        const { task: { id } } = await ok('POST', `/projects/${project}/tasks`, { title: 'Next', status: 'open' });
        await ok('PUT', `/projects/${project}/tasks/${id}`, { completed: '2026-12-24' });
        await ok('POST', `/projects/${project}/tasks/${id}/claim`, { agent: 'worker' });
        await ok('POST', `/projects/${project}/tasks/${id}/checkpoint`, { agent: 'worker', message: 'Half' });
        await ok('POST', `/projects/${project}/tasks/${id}/comment`, { author: 'human', message: 'Why?', kind: 'question' });
      }
    };
    await fn({ ...server, send, ok, goesOn });
  }, options);
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
    return true;
  } catch (error) {
    failures.push(name);
    console.log(`  not ok - ${name}: ${error.message.split('\n').slice(0, 5).join(' | ')}`);
    return false;
  }
}

// Whatever way such a value comes in, the event store says what it is and goes on.
async function behindTheRoutes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-refused-'));
  try {
    Object.assign(process.env, { OPENCLAW_WORKSPACE: root, FLOWBOARD_POLICY_LEDGER_DIR: path.join(root, 'policy') });
    const hzl = require('./hzl-service.js');
    await hzl.init(path.join(root, 'flowboard.db'));
    const { id } = hzl.createTask('p', { title: 'A task' });
    await check('without the route: 400, and other projects go on', () => {
      for (let again = 0; again < 2; again += 1) {
        assert.throws(() => hzl.updateTask('p', id, { completed: JSON.parse(nested(1100)) }), { status: 400, code: 'EVENT_DATA_TOO_DEEP' });
        hzl.createTask('q', { title: 'Another project' });
      }
      hzl.updateTask('p', id, { title: 'Changed' });
      assert.equal(hzl.getTask('p', id).title, 'Changed');
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

// The same over HTTP: a route that forgets to look at a value does not end the server (T-559).
async function unchecked() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-unchecked-'));
  const forget = path.join(root, 'forget.cjs');
  fs.writeFileSync(forget, `require(${json(path.join(__dirname, 'task-request.js'))}).nameError = () => null;`);
  try {
    await session(async ({ send, ok, goesOn }) => {
      await check('a boolean that no route has refused is an error, and the server goes on', async () => {
        const { task: { id } } = await ok('POST', T, { title: 'x' });
        const answer = await send('POST', `${T}/${id}/comment`, json({ message: 'm', author: true })).catch(error => ({ status: 0, body: error.message }));
        await goesOnOr(answer, goesOn);
        assert.equal(answer.status, 400, json(answer.body));
        assert.match(answer.body.error, /boolean/);
      });
    }, { env: { NODE_OPTIONS: `--require ${json(forget)}` } });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

async function main() {
  await behindTheRoutes();
  await unchecked();
  // A server of its own after each failure: it may take nothing any more.
  const open = [...REFUSED];
  while (open.length) {
    await session(async ({ api, send, ok, goesOn }) => {
      let fine = true;
      while (fine && open.length) {
        const [name, start, method, url, body, field] = open.shift();
        const { task: { id } } = await ok('POST', T, { title: 'Before', ...start });
        const state = async () => [(await api('GET', `${T}?includeArchived=true`)).body.tasks, (await api('GET', `${T}/${id}/comments`)).body.comments];
        const before = await state();
        fine = await check(name, async () => {
          const answer = await send(method, url(id), body).catch(error => ({ status: 0, body: error.message }));
          await goesOnOr(answer, goesOn);
          assert.equal(answer.status, 400, json(answer.body));
          assert.match(answer.body.error, field);
          const [tasks, comments] = await state();
          assert.deepEqual([tasks.filter(t => before[0].some(b => b.id === t.id)), comments], before, 'nothing was changed');
        });
      }
    });
  }
  await session(async ({ send, ok, goesOn }) => {
    const { note } = await ok('POST', '/projects/alpha/canvas/notes', { text: 'One' });
    const { note: other } = await ok('POST', '/projects/alpha/canvas/notes', { text: 'Two' });
    const canvas = '/projects/alpha/canvas';
    for (const value of [true, {}]) {
      const wrong = [
        ...['text', 'x', 'color', 'size'].flatMap(key => [
          ['POST', `${canvas}/notes`, { text: 'Three', [key]: value }],
          ['PUT', `${canvas}/notes/${note.id}`, { [key]: value }],
        ]),
        ['POST', `${canvas}/connections`, { from: value, to: note.id }],
        ['POST', `${canvas}/connections`, { from: note.id, to: other.id, fromPort: value }],
        ['DELETE', `${canvas}/connections`, { from: value, to: note.id, confirmation: 'delete-connections' }],
        ['DELETE', `${canvas}/notes/batch`, { noteIds: [value], confirmation: 'delete-notes' }],
        ...['start', 'handoff', 'delegate'].map(what => ['POST', `/workflows/${what}`, { project: value, agent: 'worker', fromTaskId: 'T-001', title: 'x' }]),
        ['POST', `${T}/T-001/checkpoint`, { agent: 'worker', message: value }],
        ['PUT', '/status', { agentId: 'worker', project: value }],
      ];
      await check(`canvas, workflows and status with ${json(value)}: refused, and the server goes on`, async () => {
        const before = await ok('GET', canvas);
        for (const [method, url, body] of wrong) {
          const answer = await send(method, url, json(body)).catch(error => ({ status: 0, body: error.message }));
          assert.ok(answer.status >= 400 && answer.status < 500, `${method} ${url} ${json(body)}: ${answer.status} ${json(answer.body)}`);
        }
        await goesOn();
        assert.deepEqual(await ok('GET', canvas), before);
      });
    }
  });
  await session(async ({ api, ok, goesOn }) => {
    await check('what was right stays right', async () => {
      const { task: { id } } = await ok('POST', T, { title: 'x', structuredDecisions: { a: JSON.parse(nested(20)) } });
      for (const completed of ['2026-12-24', '2026-12-24T10:00:00.000Z', null]) {
        assert.equal((await ok('PUT', task(id), { completed })).task.completed, completed);
      }
      assert.match((await ok('PUT', task(id), { status: 'done' })).task.completed, /^\d{4}-\d\d-\d\d$/);
      for (const who of [{ author: 'human' }, { author: '' }, { author: null }, { agent: 'worker', author: null }, {}]) {
        await ok('POST', on('comment')(id), { message: 'm', kind: 'question', ...who });
      }
      for (const actor of [undefined, null, '', 'human']) {
        const { task: other } = await ok('POST', T, { title: 'y', status: 'review' });
        await ok('POST', on('reject')(other.id), { actor, reason: 'r' });
        await ok('PUT', task(other.id), { status: 'review' });
        await ok('POST', on('approve')(other.id), { actor });
        assert.equal((await api('GET', `${T}/${other.id}/comments`)).body.comments.length, 2, 'both decisions are on record');
      }
      await goesOn();
    });
  });
}

// A dead or blocked server says more than the status of the answer.
async function goesOnOr(answer, goesOn) {
  try { await goesOn(); } catch (error) { throw new Error(`answered ${answer.status}, then: ${error.message}`); }
}

main().then(() => {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0); // hzl-core keeps its databases open
}, (error) => { console.error(error); process.exit(1); });
