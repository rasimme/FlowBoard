'use strict';

/**
 * T-576: the end of a design topic. An agent compares the result with the whole of it, and
 * the user approves it. Neither opens a task or needs a new one.
 *
 * An approval also approves the tasks of the topic in review, one after the other as
 * `POST …/tasks/:id/approve` does. The request names them, and says with `expectedWork` what
 * was known of the work and the comparison, so nothing is approved that nobody has seen.
 * They cannot be written in one step with the approval of the topic, so
 * that comes last: until all of it is done the topic is not done, and the same request
 * goes on where it stopped.
 *
 * A comparison that deviates is a question to the user on a task of the topic, like every
 * other deviation (design-feedback.js), and is settled like those (design-answers.js).
 */

const { attributedName, validateAgentId } = require('./agent-identity.js');
const { refusal } = require('./design-files.js');
const { looksThatCount, topicState, workOf } = require('./design-state.js');
const { nameError } = require('./task-request.js');

const RESULTS = ['matches', 'deviates'];
const TASKS_AT_MOST = 1000;

const isVersion = value => Number.isSafeInteger(value) && value > 0;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const namesOf = tasks => tasks.map(({ id }) => id).join(', ');
const countOf = (number, one) => `${number} ${one}${number === 1 ? '' : 's'}`;

const openSaidOf = ({ status, blocked, left = [] }) => (blocked ? 'blocked' : left.length ? `waits for ${left.join(', ')}` : status);

/** Who approves, by the rules for approving a task. */
function actorOf(principal, actor) {
  const invalid = nameError('actor', actor);
  if (invalid) throw refusal(400, 'ACTOR_INVALID', invalid);
  const named = attributedName(principal, 'actor', actor);
  if (!named.ok) throw refusal(400, named.code, named.error);
  return named.name || null;
}

/**
 * @param {object} deps
 * @param {object} deps.reader from createDesignReader
 * @param {object} deps.versions from createDesignVersions
 * @param {object} deps.reviews from createDesignReviews
 * @param {(project: string) => boolean} deps.projectFound
 * @param {(project: string) => Map} deps.standingsOf with the reviews, see design-state.js
 * @param {(project: string) => (topic: string, a: number, b: number) => boolean} deps.sameTextIn see design-routes.js
 * @param {(project: string) => object[]} deps.deviationsOf those nobody has answered
 * @param {() => object} deps.feedback from createDesignFeedback, which needs the topics first
 * @param {object} deps.tasks
 * @param {(project: string, id: string) => object|null} deps.tasks.get
 * @param {(project: string, id: string, by: object) => void} deps.tasks.approve
 * @param {() => number} [deps.now] for tests
 */
