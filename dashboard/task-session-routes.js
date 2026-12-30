'use strict';

/**
 * T-577: GET /api/session-tasks — what one conversation of an agent is about,
 * for the view beside the chat inside OpenClaw. A read only: it binds nothing and is no
 * heartbeat. The answer does not repeat the session key.
 *
 * PUT /api/session-context (T-577-2) — what no task says about a conversation: which one
 * started it, or which design topic it was opened for. Context, never authorization (ADR-0039).
 */

const crypto = require('node:crypto');
const taskSessions = require('./task-sessions.js');
const agentIdentity = require('./agent-identity.js');

const REPORTS_AT_MOST = 3; // tasks whose last report comes along: the first ones are shown

/** The last thing the agent of a task said about it, `{ text, at }`, or null. */
function lastReport(task, { getCheckpoints, getComments }) {
  const said = [
    ...getCheckpoints(task.id),
    ...getComments(task.id).filter(({ author }) => author === task.agent),
  ].filter(({ message }) => message).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))[0];
  return said ? { text: said.message, at: said.timestamp } : null;
}

function registerTaskSessionRoutes(app, { fbMeta, hzlService, enrichTasks, projectExists, designStamp = () => null, topicFound = async () => true }) {
  const readKey = (value, name, where) => {
    const session = fbMeta.validateSessionKey(value);
    return session.ok ? session : { error: `${session.error.replace('sessionKey', name)} (${where})` };
  };

  app.get('/api/session-tasks', (req, res) => {
    const identity = agentIdentity.validateAgentId(req.query.agentId);
    if (!identity.ok) return res.status(400).json({ error: identity.error + ' (?agentId=<id> query parameter)' });
    let sessionKey = null;
    if (req.query.sessionKey !== undefined) {
      const session = readKey(req.query.sessionKey, 'sessionKey', '?sessionKey=<key> query parameter');
      if (session.error) return res.status(400).json({ error: session.error });
      sessionKey = session.key;
    }
    try {
      const { noteOf, conversation } = taskSessions.notes();
      const { tasks, unassigned, ...view } = taskSessions.conversationView({ agentId: identity.id, sessionKey }, {
        resolveProject: fbMeta.resolveActiveProject,
        listTasks: project => enrichTasks(project, hzlService.listTasks(project)),
        noteOf: (project, task) => noteOf(hzlService.getTaskUlid(project, task.id)),
        conversation,
        isProject: projectExists,
      });
      const { project } = view;
      const reads = { getCheckpoints: id => hzlService.getCheckpoints(project, id), getComments: id => hzlService.getComments(project, id) };
      const withReport = (task, index) => (index < REPORTS_AT_MOST ? { ...task, lastReport: lastReport(task, reads) } : task);
      const answer = { ok: true, ...view, designStamp: project ? designStamp(project) : null, tasks: tasks.map(withReport), unassigned: unassigned.map(withReport) };
      // Compared here: a fetch that names an ETag says `no-cache` too, and Express then sends all of it.
      const etag = `"${crypto.createHash('sha256').update(JSON.stringify(answer)).digest('hex')}"`;
      res.set('ETag', etag);
      if (req.get('If-None-Match') === etag) return res.status(304).end();
      res.json(answer);
    } catch (err) {
      console.error('[api]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.put('/api/session-context', async (req, res) => {
    const { sessionKey, parentSessionKey, project, topic } = req.body || {};
    const session = readKey(sessionKey, 'sessionKey', 'in request body');
    if (session.error) return res.status(400).json({ error: session.error });
    const known = {};
    if (parentSessionKey !== undefined) {
      const parent = readKey(parentSessionKey, 'parentSessionKey', 'in request body');
      if (parent.error) return res.status(400).json({ error: parent.error });
      if (parent.key === session.key) return res.status(400).json({ error: 'A conversation cannot be started by itself' });
      const refused = taskSessions.parentProblem(session.key, parent.key);
      if (refused) return res.status(400).json({ error: refused });
      known.parent = parent.key;
    }
    if (project !== undefined || topic !== undefined) {
      const { normalizeTopicId } = await import('./design-format.mjs');
      const id = typeof topic === 'string' ? normalizeTopicId(topic) : null;
      if (!id) return res.status(400).json({ error: 'topic must be the id of a design topic, such as D-002' });
      if (typeof project !== 'string' || !projectExists(project)) return res.status(404).json({ error: 'Project not found' });
      if (!await topicFound(project, id)) return res.status(404).json({ error: `The project has no design topic ${id}` });
      Object.assign(known, { project, topic: id });
    }
    if (!known.parent && !known.topic) return res.status(400).json({ error: 'Say parentSessionKey, or project and topic' });
    taskSessions.noteConversation(session.key, known);
    return res.json({ ok: true });
  });
}

module.exports = { registerTaskSessionRoutes };
