'use strict';

/**
 * T-550: a wrong request to the task API is answered with 400 and a message that says
 * what is wrong, and changes nothing. What was right stays right.
 */

const assert = require('node:assert/strict');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n${e.stack}`); }
}

const tasks = '/projects/demo/tasks';

async function run({ api }) {
  await api('POST', '/projects', { name: 'demo' });
  const add = async (body = {}) => {
    const { status, body: answer } = await api('POST', tasks, { title: 'A task', status: 'open', ...body });
    assert.equal(status, 200, JSON.stringify(answer));
    return answer.task.id;
  };
  const board = async () => (await api('GET', `${tasks}?includeArchived=true`)).body.tasks;
  /** The request is refused with a sentence that matches, and no task is another one afterwards. */
  const refuses = async (method, url, body, says) => {
    const before = await board();
    const { status, body: answer } = await api(method, url, body);
    assert.equal(status, 400, JSON.stringify(answer));
    assert.match(answer.error, says);
    assert.deepEqual(await board(), before);
  };
  const accepts = async (method, url, body) => {
    const { status, body: answer } = await api(method, url, body);
    assert.equal(status, 200, JSON.stringify(answer));
    return answer;
  };

  console.log('# Changing a task');
  const id = await add({ title: 'Stays' });
  const tags = count => Array.from({ length: count }, (_, i) => `tag-${i}`);
  for (const [name, body, says] of [
    ['a title of 129 characters', { title: 'x'.repeat(129) }, /title too long.*128/i],
    ['an empty title', { title: '' }, /title required/i],
    ['a title of spaces', { title: '  ' }, /title required/i],
    ['a title that is no text', { title: 5 }, /title required/i],
    ['101 tags', { tags: tags(101) }, /too many tags.*100/i],
    ['a tag of 65 characters', { tags: ['x'.repeat(65)] }, /tag is too long.*64/i],
    ['tags that are no text', { tags: [1] }, /array of strings/],
    ['staleAfterMinutes below 1', { staleAfterMinutes: 0 }, /positive integer/],
  ]) await check(name, () => refuses('PUT', `${tasks}/${id}`, { status: 'in-progress', ...body }, says));
  await check('a refused archiving leaves the subtasks alone', async () => {
    const parent = await add({ title: 'Parent' });
    const child = await add({ title: 'Child', parentId: parent });
    await accepts('PUT', `${tasks}/${child}`, { status: 'done' });
    await refuses('PUT', `${tasks}/${parent}`, { status: 'archived', title: 'x'.repeat(129) }, /title too long/i);
  });
  await check('what is at the limits is saved', async () => {
    const { task } = await accepts('PUT', `${tasks}/${id}`, { title: 'x'.repeat(128), tags: [...tags(99), 'y'.repeat(64), ' '], staleAfterMinutes: 1 });
    assert.deepEqual([task.title.length, task.tags.length, task.staleAfterMinutes], [128, 100, 1]);
    assert.equal((await accepts('PUT', `${tasks}/${id}`, { staleAfterMinutes: null, tags: [] })).task.staleAfterMinutes, null);
  });

  console.log('# Creating a task');
  for (const [name, body, says] of [
    ['an unknown status', { status: 'nope' }, /invalid status.*nope/i],
    ['a status that is no text', { status: 5 }, /invalid status/i],
    ['101 tags', { tags: tags(101) }, /too many tags/i],
    ['a tag of 65 characters', { tags: ['x'.repeat(65)] }, /tag is too long/i],
  ]) await check(name, () => refuses('POST', tasks, { title: 'New', spec: '# Spec', ...body }, says));
  await check('a tag of 65 characters in one of several', () =>
    refuses('POST', tasks, { parent: { title: 'P' }, subtasks: [{ title: 'S', tags: ['x'.repeat(65)] }] }, /^a tag is too long/i));
  await check('without a status, or with an empty one, it is in the backlog', async () => {
    for (const body of [{}, { status: null }, { status: '' }]) assert.equal((await accepts('POST', tasks, { title: 'New', ...body })).task.status, 'backlog');
  });

  console.log('# Deleting a task');
  const parent = await add({ title: 'With a subtask' });
  await add({ title: 'Below', parentId: parent });
  for (const [name, target] of [['with subtasks', parent], ['without', id]]) {
    for (const mode of ['nope', 'ALL', 'keep-children&mode=nope']) {
      await check(`mode=${mode}, a task ${name}`, () => refuses('DELETE', `${tasks}/${target}?mode=${mode}`, undefined, /mode must be/));
    }
  }
  await check('the modes there are go on working', async () => {
    await refuses('DELETE', `${tasks}/${parent}`, undefined, /has subtasks/i);
    await accepts('DELETE', `${tasks}/${parent}?mode=keep-children`);
    await accepts('DELETE', `${tasks}/${await add()}?mode=keep-children`);
    await accepts('DELETE', `${tasks}/${await add()}?mode=`);
    const whole = await add();
    await add({ parentId: whole });
    await accepts('DELETE', `${tasks}/${whole}?mode=all`, { confirmation: 'delete-task-cascade' });
  });

  console.log('# Starting work');
  const start = (agent, more) => ['POST', '/workflows/start', { project: 'demo', agent, ...more }];
  for (const lease of ['30', 0, -1, null]) {
    await check(`lease ${JSON.stringify(lease)}`, () => refuses(...start('worker', { lease }), /lease must be a positive number/i));
  }
  await check('a lease that is right, or none', async () => {
    assert.equal((await accepts(...start('with-lease', { lease: 60 }))).mode, 'claim_next');
    assert.equal((await accepts(...start('without-lease'))).mode, 'claim_next');
  });

  console.log('# A task in the trash');
  const trashed = await add({ title: 'Trashed', priority: 'high' });
  await accepts('PUT', `${tasks}/${trashed}`, { trashedAt: new Date().toISOString() });
  await check('cannot be claimed', () => refuses('POST', `${tasks}/${trashed}/claim`, { agent: 'one' }, /in the trash/));
  await check('is not handed out by start', async () => {
    const answer = await accepts(...start('two'));
    assert.notEqual(answer.claimed?.id, trashed);
    assert.ok(!answer.alternates.some(task => task.id === trashed));
  });
  await check('nor claimed again by the agent that held it, who can release it', async () => {
    const held = await add({ title: 'Held' });
    await accepts('POST', `${tasks}/${held}/claim`, { agent: 'three' });
    await accepts('PUT', `${tasks}/${held}`, { trashedAt: new Date().toISOString() });
    await refuses('POST', `${tasks}/${held}/claim`, { agent: 'three' }, /in the trash/);
    await accepts('POST', `${tasks}/${held}/release`, { agent: 'three' });
  });
  await check('can be claimed once it is restored', async () => {
    await accepts('PUT', `${tasks}/${trashed}`, { trashedAt: null });
    assert.equal((await accepts('POST', `${tasks}/${trashed}/claim`, { agent: 'one' })).task.agent, 'one');
  });

  console.log('# Delegating');
  await check('dependencyAdded says what the task has', async () => {
    const from = await add({ title: 'Source' });
    for (const noDepends of [false, true]) {
      const { dependencyAdded, sourceTask, delegatedTask } = await accepts('POST', '/workflows/delegate', { project: 'demo', fromTaskId: from, title: 'Part', noDepends });
      assert.equal(dependencyAdded, sourceTask.dependsOn.length + delegatedTask.dependsOn.length > 0);
      assert.equal(delegatedTask.parentId, noDepends ? null : from);
    }
  });
}

withIsolatedDashboard(run, { prefix: 'flowboard-task-api-errors-' }).catch((e) => { fail++; console.error(e); }).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
