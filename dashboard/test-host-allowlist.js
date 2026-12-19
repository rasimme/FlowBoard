'use strict';

// T-539 (ADR-0046): DNS-rebinding guard.
//
// A rebound attacker page reaches the dashboard from the operator's browser
// over a loopback socket but with its own host name in `Host`. The dashboard
// must refuse every such request (API reads incl. hidden files, and the static
// UI) with 421 and no data, while every host the operator owns keeps working:
// loopback names on any port, IP literals, the tunnel host from
// DASHBOARD_ORIGIN, and FLOWBOARD_ALLOWED_HOSTS. Cross-site API reads marked
// by Fetch-Metadata are refused as defense in depth.

const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');
const { buildAllowedHosts, parseHostHeader } = require('./host-allowlist.js');

const ROOT = __dirname;
const PORT_LOCAL = 18877;
const PORT_AUTH = 18878;
const CREDENTIALS = createCredentialFixtures('host-allowlist');

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

// node:http lets the test choose the Host header (fetch() does not).
function request(port, urlPath, headers = {}, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers, agent: false, setHost: !('Host' in headers || 'host' in headers) }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

// HTTP/1.0 request with no Host header at all.
function rawRequest(port, lines) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (c) => { data += c; });
    socket.on('end', () => resolve({ status: Number((data.match(/^HTTP\/1\.\d (\d{3})/) || [])[1]), body: data }));
    socket.on('error', reject);
    socket.setTimeout(5000, () => socket.destroy(new Error('timeout')));
    socket.write(lines.join('\r\n') + '\r\n\r\n');
  });
}

