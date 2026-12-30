'use strict';

/**
 * The Gateway adapter and the change poll (T-487-8, T-498; cut down with the
 * contract in T-515-7).
 *
 * `openclaw/adapter.js` turns the change poll's reads and what the hooks report
 * into FlowBoard HTTP calls. What is worth asserting here:
 *
 *   1. **The board projection is FlowBoard's answer, narrowed.** The task
 *      list feeds the change poll's digest, so its bounds and ordering are
 *      what decides which cards an event names.
 *   2. **Refusals keep FlowBoard's message and code.**
 *   3. **The poll costs nothing when nobody is looking.** The board lane only
 *      runs for focused projects and only while a client is registered; a
 *      regression there is a quiet one, because it looks exactly like a
 *      working poll.
 *
 * The request-shape tests use a fetch stub (what leaves the adapter), the HTTP
 * tests a real isolated dashboard (what FlowBoard answers).
 *
 * Run: node test-feature-adapter.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { onlyFetch } = require('./test-support/only-fetch.js');

const ADAPTER_URL = pathToFileURL(path.resolve(__dirname, '..', 'openclaw', 'adapter.js')).href;
const POLL_URL = pathToFileURL(path.resolve(__dirname, '..', 'openclaw', 'change-poll.js')).href;
const SERVICE_TOKEN = crypto.randomBytes(32).toString('hex');
const PROJECT = 'rail-fixture';
const OTHER_PROJECT = 'rail-quiet';

let passed = 0;
let failed = 0;

/** Awaits async assertions: an unawaited one would outlive the fixture server. */
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${error.message}`);
  }
}

function section(title) {
  console.log(`\n## ${title}`);
}

/** Record every request and answer from a canned routing table. */
function recordingFetch(routes) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init = {}) => {
      const parsed = new URL(url);
      const key = `${init.method || 'GET'} ${parsed.pathname}`;
      calls.push({
        method: init.method || 'GET',
        pathname: parsed.pathname,
        search: parsed.searchParams,
        body: init.body ? JSON.parse(init.body) : null,
        headers: init.headers || {},
      });
      const handler = routes[key] ?? routes[`${init.method || 'GET'} *`];
      const payload = typeof handler === 'function' ? handler(parsed) : handler;
      // A route may answer `{ __status, error }` to exercise the 4xx path.
      const status = Number.isInteger(payload?.__status) ? payload.__status : 200;
      return {
        ok: status < 400,
        status,
        json: async () => payload ?? {},
      };
    },
  };
}

function projectRow(name, review = 0, blocked = 0) {
  return { name, status: 'active', taskCounts: { review, blocked, open: 0, 'in-progress': 0, done: 0, backlog: 0, archived: 0 } };
}

