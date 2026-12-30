// T-543-13: how tasks and design topics refer to each other, in words and
// numbers. Pure, without a browser. Which topic a task has, the version it holds
// on to and the result of its check come from the server as they are (`design`
// and `designCheck` of a task); nothing of it is ever read from a topic's file.
import { countOf, dateOf, isApprovalLast } from './designTopics.mjs';

export const TASK_STATUS = {
  backlog: 'Backlog',
  open: 'Open',
  'in-progress': 'In progress',
  review: 'In review',
  done: 'Done',
  archived: 'Archived',
};

/**
 * `done`, `review`, `active` or `open`, and `archived` for a task that was put away in
 * whatever status: nothing says whether it was ever done. A task in review is built and
 * waits for the user, so it does not look like one somebody works on (T-576).
 */
export function progressOf({ status }) {
  if (status === 'done' || status === 'archived' || status === 'review') return status;
  return status === 'in-progress' ? 'active' : 'open';
}

const STATUS_ORDER = ['in-progress', 'review', 'open', 'backlog', 'done', 'archived'];

const byNumber = new Intl.Collator('en', { numeric: true });

/** The tasks of a topic, also those that inherit it: what is going on first. */
export function tasksOfTopic(tasks, topic) {
  return tasks.filter(task => task.design?.topic === topic && !task.trashedAt)
    .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || byNumber.compare(a.id, b.id));
}

const isUnfinished = task => ['review', 'active', 'open'].includes(progressOf(task));

/** Is the task still to be done, and has it an earlier version of its topic than `current`? */
export const isBehind = (task, current) => isUnfinished(task) && isEarlier(task.design, current);

/** Topic → `{ done, review, active, open, total }` without archived tasks, for a list of many topics. */
export function countsByTopic(tasks) {
  const topics = new Map();
  for (const task of tasks) {
    const topic = task.design?.topic;
    if (!topic || task.trashedAt) continue;
    if (!topics.has(topic)) topics.set(topic, { done: 0, review: 0, active: 0, open: 0, total: 0 });
    const counts = topics.get(topic);
    if (progressOf(task) === 'archived') continue; // a topic with nothing else has a total of 0
    counts[progressOf(task)] += 1;
    counts.total += 1;
  }
  return topics;
}

/** Up to this many tasks each one is a mark of its own. */
export const MARKED_ONE_BY_ONE = 12;

/** What the marks beside a topic mean, `{ text, spoken }`; `spoken` is complete. */
export function countSentence({ done, review = 0, active, open, total }) {
  const parts = [`${done} done`, review > 0 && `${review} in review`, `${active} in progress`, `${open} open`].filter(Boolean).join(', ');
  const all = countOf(total, 'task');
  if (total > MARKED_ONE_BY_ONE) return { text: `${all}: ${parts}`, spoken: '' };
  return { text: done === total ? all : `${done} of ${all}`, spoken: `: ${parts}` };
}

/** The subtasks that have their topic from this task, and so get another one, or none, with it. */
export const inheritorsOf = (tasks, id) => tasks.filter(task => task.design?.inheritedFrom === id && !task.trashedAt);

/** Does the topic of this task count as checked by nothing but its report? One in the trash counts too. */
export function isOnlyCheck(task, tasks) {
  const checks = ({ design, designCheck }) => design?.topic === task.design?.topic && designCheck?.scope === 'topic' && designCheck.result === 'matches';
  return checks(task) && !tasks.some(other => other.id !== task.id && checks(other));
}

/** Open tasks that refer to no topic. That is normal; they are only counted. */
export const openWithoutTopic = tasks => tasks.filter(task => !task.design && !task.trashedAt && isUnfinished(task));

/** Was the task planned with, or does it hold on to, an earlier version than `current`? */
export const isEarlier = ({ version } = {}, current) => Boolean(version && current && version < current);

/**
 * The version a topic has now, if `latest` can be it. A task can know a newer one
 * first; then the topic is still to be read again, and its version is not known.
 */
export const currentVersion = (latest, ...known) => (latest && !known.some(version => version > latest) ? latest : null);

/**
 * Which version a task has and which one the topic has now. `current` is null
 * while that is not known. `changed` says that the two are different ones.
 */
