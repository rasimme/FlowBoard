'use strict';

/**
 * T-543-15: a confirmed plan is written in one step. New tasks, changed ones and a
 * row that says what this plan made are one transaction, with both databases of the
 * tasks locked: if anything fails, or the process ends, none of it is there. So there
 * is nothing to take back by hand, and no change of somebody else can get lost by it.
 *
 * Two databases cannot be committed at the same moment. The events go first and are
 * what counts, the row with them. Should the second commit not happen, the row says
 * which events are missing in the other database, and `finish` puts them there: right
 * away, with the next request about a plan, or at the next start.
 */

const { inOneStep } = require('./design-assignment.js');

const WRITE_WAIT_MS = 1000; // for a locked database: the whole server waits with it

// first_event, last_event: the events of this step, which has them all to itself.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS design_plans (
  plan        TEXT PRIMARY KEY,
  project     TEXT NOT NULL,
  topic       TEXT NOT NULL,
  version     INTEGER NOT NULL,
  chosen      TEXT NOT NULL,
  result      TEXT NOT NULL,
  first_event INTEGER NOT NULL,
  last_event  INTEGER NOT NULL,
  created_at  TEXT NOT NULL
)`;
const MARK = 'design_plans.last_event'; // in the database of the tasks: how far it is

/**
 * The driver starts a transaction of its own for every `db.transaction()`, also inside
 * one, and that fails. While `work` runs it is a savepoint instead.
 */
function withSavepoints(databases, work) {
  for (const db of databases) {
    db.transaction = (fn) => {
      const run = (...args) => {
        db.exec('SAVEPOINT design_plan');
        try {
          const result = fn(...args);
          db.exec('RELEASE design_plan');
          return result;
        } catch (error) {
          try { db.exec('ROLLBACK TO design_plan; RELEASE design_plan'); } catch { /* SQLite has given up the whole transaction */ }
          throw error;
        }
      };
      return Object.assign(run, { default: run, deferred: run, immediate: run, exclusive: run });
    };
  }
  try {
    return work();
  } finally {
    for (const db of databases) delete db.transaction; // the one of its class again
  }
}

/**
 * @param {object} deps
 * @param {object} deps.database from createDesignVersions, for reading
 * @param {() => object[]} deps.databases events first, then the tasks
 * @param {(first: number, last: number) => void} deps.applyEvents put events into the tasks
 * @param {() => void} deps.reload read all tasks again
 * @param {() => void} deps.renewWrites see hzl-service.js
 * @param {() => number} [deps.now] for tests
 */
function createPlanStore({ database: { withDb, rows }, databases, applyEvents, reload, renewWrites, now = Date.now }) {
  const lastEvent = db => Number(db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM events').all()[0].id);
  const setMark = (db, id) => db.prepare('INSERT OR REPLACE INTO hzl_local_meta (key, value) VALUES (?, ?)').run(MARK, String(id));
  const markOf = db => db.prepare('SELECT value FROM hzl_local_meta WHERE key = ?').all(MARK)[0]?.value;

  const read = planId => withDb(true, db => rows(db, 'SELECT * FROM design_plans WHERE plan = ?', planId)[0] || null);

  /**
   * Do what the second database missed. The mark is there from the first start on. A
   * database without it is not the one the plans were written to: what they made is a
   * small part of what it lacks, so nothing is put in, and it counts from here on.
   *
   * A mark beyond the last event is that of a newer flowboard.db, which was put back to
   * an older state without the other file. The next plans get numbers below it, so it is
   * lowered first, or they would never be completed.
   */
  function finish() {
    const [events, tasks] = databases();
    const lastPlanned = () => Number(withDb(true, db => rows(db, 'SELECT MAX(last_event) AS id FROM design_plans')[0]?.id) || 0);
    if (markOf(tasks) === undefined) {
      const last = lastPlanned();
      if (last) console.warn('[design] the tasks of confirmed plans are not completed: flowboard-cache.db is new or from before them, see docs/project-mode/hzl.md');
      inOneStep([tasks], WRITE_WAIT_MS, () => setMark(tasks, last));
      return;
    }
    // Events can also be missing because their tasks were removed for good. Then the plans still know them.
    if (Number(markOf(tasks)) > lastEvent(events) && Number(markOf(tasks)) > lastPlanned()) {
      const highest = Math.max(lastEvent(events), lastPlanned());
      inOneStep([tasks], WRITE_WAIT_MS, () => setMark(tasks, highest));
      console.warn(`[design] flowboard.db is older than flowboard-cache.db; plans count from event ${highest} on, see docs/project-mode/hzl.md`);
    }
    const missing = withDb(true, db => rows(db, 'SELECT first_event, last_event FROM design_plans WHERE last_event > ? ORDER BY last_event', Number(markOf(tasks))));
    for (const { first_event: first, last_event: last } of missing) {
      inOneStep([tasks], WRITE_WAIT_MS, () => {
        if (Number(markOf(tasks)) >= last) return; // somebody else was faster
        applyEvents(Number(first), Number(last));
        setMark(tasks, last);
      });
      console.warn(`[design] a confirmed plan was completed from its events ${first} to ${last}`);
    }
    if (missing.length) reload();
  }

  return {
    finish,

    /** What a confirmed plan made: `{ project, topic, version, chosen, result }`, or null. */
    find(planId) {
      const row = read(planId);
      return row && { project: row.project, topic: row.topic, version: row.version, chosen: JSON.parse(row.chosen), result: JSON.parse(row.result) };
    },

    /**
     * Run `work` and note what it returns, all of it or nothing. Synchronous. Throws if
     * nothing was written, with `unknown` if that cannot be told; `undo` has made the
     * memory follow the database then. After it, `finish` does what may be missing.
     */
    write({ planId, project, topic, version, chosen }, work, undo) {
      const both = databases();
      const [events, tasks] = both;
      let result;
      try {
        inOneStep(both, WRITE_WAIT_MS, () => withSavepoints(both, () => {
          const first = lastEvent(events) + 1;
          result = work();
          const last = lastEvent(events);
          events.exec(SCHEMA);
          events.prepare('INSERT INTO design_plans (plan, project, topic, version, chosen, result, first_event, last_event, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(planId, project, topic, version, JSON.stringify(chosen), JSON.stringify(result), first, last, new Date(now()).toISOString());
          setMark(tasks, last);
        }));
      } catch (error) {
        console.warn('[design] plan not written in one step:', error.message);
        try { renewWrites(); } catch (again) { console.warn('[design] event writes not renewed:', again.message); }
        let saved = false;
        let unknown = false;
        try { saved = Boolean(read(planId)); } catch { unknown = true; }
        if (!saved) {
          undo();
          throw Object.assign(error, { unknown });
        }
        // The first commit happened, and that is the one that counts.
      }
      return result;
    },
  };
}

module.exports = { createPlanStore };
