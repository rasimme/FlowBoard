'use strict';

/**
 * T-543-15: what an agent is asked when tasks are planned from a design topic:
 * the topic, its tasks, and what changed since the versions those tasks have.
 *
 * All of it is untrusted text and goes to agent-call.js as data. What does not
 * fit is shortened the way it is for an assignment, and `notices` says so.
 */

const { ARGUMENT_MAX_BYTES, buildPrompt } = require('./agent-call.js');
const { defuseMarker } = require('./delimited-block.js');

const LIMITS = Object.freeze({
  rows: 30,            // tasks in one proposal
  title: 128,          // as for every task
  description: 4000,
  doneWhen: 10,        // entries, and how long one can be
  doneWhenItem: 400,
  summary: 500,
  place: 200,
  notes: 5,            // earlier requests for changes that are repeated
});

// Characters for each part of the data, before anything is scaled down.
const ROOM = Object.freeze({ topic: 16000, changes: 16000, tasks: 24000, proposal: 24000 });
const SCALES = [1, 0.7, 0.5, 0.35, 0.25];
const CHANGED_VERSIONS = 5;  // the newest versions tasks have, each with its difference
const FINISHED_CHARS = 600;  // of the description of a task that cannot be changed
const CUT_CHARS = 300;       // of one that could be, but is too long

const RULES = `You plan tasks for a project. A design topic says what should be true in the end, tasks say what to do next for it. Compare the topic with the tasks it has, and propose the tasks that are missing, and changes to tasks that nobody has started.

You have no tools, and nothing you answer is carried out: a person reads the proposal, chooses from it and confirms it.

What there is
- "design-topic" is the text of the topic. Its images are not shown to you.
- "tasks" are all tasks of this topic, and the main tasks above them. "version" is the version of the topic a task was made for.
- "changes-since-version-N" is what changed in the topic since the version some of these tasks have.

Rules
- Never plan twice. What an existing task covers, whatever its status, gets no new task. If nothing is missing, answer with an empty list and say so in the summary.
- Plan as few tasks as possible. A small topic needs one or two. Split only what can be done and checked on its own. Never more than ${LIMITS.rows}.
- Finished tasks stay as they are. If the topic has changed since, plan a new task for what is different now.
- Tasks somebody works on stay as they are too, and FlowBoard gives their agent the difference. Propose nothing for them.
- Only a task with "changeable": true can be changed, and only its title, description and doneWhen. Change it if the topic changed in what the task is about; it then follows the current version. Keep everything in its description that still holds: what you leave out is lost.
- A new task stands alone or under one main task: an existing one with "canBeParent": true, or another new task. There is only one level.
- Plan nothing that depends on an open question of the topic; name the question in the summary.
- You cannot set status, priority, agent or project, and you write no specs.

Each task
- title: what is there when it is done, on one line, up to 100 characters.
- description: one to four sentences on what to do and what does not belong to it. Do not copy the topic; whoever takes the task gets it.
- doneWhen: one to five statements somebody can check, each on one line.
- place: the heading in the topic the task follows from, exactly as it is written there, or "Goal".
- Write in the language of the topic.`;

const FORM = `Respond with EXACTLY ONE JSON object and nothing else: no markdown, no code fences, no commentary.
{
  "summary": "<one or two sentences for the person: what the proposal is about, and what stays as it is>",
  "tasks": [
    {
      "key": "<a short name for this entry, such as n1>",
      "change": null or "<id of the existing task to change>",
      "parent": null or "<id of an existing task, or the key of another new entry>",
      "title": "<title>",
      "description": "<description, without the statements of doneWhen>",
      "doneWhen": ["<statement>"],
      "place": "<heading in the topic>"
    }
  ]
}`;

/** The first request, or one that asks for changes to `proposal`. */
function instructions(notes) {
  if (!notes.length) return RULES;
  // The person's own words, so they stand with the instructions, each on one line.
  const asked = notes.slice(-LIMITS.notes).map((note, i) => `${i + 1}. ${defuseMarker(JSON.stringify(note))}`);
  return [
    RULES, '',
    'You have made a proposal already, "last-proposal". The person read it and asks for changes, the newest request last:',
    ...asked,
    'Follow them as far as the rules allow. An existing task the person names can be a main task too. Answer with the whole proposal, not only with what is different.',
  ].join('\n');
}

const json = value => JSON.stringify(value);

/**
 * The tasks as JSON lines within `room` characters. First come those that can be
 * changed, whose text counts most, last the ones finished longest ago.
 */
