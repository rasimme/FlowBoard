'use strict';

/**
 * T-543-7, T-576: how far a design topic is. It follows from its tasks, from the last
 * comparison with the whole topic and from the approval of the user, and is never written
 * in the file. Pure functions, but for the time of the last work on a task, which the
 * events know.
 *
 *   draft     no task refers to it, and nothing else is known
 *   building  a task is not finished
 *   built     all of them are, and nobody has compared the result with the whole topic
 *   checked   that was done, and nothing has changed since: it waits for the user
 *   done      the user has approved it, and nothing has changed since
 *   changed   the topic says something else than what was compared or approved
 *
 * A comparison and an approval are about what there was at that moment. So they do not
 * count any more once the text is another one, once somebody has worked on a task since, or
 * once another task refers to the topic that is not over yet.
 */

const crypto = require('node:crypto');
const { FINISHED } = require('./design-feedback.js');

const SENT_BACK_AT_MOST = 20; // tasks offered for that

// ---------------------------------------------------------------------------
// When a task was worked on last
// ---------------------------------------------------------------------------

const UNFINISHED = "('backlog', 'open', 'in-progress')";
const statusOf = value => `json_extract(data, '$.${value}.flowboard.status')`;
const isOpen = value => `${statusOf(value)} IN ${UNFINISHED}`;
// Putting an unfinished task in the archive is no work on it.
const WORKED = `(${isOpen('new_value')} OR (${isOpen('old_value')} AND ${statusOf('new_value')} IS NOT 'archived'))`;
const ARCHIVED = `${statusOf('new_value')} = 'archived' AND ${statusOf('old_value')} IS NOT 'archived'`;

/**
 * `(task) => { workedAt, droppedAt }`, for a cached task of hzl-service.js. `workedAt` of an
 * unfinished one is when it came to its status. A finished one keeps that of its last work,
 * also if it is approved, archived, or deleted and restored with its project. `droppedAt` is
 * when it was archived without being finished. Both can be null.
 * @param {() => object} getDb the connection to the events
 */
function createWorkTimes(getDb) {
  const known = new Map(); // task -> what it was asked for, and the answer
  const last = (ulid, wanted, columns = 'timestamp') => getDb().prepare(`SELECT ${columns} FROM events
    WHERE task_id = ? AND +type = 'task_updated' AND ${wanted} ORDER BY id DESC LIMIT 1`).all(ulid)[0];
  return ({ _ulid: ulid, status, enteredStatusAt }) => {
    if (!FINISHED.has(status)) return { workedAt: enteredStatusAt || null, droppedAt: null };
    // It cannot have been open since without entering its status anew.
    const asked = `${status} ${enteredStatusAt}`;
    if (known.get(ulid)?.asked !== asked) {
      const archived = status === 'archived' && last(ulid, ARCHIVED, `timestamp, ${isOpen('old_value')} AS unfinished`);
      known.set(ulid, { asked, workedAt: last(ulid, WORKED)?.timestamp || null, droppedAt: archived?.unfinished ? archived.timestamp : null });
    }
    const { workedAt, droppedAt } = known.get(ulid);
    return { workedAt, droppedAt };
  };
}

// ---------------------------------------------------------------------------
// What is known of the topics
// ---------------------------------------------------------------------------

/** Approved, or put away. A task in review is finished, but nobody has approved it. */
const isOver = ({ status }) => status === 'done' || status === 'archived';

/**
 * What the tasks of a project say about its topics: topic -> `{ hasTask, lastCheck, tasks }`.
 * A task in the trash is no task of the topic any more, but what it found out still counts.
 * `tasks` are `{ key, id, title, status, blocked, isSubtask, hasSubtasks, closed, since,
 * droppedAt, left }`: `key` stays the same whatever becomes of the task, `closed` cannot go
 * back to work, `since` is the time of the last work. A main task follows its subtasks, so its
 * own time says nothing once it is finished; `left` are those of them that are not over,
 * whatever topic they have.
 * @param {Iterable<{ key, id, title, status, design, designCheck, trashedAt, parentId, blocked, workedAt, droppedAt }>} tasks
 *   all of the project
 */
function standings(tasks) {
  const all = [...tasks];
  const statusOf = new Map(all.map(({ id, status }) => [id, status]));
  const parts = new Map(); // main task -> its subtasks
  for (const task of all) {
    if (!task.parentId) continue;
    if (!parts.has(task.parentId)) parts.set(task.parentId, []);
    parts.get(task.parentId).push(task);
  }
  const topics = new Map();
  const of = topic => {
    if (!topics.has(topic)) topics.set(topic, { hasTask: false, lastCheck: null, tasks: [] });
    return topics.get(topic);
  };
  for (const { key = null, id, title = '', status, design, designCheck: check, trashedAt, parentId = null, blocked = false, workedAt = null, droppedAt = null } of all) {
    if (design && !trashedAt) {
      const standing = of(design.topic);
      const hasSubtasks = parts.has(id);
      standing.hasTask = true;
      standing.tasks.push({
        key, id, title, status, blocked, isSubtask: Boolean(parentId), hasSubtasks,
        closed: status === 'archived' && statusOf.get(parentId) === 'archived',
        since: hasSubtasks && FINISHED.has(status) ? null : workedAt,
        droppedAt,
        left: (parts.get(id) || []).filter(part => !part.trashedAt && !isOver(part)).map(part => part.id),
      });
    }
    if (check?.scope !== 'topic') continue;
    const standing = of(check.topic);
    if (standing.lastCheck && standing.lastCheck.at > check.at) continue;
    const { version, result, agent, at } = check;
    standing.lastCheck = { version, result, task: id, agent, at };
  }
  return topics;
}

