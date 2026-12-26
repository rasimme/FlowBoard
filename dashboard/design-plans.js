'use strict';

/**
 * T-543-15: an agent proposes tasks for a design topic, a person confirms them.
 *
 * Asking takes longer than a request may, so it is started and then asked for. A plan
 * belongs to one project and one topic and is kept in memory only: it ends when it is
 * cancelled or confirmed, after a while, and with the server. Until it is confirmed
 * nothing is written anywhere. What a confirmed plan made is kept in the database
 * (design-plan-store.js), so a confirmation that is sent again creates nothing twice.
 *
 * The agent has no tools (agent-call.js), and there is no other way to ask it here,
 * whatever Specify is allowed to do.
 */

const crypto = require('node:crypto');
const { STATES, callAgent } = require('./agent-call.js');
const { refusal } = require('./design-files.js');
const { LIMITS: PROPOSAL, planRequest } = require('./design-plan-request.js');
const { describeTask, isFinished, isStarted, readProposal, whatIsWrong, whyNoParent, whyNotChangeable } = require('./design-plan-proposal.js');
const { createPlanStore } = require('./design-plan-store.js');
const { sameText } = require('./design-versions.js');

const LIMITS = Object.freeze({
  plans: 10,                     // kept per project; the oldest one that rests makes room
  running: 3,                    // agents at work per project
  ageMs: 24 * 60 * 60 * 1000,    // since a plan last changed
  readMs: 10 * 1000,             // for interpreting the topic
  note: 4000,                    // characters of one request for changes
  versions: 5,                   // older versions of tasks, the newest ones, each with its difference
  parts: 20,                     // changed parts of a topic named in a conflict
});

const START_SLACK_SEC = 15; // for the start of the CLI, on top of the agent's time

/** Whose model answers. The same settings as for Specify, but never its tools. */
function agentSettings(env = process.env) {
  return {
    disabled: env.SPECIFY_WORKER_DISABLED === 'true',
    agent: env.SPECIFY_WORKER_AGENT || 'main',
    cli: env.SPECIFY_OPENCLAW_CLI || 'openclaw',
    // A whole plan takes longer than one step of Specify.
    timeoutMs: ((parseInt(env.SPECIFY_WORKER_TIMEOUT, 10) || 180) + START_SLACK_SEC) * 1000,
  };
}

const NOTHING = 'Nothing was created or changed.';
const FAILURES = {
  [STATES.NOT_CONFIGURED]: ['AGENT_NOT_CONFIGURED', message => `No agent can be asked: ${message}.`],
  [STATES.TOOLS_NOT_DISABLEABLE]: ['AGENT_NOT_TOOLLESS', message => `No agent was started, because FlowBoard asks one only without tools: ${message}.`],
  [STATES.PROMPT_TOO_LARGE]: ['REQUEST_TOO_LARGE', message => `The topic and its tasks do not fit in one request: ${message}.`],
  [STATES.TIMED_OUT]: ['AGENT_TIMED_OUT', message => `The agent did not answer in time: ${message}.`],
  [STATES.UNREADABLE_REPLY]: ['AGENT_REPLY_UNUSABLE', message => `The answer of the agent cannot be used: ${message}.`],
};
const failureOf = ({ state, message }) => {
  const [code, say] = FAILURES[state] || ['AGENT_FAILED', text => `The agent could not be asked: ${text}.`];
  return { code, message: `${say(String(message).replace(/\.$/, ''))} ${NOTHING}` };
};

// What has to be the same when a task is changed as when the change was proposed.
const FIELDS = {
  title: task => task.title,
  description: task => task.description,
  status: task => task.status,
  agent: task => [task.claimedAt, Boolean(task.leaseUntil)],
  parent: task => task.parentId,
  design: task => [task.design?.topic, task.design?.version, task.design?.element, task.design?.inheritedFrom],
  trash: task => Boolean(task.trashedAt),
};
const differs = (before, now) => Object.keys(FIELDS).filter(name => JSON.stringify(FIELDS[name](before)) !== JSON.stringify(FIELDS[name](now)));

