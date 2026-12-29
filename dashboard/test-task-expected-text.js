'use strict';

/**
 * T-566: `PUT …/tasks/:id` takes the title and description the caller read, as `expected`.
 * A write that was given up and arrives late finds another text and changes nothing. Calls
 * without `expected` are as before.
 *
 * Run: node test-task-expected-text.js
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

process.exitCode = 1; // until the end is reached

let pass = 0, fail = 0;

async function step(message, fn) {
  try {
    await fn();
    pass++;
    console.log(`  ok - ${message}`);
  } catch (error) {
    fail++;
    console.log(`  not ok - ${message}: ${error.message}`);
  }
}

withIsolatedDashboard(async ({ api, base }) => {
  assert.equal((await api('POST', '/projects', { name: 'alpha' })).status, 201);
  const create = async (more = {}) => (await api('POST', '/projects/alpha/tasks', { title: 'Shed', description: 'Old text.', status: 'open', priority: 'medium', tags: ['wood'], ...more })).body.task.id;
  const read = async id => (await api('GET', `/projects/alpha/tasks/${id}`)).body.task;
  const put = (id, body) => api('PUT', `/projects/alpha/tasks/${id}`, body);
  const refused = (answer, fields) => {
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.equal(answer.body.code, 'TASK_TEXT_CHANGED');
    assert.deepEqual(answer.body.fields, fields);
  };

  await step('a late write with the text of before is refused and changes nothing', async () => {
    for (const field of ['title', 'description']) {
      const id = await create();
      const old = (await read(id))[field];
      const late = { [field]: 'First.', expected: { [field]: old } };
      assert.equal((await put(id, { [field]: 'Second.', expected: { [field]: old } })).status, 200);
      const before = await read(id);
      refused(await put(id, late), [field]);
      assert.deepEqual(await read(id), before);
    }
  });
  await step('the expected text lets the write through, also an empty one of a task without it', async () => {
    const id = await create({ description: undefined });
    const answer = await put(id, { title: 'Barn', description: 'New text.', expected: { title: 'Shed', description: '' } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const task = await read(id);
    assert.deepEqual([task.title, task.description, task.expected], ['Barn', 'New text.', undefined]);
  });
  await step('one field that differs refuses the whole request: no other field, status or spec is written', async () => {
    const id = await create();
    assert.equal((await api('POST', `/projects/alpha/specs/${id}`)).status, 200);
    const before = await read(id);
    refused(await put(id, { title: 'Barn', description: 'New text.', priority: 'high', status: 'review', tags: ['roof'], specFile: null, expected: { title: 'Shed', description: 'Another text.' } }), ['description']);
    assert.deepEqual(await read(id), before);
    refused(await put(id, { title: 'Barn', expected: { title: 'Hut', description: 'Another text.' } }), ['title', 'description']);
    assert.deepEqual(await read(id), before);
  });
  await step('without “expected” a write is as before', async () => {
    const id = await create();
    await put(id, { title: 'Theirs', description: 'Their text.' });
    const answer = await put(id, { title: 'Barn', description: 'New text.' });
    assert.equal(answer.status, 200);
    assert.deepEqual([(await read(id)).title, (await read(id)).description], ['Barn', 'New text.']);
  });
  await step('two writes at once that expect the same text: one is written, one is refused', async () => {
    for (let round = 0; round < 10; round++) {
      const id = await create();
      const answers = await Promise.all(['First.', 'Second.'].map(description => put(id, { description, expected: { description: 'Old text.' } })));
      assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
      assert.equal((await read(id)).description, answers[0].status === 200 ? 'First.' : 'Second.');
    }
  });
  await step('an “expected” that cannot be checked is refused, and nothing is written', async () => {
    const id = await create();
    for (const expected of [null, 'Old text.', ['Old text.'], { status: 'open' }, { description: 1 }, { title: null }]) {
      const answer = await put(id, { description: 'New text.', expected });
      assert.deepEqual([answer.status, answer.body.code], [400, 'EXPECTED_INVALID'], JSON.stringify(expected));
    }
    assert.equal((await read(id)).description, 'Old text.');
  });
  await step('the Gateway passthrough hands the field to the server and the refusal back', async () => {
    const { createFlowBoardAdapter } = await import(pathToFileURL(path.join(__dirname, '..', 'openclaw', 'adapter.js')).href);
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base });
    const id = await create();
    const send = description => adapter.passthrough({}, {
      method: 'PUT', path: `/api/projects/alpha/tasks/${id}`, body: JSON.stringify({ description, expected: { description: 'Old text.' } }),
    }, { allowWrite: true });
    assert.equal((await send('First.')).status, 200);
    const late = await send('Second.');
    assert.deepEqual([late.status, JSON.parse(late.body).code], [409, 'TASK_TEXT_CHANGED']);
    assert.equal((await read(id)).description, 'First.');
  });
  await step('the longest description fits with the text it replaces', async () => {
    const [before, after] = ['€', '✓'].map(letter => letter.repeat(16 * 1024));
    const id = await create({ description: before });
    const answer = await put(id, { description: after, expected: { description: before } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 200));
    assert.equal((await read(id)).description, after);
  });
}).then(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}, (error) => {
  console.error(error);
  process.exit(1);
});
