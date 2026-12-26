'use strict';

/**
 * T-543-15: what an agent proposed, made into rows a person can choose from.
 *
 * The answer is untrusted. Only the fields below are taken from it, each within
 * its limits; everything else is ignored, so no status, agent, priority or project
 * can come from it. An entry that cannot be used is left out, and a notice says why.
 */

const { LIMITS } = require('./design-plan-request.js');
const { closeOpenFence } = require('./task-assignment.js');

const MAX_NOTICES = 50;

// Looked at before anything is cleaned: an answer can have 4 MB.
const RAW_LINE = 2000;
const RAW_BLOCK = 5 * LIMITS.description;
const RAW_LIST = 100;

// What nobody can see and what turns the direction of a line around. The joiners
// U+200C and U+200D stay, emoji and some scripts need them.
const HIDDEN = /[\u00AD\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
const clean = text => text.toWellFormed().replace(HIDDEN, '');
const oneLine = value => (typeof value === 'string' ? clean(value.slice(0, RAW_LINE)).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim() : '');
const block = value => (typeof value === 'string' ? clean(value).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim() : '');
const shorten = (text, most) => (text.length > most ? `${text.slice(0, most - 1).toWellFormed()}…` : text);
const quoted = text => `“${shorten(text, 80)}”`;
const sameName = text => text.toLowerCase().replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// The acceptance in a description
// ---------------------------------------------------------------------------

const DONE_WHEN = /^(#{1,6}) done when ?:? ?#* ?$/i; // for a line without runs of white space

/** A description without its section "Done when": `{ text, below }`, `below` the headings that went with it. */
function withoutDoneWhen(description) {
  const kept = [];
  const below = [];
  let level = 0; // of the section that is being left out
  let fence = null;
  for (const line of description.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null; }
    else if (mark) fence = mark;
    else {
      const heading = /^(#{1,6})[ \t]/.exec(line)?.[1].length;
      if (level && heading && heading <= level) level = 0;
      if (level && heading) below.push(oneLine(line).replace(/^#+ ?/, ''));
      if (!level && heading) level = DONE_WHEN.exec(line.replace(/[ \t]+/g, ' '))?.[1].length || 0;
    }
    if (!level) kept.push(line);
  }
  return { text: kept.join('\n').trim(), below };
}

/** The text of a task: its description, with the acceptance as a section of its own. */
const describeTask = ({ description, doneWhen }) => `${closeOpenFence(description)}\n\n## Done when\n\n${doneWhen.map(item => `- ${item}`).join('\n')}`.trim();

// ---------------------------------------------------------------------------
// What may be changed
// ---------------------------------------------------------------------------

const isTaken = task => Boolean(task.claimedAt || task.leaseUntil);
const isFinished = task => ['review', 'done', 'archived'].includes(task.status);
const isStarted = task => isTaken(task) || !['backlog', 'open'].includes(task.status);
const takenBy = task => (task.agent ? `${task.agent} has taken it` : 'somebody has taken it');

/** Why this task cannot be changed for the topic, or null. */
function whyNotChangeable(task, topicId) {
  if (!task) return 'there is no such task';
  if (task.design?.topic !== topicId) return 'it does not belong to this topic';
  if (task.trashedAt) return 'it is in the trash';
  if (isTaken(task)) return takenBy(task);
  if (task.status === 'backlog' || task.status === 'open') return null;
  return task.status === 'in-progress' ? 'it is in progress' : `it is finished (${task.status})`;
}

/** Why no subtask can be created under this task, or null. */
function whyNoParent(task, sharesId) {
  if (!task) return 'there is no such task';
  if (task.trashedAt) return 'it is in the trash';
  if (task.parentId) return 'it is a subtask itself';
  if (isTaken(task)) return takenBy(task);
  if (isFinished(task)) return `it is finished (${task.status})`;
  return sharesId ? 'it shares its id with another task' : null;
}

/** A task somebody works on, with an older version of the topic. */
function runningNotice(task, version) {
  const has = task.design.version;
  if (task.trashedAt || !has || has >= version) return null;
  if (!isTaken(task) && (task.status !== 'in-progress' || task.subtaskIds?.length)) return null;
  const { id, title, status, agent } = task;
  return {
    id, title, status, agent: isTaken(task) ? agent : null, version: has,
    // Whoever holds the task has the assignment already, and does not get it anew by itself.
    message: `${id} is in progress already. It stays on version ${has}; the next claim delivers the difference, also if ${isTaken(task) && agent ? agent : 'somebody'} holds the task and claims it again.`,
  };
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keyOf = entry => (['string', 'number'].includes(typeof entry.key) ? oneLine(String(entry.key)) : '');

/** What is wrong with an answer as a whole, or null. For agent-call.js. */
function whatIsWrong(reply) {
  if (!Array.isArray(reply.tasks)) return 'tasks is not a list';
  if (!reply.tasks.every(isObject)) return 'an entry of tasks is not an object';
  const keys = reply.tasks.map(keyOf).filter(Boolean);
  return new Set(keys).size === keys.length ? null : 'two entries have the same key';
}

/** The part of the topic a row names; `id` is null if the topic has none like it. */
function placeFinder(parsed) {
  const names = new Map([['goal', { kind: 'goal', id: null, title: 'Goal' }]]);
  const add = (kind, { id, title }) => { if (!names.has(sameName(title))) names.set(sameName(title), { kind, id, title }); };
  for (const section of parsed?.sections || []) add('section', section);
  for (const element of parsed?.elements || []) add('element', element);
  return (written) => {
    const name = shorten(oneLine(written).replace(/^#+\s*/, ''), LIMITS.place);
    return name && (names.get(sameName(name)) || { kind: null, id: null, title: name });
  };
}

/**
 * @param {object} reply an answer whatIsWrong has nothing against
 * @param {object} context
 * @param {number} context.round makes the ids of the rows differ from those of other rounds
 * @param {string} context.topic
 * @param {number} context.version
 * @param {object|null} context.parsed the topic
 * @param {object[]} context.tasks tasks of the topic as they are now
 * @param {(id: string) => object|null} context.taskAt any task of the project, now
 * @param {(id: string) => boolean} context.sharesId
 * @param {(task: object) => boolean} context.isUnchanged since the agent was asked
 * @param {Set<string>} context.whole tasks whose description the agent saw completely
 * @returns {{ summary: string, rows: object[], running: object[], notices: string[] }}
 */
function readProposal(reply, { round, topic, version, parsed, tasks, taskAt, sharesId, isUnchanged, whole }) {
  const notices = [];
  const placeOf = placeFinder(parsed);
  const entries = reply.tasks.slice(0, LIMITS.rows);
  if (reply.tasks.length > entries.length) notices.push(`The agent proposed ${reply.tasks.length} tasks. Only the first ${LIMITS.rows} are shown.`);
  const existing = new Map(tasks.filter(task => !task.trashedAt).map(task => [sameName(task.title), task]));
  const changed = new Set();

  /** The row for one entry, without its parent, or a text that says why there is none. */
  function rowOf(entry, id) {
    const title = oneLine(entry.title);
    const isChange = entry.change !== null && entry.change !== undefined && entry.change !== '';
    if (isChange && !['string', 'number'].includes(typeof entry.change)) return 'A change was left out: it does not name the task it is about.';
    const task = isChange ? taskAt(oneLine(String(entry.change))) : null;
    if (isChange) {
      const name = shorten(oneLine(String(entry.change)), 40);
      const why = whyNotChangeable(task, topic);
      if (why) return `A change of ${name} was left out: ${why}.`;
      if (!isUnchanged(task)) return `A change of ${name} was left out: the task was changed while the agent planned.`;
      if (!whole.has(task.id)) return `A change of ${name} was left out: its description is too long for the request, and the agent would have lost a part of it.`;
      if (changed.has(task.id)) return `A second change of ${name} was left out.`;
    }
    const what = isChange ? `A change of ${task.id}` : title ? `The new task ${quoted(title)}` : 'A new task';
    const without = lack => `${what} was left out: it has ${lack}.`;
    if (!title) return without('no title');
    if (title.length > LIMITS.title) return without(`a title of more than ${LIMITS.title} characters`);
    // Left out by the agent, the description of an existing task stays.
    const stays = isChange && (entry.description === undefined || entry.description === null);
    const isHuge = !stays && typeof entry.description === 'string' && entry.description.length > RAW_BLOCK;
    const { text: description, below } = isHuge ? { text: '' } : withoutDoneWhen(stays ? task.description : block(entry.description));
    if (!description && !isChange && !isHuge) return without('no description');
    if (isHuge || description.length > LIMITS.description) return without(`a description of more than ${LIMITS.description} characters`);
    const statements = Array.isArray(entry.doneWhen) ? entry.doneWhen : [];
    if (statements.length > RAW_LIST) return without('too long a list of what has to be done');
    const doneWhen = statements.map(item => oneLine(item).replace(/^[-*]\s+(?:\[[ xX]\]\s+)?/, '')).filter(Boolean);
    if (!doneWhen.length) return without('nothing that says when it is done');
    if (doneWhen.length > LIMITS.doneWhen || doneWhen.some(item => item.length > LIMITS.doneWhenItem)) return without('too long a list of what has to be done');
    const place = placeOf(entry.place);
    if (!place) return without('no place in the topic it follows from');
    const row = { id, action: isChange ? 'update' : 'create', title, description, doneWhen, place, parent: null, notices: [] };
    if (below.length) row.notices.push(`The section “Done when” of the description is replaced, and ${below.map(quoted).join(', ')} below it with it.`);
    if (parsed && !place.kind) row.notices.push(`The topic has no part called ${quoted(place.title)}.`);
    if (!isChange) {
      const same = existing.get(sameName(title));
      return same ? `The new task ${quoted(title)} was left out: ${same.id} has this title already (${same.status}).` : row;
    }
    row.task = { id: task.id, title: task.title, status: task.status, version: task.design.version };
    row.before = { title: task.title, description: task.description };
    row.after = { title, description: describeTask(row) };
    row.changes = [title !== task.title && 'title', row.after.description !== task.description && 'description', task.design.version !== version && 'version'].filter(Boolean);
    if (!row.changes.length) return `A change of ${task.id} was left out: nothing would be different.`;
    const { element } = task.design;
    if (element && parsed && row.changes.includes('version') && !parsed.elements.some(({ id: known }) => known === element)) {
      row.notices.push(`${task.id} is about the part ${quoted(element)}, which the topic no longer has. It will refer to the whole topic.`);
    }
    if (task.specFile) row.notices.push(`${task.id} has a spec. It is not changed.`);
    changed.add(task.id);
    return row;
  }

  const made = entries.map((entry, i) => rowOf(entry, `${round}.${i + 1}`));
  for (const row of made) if (typeof row === 'string') notices.push(row);

  // Where new tasks belong. A parent among the entries has to stand on its own.
  const byKey = new Map(entries.map((entry, i) => [keyOf(entry), i]).filter(([key]) => key));
  const wantedParent = entry => (['string', 'number'].includes(typeof entry.parent) ? oneLine(String(entry.parent)) : '');
  function parentOf(entry) {
    const wanted = wantedParent(entry);
    if (!wanted) return null;
    const at = byKey.get(wanted);
    const row = made[at];
    if (at === undefined || row?.action === 'update') {
      const id = row?.task.id || wanted;
      const task = taskAt(id);
      const why = whyNoParent(task, sharesId(id));
      return why ? `${shorten(id, 40)} cannot be its main task: ${why}` : { task: task.id, title: task.title };
    }
    if (typeof row === 'string') return 'its main task was left out';
    return wantedParent(entries[at]) ? 'its main task is a subtask itself' : { row: row.id, title: row.title };
  }
  const placed = made.map((row, i) => (typeof row === 'string' || row.action === 'update' ? null : parentOf(entries[i])));
  const rows = [];
  const names = new Set();
  made.forEach((row, i) => {
    if (typeof row === 'string') return;
    const parent = placed[i];
    if (typeof parent === 'string') { notices.push(`The new task ${quoted(row.title)} was left out: ${parent}.`); return; }
    if (row.action === 'create') {
      const name = JSON.stringify([parent?.row ?? parent?.task ?? null, sameName(row.title)]);
      // One with subtasks stays: they would go with it.
      if (names.has(name) && !placed.some(other => other?.row === row.id)) { notices.push(`The new task ${quoted(row.title)} was left out: it was proposed twice.`); return; }
      names.add(name);
    }
    rows.push({ ...row, parent });
  });

  if (notices.length > MAX_NOTICES) notices.splice(MAX_NOTICES, Infinity, `${notices.length - MAX_NOTICES} more notices are not listed.`);
  return {
    summary: shorten(oneLine(reply.summary), LIMITS.summary),
    rows,
    running: tasks.map(task => runningNotice(task, version)).filter(Boolean),
    notices,
  };
}

module.exports = { describeTask, isFinished, isStarted, readProposal, runningNotice, whatIsWrong, whyNoParent, whyNotChangeable, withoutDoneWhen };
