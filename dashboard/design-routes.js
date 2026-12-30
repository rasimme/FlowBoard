'use strict';

/**
 * T-543-2, T-543-3, T-543-6, T-543-7, T-543-15, T-543-17, T-543-23, T-543-24, T-576: the design topic endpoints. Registered on the app
 * itself, so the project name validation (`app.param('name')`) applies as for
 * every other project route; a project the file API hides is hidden here too.
 */

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createDesignAnswers } = require('./design-answers.js');
const { createDesignApprovals } = require('./design-approvals.js');
const { designProblem, refusal } = require('./design-files.js');
const { IMAGE_MAX_BYTES, createDesignImages } = require('./design-images.js');
const { createDesignNews } = require('./design-news.js');
const { createDesignPlans } = require('./design-plans.js');
const { PROTOTYPE_MAX_BYTES, tooLarge: prototypeTooLarge } = require('./design-prototypes.js');
const { createDesignReader } = require('./design-reader.js');
const { createDesignReviews } = require('./design-reviews.js');
const { createDesignScreenshots } = require('./design-screenshots.js');
const { createDesignSearch } = require('./design-search.js');
const { designStamp } = require('./design-stamp.js');
const { addStandings, withReviews } = require('./design-state.js');
const { NO_TASK_REFERENCES, createDesignVersions } = require('./design-versions.js');
const { TOO_LARGE, createDesignWriter } = require('./design-writer.js');

const COLLECTION = /^\/api\/projects\/[^/]+\/design\/?$/i;
const TOPIC = /^\/api\/projects\/[^/]+\/design\/[^/]+\/?$/i;
const FILES = /^\/api\/projects\/[^/]+\/design\/[^/]+\/(?:assets|prototypes)\/?$/i;

/** Requests whose body is parsed here and not by the parser of the server. */
const hasOwnParser = req => (req.method === 'POST' && (COLLECTION.test(req.path) || FILES.test(req.path)))
  || (req.method === 'PUT' && TOPIC.test(req.path));

// A JSON parser of its own, whose limit answers in the words of the endpoint.
function bodyParser(limit, tooLarge) {
  const parse = express.json({ limit });
  return (req, res, next) => parse(req, res, error => (error?.type === 'entity.too.large'
    ? res.status(413).json(tooLarge)
    : next(error)));
}
// Room for a topic of 100 KB in which every byte is escaped as \u00XX.
const parseTopicBody = bodyParser('1mb', { error: TOO_LARGE.message, code: TOO_LARGE.code });
// Room for an image of 5 MB as base64.
const parseImageBody = bodyParser('8mb', {
  error: `The image is too large: images up to ${IMAGE_MAX_BYTES / 1024 / 1024} MB are accepted`, code: 'ASSET_TOO_LARGE',
});

// Room for the largest prototype as base64, for line breaks in it, and for its name.
const parsePrototypeBody = bodyParser(Math.ceil(PROTOTYPE_MAX_BYTES * 1.4) + 64 * 1024, (({ message, code }) => ({ error: message, code }))(prototypeTooLarge()));

