// T-543-18: planning tasks from a design topic, as the dialog shows it. The plan itself
// is at the server (design-plans.js); what is known of it, which rows were left out, what
// was typed and which confirmation nobody knows the outcome of is kept here per project
// and topic, not in a component. So it can never meet another topic, whoever goes
// elsewhere meanwhile finds it again, and a reload keeps it.
//
// Confirming is the only request that writes, and the server does it once for the same
// plan. So until FlowBoard has said what became of it, it stays `open`, nothing claims
// that no task was created, and the very same request is sent again.
import { getCurrentProject, refreshTasks } from '../state/appStateBridge.mjs';
import { draftOf, keepDraft, onOtherDrafts } from '../state/drafts.mjs';
import { chosenRows, madeSentence } from './planRows.mjs';
import { requestJson } from './requestJson.mjs';
import { showToast } from './toast.js';

const ANSWER_WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const LOOK_WITHIN_MS = 10000;
const END_AGAIN_AFTER_MS = [2000, 5000]; // ending an agent, if FlowBoard did not answer
const DRAFT = 'plan';
const NOTHING = Object.freeze({ planId: null, since: null, note: '', sent: false, dropped: [], open: null, plan: null, outdated: null, busy: null, problem: null, unreachable: false });

/** Sent for whoever wants a new proposal after topic or tasks have changed. */
export const AFTER_CHANGES = 'The topic or its tasks have changed since your last proposal. Make the proposal again from how they are now.';

const forms = new Map(); // id -> what is above, never changed but replaced
const listeners = new Set();
const settled = new Set();
const shown = new Set(); // ids whose dialog is open
const turns = new Map(); // id -> number of the last action: an answer to an earlier one counts no more
const looks = new Set(); // turns that are being looked up now

const idOf = ({ project, topicId }) => `${project}/${topicId}`;