function describeTasks(tasks, room) {
  const rank = task => (task.changeable ? 0 : task.finished ? 2 : 1);
  const order = [...tasks].sort((a, b) => rank(a) - rank(b) || (b.enteredStatusAt || '').localeCompare(a.enteredStatusAt || ''));
  const shown = [];
  let used = 0;
  for (const task of order) {
    const entry = {
      id: task.id, title: task.title, status: task.status, version: task.version, parent: task.parentId,
      changeable: task.changeable, canBeParent: task.canBeParent, ...(task.ofTopic ? {} : { ofThisTopic: false }), description: '',
    };
    const size = json(entry).length + 1;
    if (used + size > room) continue;
    used += size;
    shown.push({ task, entry });
  }
  const whole = new Set(); // whose description the agent sees completely
  let shortened = 0;
  for (const { task, entry } of shown) {
    const text = task.description;
    const fits = length => used + json(text.slice(0, length)).length <= room;
    const most = task.changeable ? LIMITS.description : FINISHED_CHARS;
    if (text.length <= most && fits(text.length)) {
      entry.description = text;
      whole.add(task.id);
    } else {
      const length = Math.min(text.length, task.changeable ? CUT_CHARS : most);
      if (fits(length)) entry.description = `${text.slice(0, length).toWellFormed()} […]`;
      if (task.changeable) entry.changeable = false; // it would lose what the agent does not see
      shortened += 1;
    }
    used += json(entry.description).length;
  }
  return { text: shown.map(({ entry }) => json(entry)).join('\n'), whole, shortened, leftOut: tasks.length - shown.length };
}

/** The last proposal, with the descriptions cut that do not fit. */
function describeProposal({ summary, rows }, room) {
  const entry = (row, most) => ({
    key: row.id, change: row.task?.id ?? null, parent: row.parent?.row ?? row.parent?.task ?? null,
    title: row.title, description: row.description.length > most ? `${row.description.slice(0, most).toWellFormed()} […]` : row.description,
    doneWhen: row.doneWhen, place: row.place.title,
  });
  let text = '';
  for (const most of [Infinity, 1000, 300, 0]) {
    text = json({ summary, tasks: rows.map(row => entry(row, most)) });
    if (text.length <= room) break;
  }
  return text;
}

const plural = (count, one, more) => `${count} ${count === 1 ? one : more}`;

/**
 * @param {object} basis
 * @param {string} basis.topic id
 * @param {number} basis.version
 * @param {string} basis.content
 * @param {object|null} basis.parsed
 * @param {string} basis.url address of the topic, for notes on what is left out
 * @param {object[]} basis.tasks `{ id, title, status, version, parentId, description,
 *   changeable, canBeParent, finished, ofTopic, enteredStatusAt }`
 * @param {{ from: number, changes: object[] }[]} basis.differences the newest first
 * @param {object} [round]
 * @param {string[]} [round.notes] what the person asked to change, oldest first
 * @param {object} [round.proposal] the proposal the last one is about
 * @returns {Promise<{ request: { instructions, data, form }, whole: Set<string>, notices: string[] }>}
 *   `whole`: the tasks whose description the agent sees completely
 */
async function planRequest(basis, { notes = [], proposal = null } = {}) {
  const { shortenTopic, shortenChanges } = await import('./design-shorten.mjs');
  const differences = basis.differences.slice(0, CHANGED_VERSIONS);
  let result;
  for (const scale of SCALES) {
    const room = part => Math.floor(ROOM[part] * scale);
    const topic = shortenTopic(basis, { url: basis.url, maxChars: room('topic') });
    const changed = differences.map(({ from, changes }) => ({
      from,
      ...shortenChanges(changes, { url: `${basis.url}/changes?from=${from}&to=${basis.version}`, maxChars: Math.floor(room('changes') / differences.length) }),
    }));
    const tasks = describeTasks(basis.tasks, room('tasks'));
    const request = {
      instructions: instructions(notes),
      data: [
        { label: `design-topic ${basis.topic} version ${basis.version}`, content: topic.content },
        ...changed.map(({ from, entries }) => ({ label: `changes-since-version-${from}`, content: entries.map(json).join('\n') })),
        { label: 'tasks', content: tasks.text || 'This topic has no tasks yet.' },
        ...(proposal ? [{ label: 'last-proposal', content: describeProposal(proposal, room('proposal')) }] : []),
      ],
      form: FORM,
    };
    const older = basis.differences.length - differences.length;
    const notices = [
      topic.truncated && 'The topic is too long for one request, so the agent got a shortened text.',
      changed.some(({ truncated }) => truncated) && 'What changed since the versions of the tasks is too long for one request, so the agent got it shortened.',
      older && `What changed since ${plural(older, 'older version', 'older versions')} was not given to the agent.`,
      tasks.shortened && `The agent got ${plural(tasks.shortened, 'task', 'tasks')} with a shortened description.`,
      tasks.leftOut && `${plural(tasks.leftOut, 'task', 'tasks')} of this topic did not fit in the request, so the agent does not know about ${tasks.leftOut === 1 ? 'it' : 'them'}.`,
    ].filter(Boolean);
    result = { request, whole: tasks.whole, notices };
    // Older hosts take the request as one argument, so that is the limit for all.
    if (Buffer.byteLength(buildPrompt(request), 'utf8') <= ARGUMENT_MAX_BYTES) break;
  }
  return result;
}

module.exports = { CHANGED_VERSIONS, LIMITS, planRequest };