function timeOf(value) {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw refusal(400, 'SINCE_INVALID', 'since must be a time such as 2026-03-14T09:26:53.000Z');
  return time;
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
 * @param {(project: string) => Map} [deps.taskStandings] what tasks and checks say
 *   about the topics now, see `standings` of design-state.js
 * @param {(project: string) => object[]} [deps.taskDeviations] the deviations nobody
 *   has answered, see design-deviations.js
 * @param {Function} [deps.screenshotChecksum] see design-images.js
 * @param {object} [deps.answerTasks] `tasks` of design-answers.js
 * @param {object} [deps.planTasks] `tasks` of design-plans.js
 * @param {object} [deps.approvalTasks] `tasks` of design-approvals.js
 * @param {() => object} [deps.feedback] from createDesignFeedback, for a comparison
 * @param {(req: object) => object} [deps.principalOf] who confirms a plan, or approves
 * @param {object} [deps.planOptions] `ask`, `settings` and `now` of design-plans.js, for tests
 * @param {object} [deps.limits] overrides for tests, see design-reader.js and
 *   `settleMs` of design-images.js
 */
function registerDesignRoutes(app, { projectsDir, isProjectVisible, resolveFile, getDb, taskReferences = NO_TASK_REFERENCES, taskStandings = () => new Map(), taskDeviations = () => [], screenshotChecksum, answerTasks, approvalTasks, feedback, planTasks, principalOf = () => null, planOptions, limits }) {
  // What was compared or approved is held like what a task holds on to.
  const holdsVersion = (...asked) => taskReferences.holdsVersion(...asked) || reviews.holdsVersion(...asked);
  const versions = createDesignVersions({ getDb, taskReferences: { ...taskReferences, holdsVersion } });
  const reviews = createDesignReviews({ versions, getDb });
  const standingsOf = project => withReviews(taskStandings(project), reviews.of(project));
  const images = createDesignImages({ resolveFile, versions, screenshotChecksum, settleMs: limits?.settleMs });
  const reader = createDesignReader({ projectsDir, resolveFile, versions, images, limits });
  const news = createDesignNews({ versions });
  const writer = createDesignWriter({ projectsDir, resolveFile, reader, versions });
  const screenshots = createDesignScreenshots({ projectsDir, reader, versions, images, limits: limits?.screenshots });
  const answers = createDesignAnswers({ reader, versions, writer, screenshots, tasks: answerTasks, limits: limits?.answers });

  // The name exactly as the directory is written: versions are kept by name,
  // and a volume may ignore upper and lower case.
  function projectFound(name) {
    try {
      return isProjectVisible(name) && fs.readdirSync(projectsDir).includes(name) && fs.statSync(path.join(projectsDir, name)).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * `(topic, a, b) =>` are these two versions the same for a comparison or an approval? They
   * are with the same text, and also if nothing but accepted deviations lies between them,
   * unless another deviation from the topic still waits.
   */
  function sameTextIn(project) {
    const waits = new Set(taskDeviations(project).map(({ topic }) => topic));
    return (topic, a, b) => {
      try {
        return versions.sameText(project, topic, a, b, { accepted: !waits.has(topic) });
      } catch (error) {
        if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
        return false; // then only the numbers count
      }
    };
  }

  const approvals = createDesignApprovals({ reader, versions, reviews, projectFound, standingsOf, sameTextIn, deviationsOf: taskDeviations, feedback, tasks: approvalTasks });
  const plans = createDesignPlans({ reader, versions, projectFound, tasks: planTasks, limits: limits?.plans, ...planOptions });

  // Tasks and checks as they are when the request comes in: a version that is
  // made while the topics are read is newer than every check among them.
  async function withStandings(project, read) {
    const known = standingsOf(project);
    const found = await read();
    await addStandings([found].flat(), known, sameTextIn(project));
    return found;
  }

  // T-543-17: read after the topics, so an answer that is in their text is known here.
  async function withDeviations(project, topics) {
    const open = await screenshots.describe(project, topics, taskDeviations(project));
    for (const topic of topics) topic.deviations = open.filter(deviation => deviation.topic === topic.id);
    return open;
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
    const { name } = req.params;
    const since = req.query.since === undefined ? null : timeOf(req.query.since);
    const topics = await withStandings(name, () => reader.listTopics(name));
    if (since !== null) {
      // T-557. After the topics, because reading them records what was edited.
      const found = news.since(name, topics.map(({ id }) => id), since);
      for (const topic of topics) topic.news = (topic.version && found.get(topic.id)) || null;
    }
    const { message, topics: hidden } = designProblem(path.join(projectsDir, name)) || {};
    res.json({
      topics,
      // Those about a topic without a file wait all the same.
      deviations: (await withDeviations(name, topics)).filter(({ topic }) => !topics.some(({ id }) => id === topic)),
      ...(message ? { problem: { message, topics: hidden } } : {}),
    });
  }));

  app.post('/api/projects/:name/design', parseTopicBody, handle(async (req, res) => {
    res.status(201).json(await writer.createTopic(req.params.name, req.body));
  }));

  app.get('/api/projects/:name/design/:topicId', handle(async (req, res) => {
    const { name, topicId } = req.params;
    const { version } = req.query;
    if (version !== undefined) {
      res.json(await withStandings(name, () => reader.getVersion(name, topicId, versionNumber(version, 'version'))));
      return;
    }
    const topic = await withStandings(name, () => reader.getTopic(name, topicId)).catch(async (error) => {
      if (error.code !== 'TOPIC_NOT_FOUND') throw error;
      // Its deviations wait all the same, and can still be sent back.
      const id = await reader.topicId(topicId);
      throw refusal(404, error.code, error.message, { ...error.details, deviations: await screenshots.describe(name, [], taskDeviations(name).filter(deviation => deviation.topic === id)) });
    });
    await withDeviations(name, [topic]);
    res.json(topic);
  }));

  app.put('/api/projects/:name/design/:topicId', parseTopicBody, handle(async (req, res) => {
    res.json(await writer.updateTopic(req.params.name, req.params.topicId, req.body));
  }));

  app.get('/api/projects/:name/design/:topicId/changes', handle(async (req, res) => {
    const { from, to } = req.query;
    res.json(await reader.getChanges(req.params.name, req.params.topicId,
      versionNumber(from, 'from'), to === undefined ? undefined : versionNumber(to, 'to')));
  }));

  app.post('/api/projects/:name/design/:topicId/answers', handle(async (req, res) => {
    res.json(await answers.answer(req.params.name, req.params.topicId, req.body));
  }));

  // T-576: an agent has compared the result with the whole topic, and the user approves it.
  app.post('/api/projects/:name/design/:topicId/check', handle(async (req, res) => {
    res.json(await approvals.check(req.params.name, req.params.topicId, req.body));
  }));

  app.post('/api/projects/:name/design/:topicId/approval', handle(async (req, res) => {
    res.json(await approvals.approve(req.params.name, req.params.topicId, req.body, principalOf(req)));
  }));

  app.post('/api/projects/:name/design/:topicId/approval/withdraw', handle(async (req, res) => {
    res.json(await approvals.withdraw(req.params.name, req.params.topicId, req.body, principalOf(req)));
  }));

  // T-543-15: an agent takes longer than a request may, so it is started and asked for.
  app.post('/api/projects/:name/design/:topicId/plans', handle(async (req, res) => {
    res.status(202).json(await plans.start(req.params.name, req.params.topicId));
  }));

  app.get('/api/projects/:name/design/:topicId/plans/:planId', handle(async (req, res) => {
    res.json(await plans.get(req.params.name, req.params.topicId, req.params.planId));
  }));

  app.delete('/api/projects/:name/design/:topicId/plans/:planId', handle(async (req, res) => {
    res.json(await plans.cancel(req.params.name, req.params.topicId, req.params.planId));
  }));

  app.post('/api/projects/:name/design/:topicId/plans/:planId/revise', handle(async (req, res) => {
    res.status(202).json(await plans.revise(req.params.name, req.params.topicId, req.params.planId, req.body));
  }));

  app.post('/api/projects/:name/design/:topicId/plans/:planId/confirm', handle(async (req, res) => {
    res.json(await plans.confirm(req.params.name, req.params.topicId, req.params.planId, req.body, principalOf(req)));
  }));

  app.get('/api/projects/:name/design/:topicId/assets', handle(async (req, res) => {
    const { name, topicId } = req.params;
    const wanted = req.query.path;
    if (typeof wanted !== 'string' || !wanted) throw refusal(400, 'ASSET_PATH_REQUIRED', 'path is required: the path of a reference of the topic');
    // A screenshot belongs to its deviation as long as that is open (T-543-23).
    const id = await reader.topicId(topicId);
    const shot = taskDeviations(name).filter(({ topic }) => id && topic === id).flatMap(deviation => deviation.screenshots || []).find(({ path: file }) => file === wanted);
    if (shot) {
      res.json(await images.read(name, id, path.join(projectsDir, name), shot.path, shot.sha));
      return;
    }
    const referring = await reader.referring(name, topicId, wanted);
    if (!referring) throw refusal(404, 'ASSET_NOT_FOUND', 'This topic has no image at that path');
    res.json(await images.read(name, referring.id, referring.projectDir, referring.path));
  }));

  app.post('/api/projects/:name/design/:topicId/assets', parseImageBody, handle(async (req, res) => {
    const { name, topicId } = req.params;
    const { projectDir, topic } = await reader.locate(name, topicId);
    res.status(201).json(images.write(name, projectDir, topic.id, req.body));
  }));

  // T-543-24: apart from `assets`, whose address agents get for images. The HTML is data in
  // a JSON answer, so opening the address runs nothing.
  app.get('/api/projects/:name/design/:topicId/prototypes', handle(async (req, res) => {
    const { name, topicId } = req.params;
    const wanted = req.query.path;
    if (typeof wanted !== 'string' || !wanted) throw refusal(400, 'ASSET_PATH_REQUIRED', 'path is required: the path of a reference of the topic');
    const referring = await reader.referring(name, topicId, wanted);
    if (!referring) throw refusal(404, 'ASSET_NOT_FOUND', 'This topic has no prototype at that path');
    res.json(await images.readPrototype(name, referring.id, referring.projectDir, referring.path));
  }));

  app.post('/api/projects/:name/design/:topicId/prototypes', parsePrototypeBody, handle(async (req, res) => {
    const { name, topicId } = req.params;
    const { projectDir, topic } = await reader.locate(name, topicId);
    res.status(201).json(images.writePrototype(name, projectDir, topic.id, req.body));
  }));

  const { search } = createDesignSearch({ reader, limits: limits?.search });
  // What a view compares to notice a change, see design-stamp.js.
  const stamp = project => (projectFound(project) ? designStamp(path.join(projectsDir, project), standingsOf(project), taskDeviations(project)) : null);
  return { reader, writer, versions, images, plans, projectFound, screenshots, search, stamp, standingsOf, checksDue: approvals.due };
}

module.exports = { hasOwnParser, registerDesignRoutes };