function createDesignApprovals({ reader, versions, reviews, projectFound, standingsOf, sameTextIn, deviationsOf, feedback, tasks, now = Date.now }) {
  const sameTextOf = (project, topic) => { const same = sameTextIn(project); return (a, b) => same(topic, a, b); };
  // What a comparison or an approval is about, for later.
  const keysOf = ({ tasks: all }) => all.map(({ key }) => key);

  /** The topic as it is right now, for whoever acts on it at once. Synchronous. */
  function lookAt(project, topicId) {
    const { topic, state, version } = reader.lookNow(project, topicId, { patient: true });
    if (!topic) throw refusal(404, 'TOPIC_NOT_FOUND', 'Topic not found');
    if (state.why) throw refusal(409, 'TOPIC_NOT_READABLE', `The file of the topic cannot be read. ${state.why}`);
    if (!version) throw refusal(503, 'VERSIONS_UNAVAILABLE', 'The versions of design topics cannot be reached at the moment; try again');
    const standing = standingsOf(project).get(topicId) || { hasTask: false, lastCheck: null, tasks: [], approval: null };
    const same = sameTextOf(project, topicId);
    return { revision: state.revision, version, standing, work: workOf(standing), state: topicState(standing, version, same), counts: looksThatCount(standing, version, same) };
  }

  async function idOf(topicIdAsWritten) {
    await reader.ready();
    const id = await reader.topicId(topicIdAsWritten);
    if (!id) throw refusal(404, 'TOPIC_NOT_FOUND', 'Topic not found');
    return id;
  }

  // What waits on the topic all the same: an approval answers none of it.
  function openOn(project, { id, openQuestions, assumptions }) {
    return {
      deviations: deviationsOf(project).filter(({ topic }) => topic === id).map(({ id: target, task }) => ({ id: target, task: task.id })),
      questions: openQuestions.map(({ id: target, text }) => ({ id: target, text })),
      assumptions: assumptions.map(({ id: target, text }) => ({ id: target, text })),
    };
  }
  const openSaid = ({ deviations, questions, assumptions }) => [
    deviations.length && countOf(deviations.length, 'deviation'), questions.length && countOf(questions.length, 'open question'), assumptions.length && countOf(assumptions.length, 'assumption'),
  ].filter(Boolean).join(', ');

  function approveTasks(project, topicId, { version, standing, work }, by) {
    const isSubtask = new Map(standing.tasks.map(task => [task.id, task.isSubtask]));
    const wanted = [...work.review].sort((a, b) => isSubtask.get(b.id) - isSubtask.get(a.id)); // a main task after its subtasks
    const approved = [];
    for (const { id } of wanted) {
      try {
        tasks.approve(project, id, { actor: by, reason: `design topic ${topicId}, version ${version}, was approved` });
      } catch (error) {
        console.warn('[design] task not approved:', error.message);
        if (tasks.get(project, id)?.status !== 'done') {
          throw refusal(503, 'APPROVAL_NOT_FINISHED', `${approved.length ? `Approved so far: ${approved.join(', ')}. ` : 'Nothing was approved. '}${id} could not be approved, and the topic is not approved yet. Send the request again: it goes on from there`,
            { approved, left: wanted.map(task => task.id).filter(task => !approved.includes(task)) });
        }
      }
      approved.push(id);
    }
    return approved;
  }

  async function approve(project, topicIdAsWritten, body, principal) {
    const given = isObject(body) ? body : {};
    const by = actorOf(principal, given.actor);
    const { expectedRevision, expectedWork, tasks: seen } = given;
    if (!Array.isArray(seen) || seen.length > TASKS_AT_MOST || seen.some(id => typeof id !== 'string')) {
      throw refusal(400, 'APPROVAL_INVALID', 'tasks is required: the ids of the tasks in review that are approved with the topic, as work.review of the topic has them. Send [] if there are none');
    }
    if (expectedWork !== undefined && typeof expectedWork !== 'string') throw refusal(400, 'APPROVAL_INVALID', 'expectedWork must be work.seen of the topic as it was looked at');
    const id = await idOf(topicIdAsWritten);
    const described = await reader.getTopic(project, id);

    // From here on nothing yields: what is approved is what was looked at.
    const topic = lookAt(project, id);
    const { revision, version, standing, work, state, counts } = topic;
    if (typeof expectedRevision !== 'string' || !expectedRevision) {
      throw refusal(400, 'TOPIC_REVISION_REQUIRED', 'expectedRevision is required: the revision of the text that is approved', { revision, version });
    }
    if (expectedRevision !== revision || described.revision !== revision) {
      throw refusal(409, 'TOPIC_REVISION_CONFLICT', 'The topic has changed since that revision; read it again', { revision, version });
    }
    const statusOf = new Map(standing.tasks.map(task => [task.id, task.status]));
    const inReview = new Set(work.review.map(task => task.id));
    const unseen = work.review.filter(task => !seen.includes(task.id));
    // One that was approved meanwhile, such as by the first try of this request, is fine.
    const gone = seen.filter(task => !inReview.has(task) && !['done', 'archived'].includes(statusOf.get(task)));
    // One in the trash was a task of the topic; what is none was never looked at here.
    const isForeign = task => !statusOf.has(task) && tasks.get(project, task)?.design?.topic !== id;
    const [foreign, left] = [gone.filter(isForeign), gone.filter(task => !isForeign(task))];
    const said = [
      unseen.length && `${namesOf(unseen)} came to review`,
      left.length && `${left.join(', ')} cannot be approved any more`,
      foreign.length && `${foreign.join(', ')} ${foreign.length === 1 ? 'does' : 'do'} not belong to ${id}`,
    ].filter(Boolean);
    // Somebody finished a task anew, began another one, or compared the result again.
    if (!said.length && expectedWork !== undefined && expectedWork !== work.seen) said.push('somebody has worked on a task or compared the result');
    if (said.length) throw refusal(409, 'APPROVAL_CHANGED', `The topic is not as it was looked at: ${said.join(', and ')}. Nothing was approved; look at it again`, { work });

    const open = openOn(project, described);
    const waiting = openSaid(open);
    const warnings = [
      !counts.compared && !(state === 'done' && standing.approval.compared) && `Nobody had compared the result with version ${version} of ${id}. The approval says so.`,
      waiting && `Still open on ${id}: ${waiting}. The approval answers none of it.`,
      work.open.length && `Not approved, because ${work.open.length === 1 ? 'it is' : 'they are'} not finished, blocked or have a part that is: ${work.open.map(task => `${task.id} (${openSaidOf(task)})`).join(', ')}.`,
    ].filter(Boolean);
    const answer = { ok: true, id, version, open, warnings };
    if (state === 'done' && !work.review.length) return { ...answer, approval: standing.approval, approved: [], repeated: true };

    const approved = approveTasks(project, id, topic, by);
    const approval = { version, by, at: new Date(now()).toISOString(), compared: counts.compared };
    try {
      reviews.add({ project, topic: id, kind: 'approval', version, compared: approval.compared, author: by, at: approval.at, tasks: keysOf(standing) });
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      throw refusal(503, 'APPROVAL_NOT_FINISHED', `${approved.length ? `Approved: ${approved.join(', ')}. ` : ''}The approval of the topic itself was not saved. Send the request again`, { approved, left: [] });
    }
    return { ...answer, approval, approved };
  }

  async function withdraw(project, topicIdAsWritten, body, principal) {
    const by = actorOf(principal, isObject(body) ? body.actor : undefined);
    const id = await idOf(topicIdAsWritten);
    if (!reviews.of(project).get(id)?.approval) throw refusal(409, 'NOT_APPROVED', `${id} is not approved, or the approval was taken back already`);
    reviews.withdraw(project, id, { by, at: new Date(now()).toISOString() });
    return { ok: true, id, withdrawn: true };
  }

  // -------------------------------------------------------------------------
  // The comparison with the whole topic
  // -------------------------------------------------------------------------

  /** The task that carries the question about a deviation: the one that was named, or the one finished last. */
  function homeOf({ standing, work }, topicId, wanted) {
    if (wanted !== undefined && wanted !== null) {
      if (!standing.tasks.some(({ id }) => id === wanted)) throw refusal(400, 'CHECK_INVALID', `task must be the id of a task that refers to ${topicId}`);
      return wanted;
    }
    const home = (work.sendBack[0] || standing.tasks[0])?.id;
    if (!home) throw refusal(409, 'TOPIC_HAS_NO_TASK', `No task refers to ${topicId}, so nobody could go back to work on the deviation. Create a task for it that refers to the topic`);
    return home;
  }

  async function check(project, topicIdAsWritten, body) {
    const given = isObject(body) ? body : {};
    const identity = validateAgentId(given.agent, 'agent');
    if (!identity.ok) throw refusal(400, 'AGENT_INVALID', identity.error);
    const { result, version } = given;
    if (!RESULTS.includes(result)) throw refusal(400, 'CHECK_INVALID', `result must be one of ${RESULTS.join(', ')}. If nothing was compared, there is nothing to send`);
    if (!isVersion(version)) throw refusal(400, 'VERSION_INVALID', 'version is required: the number of the version you compared the result with, such as 3');
    const id = await idOf(topicIdAsWritten);
    const about = lookAt(project, id);
    const compared = versions.database.withDb(true, db => versions.history(db, project, id)).find(row => row.version === version);
    if (!compared) throw refusal(404, 'VERSION_NOT_FOUND', `${id} has no version ${version}`, { version: about.version });
    // Edits of the file in a row are one version, so its text can be another one than the agent read.
    if (compared.editedAt && given.revision !== compared.revision) {
      throw refusal(409, 'TOPIC_REVISION_CONFLICT', given.revision
        ? `The text of version ${version} was edited since you read it. Read it again and compare once more`
        : `The file was edited while it was version ${version}. Send the revision you have read as well, so that it is certain which text you compared`, { revision: compared.revision, version });
    }
    if (result === 'deviates') homeOf(about, id, given.task); // before anything is looked at
    const read = await feedback().readTopicCheck(project, { topic: id, version, result, agent: identity.id }, given);

    // It took a moment: the tasks can be others by now.
    const current = lookAt(project, id);
    const home = result === 'deviates' ? homeOf(current, id, given.task) : null;
    const at = new Date(now()).toISOString();
    const written = feedback().record(project, home, {
      ...read,
      check: { ...read.check, at },
      // One question about the whole topic at a time, on whatever task it is.
      earlier: () => deviationsOf(project).filter(deviation => deviation.topic === id && deviation.scope === 'topic')
        .map(({ id: question, task, version: compared }) => ({ id: question, task: task.id, design: { project, topic: id, version: compared, scope: 'topic' } })),
      keep: () => reviews.addWithin({ project, topic: id, kind: 'check', version, result, author: identity.id, note: read.note, at, tasks: keysOf(current.standing) }),
    });
    if (written.failed) throw refusal(503, 'CHECK_NOT_SAVED', 'The comparison was not saved. Send the request again');
    const { state, work, standing } = lookAt(project, id);
    const unfinished = work.open.length ? [`Not finished yet, or blocked: ${namesOf(work.open)}. Compare again once ${work.open.length === 1 ? 'it is' : 'they are'} built.`] : [];
    return { ok: true, id, check: standing.lastCheck, state, ...(written.question ? { question: { ...written.question, task: home } } : {}), warnings: [...written.warnings, ...unfinished] };
  }

  /**
   * The topics that wait for a comparison now that `task` is finished, its own and that of
   * its main task: `[{ topic, version, url, message }]`. Synchronous and never throws.
   */
  function due(project, task) {
    try {
      if (!projectFound(project)) return [];
      const parent = task?.parentId ? tasks.get(project, task.parentId) : null;
      const topics = [...new Set([task?.design?.topic, parent?.design?.topic].filter(Boolean))];
      return topics.flatMap((topic) => {
        const { topic: file, state: text, version } = reader.lookNow(project, topic, { patient: false });
        const standing = file && !text.why && standingsOf(project).get(topic);
        // Without a task that was finished there is no result to compare.
        if (!standing || standing.tasks.every(({ droppedAt }) => droppedAt) || topicState(standing, version, sameTextOf(project, topic)) !== 'built') return [];
        const url = `/api/projects/${encodeURIComponent(project)}/design/${topic}/check`;
        return [{
          topic, version, url,
          message: `All tasks of design topic ${topic} are built now, so the result has to be compared with the whole topic. Do it now: read the topic again, compare every point, and send the outcome with POST ${url} and { agent, result, version, note }. If the work was larger or can be seen, have a fresh agent do it, not the one who built it. No task has to be opened or created for that.`,
        }];
      });
    } catch (error) {
      console.warn('[design] comparison that is due not looked for:', error.message);
      return [];
    }
  }

  return { approve, check, due, withdraw };
}

module.exports = { createDesignApprovals };
