'use strict';

/**
 * T-547: who holds a task stays clear when its last subtask leaves, when a held task
 * is moved back to open, and when its holder gives it up.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-task-ownership-'));
process.env.OPENCLAW_WORKSPACE = tmp;
delete process.env.FLOWBOARD_PROJECTS_DIR;
const hzl = require('./hzl-service.js');

let pass = 0, fail = 0, n = 0;
async function check(name, fn) {
  const project = `p${++n}`; // of its own, so that start sees only these tasks
  const add = (title, extra = {}) => hzl.createTask(project, { title, status: 'open', ...extra }).id;
  const board = {
    project, add,
    read: id => hzl.getTask(project, id),
    claim: (id, agent) => hzl.claimTask(project, id, { agent }),
    release: (id, agent, more) => hzl.releaseTask(project, id, { agent, ...more }),
    start: agent => hzl.workflowStart(project, { agent }),
    put: (id, updates) => hzl.updateTask(project, id, updates),
    under: (id, parent) => hzl.setTaskParent(project, id, parent).id,
    expire: async (id) => {
      hzl.getCacheDb().prepare('UPDATE tasks_current SET lease_until = ? WHERE task_id = ?')
        .run(new Date(Date.now() - 60000).toISOString(), hzl.getTaskUlid(project, id));
      await hzl.rebuildCache();
    },
  };
  hzl.createProject(project, project);
  try { await fn(board); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n${e.stack}`); }
}
const holder = ({ agent, claimedAt, leaseUntil }) => (claimedAt || leaseUntil ? agent : null);
const refused = (fn, code) => assert.throws(fn, error => error.code === code);

async function run() {
  await hzl.init(path.join(tmp, 'fb.db'));

  console.log('# The last subtask goes elsewhere');
  for (const [where, target] of [['to the top', () => null], ['below another task', ({ add }) => add('Other', { priority: 'low' })]]) {
    await check(`${where}: the former parent can be claimed`, (board) => {
      const parent = board.add('Parent');
      const child = board.add('Child', { parentId: parent });
      board.under(child, target(board));
      assert.deepEqual(board.read(parent).subtaskIds, []);
      assert.equal(board.claim(parent, 'one').agent, 'one');
    });
  }
  await check('start hands the former parent out', (board) => {
    const parent = board.add('Parent', { priority: 'high' });
    board.under(board.add('Child', { parentId: parent }), null);
    assert.equal(board.start('one').claimed?.id, parent);
  });
  await check('also one that was in progress only because of the subtask', (board) => {
    const parent = board.add('Parent', { priority: 'high' });
    const child = board.add('Child', { parentId: parent });
    board.claim(child, 'one');
    hzl.recalcParentStatus(board.project, parent);
    assert.equal(board.read(parent).status, 'in-progress');
    const moved = board.under(child, null);
    assert.equal(holder(board.read(moved)), 'one', 'the subtask stays with its holder');
    assert.equal(board.read(parent).status, 'open');
    assert.equal(board.start('two').claimed?.id, parent);
  });
  await check('one that was begun by hand stays in progress if the subtask was not begun', (board) => {
    const parent = board.add('Parent');
    board.put(parent, { status: 'in-progress' });
    const child = board.add('Child', { parentId: parent });
    board.put(parent, { status: 'in-progress' });
    assert.equal(board.read(parent).status, 'in-progress');
    board.under(child, null);
    assert.equal(board.read(parent).status, 'in-progress');
  });
  await check('one that was released goes to anybody, not back to its former holder', (board) => {
    const parent = board.add('Parent');
    board.claim(parent, 'former');
    const child = board.add('Child', { parentId: parent });
    board.release(parent, 'former');
    board.claim(child, 'helper');
    hzl.recalcParentStatus(board.project, parent);
    board.under(child, null);
    assert.equal(board.start('two').claimed?.id, parent);
  });
  await check('a held one stays with its holder', (board) => {
    const parent = board.add('Parent');
    board.claim(parent, 'one');
    board.under(board.add('Child', { parentId: parent }), null);
    assert.equal(board.read(parent).status, 'in-progress');
    assert.equal(holder(board.read(parent)), 'one');
    assert.equal(board.start('one').resumed?.id, parent);
  });
  await check('one that was sent back from review stays with its worker', (board) => {
    const parent = board.add('Parent');
    board.claim(parent, 'one');
    const child = board.add('Child', { parentId: parent });
    board.claim(child, 'two');
    hzl.completeTask(board.project, child, { agent: 'two' });
    hzl.recalcParentStatus(board.project, parent);
    hzl.rejectTask(board.project, parent, { actor: 'user', reason: 'redo' });
    board.under(child, null);
    assert.equal(board.read(parent).status, 'in-progress');
    assert.equal(board.start('one').resumed?.id, parent);
  });
  await check('one that waits for the user goes on waiting', (board) => {
    const parent = board.add('Parent');
    const child = board.add('Child', { parentId: parent });
    board.claim(child, 'two');
    hzl.completeTask(board.project, child, { agent: 'two' });
    hzl.recalcParentStatus(board.project, parent);
    board.under(child, null);
    assert.equal(board.read(parent).status, 'review');
  });
  await check('a parent with a subtask left stays a parent', (board) => {
    const parent = board.add('Parent');
    const stays = board.add('Stays', { parentId: parent });
    board.under(board.add('Goes', { parentId: parent }), null);
    assert.deepEqual(board.read(parent).subtaskIds, [stays]);
    refused(() => board.claim(parent, 'one'), 'PARENT_NOT_CLAIMABLE');
  });
  await check('the new parent is one right away', (board) => {
    const target = board.add('Target');
    const moved = board.under(board.add('Goes below'), target);
    assert.deepEqual(board.read(target).subtaskIds, [moved]);
    refused(() => board.claim(target, 'one'), 'PARENT_NOT_CLAIMABLE');
  });

  console.log('# A held task that is back in open');
  for (const status of ['open', 'backlog']) {
    await check(`${status}: nobody else gets it while the claim is valid`, (board) => {
      const held = board.add('Held', { priority: 'high' });
      const free = board.add('Free', { priority: 'low' });
      board.claim(held, 'one');
      board.put(held, { status });
      const before = board.read(held);
      const started = board.start('two');
      assert.equal(started.claimed?.id, free);
      assert.ok(!started.alternates.some(({ id }) => id === held), 'nor is it named as other work');
      assert.equal(board.start('three').mode, 'none');
      refused(() => board.claim(held, 'two'), 'ALREADY_CLAIMED');
      assert.deepEqual(board.read(held), before);
    });
    await check(`${status}: its holder starts it again`, (board) => {
      const held = board.add('Held');
      board.claim(held, 'one');
      board.put(held, { status });
      assert.equal(board.start('one').claimed?.id, held);
    });
  }
  await check('after the lease it can be taken over, by start', async (board) => {
    const held = board.add('Held');
    board.claim(held, 'one');
    board.put(held, { status: 'open' });
    await board.expire(held);
    assert.equal(board.start('two').claimed?.id, held);
    assert.equal(holder(board.read(held)), 'two');
  });
  await check('and by claim', async (board) => {
    const held = board.add('Held');
    board.claim(held, 'one');
    board.put(held, { status: 'open' });
    await board.expire(held);
    assert.equal(board.claim(held, 'two').agent, 'two');
  });
  await check('one that was only worked on before is free', (board) => {
    const done = board.add('Released');
    board.claim(done, 'one');
    board.release(done, 'one');
    assert.equal(board.start('two').claimed?.id, done);
  });

  console.log('# The holder gives a task up');
  for (const status of ['open', 'backlog']) {
    await check(`a parent that its subtasks moved back to ${status}`, async (board) => {
      const parent = board.add('Parent');
      board.claim(parent, 'one');
      const child = board.add('Child', { parentId: parent, status });
      board.claim(child, 'two');
      board.release(child, 'two');
      hzl.recalcParentStatus(board.project, parent);
      assert.equal(board.read(parent).status, status);
      assert.equal(holder(board.read(parent)), 'one');
      refused(() => board.release(parent, 'two'), 'NOT_OWNER');
      assert.equal(holder(board.read(parent)), 'one');
      board.release(parent, 'one');
      const free = () => {
        assert.equal(holder(board.read(parent)), null);
        assert.equal(board.read(parent).status, status);
        assert.ok(!hzl.listTasksClaimedBy('one').some(({ project }) => project === board.project));
      };
      free();
      await hzl.rebuildCache();
      free();
      const started = board.start('one');
      assert.ok(!started.heldParents, 'start no longer names it');
      assert.equal(started.claimed?.id, child);
    });
  }
  await check('a parent in progress, as before', (board) => {
    const parent = board.add('Parent');
    board.claim(parent, 'one');
    board.claim(board.add('Child', { parentId: parent }), 'two');
    board.release(parent, 'one');
    assert.equal(holder(board.read(parent)), null);
    assert.equal(board.read(parent).status, 'open');
  });
  await check('a task without subtasks that was moved back to open', (board) => {
    const held = board.add('Held');
    board.claim(held, 'one');
    board.put(held, { status: 'open' });
    board.release(held, 'one');
    assert.equal(holder(board.read(held)), null);
    assert.equal(board.start('two').claimed?.id, held);
  });
  await check('for somebody else only with force', (board) => {
    const held = board.add('Held');
    board.claim(held, 'one');
    board.put(held, { status: 'open' });
    board.release(held, 'user', { force: true });
    assert.equal(holder(board.read(held)), null);
  });
  await check('a task that nobody holds is refused as before', (board) => {
    const free = board.add('Free');
    assert.throws(() => board.release(free, 'one'), /Cannot release/);
    board.claim(free, 'one');
    hzl.completeTask(board.project, free, { agent: 'one' });
    assert.throws(() => board.release(free, 'one'), /Cannot release/);
    assert.equal(board.read(free).status, 'review');
  });
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
