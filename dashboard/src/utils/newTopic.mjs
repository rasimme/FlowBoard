// T-543-14: creating a design topic from a title and a goal. What somebody typed
// is kept per project until the topic is there, and a request whose answer got lost
// is looked for before another one is sent, so that no topic is created twice.
import { parseTopic, slug } from '../../design-format.mjs';
import { draftOf, keepDraft, onOtherDrafts } from '../state/drafts.mjs';
import { apiFetch } from './apiFetch.js';

const ANSWER_WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const LOOK_WITHIN_MS = 10000;
const DRAFT = 'new-topic';

const forms = new Map();
onOtherDrafts(() => {
  for (const [project, form] of forms) if (!form.waiting && !form.onAnswer) forms.delete(project);
});

/**
 * `{ title, goal }` as typed, `lost` a request without an answer so far, `waiting`
 * for one now, `onAnswer` who shows it. The first three survive the page.
 */
export function formOf(project) {
  if (!forms.has(project)) {
    const { title, goal, lost } = draftOf(DRAFT, project) || {};
    forms.set(project, { title: String(title ?? ''), goal: String(goal ?? ''), lost: lost || null, waiting: false, onAnswer: null });
  }
  return forms.get(project);
}
export function changeForm(project, change) {
  const { title, goal, lost } = Object.assign(formOf(project), change);
  keepDraft(DRAFT, project, title || goal || lost ? { title, goal, lost } : null);
}
export function forgetForm(project) {
  forms.delete(project);
  keepDraft(DRAFT, project, null);
}

const plainTitle = title => title.replace(/[\s\p{Cc}]+/gu, ' ').trim();

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();

const PUNCTUATION = /[!-/:-@[-`{-~]/g;
// Definitions of links and footnotes, escapes and entities: Markdown shows them in another way or not at all.
const VANISHES = /\]:|\\[!-/:-@[-`{-~]|&#?\w+;/;

/** Would FlowBoard read this Markdown as the goal, whole and without a notice? */
function staysGoal(goal) {
  const read = parseTopic(`# T\n\n${goal}\n`);
  return flat(read.goal) === flat(goal) && !VANISHES.test(goal)
    && !read.notices.items.length && !read.sections.length && !read.elements.length && !read.links.length;
}

/**
 * A goal is Markdown, so lists and bold text work. If it would not stay a goal, all
 * of it is meant as text: line by line, as it was typed. The server does so with titles.
 */
export function plainGoal(given) {
  const goal = given.trim();
  if (!goal || staysGoal(goal)) return goal;
  return goal.split('\n').map(line => line.trim().replace(PUNCTUATION, '\\$&')).join('\n')
    .replace(/([^\n])\n(?=[^\n])/g, '$1\\\n');
}

/**
 * The topic a lost request created: `{ topic, own }`, or null if there is none so
 * far. Another goal means that somebody else took the title meanwhile. `unread` is a
 * new topic FlowBoard cannot read, so nobody can tell; it is named once (`seen`), or
 * a broken file would stand in the way for good.
 */
async function find(project, { title, goal, before, seen = [] }) {
  const res = await apiFetch(`/api/projects/${project}/design`, { timeoutMs: LOOK_WITHIN_MS });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const fresh = (await res.json()).topics.filter(({ id }) => !before.includes(id));
  const same = fresh.filter(topic => topic.title === title);
  const own = same.find(topic => flat(topic.goal) === flat(goal));
  if (own) return { topic: own, own: true };
  const unread = fresh.find(({ id, interpreted }) => interpreted === false && !seen.includes(id));
  if (unread) return { topic: unread, unread: true };
  return same.length ? { topic: same[0], own: false } : null;
}

/** One attempt; see submitTopic. */
async function send(project, form, before) {
  const sent = { title: plainTitle(form.title), goal: plainGoal(form.goal), before };
  if (!slug(sent.title)) return { refused: 'A title needs a letter or a digit: links to the topic and its file name are made from it' };
  const lost = value => changeForm(project, { lost: value });
  const unread = ({ topic }) => {
    lost({ ...form.lost, seen: [...(form.lost.seen || []), topic.id] });
    return { unread: topic };
  };
  if (form.lost) {
    const { title, goal } = form.lost;
    let found;
    try { found = await find(project, form.lost); } catch { return { unknown: true }; }
    if (found?.unread) return unread(found);
    if (found) {
      lost(null);
      return found.own && title === sent.title && goal === sent.goal ? { created: found.topic } : { earlier: found.topic, own: found.own };
    }
  }
  lost({ ...sent, seen: form.lost?.seen }); // until there is an answer, also if the page ends before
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
  if (res && !res.ok && body?.error && !fromBetween) {
    lost(null);
    return { refused: body.error };
  }
  let found;
  try { found = await find(project, form.lost); } catch { return { unknown: true }; }
  if (found?.unread) return unread(found);
  if (!found) return { unknown: true, asked: true };
  lost(null);
  return found.own ? { created: found.topic } : { earlier: found.topic, own: false };
}

/**
 * Create the topic of the form of `project`; `before` are the ids known until now.
 * The answer goes to `form.onAnswer`, or to `nobody(answer)` if no dialog is open:
 *   created  the topic, also if only its answer had got lost
 *   earlier  there is one with this title now: from a lost request with another text
 *            than the form has (`own`), or from somebody else
 *   unread   there is a new topic FlowBoard cannot read, which can be the lost one; the
 *            next attempt creates another one if that is still so
 *   refused  why nothing was created
 *   unknown  nobody knows yet; `asked` if FlowBoard was asked and does not have it so far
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
