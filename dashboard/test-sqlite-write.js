'use strict';

/**
 * T-543-30: a write that is refused because the database is locked leaves nothing open. The
 * driver would keep a refused prepared write until it is collected as garbage, and no
 * transaction on that connection commits before that. With the real driver.
 *
 * Run: node test-sqlite-write.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('libsql');
const meta = require('./flowboard-metadata.js');
const { writeLocked } = require('./sqlite-write.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-sqlite-write-'));
const file = path.join(root, 'cache.db');
const db = new Database(file);
const other = new Database(file);
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=20; CREATE TABLE t (k TEXT PRIMARY KEY)');
let passed = 0;
function check(message, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${message}`);
}

function whileLocked(fn) {
  other.exec('BEGIN IMMEDIATE');
  try { return fn(); } finally { other.exec('ROLLBACK'); }
}
function commits() {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec("INSERT OR REPLACE INTO t VALUES ('next')");
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* done already */ }
    throw error;
  }
}

try {
  check('a refused write leaves nothing open, and the next one is written', () => {
    const write = () => writeLocked(db, () => db.prepare("INSERT OR REPLACE INTO t VALUES ('a')").run());
    assert.throws(() => whileLocked(write), /locked/);
    commits();
    assert.equal(write().changes, 1);
  });
  check('an error in it undoes all of it', () => {
    assert.throws(() => writeLocked(db, () => {
      db.prepare("INSERT INTO t VALUES ('half')").run();
      throw new Error('stop');
    }), /stop/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t WHERE k = 'half'").get().n, 0);
    commits();
  });
  check('inside a transaction it belongs to that one', () => {
    db.exec('BEGIN IMMEDIATE');
    writeLocked(db, () => db.prepare("INSERT INTO t VALUES ('inside')").run());
    db.exec('ROLLBACK');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t WHERE k = 'inside'").get().n, 0);
  });

  meta.init(db);
  meta.ensureSessionProjectsSchema?.();
  check('the metadata tables are no reason to wait for a lock at the start', () => whileLocked(() => meta.init(db)));
  const at = { project: 'p', taskId: 'T-001', agentId: 'a', action: 'claim' };
  const writes = {
    setSetting: () => meta.setSetting('k', 'v'),
    'setSetting, removing': () => meta.setSetting('k', null),
    upsertProject: () => meta.upsertProject('p', { displayName: 'P' }),
    deleteProjectMeta: () => meta.deleteProjectMeta('p'),
    restoreProjectMeta: () => meta.restoreProjectMeta('p'),
    touchAgentLastSeen: () => meta.touchAgentLastSeen('a'),
    setAgentActiveProject: () => meta.setAgentActiveProject('a', 'p'),
    clearAgentActiveProject: () => meta.clearAgentActiveProject('a'),
    setSessionActiveProject: () => meta.setSessionActiveProject('a', 's', 'p'),
    touchSessionLastSeen: () => meta.touchSessionLastSeen('a', 's'),
    deleteSessionBindingsForProject: () => meta.deleteSessionBindingsForProject('p'),
    recordRejectedWrite: () => meta.recordRejectedWrite(at),
    resolveRejectedWrites: () => meta.resolveRejectedWrites('p', 'T-001', 'a'),
    deleteAgentRow: () => meta.deleteAgentRow('a'),
  };
  for (const [name, write] of Object.entries(writes)) {
    check(`${name}: refused while the database is locked, and then nothing is in the way`, () => {
      assert.throws(() => whileLocked(write), /locked/);
      commits();
      write();
      commits();
    });
  }
  console.log(`\n${passed} passed`);
} finally {
  db.close();
  other.close();
  fs.rmSync(root, { recursive: true, force: true });
}