async function requestShapeTests() {
  const { createFlowBoardAdapter } = await import(ADAPTER_URL);

  section('serviceToken — resolved string vs unresolved SecretRef (T-508)');
  {
    const { readServiceToken } = await import(ADAPTER_URL);
    const ref = { source: 'file', provider: 'flowboard-secrets', id: '/flowboard/serviceToken' };

    await check('a host-resolved (or inline) string is used as the token', () => {
      assert.deepEqual(readServiceToken({ serviceToken: `  ${SERVICE_TOKEN}  ` }), { token: SERVICE_TOKEN, unresolved: false });
    });
    await check('no serviceToken is simply absent, not unresolved', () => {
      assert.deepEqual(readServiceToken({}), { token: '', unresolved: false });
      assert.deepEqual(readServiceToken(undefined), { token: '', unresolved: false });
    });
    await check('a SecretRef object the host did not resolve is flagged, never used', () => {
      assert.deepEqual(readServiceToken({ serviceToken: ref }), { token: '', unresolved: true });
    });
    await check('an unresolved SecretRef sends no Authorization header at all', async () => {
      const recorder = recordingFetch({ 'GET /api/projects': { ok: true, projects: [] } });
      const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1', serviceToken: ref }, { fetch: recorder.fetch });
      await adapter.listProjects(null);
      assert.equal(adapter.hasServiceToken(), false);
      assert.equal(adapter.serviceTokenUnresolved(), true);
      assert.equal(Object.prototype.hasOwnProperty.call(recorder.calls[0].headers, 'Authorization'), false);
      assert.equal(JSON.stringify(recorder.calls[0]).includes(ref.id), false);
    });
    await check('the resolved string reaches the Authorization header', async () => {
      const recorder = recordingFetch({ 'GET /api/projects': { ok: true, projects: [] } });
      const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1', serviceToken: SERVICE_TOKEN }, { fetch: recorder.fetch });
      await adapter.listProjects(null);
      assert.equal(adapter.serviceTokenUnresolved(), false);
      assert.equal(recorder.calls[0].headers.Authorization, `Bearer ${SERVICE_TOKEN}`);
    });
  }

  section('serviceToken — only to this machine or over https, and never on (T-541)');
  {
    const read = adapter => adapter.passthrough({ profileId: 'p' }, { method: 'GET', path: '/api/projects' });
    const sent = async (dashboardBaseUrl) => {
      const recorder = recordingFetch({ 'GET /api/projects': { ok: true, projects: [] } });
      const adapter = createFlowBoardAdapter({ dashboardBaseUrl, serviceToken: SERVICE_TOKEN }, { fetch: async (...args) => ({ ...await recorder.fetch(...args), text: async () => '{}' }) });
      await adapter.listProjects(null);
      await read(adapter);
      assert.equal(recorder.calls.length, 2, 'the dashboard is asked either way');
      return [...recorder.calls.map(({ headers }) => 'Authorization' in headers), adapter.serviceTokenWithheld()];
    };
    for (const url of ['http://127.0.0.1:18700', 'http://localhost:18700', 'http://[::1]:18700', 'http://127.0.0.2:18700', 'https://flowboard.example', 'https://192.0.2.7:8443/board']) {
      await check(`${url}: with the token`, async () => assert.deepEqual(await sent(url), [true, true, false]));
    }
    for (const url of ['http://192.0.2.7:18700', 'http://flowboard.example', 'http://localhost.example:18700', 'http://127.0.0.1.example:18700', 'http://[2001:db8::1]:18700']) {
      await check(`${url}: without it, and the plugin knows`, async () => assert.deepEqual(await sent(url), [false, false, true]));
    }

    const listen = handler => new Promise((resolve) => {
      const server = require('node:http').createServer(handler);
      server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) }));
    });
    const seen = [];
    const elsewhere = await listen((req, res) => { seen.push(req.headers); res.end('{"ok":true,"projects":[]}'); });
    // The same origin as well: fetch would keep the header there.
    const redirecting = await listen((req, res) => {
      if (req.url.startsWith('/next')) { seen.push(req.headers); return res.end('{"ok":true,"projects":[]}'); }
      res.writeHead(req.url.includes('files') ? 304 : 307, { Location: req.method === 'GET' ? `${elsewhere.url}/api/projects` : '/next' });
      return res.end();
    });
    await check('a redirect is not followed, and says what to do', async () => {
      const adapter = createFlowBoardAdapter({ dashboardBaseUrl: redirecting.url, serviceToken: SERVICE_TOKEN });
      await assert.rejects(adapter.listProjects(null), /redirects elsewhere\. Set dashboardBaseUrl/);
      const answer = await read(adapter);
      assert.deepEqual([answer.status, JSON.parse(answer.body).code], [502, 'GATEWAY_UPSTREAM_REDIRECT']);
      const written = await adapter.passthrough(null, { method: 'POST', path: '/api/projects', body: '{}' }, { allowWrite: true });
      assert.equal(written.status, 502);
      assert.deepEqual(seen, []);
    });
    await check('"not modified" is no redirect', async () => {
      const adapter = createFlowBoardAdapter({ dashboardBaseUrl: redirecting.url, serviceToken: SERVICE_TOKEN });
      assert.equal((await adapter.passthrough(null, { method: 'GET', path: '/api/projects/demo/files', ifNoneMatch: '"x"' })).status, 304);
    });
    await check('without a token a redirect is followed as before', async () => {
      await createFlowBoardAdapter({ dashboardBaseUrl: redirecting.url }).listProjects(null);
      assert.equal(seen.length, 1);
    });
    await elsewhere.close();
    await redirecting.close();
  }

  section('who started a subagent (T-577-2)');
  {
    const { createParentNotes, noteSubagentParents, RETRY_AFTER_MS } = await import(pathToFileURL(path.resolve(__dirname, '..', 'openclaw', 'subagent-parents.js')).href);
    const [CHILD, PARENT] = ['agent:a:subagent:made-up', 'agent:a:dashboard:made-up'];
    const event = { childSessionKey: CHILD, agentId: 'a' };
    const settled = () => new Promise((resolve) => setImmediate(resolve));

    await check('the hook reports both conversations to FlowBoard', async () => {
      const recorder = recordingFetch({ 'PUT /api/session-context': { ok: true } });
      const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1' }, { fetch: recorder.fetch });
      const hooks = {};
      assert.equal(noteSubagentParents({ on: (name, handler) => { hooks[name] = handler; } }, { adapter }), true);
      assert.equal(hooks.subagent_spawned(event, { requesterSessionKey: PARENT }), undefined, 'the start does not wait for it');
      await settled();
      assert.deepEqual(recorder.calls.map(({ body }) => body), [{ sessionKey: CHILD, parentSessionKey: PARENT }]);
    });
    await check('without both of them nothing is sent', async () => {
      const sent = [];
      const hook = createParentNotes({ adapter: { noteParent: async (...keys) => { sent.push(keys); } } });
      for (const [spawned, ctx] of [[event, {}], [event, undefined], [{}, { requesterSessionKey: PARENT }], [undefined, undefined], [event, { requesterSessionKey: CHILD }], [event, { requesterSessionKey: ' ' }]]) hook(spawned, ctx);
      await settled();
      assert.deepEqual(sent, []);
    });
    await check('a dashboard that does not answer is asked again a few times, one that refuses is not', async () => {
      for (const [code, waits] of [['flowboard_unavailable', [...RETRY_AFTER_MS]], ['flowboard_rejected', []]]) {
        const waited = [];
        let calls = 0;
        const hook = createParentNotes({
          adapter: { noteParent: async () => { calls += 1; throw Object.assign(new Error('no'), { code }); } },
          later: (fn, ms) => { waited.push(ms); fn(); },
        });
        hook(event, { requesterSessionKey: PARENT });
        for (let i = 0; i < 10; i += 1) await settled();
        assert.deepEqual([waited, calls], [waits, waits.length + 1], code);
      }
    });
    await check('a host without the hook goes on without it', () => {
      assert.equal(noteSubagentParents({}, {}), false);
      assert.equal(noteSubagentParents({ on: () => { throw new Error('unknown hook'); } }, {}), false);
    });
  }
}