/** Hears of every change of a plan. */
export function onPlans(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Hears `(project, topicId)` when it is known what a confirmation made, or that it made nothing. */
export function onPlanSettled(listener) {
  settled.add(listener);
  return () => settled.delete(listener);
}
/** The dialog shows this plan from now on, until the function it gets is called. */
export function showPlan(subject) {
  shown.add(idOf(subject));
  return () => shown.delete(idOf(subject));
}

/**
 * What is known: `plan` is the last answer of the server, `since` when the agent was
 * asked, by the clock here. `note` is what was typed as a request for changes, `sent`
 * that the agent has it. `dropped` are the rows left out, `open` the confirmation nobody
 * knows the outcome of, `outdated` why a proposal cannot be confirmed any more (see
 * conflictsOf). `busy` names the request that is on its way, `problem` what went
 * wrong, and `unreachable` that the last look got no answer, or one that did not help.
 */
export function planOf(subject) {
  const id = idOf(subject);
  if (!forms.has(id)) {
    const { planId = null, since = null, note, sent = false, dropped = [], open = null } = draftOf(DRAFT, id) || {};
    forms.set(id, { ...NOTHING, planId, since, note: String(note ?? ''), sent, dropped, open });
  }
  return forms.get(id);
}

/** `none`, `waiting` for the agent, `loading`, `proposal`, `failed` or `stopped`. */
export function phaseOf({ busy, planId, plan, problem }) {
  if (busy === 'start' || busy === 'revise' || plan?.state === 'working') return 'waiting';
  if (plan?.proposal) return 'proposal';
  if (plan?.state === 'failed') return 'failed';
  if (planId) return 'loading';
  return problem ? 'stopped' : 'none';
}

/**
 * What has changed since the proposal was made, or null. It belongs to the proposal, so
 * it counts until there is another one, whatever fails on the way there.
 */
export const conflictsOf = ({ plan, outdated }) => (outdated && plan?.proposal?.rows.some(({ id }) => id === outdated.row) ? outdated.conflicts : null);

function change(subject, patch) {
  const id = idOf(subject);
  const next = { ...planOf(subject), ...patch };
  forms.set(id, next);
  const { planId, since, note, sent, dropped, open } = next;
  keepDraft(DRAFT, id, planId || note ? { planId, since, note, sent, dropped, open } : null);
  listeners.forEach(listener => listener());
}

onOtherDrafts(() => {
  for (const [id, { busy }] of forms) if (!busy) forms.delete(id);
  listeners.forEach(listener => listener());
});

/** A new action: resolves the question whether another one has taken its place since. */
function begin(subject) {
  const id = idOf(subject);
  const turn = (turns.get(id) || 0) + 1;
  turns.set(id, turn);
  return () => turns.get(id) === turn;
}

/** One request about plans: `status` is 0 without an answer. */
async function ask({ project, topicId }, method, path = '', body, timeoutMs = ANSWER_WITHIN_MS) {
  try {
    const { res, body: answer } = await requestJson(`/api/projects/${project}/design/${encodeURIComponent(topicId)}/plans${path}`, { method, timeoutMs, body });
    return { ok: res.ok, status: res.status, code: answer?.code || '', message: answer?.error || '', answer };
  } catch {
    return { ok: false, status: 0, code: '', message: '', answer: null };
  }
}
const askFor = (subject, planId) => ask(subject, 'GET', `/${planId}`, undefined, LOOK_WITHIN_MS);

// FlowBoard itself refused, so this request did nothing. Any other failure can come from
// in between, such as the Gateway, after FlowBoard has done what it was asked for.
const isRefused = ({ status, code, message }) => Boolean(status && message) && (status < 500 || code === 'VERSIONS_UNAVAILABLE');

// FlowBoard has looked for a confirmed plan before it says this, so nothing was created.
// When it refuses to confirm, that is also true of PLAN_NOT_READY, PLAN_CHANGED,
// PLAN_OUTDATED and ROW_NEEDS_PARENT, and of no other code (see confirm in design-plans.js).
const GONE = new Set(['PLAN_LOST', 'PLAN_NOT_FOUND']);

const nameOf = ({ project, title }) => (getCurrentProject() === project ? `“${title}”` : `“${title}” in ${project}`);

/** The tasks of a plan are there. */
function tell(subject, result) {
  showToast(`${madeSentence(result)} for ${nameOf(subject)}.`, 'success');
  if (getCurrentProject() === subject.project) refreshTasks(subject.project);
}
function settle(subject, result) {
  change(subject, { ...NOTHING, note: planOf(subject).note });
  if (result) tell(subject, result);
  settled.forEach(listener => listener(subject.project, subject.topicId));
}

/** End a plan that was put away. It is tried a few times, and not beyond this page. */
async function end(subject, planId, isWorking) {
  for (const wait of [0, ...END_AGAIN_AFTER_MS]) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    const { ok, code, answer } = await ask(subject, 'DELETE', `/${planId}`, undefined, LOOK_WITHIN_MS);
    if (code === 'PLAN_CONFIRMED') tell(subject, answer.result); // in another window
    if (ok || code === 'PLAN_CONFIRMED') return;
  }
  if (isWorking) sayStillAtWork(subject);
}
const sayStillAtWork = subject => showToast(`FlowBoard did not answer: the agent for ${nameOf(subject)} may still be at work. No task is created without your confirmation.`, 'warn');

