// T-576: approving a design topic, and taking that back. What is on its way and what went
// wrong is kept here per topic, not in a component, because a topic can be shown in several
// places. FlowBoard approves nothing twice, so whoever does not know what became of a request
// sends it again.
import { getCurrentProject, refreshTasks } from '../state/appStateBridge.mjs';
import { rereadTopic } from './designAnswers.mjs';
import { requestJson } from './requestJson.mjs';
import { showToast } from './toast.js';
import { approvalOf, approvedSaid } from './topicApproval.mjs';

const WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const NOTHING = Object.freeze({ sending: null, problem: null });

const states = new Map(); // `project/topic` -> `{ sending, problem }`
const listeners = new Set();

const idOf = (project, topicId) => `${project}/${topicId}`;
function change(id, state) {
  states.set(id, Object.freeze({ ...NOTHING, ...state }));
  listeners.forEach(listener => listener());
}

/** `sending` is `approve`, `withdraw` or null, `problem` is `{ title, text }` or null. */
export const approvalState = (project, topicId) => states.get(idOf(project, topicId)) || NOTHING;
export function onApprovals(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const AGAIN = 'Try again: nothing is approved twice.';
/** What an answer that is no success means for whoever pressed the button. */
export function approvalProblem(status, body, kind) {
  const code = body?.code || '';
  const message = body?.error ? `${body.error.replace(/\.$/, '')}.` : '';
  if (code === 'APPROVAL_CHANGED' || code === 'TOPIC_REVISION_CONFLICT') {
    return { title: 'The topic or its tasks have changed meanwhile', text: 'Nothing was approved. This is how it is now: look at it, then decide again.' };
  }
  if (code === 'APPROVAL_NOT_FINISHED') return { title: 'Not finished yet', text: message };
  if (kind === 'withdraw' && code === 'NOT_APPROVED') return null; // that is what was wanted
  if (!status || !message || (status >= 500 && !code)) {
    return { title: `Nobody knows yet whether ${kind === 'approve' ? 'this was approved' : 'the approval was taken back'}`, text: `FlowBoard did not answer. ${AGAIN}` };
  }
  return { title: kind === 'approve' ? 'Nothing was approved' : 'The approval was not taken back', text: message };
}

async function send(project, topic, kind, path, body) {
  const id = idOf(project, topic.id);
  if (approvalState(project, topic.id).sending) return null;
  change(id, { sending: kind });
  let res = null;
  let answer = null;
  try {
    ({ res, body: answer } = await requestJson(`/api/projects/${project}/design/${encodeURIComponent(topic.id)}/${path}`, { method: 'POST', timeoutMs: WITHIN_MS, body: { ...body, actor: 'human' } }));
  } catch { /* no answer, or half of one */ }
  const ok = Boolean(res?.ok && answer?.ok);
  const problem = ok ? null : approvalProblem(res?.ok ? 0 : res?.status, answer, kind);
  change(id, { problem });
  // Whatever became of it: what is there now is what counts, also for the tasks.
  if (getCurrentProject() === project) refreshTasks(project);
  rereadTopic(project, topic.id);
  if (problem) return null;
  return ok ? answer : { ok: true };
}

const where = project => (getCurrentProject() === project ? '' : ` In ${project}.`);

/** Approve exactly what `approvalOf(topic)` said. Resolves to the answer, or null. */
export async function approveTopic(project, topic) {
  const said = approvalOf(topic);
  if (!said?.canApprove) return null;
  const answer = await send(project, topic, 'approve', 'approval', said.request);
  if (answer) showToast(`${approvedSaid(topic.title, answer)}${where(project)}`, 'success');
  return answer;
}

/** Take the approval back. The tasks that were approved with it stay approved. */
export async function withdrawApproval(project, topic) {
  const answer = await send(project, topic, 'withdraw', 'approval/withdraw', {});
  if (answer) showToast(`The approval of “${topic.title}” is taken back. No task was changed.${where(project)}`, 'success');
  return answer;
}
