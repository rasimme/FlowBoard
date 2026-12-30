'use strict';

/**
 * T-515-1 — the Gateway API passthrough for the native React dashboard.
 *
 * Raw Gateway methods are not schema-checked by the host, so the allow-list in
 * `openclaw/api-passthrough.js` is the only gate between an operator
 * connection and the dashboard's REST API. Pinned here:
 *
 *   1. Every documented endpoint is either forwarded or explicitly excluded —
 *      a new endpoint cannot become reachable (or silently unreachable) by
 *      accident.
 *   2. The read lane can only GET; path tricks never reach the dashboard.
 *   3. The adapter adds the principal and the service credential itself and
 *      returns status, body and the few headers the client reads.
 *   4. The browser transport turns a fetch call into one Gateway call and the
 *      answer back into a Response, so the client's own handling is unchanged.
 *
 * Run: node test-api-passthrough.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { onlyFetch } = require('./test-support/only-fetch.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const url = (...parts) => pathToFileURL(path.join(REPO_ROOT, ...parts)).href;
const SERVICE_TOKEN = crypto.randomBytes(32).toString('hex');

/** Documented endpoints the native page must not reach. Keep reasons current. */
const EXCLUDED = new Map([
  ['POST /api/update/run', 'self-update restarts the dashboard'],
  ['POST /api/auth', 'dashboard sign-in; the Gateway connection is the identity'],
  ['POST /api/hooks/task-complete', 'webhook for agents'],
  ['DELETE /api/agents/:id', 'not used by the dashboard client'],
  ['POST /api/projects/import/:importId/cleanup', 'operator recovery for failed imports'],
  ['GET /api/health/integrity', 'operator diagnostics'],
  ['GET /api/tasks/notifiable-stuck', 'notifier endpoint'],
  ['GET /api/projects/:name/bootstrap', 'agent context'],
  ['GET /api/projects/:name/rules', 'agent context'],
  ['GET /api/projects/:name/rules/:section', 'agent context'],
  ['GET /api/projects/:name/tasks/:id/handoff', 'agent context'],
  ['POST /api/projects/:name/sessions', 'agent session log'],
  ['POST /api/projects/:name/design/:topicId/check', 'agents compare the result with a topic; the dashboard only shows the outcome'],
  ['POST /api/projects/:name/design/:topicId/prototypes', 'agents upload prototypes; the dashboard only shows them'],
  ['POST /api/projects/:name/tasks/:id/deviation/screenshots', 'agents add screenshots of what they built; the dashboard only shows them'],
  ['PUT /api/projects/:name/specs/:taskId', 'agent spec update; the dashboard editor writes through the file API'],
  ['POST /api/projects/:name/heal', 'operator repair'],
  ['PUT /api/projects/:name/governance/mode', 'not used by the dashboard client'],
  ['DELETE /api/projects/:name/canvas/notes/batch', 'not used by the dashboard client'],
  ['POST /api/workflows/start', 'agent workflow'],
  ['POST /api/workflows/handoff', 'agent workflow'],
  ['POST /api/workflows/delegate', 'agent workflow'],
]);

let passed = 0;
let failed = 0;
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

function samplePath(template) {
  return template
    .replace('{*filePath}', 'context/NOTES.md')
    .replace(/:[A-Za-z]+/g, 'x1');
}

