'use strict';

/**
 * T-576: comparisons with a whole design topic and approvals of it, which belong to no
 * task. They lie in flowboard.db beside the versions of the topics, for the same reasons
 * (design-versions.js), and like those under the name of the project: they are there again
 * when a deleted project is restored, and a new one of that name does not see them.
 *
 * Nothing is replaced: the newest of each kind counts, and an approval that was taken back
 * stays as such. FlowBoard 5.4.3 does not know the table and leaves it alone.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS design_reviews (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project      TEXT NOT NULL,
  topic        TEXT NOT NULL,
  kind         TEXT NOT NULL,
  version      INTEGER NOT NULL,
  result       TEXT,
  compared     INTEGER,
  author       TEXT,
  note         TEXT,
  created_at   TEXT NOT NULL,
  withdrawn_at TEXT,
  withdrawn_by TEXT
)`;
// kind:     'check' or 'approval'.
// result:   of a check, 'matches' or 'deviates'.
// compared: of an approval: did a comparison of this very state come before it?

const checkOf = ({ version, result, author, note, created_at: at }) => ({ version, result, task: null, agent: author, at, note: note || '' });
const approvalOf = ({ version, author, created_at: at, compared }) => ({ version, by: author, at, compared: Boolean(compared) });

/**
 * @param {object} deps
 * @param {object} deps.versions from createDesignVersions
 * @param {() => object} deps.getDb the connection it uses
 */
function createDesignReviews({ versions, getDb }) {
  const { withDb, inTransaction, rows } = versions.database;
  const last = new Map(); // project -> the last answer, for a moment when the database cannot be asked

  function insert(db, { project, topic, kind, version, result = null, compared = null, author = null, note = null, at }) {
    db.exec(SCHEMA);
    db.prepare('INSERT INTO design_reviews (project, topic, kind, version, result, compared, author, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(project, topic, kind, version, result, compared === null ? null : Number(compared), author, note, at);
  }

  return {
    /** Topic -> `{ check, approval }`, each null if there is none. */
    of(project) {
      try {
        const found = withDb(false, db => rows(db, `SELECT * FROM design_reviews WHERE id IN
          (SELECT max(id) FROM design_reviews WHERE project = ? GROUP BY topic, kind)`, project));
        const topics = new Map();
        for (const row of found) {
          if (!topics.has(row.topic)) topics.set(row.topic, { check: null, approval: null });
          if (row.kind === 'check') topics.get(row.topic).check = checkOf(row);
          else if (!row.withdrawn_at) topics.get(row.topic).approval = approvalOf(row);
        }
        last.set(project, topics);
        return topics;
      } catch (error) {
        if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
        return last.get(project) || new Map();
      }
    },

    /** Was this version compared or approved? Then no edit of the file takes its place. */
    holdsVersion: (project, topic, version) => withDb(true, db => rows(db,
      'SELECT 1 FROM design_reviews WHERE project = ? AND topic = ? AND version = ? LIMIT 1', project, topic, version)).length > 0,

    /** @throws VERSIONS_UNAVAILABLE */
    add: review => withDb(true, db => inTransaction(db, () => insert(db, review))),
    /** The same in a transaction of the caller on this connection. */
    addWithin: review => insert(getDb(), review),

    /** Take the last approval back; `at` is when. @throws VERSIONS_UNAVAILABLE */
    withdraw: (project, topic, { by, at }) => withDb(true, db => inTransaction(db, () => db.prepare(`UPDATE design_reviews SET withdrawn_at = ?, withdrawn_by = ?
      WHERE id = (SELECT max(id) FROM design_reviews WHERE project = ? AND topic = ? AND kind = 'approval') AND withdrawn_at IS NULL`).run(at, by, project, topic))),
  };
}

module.exports = { createDesignReviews };
