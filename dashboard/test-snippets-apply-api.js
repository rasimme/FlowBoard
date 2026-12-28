'use strict';

/**
 * POST /api/snippets/apply over HTTP (T-563): the answer says what was changed. The other
 * snippet tests call the function behind it, and did not see the route fail after the file
 * was written. With a server and an OpenClaw home of its own.
 *
 * Run: node test-snippets-apply-api.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const OWN = '# My agents\n\nJust some words, nothing of FlowBoard.\n';
const fileIn = workspace => path.join(workspace, 'AGENTS.md');

withIsolatedDashboard(async ({ api, workspace, tempRoot }) => {
  const file = fileIn(workspace);
  const { body: { files } } = await api('GET', '/snippets/status');
  const [{ id, state }] = files.filter(({ name }) => name === 'AGENTS.md');
  assert.equal(state, 'missing');

  const answer = await api('POST', '/snippets/apply', { actions: [{ id, action: 'add' }, { id: 'nobody', action: 'add' }] });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { ok, applied, skipped } = answer.body;
  assert.deepEqual([ok, applied.map(entry => entry.action), skipped.map(entry => entry.reason)], [true, ['add'], ['not-found']]);
  const now = fs.readFileSync(file, 'utf8');
  assert.ok(now.startsWith(OWN.trimEnd()) && now.length > OWN.length, 'the snippet was added');
  const backup = fs.readdirSync(path.dirname(file)).filter(name => name.startsWith('AGENTS.md.'));
  assert.equal(backup.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), backup[0]), 'utf8'), OWN);
  assert.ok(file.startsWith(tempRoot));

  assert.equal((await api('POST', '/snippets/apply', {})).status, 400);
  console.log('ok - snippets are applied, and the answer says so');
}, { prepare: ({ workspace }) => fs.writeFileSync(fileIn(workspace), OWN) }).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
