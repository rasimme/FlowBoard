'use strict';

/**
 * Run `work`, which writes with prepared statements, with `db` locked for writing first (T-543-30).
 *
 * A prepared write that is refused because the database is locked stays open in the driver until
 * it is collected as garbage, or for good if somebody keeps the statement. Until then no
 * transaction on that connection can commit ("SQL statements in progress"), and what a single write
 * reports as done is not in the file: it is undone later without a word. A refused BEGIN IMMEDIATE
 * of `exec` leaves nothing open. Inside a transaction of the caller its lock counts, so that one
 * has to begin with IMMEDIATE as well, and must not go on after an error in here.
 */
function writeLocked(db, work) {
  if (db.open && db.inTransaction) return work(); // asked when closed, the driver ends the process
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* SQLite has already done it */ }
    throw error;
  }
}

const WRITES = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;

/**
 * Make every write that is prepared on `db` from now on take the lock first, also those of
 * hzl-core, which prepares its own on the same connection and keeps them.
 *
 * Not covered, and used nowhere in the running server: `iterate`, and writes that begin with a
 * comment or `WITH`. Such a write needs `writeLocked` around it.
 */
function lockBeforeWrites(db) {
  const { prepare } = db;
  db.prepare = (sql) => {
    const statement = prepare.call(db, sql);
    if (!WRITES.test(sql)) return statement;
    for (const way of ['run', 'get', 'all']) {
      const original = statement[way];
      statement[way] = (...values) => writeLocked(db, () => original.apply(statement, values));
    }
    return statement;
  };
}

const NAMED = /[@:$][A-Za-z_]\w*/;

/**
 * Refuse what ends the whole process in the driver instead of raising an error (libsql 0.5.29):
 * a boolean, and an object as the only value of a statement without named parameters.
 */
function assertBindable(sql, values) {
  const [only] = values;
  let bound = values.flat();
  if (values.length === 1 && only !== null && typeof only === 'object' && !Array.isArray(only)) {
    if (!NAMED.test(sql) || sql.includes('?')) throw new TypeError('An object cannot be stored as a value in the database');
    bound = Object.values(only);
  }
  if (bound.some(value => typeof value === 'boolean')) throw new TypeError('A boolean cannot be stored as a value in the database');
}

/**
 * Make every statement that is prepared on `db` from now on survive an error, also those that
 * hzl-core keeps (T-552). After an error in `get` the driver answers each later use of the same
 * statement with that error, whatever the values. So the next use gets a new one. The error
 * itself is passed on. Modes such as `pluck` or `raw` are not carried over; nobody keeps such
 * a statement.
 */
function keepStatementsUsable(db) {
  const { prepare } = db;
  db.prepare = (sql) => {
    const statement = prepare.call(db, sql);
    const driver = Object.getPrototypeOf(statement);
    let current = statement;
    let failed = false;
    const usable = () => {
      if (failed) {
        current = prepare.call(db, sql);
        failed = false;
      }
      return current;
    };
    for (const way of ['run', 'get', 'all']) {
      statement[way] = (...values) => {
        assertBindable(sql, values);
        const target = usable();
        try {
          return driver[way].apply(target, values);
        } catch (error) {
          failed = true;
          throw error;
        }
      };
    }
    statement.iterate = (...values) => {
      assertBindable(sql, values);
      return driver.iterate.apply(usable(), values);
    };
    return statement;
  };
}

module.exports = { keepStatementsUsable, lockBeforeWrites, writeLocked };
