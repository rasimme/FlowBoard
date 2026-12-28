'use strict';

/**
 * T-540 regression tests for the v5.4.2 audit follow-ups:
 *   A4  JSON errors without stack traces; bodies are parsed only after auth.
 *   A8  restore picks only exact `<name>-<timestamp>` trash snapshots.
 *   A9  Specify confirm records a verified human only when
 *       governance.verifyHumanConfirmation accepts it; another principal can
 *       not replace a Dashboard-human session's draft.
 *   B3  loopback origins must be the dashboard's own port (or a dev origin);
 *       browser writes need JSON or a FlowBoard client header.
 *   B4  GET /api/status does not register agents; GET export does not flood
 *       the audit log.
 *   B9  file reads never resolve into the install except PROJECT-RULES.md;
 *       snippets/status exposes no absolute paths and no content to
 *       non-direct callers.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');

const CREDENTIALS = createCredentialFixtures('t540-audit-followups');
let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed += 1; console.log(`  ✓ ${msg}`); }
const REPO_ROOT = path.resolve(__dirname, '..');

async function call(base, method, urlPath, { body, headers = {}, raw } = {}) {
  const response = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: raw !== undefined ? raw : (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, text, body: json, headers: response.headers };
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };

function noLeak(text) {
  return !/\bat [^\n]+\.js:\d+/.test(text) && !text.includes(__dirname) && !/SyntaxError|RangeError/.test(text);
}

function restoreUnitTest() {
  console.log('\n— A8: restore picks the exact snapshot');
  const lifecycle = require('./project-lifecycle.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-t540-restore-'));
  try {
    const trash = path.join(root, '.trash');
    fs.mkdirSync(trash, { recursive: true });
    const own = `foo-${lifecycle.trashTimestamp(new Date('2026-01-01T00:00:00.000Z'))}`;
    const sibling = `foo-2026-${lifecycle.trashTimestamp(new Date('2026-06-01T00:00:00.000Z'))}`;
    fs.mkdirSync(path.join(trash, own));
    fs.writeFileSync(path.join(trash, own, 'marker'), 'foo');
    fs.mkdirSync(path.join(trash, sibling));
    fs.writeFileSync(path.join(trash, sibling, 'marker'), 'foo-2026');
    fs.mkdirSync(path.join(trash, 'foo-2'));
    const fbMeta = { isProjectDeleted: () => true, listDeletedProjects: () => [], restoreProjectMeta: () => true };
    const hzlService = { restoreProjectTasks: () => ({ restored: 0, legacy: false, left: 0 }) };
    const result = lifecycle.restoreProject('foo', { hzlService, fbMeta, projectsDir: root });
    ok(result.restoredFrom === own, `restore of "foo" uses its own snapshot (${result.restoredFrom})`);
    ok(fs.readFileSync(path.join(root, 'foo', 'marker'), 'utf8') === 'foo', 'restored directory is the right project');
    ok(fs.existsSync(path.join(trash, sibling)), 'the sibling project snapshot stays in .trash');
    const re = lifecycle.trashSnapshotPattern('a.b');
    ok(!re.test(`aXb-${lifecycle.trashTimestamp()}`) && re.test(`a.b-${lifecycle.trashTimestamp()}`), 'project names are matched literally');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function noAuthServerTests() {
  await withIsolatedDashboard(async (ctx) => {
    const { base, port } = ctx;
    const created = await ctx.api('POST', '/projects', { name: 'audit-fixture', displayName: 'Audit Fixture' });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    console.log('\n— A4: JSON errors without stack traces');
    {
      const malformed = await call(base, 'POST', '/api/projects', { raw: '{"name": ', headers: JSON_HEADERS });
      ok(malformed.status === 400 && malformed.body?.code === 'BODY_INVALID_JSON', `malformed JSON is a 400 JSON error (${malformed.status} ${malformed.body?.code})`);
      ok(String(malformed.headers.get('content-type')).includes('application/json'), 'error response is JSON, not HTML');
      ok(noLeak(malformed.text), 'no stack trace, exception name or server path in the body');
      const big = await call(base, 'PUT', '/api/status', { raw: JSON.stringify({ agentId: 'x', pad: 'y'.repeat(200 * 1024) }), headers: JSON_HEADERS });
      ok(big.status === 413 && big.body?.code === 'BODY_TOO_LARGE' && noLeak(big.text), `oversized body is a 413 JSON error (${big.status})`);
    }

    console.log('\n— B3: CSRF origin and content-type rules');
    {
      const own = await call(base, 'POST', '/api/projects', { body: { name: 'own-origin' }, headers: { ...JSON_HEADERS, Origin: `http://127.0.0.1:${port}` } });
      ok(own.status === 201, `the dashboard's own origin can write (${own.status})`);
      const other = await call(base, 'POST', '/api/projects', { body: { name: 'other-origin' }, headers: { ...JSON_HEADERS, Origin: 'http://127.0.0.1:9' } });
      ok(other.status === 403, `a page on another loopback port cannot write (${other.status})`);
      const cors = await call(base, 'GET', '/api/health', { headers: { Origin: 'http://localhost:9' } });
      ok(cors.headers.get('access-control-allow-origin') !== 'http://localhost:9', 'no credentialed CORS for another loopback port');
      const form = await call(base, 'POST', '/api/projects', { raw: 'name=form-post', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: `http://127.0.0.1:${port}` } });
      ok(form.status === 415 && form.body?.code === 'CONTENT_TYPE_REQUIRED', `a form-encoded write is refused (${form.status})`);
      const textPlain = await call(base, 'PUT', '/api/status', { raw: '{"agentId":"x"}', headers: { 'Content-Type': 'text/plain' } });
      ok(textPlain.status === 415, `a text/plain write body is refused even without Origin (${textPlain.status})`);
      const bodyless = await call(base, 'DELETE', '/api/projects/audit-fixture/canvas/connections', { headers: { Origin: `http://127.0.0.1:${port}`, 'X-FlowBoard-Client': 'dashboard' } });
      ok(bodyless.status !== 415 && bodyless.status !== 403, `a bodyless dashboard write with the client header passes the CSRF gate (${bodyless.status})`);
      const bodylessNoHeader = await call(base, 'DELETE', '/api/projects/audit-fixture/canvas/connections', { headers: { Origin: `http://127.0.0.1:${port}` } });
      ok(bodylessNoHeader.status === 415, `a browser write without JSON or client header is refused (${bodylessNoHeader.status})`);
    }

    console.log('\n— B4: GET side effects');
    {
      const status = await call(base, 'GET', '/api/status?agentId=probe-only-agent');
      ok(status.status === 200 && status.body?.activeProject === null, 'GET /api/status answers for an unknown agent');
      const agents = await call(base, 'GET', '/api/agents');
      ok(!(agents.body?.agents || []).some(a => (a.agentId || a.agent_id || a.id) === 'probe-only-agent'), 'GET /api/status does not register the agent');

      const auditFile = path.join(ctx.projectsDir, '.audit', 'destructive.log');
      const exportCount = () => (fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : '')
        .split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return {}; } })
        .filter(entry => entry.action === 'project.export' && entry.project === 'audit-fixture').length;
      for (let i = 0; i < 5; i += 1) {
        const exported = await call(base, 'GET', '/api/projects/audit-fixture/export');
        assert.equal(exported.status, 200);
      }
      ok(exportCount() === 1, `repeated GET export writes one audit entry per window (${exportCount()})`);
    }

    console.log('\n— B9: file reads and snippet status');
    {
      const projectDir = path.join(ctx.projectsDir, 'audit-fixture');
      fs.symlinkSync(path.join(REPO_ROOT, 'dashboard', 'package.json'), path.join(projectDir, 'install-link.json'));
      const escaped = await call(base, 'GET', '/api/projects/audit-fixture/files/install-link.json?includeHidden=true');
      ok(escaped.status === 403, `a symlink into the install is refused even with includeHidden (${escaped.status})`);
      const rulesTarget = path.join(REPO_ROOT, 'docs', 'project-mode', 'legacy', 'PROJECT-RULES.md');
      const target = fs.existsSync(rulesTarget) ? rulesTarget : path.join(REPO_ROOT, 'README.md');
      try { fs.unlinkSync(path.join(projectDir, 'PROJECT-RULES.md')); } catch {}
      fs.symlinkSync(target, path.join(projectDir, 'PROJECT-RULES.md'));
      const rules = await call(base, 'GET', '/api/projects/audit-fixture/files/PROJECT-RULES.md?includeHidden=true');
      ok(rules.status === 200, `the PROJECT-RULES.md link into the install stays readable (${rules.status})`);

      const home = path.dirname(ctx.workspace);
      fs.mkdirSync(path.join(home, 'workspace-snippet-probe'), { recursive: true });
      fs.writeFileSync(path.join(home, 'workspace-snippet-probe', 'AGENTS.md'), '# Agent\n\nNo FlowBoard block yet.\n');
      const local = await call(base, 'GET', '/api/snippets/status');
      ok(local.status === 200, 'snippet status answers');
      ok(!local.text.includes(home), 'snippet status contains no absolute host path');
      ok((local.body.files || []).some(file => String(file.path).startsWith('$OPENCLAW_HOME/')), 'paths are reported relative to $OPENCLAW_HOME');
      ok((local.body.files || []).some(file => Array.isArray(file.diff)), 'a direct local caller still gets the diff preview');
      const forwarded = await call(base, 'GET', '/api/snippets/status', { headers: { 'X-Forwarded-For': '203.0.113.7' } });
      ok(forwarded.status === 200 && (forwarded.body.files || []).every(file => file.diff === undefined), 'a forwarded (non-direct) caller gets no diff excerpts');
    }
  }, { env: { FLOWBOARD_DEV_ORIGINS: '' } });
}

async function authServerTests() {
  const jwtSecret = CREDENTIALS.jwtSecret;
  const cookieFor = (id) => `flowboard_session=${jwt.sign({ id, username: `user-${id}`, agentId: 'main' }, jwtSecret, { algorithm: 'HS256' })}`;
  const owner = { ...JSON_HEADERS, Cookie: cookieFor(42) };
  const other = { ...JSON_HEADERS, Cookie: cookieFor(43) };

  await withIsolatedDashboard(async (ctx) => {
    const { base } = ctx;

    console.log('\n— A4: bodies are parsed only after auth');
    {
      const anon = await call(base, 'POST', '/api/projects', { raw: '{"name": ', headers: JSON_HEADERS });
      ok((anon.status === 401 || anon.status === 403) && anon.body?.code !== 'BODY_INVALID_JSON', `an unauthenticated malformed body is refused by auth, not parsed (${anon.status} ${anon.body?.code})`);
      ok(noLeak(anon.text), 'no stack trace for the unauthenticated request');
    }

    console.log('\n— A9: Specify ownership and truthful confirmation');
    const created = await call(base, 'POST', '/api/projects', { body: { name: 'specify-owner' }, headers: owner });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const proposal = { action: 'proposal', specContent: '# Spec\n\nDo the thing.\n', taskBreakdown: [{ title: 'Do the thing', description: 'One task' }] };

    async function humanSession(text) {
      const note = await call(base, 'POST', '/api/projects/specify-owner/canvas/notes', { body: { text, color: 'yellow', x: 1, y: 1 }, headers: owner });
      const noteId = (note.body?.note || note.body)?.id;
      const promoted = await call(base, 'POST', '/api/projects/specify-owner/canvas/promote', { body: { notes: [{ id: noteId }], mode: 'single' }, headers: owner });
      assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
      return promoted.body.sessionId;
    }

    const first = await humanSession('First idea');
    const hijack = await call(base, 'POST', `/api/specify/sessions/${first}/answer`, { body: proposal, headers: other });
    ok(hijack.status === 403 && hijack.body?.code === 'SPECIFY_SESSION_OWNER_MISMATCH', `another principal cannot replace the human session's draft (${hijack.status})`);
    const own = await call(base, 'POST', `/api/specify/sessions/${first}/answer`, { body: proposal, headers: owner });
    ok(own.status === 200, `the owner can record the proposal (${own.status})`);
    const foreignConfirm = await call(base, 'POST', `/api/specify/sessions/${first}/confirm`, { body: { userApproval: true }, headers: other });
    ok(foreignConfirm.status === 200, `confirmation stays possible per ADR-0035 (${foreignConfirm.status})`);
    ok(foreignConfirm.body?.confirmation?.principalKind === 'agent', `an unverified confirmation is recorded as agent (${foreignConfirm.body?.confirmation?.principalKind})`);
    ok(foreignConfirm.body?.confirmation?.humanId === null, 'no human id is attributed to an unverified confirmation');
    ok(typeof foreignConfirm.body?.confirmation?.humanVerification === 'string', 'the verification failure reason is recorded');

    const second = await humanSession('Second idea');
    await call(base, 'POST', `/api/specify/sessions/${second}/answer`, { body: proposal, headers: owner });
    const ownerConfirm = await call(base, 'POST', `/api/specify/sessions/${second}/confirm`, { body: { userApproval: true }, headers: owner });
    ok(ownerConfirm.status === 200 && ownerConfirm.body?.confirmation?.principalKind === 'human', `the owning verified human confirmation is recorded as human (${ownerConfirm.body?.confirmation?.principalKind})`);
    ok(ownerConfirm.body?.confirmation?.humanId === '42', 'the verified human id is recorded');
  }, {
    env: {
      AUTH_ALWAYS: 'true',
      JWT_SECRET: jwtSecret,
      TELEGRAM_BOT_TOKEN: CREDENTIALS.botToken,
      ALLOWED_USER_IDS: '42,43',
      FLOWBOARD_TELEGRAM_AGENT_IDS: 'main',
    },
  });
}

async function main() {
  restoreUnitTest();
  await noAuthServerTests();
  await authServerTests();
  console.log(`\nT-540 audit follow-ups: ${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