async function allowListTests() {
  const p = await import(url('openclaw', 'api-passthrough.js'));
  const verdict = (request, allowWrite) => p.checkApiRequest(request, { allowWrite });
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs', 'reference', 'api-manifest.json'), 'utf8'));

  section('allow-list covers the documented API');
  await check('every documented endpoint is forwarded or explicitly excluded', () => {
    const wrong = [];
    for (const { method, path: template } of manifest.endpoints) {
      const key = `${method} ${template}`;
      const request = method === 'GET' ? { path: samplePath(template) } : { method, path: samplePath(template) };
      const allowed = verdict(request, method !== 'GET').ok;
      if (allowed === EXCLUDED.has(key)) wrong.push(`${key} (${allowed ? 'forwarded but excluded' : 'neither forwarded nor excluded'})`);
    }
    assert.deepEqual(wrong, []);
  });
  await check('the exclusion list names only documented endpoints', () => {
    const known = new Set(manifest.endpoints.map((e) => `${e.method} ${e.path}`));
    assert.deepEqual([...EXCLUDED.keys()].filter((key) => !known.has(key)), []);
  });

  section('lanes and path hygiene');
  await check('the read lane ignores a caller-supplied method', () => {
    const result = verdict({ method: 'DELETE', path: '/api/projects/demo/tasks' }, false);
    assert.equal(result.ok, true);
    assert.equal(result.method, 'GET');
  });
  await check('the read lane refuses a body', () => {
    assert.equal(verdict({ path: '/api/projects', body: '{}' }, false).code, 'GATEWAY_BODY_INVALID');
  });
  await check('the write lane refuses GET and unknown methods', () => {
    for (const method of ['GET', 'PATCH', 'HEAD', 'OPTIONS', '', undefined]) {
      assert.equal(verdict({ method, path: '/api/projects' }, true).code, 'GATEWAY_METHOD_NOT_ALLOWED', String(method));
    }
  });
  await check('non-canonical and foreign paths are refused before matching', () => {
    const bad = [
      '/api/projects/demo/../../update/run', '/api/projects/demo/./tasks', '//evil.example/api/projects',
      'http://evil.example/api/projects', '/api/projects/demo%2f..%2fx', '/api/projects/demo%2e%2e/tasks',
      '/api/projects\\demo', '/api/projects#x', '/api/projects\n', '/projects', '', null, 42,
      `/api/projects?${'a'.repeat(p.MAX_PATH_LENGTH)}`,
    ];
    for (const candidate of bad) {
      assert.equal(verdict({ path: candidate }, false).code, 'GATEWAY_PATH_INVALID', JSON.stringify(candidate));
    }
  });
  await check('design topics can be read, created and changed, nothing else (T-543-2, T-543-3)', () => {
    const [all, one] = ['/api/projects/demo/design', '/api/projects/demo/design/D-002'];
    for (const request of [all, one, `${one}?version=1`, `${one}/changes?from=1&to=2`]) {
      assert.equal(verdict({ path: request }, false).ok, true, request);
    }
    for (const request of [`${one}/anything`, `${one}/changes/1`, `${all}/`]) {
      assert.equal(verdict({ path: request }, false).code, 'GATEWAY_PATH_NOT_ALLOWED', request);
    }
    const written = [];
    for (const method of ['POST', 'PUT', 'DELETE']) {
      for (const request of [all, one, `${one}/changes`]) if (verdict({ method, path: request }, true).ok) written.push(`${method} ${request}`);
    }
    assert.deepEqual(written, [`POST ${all}`, `PUT ${one}`]);
  });
  await check('topic prototypes can only be read (T-543-24)', () => {
    const prototypes = '/api/projects/demo/design/D-002/prototypes';
    assert.equal(verdict({ path: `${prototypes}?path=assets%2FD-002%2Flist.html` }, false).ok, true);
    for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(verdict({ method, path: prototypes, body: '{}' }, true).code, 'GATEWAY_PATH_NOT_ALLOWED', method);
    assert.equal(verdict({ path: `${prototypes}/list.html` }, false).code, 'GATEWAY_PATH_NOT_ALLOWED');
  });
  await check('topic images can be read and uploaded, nothing else (T-543-6)', () => {
    const assets = '/api/projects/demo/design/D-002/assets';
    assert.equal(verdict({ path: `${assets}?path=assets%2FD-002%2Flist.png` }, false).ok, true);
    assert.equal(verdict({ method: 'POST', path: assets, body: '{}' }, true).ok, true);
    for (const method of ['PUT', 'DELETE']) assert.equal(verdict({ method, path: assets }, true).code, 'GATEWAY_PATH_NOT_ALLOWED', method);
    assert.equal(verdict({ path: `${assets}/list.png` }, false).code, 'GATEWAY_PATH_NOT_ALLOWED');
    // The largest image, as base64 in its JSON envelope, fits both ways.
    const largest = Math.ceil(5 * 1024 * 1024 / 3) * 4 + 1024;
    assert.ok(largest < p.MAX_REQUEST_BODY && largest < p.MAX_RESPONSE_BODY);
  });
  await check('what waits on a topic can be settled, and answers cannot be read or changed (T-543-17)', () => {
    const answers = '/api/projects/demo/design/D-002/answers';
    assert.equal(verdict({ method: 'POST', path: answers, body: '{"kind":"confirm"}' }, true).ok, true);
    for (const method of ['PUT', 'DELETE']) assert.equal(verdict({ method, path: answers }, true).code, 'GATEWAY_PATH_NOT_ALLOWED', method);
    assert.equal(verdict({ path: answers }, false).code, 'GATEWAY_PATH_NOT_ALLOWED');
    assert.equal(verdict({ method: 'POST', path: `${answers}/1` }, true).code, 'GATEWAY_PATH_NOT_ALLOWED');
  });
  await check('what a conversation is about can be read and noted from beside a chat (T-577-2)', () => {
    assert.equal(verdict({ path: '/api/session-tasks?agentId=a&sessionKey=agent%3Aa%3Aone' }, false).ok, true);
    assert.equal(verdict({ method: 'PUT', path: '/api/session-context', body: '{}' }, true).ok, true);
    for (const [method, path] of [['PUT', '/api/session-context/x'], ['DELETE', '/api/session-context'], ['PUT', '/api/session-tasks']]) assert.equal(verdict({ method, path }, true).code, 'GATEWAY_PATH_NOT_ALLOWED', `${method} ${path}`);
  });
  await check('a topic can be approved, and that taken back (T-576)', () => {
    // Comparing is for agents, which come another way.
    for (const path of ['approval', 'approval/withdraw']) assert.equal(verdict({ method: 'POST', path: `/api/projects/demo/design/D-002/${path}`, body: '{}' }, true).ok, true, path);
    for (const [method, path] of [['POST', 'check'], ['POST', 'approval/x'], ['DELETE', 'approval'], ['PUT', 'approval'], ['GET', 'approval']]) {
      assert.equal(verdict({ method, path: `/api/projects/demo/design/D-002/${path}` }, method !== 'GET').code, 'GATEWAY_PATH_NOT_ALLOWED', `${method} ${path}`);
    }
  });
  await check('tasks can be planned from a topic, step by step, and nothing beside that (T-543-15)', () => {
    const [plans, plan] = ['/api/projects/demo/design/D-002/plans', '/api/projects/demo/design/D-002/plans/0a1b2c3d-1111-4222-8333-444455556666'];
    const allowed = [];
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      for (const path of [plans, plan, `${plan}/revise`, `${plan}/confirm`, `${plan}/anything`, `${plan}/confirm/1`]) {
        if (verdict({ method, path }, method !== 'GET').ok) allowed.push(`${method} ${path.slice(plans.length)}`);
      }
    }
    assert.deepEqual(allowed, ['GET /0a1b2c3d-1111-4222-8333-444455556666', 'POST ', 'POST /0a1b2c3d-1111-4222-8333-444455556666/revise', 'POST /0a1b2c3d-1111-4222-8333-444455556666/confirm', 'DELETE /0a1b2c3d-1111-4222-8333-444455556666']);
  });
  await check('a new topic and the text about one need nothing else (T-543-14)', () => {
    const project = '/api/projects/demo/design';
    assert.equal(verdict({ method: 'POST', path: project, body: '{"title":"Loans","goal":"G"}' }, true).ok, true);
    for (const path of [project, `${project}/D-002`]) assert.equal(verdict({ path }, false).ok, true, path);
    // Conversations belong to the host and never go through FlowBoard.
    for (const path of ['/api/chat', '/api/sessions', `${project}/D-002/discuss`]) {
      assert.equal(verdict({ method: 'POST', path }, true).code, 'GATEWAY_PATH_NOT_ALLOWED', path);
    }
  });
  await check('everything the design area asks for is let through (T-543-10)', () => {
    const project = '/api/projects/demo';
    for (const request of [`${project}/design`, `${project}/design/D-002`, `${project}/design/D-002?version=3`,
      `${project}/design/D-002/assets?path=assets%2FD-002%2Flist.png`, `${project}/canvas`, `${project}/files/design/D-002-loans.md`]) {
      assert.equal(verdict({ path: request }, false).ok, true, request);
    }
    const save = { method: 'PUT', path: `${project}/files/design/D-002-loans.md`, body: '{"content":"x","expectedVersion":"1:1"}', contentType: 'application/json' };
    assert.equal(verdict(save, true).ok, true);
  });
  await check('search, links and changes of topics need nothing else (T-543-11)', () => {
    for (const request of ['/api/search?q=r%C3%BCckmeldung&limit=15', '/api/dashboard/snapshot/v1?project=demo&agentId=x', '/api/projects/demo/design/D-002?version=1']) {
      assert.equal(verdict({ path: request }, false).ok, true, request);
    }
    assert.ok(p.FORWARDED_RESPONSE_HEADERS.includes('etag'));
  });
  await check('the topic of a task, its choice and what changed need nothing else (T-543-13)', () => {
    const project = '/api/projects/demo';
    for (const request of [`${project}/design`, `${project}/design/D-002`, `${project}/design/D-002/changes?from=1&to=2`,
      `${project}/design/D-002/assets?path=assets%2FD-002%2Flist.png`, `${project}/tasks?includeArchived=true`]) {
      assert.equal(verdict({ path: request }, false).ok, true, request);
    }
    for (const body of ['{"design":{"topic":"D-002"}}', '{"design":null}']) {
      assert.equal(verdict({ method: 'PUT', path: `${project}/tasks/T-001`, body, contentType: 'application/json' }, true).ok, true);
    }
    for (const method of ['POST', 'PUT', 'DELETE']) {
      assert.equal(verdict({ method, path: `${project}/design/D-002/changes` }, true).code, 'GATEWAY_PATH_NOT_ALLOWED', method);
    }
  });
  await check('excluded routes stay excluded in any letter case (T-540)', () => {
    // Express 5 routes case-insensitively; the allow-list must not be easier to pass.
    for (const variant of ['batch', 'BATCH', 'Batch', 'bAtCh']) {
      assert.equal(verdict({ method: 'DELETE', path: `/api/projects/demo/canvas/notes/${variant}` }, true).code,
        'GATEWAY_PATH_NOT_ALLOWED', variant);
    }
    assert.equal(verdict({ method: 'DELETE', path: '/api/projects/demo/canvas/notes/N-001' }, true).ok, true);
  });
  await check('the query string is kept and never matched against', () => {
    const result = verdict({ path: '/api/projects/demo/tasks?includeArchived=true&x=/api/update/run' }, false);
    assert.equal(result.path, '/api/projects/demo/tasks?includeArchived=true&x=/api/update/run');
    assert.equal(verdict({ method: 'POST', path: '/api/search?x=/api/projects' }, true).code, 'GATEWAY_PATH_NOT_ALLOWED');
  });
  await check('body and content type are bounded', () => {
    const base = { method: 'POST', path: '/api/projects/demo/tasks' };
    assert.equal(verdict({ ...base, body: { title: 'x' } }, true).code, 'GATEWAY_BODY_INVALID');
    assert.equal(verdict({ ...base, body: 'x'.repeat(p.MAX_REQUEST_BODY + 1) }, true).code, 'GATEWAY_BODY_TOO_LARGE');
    assert.equal(verdict({ ...base, body: '{}', contentType: 'text/html' }, true).code, 'GATEWAY_CONTENT_TYPE_NOT_ALLOWED');
    assert.equal(verdict({ ...base, body: '{}', contentType: 'application/vnd.flowboard.project+json' }, true).ok, true);
  });
}