export function versionSentence({ version, pinned }, current) {
  const has = version && (pinned ? `Held at version ${version}` : `Planned for version ${version}`);
  if (!has) return { text: current ? `Planned without a version, now version ${current}` : 'Planned without a version', changed: false };
  if (!current) return { text: has, changed: false };
  if (version === current) return { text: `${has}, the current one`, changed: false };
  return { text: `${has}, now version ${current}`, changed: true };
}

/**
 * What the agent reported on the topic when it completed the task, or null.
 * `tone` is `ok` only for a result that matches the version the topic has now.
 */
export function checkSentence(check, current) {
  if (!check) return null;
  const { result, version, scope, agent, at } = check;
  const by = [agent && `Reported by ${agent}`, dateOf(at)].filter(Boolean).join(', ');
  if (result === 'unchecked') return { tone: 'none', text: 'The result was not compared with the design', by };
  const what = scope === 'topic' ? 'The whole topic was checked: the result' : 'The result';
  const says = result === 'matches' ? 'matches' : 'deviates from';
  if (!version) return { tone: result === 'matches' ? 'none' : 'warn', text: `${what} ${says} the design, but the report names no version and counts for none`, by };
  const older = isEarlier({ version }, current);
  return {
    tone: result !== 'matches' ? 'warn' : version === current ? 'ok' : 'none',
    text: `${what} ${says} version ${version}${older ? `. It was not compared with version ${current}` : ''}`,
    by,
  };
}

/** The version the result of a task belongs to: the one it holds, or a later one it was found to match. */
export const comparedFrom = ({ design, designCheck: check }) => Math.max(design.version || 0, (check?.result === 'matches' && check.version) || 0) || null;

/**
 * The one thing to know about the design of a task (T-543-29), the most urgent first, or null:
 * `{ kind, tone, text, action }`. `current` is the version the topic has now, null while
 * that is not known; `waits` whether a deviation of this task waits for an answer, null where
 * that is not known. `gone`: the file is not there, `kept` its last version. `failed`: the topic
 * could not be read, `read` that an earlier answer is there. `lostPart` is a part the task is
 * about and the topic does not have; that is no news to a task that is over.
 */
export function designNotice(task, { current = null, waits = false, gone = false, kept = null, failed = false, read = true, lostPart = null } = {}) {
  const { design, designCheck: check } = task;
  if (gone) return { kind: 'gone', tone: 'warn', text: 'Design file is missing', action: kept ? 'Last version' : null };
  if (failed && !read) return { kind: 'failed', tone: 'warn', text: 'Design cannot be loaded', action: 'Try again' };
  const deviates = check?.result === 'deviates';
  if (waits || (deviates && waits === null)) return { kind: 'deviates', tone: 'warn', text: 'Built differently', action: 'Compare' };
  if (failed) return { kind: 'failed', tone: 'warn', text: 'Design may be out of date', action: 'Try again' };
  // Accepting it makes a new version, which is no news to this task.
  if (deviates) return { kind: 'settled', tone: 'none', text: 'Built differently, already decided', action: null };
  const matches = check?.result === 'matches';
  const over = ['done', 'archived'].includes(task.status);
  // What is over stays as it is: a later version is no news to it, and it would say so for good.
  if (design.pinned && !over && isEarlier({ version: comparedFrom(task) }, current)) return { kind: 'changed', tone: 'warn', text: 'Design changed since start', action: 'See changes' };
  if (lostPart && !over) return { kind: 'part', tone: 'warn', text: `“${lostPart}” is no longer in the design`, action: null };
  if (matches) {
    // Only a match with the version there is now looks good.
    return current && check.version === current
      ? { kind: 'matches', tone: 'ok', text: 'Matches the design', action: null }
      : { kind: 'matched', tone: 'none', text: 'Matched the design when it was checked', action: null };
  }
  return check ? { kind: 'unchecked', tone: 'open', text: 'Not checked against the design', action: null } : null;
}

/**
 * The version a topic can be compared with on its page: the one that was checked, or approved,
 * last, if the text is another one by now. A report that nothing was compared is
 * no check.
 */
export function lastChecked(topic) {
  const { lastCheck, approval, state, version, currentVersion = version } = topic;
  if (state === 'checked' || state === 'done') return null;
  if (isApprovalLast(topic)) return isEarlier(approval, currentVersion) ? approval.version : null;
  if (!lastCheck || lastCheck.result === 'unchecked') return null;
  return isEarlier(lastCheck, currentVersion) ? lastCheck.version : null;
}
