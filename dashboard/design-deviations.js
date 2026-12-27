'use strict';

/**
 * T-543-17: the deviations from design topics that wait for the user: questions
 * an agent asked by completing a task with `deviates` (design-feedback.js) and
 * nobody has answered.
 *
 * They are asked for with every look of the dashboard for changes, and finding
 * them means going through all comments there are. So they are kept in memory, and
 * only events that are new since the last look are read. The events are the source:
 * nothing is ever put in here by the code that writes them.
 */

const { FINISHED, noteIn } = require('./design-feedback.js');
const { merged, storedScreenshots } = require('./design-screenshots.js');

// The id FlowBoard lists a task under whose own is shared (T-545).
const BORROWED_ID = /\.dup_/;

const parse = data => {
  try { return (typeof data === 'string' ? JSON.parse(data) : data) || {}; } catch { return {}; }
};

/**
 * @param {object} deps
 * @param {() => object} deps.getDb the connection to the events
 * @param {(taskRow: string) => object|null} deps.taskAt the task an event belongs
 *   to, as it is now: `{ project, id, title, status, trashedAt, parentStatus }`;
 *   null once it is deleted for good
 */
function createDeviations({ getDb, taskAt }) {
  let db = null;
  let seen = 0;
  let open = new Map();     // id of the question -> { id, row, at, agent, design, message, screenshots }
  let named = new Map();    // project, topic and path of a screenshot -> the checksum it was reported with first
  const nameOf = (...parts) => JSON.stringify(parts);
  const last = "SELECT max(id) AS id FROM events WHERE type = 'comment_added'";
  const news = `SELECT id, task_id, timestamp, data FROM events WHERE type = 'comment_added' AND id > ? AND id <= ?
    AND (json_extract(data, '$.kind') = 'answer' OR json_extract(data, '$.design.result') = 'deviates'
      OR json_extract(data, '$.design.screenshots') IS NOT NULL) ORDER BY id`;

  function refresh() {
    if (db !== getDb()) {
      db = getDb();
      seen = 0;
      open = new Map();
      named = new Map();
    }
    const until = Number(db.prepare(last).all()[0].id) || 0;
    if (until === seen) return;
    for (const { id, task_id: row, timestamp, data: stored } of db.prepare(news).all(seen, until)) {
      const data = parse(stored);
      const screenshots = storedScreenshots(data.design?.screenshots, data.author || null);
      for (const { path, sha } of screenshots) {
        const key = nameOf(data.design.project, data.design.topic, path);
        if (sha && !named.has(key)) named.set(key, sha);
      }
      if (data.kind === 'answer') open.delete(Number(data.questionId));
      else if (data.kind === 'question') {
        open.set(Number(id), {
          id: Number(id), row, at: timestamp, agent: data.author || null, design: data.design, message: String(data.text || ''), screenshots,
        });
      } else {
        // Screenshots that came later (T-543-23).
        const entry = open.get(Number(data.design?.deviation));
        if (entry?.row === row) entry.screenshots = merged(entry.screenshots, screenshots);
      }
    }
    seen = until;
  }

  // Why the task cannot be sent back, or null.
  function keptClosed({ status, trashedAt, parentStatus }) {
    if (trashedAt) return 'trash';
    return status === 'archived' && parentStatus === 'archived' ? 'archive' : null;
  }

  function describe({ id, row, at, agent, design, message, screenshots }, project) {
    const task = taskAt(row);
    // One that moved to another project left its topic behind.
    if (!task || task.project !== project || design.project !== project) return null;
    const { topic, version = null, scope = 'task', element = null } = design;
    return {
      id, topic, version, scope, element, agent, at,
      note: noteIn(message),
      screenshots,
      task: { id: task.id, title: task.title, status: task.status, sharesId: BORROWED_ID.test(task.id) },
      finished: FINISHED.has(task.status),
      keptClosed: keptClosed(task),
    };
  }

  return {
    /** Those of a project, the newest first. */
    list(project) {
      refresh();
      return [...open.values()].map(entry => describe(entry, project)).filter(Boolean).reverse();
    },

    /** The checksum of the image that was first reported as this screenshot, settled or not, or null (T-543-23). */
    checksumOf(project, topic, path) {
      refresh();
      return named.get(nameOf(project, topic, path)) || null;
    },

    /** One of them, or null. */
    find(project, id) {
      refresh();
      const entry = open.get(id);
      return entry ? describe(entry, project) : null;
    },
  };
}

module.exports = { createDeviations };
