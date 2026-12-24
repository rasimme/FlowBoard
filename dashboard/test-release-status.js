'use strict';

/**
 * T-542-1: claiming or starting a held task again keeps the remembered status,
 * so a release returns the task to where it was before the first claim and
 * never leaves it in progress without an owner.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-release-status-'));
process.env.OPENCLAW_WORKSPACE = tmp;

const hzl = require('./hzl-service.js');

const PROJECT = 'release-status';
let pass = 0, fail = 0;
function check(actual, expected, msg) {
  if (actual === expected) { pass++; console.log(`  ok - ${msg}`); }
  else { fail++; console.log(`  not ok - ${msg} (expected ${expected}, got ${actual})`); }
}

const task = (status, extra = {}) => hzl.createTask(PROJECT, { title: `from ${status}`, status, ...extra }).id;
const status = id => hzl.getTask(PROJECT, id).status;
const claim = (id, agent) => hzl.claimTask(PROJECT, id, { agent });
const release = (id, agent) => hzl.releaseTask(PROJECT, id, { agent });
const start = agent => hzl.workflowStart(PROJECT, { agent });

// Test-only access to the projection: a lease that ran out, and a row written
// by a release before this fix.
function patchRow(id, sql, value) {
  hzl.getCacheDb().prepare(`UPDATE tasks_current SET ${sql} WHERE task_id = ?`).run(value, hzl.getTaskUlid(PROJECT, id));
}
const expireLease = id => patchRow(id, 'lease_until = ?', new Date(Date.now() - 60000).toISOString());
const storePrevious = (id, previous) => patchRow(id, "metadata = json_set(metadata, '$.flowboard.previousStatus', ?)", previous);

async function main() {
  await hzl.init(path.join(tmp, 'fb.db'));
  hzl.createProject(PROJECT, 'release status');

  for (const before of ['open', 'backlog']) {
    const again = task(before);
    claim(again, `claimer-${before}`);
    claim(again, `claimer-${before}`);
    claim(again, `claimer-${before}`);
    release(again, `claimer-${before}`);
    check(status(again), before, `claimed three times, released: back to ${before}`);

    const started = task(before, { priority: 'critical' });
    claim(started, `starter-${before}`);
    check(start(`starter-${before}`).resumed?.id, started, `workflows/start resumes the ${before} task`);
    start(`starter-${before}`);
    release(started, `starter-${before}`);
    check(status(started), before, `started again twice, released: back to ${before}`);

    const taken = task(before);
    claim(taken, 'first-owner');
    expireLease(taken);
    claim(taken, 'second-owner');
    claim(taken, 'second-owner');
    release(taken, 'second-owner');
    check(status(taken), before, `taken over after an expired lease, released: back to ${before}`);
  }

  const stored = task('backlog');
  claim(stored, 'owner-stored');
  storePrevious(stored, 'in-progress');
  release(stored, 'owner-stored');
  check(status(stored), 'open', 'a stored "in-progress" releases to open');

  const reclaimed = task('open');
  claim(reclaimed, 'owner-reclaimed');
  storePrevious(reclaimed, 'in-progress');
  claim(reclaimed, 'owner-reclaimed');
  release(reclaimed, 'owner-reclaimed');
  check(status(reclaimed), 'open', 'a stored "in-progress" survives no further claim');

  const manual = task('open');
  hzl.updateTask(PROJECT, manual, { status: 'in-progress' });
  claim(manual, 'owner-manual');
  release(manual, 'owner-manual');
  check(status(manual), 'open', 'in progress without owner before the first claim: released to open');

  const rejected = task('backlog');
  claim(rejected, 'owner-rejected');
  hzl.completeTask(PROJECT, rejected, { agent: 'owner-rejected' });
  hzl.rejectTask(PROJECT, rejected, { actor: 'reviewer', reason: 'redo' });
  claim(rejected, 'owner-rejected');
  release(rejected, 'owner-rejected');
  check(status(rejected), 'backlog', 'sent back from review, claimed again, released: back to backlog');

  const parent = task('backlog');
  const sub = task('backlog', { parentId: parent });
  claim(sub, 'owner-sub');
  hzl.recalcParentStatus(PROJECT, parent);
  claim(sub, 'owner-sub');
  release(sub, 'owner-sub');
  hzl.recalcParentStatus(PROJECT, parent);
  check(status(sub), 'backlog', 'released subtask is back in backlog');
  check(status(parent), 'backlog', 'its parent does not stay in progress');

  const ownerless = hzl.listTasks(PROJECT).filter(t => t.status === 'in-progress' && !t.claimedAt);
  check(ownerless.length, 0, 'no task is left in progress without an owner');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
