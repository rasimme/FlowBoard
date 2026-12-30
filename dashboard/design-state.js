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
 * count any more once the text is another one, or once somebody has worked on a task since.
 */

const { FINISHED } = require('./design-feedback.js');

const SENT_BACK_AT_MOST = 20; // tasks offered for that

// ---------------------------------------------------------------------------
// When a task was worked on last
// ---------------------------------------------------------------------------

const UNFINISHED = "('backlog', 'open', 'in-progress')";
const statusIn = value => `json_extract(data, '$.${value}.flowboard.status') IN ${UNFINISHED}`;

/**
 * `(task) => time or null`, for a cached task of hzl-service.js. Of an unfinished one it is
 * when it came to its status. A finished one keeps that of its last work, also if it is
 * approved, archived, or deleted and restored with its project.
 * @param {() => object} getDb the connection to the events
 */
function createWorkTimes(getDb) {
  const known = new Map(); // task -> what it was asked for, and the answer
  return ({ _ulid: ulid, status, enteredStatusAt }) => {
    if (!FINISHED.has(status)) return enteredStatusAt || null;
    // It cannot have been open since without entering its status anew.
    const asked = `${status} ${enteredStatusAt}`;
    if (known.get(ulid)?.asked !== asked) {
      const [row] = getDb().prepare(`SELECT timestamp FROM events WHERE task_id = ? AND +type = 'task_updated'
        AND (${statusIn('old_value')} OR ${statusIn('new_value')}) ORDER BY id DESC LIMIT 1`).all(ulid);
      known.set(ulid, { asked, at: row?.timestamp || null });
    }
    return known.get(ulid).at;
  };
}

// ---------------------------------------------------------------------------
// What is known of the topics
// ---------------------------------------------------------------------------

/**
 * What the tasks of a project say about its topics: topic -> `{ hasTask, lastCheck, tasks }`.
 * A task in the trash is no task of the topic any more, but what it found out still counts.
 * `tasks` are `{ id, title, status, blocked, isSubtask, hasSubtasks, closed, since }`:
 * `closed` cannot go back to work, `since` is the time of the last work. A main task follows
 * its subtasks, so its own time says nothing once it is finished.
 * @param {Iterable<{ id, title, status, design, designCheck, trashedAt, parentId, blocked, workedAt }>} tasks
 *   all of the project
 */
function standings(tasks) {
  const all = [...tasks];
  const statusOf = new Map(all.map(({ id, status }) => [id, status]));
  const parents = new Set(all.map(({ parentId }) => parentId).filter(Boolean));
  const topics = new Map();
  const of = topic => {
    if (!topics.has(topic)) topics.set(topic, { hasTask: false, lastCheck: null, tasks: [] });
    return topics.get(topic);
  };
  for (const { id, title = '', status, design, designCheck: check, trashedAt, parentId = null, blocked = false, workedAt = null } of all) {
    if (design && !trashedAt) {
      const standing = of(design.topic);
      const hasSubtasks = parents.has(id);
      standing.hasTask = true;
      standing.tasks.push({
        id, title, status, blocked, isSubtask: Boolean(parentId), hasSubtasks,
        closed: status === 'archived' && statusOf.get(parentId) === 'archived',
        since: hasSubtasks && FINISHED.has(status) ? null : workedAt,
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
  for (const [topic, { check, approval }] of reviews) {
    const standing = known.get(topic) || NOTHING;
    const { lastCheck } = standing;
    all.set(topic, { ...standing, lastCheck: check && !(lastCheck?.at > check.at) ? check : lastCheck, approval });
  }
  return all;
}

/**
 * Which of the two still counts: `{ approved, compared, changed }`. `changed` says that one
 * of them would, if the topic had not another text now.
 * @param {number|null} version the current one, null if it is not known
 * @param {(a: number, b: number) => boolean} sameText of two versions
 */
function looksThatCount({ lastCheck, approval = null, tasks = [] }, version, sameText) {
  // Whoever compares by completing a task is done with it only after that.
  const isLatest = look => Boolean(look?.version && version) && !tasks.some(({ id, since }) => id !== look.task && since > look.at);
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
 * What an approval of the topic does with its tasks, and which ones can go back to work:
 *   review    it approves these
 *   open      these stay as they are: not finished, or blocked in review
 *   sendBack  the ones that were finished last come first
 */
function workOf({ tasks = [] }) {
  const inReview = ({ status, blocked }) => status === 'review' && !blocked;
  const finished = tasks.filter(task => FINISHED.has(task.status) && !task.closed);
  // The work is in the subtasks.
  const single = finished.filter(({ hasSubtasks }) => !hasSubtasks);
  return {
    review: tasks.filter(inReview).map(named),
    open: tasks.filter(task => isUnfinished(task) || (task.status === 'review' && task.blocked)).map(task => ({ ...named(task), status: task.status, blocked: task.blocked })),
    sendBack: (single.length ? single : finished).sort((a, b) => (b.since || '').localeCompare(a.since || '')).slice(0, SENT_BACK_AT_MOST).map(named),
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