/** What an answer about the plan itself means. */
function take(subject, { ok, code, message, answer }) {
  const before = planOf(subject);
  if (ok && answer?.state === 'confirmed') {
    settle(subject, answer.result);
    return;
  }
  if (ok && answer?.state) {
    const isOver = answer.state !== 'working';
    change(subject, {
      plan: answer,
      unreachable: false,
      // A request the agent has answered is done. If that failed, the words are needed again.
      ...(isOver && before.sent ? { sent: false, note: answer.failure ? before.note : '' } : {}),
      ...(isOver && before.open && !before.problem ? { problem: { type: 'unknown', asked: true } } : {}),
    });
    if (isOver && before.plan?.state === 'working' && !shown.has(idOf(subject))) {
      showToast(answer.failure ? `The agent has made no proposal for ${nameOf(subject)}.` : `The proposal for ${nameOf(subject)} is there.`, answer.failure ? 'warn' : 'info');
    }
  } else if (GONE.has(code)) {
    change(subject, { ...NOTHING, note: before.note, problem: { type: 'lost', message } });
  } else if (code === 'PLAN_NOT_FINISHED') {
    change(subject, { unreachable: false, problem: { type: 'unfinished', message } });
  } else change(subject, { unreachable: message || true });
}

/** Ask how far the plan is. An answer that is overtaken by an action counts no more. */
export async function lookAtPlan(subject) {
  const { planId, busy } = planOf(subject);
  const id = idOf(subject);
  const turn = turns.get(id);
  const key = `${id} ${turn}`;
  if (!planId || busy || looks.has(key)) return;
  looks.add(key);
  const answer = await askFor(subject, planId);
  looks.delete(key);
  if (turns.get(id) === turn && planOf(subject).planId === planId) take(subject, answer);
}

/** Have an agent make a first proposal. What was typed before stays. */
export async function startPlan(subject) {
  const { busy, open, note } = planOf(subject);
  if (busy || open) return;
  const isMine = begin(subject);
  change(subject, { ...NOTHING, note, busy: 'start', since: Date.now() });
  const reply = await ask(subject, 'POST');
  const { ok, code, message, answer } = reply;
  if (!isMine()) { // cancelled before it had a name
    if (answer?.planId) end(subject, answer.planId, true);
    else if (!isRefused(reply)) sayStillAtWork(subject);
    return;
  }
  if (ok && answer?.planId) {
    change(subject, { busy: null, planId: answer.planId, plan: { state: 'working', proposal: null } });
    return;
  }
  change(subject, { busy: null, problem: { type: isRefused(reply) ? 'not-started' : 'no-name', code, message } });
  if (!shown.has(idOf(subject))) showToast(`There is no proposal for ${nameOf(subject)}: ${message.replace(/\.$/, '') || 'FlowBoard did not answer'}.`, 'warn');
}

/** Ask for another proposal, with what was typed or with `standing` words. */
export async function revisePlan(subject, standing = null) {
  const { planId, plan, note, busy, open } = planOf(subject);
  const text = standing ?? note.trim();
  if (busy || open || !planId || !text) return;
  const isMine = begin(subject);
  change(subject, { busy: 'revise', problem: null, since: Date.now() });
  const reply = await ask(subject, 'POST', `/${planId}/revise`, { note: text });
  const { ok, code, message } = reply;
  if (!isMine()) return;
  if (ok) {
    change(subject, { busy: null, sent: standing === null, plan: { ...plan, state: 'working', failure: null } });
    return;
  }
  if (GONE.has(code)) {
    take(subject, { code, message });
    return;
  }
  if (isRefused(reply) && code !== 'PLAN_NOT_READY' && code !== 'PLAN_CONFIRMED') {
    change(subject, { busy: null, problem: { type: 'not-revised', message } });
    return;
  }
  // Without an answer, or with one that says the plan is not as it was: see what it is.
  // The words stay, because nobody knows whether these are the ones the agent has.
  const now = await askFor(subject, planId);
  if (!isMine()) return;
  const isOther = now.ok && now.answer?.startedAt !== plan.startedAt;
  change(subject, { busy: null, problem: { type: isOther ? 'other' : now.ok ? 'not-revised' : 'not-known', message: '' } });
  take(subject, now);
}

/**
 * Create and change the tasks of the chosen rows. While nobody knows what became of the
 * last attempt, it is this one that is sent again, whatever is chosen by now.
 */
