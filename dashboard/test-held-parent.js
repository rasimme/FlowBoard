'use strict';

/**
 * T-546: a task that got subtasks while an agent held it must not leave that
 * agent without work. workflows/start continues under the parent or hands out
 * the next eligible task, the holder can fetch the parent's assignment again,
 * a parent is still never newly claimed, and no task loses its owner or changes
 * status on the way.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = __dirname;
const REPO = path.join(ROOT, '..');
const PORT = 18882;
const BASE = `http://127.0.0.1:${PORT}`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-held-parent-'));
// hzl-service resolves its directories at require-time (service-level part).
process.env.OPENCLAW_WORKSPACE = path.join(tmp, 'service-workspace');
delete process.env.FLOWBOARD_PROJECTS_DIR;
const hzl = require('./hzl-service.js');

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

async function api(method, urlPath, body) {
  const res = await fetch(new URL(urlPath, BASE), {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, text };
}

async function waitForServer(child) {
  const t = Date.now();
  while (Date.now() - t < 10000) {
    if (child.exitCode !== null) throw new Error(`dashboard exited early with ${child.exitCode}`);
    try { if ((await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(300) })).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('dashboard did not become ready');
}

const tasksUrl = project => `/api/projects/${project}/tasks`;
const claim = (project, id, agent) => api('POST', `${tasksUrl(project)}/${id}/claim`, { agent });
const start = (project, agent) => api('POST', '/api/workflows/start', { agent, project });
const delegate = (project, fromTaskId, extra = {}) =>
  api('POST', '/api/workflows/delegate', { project, fromTaskId, title: 'Delegated part', ...extra });
const read = async (project, id) => (await api('GET', `${tasksUrl(project)}/${id}`)).body.task;

// What must not change under a held task.
const holding = t => JSON.stringify([t.status, t.agent, t.claimedAt]);

async function newProject(name) {
  const r = await api('POST', '/api/projects', { name });
  if (r.status >= 300) throw new Error(`project ${name}: ${r.text}`);
}

async function newTask(project, fields, spec) {
  const r = await api('POST', tasksUrl(project), { status: 'open', ...fields });
  if (!r.body?.task) throw new Error(`task create failed: ${r.text}`);
  if (spec !== undefined) {
    const s = await api('POST', `/api/projects/${project}/specs/${r.body.task.id}`, { content: spec });
    if (s.status !== 200) throw new Error(`spec create failed: ${s.text}`);
  }
  return r.body.task;
}

async function reportedCase() {
  console.log('# 1. claim, delegate, start: the agent gets work');
  const project = 'reported';
  await newProject(project);
  const parent = await newTask(project, { title: 'Goal', description: 'GOAL-DESCRIPTION' }, 'GOAL-SPEC');
  await claim(project, parent.id, 'owner');
  const child = (await delegate(project, parent.id)).body.delegatedTask;
  const before = await read(project, parent.id);

  const next = await start(project, 'owner');
  ok(next.status === 200 && next.body?.mode === 'claim_next' && next.body.claimed?.id === child.id,
    `start hands out the next subtask of the held parent (${next.status} ${next.body?.error || next.body?.mode})`);
  const a = next.body?.assignment;
  ok(a?.id === child.id && a.parent?.id === parent.id && a.parent.description === 'GOAL-DESCRIPTION' && a.parent.spec?.content === 'GOAL-SPEC',
    'its assignment carries the parent goal');
  ok(next.body?.heldParents?.length === 1 && next.body.heldParents[0].id === parent.id,
    'start names the parent the agent still holds');
  ok(holding(await read(project, parent.id)) === holding(before), 'the parent keeps owner, claim and status');

  const resumed = await start(project, 'owner');
  ok(resumed.status === 200 && resumed.body?.mode === 'resume' && resumed.body.resumed?.id === child.id,
    'the next start resumes that subtask');
}

async function parentAssignmentAnyTime() {
  console.log('# 2. the held parent can be fetched again, in its current version');
  const project = 'refetch';
  await newProject(project);
  const parent = await newTask(project, { title: 'Goal', description: 'goal v1' }, 'spec v1');
  await claim(project, parent.id, 'owner');
  await delegate(project, parent.id, { agent: 'helper' });
  await api('PUT', `${tasksUrl(project)}/${parent.id}`, { description: 'goal v2' });
  const before = await read(project, parent.id);

  const again = await claim(project, parent.id, 'owner');
  ok(again.status === 200 && again.body?.assignment?.id === parent.id && again.body.assignment.description === 'goal v2'
    && again.body.assignment.spec?.content === 'spec v1', `claiming the held parent again delivers it (${again.status})`);
  ok(holding(again.body?.task || {}) === holding(before), 'nothing is claimed anew: owner, claimedAt and status stay');
  const md = (await api('GET', `${tasksUrl(project)}/${parent.id}/handoff`)).text;
  ok(/claiming it again does too, also once it has subtasks/i.test(md), 'the handoff package says so');

  const started = await start(project, 'owner');
  ok(started.status === 200 && started.body?.mode === 'resume' && started.body.resumed?.id === parent.id
    && started.body.assignment?.description === 'goal v2', 'start delivers it when there is no own subtask to work on');
  ok(holding(await read(project, parent.id)) === holding(before), 'and leaves owner, claim and status alone');
}

async function parentsAreNeverNewlyClaimed() {
  console.log('# 3. a parent is still never newly claimed');
  const project = 'refused';
  await newProject(project);
  const held = await newTask(project, { title: 'Held' });
  await claim(project, held.id, 'owner');
  await delegate(project, held.id, { agent: 'helper' });
  const unheld = await newTask(project, { title: 'Unheld' });
  await newTask(project, { title: 'Part', parentId: unheld.id });

  const own = await claim(project, held.id, 'owner');
  const other = await claim(project, held.id, 'intruder');
  const fresh = await claim(project, unheld.id, 'owner');
  ok(own.status === 200 && other.status === 409 && fresh.status === 409 && /claim subtasks instead/.test(other.body.error),
    `only the holder gets its parent again (${own.status}/${other.status}/${fresh.status})`);
  ok((await read(project, held.id)).agent === 'owner' && (await read(project, unheld.id)).agent === null,
    'the refusals change no owner');
}

async function workGoesOnElsewhere() {
  console.log('# 4. which task start picks while the parent has nothing for the agent');
  for (const [project, extra, expected] of [
    ['working-parent', {}, 'parent'],
    ['paused-parent', { pauseParent: true }, 'other'],
  ]) {
    await newProject(project);
    const parent = await newTask(project, { title: 'Orchestrated', priority: 'high' });
    await claim(project, parent.id, 'owner');
    await delegate(project, parent.id, { agent: 'helper', ...extra });
    const other = await newTask(project, { title: 'Unrelated' });
    const r = await start(project, 'owner');
    if (expected === 'parent') {
      ok(r.status === 200 && r.body.resumed?.id === parent.id && (await read(project, other.id)).status === 'open',
        'a parent in work state "working" is continued before new work is claimed');
    } else {
      ok(r.status === 200 && r.body.mode === 'claim_next' && r.body.claimed?.id === other.id && r.body.heldParents?.[0]?.id === parent.id,
        'a paused parent lets start hand out the next eligible task');
      ok((await read(project, parent.id)).workState === 'paused', 'the paused parent stays paused');
    }
  }

  const project = 'paused-alone';
  await newProject(project);
  const parent = await newTask(project, { title: 'Alone' });
  await claim(project, parent.id, 'owner');
  await delegate(project, parent.id, { agent: 'helper', pauseParent: true });
  const r = await start(project, 'owner');
  ok(r.status === 200 && r.body.resumed?.id === parent.id && r.body.assignment?.id === parent.id,
    'with nothing else to do the paused parent is handed back, not a 409');
}

async function releasedParentLetsGo() {
  console.log('# 4b. a released parent no longer holds its former owner');
  const project = 'released';
  await newProject(project);
  const parent = await newTask(project, { title: 'Given up', priority: 'high' });
  await claim(project, parent.id, 'owner');
  const child = (await delegate(project, parent.id, { agent: 'helper' })).body.delegatedTask;
  await api('POST', `${tasksUrl(project)}/${parent.id}/release`, { agent: 'owner' });
  await claim(project, child.id, 'helper');
  const state = await read(project, parent.id);
  ok(state.status === 'in-progress' && state.agent === 'owner' && !state.claimedAt,
    'the helper pulls the released parent back to in-progress, without a claim');
  const free = await newTask(project, { title: 'Free' });

  const r = await start(project, 'owner');
  ok(r.body?.mode === 'claim_next' && r.body.claimed?.id === free.id,
    `start hands the former owner other work (${r.body?.mode} ${r.body?.resumed?.id || r.body?.claimed?.id})`);
  ok(!('heldParents' in r.body) && !r.body.alternates.some(t => t.id === parent.id), 'and does not name the released parent');
  ok((await claim(project, parent.id, 'owner')).status === 409, 'the former holder cannot claim it again');

  await api('POST', `${tasksUrl(project)}/${free.id}/complete`, { agent: 'owner' });
  const empty = await start(project, 'owner');
  ok(empty.body?.mode === 'none' && !('heldParents' in empty.body), `with nothing else, start answers none (${empty.body?.mode})`);
}

async function idleParentNamesOtherWork() {
  console.log('# 4c. an idle parent comes with the other open tasks and a way out');
  const project = 'idle';
  await newProject(project);
  const parent = await newTask(project, { title: 'All delegated', priority: 'high' });
  await claim(project, parent.id, 'owner');
  const child = (await delegate(project, parent.id, { agent: 'helper' })).body.delegatedTask;
  await claim(project, child.id, 'helper');
  const other = await newTask(project, { title: 'Waiting for someone' });

  const r = await start(project, 'owner');
  ok(r.body?.resumed?.id === parent.id && r.body.alternates.length === 1 && r.body.alternates[0].id === other.id,
    'the handed-back parent lists the other open tasks as alternates');
  const quiet = await api('POST', '/api/workflows/start', { agent: 'owner', project, includeAlternates: false });
  ok(quiet.body?.alternates?.length === 0, 'includeAlternates=false still lists none');

  const paused = await api('PUT', `${tasksUrl(project)}/${parent.id}`, { workState: 'paused' });
  const next = await start(project, 'owner');
  ok(paused.status === 200 && next.body?.claimed?.id === other.id, 'pausing the parent is the way to the next task');

  const bridge = fs.readFileSync(path.join(REPO, 'docs/project-mode/agent-bridge.md'), 'utf8');
  ok(/workState: "?paused/.test(bridge) && /do not complete a parent while subtasks are open/i.test(bridge),
    'the rule text names that way out');
}

// Service level: states that need a clock or a history of several steps.
let P; // one project per scenario
const get = id => hzl.getTask(P, id);
const owners = ids => JSON.stringify(ids.map(id => [id, get(id).status, get(id).agent, get(id).claimedAt]));
const add = (title, extra = {}) => hzl.createTask(P, { title, status: 'open', ...extra });
const begin = agent => { try { return hzl.workflowStart(P, { agent, lease: 30 }); } catch (e) { return { mode: 'threw', error: e.message }; } };
const attempt = fn => { try { return { task: fn() }; } catch (e) { return { code: e.code }; } };

function severalRunningTasks() {
  console.log('# 5. several running tasks, one of them with subtasks');
  P = 'several';
  const leaf = add('Leaf', { priority: 'low' });
  const parent = add('Parent', { priority: 'high' });
  hzl.claimTask(P, leaf.id, { agent: 'multi' });
  hzl.claimTask(P, parent.id, { agent: 'multi' });
  add('Part', { parentId: parent.id });
  const held = owners([parent.id]);
  const r = begin('multi');
  ok(r.mode === 'resume' && r.resumed?.id === leaf.id, `the running task without subtasks is resumed (${r.error || r.mode})`);
  ok(r.alternates?.some(t => t.id === parent.id) && r.heldParents?.[0]?.id === parent.id && owners([parent.id]) === held,
    'the held parent stays listed and untouched');
}

function expiredLease() {
  console.log('# 6. expired lease on the held parent');
  P = 'expired';
  const parent = add('Slow parent');
  const realNow = Date.now;
  Date.now = () => realNow() - 3 * 3600 * 1000;
  try { hzl.claimTask(P, parent.id, { agent: 'late', lease: 1 }); } finally { Date.now = realNow; }
  add('Part for someone else', { parentId: parent.id, routedAgent: 'helper' });
  hzl.routeTask(P, `${parent.id}-1`, 'helper');
  const held = owners([parent.id]);
  ok(Date.parse(get(parent.id).leaseUntil) < Date.now(), 'the lease has run out');
  ok(attempt(() => hzl.claimTask(P, parent.id, { agent: 'thief' })).code === 'PARENT_NOT_CLAIMABLE',
    'nobody else can take an expired parent over');

  const r = begin('late');
  ok(r.mode === 'resume' && r.resumed?.id === parent.id && Date.parse(get(parent.id).leaseUntil) > Date.now(),
    `start hands the parent back and renews the lease (${r.error || r.mode})`);
  ok(owners([parent.id]) === held, 'owner, claim and status are unchanged');
  ok(attempt(() => hzl.claimTask(P, parent.id, { agent: 'late', lease: -1 })).code === 'INVALID_LEASE',
    'the holder\'s repeated claim still validates the lease');
}

function subtasksOfOthers() {
  console.log('# 7. subtasks another agent holds, or finished ones');
  P = 'others';
  const parent = add('Shared parent');
  hzl.claimTask(P, parent.id, { agent: 'lead' });
  const running = add('Running', { parentId: parent.id });
  const done = add('Done', { parentId: parent.id });
  const parked = add('Put back to open', { parentId: parent.id });
  hzl.claimTask(P, running.id, { agent: 'peer' });
  hzl.claimTask(P, done.id, { agent: 'peer' });
  hzl.completeTask(P, done.id, { agent: 'peer' });
  hzl.claimTask(P, parked.id, { agent: 'peer' });
  hzl.updateTask(P, parked.id, { status: 'open' }); // keeps peer's claim
  const ids = [parent.id, running.id, done.id, parked.id];
  const before = owners(ids);
  const r = begin('lead');
  ok(r.mode === 'resume' && r.resumed?.id === parent.id, `none of them is taken, the parent is handed back (${r.error || r.mode} ${r.claimed?.id || ''})`);
  ok(owners(ids) === before, 'no task lost its owner or changed status');
}

function parentFinishes() {
  console.log('# 8. working through the subtasks finishes the parent');
  P = 'finishes';
  const parent = add('Stepwise');
  hzl.claimTask(P, parent.id, { agent: 'solo' });
  const parts = [add('One', { parentId: parent.id }), add('Two', { parentId: parent.id })];
  const worked = [];
  for (let i = 0; i < parts.length; i++) {
    const r = begin('solo');
    if (!r.claimed) break;
    worked.push(r.claimed.id);
    hzl.completeTask(P, r.claimed.id, { agent: 'solo' });
    hzl.recalcParentStatus(P, parent.id); // the complete route does this
  }
  ok(JSON.stringify(worked) === JSON.stringify(parts.map(t => t.id)), `start walks through the subtasks in order (${worked})`);
  ok(get(parent.id).status === 'review' && get(parent.id).agent === 'solo', 'the parent goes to review and keeps its owner');
  ok(begin('solo').mode === 'none' && attempt(() => hzl.claimTask(P, parent.id, { agent: 'solo' })).code === 'PARENT_NOT_CLAIMABLE',
    'a finished parent is neither resumed nor claimable');

  // A rejected subtask pulls the parent along; the claim ended at review.
  hzl.rejectTask(P, parts[0].id, { actor: 'human', reason: 'again' });
  hzl.claimTask(P, parts[0].id, { agent: 'peer' });
  hzl.recalcParentStatus(P, parent.id);
  const before = owners([parent.id, parts[0].id]);
  const r = begin('solo');
  ok(r.mode === 'none' && !r.heldParents,
    `while a subtask is open again the parent does not hold its former worker (${r.error || r.mode})`);
  ok(owners([parent.id, parts[0].id]) === before, 'owners and statuses stay');
}

function rejectedParentReturns() {
  console.log('# 8b. a parent sent back from review goes to its previous worker');
  P = 'sent-back';
  const parent = add('Sent back');
  hzl.claimTask(P, parent.id, { agent: 'first' });
  const part = add('Done by a helper', { parentId: parent.id });
  hzl.claimTask(P, part.id, { agent: 'helper' });
  hzl.completeTask(P, part.id, { agent: 'helper' });
  hzl.recalcParentStatus(P, parent.id);
  const other = add('New work', { priority: 'high' });
  hzl.rejectTask(P, parent.id, { actor: 'human', reason: 'not what was asked' });
  const before = owners([parent.id, part.id, other.id]);

  const r = begin('first');
  ok(r.mode === 'resume' && r.resumed?.id === parent.id, `the rework comes before new work (${r.error || r.mode} ${r.claimed?.id || ''})`);
  ok(!r.heldParents, 'heldParents names only parents with a claim');
  ok(r.alternates?.some(t => t.id === other.id), 'the other open task is named');
  ok(!get(parent.id).claimedAt && owners([parent.id, part.id, other.id]) === before, 'nothing is claimed anew');
  ok(begin('stranger').claimed?.id === other.id, 'nobody else is handed the parent');

  hzl.updateTask(P, parent.id, { workState: 'blocked' });
  add('Next one');
  ok(begin('first').mode === 'claim_next', 'a blocked one lets the next eligible task through');
  ok(hzl.completeTask(P, parent.id, { agent: 'first' }).status === 'review', 'the previous worker can finish it again');
}

function pausedParentReturnsAfterRejection() {
  console.log('# a paused parent sent back from review is work again');
  const P = 'paused-rejected';
  hzl.createProject(P);
  const parent = hzl.createTask(P, { title: 'Parent', status: 'open' });
  hzl.claimTask(P, parent.id, { agent: 'owner' });
  const part = hzl.createTask(P, { title: 'Part', parentId: parent.id, status: 'open' });
  hzl.claimTask(P, part.id, { agent: 'helper' });
  hzl.updateTask(P, parent.id, { workState: 'paused', workStateDetails: { reason: 'the helper is on it' } });
  hzl.completeTask(P, part.id, { agent: 'helper' });
  hzl.recalcParentStatus(P, parent.id);
  const other = hzl.createTask(P, { title: 'Other', status: 'open' });
  hzl.rejectTask(P, parent.id, { actor: 'human', reason: 'not what was asked' });

  const back = hzl.getTask(P, parent.id);
  ok(back.status === 'in-progress' && back.workState === 'working' && !back.workStateDetails.reason,
    `the pause and its reason end with the rejection (${back.workState})`);
  const next = hzl.workflowStart(P, { agent: 'owner' });
  ok(next.resumed?.id === parent.id && hzl.getTask(P, other.id).status === 'open', 'start brings it back before new work');
  hzl.completeTask(P, parent.id, { agent: 'owner' });
  ok(hzl.getTask(P, parent.id).status === 'review', 'its previous worker completes it without a claim');

  hzl.updateTask(P, parent.id, { workState: 'paused' });
  hzl.rejectTask(P, parent.id, { actor: 'human', reason: 'needs an answer first', target: 'blocked' });
  ok(hzl.getTask(P, parent.id).workState === 'blocked', 'a rejection to blocked still blocks');

  for (const state of ['waiting', 'blocked']) {
    hzl.completeTask(P, parent.id, { agent: 'owner' });
    hzl.updateTask(P, parent.id, { workState: state, workStateDetails: { reason: 'from before the review' } });
    hzl.rejectTask(P, parent.id, { actor: 'human', reason: 'once more' });
    const again = hzl.getTask(P, parent.id);
    ok(again.workState === 'working' && !again.workStateDetails.reason && hzl.workflowStart(P, { agent: 'owner' }).resumed?.id === parent.id,
      `an earlier ${state} does not hide the rework from start (${again.workState})`);
  }
}

function subtasksInNumberOrder() {
  console.log('# 8c. subtasks are handed out in number order');
  P = 'order';
  const parent = add('Many steps');
  hzl.claimTask(P, parent.id, { agent: 'stepper' });
  const parts = [];
  for (let n = 1; n <= 11; n++) parts.push(add(`Step ${n}`, { parentId: parent.id }));
  const ids = parts.map(t => t.id);
  const r = begin('stepper');
  ok(r.claimed?.id === ids[0] && JSON.stringify(r.alternates.map(t => t.id)) === JSON.stringify(ids.slice(1)),
    `2 comes before 10 (${r.alternates?.slice(0, 3).map(t => t.id)})`);
  hzl.completeTask(P, ids[0], { agent: 'stepper' });
  hzl.recalcParentStatus(P, parent.id);
  ok(begin('stepper').claimed?.id === ids[1], 'the second step follows the first');
}

// Two subtasks with one stored id, as earlier versions could leave them (T-545).
async function duplicateIdsKeepTheOrder(dbPath) {
  console.log('# 8d. also with listed .dup_ ids');
  P = 'order-dup';
  const parent = add('Doubled');
  hzl.claimTask(P, parent.id, { agent: 'stepper' });
  for (let n = 1; n <= 10; n++) add(`Twin ${n}`, { parentId: parent.id });
  const Database = require('libsql');
  const db = new Database(dbPath.replace(/\.db$/, '-cache.db'));
  db.prepare("UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.id', ?) WHERE project = ? AND title = ?")
    .run(`${parent.id}-2`, P, 'Twin 3');
  db.close();
  await hzl.init(dbPath);
  const r = begin('stepper');
  const order = [r.claimed?.id, ...(r.alternates || []).map(t => t.id)];
  const number = id => Number(/-(\d+)(?:\.dup_\w+)?$/.exec(id)?.[1]);
  ok(order.length === 10 && order.some(id => id.includes('.dup_'))
    && JSON.stringify(order.map(number)) === JSON.stringify([1, 2, 2, 4, 5, 6, 7, 8, 9, 10]), `numeric order (${order.map(number)})`);
}

function twoHeldParents() {
  console.log('# 8e. two held parents');
  P = 'two';
  const first = add('First', { priority: 'high' });
  const second = add('Second', { priority: 'medium' });
  hzl.claimTask(P, first.id, { agent: 'pair' });
  hzl.claimTask(P, second.id, { agent: 'pair' });
  add('Delegated', { parentId: first.id, routedAgent: 'helper' });
  hzl.routeTask(P, `${first.id}-1`, 'helper');
  const part = add('Still to do', { parentId: second.id });
  add('Unrelated', { priority: 'high' });
  const r = begin('pair');
  ok(r.claimed?.id === part.id, `the second parent's subtask comes before new work (${r.claimed?.id || r.resumed?.id})`);
  ok(JSON.stringify(r.heldParents?.map(t => t.id)) === JSON.stringify([first.id, second.id]), 'both held parents are named');
}

async function renewalKeepsHistory() {
  console.log('# 8f. what a repeated claim of a held parent does and keeps');
  P = 'renewal';
  const parent = add('From the backlog', { status: 'backlog' });
  hzl.claimTask(P, parent.id, { agent: 'holder', lease: 5 });
  add('Part', { parentId: parent.id });
  hzl.reevaluateStuckIndicator(P, parent.id, { now: new Date(Date.now() + 3600 * 1000).toISOString() });
  const before = get(parent.id);
  await new Promise(resolve => setTimeout(resolve, 15));
  hzl.claimTask(P, parent.id, { agent: 'holder', lease: 60 });
  const after = get(parent.id);
  ok(!!before.stuckIndicator && after.stuckIndicator === null, 'the reminder is cleared');
  ok(after.lastCheckpointAt > before.lastCheckpointAt && after.leaseUntil > before.leaseUntil && after.claimedAt === before.claimedAt,
    'stale timer and lease start over, claimedAt stays');
  hzl.releaseTask(P, parent.id, { agent: 'holder' });
  ok(get(parent.id).status === 'backlog', `a release still returns it to where it came from (${get(parent.id).status})`);
}

function parentMovedBackByItsSubtasks() {
  console.log('# 9. the parent the subtasks moved back to open');
  P = 'moved-back';
  const parent = add('Moved back');
  hzl.claimTask(P, parent.id, { agent: 'keeper' });
  const part = add('Part', { parentId: parent.id });
  hzl.routeTask(P, part.id, 'helper');
  hzl.claimTask(P, part.id, { agent: 'helper' });
  hzl.releaseTask(P, part.id, { agent: 'helper' });
  hzl.recalcParentStatus(P, parent.id); // the release route does this
  const before = owners([parent.id]);
  ok(get(parent.id).status === 'open' && !!get(parent.id).claimedAt, 'the parent is open but still claimed');
  const r = begin('keeper');
  ok(r.mode === 'resume' && r.resumed?.id === parent.id, `start hands it back rather than nothing (${r.error || r.mode})`);
  ok(owners([parent.id]) === before, 'its status is not changed');
  ok(r.heldParents?.[0]?.id === parent.id, 'it is named among the held parents');

  P = 'moved-back-claimed';
  const top = add('Moved back too');
  hzl.claimTask(P, top.id, { agent: 'keeper2' });
  const theirs = add('Theirs', { parentId: top.id });
  hzl.claimTask(P, theirs.id, { agent: 'helper' });
  hzl.updateTask(P, theirs.id, { status: 'open' }); // moves the parent back, keeps both claims
  const held = owners([top.id, theirs.id]);
  const next = begin('keeper2');
  ok(next.mode === 'resume' && next.resumed?.id === top.id && owners([top.id, theirs.id]) === held,
    `the other agent's subtask is not taken then either (${next.error || next.mode} ${next.claimed?.id || ''})`);
}

function onlyTrashedSubtasks() {
  console.log('# 10. a held task whose only subtask was trashed');
  P = 'trashed';
  const parent = add('Emptied');
  hzl.claimTask(P, parent.id, { agent: 'cleaner' });
  const part = add('Mistake', { parentId: parent.id });
  hzl.updateTask(P, part.id, { trashedAt: new Date().toISOString() }); // as the board does
  add('Unrelated', { priority: 'high' });
  const r = begin('cleaner');
  ok(r.mode === 'resume' && r.resumed?.id === parent.id, `the trashed subtask is not handed out, the task itself comes back (${r.error || r.mode})`);
}

function textsDescribeTheBehaviour() {
  console.log('# 11. rule texts and API reference');
  const text = file => fs.readFileSync(path.join(REPO, file), 'utf8');
  const bridge = text('docs/project-mode/agent-bridge.md');
  ok(/held parent[\s\S]{0,900}next open subtask/i.test(bridge) && /heldParents/.test(bridge), 'agent-bridge says what start does with a held parent');
  ok(/cannot be newly claimed/i.test(bridge) && /cannot be newly claimed/i.test(text('docs/project-mode/tasks-api.md')),
    'the rules say a parent cannot be newly claimed');
  const reference = text('docs/reference/api/tasks.md');
  const startSection = reference.slice(reference.indexOf('### `POST /api/workflows/start`'), reference.indexOf('### Assignment'));
  ok(/heldParents/.test(startSection) && /subtask/i.test(startSection), 'the API reference describes start with a held parent');
  const claimSection = reference.slice(reference.indexOf('### `POST /api/projects/:name/tasks/:id/claim`'), reference.indexOf('### `POST /api/projects/:name/tasks/:id/release`'));
  ok(/does not hold/i.test(claimSection) && /renew/i.test(claimSection), 'and the holder\'s repeated claim of a parent');
}

async function main() {
  const env = {
    ...process.env, FLOWBOARD_PORT: String(PORT), FLOWBOARD_HOST: '127.0.0.1',
    OPENCLAW_WORKSPACE: path.join(tmp, 'server-workspace'), HZL_DB_PATH: path.join(tmp, 'server.db'),
    NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_TOKENS: '',
  };
  fs.mkdirSync(path.join(tmp, 'server-workspace/projects'), { recursive: true });
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const run = async section => {
    try { await section(); } catch (e) { ok(false, `${section.name} threw: ${e.message}`); }
  };
  try {
    await waitForServer(child);
    for (const section of [reportedCase, parentAssignmentAnyTime, parentsAreNeverNewlyClaimed, workGoesOnElsewhere,
      releasedParentLetsGo, idleParentNamesOtherWork]) await run(section);
    const dbPath = path.join(tmp, 'service.db');
    await hzl.init(dbPath);
    for (const section of [severalRunningTasks, expiredLease, subtasksOfOthers, parentFinishes, rejectedParentReturns,
      pausedParentReturnsAfterRejection,
      subtasksInNumberOrder, twoHeldParents, renewalKeepsHistory, parentMovedBackByItsSubtasks, onlyTrashedSubtasks,
      textsDescribeTheBehaviour]) await run(section);
    await run(function duplicateIds() { return duplicateIdsKeepTheOrder(dbPath); });
  } catch (e) {
    ok(false, `${e.message}\n${log.slice(-2000)}`);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log(failures.map(f => `  - ${f}`).join('\n'));
  process.exit(fail ? 1 : 0);
}

main();