/** A FlowBoard task row with everything the board projection must survive. */
function taskRow(overrides = {}) {
  return {
    id: 'T-001',
    title: 'Card',
    status: 'open',
    priority: 'high',
    workState: 'blocked',
    workStateDetails: {
      reason: 'waiting for the API key',
      waitingFor: 'ops',
      responsible: 'ops-oncall',
      checkAgainAt: '2026-09-21T10:00:00Z',
      // Server-owned bookkeeping the contract deliberately does not carry.
      setAt: '2026-09-20T10:00:00Z',
    },
    stuckIndicator: null,
    agent: 'codex',
    parentId: null,
    subtaskIds: ['T-001-1', 'T-001-2'],
    tags: ['backend', 'openclaw'],
    order: 2,
    enteredStatusAt: '2026-09-20T09:00:00Z',
    created: '2026-09-01',
    leaseUntil: '2026-09-20T12:00:00Z',
    specExists: true,
    specFile: 'specs/T-001.md',
    // Fields FlowBoard returns and a board has no business seeing.
    claimedAt: '2026-09-20T11:00:00Z',
    lastCheckpointAt: '2026-09-20T11:30:00Z',
    checkpointCount: 3,
    routedAgent: null,
    trashedAt: null,
    dependsOn: [],
    exceptionReview: null,
    structureReview: null,
    creationAudit: { principal: { actor: 'gateway:secret' } },
    ...overrides,
  };
}

const CARD_FIELDS = [
  'agent', 'created', 'enteredStatusAt', 'id', 'leaseUntil', 'order', 'parentId', 'priority',
  'specExists', 'status', 'stuckIndicator', 'subtaskCount', 'tags', 'title', 'workState',
  'workStateDetails',
];

