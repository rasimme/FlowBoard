'use strict';

const http = require('http');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');

let pass = 0, fail = 0, failures = [];

function ok(cond, msg) {
  if (cond) { pass++; console.log(`  ✅ ${msg}`); }
  else { fail++; failures.push(msg); console.log(`  ❌ ${msg}`); }
}

function section(title) { console.log(`\n## ${title}\n`); }

const PORT = 18795;
const HZL_DB_PATH = path.join(__dirname, 'test-workspace', '.hzl', 'flowboard-t262-confirm.db');
const TEST_PROJECT = 'test-confirm-proj';
const WORKSPACE = path.join(__dirname, 'test-workspace');
const CREDENTIALS = createCredentialFixtures('specify-api-confirm');
const JWT_SECRET = CREDENTIALS.jwtSecret;
const dashboardCookie = `flowboard_session=${jwt.sign({ id: 42, username: 'dashboard-human', agentId: 'main' }, JWT_SECRET, { algorithm: 'HS256' })}`;

fs.rmSync(path.join(WORKSPACE, 'projects', TEST_PROJECT), { recursive: true, force: true });
fs.mkdirSync(path.join(WORKSPACE, 'projects'), { recursive: true });
// The cache as well: the server would list the tasks of the last run from it.
for (const db of [HZL_DB_PATH, HZL_DB_PATH.replace(/\.db$/, '-cache.db')]) for (const end of ['', '-wal', '-shm']) fs.rmSync(db + end, { force: true });