function stubFetch(answer = {}) {
  const calls = [];
  return {
    calls,
    fetch: async (target, init = {}) => {
      calls.push({ url: String(target), ...init });
      const headers = new Headers(answer.headers || { 'content-type': 'application/json', etag: '"abc"', 'set-cookie': 'sid=1', 'x-internal': 'no' });
      return { status: answer.status ?? 200, headers, text: async () => answer.body ?? '{"ok":true}' };
    },
  };
}

async function adapterTests() {
  const { createFlowBoardAdapter } = await import(url('openclaw', 'adapter.js'));
  const principal = { profileId: 'p-1', displayName: 'Op', scopes: ['operator.read', 'operator.write'], agentId: null, sessionKey: null };

  section('adapter passthrough');
  await check('adds the service credential and the principal; forwards only known response headers', async () => {
    const stub = stubFetch();
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1', serviceToken: SERVICE_TOKEN }, { fetch: stub.fetch });
    const result = await adapter.passthrough(principal, { path: '/api/projects?x=1', ifNoneMatch: '"abc"' });
    assert.equal(stub.calls[0].url, 'http://127.0.0.1:1/api/projects?x=1');
    assert.equal(stub.calls[0].method, 'GET');
    assert.equal(stub.calls[0].headers.Authorization, `Bearer ${SERVICE_TOKEN}`);
    assert.equal(stub.calls[0].headers['X-FlowBoard-Gateway-Profile-Id'], 'p-1');
    assert.equal(stub.calls[0].headers['If-None-Match'], '"abc"');
    assert.deepEqual(result, { status: 200, headers: { 'content-type': 'application/json', etag: '"abc"' }, body: '{"ok":true}' });
  });
  await check('caller params cannot inject identity or arbitrary headers', async () => {
    const stub = stubFetch();
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1', serviceToken: SERVICE_TOKEN }, { fetch: stub.fetch });
    await adapter.passthrough(principal, {
      method: 'POST', path: '/api/projects/demo/tasks', body: '{"title":"x"}',
      headers: { Authorization: 'Bearer evil', 'X-FlowBoard-Gateway-Profile-Id': 'evil' }, profileId: 'evil',
      sensitiveConfirmation: 'yes\r\nX-Evil: 1',
    }, { allowWrite: true });
    const sent = stub.calls[0].headers;
    assert.equal(sent.Authorization, `Bearer ${SERVICE_TOKEN}`);
    assert.equal(sent['X-FlowBoard-Gateway-Profile-Id'], 'p-1');
    assert.equal(sent['Content-Type'], 'application/json');
    assert.equal(/[\r\n]/.test(sent['X-FlowBoard-Sensitive-Confirmation']), false);
    assert.equal(stub.calls[0].body, '{"title":"x"}');
  });
  await check('a refused request never reaches the dashboard', async () => {
    const stub = stubFetch();
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1' }, { fetch: stub.fetch });
    const denied = await adapter.passthrough(principal, { method: 'POST', path: '/api/update/run' }, { allowWrite: true });
    const readLane = await adapter.passthrough(principal, { method: 'POST', path: '/api/projects/demo/tasks', body: '{}' });
    assert.equal(denied.status, 403);
    assert.equal(JSON.parse(denied.body).code, 'GATEWAY_PATH_NOT_ALLOWED');
    assert.equal(readLane.status, 400);
    assert.equal(stub.calls.length, 0);
  });
  await check('upstream status and body are returned verbatim', async () => {
    const stub = stubFetch({ status: 409, body: '{"error":"Not owner","code":"NOT_OWNER"}' });
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1' }, { fetch: stub.fetch });
    const result = await adapter.passthrough(principal, { method: 'PUT', path: '/api/projects/demo/tasks/T-1', body: '{}' }, { allowWrite: true });
    assert.equal(result.status, 409);
    assert.equal(JSON.parse(result.body).code, 'NOT_OWNER');
  });
  await check('an unreachable dashboard is a 502 without the cause', async () => {
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: 'http://127.0.0.1:1', serviceToken: SERVICE_TOKEN }, {
      fetch: async () => { throw new Error(`boom ${SERVICE_TOKEN}`); },
    });
    const result = await adapter.passthrough(principal, { path: '/api/projects' });
    assert.equal(result.status, 502);
    assert.equal(result.body.includes(SERVICE_TOKEN), false);
    assert.equal(JSON.parse(result.body).code, 'GATEWAY_UPSTREAM_UNAVAILABLE');
  });
}