async function boardShapeTests() {
  const {
    createFlowBoardAdapter, compareTasks, projectStuckIndicator, projectTask,
  } = await import(ADAPTER_URL);

  const adapterFor = (routes) => {
    const recorder = recordingFetch(routes);
    return {
      recorder,
      adapter: createFlowBoardAdapter(
        { dashboardBaseUrl: 'http://127.0.0.1:1', serviceToken: SERVICE_TOKEN },
        { fetch: recorder.fetch },
      ),
    };
  };

  section('tasks.list — the card projection');

  await check('a card carries exactly the contract fields, and nothing else FlowBoard returned', async () => {
    const { adapter } = adapterFor({ 'GET /api/projects/alpha/tasks': { ok: true, tasks: [taskRow()] } });
    const { tasks } = await adapter.listTasks(null, { project: 'alpha' });
    assert.deepEqual(Object.keys(tasks[0]).sort(), CARD_FIELDS);
    assert.equal(tasks[0].subtaskCount, 2, 'subtaskIds become a count, not a list');
    assert.equal(tasks[0].specExists, true);
    assert.equal(tasks[0].agent, 'codex');
    assert.equal(tasks[0].order, 2);
    assert.deepEqual(tasks[0].tags, ['backend', 'openclaw']);
  });

  await check('work-state details survive verbatim, minus the server-owned setAt', async () => {
    const { adapter } = adapterFor({ 'GET /api/projects/alpha/tasks': { ok: true, tasks: [taskRow()] } });
    const { tasks } = await adapter.listTasks(null, { project: 'alpha' });
    assert.deepEqual(tasks[0].workStateDetails, {
      reason: 'waiting for the API key',
      waitingFor: 'ops',
      responsible: 'ops-oncall',
      checkAgainAt: '2026-09-21T10:00:00Z',
    });
  });

  await check('the stuck indicator is reduced to the five fields a chip draws', () => {
    const projected = projectStuckIndicator({
      active: true,
      reason: 'stale',
      message: `no checkpoint for 42 min ${'x'.repeat(400)}`,
      since: '2026-09-20T08:00:00Z',
      detectedAt: '2026-09-20T09:00:00Z',
      updatedAt: '2026-09-20T09:05:00Z',
      owner: 'codex',
      ownerKind: 'agent',
      delivery: 'wake',
      wakeAgent: 'main',
      actions: [{ id: 'retry' }],
    });
    assert.deepEqual(Object.keys(projected).sort(), ['active', 'detectedAt', 'message', 'reason', 'since']);
    assert.equal(projected.message.length, 200);
  });

  await check('a cleared indicator is null, not an inactive object', () => {
    assert.equal(projectStuckIndicator({ active: false, reason: 'stale' }), null);
    assert.equal(projectStuckIndicator(null), null);
    assert.equal(projectTask({ id: 'T-1' }).stuckIndicator, null);
  });

  await check('tags are bounded in both directions', () => {
    const projected = projectTask({
      id: 'T-1',
      tags: [...Array.from({ length: 30 }, (_, index) => `tag-${index}`), 't'.repeat(80)],
    });
    assert.equal(projected.tags.length, 20);
    assert.ok(projected.tags.every((tag) => tag.length <= 40));
  });

  await check('an unknown work state or priority falls back instead of reaching the browser', () => {
    const projected = projectTask({ id: 'T-1', workState: 'vibing', priority: 'critical' });
    assert.equal(projected.workState, 'working');
    assert.equal(projected.priority, 'medium');
  });

  section('tasks.list — order, bounds and the archived rule');

  await check('cards sort by the manual rank first, unranked last, ids numeric-aware', () => {
    const sorted = [
      { id: 'T-10', order: null },
      { id: 'T-9', order: null },
      { id: 'T-3', order: 5 },
      { id: 'T-4', order: 1 },
    ].sort(compareTasks);
    assert.deepEqual(sorted.map((task) => task.id), ['T-4', 'T-3', 'T-9', 'T-10']);
  });

  await check('the limit cuts the board and says so', async () => {
    const rows = Array.from({ length: 5 }, (_, index) => taskRow({ id: `T-00${index}`, order: index }));
    const { adapter } = adapterFor({ 'GET /api/projects/alpha/tasks': { ok: true, tasks: rows } });
    const limited = await adapter.listTasks(null, { project: 'alpha', limit: 2 });
    assert.equal(limited.tasks.length, 2);
    assert.equal(limited.truncated, true);
    assert.deepEqual(limited.tasks.map((task) => task.id), ['T-000', 'T-001']);
    const whole = await adapter.listTasks(null, { project: 'alpha' });
    assert.equal(whole.truncated, false);
    assert.equal(whole.tasks.length, 5);
  });

  await check('a limit outside the contract is clamped, never trusted', async () => {
    const rows = Array.from({ length: 3 }, (_, index) => taskRow({ id: `T-00${index}`, order: index }));
    const { adapter } = adapterFor({ 'GET /api/projects/alpha/tasks': { ok: true, tasks: rows } });
    assert.equal((await adapter.listTasks(null, { project: 'alpha', limit: 0 })).tasks.length, 1);
    assert.equal((await adapter.listTasks(null, { project: 'alpha', limit: 10_000 })).tasks.length, 3);
  });

  await check('archived tasks are excluded by default and on request', async () => {
    const { adapter, recorder } = adapterFor({ 'GET /api/projects/alpha/tasks': { ok: true, tasks: [] } });
    await adapter.listTasks(null, { project: 'alpha' });
    assert.equal(recorder.calls[0].search.has('includeArchived'), false);
    assert.equal(recorder.calls[0].search.has('status'), false);

    await adapter.listTasks(null, { project: 'alpha', includeArchived: true });
    assert.equal(recorder.calls[1].search.get('includeArchived'), 'true');

    await adapter.listTasks(null, { project: 'alpha', status: 'review' });
    assert.equal(recorder.calls[2].search.get('status'), 'review');
    assert.equal(recorder.calls[2].search.has('includeArchived'), false);
  });

  await check('asking for the archived column includes archived tasks, or it would be empty by definition', async () => {
    const { adapter, recorder } = adapterFor({ 'GET /api/projects/alpha/tasks': { ok: true, tasks: [] } });
    await adapter.listTasks(null, { project: 'alpha', status: 'archived' });
    assert.equal(recorder.calls[0].search.get('status'), 'archived');
    assert.equal(recorder.calls[0].search.get('includeArchived'), 'true');
  });

  section('tasks.list — trash (T-499)');

  await check('a trashed task is not a card', async () => {
    const { adapter } = adapterFor({
      'GET /api/projects/alpha/tasks': {
        ok: true,
        tasks: [taskRow({ id: 'T-001' }), taskRow({ id: 'T-002', trashedAt: '2026-09-24T10:00:00Z' })],
      },
    });
    const { tasks } = await adapter.listTasks(null, { project: 'alpha' });
    assert.deepEqual(tasks.map((task) => task.id), ['T-001']);
  });

  section('what FlowBoard refuses keeps its message and code (T-499)');

  await check('a 404 without a code of its own is flowboard_not_found', async () => {
    const { adapter } = adapterFor({
      'GET /api/projects/alpha/tasks': { __status: 404, error: 'Project not found' },
      'GET /api/projects/beta/tasks': { __status: 404, error: 'Project beta not found', code: 'NOT_FOUND' },
      'GET /api/projects/gamma/tasks': { __status: 400, error: 'Invalid status' },
    });
    await assert.rejects(
      () => adapter.listTasks(null, { project: 'alpha' }),
      (error) => error.code === 'flowboard_not_found' && error.message === 'Project not found',
    );
    await assert.rejects(
      () => adapter.listTasks(null, { project: 'beta' }),
      (error) => error.code === 'NOT_FOUND',
      "FlowBoard's own code still wins",
    );
    await assert.rejects(
      () => adapter.listTasks(null, { project: 'gamma' }),
      (error) => error.code === 'flowboard_rejected',
    );
  });
}