/**
 * @param {object} deps
 * @param {object} deps.reader from createDesignReader
 * @param {object} deps.versions from createDesignVersions
 * @param {(project: string) => boolean} deps.projectFound
 * @param {object} deps.tasks see server.js
 * @param {(project: string) => object[]} deps.tasks.list all public tasks, archived ones too
 * @param {(project: string, id: string) => object|null} deps.tasks.get
 * @param {(project: string, id: string) => string|null} deps.tasks.key what the task keeps when its id changes
 * @param {(project: string, id: string) => boolean} deps.tasks.sharesId
 * @param {(project: string, build: Function, principal: object) => object[]} deps.tasks.create
 *   `build` gets a function that creates one task; all of them are created or none
 * @param {(project: string, id: string, updates: object) => void} deps.tasks.update
 * @param {(project: string, ids: string[]) => void} deps.tasks.reread after a transaction was taken back
 * @param {Function} deps.tasks.databases see createPlanStore, as for applyEvents, reload and renewWrites
 * @param {typeof callAgent} [deps.ask] for tests
 * @param {typeof agentSettings} [deps.settings] for tests
 * @param {() => number} [deps.now] for tests
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignPlans({ reader, versions, projectFound, tasks, ask = callAgent, settings = agentSettings, now = Date.now, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  const store = createPlanStore({ database: versions.database, ...tasks });
  // Ids say which run of the server they are from: a plan does not outlive it.
  const run = crypto.randomBytes(4).toString('hex');
  const plans = new Map(); // id -> plan, the one changed last at the end

  // --- Plans --------------------------------------------------------------------
  function touch(plan) {
    plan.changedAt = now();
    plans.delete(plan.id);
    plans.set(plan.id, plan);
  }

  function drop(plan) {
    plans.delete(plan.id);
    plan.work?.abort(); // ends the agent, and its answer finds nobody waiting
    plan.work = null;
  }

  function clearOld() {
    for (const plan of [...plans.values()]) if (!plan.work && now() - plan.changedAt > limit.ageMs) drop(plan);
  }

  const mustNotBeBusy = (project) => {
    const running = [...plans.values()].filter(plan => plan.project === project && plan.work).length;
    if (running >= limit.running) {
      throw refusal(429, 'PLANS_BUSY', `${running} plans of this project are being made already. Wait for one or cancel it`);
    }
  };

  // Another run had other ids; what does not look like one never was a plan.
  const gone = id => (id.startsWith(run) || !/^[0-9a-f]{8}-[0-9a-f-]{36}$/.test(id)
    ? refusal(404, 'PLAN_NOT_FOUND', `This topic has no such plan any more: it was cancelled, or it is older than ${Math.round(limit.ageMs / 3600000)} hours, or newer plans took its place. ${NOTHING}`)
    : refusal(404, 'PLAN_LOST', `This plan is gone: FlowBoard was restarted since, and a proposal does not outlive that. ${NOTHING} Plan the tasks again`));

  function find(project, topicId, planId) {
    clearOld();
    const plan = plans.get(planId);
    return plan?.project === project && plan.topicId === topicId ? plan : null;
  }

  function completeWriting() {
    try {
      store.finish();
    } catch (error) {
      console.warn('[design] plan not completed:', error.message);
      throw refusal(503, 'PLAN_NOT_FINISHED', 'The plan is confirmed and saved, but its tasks cannot be shown yet. Send the request again, or restart FlowBoard; do not plan them again');
    }
  }

  /** What a plan made that is confirmed, or null. */
  function confirmed(project, topicId, planId) {
    const row = store.find(planId);
    if (row?.project !== project || row.topic !== topicId) return null;
    completeWriting();
    return row;
  }

  // --- What a plan is made from ----------------------------------------------------
  const topicTasks = (project, topicId) => tasks.list(project).filter(task => task.design?.topic === topicId);

  /** Topic and tasks at this moment. Synchronous, so that they belong together. */
  function takeBasis(project, topicId) {
    if (!projectFound(project)) throw refusal(404, 'PROJECT_NOT_FOUND', 'Project not found');
    const { topic, state, version } = reader.lookNow(project, topicId, { patient: true });
    if (!topic) throw refusal(404, 'TOPIC_NOT_FOUND', 'Topic not found, or its file is gone');
    if (state.why) throw refusal(409, 'TOPIC_NOT_READABLE', `${state.why} No tasks can be planned from it`);
    if (!state.version) throw refusal(503, 'VERSIONS_UNAVAILABLE', 'The versions of design topics cannot be reached at the moment; try again');
    const known = topicTasks(project, topicId);
    return { state, version, fileName: topic.fileName, tasks: known, keys: new Map(known.map(task => [task.id, tasks.key(project, task.id)])) };
  }

  // The tasks as the agent is told about them, and the main tasks above them.
  function describeForAgent(project, topicId, known) {
    const live = known.filter(task => !task.trashedAt);
    const ids = new Set(live.map(({ id }) => id));
    const above = [...new Set(live.map(({ parentId }) => parentId))].filter(id => id && !ids.has(id))
      .map(id => tasks.get(project, id)).filter(task => task && !task.trashedAt);
    return [...live, ...above].map(task => ({
      id: task.id, title: task.title, status: task.status, version: (ids.has(task.id) && task.design?.version) || null,
      parentId: task.parentId || null, description: task.description || '', enteredStatusAt: task.enteredStatusAt,
      changeable: !whyNotChangeable(task, topicId), canBeParent: !whyNoParent(task, tasks.sharesId(project, task.id)),
      finished: isFinished(task), ofTopic: ids.has(task.id),
    }));
  }

  /** What changed since each version the tasks have, the newest first. */
  async function differencesSince(project, topicId, { tasks: known, version }) {
    const older = [...new Set(known.filter(task => !task.trashedAt).map(task => task.design.version))].filter(from => from && from < version).sort((a, b) => b - a);
    const [differences, notices] = [[], []];
    const rest = older.splice(limit.versions);
    if (rest.length) notices.push(`The tasks have many versions of the topic. What changed since version ${rest.length > 1 ? `${rest.at(-1)} to ${rest[0]}` : rest[0]} was not given to the agent.`);
    for (const from of older) {
      try {
        const { changes } = await reader.getChanges(project, topicId, from, version);
        if (changes.length) differences.push({ from, changes });
      } catch (error) {
        if (error.code !== 'VERSION_NOT_FOUND' && error.code !== 'VERSIONS_UNAVAILABLE') throw error;
        notices.push(`What changed since version ${from} is not known, so the agent did not get it.`);
      }
    }
    return { differences, notices };
  }

  // --- Asking the agent ---------------------------------------------------------------
  /** The next proposal of a plan. Resolves to `{ proposal }` or `{ failure }`. */
  async function propose({ project, topicId, notes, proposal: last }, basis, round, signal) {
    const { content, parsed, notices: unread } = await reader.read(basis.state, basis.fileName, Date.now() + limit.readMs);
    const { differences, notices: unknown } = await differencesSince(project, topicId, basis);
    const { request, whole, notices: shortened } = await planRequest({
      topic: topicId, version: basis.version, content, parsed, differences,
      url: `/api/projects/${encodeURIComponent(project)}/design/${topicId}`,
      tasks: describeForAgent(project, topicId, basis.tasks),
    }, { notes, proposal: notes.length ? last : null });
    if (signal.aborted) return null;
    const { disabled, ...how } = settings();
    if (disabled) return { failure: { code: 'AGENT_DISABLED', message: `No agent can be asked: SPECIFY_WORKER_DISABLED is set on this server. ${NOTHING}` } };
    const answer = await ask({ ...request, ...how, check: whatIsWrong, signal });
    if (answer.state !== STATES.OK) return { failure: failureOf(answer) };
    if (signal.aborted) return null;

    const before = new Map(basis.tasks.map(task => [task.id, task]));
    const { notices: leftOut, ...proposed } = readProposal(answer.reply, {
      round, topic: topicId, version: basis.version, parsed, whole,
      tasks: topicTasks(project, topicId),
      taskAt: id => tasks.get(project, id),
      sharesId: id => tasks.sharesId(project, id),
      isUnchanged: task => before.has(task.id) && basis.keys.get(task.id) === tasks.key(project, task.id) && !differs(before.get(task.id), task).length,
    });
    const notices = [
      ...[...unread, ...unknown, ...shortened].map(message => ({ kind: 'request', message })),
      ...leftOut.map(message => ({ kind: 'left-out', message })),
    ];
    // The tasks as the person sees them in this proposal, to compare them later.
    const named = [...new Set(proposed.rows.flatMap(row => [row.task?.id, row.parent?.task]).filter(Boolean))];
    const seen = new Map(named.map(id => [id, { task: tasks.get(project, id), key: tasks.key(project, id) }]));
    const elements = parsed && new Set(parsed.elements.map(({ id }) => id));
    return { proposal: { version: basis.version, ...proposed, notices, basis, seen, elements } };
  }

  /** Let the agent work on the next proposal; nobody waits here. */
  function begin(plan, basis) {
    const work = new AbortController();
    Object.assign(plan, { work, failure: null, startedAt: new Date(now()).toISOString() });
    plan.round += 1;
    touch(plan);
    propose(plan, basis, plan.round, work.signal).catch((error) => {
      if (!error.details) console.warn('[design] plan failed:', error.message);
      return { failure: { code: (error.details && error.code) || 'PLAN_FAILED', message: `The plan could not be made${error.details ? `: ${error.message.replace(/\.$/, '')}` : ''}. ${NOTHING}` } };
    }).then((outcome) => {
      if (plan.work !== work) return; // cancelled: a late answer changes nothing
      plan.work = null;
      if (outcome.proposal) plan.proposal = outcome.proposal;
      else plan.failure = outcome.failure;
      touch(plan);
    });
  }

  // --- Confirming -----------------------------------------------------------------------
  /** Every reason why the chosen rows cannot be written as they were shown. */
  function conflictsWith(project, topicId, { version, basis, seen }, chosen) {
    const conflicts = [];
    const { topic, state, version: current } = reader.lookNow(project, topicId, { patient: true });
    if (!topic || state.why) {
      conflicts.push({ kind: 'topic', topic: topicId, from: version, to: null, parts: [], message: `The file of ${topicId} is gone or cannot be read.` });
    } else if (!state.version) {
      throw refusal(503, 'VERSIONS_UNAVAILABLE', 'The versions of design topics cannot be reached at the moment; try again');
    } else if (current !== version || !sameText(state.bytes, basis.state.bytes)) {
      conflicts.push({
        kind: 'topic', topic: topicId, from: version, to: current, parts: [], state,
        message: current === version ? `The text of ${topicId}, version ${version}, was changed.` : `${topicId} is version ${current} now, the proposal is for version ${version}.`,
      });
    }
    for (const { id: row, action, task, parent } of chosen) {
      const id = action === 'update' ? task.id : parent?.task;
      if (!id) continue;
      const before = seen.get(id);
      const now = tasks.get(project, id);
      const conflict = (fields, message) => conflicts.push({ kind: 'task', row, task: id, fields, message });
      if (!now || tasks.key(project, id) !== before.key) conflict([], `${id} is not there any more: it was deleted or moved.`);
      else if (action === 'update') {
        const fields = differs(before.task, now);
        const why = whyNotChangeable(now, topicId);
        if (why || fields.length) conflict(fields, why ? `${id} cannot be changed any more: ${why}.` : `${id} was changed meanwhile (${fields.join(', ')}).`);
      } else {
        const why = whyNoParent(now, tasks.sharesId(project, id));
        if (why) conflict([], `${id} cannot be the main task any more: ${why}.`);
        else if (now.title !== before.task.title) conflict(['title'], `The main task ${id} was renamed.`);
      }
    }
    // Another plan, or somebody by hand: the same work could be there already.
    if (chosen.some(({ action }) => action === 'create')) {
      const known = new Set(basis.tasks.filter(task => !task.trashedAt).map(task => basis.keys.get(task.id)));
      for (const task of topicTasks(project, topicId)) {
        if (task.trashedAt || known.has(tasks.key(project, task.id))) continue;
        conflicts.push({ kind: 'new-task', task: task.id, fields: [], message: `${task.id} “${task.title}” was added to this topic since.` });
      }
    }
    return conflicts;
  }

  /** The parts of the topic that are different now, as far as they can be told. */
  async function withParts(conflicts, basis) {
    return Promise.all(conflicts.map(async ({ state, ...conflict }) => {
      if (!state) return conflict;
      try {
        const { diffTopics } = await import('./design-changes.mjs');
        const [before, after] = await Promise.all([basis.state, state].map(text => reader.read(text, basis.fileName, Date.now() + limit.readMs)));
        const { changes } = diffTopics(before, after);
        return { ...conflict, parts: changes.slice(0, limit.parts).map(({ kind, change, id, title, section }) => ({ kind, change, id, title, section })) };
      } catch (error) {
        console.warn('[design] change of the topic not described:', error.message);
        return conflict;
      }
    }));
  }

  /** Create and change what was chosen, in one step with the note that it is done. */
  function write(project, topicId, plan, chosen, principal) {
    const { version, seen, elements } = plan.proposal;
    const touched = [];
    const isSubtask = ({ task }) => Boolean(seen.get(task.id).task.parentId);

    // A subtask that is being worked on or finished does not follow its main task to
    // another version: it gets the reference it shows as its own before that.
    function keepForStarted(id) {
      for (const task of tasks.list(project)) {
        const { inheritedFrom, topic, version: has, element } = task.design || {};
        if (inheritedFrom !== id || !isStarted(task)) continue;
        touched.push(task.id);
        tasks.update(project, task.id, { design: { topic, version: has, ...(element ? { element } : {}) } });
      }
    }

    function change(row) {
      const { id } = row.task;
      const { version: has, element, pinned } = tasks.get(project, id).design;
      const keeps = element && (!elements || elements.has(element));
      if (has !== version) keepForStarted(id);
      touched.push(id);
      tasks.update(project, id, {
        title: row.title, description: describeTask(row),
        // One that shows the reference of its parent has the new version already, if the parent got it.
        ...(has === version ? {} : { design: { topic: topicId, version, ...(keeps ? { element } : {}), pinned } }),
      });
      return { row: row.id, id, title: row.title };
    }

    function createAll(news) {
      const ids = new Map(); // row -> task
      const inOrder = [...news.filter(({ parent }) => !parent?.row), ...news.filter(({ parent }) => parent?.row)];
      if (inOrder.length) {
        tasks.create(project, (create) => {
          for (const row of inOrder) {
            const parent = row.parent && tasks.get(project, row.parent.task || ids.get(row.parent.row));
            const above = parent?.design;
            const follows = above?.topic === topicId && above.version === version && !above.element;
            const { id } = create({
              title: row.title, description: describeTask(row), parentId: parent?.id || null, priority: parent?.priority || 'medium', status: 'backlog',
              ...(follows ? {} : { design: { topic: topicId, version } }),
            });
            touched.push(id);
            ids.set(row.id, id);
          }
        }, principal);
      }
      return news.map(row => ({ row: row.id, id: ids.get(row.id), title: row.title }));
    }

    const changes = chosen.filter(({ action }) => action === 'update');
    return store.write({ planId: plan.id, project, topic: topicId, version, chosen: chosen.map(({ id }) => id) }, () => {
      const updated = [...changes.filter(row => !isSubtask(row)), ...changes.filter(isSubtask)].map(change);
      return { created: createAll(chosen.filter(({ action }) => action === 'create')), updated };
    }, () => tasks.reread(project, touched));
  }

  const resultOf = (project, { version, result }) => {
    const withTask = list => list.map(entry => ({ ...entry, task: tasks.get(project, entry.id) }));
    return { version, created: withTask(result.created), updated: withTask(result.updated) };
  };

  // --- Requests ----------------------------------------------------------------------------
  async function idOf(topicIdAsWritten) {
    await reader.ready();
    const topicId = await reader.topicId(topicIdAsWritten);
    if (!topicId) throw refusal(404, 'TOPIC_NOT_FOUND', 'Topic not found');
    return topicId;
  }

  function noteIn(body) {
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!note) throw refusal(400, 'NOTE_REQUIRED', 'note is required: what should be different');
    if (note.length > limit.note) throw refusal(400, 'NOTE_TOO_LONG', `note is longer than ${limit.note} characters`);
    return note;
  }

  function rowsIn(body) {
    const ids = body?.rows;
    if (!Array.isArray(ids) || !ids.length || ids.length > PROPOSAL.rows || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
      throw refusal(400, 'ROWS_INVALID', `rows must be the ids of 1 to ${PROPOSAL.rows} rows of the proposal, each of them once`);
    }
    return ids;
  }

  return {
    /** Start a plan: `{ planId }`. */
    async start(project, topicIdAsWritten) {
      const topicId = await idOf(topicIdAsWritten);
      clearOld();
      mustNotBeBusy(project);
      const basis = takeBasis(project, topicId);
      const resting = [...plans.values()].filter(plan => plan.project === project && !plan.work);
      const kept = [...plans.values()].filter(plan => plan.project === project).length;
      for (const plan of resting.slice(0, Math.max(0, kept - limit.plans + 1))) drop(plan);
      const plan = { id: `${run}-${crypto.randomUUID()}`, project, topicId, round: 0, notes: [], proposal: null, failure: null, work: null };
      begin(plan, basis);
      return { planId: plan.id };
    },

    async get(project, topicIdAsWritten, planId) {
      const topicId = await idOf(topicIdAsWritten);
      const plan = find(project, topicId, planId);
      if (!plan) {
        const row = confirmed(project, topicId, planId);
        if (!row) throw gone(planId);
        return { id: planId, topic: topicId, state: 'confirmed', startedAt: null, failure: null, proposal: null, result: resultOf(project, row) };
      }
      const { proposal, failure, startedAt } = plan;
      const { version, summary, rows, running, notices } = proposal || {};
      return {
        id: planId, topic: topicId, state: plan.work ? 'working' : proposal ? 'ready' : 'failed', startedAt, failure,
        proposal: proposal && { version, summary, rows, running, notices }, result: null,
      };
    },

    /** Ask for another proposal, made from topic and tasks as they are now. */
    async revise(project, topicIdAsWritten, planId, body) {
      const note = noteIn(body);
      const topicId = await idOf(topicIdAsWritten);
      const plan = find(project, topicId, planId);
      if (!plan) {
        if (confirmed(project, topicId, planId)) throw refusal(409, 'PLAN_CONFIRMED', 'This plan is confirmed. Start a new one for more changes');
        throw gone(planId);
      }
      if (plan.work) throw refusal(409, 'PLAN_NOT_READY', 'The agent is still at work on this plan');
      mustNotBeBusy(project);
      const basis = takeBasis(project, topicId);
      plan.notes.push(note);
      begin(plan, basis);
      return { planId };
    },

    /** Forget a plan and end its agent. */
    async cancel(project, topicIdAsWritten, planId) {
      const topicId = await idOf(topicIdAsWritten);
      const plan = find(project, topicId, planId);
      if (plan) drop(plan);
      else {
        const row = confirmed(project, topicId, planId);
        if (row) throw refusal(409, 'PLAN_CONFIRMED', 'This plan is confirmed already; its tasks stay', { result: resultOf(project, row) });
      }
      return { ok: true };
    },

    async confirm(project, topicIdAsWritten, planId, body, principal) {
      const ids = rowsIn(body);
      const topicId = await idOf(topicIdAsWritten);
      // Nothing yields from here on: what is checked is what is written.
      if (!projectFound(project)) throw refusal(404, 'PROJECT_NOT_FOUND', 'Project not found');
      const earlier = confirmed(project, topicId, planId);
      if (earlier) {
        const result = resultOf(project, earlier);
        const same = earlier.chosen.length === ids.length && ids.every(id => earlier.chosen.includes(id));
        if (!same) throw refusal(409, 'PLAN_CONFIRMED', 'This plan was confirmed before with other rows, and nothing was added now. Start a new plan for the rest', { result });
        return { ok: true, repeated: true, ...result };
      }
      try {
        store.finish(); // another plan, before this one: its tasks count below
      } catch (error) {
        console.warn('[design] plan not completed:', error.message);
        throw refusal(503, 'PLAN_NOT_SAVED', `The tasks of an earlier plan have to be completed first, and that is not possible at the moment. ${NOTHING} Send the request again`);
      }
      const plan = find(project, topicId, planId);
      if (!plan) throw gone(planId);
      if (plan.work || !plan.proposal) throw refusal(409, 'PLAN_NOT_READY', plan.work ? 'The agent is still at work on this plan' : 'This plan has no proposal');
      const { rows, basis } = plan.proposal;
      const chosen = rows.filter(({ id }) => ids.includes(id));
      if (chosen.length !== ids.length) throw refusal(409, 'PLAN_CHANGED', `This is not the current proposal any more; read it again. ${NOTHING}`);
      const alone = chosen.filter(({ parent }) => parent?.row && !ids.includes(parent.row)).map(({ id }) => id);
      if (alone.length) throw refusal(400, 'ROW_NEEDS_PARENT', `A subtask can only be created with its main task. ${NOTHING}`, { rows: alone });
      const conflicts = conflictsWith(project, topicId, plan.proposal, chosen);
      if (conflicts.length) {
        throw refusal(409, 'PLAN_OUTDATED', `Topic or tasks have changed since the proposal was made. ${NOTHING}`, { conflicts: await withParts(conflicts, basis) });
      }
      let result;
      try {
        result = write(project, topicId, plan, chosen, principal);
      } catch (error) {
        throw refusal(503, 'PLAN_NOT_SAVED', `${error.unknown ? 'It is not known whether the tasks were written.' : `The tasks could not be written. ${NOTHING}`} Send the request again: nothing is created twice`);
      }
      drop(plan);
      completeWriting();
      return { ok: true, ...resultOf(project, { version: plan.proposal.version, result }) };
    },

    /** Complete what a crash left half done; at the start, before anybody asks. */
    finish: () => store.finish(),
  };
}

module.exports = { LIMITS, agentSettings, createDesignPlans };