async function transportTests() {
  const { createGatewayTransport } = await import(url('openclaw', 'native-ui', 'gateway-transport.js'));

  section('browser transport');
  await check('GET becomes the read method and the answer a Response', async () => {
    const calls = [];
    const transport = createGatewayTransport(async (method, params) => {
      calls.push({ method, params });
      return { status: 200, headers: { 'content-type': 'application/json', etag: '"v1"' }, body: '{"ok":true}' };
    });
    const response = await transport('/api/projects', { headers: { 'If-None-Match': '"v0"', 'X-FlowBoard-Client': 'dashboard' } });
    assert.deepEqual(calls, [{ method: 'flowboard.api.read', params: { path: '/api/projects', ifNoneMatch: '"v0"' } }]);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('etag'), '"v1"');
    assert.deepEqual(await response.json(), { ok: true });
  });
  await check('a write carries method, string body, bundle content type and confirmation', async () => {
    const calls = [];
    const transport = createGatewayTransport(async (method, params) => { calls.push({ method, params }); return { status: 201, body: '{}' }; });
    await transport('/api/projects/import', {
      method: 'post', body: '{"a":1}',
      headers: { 'Content-Type': 'application/vnd.flowboard.project+json', 'X-FlowBoard-Sensitive-Confirmation': 'allow' },
    });
    await transport('/api/projects/demo/tasks/trash', { method: 'DELETE', body: '{"confirmation":"empty-trash"}', headers: { 'Content-Type': 'application/json' } });
    assert.deepEqual(calls[0], { method: 'flowboard.api.write', params: {
      path: '/api/projects/import', method: 'POST', body: '{"a":1}',
      contentType: 'application/vnd.flowboard.project+json', sensitiveConfirmation: 'allow',
    } });
    assert.deepEqual(calls[1].params, { path: '/api/projects/demo/tasks/trash', method: 'DELETE', body: '{"confirmation":"empty-trash"}' });
  });
  await check('304 and 204 answers are bodyless; a malformed answer is a 502', async () => {
    const answers = [{ status: 304, body: '' }, { status: 204, body: 'ignored' }, null];
    const transport = createGatewayTransport(async () => answers.shift());
    assert.equal((await transport('/api/dashboard/snapshot/v1')).status, 304);
    assert.equal((await transport('/api/projects/demo/files/a.md', { method: 'DELETE' })).status, 204);
    assert.equal((await transport('/api/projects')).status, 502);
  });
  await check('an aborted signal rejects with the abort reason', async () => {
    const transport = createGatewayTransport(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = transport('/api/projects', { signal: controller.signal });
    controller.abort(new DOMException('timed out', 'TimeoutError'));
    await assert.rejects(pending, (error) => error.name === 'TimeoutError');
    await assert.rejects(transport('/api/projects', { signal: controller.signal }), (error) => error.name === 'TimeoutError');
  });
}