function makeRequest(method, requestPath, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: PORT,
      path: requestPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(dashboardCookie ? { Cookie: dashboardCookie } : {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: data ? JSON.parse(data) : null, headers: res.headers });
        } catch {
          resolve({ statusCode: res.statusCode, body: data, headers: res.headers });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function waitForServer(child) {
  const deadline = Date.now() + 5000;
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`);
    try {
      const res = await makeRequest('GET', '/api/health');
      if (res.statusCode === 200) return;
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`server did not become ready: ${stderr}`);
}

async function createProposalSession(agentId, proposal = {}, transport = 'api') {
  const createRes = await makeRequest('POST', '/api/specify/sessions', {
    project: TEST_PROJECT,
    origin: 'canvas',
    agentId,
    transport,
    sourceNoteIds: ['note-1'],
    sourceDescription: 'Test notes',
  });
  ok(createRes.statusCode === 201, `Session created for ${agentId}`);
  const sessionId = createRes.body.session.id;
  const proposalRes = await makeRequest('POST', `/api/specify/sessions/${sessionId}/answer`, {
    action: 'proposal',
    specContent: proposal.specContent || '# Test Spec\n\nFunctionality',
    taskBreakdown: proposal.taskBreakdown || [{ title: 'Task 1', description: 'First task' }],
  });
  ok(proposalRes.statusCode === 200, `Proposal recorded for ${agentId}`);
  return sessionId;
}

async function runTests() {
  const server = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env,
      HZL_DB_PATH,
      FLOWBOARD_PORT: PORT,
      OPENCLAW_WORKSPACE: WORKSPACE,
      // Isolate from host/CI env — a global FLOWBOARD_PROJECTS_DIR would
      // leak into the spawned server and confuse the m004 migration.
      FLOWBOARD_PROJECTS_DIR: path.join(WORKSPACE, 'projects'),
      NODE_ENV: 'test',
      TELEGRAM_BOT_TOKEN: CREDENTIALS.botToken,
      FLOWBOARD_TELEGRAM_AGENT_IDS: 'main',
      JWT_SECRET: JWT_SECRET,
      ALLOWED_USER_IDS: '42',
      AUTH_ALWAYS: 'true',
    },
    stdio: 'pipe',
  });

  try {
    await waitForServer(server);
    // Register the project canonically — session-create validates project
    // existence against the registry (T-293); a bare directory is not enough.
    fs.rmSync(path.join(WORKSPACE, 'projects', TEST_PROJECT), { recursive: true, force: true });
    await makeRequest('POST', '/api/projects', { name: TEST_PROJECT });
    section('POST /api/specify/sessions/:id/confirm Tests');

    // Dashboard-human confirmation is the only successful human path.
    const sessionId = await createProposalSession('human', {}, 'dashboard');
    const confirmRes = await makeRequest('POST', `/api/specify/sessions/${sessionId}/confirm`, { approved: true });

    ok(confirmRes.statusCode === 200, `POST /confirm returns 200 (got ${confirmRes.statusCode})`);
    ok(confirmRes.body?.session?.status === 'done', 'Status transitioned to done');
    ok(confirmRes.body.createdArtifacts.specFiles.length === 1, 'Spec file artifact recorded');
    ok(confirmRes.body.createdArtifacts.taskIds.length === 1, 'Task artifact recorded');
    ok(confirmRes.body.confirmation?.specifySessionId === sessionId,
      'Confirmation is bound to the Specify session');
    ok(confirmRes.body.confirmation?.proposalIdentity?.digest,
      'Confirmation records proposal identity');
    const durableTasks = await makeRequest('GET', `/api/projects/${TEST_PROJECT}/tasks`);
    const durableTask = durableTasks.body.tasks?.find((task) =>
      task.id === confirmRes.body.createdArtifacts.taskIds[0]);
    ok(durableTask?.specifyConfirmation?.actor === 'session:42',
      'Verified confirmation actor is durable on task metadata');
    ok(durableTask?.specifyConfirmation?.proposalDigest ===
      confirmRes.body.confirmation.proposalIdentity.digest,
    'Durable task metadata binds the proposal digest');
    ok(durableTask?.specifyConfirmation?.proposalVersion ===
      confirmRes.body.confirmation.proposalVersion,
    'Durable task metadata binds the proposal version');

    const res404 = await makeRequest('POST', '/api/specify/sessions/nonexistent/confirm', { approved: true });
    ok(res404.statusCode === 404, 'POST /confirm returns 404 for missing session');

    const session2 = await createProposalSession('test-agent-4', {
      specContent: '# Rejected',
      taskBreakdown: [{ title: 'Rejected task' }],
    });
    const rejectRes = await makeRequest('POST', `/api/specify/sessions/${session2}/confirm`, { approved: false });
    ok(rejectRes.statusCode === 200, 'POST /confirm with approved=false returns 200');
    ok(rejectRes.body.session.status === 'aborted', 'Rejection aborts session');

    // The old human-authorization gate was removed: confirmation records
    // provenance, while body claims remain descriptive.
    const spoof = await createProposalSession('test-agent-5', {}, 'dashboard');
    const spoofConfirm = await makeRequest('POST', `/api/specify/sessions/${spoof}/confirm`, {
      approved: true, human: 'Ada', agentId: 'human', origin: 'dashboard',
    });
    ok(spoofConfirm.statusCode === 200, 'Agent-originated confirmation is not blocked by a human gate');
    ok(spoofConfirm.body?.session?.status === 'done', 'Agent-originated confirmation completes normally');

    // A spec that cannot be written: neither the answer nor the session names
    // where the server keeps its files.
    const locked = path.join(WORKSPACE, 'projects', TEST_PROJECT, 'specs');
    const blocked = await createProposalSession('test-agent-6', {}, 'dashboard');
    fs.chmodSync(locked, 0o555);
    const failed = await makeRequest('POST', `/api/specify/sessions/${blocked}/confirm`, { approved: true });
    fs.chmodSync(locked, 0o755);
    ok(failed.statusCode === 400 && /EACCES|EPERM/.test(failed.body?.error),
      `a spec that cannot be written fails the confirmation (${failed.statusCode} ${failed.body?.error})`);
    const kept = await makeRequest('GET', `/api/specify/sessions/${blocked}`);
    ok(!JSON.stringify([failed.body, kept.body]).includes(__dirname), 'the message names no path of the server');

    if (fail === 0) console.log(`\n✅ All ${pass} tests passed`);
    else {
      console.log(`\n❌ ${fail} failed, ${pass} passed`);
      failures.forEach(f => console.log(`  - ${f}`));
    }
  } catch (e) {
    fail++;
    console.error('Test error:', e.message);
  } finally {
    server.kill();
    process.exit(fail > 0 ? 1 : 0);
  }
}

runTests();
