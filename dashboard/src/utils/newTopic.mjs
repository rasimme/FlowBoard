// T-543-14: creating a design topic from a title and a goal. What somebody typed
// is kept per project until the topic is there, and a request whose answer got lost
// is looked for before another one is sent, so that no topic is created twice.
import { apiFetch } from './apiFetch.js';

const ANSWER_WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const LOOK_WITHIN_MS = 10000;

const forms = new Map();

/** `{ title, goal }` as typed, `waiting` for an answer, `lost` a request without one, `onAnswer` who shows it. */
export function formOf(project) {
  if (!forms.has(project)) forms.set(project, { title: '', goal: '', waiting: false, lost: null, onAnswer: null });
  return forms.get(project);
}
export const forgetForm = project => forms.delete(project);

const plainTitle = title => title.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/**
 * The goal is Markdown, but a line that would start a section, or an image, is
 * meant as text here: it would take the goal apart.
 */
export const plainGoal = goal => goal.trim()
  .replace(/^( {0,3})(#{1,6})(?=[ \t]|$)/gm, '$1\\$2')
  .replace(/^( {0,3})(=+|-+)(?=[ \t]*$)/gm, '$1\\$2')
  .replace(/!\[/g, '!\\[');

async function find(project, { title, before }) {
  const res = await apiFetch(`/api/projects/${project}/design`, { timeoutMs: LOOK_WITHIN_MS });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { topics } = await res.json();
  return topics.find(topic => topic.title === title && !before.includes(topic.id)) || null;
}

/** One attempt; see submitTopic. */
async function send(project, form, before) {
  const sent = { title: plainTitle(form.title), goal: plainGoal(form.goal), before };
  if (form.lost) {
    const { lost } = form;
    let found;
    try { found = await find(project, lost); } catch { return { unknown: true }; }
    form.lost = null;
    if (found) return lost.title === sent.title && lost.goal === sent.goal ? { created: found } : { earlier: found };
  }
  let res = null;
  let body = null;
  try {
    res = await apiFetch(`/api/projects/${project}/design`, {
      method: 'POST', timeoutMs: ANSWER_WITHIN_MS, body: { title: sent.title, ...(sent.goal && { goal: sent.goal }) },
    });
    body = await res.json();
  } catch { /* no answer, or half of one */ }
  if (res?.ok && body?.id) return { created: { id: body.id, title: body.title } };
  // An answer of FlowBoard itself: nothing was created. One from in between says nothing.
  const fromBetween = res?.status >= 500 && !/^(?:TOPIC|VERSIONS)_/.test(body?.code || '');
  if (res && !res.ok && body?.error && !fromBetween) return { refused: body.error };
  form.lost = sent;
  try {
    const found = await find(project, sent);
    if (!found) return { refused: 'FlowBoard did not get it: the connection was lost. Nothing was created so far' };
    form.lost = null;
    return { created: found };
  } catch {
    return { unknown: true };
  }
}

/**
 * Create the topic of the form of `project`; `before` are the ids known until now.
 * The answer goes to `form.onAnswer`, or to `nobody(answer)` if no dialog is open:
 *   created  the topic, also if only its answer had got lost
 *   earlier  a lost request did create one, but the form says something else now
 *   refused  why nothing was created
 *   unknown  FlowBoard cannot be asked at the moment
 */
export async function submitTopic(project, before, nobody) {
  const form = formOf(project);
  if (form.waiting) return;
  form.waiting = true;
  const answer = await send(project, form, before);
  form.waiting = false;
  if (answer.created) forgetForm(project);
  (form.onAnswer || nobody)(answer);
}