async function changePollTests() {
  const { createChangePoller, createFocusRegistry, digestDiff, taskDigest, MAX_CHANGED_IDS, MAX_WATCHED_PROJECTS } =
    await import(POLL_URL);

  section('ui.focus — the per-connection registry');

  await check('focus is per connection, and null clears it', () => {
    const registry = createFocusRegistry();
    registry.remember('conn-a', 'alpha');
    registry.remember('conn-b', 'beta');
    assert.deepEqual(registry.projects(), ['beta', 'alpha']);
    registry.remember('conn-b', null);
    assert.deepEqual(registry.projects(), ['alpha']);
    registry.forget('conn-a');
    assert.deepEqual(registry.projects(), []);
  });

  await check('re-focusing moves a connection to the front — most recent wins', () => {
    const registry = createFocusRegistry();
    for (const [conn, project] of [['a', 'p1'], ['b', 'p2'], ['c', 'p3']]) registry.remember(conn, project);
    registry.remember('a', 'p4');
    assert.deepEqual(registry.projects(), ['p4', 'p3', 'p2']);
  });

  await check('two connections on one board are watched once', () => {
    const registry = createFocusRegistry();
    registry.remember('a', 'alpha');
    registry.remember('b', 'alpha');
    assert.deepEqual(registry.projects(), ['alpha']);
  });

  await check('the watch list is capped even when more boards are open', () => {
    const registry = createFocusRegistry();
    for (let index = 0; index < MAX_WATCHED_PROJECTS + 5; index += 1) registry.remember(`c${index}`, `p${index}`);
    assert.equal(registry.projects().length, MAX_WATCHED_PROJECTS);
    assert.equal(registry.projects()[0], `p${MAX_WATCHED_PROJECTS + 4}`, 'the most recently focused board is first');
  });

  await check('the registry itself is bounded, oldest connection first', () => {
    const registry = createFocusRegistry();
    for (let index = 0; index < 100; index += 1) registry.remember(`c${index}`, 'alpha');
    assert.equal(registry.size, 64);
  });

  await check('a call without a connection changes nothing', () => {
    const registry = createFocusRegistry();
    assert.equal(registry.remember(null, 'alpha'), false);
    assert.deepEqual(registry.projects(), []);
  });

  await check('focus notifies once per real change, so a wake is not a busy loop', () => {
    let wakes = 0;
    const registry = createFocusRegistry(() => { wakes += 1; });
    registry.remember('a', 'alpha');
    registry.remember('a', 'alpha');
    registry.remember('a', 'beta');
    assert.equal(wakes, 2);
  });

  section('the board digest');

  const card = (overrides) => ({
    id: 'T-1', status: 'open', workState: 'working', workStateDetails: { reason: null },
    agent: null, enteredStatusAt: '2026-09-20T09:00:00Z', title: 'Card', order: 1, priority: 'medium',
    tags: ['a'], ...overrides,
  });

  await check('the digest moves on the ten fields a card is drawn from', () => {
    const base = taskDigest([card({})]);
    const moved = [
      card({ status: 'review' }),
      card({ workState: 'blocked' }),
      card({ workStateDetails: { reason: 'waiting for ops' } }),
      card({ agent: 'codex' }),
      card({ enteredStatusAt: '2026-09-20T10:00:00Z' }),
      card({ title: 'Renamed' }),
      card({ order: 2 }),
      // T-499: the native panel edits these, so an edit elsewhere must show.
      card({ priority: 'high' }),
      card({ tags: ['x'] }),
      card({ tags: ['a', 'b'] }),
    ];
    for (const next of moved) {
      assert.equal(digestDiff(base, taskDigest([next])).changed, true, JSON.stringify(next));
    }
  });

  await check('and stays still for the fields it deliberately ignores', () => {
    const base = taskDigest([card({})]);
    // The stuck indicator is re-stamped on every evaluation and the lease
    // expires on a clock; digesting either would wake every page on a timer.
    const noise = taskDigest([
      card({ leaseUntil: '2026-09-20T12:00:00Z', stuckIndicator: { active: true, updatedAt: 'now' } }),
    ]);
    assert.equal(digestDiff(base, noise).changed, false);
  });

  await check('added, removed and changed tasks are one sorted list of ids', () => {
    const before = taskDigest([card({ id: 'T-1' }), card({ id: 'T-2' }), card({ id: 'T-10' })]);
    const after = taskDigest([card({ id: 'T-1', status: 'done' }), card({ id: 'T-10' }), card({ id: 'T-3' })]);
    assert.deepEqual(digestDiff(before, after), { changed: true, ids: ['T-1', 'T-2', 'T-3'] });
  });

  await check('an unchanged board produces no ids and no event', () => {
    const digest = taskDigest([card({})]);
    assert.deepEqual(digestDiff(digest, taskDigest([card({})])), { changed: false, ids: [] });
  });

  await check('a diff too large to name says "refetch" instead of a truncated list', () => {
    const many = (status) =>
      taskDigest(Array.from({ length: MAX_CHANGED_IDS + 1 }, (_, index) => card({ id: `T-${index}`, status })));
    assert.deepEqual(digestDiff(many('open'), many('review')), { changed: true, ids: null });
  });

  section('the change poll');

  /** Minimal adapter + event sink; the poller only ever uses these two. */
  function pollHarness({ tasksByProject = {}, projects = [] } = {}) {
    const emitted = [];
    const calls = [];
    const state = { tasksByProject, projects };
    const adapter = {
      listProjects: async () => {
        calls.push('projects');
        return state.projects;
      },
      listTasks: async (_principal, { project }) => {
        calls.push(`tasks:${project}`);
        const rows = state.tasksByProject[project];
        if (!rows) throw new Error(`Unknown project: ${project}`);
        return { tasks: rows, truncated: false };
      },
    };
    return { adapter, calls, emitted, state, events: { emit: (name, payload) => emitted.push({ name, payload }) } };
  }

  await check('nobody connected means no request at all', async () => {
    const harness = pollHarness({ tasksByProject: { alpha: [card({})] } });
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => false,
      watchedProjects: () => ['alpha'],
    });
    poller.start();
    await poller.tick();
    await poller.tick();
    poller.stop();
    assert.deepEqual(harness.calls, []);
    assert.deepEqual(harness.emitted, []);
  });

  await check('a connected client with no focus reads the project list only', async () => {
    const harness = pollHarness({ projects: [{ name: 'alpha', status: 'active', counts: { review: 0, blocked: 0 } }] });
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => true,
      watchedProjects: () => [],
    });
    poller.start();
    await poller.tick();
    poller.stop();
    assert.deepEqual(harness.calls, ['projects']);
  });

  await check('the first look at a board is a baseline, not an event', async () => {
    const harness = pollHarness({ tasksByProject: { alpha: [card({})] } });
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => true,
      watchedProjects: () => ['alpha'],
      projectsIntervalMs: 10 ** 9,
    });
    poller.start();
    await poller.tick();
    assert.deepEqual(harness.emitted, []);
    await poller.tick();
    assert.deepEqual(harness.emitted, []);
    poller.stop();
  });

  await check('a moved card is announced with its id', async () => {
    const harness = pollHarness({ tasksByProject: { alpha: [card({ id: 'T-1' }), card({ id: 'T-2' })] } });
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => true,
      watchedProjects: () => ['alpha'],
      projectsIntervalMs: 10 ** 9,
    });
    poller.start();
    await poller.tick();
    harness.state.tasksByProject.alpha = [card({ id: 'T-1', status: 'review' }), card({ id: 'T-2' })];
    await poller.tick();
    poller.stop();
    assert.deepEqual(harness.emitted, [{ name: 'tasks-changed', payload: { project: 'alpha', ids: ['T-1'] } }]);
  });

  await check('moving the focus drops the old baseline and starts a fresh one', async () => {
    const harness = pollHarness({
      tasksByProject: { alpha: [card({ id: 'T-1' })], beta: [card({ id: 'T-9' })] },
    });
    let watched = ['alpha'];
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => true,
      watchedProjects: () => watched,
      projectsIntervalMs: 10 ** 9,
    });
    poller.start();
    await poller.tick();
    watched = ['beta'];
    await poller.tick();
    // Back to alpha, which changed while nobody was watching it: the poll must
    // not replay that as a change, it re-baselines instead.
    harness.state.tasksByProject.alpha = [card({ id: 'T-1', status: 'done' })];
    watched = ['alpha'];
    await poller.tick();
    poller.stop();
    assert.deepEqual(harness.emitted, []);
    // 'projects' is the very first tick's project-lane read; after that the
    // long projectsIntervalMs keeps the lane quiet, so only boards are read.
    assert.deepEqual(harness.calls, ['projects', 'tasks:alpha', 'tasks:beta', 'tasks:alpha']);
  });

  await check('one unreadable board does not stop the others', async () => {
    const harness = pollHarness({ tasksByProject: { beta: [card({ id: 'T-9' })] } });
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => true,
      watchedProjects: () => ['gone', 'beta'],
      projectsIntervalMs: 10 ** 9,
      logger: { debug: () => {} },
    });
    poller.start();
    await poller.tick();
    harness.state.tasksByProject.beta = [card({ id: 'T-9', title: 'Renamed' })];
    await poller.tick();
    poller.stop();
    assert.deepEqual(harness.emitted, [{ name: 'tasks-changed', payload: { project: 'beta', ids: ['T-9'] } }]);
  });

  await check('a board that stays unreadable is reported once, not once per tick', async () => {
    const harness = pollHarness({ tasksByProject: { beta: [card({ id: 'T-9' })] } });
    const debug = [];
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => true,
      // 'gone' always throws; 'beta' always works, so every tick has a
      // healthy half that must not reset the outage counter.
      watchedProjects: () => ['gone', 'beta'],
      projectsIntervalMs: 10 ** 9,
      logger: { debug: (line) => debug.push(line) },
    });
    poller.start();
    await poller.tick();
    await poller.tick();
    await poller.tick();
    poller.stop();
    assert.equal(debug.filter((line) => line.includes('change poll paused')).length, 1, debug.join('\n'));
  });

  await check('a client going away forgets every baseline', async () => {
    const harness = pollHarness({ tasksByProject: { alpha: [card({ id: 'T-1' })] } });
    let connected = true;
    const poller = createChangePoller({
      adapter: harness.adapter,
      events: harness.events,
      hasClients: () => connected,
      watchedProjects: () => ['alpha'],
      projectsIntervalMs: 10 ** 9,
    });
    poller.start();
    await poller.tick();
    connected = false;
    await poller.tick();
    harness.state.tasksByProject.alpha = [card({ id: 'T-1', status: 'done' })];
    connected = true;
    await poller.tick();
    poller.stop();
    assert.deepEqual(harness.emitted, [], 'a reconnecting page fetches for itself instead of replaying a diff');
  });
}

