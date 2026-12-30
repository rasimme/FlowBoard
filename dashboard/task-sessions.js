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
 *
 * A second table holds what no task says about a conversation (T-577-2): which one
 * started it, if it is one of a subagent, and which design topic it was opened for.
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

const CREATE_CONVERSATIONS_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_conversations (
    session_key TEXT PRIMARY KEY,
    parent_key  TEXT,
    project     TEXT,
    topic       TEXT,
    updated_at  TEXT NOT NULL
  )
`;
const KEPT_DAYS = 90; // of a conversation no task refers to
const MOST_PARENTS = 16; // a chain of subagents is never that long, and a circle ends here

// The conversation of a subagent, or of an agent another program runs for one: it works for
// whoever started it.
const STARTED_BY_ANOTHER = /^agent:[^:]+:(?:subagent|acp):/;

// The order of the list: running work first, then what waits for review.
const LISTED_STATUSES = ['in-progress', 'review'];

let _db = null;

function init(db) {
  _db = db;
  _db.prepare(CREATE_TABLE_SQL).run();
  _db.prepare(CREATE_CONVERSATIONS_SQL).run();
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

/**
 * What is known about a conversation: `parent`, the one that started it, or the design topic it
 * was opened for, `{ project, topic }`. What is not given stays as it is.
 */
function noteConversation(sessionKey, { parent = null, project = null, topic = null }) {
  const now = new Date();
  const before = new Date(now - KEPT_DAYS * 86400000).toISOString();
  write(`DELETE FROM flowboard_conversations WHERE updated_at < ?
    AND session_key NOT IN (SELECT session_key FROM flowboard_task_sessions)
    AND session_key NOT IN (SELECT parent_key FROM flowboard_conversations WHERE parent_key IS NOT NULL)`, before);
  write(`
    INSERT INTO flowboard_conversations (session_key, parent_key, project, topic, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(session_key) DO UPDATE SET
      parent_key = COALESCE(excluded.parent_key, parent_key), project = COALESCE(excluded.project, project),
      topic = COALESCE(excluded.topic, topic), updated_at = excluded.updated_at
  `, sessionKey, parent, project, topic, now.toISOString());
}

/** What is noted, for conversationView: `noteOf(ulid)` and `conversation(sessionKey)`. */
function notes() {
  if (!_db) return { noteOf: () => null, conversation: () => null };
  const byTask = _db.prepare('SELECT agent_id AS agent, session_key AS session, updated_at AS at FROM flowboard_task_sessions WHERE task_id = ?');
  const byKey = _db.prepare('SELECT parent_key AS parent, project, topic, updated_at AS at FROM flowboard_conversations WHERE session_key = ?');
  return { noteOf: ulid => (ulid && byTask.get(ulid)) || null, conversation: key => (key && byKey.get(key)) || null };
}

/** A conversation and those it was started from, the nearest first. */
function lineOf(sessionKey, conversation) {
  const line = [sessionKey];
  while (line.length < MOST_PARENTS) {
    const parent = conversation(line.at(-1))?.parent;
    if (!parent) break;
    line.push(parent);
  }
  return line;
}

/** Why `parent` cannot have started the conversation `sessionKey`, or null. */
function parentProblem(sessionKey, parent) {
  if (!STARTED_BY_ANOTHER.test(sessionKey)) return 'Only the conversation of a subagent or an ACP run has one that started it (sessionKey such as agent:<id>:subagent:<id>)';
  if (lineOf(parent, notes().conversation).includes(sessionKey)) return 'parentSessionKey was started from this conversation itself; that would be a circle';
  return null;
}

const latest = task => String(task.lastCheckpointAt || task.claimedAt || '');

/** The task `id` is a part of, or itself if it has parts: `{ id, title, topic, parts }`, or null. */
function familyOf(task, tasks) {
  const byId = new Map(tasks.map(each => [each.id, each]));
  const main = task.subtaskIds?.length ? task : byId.get(task.parentId);
  if (!main) return null;
  const parts = (main.subtaskIds || []).map(id => byId.get(id)).filter(part => part && !part.trashedAt);
  return { id: main.id, title: main.title, topic: main.design?.topic || null, parts: parts.map(({ id, title, status }) => ({ id, title, status })) };
}

/**
 * What one conversation of an agent is about: its project (session binding, else
 * the project of the topic it was opened for, else agent binding, else null), the
 * tasks of this conversation, and apart from them the agent's tasks of that project
 * for which no conversation is known. A task known to belong to another conversation
 * is in neither list.
 *
 * The task of a subagent belongs to its own conversation and to those it was started
 * from, whichever agent it runs as. If nobody noted who started it, the task counts as
 * one without a conversation.
 *
 *   topic     the design topic: of the task noted last here, also a finished one, or the one
 *             the conversation was opened for, whichever is newer
 *   families  the main tasks of the listed tasks and of that last one, with their parts
 *
 * Pure: everything it reads is passed in.
 *   resolveProject(agentId, sessionKey) -> { activeProject, binding }
 *   listTasks(project) -> public tasks
 *   noteOf(project, task) -> { agent, session, at }, or nothing
 *   conversation(sessionKey) -> { parent, project, topic, at }, or nothing
 *   isProject(name) -> whether it is there
 */
function conversationView({ agentId, sessionKey = null }, { resolveProject, listTasks, noteOf, conversation = () => null, isProject = () => true }) {
  let { activeProject: project, binding } = resolveProject(agentId, sessionKey);
  const own = sessionKey ? conversation(sessionKey) : null;
  if (binding !== 'session' && own?.topic && own.project && isProject(own.project)) [project, binding] = [own.project, 'topic'];
  const view = { agentId, project, binding, topic: null, tasks: [], unassigned: [], families: [] };
  if (!project) return view;
  const all = listTasks(project);
  let last = own?.topic && own.project === project ? { at: own.at, topic: own.topic, task: null } : null;
  for (const task of all) {
    if (task.trashedAt) continue;
    const note = noteOf(project, task);
    const line = note && (!task.agent || note.agent === task.agent) ? lineOf(note.session, conversation) : null;
    const isHere = Boolean(sessionKey && line?.includes(sessionKey));
    if (isHere && !(last?.at > note.at)) last = { at: note.at, topic: task.design?.topic || null, task };
    if (!LISTED_STATUSES.includes(task.status)) continue;
    if (isHere) view.tasks.push(task);
    else if (task.agent === agentId && (!line || STARTED_BY_ANOTHER.test(line.at(-1)))) view.unassigned.push(task);
  }
  const inOrder = (a, b) => LISTED_STATUSES.indexOf(a.status) - LISTED_STATUSES.indexOf(b.status) || latest(b).localeCompare(latest(a));
  view.tasks.sort(inOrder);
  view.unassigned.sort(inOrder);
  view.topic = last?.topic || null;
  const families = [...view.tasks, ...view.unassigned, last?.task].filter(Boolean).map(task => familyOf(task, all)).filter(Boolean);
  view.families = [...new Map(families.map(family => [family.id, family])).values()];
  return view;
}

module.exports = {
  init,
  note,
  forget,
  claimed,
  noteConversation,
  parentProblem,
  notes,
  conversationView,
};
