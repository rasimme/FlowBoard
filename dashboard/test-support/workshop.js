'use strict';

/**
 * T-577-2: made-up projects in the situations the view beside a chat has: a design that is talked
 * about, one that is built, and one that waits for its approval. Every project stands for itself,
 * because what waits in one is shown in all of its conversations. Session keys are invented.
 */

const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { png } = require('./images.js');

const AGENT = 'worker';
const talk = name => `agent:${AGENT}:dashboard:${name}`;

const TEXT = `# Tool lending

Volunteers see at any time which tool is out, and who has it.

## Screens

### Overview

- file: [Overview](assets/D-001/overview.png)

### Shelf

- file: [Shelf](assets/D-001/shelf.png)

## Behavior

- The list shows every tool that is out.
- Late loans are red.
`;
const QUESTIONS = `
## Open questions

### How does somebody see that a tool is a replacement?

The label on the shelf still has the photo of the first one. Whoever looks for it takes the wrong tool.

- Small sign “Replacement” on the tool: it stays in sight under “Found” as well.
- Only after a tap: the shelf stays as calm as it is.
- file: [Shelf](assets/D-001/shelf.png)

Recommended: Small sign “Replacement” on the tool

### Who may extend a loan?

The member, or only a volunteer?
`;
const PARTS = ['Read the shelf plan', 'Lay out the overview', 'Build the shelf after the design', 'Put the app on the club server', 'Try it on the tablet'];

function workshop(api, { overview = png({ width: 640, height: 400, color: [80, 120, 90] }), shelf = png({ width: 640, height: 380, color: [60, 90, 150] }) } = {}) {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  /** A project of its own, bound to the conversation of the same name. */
  async function project(name, { text = TEXT, session = talk(name), agent = AGENT } = {}) {
    await ok('POST', '/projects', { name });
    if (text) {
      await ok('POST', `/projects/${name}/design`, { title: 'Tool lending', content: '# Tool lending\n\nWhich tool is out.\n' });
      const first = await ok('GET', `/projects/${name}/design/D-001`);
      for (const [filename, image] of [['overview.png', overview], ['shelf.png', shelf]]) await ok('POST', `/projects/${name}/design/D-001/assets`, { filename, contentBase64: image.toString('base64') });
      await ok('PUT', `/projects/${name}/design/D-001`, { content: text, expectedRevision: first.revision });
    }
    await ok('PUT', '/status', { agentId: agent, sessionKey: session, project: name });
    const p = {
      name, session, agent, ok, ids: [],
      topic: () => ok('GET', `/projects/${name}/design/D-001`),
      write: async change => ok('PUT', `/projects/${name}/design/D-001`, { content: change((await p.topic()).content), expectedRevision: (await p.topic()).revision }),
      task: async (title, fields = {}) => (await ok('POST', `/projects/${name}/tasks`, { title, description: 'One step.', status: 'open', ...fields })).task.id,
      get: async id => (await ok('GET', `/projects/${name}/tasks/${id}`)).task,
      act: (id, action, body = {}) => ok('POST', `/projects/${name}/tasks/${id}/${action}`, { agent, ...body }),
      claim: (id, sessionKey = session) => p.act(id, 'claim', { sessionKey }),
      report: (id, message) => p.act(id, 'checkpoint', { message }),
      complete: id => p.act(id, 'complete', text ? { design: { result: 'matches', version: 2, note: 'Seen.' } } : {}),
      approve: id => ok('POST', `/projects/${name}/tasks/${id}/approve`, { actor: 'human' }),
      build: async (id, sessionKey) => { await p.claim(id, sessionKey); await p.complete(id); },
      check: () => ok('POST', `/projects/${name}/design/D-001/check`, { agent: 'reviewer', result: 'matches', version: 2, note: 'All points, on the tablet as well.' }),
      /** The main task with five parts, all about the topic. */
      plan: async () => {
        p.main = await p.task('First usable version', { design: text ? { topic: 'D-001' } : undefined });
        for (const title of PARTS) p.ids.push(await p.task(title, { parentId: p.main }));
        return p.ids;
      },
    };
    return p;
  }
  return {
    ok, project,
    /** Two parts are done, the agent works on the third one. */
    building: async (name, options) => {
      const p = await project(name, options);
      const [one, two, three] = await p.plan();
      for (const id of [one, two]) { await p.build(id); await p.approve(id); }
      await p.claim(three);
      await p.report(three, 'Collecting and counting work. Next is the view for missing tools.');
      return p;
    },
    /** All parts are built, two of them wait in review, and the whole was compared. */
    finished: async (name, options) => {
      const p = await project(name, options);
      for (const [index, id] of (await p.plan()).entries()) { await p.build(id); if (index < 3) await p.approve(id); }
      await p.check();
      return p;
    },
    /** `use` as the `whileDown` of a restart: every version of a topic there is was made `days` ago. */
    older: days => ({ dbPath }) => {
      const db = new DatabaseSync(dbPath, { timeout: 5000 });
      try {
        const { name } = db.prepare("SELECT name FROM sqlite_master WHERE name = 'design_versions'").get() || {};
        if (!name) return false;
        for (const { rowid, created_at: at } of db.prepare('SELECT rowid, created_at FROM design_versions').all()) db.prepare('UPDATE design_versions SET created_at = ? WHERE rowid = ?').run(new Date(Date.parse(at) - days * 86400000).toISOString(), rowid);
        return true;
      } finally { db.close(); }
    },
  };
}

module.exports = { AGENT, PARTS, QUESTIONS, TEXT, talk, workshop };
