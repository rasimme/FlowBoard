'use strict';

/**
 * T-577: a task that was taken over knows the conversation (session) it is
 * worked on in. Pins who notes it, who keeps it, who forgets it, what one
 * conversation gets to see, and that the key is in no answer about a task.
 *
 * Run: node test-task-sessions.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const taskSessions = require('./task-sessions.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0;
let failed = 0;
function ok(condition, message) {
  if (condition) { passed++; console.log(`  ok - ${message}`); }
  else { failed++; console.error(`  not ok - ${message}`); }
}
const same = (actual, expected, message) => ok(JSON.stringify(actual) === JSON.stringify(expected),
  `${message}${JSON.stringify(actual) === JSON.stringify(expected) ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);

const AGENT = 'worker';
const OTHER = 'colleague';
// Invented keys. MARK is what the leak checks look for.
const MARK = 'zz-conversation-zz';
const ONE = `agent:worker:one-${MARK}`;
const TWO = `agent:worker:two-${MARK}`;

function pureFunction() {
  console.log('# 1. conversationView');
  const tasks = [
    { id: 'T-1', agent: 'a', status: 'review', claimedAt: null, lastCheckpointAt: '2026-01-09' },
    { id: 'T-2', agent: 'a', status: 'in-progress', claimedAt: '2026-01-02' },
    { id: 'T-3', agent: 'a', status: 'in-progress', lastCheckpointAt: '2026-01-03' },
    { id: 'T-4', agent: 'b', status: 'in-progress' },
    { id: 'T-5', agent: 'a', status: 'done' },
    { id: 'T-6', agent: 'a', status: 'in-progress', trashedAt: '2026-01-01' },
    { id: 'T-7', agent: 'a', status: 'in-progress' },
    { id: 'T-8', agent: 'a', status: 'review' },
    { id: 'T-9', agent: 'a', status: 'open', claimedAt: '2026-01-01' },
  ];
  const by = (session, agent = 'a', at = '2026-01-01') => ({ agent, session, at });
  const known = { 'T-1': by('s1'), 'T-2': by('s1'), 'T-3': by('s1'), 'T-4': by('s1', 'a'), 'T-5': by('s1'), 'T-6': by('s1'), 'T-7': by('s2') };
  const asked = [];
  const reads = {
    resolveProject: (agentId, sessionKey) => { asked.push([agentId, sessionKey]); return { activeProject: 'p', binding: 'session' }; },
    listTasks: project => (project === 'p' ? tasks : []),
    noteOf: (project, task) => known[task.id],
  };
  const view = taskSessions.conversationView({ agentId: 'a', sessionKey: 's1' }, reads);
  same(asked, [['a', 's1']], 'the project is asked for this agent and session');
  same([view.project, view.binding], ['p', 'session'], 'project and binding are answered');
  same(view.tasks.map(t => t.id), ['T-3', 'T-2', 'T-1'], 'its tasks: in progress first, newest first, then review');
  same(view.unassigned.map(t => t.id), ['T-8'], 'apart from them the agent\'s tasks without a known conversation');
  const without = taskSessions.conversationView({ agentId: 'a' }, reads);
  same([without.tasks, without.unassigned.map(t => t.id)], [[], ['T-8']], 'without a key no task is this conversation\'s, and no foreign one appears');
  const nowhere = taskSessions.conversationView({ agentId: 'a', sessionKey: 's1' }, {
    resolveProject: () => ({ activeProject: null, binding: null }),
    listTasks: () => { throw new Error('must not read tasks without a project'); },
    noteOf: () => undefined,
  });
  same([nowhere.project, nowhere.binding, nowhere.tasks, nowhere.unassigned, nowhere.topic, nowhere.families], [null, null, [], [], null, []], 'without a project the lists are empty');
}

function subagents() {
  console.log('# 1b. whose conversation the task of a subagent belongs to');
  const MAIN = 'agent:a:dashboard:one';
  const [CHILD, GRANDCHILD, LOST, ACP] = ['agent:b:subagent:c', 'agent:a:subagent:g', 'agent:a:subagent:l', 'agent:x:acp:z'];
  const tasks = [
    { id: 'T-1', agent: 'b', status: 'in-progress', claimedAt: '2026-01-04' },
    { id: 'T-2', agent: 'a', status: 'in-progress', claimedAt: '2026-01-03' },
    { id: 'T-3', agent: 'a', status: 'in-progress', claimedAt: '2026-01-02' },
    { id: 'T-4', agent: 'x', status: 'review', claimedAt: '2026-01-01' },
  ];
  const notes = { 'T-1': CHILD, 'T-2': GRANDCHILD, 'T-3': LOST, 'T-4': ACP };
  const started = { [CHILD]: MAIN, [GRANDCHILD]: CHILD };
  const see = (agentId, sessionKey, parents = started) => {
    const view = taskSessions.conversationView({ agentId, sessionKey }, {
      resolveProject: () => ({ activeProject: 'p', binding: 'session' }), listTasks: () => tasks,
      noteOf: (project, { id }) => ({ agent: tasks.find(task => task.id === id).agent, session: notes[id], at: '2026-01-01' }),
      conversation: key => (parents[key] ? { parent: parents[key] } : null),
    });
    return [view.tasks.map(t => t.id), view.unassigned.map(t => t.id)];
  };
  same(see('a', MAIN), [['T-1', 'T-2'], ['T-3']], 'it is in the one that started it, also over two steps and as another agent; without a known one it is the agent\'s');
  same(see('b', CHILD), [['T-1', 'T-2'], []], 'and in its own, with what it started itself');
  same(see('a', 'agent:a:dashboard:two'), [[], ['T-3']], 'another conversation does not get it');
  same(see('x', 'agent:x:main'), [[], ['T-4']], 'the same for one that runs through ACP');
  same(see('a', MAIN, {}), [[], ['T-2', 'T-3']], 'nobody noted anything: every task is at its agent, and none is gone');
  same(see('a', MAIN, { [CHILD]: GRANDCHILD, [GRANDCHILD]: CHILD }), [[], ['T-2', 'T-3']], 'a circle ends, and nothing gets lost');
}

function topicAndFamily() {
  console.log('# 1c. topic and main task');
  const design = topic => ({ topic, version: 1 });
  const tasks = [
    { id: 'T-1', agent: null, status: 'in-progress', title: 'Main', subtaskIds: ['T-1-2', 'T-1-1', 'T-1-3', 'T-1-9'], design: design('D-001') },
    { id: 'T-1-1', agent: 'a', status: 'done', title: 'One', parentId: 'T-1', design: design('D-001') },
    { id: 'T-1-2', agent: 'a', status: 'in-progress', title: 'Two', parentId: 'T-1', design: design('D-001') },
    { id: 'T-1-3', agent: null, status: 'open', title: 'Three', parentId: 'T-1', trashedAt: '2026-01-01' },
    { id: 'T-2', agent: 'a', status: 'done', title: 'Alone', design: design('D-002') },
  ];
  const see = (notes, own = null, bound = { activeProject: 'p', binding: 'agent' }, more = {}) => taskSessions.conversationView({ agentId: 'a', sessionKey: 's' }, {
    resolveProject: () => bound, listTasks: project => (project === 'p' ? tasks : []), conversation: key => (key === 's' ? own : null),
    noteOf: (project, { id }) => (notes[id] ? { agent: 'a', session: 's', at: notes[id] } : null), ...more,
  });
  const family = { id: 'T-1', title: 'Main', topic: 'D-001', parts: [{ id: 'T-1-2', title: 'Two', status: 'in-progress' }, { id: 'T-1-1', title: 'One', status: 'done' }] };
  const working = see({ 'T-1-2': '2026-01-02', 'T-2': '2026-01-01' });
  same([working.topic, working.families], ['D-001', [family]], 'the topic of the task noted last, and its main task with the parts there are, in their order');
  same(see({ 'T-1': '2026-01-02', 'T-1-2': '2026-01-01' }).families, [family], 'a main task is its own family, once');
  const finished = see({ 'T-1-1': '2026-01-01', 'T-2': '2026-01-02' });
  same([finished.tasks, finished.topic, finished.families.map(({ id }) => id)], [[], 'D-002', ['T-1']], 'a finished task still says the topic, and adds no family without a main task');
  const talk = { project: 'p', topic: 'D-003', at: '2026-01-05' };
  same(see({}, talk).topic, 'D-003', 'without a task it is the topic the conversation was opened for');
  same([see({ 'T-2': '2026-01-06' }, talk).topic, see({ 'T-2': '2026-01-04' }, talk).topic], ['D-002', 'D-003'], 'of both the newer one');
  const elsewhere = { activeProject: 'q', binding: 'agent' };
  same([see({}, talk, elsewhere).project, see({}, talk, elsewhere).binding], ['p', 'topic'], 'its project comes before that of the agent');
  same(see({}, talk, { activeProject: 'q', binding: 'session' }).project, 'q', 'but not before one the conversation was bound to');
  same(see({}, talk, { activeProject: 'q', binding: 'session' }).topic, null, 'and there the topic is none of it');
  same(see({}, talk, elsewhere, { isProject: () => false }).project, 'q', 'a project that is gone counts for nothing');
}

// The calls of one running dashboard.
function client({ api }) {
  const call = async (method, url, body) => {
    const response = await api(method, url, body);
    if (response.status >= 400) throw new Error(`${method} ${url}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const tasksUrl = project => `/projects/${project}/tasks`;
  const add = async (project, title, fields = {}) => (await call('POST', tasksUrl(project), { title, status: 'open', ...fields })).task.id;
  const act = (project, id, action, body = {}) => call('POST', `${tasksUrl(project)}/${id}/${action}`, { agent: AGENT, ...body });
  const put = (project, id, body) => call('PUT', `${tasksUrl(project)}/${id}`, body);
  const view = (sessionKey, agentId = AGENT) => call('GET', `/session-tasks?${new URLSearchParams(sessionKey ? { agentId, sessionKey } : { agentId })}`);
  // Where one task shows up: 'one', 'two', 'unassigned' or nowhere (null).
  const where = async (id, agentId = AGENT) => {
    const found = [];
    for (const [name, key] of [['one', ONE], ['two', TWO]]) {
      const answer = await view(key, agentId);
      if (answer.tasks.some(t => t.id === id)) found.push(name);
      else if (answer.unassigned.some(t => t.id === id) && !found.includes('unassigned')) found.push('unassigned');
    }
    return found.join('+') || null;
  };
  // Each scenario gets a project of its own, bound agent-wide so that every view looks at it.
  const fresh = async name => {
    await call('POST', '/projects', { name });
    for (const agentId of [AGENT, OTHER]) await call('PUT', '/status', { agentId, project: name });
    // Bindings that claims made for the two conversations would point elsewhere.
    for (const agentId of [AGENT, OTHER]) for (const sessionKey of [ONE, TWO]) await call('PUT', '/status', { agentId, sessionKey, project: null });
    return name;
  };
  return { call, add, act, put, view, where, fresh, tasksUrl };
}

async function takingOver(server) {
  const { add, act, put, view, where, fresh, call, tasksUrl } = client(server);

  console.log('# 2. two conversations of one agent');
  const p = await fresh('two-talks');
  const first = await add(p, 'First');
  const second = await add(p, 'Second');
  const plain = await add(p, 'Plain');
  await act(p, first, 'claim', { sessionKey: ONE });
  await act(p, second, 'claim', { sessionKey: TWO });
  await act(p, plain, 'claim');
  const one = await view(ONE);
  const two = await view(TWO);
  same([one.tasks.map(t => t.id), one.unassigned.map(t => t.id)], [[first], [plain]], 'the first one sees its own task, and apart from it the one of none');
  same([two.tasks.map(t => t.id), two.unassigned.map(t => t.id)], [[second], [plain]], 'the second one sees its own');
  same([one.project, one.binding, one.agentId], [p, 'session', AGENT], 'with the project of the conversation');
  same((await view('agent:worker:unbound')).binding, 'agent', 'an unbound conversation gets the agent\'s project');
  ok(typeof one.tasks[0].specExists === 'boolean' && one.tasks[0].title === 'First', 'a task is complete, as in a list');
  same((await view(ONE, 'nobody')).project, null, 'an unknown agent has no project');
  same((await server.api('GET', '/session-tasks')).status, 400, 'agentId is required');
  same((await server.api('GET', `/session-tasks?agentId=${AGENT}&sessionKey=${'x'.repeat(257)}`)).status, 400, 'a bad key is refused');

  console.log('# 3. checkpoint and complete move a task');
  await act(p, first, 'checkpoint', { message: 'no key' });
  same(await where(first), 'one', 'a checkpoint without a key keeps the conversation');
  await act(p, first, 'checkpoint', { message: 'from the other', sessionKey: TWO });
  same(await where(first), 'two', 'a checkpoint from another conversation moves the task there');
  await act(p, plain, 'checkpoint', { message: 'first key', sessionKey: ONE });
  same(await where(plain), 'one', 'a checkpoint with a key notes it for a task claimed without one');
  await act(p, first, 'complete', { sessionKey: ONE });
  same(await where(first), 'one', 'completing from another conversation moves it, and it stays while in review');
  await act(p, second, 'complete');
  same(await where(second), 'two', 'completing without a key keeps it');
  await act(p, second, 'checkpoint', { message: 'closing', sessionKey: ONE });
  same(await where(second), 'one', 'a closing checkpoint moves a task in review');

  console.log('# 4. approve, reject and reopen');
  await call('POST', `${tasksUrl(p)}/${first}/approve`, { actor: 'human' });
  same(await where(first), null, 'approved work is listed nowhere');
  await put(p, first, { status: 'in-progress', adminOverride: true, reason: 'again' });
  same(await where(first), 'one', 'reopened it is back in the conversation that did it');
  await call('POST', `${tasksUrl(p)}/${second}/reject`, { actor: 'human', reason: 'not yet' });
  same(await where(second), 'one', 'a rejected task stays with its conversation');
  await act(p, second, 'claim');
  same(await where(second), 'one', 'claiming it again without a key keeps it');
  await act(p, second, 'claim', { sessionKey: TWO });
  same(await where(second), 'two', 'claiming it again with a key moves it');

  console.log('# 5. release and a new takeover');
  const r = await fresh('released');
  const given = await add(r, 'Given up');
  await act(r, given, 'claim', { sessionKey: ONE });
  await act(r, given, 'release');
  await put(r, given, { status: 'in-progress' });
  same(await where(given), 'unassigned', 'release forgets the conversation');
  const byHand = await add(r, 'Moved back by hand');
  await act(r, byHand, 'claim', { sessionKey: ONE });
  await put(r, byHand, { status: 'open' });
  await act(r, byHand, 'release');
  await put(r, byHand, { status: 'in-progress' });
  same(await where(byHand), 'unassigned', 'also the release of a claim on an open task');
  const reopened = await add(r, 'Taken anew');
  await act(r, reopened, 'claim', { sessionKey: ONE });
  await act(r, reopened, 'complete');
  await put(r, reopened, { status: 'open', adminOverride: true, reason: 'do it again' });
  await act(r, reopened, 'claim');
  same(await where(reopened), 'unassigned', 'a new takeover without a key forgets the one before');
}

async function workflows(server) {
  const { add, act, put, where, fresh, call, tasksUrl } = client(server);
  const start = (project, body = {}) => call('POST', '/workflows/start', { agent: AGENT, project, ...body });

  console.log('# 6. workflows/start');
  const p = await fresh('started');
  const task = await add(p, 'Started');
  same((await start(p, { sessionKey: ONE })).claimed.id, task, 'start claims');
  same(await where(task), 'one', 'and notes the conversation');
  same((await start(p)).mode, 'resume', 'a start without a key resumes');
  same(await where(task), 'one', 'and keeps it');
  same((await start(p, { sessionKey: TWO })).resumed.id, task, 'a start from another conversation resumes');
  same(await where(task), 'two', 'and moves the task there');

  console.log('# 7. expired lease and another agent');
  // The server reads the lease of a claim from the database.
  const cache = new DatabaseSync(server.cacheDbPath, { timeout: 5000 });
  const expire = () => cache.prepare("UPDATE tasks_current SET lease_until = '2000-01-01T00:00:00.000Z' WHERE claimed_at IS NOT NULL AND project = ?").run(p);
  expire();
  same(await where(task), 'two', 'an expired lease changes nothing');
  await act(p, task, 'claim');
  same(await where(task), 'two', 'nor does claiming it again after that');
  expire();
  await act(p, task, 'claim', { agent: OTHER });
  same([await where(task), await where(task, OTHER)], [null, 'unassigned'], 'taken over without a key: no conversation of either agent');
  expire();
  await act(p, task, 'claim', { agent: AGENT });
  same(await where(task), 'unassigned', 'taken back without a key: not the conversation of before');
  cache.close();

  console.log('# 8. parents, handoff and delegate');
  const h = await fresh('family');
  const parent = await add(h, 'Parent');
  await act(h, parent, 'claim', { sessionKey: ONE });
  const child = (await call('POST', '/workflows/delegate', { project: h, fromTaskId: parent, title: 'Child', checkpoint: 'split' })).delegatedTask.id;
  same([await where(parent), await where(child)], ['one', null], 'delegating keeps the parent; the subtask is nobody\'s yet');
  await act(h, parent, 'claim', { sessionKey: TWO });
  same(await where(parent), 'two', 'claiming the held parent again moves it');
  await act(h, child, 'claim', { sessionKey: ONE });
  await act(h, child, 'complete');
  same([await where(parent), await where(child)], ['two', 'one'], 'a parent sent to review by its subtasks keeps its conversation');
  await call('POST', `${tasksUrl(h)}/${parent}/reject`, { actor: 'human', reason: 'once more' });
  same((await start(h, { sessionKey: ONE })).resumed.id, parent, 'start hands back the sent-back parent, which is not claimed anew');
  same(await where(parent), 'one', 'and notes the conversation all the same');

  const source = await add(h, 'Handed over');
  await act(h, source, 'claim', { sessionKey: ONE });
  const followOn = (await call('POST', '/workflows/handoff', { project: h, fromTaskId: source, title: 'Follow on', agent: AGENT })).followOnTask.id;
  same(await where(source), 'one', 'the source of a handoff stays with its conversation while in review');
  await put(h, followOn, { status: 'in-progress' });
  same(await where(followOn), null, 'the follow-on has no holder');
  await act(h, followOn, 'claim', { sessionKey: TWO });
  same(await where(followOn), 'two', 'until it is claimed');
}

async function startsWithAKey(server) {
  const { add, act, where, fresh, call } = client(server);
  const start = (project, body = {}) => call('POST', '/workflows/start', { agent: AGENT, project, ...body });

  console.log('# 8b. start with a key: its own tasks, then those of no conversation, then the others');
  const q = await fresh('two-starts');
  // The one of the other conversation is the more important one, so it would come first.
  const important = await add(q, 'Important', { priority: 'high' });
  const minor = await add(q, 'Minor', { priority: 'low' });
  await act(q, important, 'claim', { sessionKey: ONE });
  await act(q, minor, 'claim', { sessionKey: TWO });
  const again = await start(q, { sessionKey: TWO });
  same([again.resumed.id, again.alternates.map(t => t.id)], [minor, [important]], 'a conversation continues its own task, though the other one is more important');
  same([await where(important), await where(minor)], ['one', 'two'], 'and the other conversation keeps its own');
  same((await start(q)).resumed.id, important, 'without a key it is the more important one, as before');
  same([await where(important), await where(minor)], ['one', 'two'], 'which stays where it was');
  const nobodys = await add(q, 'Nobody\'s', { priority: 'low' });
  await act(q, nobodys, 'claim');
  const THREE = `agent:worker:three-${MARK}`;
  same((await start(q, { sessionKey: THREE })).resumed.id, nobodys, 'one without a task gets that of no conversation before one of another');
  await act(q, nobodys, 'complete');
  same((await start(q, { sessionKey: THREE })).resumed.id, important, 'and if there is no other, it takes over the running one');
  same(await where(important), null, 'which is its own then');

  // A main task of its own comes before the running task of another conversation, too.
  const f = await fresh('own-main-task');
  const main = await add(f, 'Main');
  await act(f, main, 'claim', { sessionKey: TWO });
  const parts = [await add(f, 'Part one', { parentId: main }), await add(f, 'Part two', { parentId: main })];
  const elsewhere = await add(f, 'Elsewhere', { priority: 'high' });
  await act(f, elsewhere, 'claim', { sessionKey: ONE });
  const next = await start(f, { sessionKey: TWO });
  same([next.mode, next.claimed?.id], ['claim_next', parts[0]], 'it goes on with the next part of its main task');
  same(await where(elsewhere), 'one', 'and takes nothing from the other one');
  await act(f, parts[0], 'complete');
  await act(f, parts[1], 'claim', { sessionKey: `agent:worker:subagent:part-${MARK}` });
  same((await start(f, { sessionKey: TWO })).resumed?.id, main, 'or gets the main task itself while a subagent has the last part');
  same((await start(f)).resumed.id, elsewhere, 'without a key a task without parts comes first, as before');

  // Its main task has no part left for it: one that has some comes first, but not that of another conversation.
  const g = await fresh('main-tasks');
  const mainWith = async (title, key, holder) => {
    const id = await add(g, title);
    await act(g, id, 'claim', key ? { sessionKey: key } : {});
    const part = await add(g, `${title}, part`, { parentId: id });
    if (holder) await act(g, part, 'claim', { agent: holder });
    return { id, part };
  };
  const mine = await mainWith('Mine', TWO, 'helper');
  await mainWith('Theirs', ONE);
  same((await start(g, { sessionKey: TWO })).resumed?.id, mine.id, 'it takes no part of a main task of another conversation');
  const free = await mainWith('Nobody\'s', null);
  same((await start(g, { sessionKey: TWO })).claimed?.id, free.part, 'a main task of no conversation with a free part comes before its own without one');
}

async function movesAndRestart(server) {
  const { add, act, put, view, fresh, call, tasksUrl } = client(server);

  console.log('# 9. move, re-parent, trash, deleted project');
  const from = await fresh('from-here');
  const to = await fresh('to-there');
  const task = await add(from, 'Travels');
  const top = await add(from, 'Top');
  await act(from, task, 'claim', { sessionKey: ONE });
  const under = (await call('POST', `${tasksUrl(from)}/${task}/parent`, { parentId: top })).task.id;
  await call('PUT', '/status', { agentId: AGENT, sessionKey: ONE, project: from });
  const ids = async () => (await view(ONE)).tasks.map(t => t.id);
  same(await ids(), [under], 're-parented it keeps its conversation');
  const alone = (await call('POST', `${tasksUrl(from)}/${under}/parent`, { parentId: null })).task.id;
  const moved = (await call('POST', `${tasksUrl(from)}/${alone}/move`, { toProject: to })).task.id;
  await call('PUT', '/status', { agentId: AGENT, sessionKey: ONE, project: to });
  same(await ids(), [moved], 'moved to another project it keeps it');
  await put(to, moved, { trashedAt: new Date().toISOString() });
  same(await ids(), [], 'a trashed task is not listed');
  await put(to, moved, { trashedAt: null });
  same(await ids(), [moved], 'restored it is back');
  await call('PUT', `/projects/${to}`, { archived: true });
  await call('DELETE', `/projects/${to}?confirm=${to}&hardDelete=true`);
  same(await ids(), [], 'a deleted project lists nothing');
  await call('POST', `/projects/${to}/restore`);
  await call('PUT', '/status', { agentId: AGENT, sessionKey: ONE, project: to });
  same(await ids(), [moved], 'a restored project has it again');
}

// What the key must not be part of: every answer about tasks, the export, the events.
async function hiddenKey(server) {
  const { add, act, view, fresh, call, tasksUrl } = client(server);

  console.log('# 10. where the key is not');
  const p = await fresh('secret');
  const task = await add(p, 'Quiet');
  await act(p, task, 'claim', { sessionKey: ONE });
  await act(p, task, 'checkpoint', { message: 'work', sessionKey: ONE });
  await act(p, task, 'complete', { sessionKey: ONE });
  const urls = [`${tasksUrl(p)}`, `${tasksUrl(p)}/${task}`, `${tasksUrl(p)}/${task}/events`, `${tasksUrl(p)}/${task}/comments`,
    `${tasksUrl(p)}/${task}/checkpoints`, `${tasksUrl(p)}/${task}/handoff`, `${tasksUrl(p)}/${task}/handoff?format=json`,
    `/projects/${p}/activity`, `/projects/${p}/bootstrap`, `/projects/${p}/export`, `/search?q=Quiet`];
  for (const url of urls) {
    const response = await server.api('GET', url);
    const text = typeof response.body === 'string' ? response.body : JSON.stringify(response.body);
    ok(response.status === 200 && text.length > 20 && !text.includes(MARK), `GET ${url.replace(task, '<id>')} has no key`);
  }
  const answer = JSON.stringify(await view(ONE));
  ok(answer.includes(task) && !answer.includes(MARK), 'the read of the conversation does not repeat it');
  await call('GET', `/status?agentId=${AGENT}&sessionKey=${encodeURIComponent(ONE)}`);
  const log = server.readLogs();
  ok(log.includes('[REQ] GET /api/session-tasks?agentId=') && log.includes('[REQ] GET /api/status?agentId=') && !log.includes(MARK),
    'the request log does not have it');
  const events = new DatabaseSync(server.dbPath, { timeout: 5000 });
  const rows = events.prepare('SELECT COUNT(*) AS total, SUM(data LIKE ? OR COALESCE(author, \'\') LIKE ? OR COALESCE(agent_id, \'\') LIKE ?) AS hits FROM events')
    .get(`%${MARK}%`, `%${MARK}%`, `%${MARK}%`);
  events.close();
  ok(rows.total > 0 && rows.hits === 0, `none of ${rows.total} events has it`);
}

function noteRows(cacheDbPath, where = '1') {
  const db = new DatabaseSync(cacheDbPath, { timeout: 5000 });
  try { return db.prepare(`SELECT COUNT(*) AS c FROM flowboard_task_sessions WHERE ${where}`).get().c; }
  finally { db.close(); }
}

async function context(server) {
  const { add, act, view, fresh, call, put } = client(server);
  const say = body => server.api('PUT', '/session-context', body);

  console.log('# 10b. what is noted about a conversation');
  const p = await fresh('started-by');
  const CHILD = `agent:helper:subagent:child-${MARK}`;
  const task = await add(p, 'By a subagent');
  await act(p, task, 'claim', { agent: 'helper', sessionKey: CHILD });
  await act(p, task, 'checkpoint', { agent: 'helper', message: 'First', sessionKey: CHILD });
  await act(p, task, 'checkpoint', { agent: 'helper', message: 'Halfway', sessionKey: CHILD });
  await act(p, task, 'comment', { author: 'human', agent: undefined, message: 'Thanks' });
  await call('PUT', '/status', { agentId: 'helper', project: p });
  same([(await view(ONE)).tasks.length, (await view('agent:helper:main', 'helper')).unassigned.map(t => t.id)], [0, [task]], 'nobody said who started it: the task is at its agent');
  same((await say({ sessionKey: CHILD, parentSessionKey: ONE })).body, { ok: true }, 'the answer repeats no key');
  same([(await view(ONE)).tasks.map(t => t.id), (await view('agent:helper:main', 'helper')).unassigned], [[task], []], 'after that it is in the conversation that did');
  same((await view(ONE)).tasks[0].lastReport.text, 'Halfway', 'with the last report of the agent, not the word of a person');
  ok(!JSON.stringify(await view(ONE)).includes(MARK), 'and still without a key');

  await call('POST', `/projects/${p}/design`, { title: 'Loans' });
  same((await say({ sessionKey: TWO, project: p, topic: 'D-1' })).status, 200, 'the topic a conversation is opened for is noted');
  same([(await view(TWO)).topic, (await view(TWO)).binding], ['D-001', 'topic'], 'and read with its project');
  same((await say({ sessionKey: TWO, project: p, topic: 'D-999' })).status, 404, 'a topic the project does not have is refused');
  same((await view(TWO)).topic, 'D-001', 'and the one from before stays');
  const TALKS = `agent:worker:subagent:talks-${MARK}`;
  await say({ sessionKey: TALKS, project: p, topic: 'D-1' });
  await say({ sessionKey: TALKS, parentSessionKey: ONE });
  same((await view(TALKS)).topic, 'D-001', 'what is not said again stays');

  // Only a conversation somebody else can start has a starter, and nobody started themselves.
  const ACP = `agent:other:acp:made-up-${MARK}`;
  const GRANDCHILD = `agent:helper:subagent:child:subagent:grandchild-${MARK}`;
  same([(await say({ sessionKey: TWO, parentSessionKey: ONE })).status, (await say({ sessionKey: ACP, parentSessionKey: ONE })).status], [400, 200], 'a starter is noted for a subagent and for ACP, not for a conversation of its own');
  same((await say({ sessionKey: GRANDCHILD, parentSessionKey: CHILD })).status, 200, 'also for the subagent of a subagent');
  const circle = await say({ sessionKey: CHILD, parentSessionKey: GRANDCHILD });
  ok(circle.status === 400 && /circle/.test(circle.body.error) && !circle.body.error.includes(MARK), 'a circle is refused, without a key in the answer');
  same((await view(ONE)).tasks.map(t => t.id), [task], 'and the task stays where it belongs');
  for (const [body, status] of [[{}, 400], [{ sessionKey: TWO }, 400], [{ sessionKey: TWO, parentSessionKey: TWO }, 400], [{ sessionKey: TWO, parentSessionKey: 'x'.repeat(257) }, 400],
    [{ sessionKey: TWO, project: p, topic: 'nope' }, 400], [{ sessionKey: TWO, project: p }, 400], [{ sessionKey: TWO, project: 'not-there', topic: 'D-1' }, 404]]) {
    same((await say(body)).status, status, `refused: ${JSON.stringify(body).slice(0, 60)}`);
  }

  const url = `${server.base}/api/session-tasks?${new URLSearchParams({ agentId: AGENT, sessionKey: ONE })}`;
  const etag = (await fetch(url)).headers.get('etag');
  const again = () => fetch(url, { headers: { 'If-None-Match': etag } });
  same((await again()).status, 304, 'who asks again without a change gets no body');
  await put(p, task, { title: 'By a helper' });
  same((await again()).status, 200, 'and a new one after a change');
}

async function afterRestart() {
  console.log('# 11. restart and emptying the trash');
  const keep = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fb-task-sessions-'));
  try {
    let task;
    await withIsolatedDashboard(async server => {
      const { add, act, fresh, call } = client(server);
      await fresh('lasting');
      task = await add('lasting', 'Lasting');
      await act('lasting', task, 'claim', { sessionKey: ONE });
      await call('PUT', '/status', { agentId: AGENT, sessionKey: ONE, project: 'lasting' });
      // Copy after the server has ended: with the log files nothing is lost.
      server.child.kill('SIGTERM');
      await new Promise(resolve => server.child.once('exit', resolve));
      for (const name of fs.readdirSync(server.tempRoot).filter(n => n.startsWith('flowboard'))) {
        fs.copyFileSync(path.join(server.tempRoot, name), path.join(keep, name));
      }
    });
    await withIsolatedDashboard(async server => {
      const { view, put, call, tasksUrl } = client(server);
      same((await view(ONE)).tasks.map(t => t.id), [task], 'the conversation is known after a restart');
      same(noteRows(server.cacheDbPath), 1, 'one note is stored');
      await put('lasting', task, { trashedAt: new Date().toISOString() });
      await call('DELETE', `${tasksUrl('lasting')}/trash`, { confirmation: 'empty-trash' });
      same(noteRows(server.cacheDbPath), 0, 'it goes with a task that is deleted for good');
    }, { prepare: paths => { for (const name of fs.readdirSync(keep)) fs.copyFileSync(path.join(keep, name), path.join(paths.tempRoot, name)); } });
  } finally {
    fs.rmSync(keep, { recursive: true, force: true });
  }
}

(async () => {
  pureFunction();
  subagents();
  topicAndFamily();
  await withIsolatedDashboard(async server => {
    await takingOver(server);
    await workflows(server);
    await startsWithAKey(server);
    await movesAndRestart(server);
    await hiddenKey(server);
    await context(server);
  });
  await afterRestart();
  console.log(`\nTask sessions: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
