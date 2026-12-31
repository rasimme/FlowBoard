/**
 * What the view beside a chat shows (D-005, T-577-2), from what FlowBoard says about the
 * conversation (`GET /api/session-tasks`) and the design topics of its project
 * (`GET …/design`). Pure, without a browser. What waits on a topic is found by
 * designStage.mjs and topicApproval.mjs, as for the tab "Design" and the overview; what is
 * decided here is only which of it belongs to this conversation, and what comes first.
 */
import { changeName, waitingOn } from '../../dashboard/src/utils/designStage.mjs';
import { isApprovalLast, stateLabel } from '../../dashboard/src/utils/designTopics.mjs';
import { tasksNamedIn } from '../../dashboard/src/utils/waitsFor.mjs';

const isBlocked = ({ workState }) => workState === 'blocked';

/** The topics this conversation is about: those of its tasks, and the one it was opened for. */
export function ownTopics(view) {
  return new Set([view?.topic, ...(view?.tasks || []).map(({ design }) => design?.topic)].filter(Boolean));
}

/**
 * Does the user have to approve this task by itself? Not while it goes with its topic: somebody
 * still works on that, or all of it is built and is compared next, or waits as a whole. "Looks
 * good" on the topic approves its tasks as well.
 */
function isApprovedAlone(task, topics) {
  const topic = topics.find(({ id }) => id === task.design?.topic);
  if (!topic?.work) return true;
  if (topic.state === 'building') return !topic.work.open.some(({ status }) => status === 'in-progress');
  return !['built', 'checked'].includes(topic.state);
}

/** The tasks in review that wait here, as something to decide. A main task comes once its parts are through. */
function tasksToApprove({ tasks = [], unassigned = [], families = [] }, topics) {
  const inReview = [...tasks, ...unassigned].filter(task => task.status === 'review' && !isBlocked(task));
  const waits = id => inReview.some(task => task.id === id);
  return inReview
    .filter(task => !families.find(({ id }) => id === task.id)?.parts.some(({ id }) => waits(id)))
    .filter(task => isApprovedAlone(task, topics))
    .map(task => ({ type: 'task', id: `task ${task.id}`, about: task.title, task, basis: JSON.stringify([task.title, task.enteredStatusAt, task.lastReport?.at]) }));
}

/**
 * All that waits for the user in this conversation and its project, in this order: what is about
 * the topics and tasks of the conversation, then the rest of the project. Within both it is the
 * order of the overview: questions, deviations, assumptions, topics to approve. A topic nobody
 * compares at the time `now` is the last of all, and only one of the conversation is here, or one
 * with a task in review whose conversation nobody knows, which would wait unseen: the others of
 * the project wait on the overview and in the tab "Design".
 */
export function waitingHere(view, design, now) {
  const own = ownTopics(view);
  const points = waitingOn(design, now);
  const of = isOwn => points.filter(({ topic, late }) => !late && own.has(topic) === isOwn);
  const unplaced = new Set((view?.unassigned || []).filter(({ status }) => status === 'review').map(task => task.design?.topic));
  return [
    ...of(true),
    ...tasksToApprove(view || {}, design?.topics || []),
    ...of(false),
    ...points.filter(({ topic, late }) => late && (own.has(topic) || unplaced.has(topic))),
  ];
}

/**
 * What comes first, `{ kind, items, … }`:
 *
 *   no-project  the conversation has no project
 *   waiting     `items`, see waitingHere
 *   building    `task`, the one the agent works on here, and `others` it has in progress as well
 *   topic       `topic`, the entry of the design topic of the conversation
 *   quiet       nothing of that
 *
 * `design` is null while it is not known. Then nobody may say that nothing waits.
 */
export function frontOf(view, design, now) {
  if (!view) return { kind: 'loading', items: [] };
  if (!view.project) return { kind: 'no-project', items: [] };
  const waiting = waitingHere(view, design, now);
  const working = [...(view.tasks || []), ...(view.unassigned || [])].filter(({ status }) => status === 'in-progress');
  // The work is in the part: a main task is in progress because of it.
  const [task, ...others] = working.filter(({ id }) => !view.families?.find(family => family.id === id)?.parts.some(part => part.id !== id && working.some(other => other.id === part.id)));
  // A topic nobody compares does not hide the work that goes on here.
  const items = task && waiting.every(({ late }) => late) ? [] : waiting;
  if (items.length) return { kind: 'waiting', items };
  if (task) return { kind: 'building', items, task, others };
  const topic = design?.topics?.find(({ id }) => id === view.topic);
  return topic ? { kind: 'topic', items, topic } : { kind: 'quiet', items };
}

