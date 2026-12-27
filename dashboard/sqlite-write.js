'use strict';

/**
 * Run `work`, which writes with prepared statements, with `db` locked for writing first (T-543-30).
 *
 * A prepared write that is refused because the database is locked stays open in the driver until
 * it is collected as garbage. Until then no transaction on that connection can commit ("SQL
 * statements in progress"), whatever it is about. A refused BEGIN IMMEDIATE leaves nothing open.
 * Inside a transaction of the caller its lock counts, so that one has to begin like this as well.
 */
function writeLocked(db, work) {
  if (db.inTransaction) return work();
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

module.exports = { writeLocked };
