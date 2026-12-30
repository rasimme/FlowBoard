// T-576: the end of a design topic, as somebody reads it before they approve it. Everything
// comes from the answer of the design API: what an approval takes along is worked out by the
// server (`work` of a topic) and nowhere else. Pure, without a browser, so that every view
// says the same: the page of a topic, the stage of the overview, a panel beside a chat.
import { pointsOf, waitingSentence } from './designPoints.mjs';
import { TASK_STATUS } from './designTasks.mjs';
import { countOf, dateOf, stateLabel } from './designTopics.mjs';

/** What the buttons say. */
export const LOOKS_GOOD = 'Looks good';
export const IS_OFF = 'Something is off';
/** What an approval answers. */
export const ASKED = 'Does the result look good?';

// Names that say nothing about who it was. The dashboard itself sends the first one.
const NOBODY = new Set(['human', 'user', 'unknown']);
const byWhom = name => (name && !NOBODY.has(name.toLowerCase()) ? ` by ${name}` : '');
const onDay = at => (dateOf(at) ? ` on ${dateOf(at)}` : '');
const isCompared = check => Boolean(check && check.result !== 'unchecked' && check.version);

/** A task by its title. An id FlowBoard gave it because several have the same says nothing. */
export const taskSaid = ({ id, title }) => (/\.dup_/.test(id) ? `“${title}”` : `“${title}” (${id})`);
const statusSaid = ({ status, blocked, left = [] }) => (blocked ? 'blocked' : `${(TASK_STATUS[status] || status).toLowerCase()}${left.length ? ', but not all of its parts are finished' : ''}`);

/** Whether anybody compared the result with the whole topic, and what came out. */
function comparedSaid({ state, lastCheck, approval, deviations = [] }) {
  if (state === 'done') return approval?.compared ? '' : 'Nobody had compared the result with the whole topic before that.';
  if (!isCompared(lastCheck)) return 'Nobody has compared the result with the whole topic yet. You can ask your agent for that first, or decide without it.';
  const by = `The result was compared with the whole topic${byWhom(lastCheck.agent)}${onDay(lastCheck.at)}`;
  if (state !== 'checked') return `${by}, in version ${lastCheck.version}. Since then the topic or its tasks have changed, so that does not count any more.`;
  if (lastCheck.result === 'matches') return `${by}: it matches.`;
  // What differed is open, or the user took it as built: else the topic would not count as checked.
  return deviations.length ? `${by}: it differs.` : `${by}: it differed, and you have accepted what was built.`;
}

/** The approval there is, or was, in a sentence; empty without one. */
function approvalSaid({ state, approval }) {
  if (!approval) return '';
  const said = `Version ${approval.version} was approved${onDay(approval.at)}${approval.by ? byWhom(approval.by) : ', but nobody said by whom'}.`;
  return state === 'done' ? said : `${said} Since then the topic or its tasks have changed.`;
}

/**
 * What somebody has to know about the approval of a topic, or null if there is nothing to say
 * or to do. `topic` is an entry of the design list, or the answer for one topic.
 *
 *   state     as the server says
 *   head      the state in a few words, `title` what is to be decided, or what was
 *   canApprove, canWithdraw   which buttons there are
 *   said      sentences, in this order
 *   note      what the agent wrote about the comparison that counts now, or ''
 *   approves  `[{ id, title }]`, the tasks in review that are approved with it
 *   stays     `[{ id, title, status, blocked, left }]`, those that are not
 *   droppedSaid  how many were archived without being finished, or ''
 *   sendBack  `[{ id, title }]`, tasks that can go back to work, the last finished one first
 *   open      what waits on the topic all the same, in a sentence, or ''
 *   request   what an approval of exactly this sends
 */
