'use strict';

/**
 * T-570: the timeline of a task and the activity of a project name the status of
 * FlowBoard. The database has `done` for a task that waits for the user.
 */

const assert = require('node:assert/strict');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n${e.stack}`); }
}

async function run({ api }) {
  let n = 0;
  /** A project of its own, so that its activity is that of one task. */
  const history = async (status, steps) => {
    const project = `p${++n}`;
    await api('POST', '/projects', { name: project });
    const tasks = `/projects/${project}/tasks`;
    const { body: { task: { id } } } = await api('POST', tasks, { title: 'A task', status });
    for (const [action, body] of steps) {
      const { status: code, body: answer } = action === 'put' ? await api('PUT', `${tasks}/${id}`, body) : await api('POST', `${tasks}/${id}/${action}`, body);
      assert.equal(code, 200, `${action}: ${JSON.stringify(answer)}`);
    }
    const changes = items => items.filter(item => item.event === 'status_changed').map(({ message, agent }) => `${message.replace('Status: ', '')}${agent ? ` by ${agent}` : ''}`);
    const timeline = changes((await api('GET', `${tasks}/${id}/events`)).body.events);
    const { body } = await api('GET', `/projects/${project}/activity?limit=200`);
    // The newest comes first there.
    assert.deepEqual(changes(body.activity).reverse().map(line => line.replace(/ by .*/, '')), timeline.map(line => line.replace(/ by .*/, '')), 'the activity says the same');
    return timeline;
  };
  const agent = 'worker';
  const claim = ['claim', { agent }];
  const complete = ['complete', { agent }];
  const CLAIMED = ['backlog -> open', 'open -> in-progress by worker'];

  for (const [name, status, steps, expected] of [
    ['a completed task waits for approval', 'open', [claim, complete], [...CLAIMED, 'in-progress -> review by worker']],
    ['one that is sent back comes from review', 'open', [claim, complete, ['reject', { actor: 'user', reason: 'Again' }]], [...CLAIMED, 'in-progress -> review by worker', 'review -> in-progress']],
    ['moved to review by hand, it did not go to open', 'open', [claim, ['put', { status: 'review' }]], [...CLAIMED, 'in-progress -> review by worker']],
    ['released and moved to review by hand', 'open', [claim, ['release', { agent }], ['put', { status: 'review' }]], [...CLAIMED, 'in-progress -> open by worker', 'open -> review by worker']],
    ['approved after that, it is done', 'open', [['put', { status: 'review' }], ['approve', { actor: 'user' }]], ['backlog -> open', 'open -> review', 'review -> done']],
    ['claimed from the backlog', 'backlog', [claim], ['backlog -> in-progress by worker']],
    ['claimed twice', 'open', [claim, claim], [...CLAIMED, 'in-progress -> in-progress by worker']],
    ['created in review', 'review', [], ['backlog -> review']],
    ['done, archived and restored', 'open', [['put', { status: 'done' }], ['put', { status: 'archived' }], ['put', { status: 'done' }]], ['backlog -> open', 'open -> done', 'done -> archived', 'archived -> done']],
  ]) await check(name, async () => assert.deepEqual(await history(status, steps), expected));
}

withIsolatedDashboard(run, { prefix: 'flowboard-status-events-' }).catch((e) => { fail++; console.error(e); }).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
