'use strict';

/**
 * T-559: a deleted project takes no changes, whatever way they come in, right after deleting
 * it and after a restart, and restoring it brings back what was there. If its tasks could not
 * be archived, the answer says what to do.
 *
 * Run: node test-deleted-projects.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-deleted-projects-'));
let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ok - ${name}`); } catch (e) { fail++; console.log(`  not ok - ${name}\n     ${e.stack.split('\n').slice(0, 14).join('\n     ')}`); }
}

const P = '/projects/demo';
const T = `${P}/tasks`;

function client({ api }) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  return {
    ok,
    add: async (title, more) => (await ok('POST', T, { title, description: 'x', status: 'open', ...more })).task.id,
    remove: async () => {
      await ok('PUT', P, { archived: true });
      return ok('DELETE', `${P}?confirm=demo&hardDelete=true`);
    },
  };
}

/** All there is of the databases and files, except for who was seen when and refused writes. */
function everything({ dbPath, cacheDbPath, projectsDir }) {
  const said = {};
  for (const file of [dbPath, cacheDbPath]) {
    const db = new Database(file, { readonly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'task_search%'").all();
    for (const { name } of tables) {
      if (!/agents|rejected_writes|sequence/.test(name)) said[name] = JSON.stringify(db.prepare(`SELECT * FROM ${name}`).all());
    }
    db.close();
  }
  said.files = fs.readdirSync(projectsDir, { recursive: true }).filter(name => !name.startsWith('.audit')).sort();
  return said;
}

const TOPIC = '# Loans\n\nGoal.\n\n## Open questions\n\n### Who?\n\nSomebody.\n';

async function run() {
  const kept = path.join(root, 'kept');
  const ids = {};
  let writes;
  let before;
  const refusesAll = async (server) => {
    const state = everything(server);
    const taken = [];
    for (const [method, url, body] of writes) {
      const { status, body: answer } = await server.api(method, url, body);
      if (status !== 404 || answer?.error !== 'Project not found') taken.push(`${method} ${url}: ${status} ${JSON.stringify(answer)?.slice(0, 80)}`);
    }
    assert.deepEqual(taken, []);
    assert.deepEqual(everything(server), state, 'nothing was written');
  };
  const read = async ({ ok }) => ({
    tasks: (await ok('GET', `${T}?includeArchived=true`)).tasks.sort((a, b) => a.id.localeCompare(b.id)),
    comments: (await ok('GET', `${T}/${ids.task}/comments`)).comments,
    canvas: await ok('GET', `${P}/canvas`),
    file: (await ok('GET', `${P}/files/context/note.md`)).content,
  });

  await withIsolatedDashboard(async (server) => {
    const { ok, add, remove } = client(server);
    await ok('POST', '/projects', { name: 'demo' });
    await ok('POST', '/projects', { name: 'other' });
    await ok('POST', `${P}/design`, { title: 'Loans', content: TOPIC });
    await ok('PUT', `${P}/files/context/note.md`, { content: 'Before' });
    ids.task = await add('Open', { spec: '# Spec', design: { topic: 'D-001' } });
    ids.second = await add('Second');
    ids.held = await add('Held');
    await ok('POST', `${T}/${ids.held}/claim`, { agent: 'worker' });
    ids.review = await add('In review');
    for (const action of ['claim', 'complete']) await ok('POST', `${T}/${ids.review}/${action}`, { agent: 'other' });
    const { note } = await ok('POST', `${P}/canvas/notes`, { text: 'One' });
    const { note: other } = await ok('POST', `${P}/canvas/notes`, { text: 'Two' });
    const { session } = await ok('POST', '/specify/sessions', { project: 'demo', agentId: 'writer', origin: 'chat' });
    await ok('POST', `/specify/sessions/${session.id}/answer`, {
      action: 'proposal', summary: 's', specContent: '# Spec', taskStructure: 'Single task', taskBreakdown: [{ title: 'Specified' }],
    });

    const one = `${T}/${ids.task}`;
    const held = `${T}/${ids.held}`;
    const worker = { agent: 'worker' };
    writes = [
      ['POST', T, { title: 'New' }],
      ['PUT', one, { title: 'Changed' }],
      ['PUT', one, { status: 'open' }],
      ['DELETE', one],
      ['DELETE', `${T}/trash`, { confirmation: 'empty-trash' }],
      ['POST', `${one}/comment`, { message: 'Hello', author: 'human' }],
      ['POST', `${one}/comment`, { message: 'Why?', author: 'human', kind: 'question' }],
      ['POST', `${one}/move`, { toProject: 'other' }],
      ['POST', `${one}/parent`, { parentId: ids.second }],
      ['POST', `${one}/claim`, worker],
      ['POST', `${one}/route`, worker],
      ['POST', `${one}/structure-review`, {}],
      ['POST', `${one}/stuck-indicator/clear`, {}],
      ['POST', `${one}/deviation/screenshots`, { ...worker, screenshots: [] }],
      ['POST', `${held}/checkpoint`, { ...worker, message: 'Half' }],
      ['POST', `${held}/release`, worker],
      ['POST', `${held}/complete`, worker],
      ['POST', `${T}/${ids.review}/approve`, { actor: 'human' }],
      ['POST', `${T}/${ids.review}/reject`, { actor: 'human', reason: 'No' }],
      ['POST', `${P}/specs/${ids.second}`, { content: 'x' }],
      ['PUT', `${P}/specs/${ids.task}`, { content: 'x', expectedVersion: 'x' }],
      ['PUT', `${P}/files/context/note.md`, { content: 'After' }],
      ['DELETE', `${P}/files/context/note.md`],
      ['POST', `${P}/files/context`, { filename: 'new.md', content: 'x' }],
      ['POST', `${P}/sessions`, { ...worker, summary: 'Done' }],
      ['POST', `${P}/canvas/notes`, { text: 'Three' }],
      ['PUT', `${P}/canvas/notes/${note.id}`, { text: 'Changed' }],
      ['DELETE', `${P}/canvas/notes/${note.id}`],
      ['DELETE', `${P}/canvas/notes/batch`, { noteIds: [note.id], confirmation: 'delete-notes' }],
      ['POST', `${P}/canvas/connections`, { from: note.id, to: other.id }],
      ['POST', `${P}/design`, { title: 'Another' }],
      ['PUT', `${P}/overview`, { preset: 'default' }],
      ['PUT', `${P}/github`, { repo: 'owner/name' }],
      ...['start', 'handoff', 'delegate'].map(what => ['POST', `/workflows/${what}`, { ...worker, project: 'demo', fromTaskId: ids.held, title: 'Next' }]),
    ];
    before = await read({ ok });
    await remove();
    await check('right after deleting it: every write is a 404, and nothing changes', () => refusesAll(server));
    await check('a proposal that waited for it creates nothing', async () => {
      const state = everything(server);
      const answer = await server.api('POST', `/specify/sessions/${session.id}/confirm`, { approved: true });
      assert.deepEqual([answer.status, answer.body.error], [400, 'Project not found']);
      assert.deepEqual(everything(server), state);
    });
    await check('its own routes answer as before', async () => {
      const answers = [];
      for (const [method, url, body] of [['PUT', P, { displayName: 'x' }], ['POST', `${P}/heal`], ['DELETE', `${P}?confirm=demo&hardDelete=true`]]) {
        const { status, body: { error } } = await server.api(method, url, body);
        answers.push([status, /deleted|deactivated/.test(error)]);
      }
      assert.deepEqual(answers, [[404, true], [404, true], [409, true]]);
    });
    fs.cpSync(server.tempRoot, kept, { recursive: true });
  });

  await withIsolatedDashboard(async (server) => {
    const { ok, add, remove } = client(server);
    await check('and after a restart', () => refusesAll(server));
    await check('restored it is as before, and takes changes again', async () => {
      assert.equal((await ok('POST', `${P}/restore`)).warnings, undefined);
      assert.deepEqual(await read({ ok }), before);
      await ok('POST', `${T}/${ids.task}/comment`, { message: 'Hello', author: 'human' });
      await ok('PUT', `${T}/${ids.task}`, { title: 'Changed' });
    });
    await check('if its tasks cannot be archived, they stay as they are, take nothing either, and the warning says what helps', async () => {
      const found = async () => (await ok('GET', '/search?q=Findable')).tasks.map(({ id }) => id);
      const id = await add('Findable');
      await ok('POST', `${T}/${id}/claim`, { agent: 'finder' });
      const db = new Database(server.dbPath);
      db.exec("CREATE TRIGGER stop BEFORE INSERT ON events WHEN NEW.type = 'task_archived' BEGIN SELECT RAISE(ABORT, 'stopped'); END");
      let warnings;
      try { ({ warnings } = await remove()); } finally { db.exec('DROP TRIGGER stop'); db.close(); }
      assert.match(warnings.join(), /^archive tasks: .*see the log.*search.*restore the project and delete it again/i);
      assert.equal((await server.api('POST', `${T}/${id}/checkpoint`, { agent: 'finder', message: 'Half' })).status, 404);
      assert.equal((await server.api('POST', '/workflows/start', { agent: 'finder', project: 'demo' })).status, 404);
      assert.deepEqual(await found(), [id], 'or the warning is not needed');
      await ok('POST', `${P}/restore`);
      assert.equal((await remove()).warnings, undefined);
      assert.deepEqual(await found(), []);
    });
  }, { prepare: ({ tempRoot }) => { fs.cpSync(kept, tempRoot, { recursive: true }); } });
}

run().catch((e) => { fail++; console.error(e); }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