export function approvalOf(topic) {
  const { state, file, revision, currentVersion, interpreted, lastCheck, approval, work } = topic || {};
  // An earlier text, one that is gone, or an answer of an earlier FlowBoard.
  if (!file || !revision || currentVersion !== undefined || !work) return null;
  const { review: approves, open: stays, sendBack, dropped = [], seen } = work;
  const isAtWork = stays.some(({ status }) => status === 'in-progress');
  // Something is left for later, and nobody works on it: it can be good as it is.
  const isPaused = state === 'building' && !isAtWork && sendBack.length > 0;
  const canApprove = ['built', 'checked', 'changed'].includes(state) || isPaused;
  if (!canApprove && !approval) return null;
  const points = pointsOf(topic);
  const waiting = waitingSentence({ needs: [...points.deviations, ...points.questions], assumed: points.assumptions });
  let open = '';
  if (waiting) open = `Still open on this topic: ${waiting}. ${state === 'done' ? 'The approval did not answer that.' : 'Your approval does not answer that.'}`;
  else if (!interpreted) open = 'FlowBoard cannot read the text of this topic, so it cannot say whether something is still open.';
  const counts = canApprove ? [
    approves.length ? `${LOOKS_GOOD} also approves ${countOf(approves.length, 'task')} in review` : 'No task is in review, so no task changes',
    stays.length ? `${countOf(stays.length, 'task stays as it is', 'tasks stay as they are')}` : '',
  ] : ['', ''];
  return {
    state,
    head: state === 'building' ? 'Not everything is built yet' : stateLabel(state, topic),
    title: { done: 'Approved', building: canApprove ? ASKED : 'Not everything is built yet' }[state] || ASKED,
    canApprove,
    canWithdraw: state === 'done',
    said: [approvalSaid(topic), canApprove || state === 'done' ? comparedSaid(topic) : ''].filter(Boolean),
    note: state === 'checked' && lastCheck?.note ? lastCheck.note : '',
    approves,
    approvesSaid: counts[0],
    stays,
    staysSaid: counts[1],
    droppedSaid: canApprove && dropped.length ? `${countOf(dropped.length, 'task was', 'tasks were')} archived without being finished.` : '',
    sendBack,
    open,
    // An earlier FlowBoard does not say what the work looked like.
    request: { expectedRevision: revision, tasks: approves.map(({ id }) => id), ...(seen ? { expectedWork: seen } : {}) },
  };
}

/** Before the words of the agent. */
export const ITS_NOTE = 'Its note:';

/** The same without lists, for a view with little room: every task is named in a sentence. */
export function approvalInShort({ said, note, approves, approvesSaid, stays, staysSaid, droppedSaid, open }) {
  return [
    ...said,
    note && `${ITS_NOTE} ${note}`,
    approvesSaid && `${approvesSaid}${approves.length ? `: ${approves.map(taskSaid).join(', ')}` : ''}.`,
    staysSaid && `${staysSaid}: ${stays.map(task => `${taskSaid(task)}, ${statusSaid(task)}`).join('; ')}.`,
    droppedSaid,
    open,
  ].filter(Boolean);
}

/** The status of a task that stays, for a list. */
export const staySaid = statusSaid;

/** What was done, in a sentence, from the answer of the server. */
export function approvedSaid(title, { approved = [], repeated = false } = {}) {
  if (repeated) return `“${title}” was approved already.`;
  return `“${title}” is done.${approved.length ? ` ${countOf(approved.length, 'task is', 'tasks are')} approved.` : ''}`;
}

/** So long an agent has to compare what is built, before the user is asked without that. */
export const LEFT_ALONE_MS = 30 * 60 * 1000;
/** Is there a result at all? Not if every task was archived without being finished. */
const isAnyBuilt = ({ review, sendBack, dropped = [] }) => review.length > 0 || sendBack.length > 0 || !dropped.length;
/** All of it is built, and since then nobody has compared it or gone on with it. If nobody knows since when, it was long ago. */
const isLeftAlone = ({ state, work }, now) => state === 'built' && isAnyBuilt(work) && !(now - Date.parse(work?.workedAt) < LEFT_ALONE_MS);

/**
 * The topics of a project that wait for their approval at the time `now`: first those that were
 * compared, the oldest comparison first, then those nobody compares, `late`, the oldest work first.
 */
export function approvalsIn({ topics = [] } = {}, now = Date.now()) {
  const since = ({ late, entry }) => String((late ? entry.work.workedAt : entry.lastCheck?.at) || '');
  return topics.filter(topic => (topic.state === 'checked' || isLeftAlone(topic, now)) && approvalOf(topic)?.canApprove).map(topic => ({
    type: 'approval', key: 'approval', topic: topic.id, topicTitle: topic.title, revision: topic.revision, late: topic.state === 'built',
    about: `“${topic.title}” is ${topic.state === 'built' ? 'built, but not checked' : 'checked'}. Does it look good?`, entry: topic,
    // Another text, other tasks or another comparison is something else to decide.
    basis: JSON.stringify([topic.revision, topic.work, topic.lastCheck?.at]),
  })).sort((a, b) => a.late - b.late || since(a).localeCompare(since(b)));
}

export const OFF_KEY = 'topic:off';
/**
 * What is wrong with a result, as a point of designAnswers.mjs: what somebody types is kept,
 * sent and sent again like every other answer. `target` is the task that goes back to work.
 */
export const offPoint = (topic, target) => ({
  type: 'rework', key: OFF_KEY, target, topic: topic.id, topicTitle: topic.title, revision: topic.revision, about: IS_OFF, basis: null,
});