async function httpTests() {
  const { createFlowBoardAdapter } = await import(ADAPTER_URL);

  await withIsolatedDashboard(async ({ base, api }) => {
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base, serviceToken: SERVICE_TOKEN }, { fetch: onlyFetch(base) });

    await api('POST', '/projects', { name: PROJECT, displayName: 'Rail fixture', description: 'T-487-8 fixture.' });
    await api('POST', '/projects', { name: OTHER_PROJECT, displayName: 'Quiet', description: 'No attention needed.' });
    const review = await api('POST', `/projects/${PROJECT}/tasks`, { title: 'Approve this result', priority: 'high' });
    const blocked = await api('POST', `/projects/${PROJECT}/tasks`, { title: 'Cannot continue', priority: 'medium' });
    const calm = await api('POST', `/projects/${OTHER_PROJECT}/tasks`, { title: 'Ordinary work', priority: 'low' });
    const reviewId = review.body?.task?.id;
    const blockedId = blocked.body?.task?.id;
    await api('PUT', `/projects/${PROJECT}/tasks/${reviewId}`, { status: 'review' });
    await api('PUT', `/projects/${PROJECT}/tasks/${blockedId}`, {
      workState: 'blocked',
      workStateDetails: { reason: 'waiting for the API key' },
    });

    section('HTTP — projects.list');
    const projects = await adapter.listProjects(null);
    await check('every project carries the counts the rail badges', () => {
      const fixture = projects.find((project) => project.name === PROJECT);
      assert.ok(fixture, 'fixture project listed');
      assert.equal(fixture.counts.review, 1);
      assert.equal(fixture.counts.blocked, 1);
      assert.equal(projects.find((project) => project.name === OTHER_PROJECT).counts.review, 0);
    });

    // ---------------------------------------------------------------------
    // T-498 — the board half, against the real server
    // ---------------------------------------------------------------------
    const BOARD_PROJECT = 'board-fixture';
    const OPERATOR = { profileId: 'p-17', displayName: 'Ada Lovelace', scopes: ['operator.write'] };

    await api('POST', '/projects', { name: BOARD_PROJECT, displayName: 'Board', description: 'T-498 fixture.' });
    const created = {};
    for (const [key, title] of [
      ['first', 'First card'],
      ['second', 'Second card'],
      ['approved', 'Ready for sign-off'],
      ['rejected', 'Needs changes'],
      ['gone', 'Old work'],
    ]) {
      const response = await api('POST', `/projects/${BOARD_PROJECT}/tasks`, { title, priority: 'medium' });
      created[key] = response.body?.task?.id;
    }
    // A manual rank on the second card only: unranked cards must sort after it.
    await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${created.second}`, { order: 1, tags: ['backend'] });
    for (const id of [created.approved, created.rejected]) {
      await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${id}`, { status: 'review' });
    }
    await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${created.gone}`, { status: 'archived' });

    section('HTTP — tasks.list');

    await check('the board is the live project, archived work excluded, ranked first', async () => {
      const board = await adapter.listTasks(OPERATOR, { project: BOARD_PROJECT });
      assert.equal(board.truncated, false);
      assert.equal(board.tasks.some((task) => task.id === created.gone), false, 'archived work is off the board');
      assert.equal(board.tasks[0].id, created.second, 'the manually ranked card leads');
      assert.deepEqual(board.tasks[0].tags, ['backend']);
      assert.equal(board.tasks[0].order, 1);
      assert.equal(board.tasks.length, 4);
    });

    await check('every card comes back in the contract shape FlowBoard filled in', async () => {
      const board = await adapter.listTasks(OPERATOR, { project: BOARD_PROJECT });
      const card = board.tasks.find((task) => task.id === created.first);
      assert.deepEqual(Object.keys(card).sort(), CARD_FIELDS);
      assert.equal(card.workState, 'working');
      assert.deepEqual(card.workStateDetails, { reason: null, waitingFor: null, responsible: null, checkAgainAt: null });
      assert.equal(card.stuckIndicator, null);
      assert.equal(card.specExists, false);
      assert.equal(card.subtaskCount, 0);
      assert.ok(card.enteredStatusAt, 'FlowBoard stamps when a task entered its status');
    });

    await check('a status filter narrows the board, and archived is reachable on purpose', async () => {
      const review = await adapter.listTasks(OPERATOR, { project: BOARD_PROJECT, status: 'review' });
      assert.deepEqual(review.tasks.map((task) => task.id).sort(), [created.approved, created.rejected].sort());
      const archived = await adapter.listTasks(OPERATOR, { project: BOARD_PROJECT, status: 'archived' });
      assert.deepEqual(archived.tasks.map((task) => task.id), [created.gone]);
    });

    await check('the limit reports a cut board instead of pretending it is complete', async () => {
      const limited = await adapter.listTasks(OPERATOR, { project: BOARD_PROJECT, limit: 2 });
      assert.equal(limited.tasks.length, 2);
      assert.equal(limited.truncated, true);
    });

    section('HTTP — the change poll against the real dashboard');

    await check('the poll makes no request while nobody is connected, and names what moved when they are', async () => {
      const { createChangePoller } = await import(POLL_URL);
      const requests = [];
      const countingAdapter = createFlowBoardAdapter(
        { dashboardBaseUrl: base, serviceToken: SERVICE_TOKEN },
        {
          fetch: (url, init) => {
            requests.push(new URL(url).pathname);
            return onlyFetch(base)(url, init);
          },
        },
      );
      const emitted = [];
      let connected = false;
      const poller = createChangePoller({
        adapter: countingAdapter,
        events: { emit: (name, payload) => emitted.push({ name, payload }) },
        hasClients: () => connected,
        watchedProjects: () => [BOARD_PROJECT],
        projectsIntervalMs: 10 ** 9,
      });
      poller.start();
      await poller.tick();
      await poller.tick();
      assert.deepEqual(requests, [], 'an idle Gateway must not touch FlowBoard at all');

      connected = true;
      await poller.tick();
      const baselineRequests = requests.length;
      assert.ok(baselineRequests > 0, 'a connected client establishes a baseline');
      assert.deepEqual(emitted, [], 'the baseline is not a change');

      // The first connected tick also runs the project lane once; everything
      // after it is the board lane alone.
      assert.deepEqual(requests, ['/api/projects', `/api/projects/${BOARD_PROJECT}/tasks`]);

      await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${created.second}`, { status: 'in-progress' });
      await poller.tick();
      poller.stop();
      assert.deepEqual(emitted, [{ name: 'tasks-changed', payload: { project: BOARD_PROJECT, ids: [created.second] } }]);
      assert.deepEqual(
        requests.slice(baselineRequests),
        [`/api/projects/${BOARD_PROJECT}/tasks`],
        'one board read per tick — the poll must not fan out per task',
      );
    });

    await check('the poll names a task that was trashed or re-prioritised elsewhere (T-499)', async () => {
      const { createChangePoller } = await import(POLL_URL);
      const emitted = [];
      const poller = createChangePoller({
        adapter,
        events: { emit: (name, payload) => emitted.push({ name, payload }) },
        hasClients: () => true,
        watchedProjects: () => [BOARD_PROJECT],
        projectsIntervalMs: 10 ** 9,
      });
      poller.start();
      await poller.tick();
      await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${created.rejected}`, { trashedAt: new Date().toISOString() });
      await poller.tick();
      await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${created.second}`, { priority: 'low' });
      await poller.tick();
      poller.stop();
      await api('PUT', `/projects/${BOARD_PROJECT}/tasks/${created.rejected}`, { trashedAt: null });
      assert.deepEqual(emitted, [
        { name: 'tasks-changed', payload: { project: BOARD_PROJECT, ids: [created.rejected] } },
        { name: 'tasks-changed', payload: { project: BOARD_PROJECT, ids: [created.second] } },
      ]);
    });
  }, { prefix: 'flowboard-feature-adapter-', env: { FLOWBOARD_SERVICE_TOKEN: SERVICE_TOKEN } });
}

async function main() {
  await requestShapeTests();
  await boardShapeTests();
  await changePollTests();
  await httpTests();
  console.log(`\n${failed ? '❌' : '✅'} feature adapter: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
