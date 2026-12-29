'use strict';

/**
 * T-541 (B6): a session ends for a user who is no longer in ALLOWED_USER_IDS, and nobody else
 * notices. Every way people and agents reach FlowBoard is walked, before and after somebody
 * is taken off the list: directly on the machine, agents with curl, through a tunnel, as a
 * Telegram Mini App, from OpenClaw through its Gateway, and through a reverse proxy of one's
 * own in an installation without a login.
 *
 * Run: node test-access-ways.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const jwt = require('jsonwebtoken');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); } catch (error) { failures.push(name); console.log(`  not ok - ${name}\n     ${error.stack}`); }
}

const { jwtSecret, botToken } = createCredentialFixtures('access-ways');
const SERVICE_TOKEN = crypto.randomBytes(32).toString('hex');
const TUNNEL = { 'cf-ray': 'ray-1', 'cf-connecting-ip': '203.0.113.9', 'X-Forwarded-For': '203.0.113.9' };
const STAYS = 42;
const REMOVED = 43;

// As 5.4.3 signs it, and as versions before the position of the bot was in it.
const cookieOf = (id, more = { botIndex: 0 }) => `flowboard_session=${jwt.sign({ id, username: 'u', agentId: 'main', ...more }, jwtSecret, { algorithm: 'HS256', expiresIn: '8h' })}`;

function initDataOf(id, ageSeconds = 0) {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - ageSeconds), user: JSON.stringify({ id, first_name: 'U' }) });
  const text = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', key).update(text).digest('hex'));
  return params.toString();
}

const curl = (...args) => new Promise((resolve, reject) => {
  execFile('curl', ['--noproxy', '*', '-s', '--max-time', '10', '-H', 'Content-Type: application/json', ...args], { encoding: 'utf8' }, (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout))));
});

const login = (more = {}) => ({
  FLOWBOARD_SERVICE_TOKEN: SERVICE_TOKEN, TELEGRAM_BOT_TOKEN: botToken, FLOWBOARD_TELEGRAM_AGENT_IDS: 'main', JWT_SECRET: jwtSecret,
  DASHBOARD_ORIGIN: 'https://flowboard.example', ALLOWED_USER_IDS: `${STAYS}`, ...more,
});

async function session(title, env, fn) {
  console.log(`# ${title}`);
  await withIsolatedDashboard(async ({ base, port }) => {
    const send = async (method, path, headers = {}, body) => {
      const response = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json().catch(() => null), cookies: response.headers.getSetCookie() };
    };
    assert.equal((await send('POST', '/projects', { Authorization: `Bearer ${SERVICE_TOKEN}` }, { name: 'demo' })).status, 201);
    const actorOf = async (headers) => {
      const { status, body } = await send('POST', '/projects/demo/tasks', headers, { title: 'Who?' });
      assert.equal(status, 200, JSON.stringify(body));
      return body.task.creationAudit.principal.actor;
    };
    await fn({ base, port, send, actorOf });
  }, { prefix: 'flowboard-access-ways-', env });
}

const ended = cookies => cookies.some(cookie => /^flowboard_session=;.*Expires=Thu, 01 Jan 1970/i.test(cookie));

async function main() {
  for (const [title, ids] of [['Before: both users are allowed', `${STAYS},${REMOVED}`], ['After: one of them is taken off the list', `${STAYS}`]]) {
    const both = ids.includes(REMOVED);
    await session(title, login({ ALLOWED_USER_IDS: ids }), async ({ base, send, actorOf }) => {
      await check('directly on the machine, without a login', async () => {
        assert.equal((await send('GET', '/projects')).status, 200);
        assert.equal(await actorOf({}), 'local:operator');
      });
      await check('directly on the machine, logged in', async () => assert.equal(await actorOf({ Cookie: cookieOf(STAYS) }), `session:${STAYS}`));
      await check('an agent with curl: status, claim, checkpoint, complete', async () => {
        const { task } = await curl('-d', '{"title":"Work"}', `${base}/api/projects/demo/tasks`);
        const at = `${base}/api/projects/demo/tasks/${task.id}`;
        assert.equal((await curl(`${base}/api/status?agentId=worker`)).agentId, 'worker');
        for (const [action, body] of [['claim', '{"agent":"worker"}'], ['checkpoint', '{"agent":"worker","message":"half"}'], ['complete', '{"agent":"worker"}']]) {
          assert.equal((await curl('-d', body, `${at}/${action}`)).ok, true, action);
        }
      });
      await check('through the tunnel with a session, also one of an earlier version', async () => {
        for (const more of [{ botIndex: 0 }, { botIndex: null }, {}]) {
          assert.equal((await send('GET', '/projects', { ...TUNNEL, Cookie: cookieOf(STAYS, more) })).status, 200, JSON.stringify(more));
        }
        assert.equal(await actorOf({ ...TUNNEL, Origin: 'https://flowboard.example', Cookie: cookieOf(STAYS) }), `session:${STAYS}`);
      });
      await check('through the tunnel without one: refused, as ever', async () => assert.equal((await send('GET', '/projects', TUNNEL)).status, 403));
      await check('the Mini App: signs in, works on, also when its start data are old', async () => {
        const { status, cookies } = await send('POST', '/auth', { ...TUNNEL, Origin: 'https://flowboard.example', 'X-Telegram-Init-Data': initDataOf(STAYS) });
        assert.equal(status, 200);
        const cookie = cookies.find(entry => entry.startsWith('flowboard_session=ey')).split(';')[0];
        assert.equal((await send('GET', '/projects', { ...TUNNEL, Cookie: cookie })).status, 200);
        assert.equal((await send('GET', '/projects', { ...TUNNEL, Cookie: cookie, 'X-Telegram-Init-Data': initDataOf(STAYS, 3600) })).status, 200);
      });
      await check('the Mini App on a device that still has the cookie of the other user', async () => {
        const { status, cookies } = await send('GET', '/projects', { ...TUNNEL, Cookie: cookieOf(REMOVED), 'X-Telegram-Init-Data': initDataOf(STAYS) });
        assert.equal(status, 200);
        assert.ok(cookies.some(entry => entry.startsWith('flowboard_session=ey')), 'it gets a session of its own');
      });
      await check('the page in OpenClaw, through the Gateway', async () => {
        const { createFlowBoardAdapter } = await import('../openclaw/adapter.js');
        const adapter = createFlowBoardAdapter({ dashboardBaseUrl: base, serviceToken: SERVICE_TOKEN });
        assert.equal((await adapter.passthrough({ profileId: 'p-1' }, { method: 'GET', path: '/api/projects' })).status, 200);
        const written = await adapter.passthrough({ profileId: 'p-1' }, { method: 'POST', path: '/api/projects/demo/tasks', body: '{"title":"From OpenClaw"}' }, { allowWrite: true });
        assert.equal(JSON.parse(written.body).task.creationAudit.principal.actor, 'gateway:p-1');
      });

      if (both) {
        await check('the second user, through the tunnel', async () => assert.equal(await actorOf({ ...TUNNEL, Cookie: cookieOf(REMOVED) }), `session:${REMOVED}`));
        return;
      }
      await check('whoever was removed gets in no more, whatever the age of the cookie, and loses it', async () => {
        for (const more of [{ botIndex: 0 }, {}]) {
          for (const [method, path, body] of [['GET', '/projects'], ['POST', '/projects/demo/tasks', { title: 'x' }], ['POST', '/auth']]) {
            const answer = await send(method, path, { ...TUNNEL, Cookie: cookieOf(REMOVED, more) }, body);
            assert.deepEqual([answer.status, answer.body.code, ended(answer.cookies)], [403, 'TELEGRAM_USER_NOT_ALLOWED', true], `${method} ${path}`);
          }
        }
      });
      await check('nor with that cookie and old start data of the Mini App', async () => {
        assert.equal((await send('GET', '/projects', { ...TUNNEL, Cookie: cookieOf(REMOVED), 'X-Telegram-Init-Data': initDataOf(REMOVED, 3600) })).status, 403);
      });
      await check('a browser on the machine with that cookie is the local operator, and not locked out', async () => {
        const first = await send('GET', '/projects', { Cookie: cookieOf(REMOVED) });
        assert.deepEqual([first.status, ended(first.cookies)], [200, true]);
        assert.equal(await actorOf({ Cookie: cookieOf(REMOVED) }), 'local:operator');
      });
    });
  }

  await session('AUTH_ALWAYS', login({ AUTH_ALWAYS: 'true' }), async ({ send, actorOf }) => {
    await check('a session works, that of a removed user does not, on the machine either', async () => {
      assert.equal(await actorOf({ Cookie: cookieOf(STAYS) }), `session:${STAYS}`);
      assert.equal((await send('GET', '/projects', { Cookie: cookieOf(REMOVED) })).status, 403);
      assert.equal((await send('GET', '/projects')).status, 403);
    });
  });

  // Why other proxy headers than that of cloudflared do not ask for a login (B5): people run
  // FlowBoard without one behind a proxy of their own, which does the login or is only for them.
  await session('Without a login', { FLOWBOARD_SERVICE_TOKEN: SERVICE_TOKEN, FLOWBOARD_ALLOWED_HOSTS: 'board.home.example' }, async ({ send, actorOf }) => {
    await check('directly, and through a reverse proxy of one\'s own', async () => {
      assert.equal(await actorOf({}), 'local:operator');
      const proxied = { 'X-Forwarded-For': '192.0.2.10', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'board.home.example', Forwarded: 'for=192.0.2.10', Via: '1.1 proxy' };
      assert.equal((await send('GET', '/projects', proxied)).status, 200);
      assert.equal(await actorOf(proxied), 'local:operator');
    });
    await check('through the tunnel: refused, as ever', async () => assert.equal((await send('GET', '/projects', TUNNEL)).status, 403));
  });
}

main().then(() => {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}, (error) => {
  console.error(error);
  process.exit(1);
});
