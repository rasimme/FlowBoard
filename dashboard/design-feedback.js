'use strict';

/**
 * T-543-7: what an agent reports on the design topic when it completes a task.
 *
 * The result lies in the metadata of the task as `designCheck: { topic, version,
 * result, scope, agent, at }`, written in one event with the new status, and is
 * gone once the task is open again (hzl-service.js). The note goes to the history
 * of the task: as a question to the user if the result deviates, else as a
 * comment. Both carry `design` in their event, which tells them from others.
 *
 * Nothing here may keep a task from being completed. What cannot be used is named
 * in `warnings`, and no version is put in place of another one unsaid.
 */

const { inOneStep } = require('./design-assignment.js');
const { oneLine, quoted } = require('./design-handoff.js');
const { nameReference } = require('./design-references.js');
const { cutAt, defuseMarker } = require('./task-assignment.js');

const RESULTS = Object.freeze(['matches', 'deviates', 'unchecked']);
const SCOPES = Object.freeze(['task', 'topic']);
// The status a result belongs to. A task in any other one is being worked on.
const FINISHED = new Set(['review', 'done', 'archived']);

const LIMITS = Object.freeze({
  noteChars: 4000,
  writeWaitMs: 1000,   // for a locked database: the whole server waits with it
});
// A long note is cut, so it must not be refused before that.
const BODY_LIMIT = '8mb';
const COMPLETE = /^\/api\/projects\/[^/]+\/tasks\/[^/]+\/complete\/?$/i;

// Half characters and NUL: the database cannot keep them as text.
const NO_TEXT = /[\p{Cs}\0]/gu;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isVersion = value => Number.isSafeInteger(value) && value > 0;

// ---------------------------------------------------------------------------
// The stored value
// ---------------------------------------------------------------------------

/** A result as stored, or null. `version` is null if it counts for none. */
function storedCheck(value) {
  if (!isObject(value) || typeof value.topic !== 'string' || !value.topic || !RESULTS.includes(value.result)) return null;
  return {
    topic: value.topic,
    version: isVersion(value.version) ? value.version : null,
    result: value.result,
    scope: SCOPES.includes(value.scope) ? value.scope : 'task',
    agent: typeof value.agent === 'string' ? value.agent : null,
    at: typeof value.at === 'string' ? value.at : null,
  };
}

/** What a task shows: a finished one with a topic and no result is unchecked. */
function visibleCheck(check, { status, design }) {
  if (check || !design || !FINISHED.has(status)) return check || null;
  return { topic: design.topic, version: null, result: 'unchecked', scope: 'task', agent: null, at: null };
}

/**
 * What the tasks of a project say about its topics: topic -> `{ hasTask,
 * lastCheck }`. A task in the trash is no task of the topic any more, but what
 * it found out still counts.
 * @param {Iterable<{ id, design, designCheck, trashedAt }>} tasks
 */
function standings(tasks) {
  const topics = new Map();
  const of = topic => {
    if (!topics.has(topic)) topics.set(topic, { hasTask: false, lastCheck: null });
    return topics.get(topic);
  };
  for (const { id, design, designCheck: check, trashedAt } of tasks) {
    if (design && !trashedAt) of(design.topic).hasTask = true;
    if (check?.scope !== 'topic') continue;
    const standing = of(check.topic);
    if (standing.lastCheck && standing.lastCheck.at > check.at) continue;
    const { version, result, agent, at } = check;
    standing.lastCheck = { version, result, task: id, agent, at };
  }
  return topics;
}

/**
 * @param {number|null} version the current one, null if it is not known
 * @param {(a: number, b: number) => boolean} sameText of two versions
 */
function topicState({ hasTask, lastCheck }, version, sameText) {
  if (!hasTask && !lastCheck) return 'draft';
  if (lastCheck?.result !== 'matches' || !lastCheck.version || !version || lastCheck.version > version) return 'building';
  return lastCheck.version === version || sameText(lastCheck.version, version) ? 'checked' : 'changed';
}

