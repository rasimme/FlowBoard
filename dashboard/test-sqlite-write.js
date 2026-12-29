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
const migrations = require('./migrations.js');
const { keepStatementsUsable, lockBeforeWrites, writeLocked } = require('./sqlite-write.js');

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

  check('the same for every write prepared on a connection, also for one that is kept or returns a row', () => {
    const mine = new Database(file);
    try {
      mine.exec('PRAGMA busy_timeout=20');
      lockBeforeWrites(mine);
      const kept = mine.prepare('INSERT INTO t VALUES (?) RETURNING k');
      for (const way of ['run', 'get', 'all']) {
        assert.throws(() => whileLocked(() => kept[way](way)), /locked/);
        mine.exec('BEGIN IMMEDIATE');
        mine.exec('COMMIT');
      }
      assert.deepEqual([kept.get('g').k, kept.all('l').map(({ k }) => k)], ['g', ['l']]);
      assert.deepEqual(other.prepare("SELECT k FROM t WHERE k IN ('g', 'l') ORDER BY k").all().map(({ k }) => k), ['g', 'l'], 'another connection sees them');
      whileLocked(() => mine.prepare('SELECT COUNT(*) FROM t').get()); // reading does not wait
    } finally { mine.close(); }
  });

  meta.init(db);
  meta.ensureSessionProjectsSchema?.();
  check('the metadata tables are no reason to wait for a lock at the start', () => whileLocked(() => meta.init(db)));
  const journal = { importId: 'i', targetName: 'x', bundleDigest: 'd' };
  const at = { project: 'p', taskId: 'T-001', agentId: 'a', action: 'claim' };
  const writes = {
    setSetting: () => meta.setSetting('k', 'v'),
    'setSetting, removing': () => meta.setSetting('k', null),
    upsertProject: () => meta.upsertProject('p', { displayName: 'P' }),
    updateProjectMeta: () => meta.updateProjectMeta('p', { displayName: 'Q' }),
    createProjectImportJournal: () => meta.createProjectImportJournal(journal),
    updateProjectImportJournal: () => meta.updateProjectImportJournal(journal.importId, { state: 'FAILED' }),
    deleteProjectMeta: () => meta.deleteProjectMeta('p'),
    restoreProjectMeta: () => meta.restoreProjectMeta('p'),
    touchAgentLastSeen: () => meta.touchAgentLastSeen('a'),
    touchExistingAgentLastSeen: () => meta.touchExistingAgentLastSeen('a'),
    setAgentActiveProject: () => meta.setAgentActiveProject('a', 'p'),
    clearAgentActiveProject: () => meta.clearAgentActiveProject('a'),
    setSessionActiveProject: () => meta.setSessionActiveProject('a', 's', 'p'),
    touchSessionLastSeen: () => meta.touchSessionLastSeen('a', 's'),
    deleteSessionProjectRow: () => meta.deleteSessionProjectRow('a', 's'),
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
  check('a migration: the same', () => {
    const [last] = migrations.migrations.filter(({ filesystem }) => !filesystem).slice(-1);
    const applied = db.prepare('INSERT OR IGNORE INTO flowboard_migrations (id, name, applied_at) VALUES (?, ?, ?)');
    for (const { id, name } of migrations.migrations) if (id !== last.id) applied.run(id, name, 'x');
    const run = () => migrations.runPending(db, { fbMeta: meta });
    assert.throws(() => whileLocked(run), /locked/);
    commits();
    run();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM flowboard_migrations WHERE id = ?').get(last.id).n, 1);
  });
  check('a kept statement works again after an error, for whoever uses it next (T-552)', () => {
    const mine = new Database(file);
    try {
      mine.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, data TEXT NOT NULL CHECK (json_valid(data)))');
      keepStatementsUsable(mine);
      lockBeforeWrites(mine);
      const deep = '['.repeat(1100) + ']'.repeat(1100);
      const insert = 'INSERT INTO events (data) VALUES (?)';
      const write = mine.prepare(`${insert} RETURNING id`);
      const writes = { get: write, all: write, run: mine.prepare(insert) }; // as hzl-core does
      const read = mine.prepare("SELECT json_extract(?, '$[0]') AS v");
      for (const way of ['get', 'all', 'run']) {
        for (let again = 0; again < 2; again += 1) {
          assert.throws(() => writes[way][way](deep), { code: 'SQLITE_CONSTRAINT_CHECK' }, 'the error itself is not hidden');
          writes[way][way]('1');
          if (way === 'run') continue; // nobody runs a query
          assert.throws(() => read[way](deep), /malformed JSON/);
          assert.equal([read[way]('[7]')].flat()[0].v, 7);
        }
      }
      assert.equal(other.prepare('SELECT COUNT(*) AS n FROM events').get().n, 6, 'another connection sees what was right');
      // In a transaction of the caller, taken back and then tried again.
      mine.exec('BEGIN IMMEDIATE');
      write.get('2');
      assert.throws(() => write.get(deep));
      mine.exec('ROLLBACK');
      mine.exec('BEGIN IMMEDIATE');
      write.get('3');
      mine.exec('COMMIT');
      assert.equal(other.prepare('SELECT COUNT(*) AS n FROM events').get().n, 7);
    } finally { mine.close(); }
  });
  check('a value that ends the process in the driver is an error (T-552)', () => {
    const mine = new Database(':memory:');
    try {
      keepStatementsUsable(mine);
      const one = mine.prepare('SELECT ? AS v');
      const two = mine.prepare('SELECT ? AS v, ? AS w');
      for (const way of ['run', 'get', 'all', 'iterate']) {
        for (const value of [true, false, [true], {}, { a: 1 }, new Date(), Buffer.from('a')]) assert.throws(() => one[way](value), TypeError);
        for (const value of [true, false]) assert.throws(() => two[way]('x', value), TypeError);
      }
      assert.deepEqual([one.get('x').v, one.get(['y']).v, one.get(undefined).v, one.all(5)[0].v], ['x', 'y', null, 5]);
      const named = mine.prepare('SELECT @a AS v');
      assert.equal(named.get({ a: 'n' }).v, 'n');
      assert.throws(() => named.get({ a: true }), TypeError);
      // What stands in quotes or in a comment is no parameter (T-559).
      const quoted = mine.prepare(`SELECT @a AS "why?", 'really?' AS b -- sure?`);
      assert.deepEqual([quoted.get({ a: 'n' })['why?'], quoted.get({ a: 'n' }).b], ['n', 'really?']);
      assert.throws(() => mine.prepare("SELECT ? AS v, ':a' AS w").get({ a: 1 }), TypeError);
      assert.throws(() => mine.prepare("SELECT ':a' AS v").get({ a: 1 }), TypeError);
    } finally { mine.close(); }
  });
  check('a closed database is an error, not the end of the process', () => {
    const closed = new Database(file);
    closed.close();
    assert.throws(() => writeLocked(closed, () => {}));
  });
  console.log(`\n${passed} passed`);
} finally {
  db.close();
  other.close();
  fs.rmSync(root, { recursive: true, force: true });
}
