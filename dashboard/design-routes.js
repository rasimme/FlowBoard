'use strict';

/**
 * T-543-2: the design topic endpoints. Registered on the app itself, so the
 * project name validation (`app.param('name')`) applies as for every other
 * project route; a project the file API hides is hidden here too.
 */

const fs = require('node:fs');
const path = require('node:path');
const { createDesignReader } = require('./design-reader.js');

function registerDesignRoutes(app, { projectsDir, isProjectVisible, resolveFile }) {
  const reader = createDesignReader({ projectsDir, resolveFile });

  function projectFound(name, res) {
    let found = false;
    try {
      found = isProjectVisible(name) && fs.statSync(path.join(projectsDir, name)).isDirectory();
    } catch { /* no such directory */ }
    if (!found) res.status(404).json({ error: 'Project not found' });
    return found;
  }

  app.get('/api/projects/:name/design', async (req, res) => {
    if (!projectFound(req.params.name, res)) return;
    res.json({ topics: await reader.listTopics(req.params.name) });
  });

  app.get('/api/projects/:name/design/:topicId', async (req, res) => {
    if (!projectFound(req.params.name, res)) return;
    const topic = await reader.getTopic(req.params.name, req.params.topicId);
    if (!topic) return res.status(404).json({ error: 'Topic not found', code: 'TOPIC_NOT_FOUND' });
    res.json(topic);
  });

  return reader;
}

module.exports = { registerDesignRoutes };
