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
 * T-543-9: if the topic says something newer than the version a result is about,
 * FlowBoard says so itself, in that comment or question and in the answer.
 *
 * T-543-23: a deviation can come with screenshots of what was built. They are looked at
 * before the task is completed (design-screenshots.js) and kept with the question. More
 * of them can be added as long as it is open.
 *
 * Nothing here may keep a task from being completed. What cannot be used is named
 * in `warnings`, and no version is put in place of another one unsaid.
 */

const { inOneStep } = require('./design-assignment.js');
const { oneLine, quoted } = require('./design-handoff.js');
const { refusal } = require('./design-files.js');
const { nameReference, ownReference } = require('./design-references.js');
const { LIMITS: SCREENSHOT_LIMITS, merged, requestFor } = require('./design-screenshots.js');
const { sameText } = require('./design-versions.js');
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

/**
 * The result that counts for a task as stored, or null. It needs the reference it
 * is about and a finished task: an earlier FlowBoard version knows neither rule,
 * and may have opened the task or changed its topic.
 */
function currentCheck({ status, design, designCheck } = {}) {
  const check = FINISHED.has(status) ? storedCheck(designCheck) : null;
  return check && ownReference(design)?.topic === check.topic ? check : null;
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

const REPORTS = 'The agent reports:';

/** The note in a question that `messageOf` below wrote, as the agent sent it. */
function noteIn(message) {
  const at = message.indexOf(`\n\n${REPORTS}\n`);
  if (at === -1) return '';
  return message.slice(at + REPORTS.length + 3).split('\n').map(line => line.replace(/^> ?/, '')).join('\n').trim();
}

/**
 * @param {object} deps
 * @param {object} deps.versions from createDesignVersions
 * @param {object} deps.reader from createDesignReader, ready to use
 * @param {(project: string) => boolean} deps.projectFound
 * @param {object} deps.tasks
 * @param {(project: string, id: string) => object|null} deps.tasks.get the public task
 * @param {(project: string, id: string) => object[]} deps.tasks.openDeviations
 *   `{ id, design }` of the questions about a deviation that nobody has answered
 * @param {(id: number) => boolean} deps.tasks.isSaved is there a comment with this id
 * @param {(project: string, id: string) => object[]} deps.tasks.comments
 * @param {() => object[]} deps.tasks.unasked `{ project, id }` of the tasks whose
 *   result deviates and for which there was no question since
 * @param {(project: string, id: string, comment: object) => object} deps.tasks.comment
 * @param {() => void} deps.tasks.renewWrites called after `comment` has failed
 * @param {() => object[]} deps.tasks.databases the connections `comment` writes with
 * @param {(project: string, id: number) => object|null} [deps.tasks.deviation] an open
 *   one with all its screenshots
 * @param {(project: string, topic: string, path: string) => string|null} [deps.tasks.screenshotChecksum]
 *   that of the image reported first under this name
 * @param {object} [deps.screenshots] from createDesignScreenshots; without it none are taken
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignFeedback({ versions, reader, projectFound, tasks, screenshots: shots = null, limits = {} }) {
  const limit = { ...LIMITS, ...limits };

  // The version a result counts for. One that is named but does not exist is
  // replaced by no other: nobody knows what the agent looked at. The check of a
  // whole topic only counts for the version the task holds on to: until a task
  // does, edits of the file in a row replace the text under the same number.
  function settleVersion(project, { topic, version: held, pinned }, version, scope, warn) {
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
    if (scope === 'topic') {
      warn(`The check of a whole topic counts only for the version its task holds on to, ${pinned ? `which is version ${held} of ${topic}` : 'and this one holds on to none'}. ${without} To check version ${version}, ${pinned
        ? `open the task again, send PUT with design: { "topic": "${topic}", "version": ${version} }, read the topic again, and then complete it`
        : 'use a task that you claim: that holds on to the current version'}.`);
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

  function understand(project, task, value, agent, prepared) {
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
    const version = isObject(value) ? settleVersion(project, task.design, given.version, scope, warn) : null;
    const note = settleNote(result, given.note, warn);
    const check = { topic, version, result, scope, agent, at: new Date().toISOString() };
    const screenshots = settleScreenshots(project, task, check, given.screenshots, prepared, warn);
    // Nobody but the agent knows whether this is about the look, so it is only a hint.
    const missing = result === 'deviates' && !screenshots.length && prepared?.hasImages;
    return { check, element, note, warnings, screenshots, missing };
  }

  // The number of the current version if it is newer than the one the result is
  // about and its text is another one, else null. An edit of the file that nobody
  // has read yet counts. What cannot be known for certain is not said.
  function newerVersion(project, { topic, version }) {
    if (!version || !reader) return null;
    try {
      if (!projectFound(project)) return null;
      const { state, version: current } = reader.lookNow(project, topic, { patient: false });
      if (!state || state.why || !(current > version)) return null;
      const about = versions.get(project, topic, version);
      return about && !sameText(about.bytes, state.bytes) ? current : null;
    } catch (error) {
      console.warn('[design] newer version not looked for:', error.message);
      return null;
    }
  }

  // The screenshots of a deviation as lines of a text, for whoever reads the comments.
  const screenshotLines = list => list.flatMap(({ path, of, note }) => [
    `- ${oneLine(`design/${path}`)}${of ? `, beside ${oneLine(`design/${of}`)}` : ''}`,
    ...(note ? quoted(note).map(line => `  ${defuseMarker(line)}`) : []),
  ]);

  const checksumOf = (project, topic) => path => tasks.screenshotChecksum?.(project, topic, path) ?? null;

  // Looked at for this very result? The task can have changed meanwhile.
  function settleScreenshots(project, task, check, given, prepared, warn) {
    if (given === undefined || given === null) return [];
    if (check.result !== 'deviates') {
      warn('design.screenshots were not used: they belong to a result that deviates. Name what shows that it matches in design.note.');
      return [];
    }
    if (!prepared || prepared.topic !== check.topic || prepared.version !== check.version) {
      warn(`design.screenshots could not be looked at. Add them while the question is open: ${requestFor(project, task.id)}.`);
      return [];
    }
    const { screenshots, warnings } = prepared.settle({ checksumOf: checksumOf(project, check.topic) });
    warnings.forEach(warn);
    return screenshots;
  }

  /** Note and question as text. A note is not trusted: every line is a quotation. */
  function messageOf({ check, element, note, lost, screenshots = [] }, changed) {
    const { topic, version, result, scope } = check;
    const about = oneLine(nameReference({ topic, version, element: scope === 'task' && element }))
      + (version ? '' : ', version not known');
    const said = scope === 'topic' ? 'The check of the whole topic' : 'The result of this task';
    let first = {
      matches: `${said} matches the design (${about}).`,
      deviates: `${said} deviates from the design (${about}). Should the design change, or the result?`,
      unchecked: `${said} was not compared with the design (${about}).`,
    }[result];
    if (changed) first += `\n\n${changed}`;
    if (lost) return `${first}\n\nFlowBoard was stopped before the note of the agent was saved. If it sent screenshots, they have to be added again.`;
    if (screenshots.length) first += `\n\nScreenshots of what was built:\n${screenshotLines(screenshots).join('\n')}`;
    return note ? [first, '', REPORTS, ...quoted(note.replace(NO_TEXT, '\uFFFD')).map(defuseMarker)].join('\n') : first;
  }

  // Does this result say that the deviation somebody was asked about is gone, or
  // is there a newer one in its place? There is never more than one open.
  function settles({ topic, version, result, scope }, project, about) {
    if (result !== 'matches') return result === 'deviates';
    return Boolean(version) && about.project === project && about.topic === topic && (about.scope !== 'topic' || scope === 'topic');
  }

  const service = {
    /**
     * Look at the screenshots in a request to complete the task, before anything is
     * written: this takes a while, and the rest is synchronous. The answer is for `read`.
     * Never rejects.
     */
    async prepare(project, taskId, body) {
      try {
        const task = tasks.get(project, taskId);
        if (!shots || !task?.design || body?.design?.result !== 'deviates') return null;
        const { check } = understand(project, task, body.design, null, null);
        return { topic: check.topic, version: check.version, ...await shots.look(project, check.topic, check.version, body.design.screenshots) };
      } catch (error) {
        console.warn('[design] screenshots not looked at:', error.message);
        return null;
      }
    },

    /**
     * What `design` in a request to complete the task means. Synchronous and never
     * throws. `check` goes to completeTask, the whole to `record` after that. `prepared`
     * is the answer of `prepare` to the same request.
     */
    read(project, taskId, body, agent, prepared = null) {
      const value = body?.design;
      const task = tasks.get(project, taskId);
      if (!task) return null;
      if (value === undefined || value === null) {
        return task.design
          ? { warnings: [`design is missing, so the result counts as unchecked: whoever completes a task that refers to a topic, here ${oneLine(task.design.topic)}, says with design: { result, version, scope?, note? } whether the result matches it. `
            + `To add it while the task is in review: PUT /api/projects/${encodeURIComponent(project)}/tasks/${task.id} with { "status": "in-progress" }, ${task.subtaskIds?.length ? '' : 'claim the task again, '}then complete it with design.`] }
          : null;
      }
      try {
        return understand(project, task, value, agent, prepared);
      } catch (error) {
        console.warn('[design] result not read:', error.message);
        return { warnings: ['design was not used: it could not be read. The result counts as unchecked.'] };
      }
    },

    /**
     * Write note and question of a task that is completed now, and answer the
     * question about an earlier deviation if the new result settles it. All of it or
     * nothing, so there are never two open ones. Never throws. Returns what the
     * answer to the request says about it.
     */
    record(project, taskId, feedback) {
      if (!feedback) return {};
      const { check, element, note, warnings, screenshots = [], missing = false } = feedback;
      const { result } = check || {};
      if (!check) return { warnings };
      const { agent, ...about } = check;
      const design = { project, ...about, ...(element && check.scope === 'task' ? { element } : {}), ...(screenshots.length ? { screenshots } : {}) };
      // Before the transaction below: looking may record a version. A question
      // that is asked at the start is about then, not about what is newer now.
      const newer = feedback.lost ? null : newerVersion(project, check);
      const changed = newer && `${oneLine(check.topic)} has changed: this result is about version ${check.version}, the current one is version ${newer}.`;
      const open = [];
      // What an earlier question had to show goes with it, and that is said.
      let before = [];
      try {
        before = tasks.openDeviations(project, taskId).filter(asked => settles(check, project, asked.design))
          .flatMap(({ id }) => tasks.deviation?.(project, id)?.screenshots || []).filter(({ path }) => !screenshots.some(shot => shot.path === path));
      } catch (error) { console.warn('[design] earlier screenshots not known:', error.message); }
      const later = requestFor(project, taskId);
      const onScreenshots = result !== 'deviates' ? [] : [
        ...(before.length ? [`The earlier question had ${before.length === 1 ? 'a screenshot' : `${before.length} screenshots`} that this one does not have: ${before.map(({ path }) => oneLine(path)).join(', ')}. If they still show what was built, add them: ${later}.`] : []),
        ...(missing && !before.length ? [`${oneLine(check.topic)} has images, and there is no screenshot with this deviation. If it is about the look, add one: ${later}.`] : []),
      ];
      let written = null;
      try {
        inOneStep(tasks.databases(), limit.writeWaitMs, () => {
          for (const asked of tasks.openDeviations(project, taskId)) {
            if (!settles(check, project, asked.design)) { open.push(asked.design); continue; }
            written = tasks.comment(project, taskId, {
              kind: 'answer', questionId: asked.id, author: 'system',
              message: `Outdated: the task was completed again, and its new result is "${result}".`,
            }).id;
          }
          const spoken = result === 'deviates' || Boolean(note);
          if (!spoken && !changed) return;
          const message = messageOf(feedback, changed);
          // With nothing but the newer version to say, once is enough.
          if (!spoken && tasks.comments(project, taskId).some(said => said.design && said.message === message)) return;
          written = tasks.comment(project, taskId, {
            ...(result === 'deviates' ? { kind: 'question' } : {}), author: agent, design, message,
          }).id;
        });
      } catch (error) {
        console.warn('[design] result not recorded in the history:', error.message);
        try { tasks.renewWrites(); } catch (again) { console.warn('[design] event writes not renewed:', again.message); }
        // Two databases are written one after the other, and the first is the one
        // that counts: what is in there is saved, and must not be sent again.
        if (!isSaved(written)) return { warnings: [...warnings, ...(changed ? [changed] : []), notRecorded(project, taskId, result, note, screenshots)] };
      }
      return {
        warnings: [...warnings, ...(changed ? [changed] : []), ...onScreenshots, ...open.map(({ topic, scope }) => `The question about an earlier deviation from ${oneLine(topic)}${scope === 'topic' ? ' as a whole' : ''} stays open: this result does not settle it.`)],
        ...(result === 'deviates' ? { question: { id: written } } : {}),
      };
    },

    /**
     * T-543-23: add screenshots to the open deviation of a task, in whatever status it is.
     * A file that is named again gets the image of the design and the note it is named with
     * now, and `warnings` say what they were. The question stays the one there is. Rejects with a refusal if nothing could be added.
     */
    async addScreenshots(project, taskId, given, agent) {
      const asked = () => tasks.openDeviations(project, taskId).map(({ id }) => tasks.deviation(project, id)).filter(Boolean).at(-1) || null;
      const none = () => refusal(409, 'NO_OPEN_DEVIATION', `${taskId} has no open deviation from a design topic: screenshots go with design.screenshots when it is completed with "deviates"`);
      const found = asked();
      if (!found) throw none();
      const { settle } = await shots.look(project, found.topic, found.version, given);
      // It took a moment: the question can be answered by now, or have other screenshots.
      const open = asked();
      if (open?.id !== found.id) throw none();
      const { screenshots, warnings } = settle({ known: open.screenshots, checksumOf: checksumOf(project, open.topic) });
      if (!screenshots.length) throw refusal(400, 'SCREENSHOTS_NOT_USED', warnings[0] || 'screenshots (a list of { path, of, note }) is required', { warnings });
      const news = screenshots.filter(({ path, of, note }) => !open.screenshots.some(known => known.path === path && known.of === of && known.note === note));
      const room = SCREENSHOT_LIMITS.screenshots - open.screenshots.length;
      const added = news.filter(({ path }) => !open.screenshots.some(known => known.path === path)).slice(Math.max(0, room));
      if (added.length) {
        throw refusal(409, 'SCREENSHOTS_TOO_MANY', `A deviation has up to ${SCREENSHOT_LIMITS.screenshots} screenshots, and this one has ${open.screenshots.length}. Nothing was added`);
      }
      const answer = { question: { id: open.id }, screenshots: merged(open.screenshots, news).map(({ path, of, note }) => ({ path, of, note })), warnings };
      if (!news.length) return { ...answer, repeated: true };
      let written = null;
      try {
        inOneStep(tasks.databases(), limit.writeWaitMs, () => {
          written = tasks.comment(project, taskId, {
            author: agent,
            design: { project, topic: open.topic, deviation: open.id, screenshots: news },
            message: `Screenshots of what was built, for the deviation from ${oneLine(open.topic)}:\n${screenshotLines(news).join('\n')}`,
          }).id;
        });
      } catch (error) {
        console.warn('[design] screenshots not saved:', error.message);
        try { tasks.renewWrites(); } catch (again) { console.warn('[design] event writes not renewed:', again.message); }
        if (!isSaved(written)) throw refusal(503, 'SCREENSHOTS_NOT_SAVED', 'The screenshots were not saved. Send the request again');
      }
      return answer;
    },

    /**
     * Ask what could not be asked because the process ended between completing a task
     * and writing the question. For the start of the server, beside other requests:
     * never throws, and gives up until the next start if the database refuses.
     */
    async askMissing() {
      try {
        for (const { project, id } of tasks.unasked()) {
          await new Promise(resolve => setImmediate(resolve));
          // It may have been opened, or completed again, meanwhile.
          if (!tasks.unasked(project, id).length) continue;
          const { designCheck: check, design } = tasks.get(project, id);
          const { question } = service.record(project, id, { check, element: design?.element, note: '', warnings: [], lost: true });
          if (!question) return;
          console.log(`[design] question about the deviation of ${project}/${id} added`);
        }
      } catch (error) {
        console.warn('[design] deviations without a question not looked for:', error.message);
      }
    },
  };

  function isSaved(id) {
    try { return id !== null && tasks.isSaved(id); } catch { return false; }
  }

  function notRecorded(project, taskId, result, note, screenshots) {
    const address = `POST /api/projects/${encodeURIComponent(project)}/tasks/${taskId}/comment`;
    if (result === 'deviates') return `The deviation was saved with the task, but the question to the user was not. Post it yourself: ${address} with { agent, message, "kind": "question" }.${screenshots.length ? ` Name the screenshots in it: ${screenshots.map(({ path }) => oneLine(`design/${path}`)).join(', ')}.` : ''}`;
    return `The result was saved with the task, but its history was not written: a question about an earlier deviation, if there is one, stays open.${note ? ` Add the note as a comment: ${address}.` : ''}`;
  }

  return service;
}

module.exports = {
  BODY_LIMIT, FINISHED, LIMITS, addStandings, createDesignFeedback, currentCheck, noteIn, standings, topicState, visibleCheck,
  hasOwnParser: req => req.method === 'POST' && COMPLETE.test(req.path),
};