const NOTHING = Object.freeze({ hasTask: false, lastCheck: null, tasks: Object.freeze([]), approval: null });

/** `standings` with what was recorded for the topics themselves, see design-reviews.js. */
function withReviews(known, reviews) {
  const all = new Map(known);
  for (const [topic, { check, approval, seen = {} }] of reviews) {
    const standing = known.get(topic) || NOTHING;
    const { lastCheck } = standing;
    const isLast = check && !(lastCheck?.at > check.at);
    all.set(topic, { ...standing, lastCheck: isLast ? check : lastCheck, approval, seen: { check: (isLast && seen.check) || null, approval: seen.approval || null } });
  }
  return all;
}

/**
 * Which of the two still counts: `{ approved, compared, changed }`. `changed` says that one
 * of them would, if the topic had not another text now.
 * `seen` has the keys of the tasks the topic had then, as far as that was noted: one that was
 * linked to it later is new to the topic, however old it is, until it is over (T-576).
 * @param {number|null} version the current one, null if it is not known
 * @param {(a: number, b: number) => boolean} sameText of two versions, see design-routes.js
 */
function looksThatCount({ lastCheck, approval = null, tasks = [], seen = {} }, version, sameText) {
  const isLinkedSince = (task, there) => Boolean(there) && !isOver(task) && !there.includes(task.key);
  // Whoever compares by completing a task is done with it only after that.
  const isLatest = look => Boolean(look?.version && version)
    && !tasks.some(task => task.id !== look.task && (task.since > look.at || isLinkedSince(task, look === approval ? seen.approval : seen.check)));
  const isAboutThis = look => look.version === version || (look.version < version && sameText(look.version, version));
  const comparison = lastCheck?.result === 'unchecked' ? null : lastCheck;
  const counts = look => isLatest(look) && isAboutThis(look);
  return {
    approved: counts(approval),
    compared: counts(comparison),
    changed: [approval, comparison].some(look => isLatest(look) && look.version < version && !isAboutThis(look)),
  };
}

const isUnfinished = ({ status }) => !FINISHED.has(status);

function topicState(standing, version, sameText) {
  const { approved, compared, changed } = looksThatCount(standing, version, sameText);
  if (approved) return 'done';
  if (compared) return 'checked';
  if (changed) return 'changed';
  if (!standing.hasTask) return 'draft';
  return (standing.tasks || []).some(isUnfinished) ? 'building' : 'built';
}

const named = ({ id, title }) => ({ id, title });

/**
 * A short text that is another one once somebody has worked on a task of the topic, or has
 * compared it. An approval changes nothing of it, so whoever goes on with one that stopped
 * halfway still has the right one.
 */
function fingerprintOf({ tasks = [], lastCheck = null }) {
  const stateOf = ({ status, droppedAt }) => (droppedAt ? 'dropped' : FINISHED.has(status) ? 'finished' : status);
  const work = tasks.map(task => [task.id, stateOf(task), Boolean(task.blocked), task.since || null]).sort(([a], [b]) => (a < b ? -1 : 1));
  return crypto.createHash('sha256').update(JSON.stringify([work, lastCheck?.at || null, lastCheck?.result || null])).digest('base64url').slice(0, 22);
}

/**
 * What an approval of the topic does with its tasks, and which ones can go back to work:
 *   seen      what the approval is about, see fingerprintOf
 *   review    it approves these
 *   open      these stay as they are: not finished, blocked in review, or a main task with a
 *             part that is `left`: not finished, and not approved with it either
 *   dropped   these were archived without being finished
 *   sendBack  the ones that were finished last come first
 *   workedAt  when somebody last worked on one of them, or put one away unfinished; null if
 *             nobody knows
 */
function workOf(standing) {
  const { tasks = [] } = standing;
  const ready = new Set(tasks.filter(({ status, blocked }) => status === 'review' && !blocked).map(({ id }) => id));
  const leftOf = ({ left = [] }) => left.filter(part => !ready.has(part));
  const isApproved = task => ready.has(task.id) && !leftOf(task).length;
  const finished = tasks.filter(task => FINISHED.has(task.status) && !task.closed && !task.droppedAt);
  // The work is in the subtasks.
  const single = finished.filter(({ hasSubtasks }) => !hasSubtasks);
  return {
    seen: fingerprintOf(standing),
    review: tasks.filter(isApproved).map(named),
    open: tasks.filter(task => !isOver(task) && !isApproved(task)).map(task => ({
      ...named(task), status: task.status, blocked: task.blocked, ...(ready.has(task.id) ? { left: leftOf(task) } : {}),
    })),
    dropped: tasks.filter(({ droppedAt }) => droppedAt).map(named),
    sendBack: (single.length ? single : finished).sort((a, b) => (b.since || '').localeCompare(a.since || '')).slice(0, SENT_BACK_AT_MOST).map(named),
    workedAt: tasks.flatMap(({ since, droppedAt }) => [since, droppedAt]).filter(Boolean).sort().at(-1) || null,
  };
}

/** Adds `lastCheck`, `approval`, `state` and `work` to topics as the reader describes them. */
async function addStandings(topics, known, sameText) {
  let since = Date.now();
  for (const topic of topics) {
    const standing = known.get(topic.id) || NOTHING;
    topic.lastCheck = standing.lastCheck;
    topic.approval = standing.approval || null;
    topic.state = topicState(standing, topic.currentVersion ?? topic.version, (a, b) => sameText(topic.id, a, b));
    topic.work = workOf(standing);
    if (Date.now() - since < 20) continue;
    await new Promise(resolve => setImmediate(resolve)); // other requests in between
    since = Date.now();
  }
  return topics;
}

module.exports = { NOTHING, addStandings, createWorkTimes, looksThatCount, standings, topicState, withReviews, workOf };
