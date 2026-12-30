'use strict';

/**
 * T-577: the conversation (OpenClaw session) a task is worked on in.
 *
 * A claim still belongs to the agent. This is a note beside it, so that two
 * conversations of one agent can tell their tasks apart. `sessionKey` is
 * CONTEXT, never authorization (ADR-0039): nothing is refused or allowed
 * because of it.
 *
 * The note is its own table in the cache database, keyed by the task's ULID. It
 * is no part of the task, so no task answer, event, export or bundle holds it,
 * and it stays with a task that is moved, re-parented or restored. Earlier
 * versions of FlowBoard do not know the table and start as before.
 */

const { writeLocked } = require('./sqlite-write.js');

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_task_sessions (
    task_id     TEXT PRIMARY KEY,
    agent_id    TEXT NOT NULL,
    session_key TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  )
`;

// The order of the list: running work first, then what waits for review.
const LISTED_STATUSES = ['in-progress', 'review'];

let _db = null;

function init(db) {
  _db = db;
  _db.prepare(CREATE_TABLE_SQL).run();
}

// The note never decides whether work goes on: the claim, checkpoint or release
// has happened by the time it is written.
function write(sql, ...values) {
  if (!_db) return;
  try {
    writeLocked(_db, () => _db.prepare(sql).run(...values));
  } catch (error) {
    console.warn('[task-sessions] conversation of a task not saved:', error.message);
  }
}

/** The agent works on the task in this conversation now. Without a key nothing changes. */
function note(taskId, agentId, sessionKey) {
  if (!sessionKey || !agentId || !taskId) return;
  write(`
    INSERT INTO flowboard_task_sessions (task_id, agent_id, session_key, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET
      agent_id = excluded.agent_id, session_key = excluded.session_key, updated_at = excluded.updated_at
  `, taskId, agentId, sessionKey, new Date().toISOString());
}

/** No conversation is known for the task any more. */
function forget(taskId) {
  if (!taskId) return;
  write('DELETE FROM flowboard_task_sessions WHERE task_id = ?', taskId);
}

/**
 * A claim. `continued`: the task was the agent's already, so the claim goes on
 * with the same work and a claim without a key keeps what is known. A new
 * takeover without a key forgets the conversation of the one before.
 */
function claimed(taskId, agentId, sessionKey, continued) {
  if (sessionKey) note(taskId, agentId, sessionKey);
  else if (!continued) forget(taskId);
}

/** task id (ULID) -> session key, for the takeovers of one agent. */
function sessionsOfAgent(agentId) {
  if (!_db) return new Map();
  return new Map(_db.prepare('SELECT task_id, session_key FROM flowboard_task_sessions WHERE agent_id = ?')
    .all(agentId).map(row => [row.task_id, row.session_key]));
}

const latest = task => String(task.lastCheckpointAt || task.claimedAt || '');

/**
 * What one conversation of an agent is about: its project (session binding,
 * else agent binding, else null), the tasks of this conversation, and apart
 * from them the agent's tasks of that project for which no conversation is
 * known. A task known to belong to another conversation is in neither list.
 *
 * Pure: everything it reads is passed in.
 *   resolveProject(agentId, sessionKey) -> { activeProject, binding }
 *   listTasks(project) -> public tasks
 *   sessionOf(project, task) -> session key of this agent's takeover, or nothing
 */
function conversationView({ agentId, sessionKey = null }, { resolveProject, listTasks, sessionOf }) {
  const { activeProject: project, binding } = resolveProject(agentId, sessionKey);
  const view = { agentId, project, binding, tasks: [], unassigned: [] };
  if (!project) return view;
  const mine = listTasks(project)
    .filter(task => task.agent === agentId && !task.trashedAt && LISTED_STATUSES.includes(task.status))
    .sort((a, b) => LISTED_STATUSES.indexOf(a.status) - LISTED_STATUSES.indexOf(b.status)
      || latest(b).localeCompare(latest(a)));
  for (const task of mine) {
    const known = sessionOf(project, task);
    if (!known) view.unassigned.push(task);
    else if (known === sessionKey) view.tasks.push(task);
  }
  return view;
}

/** For the request log: the value of `sessionKey` in a query string is not written. */
function redactSessionKey(url) {
  return String(url).replace(/([?&]sessionKey=)[^&#]*/gi, '$1[REDACTED]');
}

module.exports = {
  init,
  note,
  forget,
  claimed,
  sessionsOfAgent,
  conversationView,
  redactSessionKey,
};
