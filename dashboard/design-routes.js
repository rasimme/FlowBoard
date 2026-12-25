'use strict';

/**
 * T-543-2, T-543-3: the design topic endpoints. Registered on the app itself,
 * so the project name validation (`app.param('name')`) applies as for every
 * other project route; a project the file API hides is hidden here too.
 */

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { refusal } = require('./design-files.js');
const { createDesignReader } = require('./design-reader.js');
const { createDesignVersions } = require('./design-versions.js');
const { TOO_LARGE, createDesignWriter } = require('./design-writer.js');

const COLLECTION = /^\/api\/projects\/[^/]+\/design\/?$/i;
const TOPIC = /^\/api\/projects\/[^/]+\/design\/[^/]+\/?$/i;

/** Requests whose body is parsed here and not by the parser of the server. */
const hasOwnParser = req => (req.method === 'POST' && COLLECTION.test(req.path)) || (req.method === 'PUT' && TOPIC.test(req.path));

// Room for a topic of 100 KB in which every byte is escaped as \u00XX.
const topicParser = express.json({ limit: '1mb' });
function parseTopicBody(req, res, next) {
  topicParser(req, res, error => (error?.type === 'entity.too.large'
    ? res.status(413).json({ error: TOO_LARGE.message, code: TOO_LARGE.code })
    : next(error)));
}

function versionNumber(value, name) {
  if (typeof value === 'string' && /^[1-9][0-9]{0,14}$/.test(value)) return Number(value);
  throw refusal(400, 'VERSION_INVALID', `${name} must be the number of a version, such as 3`);
}

/**
 * @param {object} deps
 * @param {() => object} deps.getDb connection to flowboard.db
 * @param {object} [deps.taskReferences] what tasks know about versions, see
 *   NO_TASK_REFERENCES in design-versions.js
 */
function registerDesignRoutes(app, { projectsDir, isProjectVisible, resolveFile, getDb, taskReferences }) {
  const versions = createDesignVersions({ getDb, taskReferences });
  const reader = createDesignReader({ projectsDir, resolveFile, versions });
  const writer = createDesignWriter({ projectsDir, resolveFile, reader, versions });

  // The name exactly as the directory is written: versions are kept by name,
  // and a volume may ignore upper and lower case.
  function projectFound(name) {
    try {
      return isProjectVisible(name) && fs.readdirSync(projectsDir).includes(name) && fs.statSync(path.join(projectsDir, name)).isDirectory();
    } catch {
      return false;
    }
  }

  const handle = work => async (req, res) => {
    if (!projectFound(req.params.name)) return res.status(404).json({ error: 'Project not found' });
    try {
      await work(req, res);
    } catch (error) {
      const status = error.code === 'VERSIONS_UNAVAILABLE' ? 503 : error.details && error.status;
      if (!status) throw error;
      res.status(status).json({ error: error.message, code: error.code, ...error.details });
    }
  };

  app.get('/api/projects/:name/design', handle(async (req, res) => {
    res.json({ topics: await reader.listTopics(req.params.name) });
  }));

  app.post('/api/projects/:name/design', parseTopicBody, handle(async (req, res) => {
    res.status(201).json(await writer.createTopic(req.params.name, req.body));
  }));

  app.get('/api/projects/:name/design/:topicId', handle(async (req, res) => {
    const { name, topicId } = req.params;
    const { version } = req.query;
    res.json(version === undefined
      ? await reader.getTopic(name, topicId)
      : await reader.getVersion(name, topicId, versionNumber(version, 'version')));
  }));

  app.put('/api/projects/:name/design/:topicId', parseTopicBody, handle(async (req, res) => {
    res.json(await writer.updateTopic(req.params.name, req.params.topicId, req.body));
  }));

  app.get('/api/projects/:name/design/:topicId/changes', handle(async (req, res) => {
    const { from, to } = req.query;
    res.json(await reader.getChanges(req.params.name, req.params.topicId,
      versionNumber(from, 'from'), to === undefined ? undefined : versionNumber(to, 'to')));
  }));

  return { reader, writer, versions, projectFound };
}

module.exports = { hasOwnParser, registerDesignRoutes };
