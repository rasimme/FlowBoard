'use strict';

// T-534: hzl-core getByTaskId caps at 1000 events per call. getProjectHistory
// and getStatusEvents must page through it so nothing past the cap is lost.

const os = require('node:os');
const path = require('node:path');
process.env.OPENCLAW_WORKSPACE = path.join(os.tmpdir(), 'flowboard-test-workspace-hzl-taskid-pagination');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const hzl = require('./hzl-service.js');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-t534-'));
  try {
    await hzl.init(path.join(dir, 'flowboard.db'));
    hzl.createProject('t534');
    const task = hzl.createTask('t534', { title: 'long-lived', status: 'open' });
    const COMMENTS = 1100;
    let statusChanges = 0;
    const flip = ['in-progress', 'open'];
    for (let i = 1; i <= COMMENTS; i++) {
      hzl.addComment('t534', task.id, { message: `comment ${i}`, author: 'tester' });
      if (i % 300 === 0 || i === COMMENTS) {
        hzl.updateTask('t534', task.id, { status: flip[statusChanges % 2] });
        statusChanges++;
      }
    }
    const total = hzl.getEventsDb().prepare('SELECT COUNT(*) AS c FROM events').get().c;
    assert.ok(total > 1000, `fixture must exceed the store cap (got ${total})`);

    const history = hzl.getProjectHistory('t534');
    const comments = history.filter((h) => /^comment \d+$/.test(String(h.text ?? h.message ?? h.body ?? '')));
    assert.equal(history.length >= COMMENTS, true, `history has ${history.length} entries`);
    assert.equal(comments.length, COMMENTS, 'every comment is returned');
    assert.equal(String(comments[COMMENTS - 1].text ?? comments[COMMENTS - 1].message ?? comments[COMMENTS - 1].body), `comment ${COMMENTS}`);
    const ids = history.map((h) => h._eventRowId);
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'history stays in event order');
    assert.equal(new Set(ids).size, ids.length, 'no event is returned twice');
    console.log(`  ✅ getProjectHistory returns all ${COMMENTS} comments past the 1000-event cap`);

    const events = hzl.getStatusEvents('t534', task.id);
    const statusEvents = events.filter((e) => e.event === 'status_changed');
    const expectedStatus = hzl.getEventsDb().prepare("SELECT COUNT(*) AS c FROM events WHERE type = 'status_changed'").get().c;
    assert.ok(expectedStatus >= statusChanges);
    assert.equal(statusEvents.length, expectedStatus, 'every status change is returned, including those after event 1000');
    const stamps = events.map((e) => e.timestamp);
    assert.deepEqual(stamps, [...stamps].sort(), 'status events stay in order');
    assert.equal(events.some((e) => e.event === 'comment_added'), false);
    console.log(`  ✅ getStatusEvents returns all ${expectedStatus} status changes (${total} events total)`);
    console.log('PASS test-hzl-taskid-pagination');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
