'use strict';

/**
 * T-543-30: another program holds a database longer than FlowBoard waits. The request that
 * needed it fails, and nothing after it does: what is answered with success is in the file,
 * also after the next start, and agents can go on. Over HTTP, with a server of its own.
 *
 * Run: node test-locked-database.js (takes about a minute, because FlowBoard waits 5 seconds)
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-locked-'));
const kept = path.join(root, 'kept');
const P = '/projects/p';
let passed = 0;
const failures = [];
async function check(message, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok - ${message}`);
  } catch (error) {
    failures.push(message);
    console.log(`  not ok - ${message}\n     ${error.message}`);
  }
}

async function main() {
  const said = [];
  let id = null; // of the task that is commented on
  await withIsolatedDashboard(async ({ api, dbPath, cacheDbPath, tempRoot }) => {
    const ok = async (method, url, body) => {
      const answer = await api(method, url, body);
      assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body;
    };
    const whileLocked = async (file, fn) => {
      const other = new Database(file);
      other.exec('BEGIN IMMEDIATE');
      try { return await fn(); } finally {
        other.exec('ROLLBACK');
        other.close();
      }
    };
    const inFile = (text) => {
      const other = new Database(dbPath, { readonly: true });
      try { return other.prepare('SELECT COUNT(*) AS n FROM events WHERE data LIKE ?').get(`%${text}%`).n; } finally { other.close(); }
    };
    await ok('POST', '/projects', { name: 'p' });
    const { task } = await ok('POST', `${P}/tasks`, { title: 'First', description: 'x', status: 'open' });
    id = task.id;
    const { task: second } = await ok('POST', `${P}/tasks`, { title: 'Second', description: 'x', status: 'open' });
    const { note } = await ok('POST', `${P}/canvas/notes`, { text: 'One' });
    const { note: gone } = await ok('POST', `${P}/canvas/notes`, { text: 'Two' });
    const { note: third } = await ok('POST', `${P}/canvas/notes`, { text: 'Five' });
    const { note: stays } = await ok('POST', `${P}/canvas/notes`, { text: 'Four' });
    await ok('PUT', '/status', { agentId: 'worker', project: 'p' });

    const canvas = {
      'changing a note': () => api('PUT', `${P}/canvas/notes/${note.id}`, { text: 'Changed' }),
      'deleting a note': () => api('DELETE', `${P}/canvas/notes/${gone.id}`),
      'deleting several notes': () => api('DELETE', `${P}/canvas/notes/batch`, { noteIds: [third.id], confirmation: 'delete-notes' }),
      'creating a note': () => api('POST', `${P}/canvas/notes`, { text: 'Three' }),
      'connecting notes': () => api('POST', `${P}/canvas/connections`, { from: note.id, to: stays.id }),
    };
    for (const [what, request] of Object.entries(canvas)) {
      await check(`${what} fails while flowboard.db is locked, and what is saved afterwards is in the file`, async () => {
        const refused = await whileLocked(dbPath, request);
        assert.ok(refused.status >= 500, `it was refused: ${refused.status}`);
        const text = `Said after ${what}`;
        await ok('POST', `${P}/tasks/${task.id}/comment`, { author: 'worker', agent: 'worker', message: text });
        said.push(text);
        assert.equal(inFile(text), 1, 'another connection sees the comment');
        assert.ok((await request()).status < 300, 'and the request itself works now');
      });
    }
    await check('changing a task fails while flowboard-cache.db is locked, and agents go on afterwards', async () => {
      const refused = await whileLocked(cacheDbPath, () => api('PUT', `${P}/tasks/${task.id}`, { order: 7 }));
      assert.ok(refused.status >= 400, `it was refused: ${refused.status}`);
      await ok('GET', '/status?agentId=worker');
      await ok('POST', `${P}/tasks/${second.id}/claim`, { agent: 'worker' });
      assert.equal((await ok('GET', `${P}/tasks/${second.id}`)).task.status, 'in-progress');
    });
    fs.cpSync(tempRoot, kept, { recursive: true });
  });
  await withIsolatedDashboard(async ({ api }) => {
    await check('all of it is there after the next start', async () => {
      const text = JSON.stringify((await api('GET', `${P}/tasks/${id}/comments`)).body);
      assert.ok(said.length === 5 && said.every(line => text.includes(line)), `${said.filter(line => !text.includes(line))}`);
      const { notes, connections } = (await api('GET', `${P}/canvas`)).body;
      assert.deepEqual([notes.map(entry => entry.text).sort(), connections.length], [['Changed', 'Four', 'Three'], 1]);
    });
  }, { prepare: ({ tempRoot }) => { fs.cpSync(kept, tempRoot, { recursive: true }); } });
}

main().then(() => {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exitCode = failures.length ? 1 : 0;
}, (error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => fs.rmSync(root, { recursive: true, force: true }));