async function httpTests() {
  const { createFlowBoardAdapter } = await import(url('openclaw', 'adapter.js'));

  await check('a missing or misspelled address cannot send a test request elsewhere (T-543-6)', async () => {
    const real = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async target => { sent.push(String(target)); return new Response('{}'); };
    try {
      for (const config of [{}, { dashboardUrl: 'http://127.0.0.1:1' }]) {
        const adapter = createFlowBoardAdapter(config, { fetch: onlyFetch('http://127.0.0.1:1') });
        const answer = await adapter.passthrough(null, { method: 'POST', path: '/api/projects/demo/tasks', body: '{}' }, { allowWrite: true });
        assert.equal(answer.status, 502);
      }
      assert.deepEqual(sent, []);
    } finally {
      globalThis.fetch = real;
    }
  });
  const { createGatewayTransport } = await import(url('openclaw', 'native-ui', 'gateway-transport.js'));

  section('against a real dashboard');
  await withIsolatedDashboard(async ({ base, api }) => {
    const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base, serviceToken: SERVICE_TOKEN }, { fetch: onlyFetch(base) });
    const principal = { profileId: 'profile-42', displayName: 'Gateway Operator', scopes: ['operator.read', 'operator.write'], agentId: null, sessionKey: null };
    // What the plugin backend does with a Gateway call, minus the Gateway.
    const transport = createGatewayTransport((method, params) =>
      adapter.passthrough(principal, params, { allowWrite: method === 'flowboard.api.write' }));

    await api('POST', '/projects', { name: 'native-fixture', displayName: 'Native fixture', description: 'T-515-1 fixture.' });

    await check('a write through the transport is attributed to the Gateway profile', async () => {
      const response = await transport('/api/projects/native-fixture/tasks', {
        method: 'POST', body: JSON.stringify({ title: 'Created through the Gateway' }), headers: { 'Content-Type': 'application/json' },
      });
      assert.equal(response.status, 200);
      const { task } = await response.json();
      assert.equal(task.creationAudit?.principal?.source, 'openclaw-gateway');
      assert.equal(task.creationAudit?.principal?.verified, true);
      assert.equal(task.creationAudit?.principal?.displayName, 'Gateway Operator');
    });
    await check('a large task list crosses in one piece', async () => {
      const filler = 'x'.repeat(4000);
      for (let i = 0; i < 80; i += 1) {
        await api('POST', '/projects/native-fixture/tasks', { title: `Bulk ${i}`, description: filler });
      }
      const response = await transport('/api/projects/native-fixture/tasks?includeArchived=true');
      const text = await response.text();
      assert.equal(response.status, 200);
      assert.ok(text.length > 300000, `expected more than 300000 characters, got ${text.length}`);
      assert.equal(JSON.parse(text).tasks.length, 81);
    });
    await check('FlowBoard errors keep their status and message', async () => {
      const response = await transport('/api/projects/native-fixture/tasks/T-999');
      assert.equal(response.status, 404);
      assert.equal(typeof (await response.json()).error, 'string');
    });
    await check('an excluded endpoint is refused without touching the dashboard', async () => {
      const response = await transport('/api/update/run', { method: 'POST', body: '{}' });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'GATEWAY_PATH_NOT_ALLOWED');
    });
  }, { env: { FLOWBOARD_SERVICE_TOKEN: SERVICE_TOKEN } });
}

async function main() {
  await allowListTests();
  await adapterTests();
  await transportTests();
  await httpTests();
  console.log(`\n${failed ? '❌' : '✅'} api passthrough: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