/** Adds `lastCheck` and `state` to topics as the reader describes them. */
async function addStandings(topics, known, sameText) {
  let since = Date.now();
  for (const topic of topics) {
    const standing = known.get(topic.id) || { hasTask: false, lastCheck: null };
    topic.lastCheck = standing.lastCheck;
    topic.state = topicState(standing, topic.currentVersion ?? topic.version, (a, b) => sameText(topic.id, a, b));
    if (Date.now() - since < 20) continue;
    await new Promise(resolve => setImmediate(resolve)); // other requests in between
    since = Date.now();
  }
  return topics;
}

// ---------------------------------------------------------------------------
// `design` in the body of a completion
// ---------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {object} deps.versions from createDesignVersions
 * @param {object} deps.tasks
 * @param {(project: string, id: string) => object|null} deps.tasks.get the public task
 * @param {(project: string, id: string) => number[]} deps.tasks.openDeviations ids
 *   of the questions about a deviation that nobody has answered
 * @param {(project: string, id: string, comment: object) => object} deps.tasks.comment
 * @param {() => object[]} deps.tasks.databases the connections `comment` writes with
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignFeedback({ versions, tasks, limits = {} }) {
  const limit = { ...LIMITS, ...limits };

  // The version a result counts for. One that is named but does not exist is
  // replaced by no other: nobody knows what the agent looked at.
  function settleVersion(project, { topic, version: held, pinned }, version, warn) {
    if (version === undefined || version === null) {
      if (pinned) {
        warn(`design.version is missing. The result was saved for version ${held} of ${topic}, the one this task holds on to.`);
        return held;
      }
      warn('design.version is missing, and this task holds on to none. The result was saved without a version and counts for none.');
      return null;
    }
    const without = 'The result was saved without a version and counts for none.';
    if (!isVersion(version)) {
      warn(`design.version must be the number of a version, such as 3. ${without}`);
      return null;
    }
    if (pinned && version === held) return version;
    let known = null;
    try {
      known = versions.get(project, topic, version);
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      warn(`Whether ${topic} has a version ${version} cannot be checked at the moment. ${without}`);
      return null;
    }
    if (!known) {
      warn(`${topic} has no version ${version}. ${without}`);
      return null;
    }
    if (pinned) warn(`This task holds on to version ${held} of ${topic}, but the result is about version ${version} and was saved for that one. The task stays with version ${held}.`);
    return version;
  }

  function settleNote(result, note, warn) {
    let text = '';
    if (typeof note === 'string') text = note.trim();
    else if (note !== undefined && note !== null) warn('design.note must be text; it was not used.');
    if (!text) {
      if (result === 'matches') warn('design.note is missing: say what shows that the result matches, such as a test or a screenshot. Add it as a comment on the task.');
      if (result === 'deviates') warn('design.note is missing: say which place of the topic the result deviates from, and how. Add it as a comment on the task.');
      return '';
    }
    const total = text.length;
    if (total > limit.noteChars) {
      text = `${cutAt(text, limit.noteChars)}\n[FlowBoard: shortened after ${limit.noteChars} of ${total} characters. The rest was not kept.]`;
      warn(`design.note was shortened after ${limit.noteChars} of ${total} characters. Add the rest as a comment on the task.`);
    }
    return text;
  }

  function understand(project, task, value, agent) {
    const warnings = [];
    const warn = text => warnings.push(text);
    if (!task.design) return { warnings: ['design was not used: this task refers to no design topic.'] };
    const { topic, element } = task.design;
    const given = isObject(value) ? value : {};
    let { result, scope } = given;
    if (!isObject(value)) warn('design was not used: it must be { result, version, scope?, note? }. The result counts as unchecked.');
    else if (!RESULTS.includes(result)) warn(`design.result must be one of ${RESULTS.join(', ')}. The result counts as unchecked.`);
    if (!RESULTS.includes(result)) result = 'unchecked';
    if (scope !== undefined && scope !== null && !SCOPES.includes(scope)) warn('design.scope must be "task" or "topic". The result counts for the task only.');
    if (!SCOPES.includes(scope)) scope = 'task';
    const version = isObject(value) ? settleVersion(project, task.design, given.version, warn) : null;
    const note = settleNote(result, given.note, warn);
    return { check: { topic, version, result, scope, agent, at: new Date().toISOString() }, element, note, warnings };
  }

  /** Note and question as text. A note is not trusted: every line is a quotation. */
  function messageOf({ check, element, note }) {
    const { topic, version, result, scope } = check;
    const about = oneLine(nameReference({ topic, version, element: scope === 'task' && element }))
      + (version ? '' : ', version not known');
    const said = scope === 'topic' ? 'The check of the whole topic' : 'The result of this task';
    const first = {
      matches: `${said} matches the design (${about}).`,
      deviates: `${said} deviates from the design (${about}). Should the design change, or the result?`,
      unchecked: `${said} was not compared with the design (${about}).`,
    }[result];
    return note ? [first, '', 'The agent reports:', ...quoted(note.replace(NO_TEXT, '\uFFFD')).map(defuseMarker)].join('\n') : first;
  }

  return {
    /**
     * What `design` in a request to complete the task means. Synchronous and never
     * throws. `check` goes to completeTask, the whole to `record` after that.
     */
    read(project, taskId, body, agent) {
      const value = body?.design;
      const task = value === undefined || value === null ? null : tasks.get(project, taskId);
      if (!task) return null;
      try {
        return understand(project, task, value, agent);
      } catch (error) {
        console.warn('[design] result not read:', error.message);
        return { warnings: ['design was not used: it could not be read. The result counts as unchecked.'] };
      }
    },

    /**
     * Write note and question of a task that is completed now, and answer the
     * question about an earlier deviation: a new result says whether there still is
     * one, `unchecked` does not. All of it or nothing, so there are never two open
     * ones. Never throws. Returns what the answer to the request says about it.
     */
    record(project, taskId, feedback) {
      if (!feedback) return {};
      const { check, element, note, warnings } = feedback;
      const { result } = check || {};
      if (!check || (result === 'unchecked' && !note)) return { warnings };
      const { agent, at, ...about } = check;
      const design = { project, ...about, ...(element && check.scope === 'task' ? { element } : {}) };
      let question = null;
      try {
        inOneStep(tasks.databases(), limit.writeWaitMs, () => {
          for (const questionId of result === 'unchecked' ? [] : tasks.openDeviations(project, taskId)) {
            tasks.comment(project, taskId, {
              kind: 'answer', questionId, author: 'system',
              message: `Outdated: the task was completed again, and its new result is "${result}".`,
            });
          }
          if (result !== 'deviates' && !note) return;
          const { id } = tasks.comment(project, taskId, {
            ...(result === 'deviates' ? { kind: 'question' } : {}), author: agent, design, message: messageOf(feedback),
          });
          if (result === 'deviates') question = { id };
        });
      } catch (error) {
        console.warn('[design] result not recorded in the history:', error.message);
        const address = `POST /api/projects/${encodeURIComponent(project)}/tasks/${taskId}/comment`;
        return { warnings: [...warnings, result === 'deviates'
          ? `The deviation was saved with the task, but the question to the user was not. Post it yourself: ${address} with { agent, message, "kind": "question" }.`
          : `The result was saved with the task, but not its note, and a question about an earlier deviation stays open. Add the note as a comment: ${address}.`] };
      }
      return { warnings, ...(question ? { question } : {}) };
    },
  };
}

module.exports = {
  BODY_LIMIT, FINISHED, LIMITS, addStandings, createDesignFeedback, standings, storedCheck, topicState, visibleCheck,
  hasOwnParser: req => req.method === 'POST' && COMPLETE.test(req.path),
};
