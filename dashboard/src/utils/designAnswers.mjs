// T-543-17: answers to what waits on a design topic. What was typed, what is on its
// way and what came back is kept here per point, not in a component: a point can be
// shown in two places, and whoever goes elsewhere meanwhile finds it again.
//
// The server enters nothing twice for the same request (design-answers.js). So as
// long as nobody knows whether one arrived, the very same one is sent again.
import { getCurrentProject, refreshTasks } from '../state/appStateBridge.mjs';
import { draftOf, draftsOf, keepDraft, onOtherDrafts } from '../state/drafts.mjs';
import { apiFetch } from './apiFetch.js';
import { showToast } from './toast.js';

const ANSWER_WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const DRAFT = 'answer';
const NOTHING = Object.freeze({ kind: null, text: '', sent: null, waiting: false, problem: null });

const forms = new Map(); // id -> what is above, never changed but replaced
const listeners = new Set();
const settled = new Set();
const shown = new Map(); // id -> how many forms show it now

export const answerId = (project, { topic, key }) => `${project}/${topic}/${key}`;

/** Hears of every change of a form. */
export function onAnswers(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Hears `(project, topic, key)` when a point was settled, or is not as it was shown. */
export function onSettled(listener) {
  settled.add(listener);
  return () => settled.delete(listener);
}

/** A form shows this point from now on, until the function it gets is called. */
export function showAnswer(id) {
  shown.set(id, (shown.get(id) || 0) + 1);
  return () => shown.set(id, shown.get(id) - 1);
}

/** `{ kind, text, sent, waiting, problem }`: which answer is open, and what about it. */
export function answerOf(id) {
  if (!forms.has(id)) {
    const { kind, text, sent } = draftOf(DRAFT, id) || {};
    forms.set(id, kind ? { ...NOTHING, kind, text: String(text ?? ''), sent: sent || null } : NOTHING);
  }
  return forms.get(id);
}

function change(id, patch, about) {
  const next = { ...answerOf(id), ...patch };
  forms.set(id, next);
  const known = draftOf(DRAFT, id);
  keepDraft(DRAFT, id, next.kind && (next.text || next.sent)
    ? { kind: next.kind, text: next.text, sent: next.sent, about: about ?? known?.about ?? null } : null);
  listeners.forEach(listener => listener());
}

onOtherDrafts(() => {
  for (const [id, form] of forms) if (!form.waiting) forms.delete(id);
  listeners.forEach(listener => listener());
});

const aboutOf = ({ about, topic, topicTitle }) => ({ point: about.slice(0, 200), topic: topicTitle || topic });

/** Open the field for an answer; what was typed for another one is still there. */
export const openAnswer = (project, point, kind) => change(answerId(project, point), { kind, problem: null }, aboutOf(point));
export const typeAnswer = (project, point, text) => change(answerId(project, point), { text }, aboutOf(point));
/** Close the field. With a text only if it is meant to go. */
export const dropAnswer = id => change(id, NOTHING);

const WITH_TEXT = new Set(['reopen', 'decide', 'answer']);

const GONE = new Set(['POINT_SETTLED', 'POINT_NOT_FOUND', 'TOPIC_NOT_FOUND']);
// What FlowBoard says itself when it failed and has written nothing. Any other failure
// can come from in between, such as the Gateway, after the answer was saved.
const NOT_WRITTEN = new Set(['TOPIC_WRITE_FAILED', 'VERSIONS_UNAVAILABLE', 'TASK_NOT_REOPENED']);

/** What an answer that is no success means for the form. */
function problemOf(status, body, kind) {
  const code = body?.code || '';
  const message = body?.error || '';
  if (GONE.has(code)) return { problem: { type: 'gone', message }, sent: null };
  if (code === 'TOPIC_REVISION_CONFLICT') return { problem: { type: 'changed' }, sent: null };
  // The server knows the request, and the next one has to be the same.
  if (code === 'ANSWER_NOT_SAVED') return { problem: { type: 'unfinished', message: kind === 'accept' ? 'The design has the decision, but the task does not know it yet. Try again: nothing is entered twice.' : message } };
  // An answer from in between, or none at all: nobody knows.
  if (!status || (status >= 500 && !NOT_WRITTEN.has(code)) || !message) return { problem: { type: 'unknown' } };
  return { problem: { type: 'refused', message }, sent: null };
}

/** What to say about a success, also to somebody who is elsewhere by now. */
function told(project, { about }, { kind, task, reopened, decision }) {
  const where = getCurrentProject() === project ? '' : ` in ${project}`;
  if (kind === 'reopen') {
    const name = task && !/\.dup_/.test(task.id) ? task.id : 'The task';
    return reopened === false ? `${name}${where} was open already. It has your reason now.` : `${name}${where} is open again, with your reason.`;
  }
  if (!decision) return `The decision was added to “${about.topic}”${where} before, but it was changed or removed there since. Look at it.`;
  return `Added to the decisions of “${about.topic}”${where}.`;
}

/**
 * Settle a point: `kind` as in the API. The text comes from the form. Nothing is sent
 * while another request about the same point is on its way. `again` sends the last
 * request once more, to learn what became of it.
 */
export async function sendAnswer(project, point, kind, { again = false } = {}) {
  const id = answerId(project, point);
  const form = answerOf(id);
  if (form.waiting) return;
  const text = WITH_TEXT.has(kind) ? form.text.trim() : undefined;
  if (text === '' && !again) return;
  const { sent } = form;
  const request = sent && (again || (sent.kind === kind && sent.text === text)) ? sent
    : { kind, target: point.target, text, expectedRevision: point.revision ?? undefined };
  const about = aboutOf(point);
  // Until there is an answer, also if the page ends before.
  change(id, { ...(WITH_TEXT.has(kind) || !form.text ? { kind } : {}), sent: request, waiting: true, problem: null }, about);
  let res = null;
  let body = null;
  try {
    res = await apiFetch(`/api/projects/${project}/design/${encodeURIComponent(point.topic)}/answers`, { method: 'POST', timeoutMs: ANSWER_WITHIN_MS, body: request });
    body = await res.json();
  } catch { /* no answer, or half of one */ }
  if (res?.ok && body?.ok) {
    change(id, NOTHING);
    showToast(told(project, { about }, body), body.kind !== 'reopen' && !body.decision ? 'warn' : 'success');
    if (getCurrentProject() === project) refreshTasks(project);
  } else {
    const { problem, ...rest } = problemOf(res?.ok ? 0 : res?.status, body, kind);
    change(id, { waiting: false, problem, ...rest });
    const where = getCurrentProject() === project ? `“${about.topic}”` : `“${about.topic}” in ${project}`;
    if (problem.type === 'gone' && !answerOf(id).text) showToast(`This was settled already in ${where}: ${about.point}`, 'info');
    // Whoever went elsewhere sees no form that says it.
    else if (!shown.get(id)) showToast(`${problem.type === 'unknown' ? 'Nobody knows whether your answer was saved' : 'Your answer was not saved'}, for ${where}: ${about.point}`, 'warn');
    if (problem.type === 'refused' || problem.type === 'unknown' || problem.type === 'unfinished') return;
  }
  settled.forEach(listener => listener(project, point.topic, point.key));
}

/**
 * Answers somebody typed, or whose fate nobody knows, for points that are not there
 * any more: `[{ id, about, kind, text, sent }]`. `isThere(topic, key)` is null where
 * that is not known.
 */
export function leftAnswers(project, isThere) {
  return draftsOf(DRAFT).flatMap(({ of: id, value }) => {
    if (!id.startsWith(`${project}/`) || answerOf(id).waiting) return [];
    const [topic, key] = [id.slice(project.length + 1).split('/', 1)[0], id.slice(project.length + 1).replace(/^[^/]*\//, '')];
    return isThere(topic, key) === false ? [{ id, topic, key, ...value }] : [];
  });
}
