'use strict';

/**
 * T-577: GET /api/session-tasks — what one conversation of an agent is about,
 * for the side panel inside OpenClaw. A read only: it binds nothing and is no
 * heartbeat. The answer does not repeat the session key.
 */

const taskSessions = require('./task-sessions.js');
const agentIdentity = require('./agent-identity.js');

function registerTaskSessionRoutes(app, { fbMeta, hzlService, enrichTasks }) {
  app.get('/api/session-tasks', (req, res) => {
    const identity = agentIdentity.validateAgentId(req.query.agentId);
    if (!identity.ok) return res.status(400).json({ error: identity.error + ' (?agentId=<id> query parameter)' });
    let sessionKey = null;
    if (req.query.sessionKey !== undefined) {
      const session = fbMeta.validateSessionKey(req.query.sessionKey);
      if (!session.ok) return res.status(400).json({ error: session.error + ' (?sessionKey=<key> query parameter)' });
      sessionKey = session.key;
    }
    try {
      const known = taskSessions.sessionsOfAgent(identity.id);
      const view = taskSessions.conversationView({ agentId: identity.id, sessionKey }, {
        resolveProject: fbMeta.resolveActiveProject,
        listTasks: project => enrichTasks(project, hzlService.listTasks(project)),
        sessionOf: (project, task) => known.get(hzlService.getTaskUlid(project, task.id)),
      });
      res.json({ ok: true, ...view });
    } catch (err) {
      console.error('[api]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });
}

module.exports = { registerTaskSessionRoutes };