async function waitForServer(port, child) {
  const t = Date.now();
  while (Date.now() - t < 15000) {
    if (child.exitCode !== null) throw new Error(`dashboard exited early with ${child.exitCode}`);
    try { if ((await request(port, '/api/health')).status === 200) return; } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('dashboard did not become ready');
}

function startServer(port, tmp, extraEnv) {
  const env = { ...process.env };
  // Never inherit an operator's host configuration into the fixture.
  for (const k of ['DASHBOARD_ORIGIN', 'FLOWBOARD_BASE_URL', 'FLOWBOARD_API', 'LOCAL_HOSTNAME',
    'FLOWBOARD_ALLOWED_HOSTS', 'FLOWBOARD_ALLOW_LAN', 'AUTH_ALWAYS', 'TELEGRAM_BOT_TOKEN',
    'TELEGRAM_BOT_TOKENS', 'JWT_SECRET', 'ALLOWED_USER_IDS', 'FLOWBOARD_TELEGRAM_AGENT_IDS',
    'FLOWBOARD_SERVICE_TOKEN']) delete env[k];
  const dir = path.join(tmp, String(port));
  fs.mkdirSync(path.join(dir, 'ws', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
  let stderr = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...env,
      FLOWBOARD_PORT: String(port), FLOWBOARD_HOST: '127.0.0.1',
      OPENCLAW_WORKSPACE: path.join(dir, 'ws'), FLOWBOARD_PROJECTS_DIR: path.join(dir, 'projects'),
      HZL_DB_PATH: path.join(dir, 'fb.db'), NODE_ENV: 'test',
      ...extraEnv,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (c) => { stderr += c; });
  return { child, projectsDir: path.join(dir, 'projects'), stderr: () => stderr };
}

function unitChecks() {
  console.log('# parseHostHeader / buildAllowedHosts');
  ok(parseHostHeader('LocalHost:18700')?.hostname === 'localhost', 'host names are case-insensitive');
  ok(parseHostHeader('[::1]:18700')?.hostname === '::1', 'bracketed IPv6 with port parses');
  ok(parseHostHeader('::1')?.hostname === '::1', 'bare ::1 parses');
  ok(parseHostHeader('127.0.0.1.evil.example')?.ip === 0, '127.0.0.1.evil.example is a DNS name, not an IP');
  for (const bad of ['', 'a b', 'user@localhost', 'localhost/x', 'localhost:', 'localhost:99999', '[::1', '[fe80::1%25en0]', '127.1', '0x7f.0.0.1', 'evil.example:80:80']) {
    ok(parseHostHeader(bad) === null, `malformed host ${JSON.stringify(bad)} is rejected`);
  }
  const built = buildAllowedHosts({
    DASHBOARD_ORIGIN: 'https://board.example.test',
    FLOWBOARD_ALLOWED_HOSTS: 'flowboard.lan, dash.example.test:8443, *.wild.test, https://x.test/, ',
  });
  ok(built.entries.some((e) => e.hostname === 'board.example.test' && e.port === null), 'DASHBOARD_ORIGIN host is allowed on any port');
  ok(built.entries.some((e) => e.hostname === 'dash.example.test' && e.port === 8443), 'allowed host keeps its explicit port');
  ok(built.invalid.length === 2, 'wildcard and URL entries are refused as invalid');
}

async function run() {
  unitChecks();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-host-allowlist-'));
  const local = startServer(PORT_LOCAL, tmp, {
    FLOWBOARD_ALLOWED_HOSTS: 'flowboard.lan,dash.example.test:8443',
    LOCAL_HOSTNAME: 'my-box.local',
  });
  const auth = startServer(PORT_AUTH, tmp, {
    TELEGRAM_BOT_TOKEN: CREDENTIALS.botToken, JWT_SECRET: CREDENTIALS.jwtSecret, ALLOWED_USER_IDS: '42',
    FLOWBOARD_TELEGRAM_AGENT_IDS: 'main', DASHBOARD_ORIGIN: 'https://board.example.test',
    FLOWBOARD_TRUSTED_PROXY_IPS: '127.0.0.1,::1',
  });
  try {
    await Promise.all([waitForServer(PORT_LOCAL, local.child), waitForServer(PORT_AUTH, auth.child)]);

    // Seed a project with a task and a hidden file.
    const created = await request(PORT_LOCAL, '/api/projects', { 'Content-Type': 'application/json' }, 'POST', JSON.stringify({ name: 'alpha' }));
    ok(created.status === 200 || created.status === 201, 'seed project created via 127.0.0.1');
    const task = await request(PORT_LOCAL, '/api/projects/alpha/tasks', { 'Content-Type': 'application/json' }, 'POST', JSON.stringify({ title: 'secret task title' }));
    ok(task.status === 200 || task.status === 201, 'seed task created');
    fs.writeFileSync(path.join(local.projectsDir, 'alpha', 'DEPLOYMENT.md'), 'hidden deployment notes');

    const reads = [
      '/api/status',
      '/api/projects',
      '/api/projects/alpha/tasks',
      '/api/projects/alpha/files',
      '/api/projects/alpha/files?includeHidden=true',
      '/api/projects/alpha/files/PROJECT.md',
      '/api/health',
      '/',
      '/index.html',
    ];

    console.log('# rebinding hosts are refused (no data)');
    for (const host of ['evil.example', `evil.example:${PORT_LOCAL}`, '127.0.0.1.evil.example', 'localhost.evil', `localhost.evil:${PORT_LOCAL}`, 'flowboard.lan.evil', `dash.example.test:${PORT_LOCAL}`]) {
      for (const p of reads) {
        const r = await request(PORT_LOCAL, p, { Host: host });
        ok(r.status === 421 && !/secret task title|alpha|hidden deployment/.test(r.body), `Host ${host} ${p} → 421 without data (got ${r.status})`);
      }
    }
    const rejectedBody = await request(PORT_LOCAL, '/api/projects', { Host: 'evil.example' });
    ok(/HOST_NOT_ALLOWED/.test(rejectedBody.body), '421 body carries the HOST_NOT_ALLOWED code');
    const mutation = await request(PORT_LOCAL, '/api/projects', { Host: 'evil.example', 'Content-Type': 'application/json', Origin: 'http://evil.example' }, 'POST', JSON.stringify({ name: 'pwned' }));
    ok(mutation.status === 421, 'rebound POST is refused before the Origin check');
    ok(!fs.existsSync(path.join(local.projectsDir, 'pwned')), 'rebound POST created nothing');

    console.log('# operator hosts keep working');
    for (const host of [`127.0.0.1:${PORT_LOCAL}`, `localhost:${PORT_LOCAL}`, 'localhost', `[::1]:${PORT_LOCAL}`, '::1', 'localhost:5173', 'LOCALHOST:8080', `flowboard.lan:${PORT_LOCAL}`, 'flowboard.lan', 'dash.example.test:8443', 'my-box.local', '192.168.1.20:18700']) {
      const r = await request(PORT_LOCAL, '/api/projects/alpha/tasks', { Host: host });
      ok(r.status === 200 && /secret task title/.test(r.body), `Host ${host} → 200 task list`);
    }
    const hidden = await request(PORT_LOCAL, '/api/projects/alpha/files?includeHidden=true', { Host: `localhost:${PORT_LOCAL}` });
    ok(hidden.status === 200 && /DEPLOYMENT\.md/.test(hidden.body), 'localhost includeHidden=true still works');

    console.log('# missing Host (HTTP/1.0)');
    const noHost = await rawRequest(PORT_LOCAL, ['GET /api/projects/alpha/tasks HTTP/1.0']);
    ok(noHost.status === 200 && /secret task title/.test(noHost.body), 'loopback HTTP/1.0 without Host and without browser markers → 200');
    const noHostBrowser = await rawRequest(PORT_LOCAL, ['GET /api/projects/alpha/tasks HTTP/1.0', 'Sec-Fetch-Site: same-origin']);
    ok(noHostBrowser.status === 421 && !/secret task title/.test(noHostBrowser.body), 'missing Host with a browser marker → 421');
    const emptyHost = await rawRequest(PORT_LOCAL, ['GET /api/projects HTTP/1.0', 'Host: ', 'Origin: http://evil.example']);
    ok(emptyHost.status === 421 || emptyHost.status === 400, `empty Host with Origin is refused (got ${emptyHost.status})`);

    console.log('# Fetch-Metadata: cross-site API reads');
    const loopHost = { Host: `127.0.0.1:${PORT_LOCAL}` };
    let r = await request(PORT_LOCAL, '/api/projects/alpha/tasks', { ...loopHost, 'Sec-Fetch-Site': 'cross-site' });
    ok(r.status === 403 && !/secret task title/.test(r.body), 'cross-site no-cors GET → 403');
    r = await request(PORT_LOCAL, '/api/projects/alpha/files?includeHidden=true', { ...loopHost, 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' });
    ok(r.status === 403 && !/DEPLOYMENT/.test(r.body), 'cross-site CORS GET from an untrusted origin → 403');
    r = await request(PORT_LOCAL, '/api/projects/alpha/tasks', { ...loopHost, 'Sec-Fetch-Site': 'cross-site', Origin: 'http://localhost:5173' });
    ok(r.status === 200, 'cross-site CORS GET from a CORS-trusted loopback dev origin → 200');
    for (const site of ['same-origin', 'same-site', 'none']) {
      r = await request(PORT_LOCAL, '/api/projects/alpha/tasks', { ...loopHost, 'Sec-Fetch-Site': site });
      ok(r.status === 200, `Sec-Fetch-Site: ${site} GET → 200`);
    }
    r = await request(PORT_LOCAL, '/', { ...loopHost, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' });
    ok(r.status !== 403 && r.status !== 421, 'cross-site top-level navigation to the UI is not blocked');

    console.log('# mutating Origin check covers all non-safe methods');
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      r = await request(PORT_LOCAL, '/api/projects/alpha/tasks', { ...loopHost, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, method, '{}');
      ok(r.status === 403 && /Origin not allowed/.test(r.body), `${method} with a foreign Origin → 403 (got ${r.status} ${r.body.slice(0,80)})`);
    }

    console.log('# tunnel host (DASHBOARD_ORIGIN) with auth');
    const cookie = 'flowboard_session=' + jwt.sign({ id: 42, username: 't' }, CREDENTIALS.jwtSecret, { algorithm: 'HS256' });
    const cf = { 'cf-ray': 'test-ray', 'cf-connecting-ip': '203.0.113.9' };
    r = await request(PORT_AUTH, '/api/projects', { Host: 'board.example.test', ...cf, Cookie: cookie });
    ok(r.status === 200, 'tunnel Host board.example.test + cf-ray + valid session → 200');
    r = await request(PORT_AUTH, '/api/projects', { Host: 'board.example.test', ...cf });
    ok(r.status === 403, 'tunnel host without a session is still challenged (auth unchanged)');
    r = await request(PORT_AUTH, '/api/projects', { Host: 'evil.example', ...cf, Cookie: cookie });
    ok(r.status === 421, 'unknown host through the tunnel → 421 even with a session');
    r = await request(PORT_AUTH, '/api/projects', { Host: `127.0.0.1:${PORT_AUTH}` });
    ok(r.status === 200, 'loopback agent without credential still admitted (auth enabled, no AUTH_ALWAYS)');
    r = await request(PORT_AUTH, '/api/projects', { Host: 'flowboard.lan' });
    ok(r.status === 421, 'FLOWBOARD_ALLOWED_HOSTS of another instance does not leak into this one');

    console.log('# logging');
    const log = local.stderr();
    const lines = log.split('\n').filter((l) => l.includes('[host-guard]') && l.includes('"evil.example"'));
    ok(lines.length === 1, `rejected host is logged once (got ${lines.length})`);
    ok(!/203\.0\.113\.9/.test(auth.stderr().split('\n').filter((l) => l.includes('[host-guard]')).join('\n')), 'host-guard log carries no client IP');
  } finally {
    local.child.kill('SIGTERM');
    auth.child.kill('SIGTERM');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n# ${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failures:'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
}

run().catch((e) => { console.error(e); process.exit(1); });
