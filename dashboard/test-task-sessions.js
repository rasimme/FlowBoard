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
  const known = { 'T-1': 's1', 'T-2': 's1', 'T-3': 's1', 'T-4': 's1', 'T-5': 's1', 'T-6': 's1', 'T-7': 's2' };
  const asked = [];
  const reads = {
    resolveProject: (agentId, sessionKey) => { asked.push([agentId, sessionKey]); return { activeProject: 'p', binding: 'session' }; },
    listTasks: project => (project === 'p' ? tasks : []),
    sessionOf: (project, task) => known[task.id],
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
    sessionOf: () => undefined,
  });
  same([nowhere.project, nowhere.binding, nowhere.tasks, nowhere.unassigned], [null, null, [], []], 'without a project the lists are empty');

  console.log('# 2. the request log');
  same(taskSessions.redactSessionKey('/api/session-tasks?agentId=a&sessionKey=agent%3Aa%3Amain&x=1'),
    '/api/session-tasks?agentId=a&sessionKey=[REDACTED]&x=1', 'the value is replaced');
  same(taskSessions.redactSessionKey('/api/status?sessionkey=s1'), '/api/status?sessionkey=[REDACTED]', 'whatever the case of the name');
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

  console.log('# 3. two conversations of one agent');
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

  console.log('# 4. checkpoint and complete move a task');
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

  console.log('# 5. approve, reject and reopen');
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

  console.log('# 6. release and a new takeover');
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

  console.log('# 7. workflows/start');
  const p = await fresh('started');
  const task = await add(p, 'Started');
  same((await start(p, { sessionKey: ONE })).claimed.id, task, 'start claims');
  same(await where(task), 'one', 'and notes the conversation');
  same((await start(p)).mode, 'resume', 'a start without a key resumes');
  same(await where(task), 'one', 'and keeps it');
  same((await start(p, { sessionKey: TWO })).resumed.id, task, 'a start from another conversation resumes');
  same(await where(task), 'two', 'and moves the task there');

  console.log('# 8. expired lease and another agent');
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

  console.log('# 9. parents, handoff and delegate');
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

async function movesAndRestart(server) {
  const { add, act, put, view, fresh, call, tasksUrl } = client(server);

  console.log('# 10. move, re-parent, trash, deleted project');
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

  console.log('# 11. where the key is not');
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

async function afterRestart() {
  console.log('# 12. restart and emptying the trash');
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
  await withIsolatedDashboard(async server => {
    await takingOver(server);
    await workflows(server);
    await movesAndRestart(server);
    await hiddenKey(server);
  });
  await afterRestart();
  console.log(`\nTask sessions: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