/** The main task a task belongs to, with its parts; null for one that stands alone. */
export const familyOf = (view, task) => view.families?.find(({ id, parts }) => id === task.id || parts.some(part => part.id === task.id)) || null;
/** The main task whose parts build a topic, if this conversation knows it. */
export const familyOfTopic = (view, topic) => view.families?.find(family => family.topic === topic) || null;

/**
 * How far a main task is: `{ said, percent, all }`, `said` is around its title, `[before, after]`.
 * With `built`, what waits in review counts as well: it is built, though not approved.
 */
export function progressSaid({ parts }, { built = false } = {}) {
  const count = wanted => parts.filter(({ status }) => status === wanted).length;
  const [total, review] = [parts.length, count('review')];
  const done = count('done') + (built ? review : 0);
  const all = total > 0 && done === total;
  const noun = total === 1 ? 'part' : 'parts';
  const before = all && total > 1 ? `All ${total} parts of ` : `${done} of ${total} ${noun} of `;
  return { said: [before, built ? ' built' : ` done${review ? `, ${review} in review` : ''}`], percent: total ? Math.round((done / total) * 100) : 0, all };
}

const NEXT_AT_MOST = 3;
/** What comes after a task in its main task: `{ tasks, more }`, those behind it first. */
export function nextOf(family, id) {
  const parts = family?.parts || [];
  const at = parts.findIndex(part => part.id === id);
  const open = [...parts.slice(at + 1), ...parts.slice(0, Math.max(0, at))].filter(({ status }) => status === 'open' || status === 'backlog');
  return { tasks: open.slice(0, NEXT_AT_MOST), more: Math.max(0, open.length - NEXT_AT_MOST) };
}

/** "24 min", "3 h", "2 days"; empty if the time is not known. */
export function durationSaid(since, now) {
  const minutes = Math.floor((now - Date.parse(since ?? '')) / 60000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 1) return 'just started';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 1440)} days`;
}
/** The same for something that has happened. */
export function agoSaid(at, now) {
  const long = durationSaid(at, now);
  return long === 'just started' ? 'just now' : long && `${long} ago`;
}

const WORK = { blocked: ['waits', 'Blocked'], waiting: ['waits', 'Waiting'], paused: ['quiet', 'Paused'] };
/** How the work on a task stands: `{ tone, said, why }`. */
export function workSaid({ workState, workStateDetails: details, enteredStatusAt, claimedAt }, now) {
  const [tone, word] = WORK[workState] || ['works', 'In progress'];
  const long = durationSaid(WORK[workState] ? details?.setAt : enteredStatusAt || claimedAt, now);
  const why = WORK[workState] ? [details?.reason, details?.waitingFor && `Waits for ${details.waitingFor}`].filter(Boolean).join('. ') : '';
  return { tone, said: [word, long].filter(Boolean).join(' · '), why };
}

/** What stands below the title of a topic, small. */
export function topicSaid({ version, elements, images = [] }) {
  const screens = elements ? elements.filter(({ kind }) => kind === 'screen').length : images.length;
  const count = screens ? `${screens} ${screens === 1 ? 'image' : 'images'}` : '';
  return [version ? `Design, version ${version}` : 'Design', count].filter(Boolean).join(' · ');
}

/** Where a topic stands, and whether that is good: `{ tone, said }`. */
export function topicStateSaid(topic) {
  const tone = { done: 'approved', building: 'works', changed: 'waits' }[topic.state] || 'quiet';
  return { tone: topic.state === 'changed' && isApprovalLast(topic) ? 'quiet' : tone, said: stateLabel(topic.state, topic) };
}

const CHANGED_AT_MOST = 3;
/** The parts of a topic a comparison of two versions names, each once: `{ names, more }`. */
export function changedParts(comparison) {
  const names = [...new Set((comparison?.changes || []).map(changeName))];
  return { names: names.slice(0, CHANGED_AT_MOST), more: Math.max(0, names.length - CHANGED_AT_MOST) };
}

/** The beginning of this day, for what changed today. */
export function startOfDay(now) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.toISOString();
}

/** Is the agent stuck until somebody decides? Not if it only waits for other tasks. */
const needsSomebody = task => isBlocked(task) && !tasksNamedIn(task.workStateDetails?.waitingFor).only;

/** What the small sign above the chat says: `{ waits, text, name }`, or null if there is nothing to open. */
export function signOf(front) {
  if (front.kind === 'loading' || front.kind === 'no-project') return null;
  const waits = front.items.length + (front.kind === 'building' && needsSomebody(front.task) ? 1 : 0);
  return {
    waits,
    text: waits ? `FlowBoard · ${waits} waiting` : 'FlowBoard',
    name: waits ? `FlowBoard: ${waits} ${waits === 1 ? 'thing waits' : 'things wait'} for you` : 'FlowBoard: nothing waits for you',
  };
}
