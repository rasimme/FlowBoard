'use strict';

/**
 * T-548: flowboard-cache.db is gone or empty although flowboard.db has a history.
 *
 * FlowBoard would start with an empty board then, and everything written from there on
 * would stand beside the history instead of continuing it. It does not rebuild the file
 * from the events, because that loses data: the project registry, bindings, settings and
 * queued deliveries are only in the cache, and so is a part of the tasks (ended claims,
 * and what a restored project sets back). So it refuses to work until the files are back.
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const Database = require('libsql');

// Opened by URI: only that is really read-only in this driver, which ignores `readonly`.
function read(file, sql, ...values) {
  const db = new Database(`${pathToFileURL(file).href}?mode=ro`);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return db.prepare(sql).all(...values);
  } catch (error) {
    if (/no such table/.test(error.message)) return []; // an empty file, or never used
    throw error;
  } finally {
    db.close();
  }
}

/** Whether a cache without tasks is one that was made anew beside these events. */
function isNew(cachePath, eventsPath) {
  // A board whose tasks are all deleted for good has no events of them either.
  const [first] = read(eventsPath, "SELECT json_extract(data, '$.project') AS project FROM events WHERE type = 'task_created' ORDER BY id LIMIT 1");
  // It knows the project if only the very first task did not reach it, because of a crash.
  return Boolean(first) && read(cachePath, 'SELECT 1 FROM projects WHERE name = ?', first.project).length === 0;
}

/**
 * Throws CACHE_DATABASE_LOST if the cache lacks what the events are about. Changes no data;
 * reading can leave an empty -wal and a -shm file. A normal start costs one lookup of one row, however many events there are.
 */
function assertCacheNotLost(eventsPath, cachePath) {
  if (eventsPath === cachePath || !fs.existsSync(eventsPath)) return;
  const exists = fs.existsSync(cachePath);
  if (exists && read(cachePath, 'SELECT 1 FROM tasks_current LIMIT 1').length > 0) return;
  if (exists ? !isNew(cachePath, eventsPath) : read(eventsPath, 'SELECT 1 FROM events LIMIT 1').length === 0) return;

  const [cache, events] = [path.basename(cachePath), path.basename(eventsPath)];
  const state = exists ? 'has no tasks' : 'is missing';
  throw Object.assign(new Error(
    `FlowBoard is locked: its database file ${cache} ${state}, but ${events} has the history of a board. `
    + `No data was changed. Stop FlowBoard, move all files ${events}* and ${cache}* that are there now to another folder (a -wal file left behind gets mixed into the restored data), restore ${events} and ${cache} together from the same backup, and start it again. `
    + 'Agents: tell the user, and create nothing. See docs/project-mode/hzl.md.'
  ), {
    code: 'CACHE_DATABASE_LOST',
    status: 503,
    details: [
      `[startup] FlowBoard is LOCKED: ${cachePath} ${state}, but ${eventsPath} has the history of a board.`,
      '  No data was changed, and every request is refused until this is solved.',
      `  Only in ${cache}: projects and their settings, agent and session bindings, a stored GitHub token,`,
      '  queued hook deliveries, and the present state of the tasks. It cannot be rebuilt from the events without loss.',
      '  To get the board back:',
      `    1. Stop FlowBoard and move all files ${events}* and ${cache}* that are there now to another folder.`,
      '       None may stay: a -wal file left behind gets mixed into the restored data, and task ids are given twice.',
      `    2. Restore ${events} and ${cache} together, from the same backup, each with its -wal file if the backup has one.`,
      '    3. Start FlowBoard again.',
      `  Without a backup: keep ${events} with its -wal file, together they have the whole history of the tasks.`,
      `  To begin an empty board, move all files ${events}* and ${cache}* to another folder.`,
    ].join('\n'),
  });
}

module.exports = { assertCacheNotLost };
