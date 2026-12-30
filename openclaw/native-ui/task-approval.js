/**
 * Approving a single task beside a chat, or sending it back to work with words (T-577-2). What is
 * on its way and what went wrong is kept here per task, as approvalRequests.mjs has it for
 * topics. FlowBoard approves only a task in review, so whoever does not know what became of a
 * request can send it again: one that is through is refused, and that says enough.
 */
import { draftOf, keepDraft } from '../../dashboard/src/state/drafts.mjs';
import { approvalProblem } from '../../dashboard/src/utils/approvalRequests.mjs';
import { requestJson } from '../../dashboard/src/utils/requestJson.mjs';

const WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const DRAFT = 'task-off';
const NOTHING = Object.freeze({ sending: null, problem: null });

const states = new Map();
const listeners = new Set();
const answered = new Set();
const idOf = (project, id) => `${project}/${id}`;
function change(id, state) {
  states.set(id, Object.freeze({ ...NOTHING, ...state }));
  listeners.forEach(listener => listener());
}

/** `sending` is `approve`, `reject` or null, `problem` is `{ title, text }` or null. */
export const taskState = (project, id) => states.get(idOf(project, id)) || NOTHING;
export function onTaskStates(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Hears the project of a task that has another status now. */
export function onTaskAnswered(listener) {
  answered.add(listener);
  return () => answered.delete(listener);
}

/** What somebody has typed about a task and not sent, kept like every other draft. */
export const offText = (project, id) => draftOf(DRAFT, idOf(project, id)) || '';
export function typeOff(project, id, text) {
  keepDraft(DRAFT, idOf(project, id), text);
  listeners.forEach(listener => listener());
}

async function send(project, task, action, body) {
  const id = idOf(project, task.id);
  if (taskState(project, task.id).sending) return null;
  change(id, { sending: action });
  let res = null;
  let answer = null;
  try {
    ({ res, body: answer } = await requestJson(`/api/projects/${encodeURIComponent(project)}/tasks/${encodeURIComponent(task.id)}/${action}`, { method: 'POST', timeoutMs: WITHIN_MS, body: { ...body, actor: 'human' } }));
  } catch { /* no answer, or half of one */ }
  const ok = Boolean(res?.ok && answer?.ok);
  // It is not in review any more: settled before, here or elsewhere.
  const before = answer?.code === 'NOT_IN_REVIEW';
  const problem = ok || before ? null : approvalProblem(res?.ok ? 0 : res?.status, answer, 'approve');
  change(id, { problem });
  answered.forEach(listener => listener(project));
  if (problem) return null;
  return before ? { before } : { ok };
}

const named = ({ id, title }) => `“${title}” (${id})`;
const BEFORE = task => `${named(task)} was not in review any more. Nothing was changed.`;

/** Resolves to what was done, in a sentence, or null. */
export async function approveTask(project, task) {
  const answer = await send(project, task, 'approve', {});
  if (!answer) return null;
  return answer.before ? BEFORE(task) : `${named(task)} is done.`;
}

/** The same for a task that goes back to work with what was typed about it. */
export async function sendTaskBack(project, task) {
  const reason = offText(project, task.id).trim();
  if (!reason) return null;
  const answer = await send(project, task, 'reject', { reason });
  if (!answer) return null;
  if (answer.before) return `${BEFORE(task)} Your text is still here if you open it again.`;
  typeOff(project, task.id, '');
  return `${named(task)} is back at work, with your words.`;
}