export async function confirmPlan(subject) {
  const { planId, plan, dropped, busy, open } = planOf(subject);
  const rows = open?.rows ?? chosenRows(plan?.proposal?.rows || [], dropped);
  if (busy || !planId || !rows.length) return;
  const isMine = begin(subject);
  change(subject, { busy: 'confirm', open: { rows }, problem: null });
  const reply = await ask(subject, 'POST', `/${planId}/confirm`, { rows });
  const { ok, code, message, answer } = reply;
  if (!isMine()) return;
  const say = (problem, more = {}) => {
    change(subject, { ...more, busy: null, problem });
    if (!shown.has(idOf(subject))) showToast(`The plan for ${nameOf(subject)} needs you: open the topic and go on.`, 'warn');
  };
  if (ok && answer?.ok) settle(subject, answer);
  else if (code === 'PLAN_NOT_SAVED') say({ type: 'unsaved', message });
  else if (code === 'PLAN_NOT_FINISHED') say({ type: 'unfinished', message });
  // From here on FlowBoard has looked: this plan has written nothing, also not before.
  else if (GONE.has(code)) say({ type: 'lost', message }, { ...NOTHING, note: planOf(subject).note });
  else if (code === 'PLAN_CONFIRMED') {
    say({ type: 'confirmed', result: answer.result }, { ...NOTHING, note: planOf(subject).note });
    if (getCurrentProject() === subject.project) refreshTasks(subject.project);
  } else if (code === 'PLAN_OUTDATED') say(null, { open: null, outdated: { row: rows[0], conflicts: answer.conflicts || [] } });
  else if (code === 'PLAN_CHANGED' || code === 'PLAN_NOT_READY') {
    say({ type: 'other' }, { open: null });
    await lookAtPlan(subject);
  } else if (code === 'ROW_NEEDS_PARENT') say({ type: 'refused', message }, { open: null });
  else {
    // No answer, or one that came before FlowBoard has looked: ask what the plan is.
    const now = await askFor(subject, planId);
    if (!isMine()) return;
    if (now.answer?.state === 'confirmed' || GONE.has(now.code) || now.code === 'PLAN_NOT_FINISHED') {
      change(subject, { busy: null });
      take(subject, now);
    } else say({ type: 'unknown', message, asked: now.ok });
  }
}

/** Put the plan away and end its agent; what was typed goes only with `withNote`. */
export async function leavePlan(subject, { withNote = false } = {}) {
  const { planId, open, busy, note } = planOf(subject);
  const isWorking = phaseOf(planOf(subject)) === 'waiting';
  if (busy === 'confirm' || busy === 'cancel') return;
  const isMine = begin(subject);
  const rest = { ...NOTHING, note: withNote ? '' : note };
  if (!open) {
    change(subject, rest);
    if (planId) end(subject, planId, isWorking);
    return;
  }
  // First of all it has to be known what the confirmation did. Once the plan is put
  // away it can do nothing any more, and then FlowBoard looks for what it made.
  change(subject, { busy: 'cancel', problem: null });
  let now = await ask(subject, 'DELETE', `/${planId}`);
  if (now.ok) now = await askFor(subject, planId);
  if (!isMine()) return;
  change(subject, { busy: null });
  if (now.code === 'PLAN_CONFIRMED') settle(subject, now.answer.result);
  else if (GONE.has(now.code)) {
    change(subject, rest);
    settle(subject, null);
    showToast(`Cancelled: nothing was created for ${nameOf(subject)}.`, 'info');
  } else if (now.answer?.state === 'confirmed' || now.code === 'PLAN_NOT_FINISHED') take(subject, now);
  else change(subject, { problem: { type: 'unknown', asked: false } });
}

/** What is typed now is not what the agent has, so its answer does not settle it. */
export const typeNote = (subject, note) => change(subject, { note, sent: false });

export function chooseRow(subject, row, isChosen) {
  const { dropped } = planOf(subject);
  change(subject, { dropped: isChosen ? dropped.filter(id => id !== row) : [...dropped, row] });
}
