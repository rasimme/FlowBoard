// T-543-17: answers to what waits on a design topic. What was typed, what is on its
// way and what came back is kept here per point, not in a component: a point can be
// shown in two places, and whoever goes elsewhere meanwhile finds it again.
//
// The server enters nothing twice for the same request (design-answers.js). So as
// long as nobody knows whether one arrived, it is kept in `open`, and the very same one
// is sent again. It goes once FlowBoard says something about the entry itself.
import { getCurrentProject, refreshTasks } from '../state/appStateBridge.mjs';
import { draftOf, draftsOf, keepDraft, onOtherDrafts } from '../state/drafts.mjs';
import { chosenImages, openedImages } from './designPoints.mjs';
import { requestJson } from './requestJson.mjs';
import { showToast } from './toast.js';

const ANSWER_WITHIN_MS = 35000; // longer than the Gateway waits for FlowBoard
const DRAFT = 'answer';
const NOTHING = Object.freeze({ kind: null, text: '', basis: null, open: [], sending: null, savedBefore: false, problem: null, images: Object.freeze({}) });

const forms = new Map(); // id -> what is above, never changed but replaced
const listeners = new Set();
const settled = new Set();
const shown = new Map(); // id -> how many forms show it now

let changes = 0; // counted, so that a component can tell that something is another way now
function notify() {
  changes += 1;
  listeners.forEach(listener => listener());
}
export const answersChanged = () => changes;

// T-543-23: only an image somebody has seen takes the place of one of the design.
const opened = new Map(); // id -> what could be chosen when it was opened, see openedImages
// Of a deviation and one of its images, because two of them can have the same file:
const onScreen = new Map(); // -> { sha256 } of what is on screen, or { wrong }
const rounds = new Map(); // -> how often it was loaded again
const rereads = new Set();
const imageId = (project, point, path) => JSON.stringify([answerId(project, point), path]);

/** A screenshot is on screen now: `{ sha256 }`, or cannot be taken: `{ wrong }`, `failed` or `replaced`. */
export function sawImage(project, point, path, now) {
  onScreen.set(imageId(project, point, path), now);
  notify();
}
export const roundOf = (project, point, path) => rounds.get(imageId(project, point, path)) || 0;
/** Load an image again: until it is there, nobody has seen it. */
function loadAgain(project, point, path) {
  const id = imageId(project, point, path);
  onScreen.delete(id);
  rounds.set(id, (rounds.get(id) || 0) + 1);
}
/** Somebody wants to see an image again: what FlowBoard says about it is read again too. */
export function tryImageAgain(project, point, path) {
  loadAgain(project, point, path);
  notify();
  rereadTopic(project, point.topic);
}
/** A topic has to be read again wherever it is shown, though none of its points was settled. */
export const rereadTopic = (project, topic) => rereads.forEach(listener => listener(project, topic));
/** Hears `(project, topic)` when a topic has to be read again, though nothing was settled. */
export function onReread(listener) {
  rereads.add(listener);
  return () => rereads.delete(listener);
}
/** Somebody opens a deviation: nothing from the last time counts but what they chose, or sent. */
export function openImages(project, point) {
  opened.delete(answerId(project, point));
  for (const { path } of point.deviation.screenshots || []) onScreen.delete(imageId(project, point, path));
}
/**
 * The images of a deviation as they are now: `chosen` as chosenImages has it, each with its
 * `state` (see imagesProblem) and the `sha256` of what was seen, and `opened`.
 */
export function imagesOf(project, point) {
  const id = answerId(project, point);
  const now = openedImages(point, opened.get(id));
  opened.set(id, now);
  const chosen = chosenImages(point, answerOf(id).images, now).map((image) => {
    const { sha256, wrong } = onScreen.get(imageId(project, point, image.path)) || {};
    let state = wrong || (!sha256 && 'loading') || (image.usable ? 'ready' : 'unusable');
    if (image.moved) state = 'moved';
    else if (!image.usable && !image.places.length) state = 'no-place';
    return { ...image, sha256, state };
  });
  return { chosen, opened: now };
}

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

// Whatever somebody does with the field: what is open is said until it is settled.
const doubt = open => (open.length ? { type: 'unknown' } : null);

/**
 * Which answer to a point is chosen, and what about it: `sending` is the kind that is on
 * its way, `open` the requests nobody knows the outcome of, `savedBefore` says that an
 * earlier answer was saved, but not the text that is here now. `basis` stands for the text of
 * the topic that was on screen when somebody began to type. `images` is what was chosen for
 * the images of the design, see chosenImages of designPoints.mjs (T-543-23).
 */
export function answerOf(id) {
  if (!forms.has(id)) {
    const { kind = null, text, basis = null, open = [], savedBefore = false, images = NOTHING.images } = draftOf(DRAFT, id) || {};
    forms.set(id, { ...NOTHING, kind, text: String(text ?? ''), basis, open, savedBefore, images, problem: doubt(open) });
  }
  return forms.get(id);
}

function change(id, patch, about) {
  const next = { ...answerOf(id), ...patch };
  forms.set(id, next);
  const known = draftOf(DRAFT, id);
  const isAnswer = Boolean(next.text || next.open.length);
  // What was only chosen is kept as well (T-543-26).
  keepDraft(DRAFT, id, isAnswer || Object.keys(next.images).length
    ? { kind: next.kind, text: next.text, basis: next.basis, open: next.open, savedBefore: next.savedBefore, images: next.images, about: about ?? known?.about ?? null, ...(isAnswer ? {} : { goesFirst: true }) } : null);
  notify();
}

onOtherDrafts(() => {
  for (const [id, form] of forms) if (!form.sending) forms.delete(id);
  notify();
});

const aboutOf = ({ about, topic, topicTitle }) => ({ point: about.slice(0, 200), topic: topicTitle || topic });

/** Open the field for an answer; what was typed for another one is still there. */
export const openAnswer = (project, point, kind) => change(answerId(project, point), { kind, problem: doubt(answerOf(answerId(project, point)).open) }, aboutOf(point));
export const typeAnswer = (project, point, text) => {
  const before = answerOf(answerId(project, point));
  change(answerId(project, point), { text, basis: before.text.trim() ? before.basis : point.basis ?? null }, aboutOf(point));
};
/** Was the text typed for another text or other images of this point than it has now (T-543-22, T-543-28)? */
export const isOutdated = ({ text, basis }, point) => Boolean(text.trim() && basis && point.basis && basis !== point.basis);
/** Somebody has read the new text, and what is typed is the answer to that one. */
export const answerNewText = (project, point) => change(answerId(project, point), { basis: point.basis, problem: doubt(answerOf(answerId(project, point)).open) });
/** Close the field and forget what was typed there. What was sent stays open. */
export const closeAnswer = id => change(id, { ...NOTHING, open: answerOf(id).open, images: answerOf(id).images, problem: doubt(answerOf(id).open) });
/** Shall the screenshot `shot` take the place of its image when the deviation is accepted? */
export const chooseImage = (project, point, { of, path }, wanted) => {
  const { chosen, opened: { first } } = imagesOf(project, point);
  // Also where it was chosen for the image it belonged to before.
  const images = { ...answerOf(answerId(project, point)).images, ...Object.fromEntries(chosen.filter(image => image.path === path).map(image => [image.of, null])) };
  if (wanted) images[of] = path;
  // Without its mark it is not chosen beforehand for the image it belongs to now either.
  else if (first[of] === path) images[of] ??= null;
  change(answerId(project, point), { images }, aboutOf(point));
};
/** Forget everything, also the requests nobody knows the outcome of. */
export const dropAnswer = id => change(id, NOTHING);
/** Give up on the requests nobody knows the outcome of. What was typed stays. */
export const startOver = id => change(id, { open: [], problem: null });

const WITH_TEXT = new Set(['reopen', 'rework', 'decide', 'answer']);

const GONE = new Set(['POINT_SETTLED', 'POINT_NOT_FOUND', 'TOPIC_NOT_FOUND']);
// What FlowBoard says itself when it failed and has written nothing. Any other failure
// can come from in between, such as the Gateway, after the answer was saved.
const NOT_WRITTEN = new Set(['TOPIC_WRITE_FAILED', 'VERSIONS_UNAVAILABLE', 'TASK_NOT_REOPENED']);

// Refusals that come after FlowBoard has looked for the entry and found none.
const LOOKED = new Set(['NOT_ENTERED', 'SCREENSHOT_NOT_USABLE', 'TOPIC_REVISION_CONFLICT', 'TOPIC_REVISION_REQUIRED', 'TOPIC_NOT_TEXT', 'TOPIC_TOO_LARGE', 'TOPIC_NOT_WRITABLE',
  'ENTRY_NOT_POSSIBLE', 'TOPIC_WRITE_FAILED', 'TASK_NOT_REOPENED', 'TASK_NOT_REOPENABLE', 'POINT_ENTERED']);
// Without the question on the task FlowBoard does not look in the topic any more.
const saysNoEntry = (kind, code) => LOOKED.has(code) || (code === 'POINT_SETTLED' && kind === 'reopen')
  || (code === 'POINT_NOT_FOUND' && !['accept', 'reopen'].includes(kind));

/**
 * What an answer that is no success means: `{ problem, over }`. `over` says that this
 * request has entered nothing; `again` that its outcome was open before.
 */
function problemOf(status, body, kind, again) {
  const code = body?.code || '';
  const message = body?.error || '';
  // The server knows the request, and the next one has to be the same.
  if (code === 'ANSWER_NOT_SAVED') return { problem: { type: 'unfinished', message: kind === 'accept' ? 'The design has the decision, but the task does not know it yet.' : message } };
  // An answer from in between, or none at all: nobody knows.
  if (!status || (status >= 500 && !NOT_WRITTEN.has(code)) || !message) return { problem: { type: 'unknown' } };
  // This attempt was refused. That says nothing about the one before.
  if (again && !saysNoEntry(kind, code)) return { problem: { type: 'unknown', message } };
  if (GONE.has(code)) return { over: true, problem: { type: 'gone', message } };
  if (code === 'TOPIC_REVISION_CONFLICT') return { over: true, problem: { type: 'changed' } };
  return { over: true, problem: { type: 'refused', message } };
}

/** What to say about a success, also to somebody who is elsewhere by now. */
function told(project, { about }, { kind, task, reopened, decision, images = [] }, other) {
  const where = getCurrentProject() === project ? '' : ` in ${project}`;
  if (kind === 'reopen' || kind === 'rework') {
    const name = task && !/\.dup_/.test(task.id) ? task.id : 'The task';
    return reopened === false ? `${name}${where} was open already. It has your reason now.` : `${name}${where} is open again, with your reason.`;
  }
  if (!decision) return `The decision was added to “${about.topic}”${where} before, but it was changed or removed there since. Look at it.`;
  const taken = images.length > 1 ? `${images.length} screenshots are its new images` : 'The screenshot is its new image';
  if (other) return `“${about.topic}”${where} was updated before, ${images.length ? 'with a screenshot as its new image' : 'and its images stayed'}. What you chose now changed nothing.`;
  return `Added to the decisions of “${about.topic}”${where}.${images.length ? ` ${taken}.` : ''}`;
}

const inOrder = images => JSON.stringify((images || []).map(({ of, path }) => [of, path]).sort());
const inOrderAsSeen = images => JSON.stringify((images || []).map(({ of, path, sha256 }) => [of, path, sha256]).sort());

const NOT_SAVED = 'Your answer was not saved';
const SAID = { unknown: 'Nobody knows whether your answer was saved', first: 'Your last answer was not saved, and nobody knows whether an earlier one was', unfinished: 'Your answer is not finished yet' };

/**
 * Send one request and say what became of it: true if the point is settled. With `ask`
 * FlowBoard only says that and enters nothing.
 */
async function send(project, point, request, { ask = false } = {}) {
  const id = answerId(project, point);
  const about = aboutOf(point);
  const before = answerOf(id);
  const again = before.open.includes(request);
  const others = before.open.filter(other => other !== request);
  // Until there is an answer, also if the page ends before.
  change(id, { ...(WITH_TEXT.has(request.kind) || !before.text ? { kind: request.kind } : {}), open: [...others, request], sending: request.kind, problem: null }, about);
  let res = null;
  let body = null;
  try {
    ({ res, body } = await requestJson(`/api/projects/${project}/design/${encodeURIComponent(point.topic)}/answers`, { method: 'POST', timeoutMs: ANSWER_WITHIN_MS, body: ask ? { ...request, ask } : request }));
  } catch { /* no answer, or half of one */ }
  const refresh = () => settled.forEach(listener => listener(project, point.topic, point.key));
  if (res?.ok && body?.ok) {
    // An earlier answer that is found saved is not the text that was typed since.
    const { text } = before;
    const typedSince = again && text.trim() && text.trim() !== request.text;
    change(id, typedSince ? { ...NOTHING, kind: before.kind, text, savedBefore: true } : NOTHING);
    // Accepted before with other images, such as in another window: those count.
    const other = body.kind === 'accept' && body.repeated && inOrder(body.images) !== inOrder(request.images);
    showToast(`${told(project, { about }, body, other)}${typedSince ? ' What you typed since was not saved.' : ''}`, other || (!['reopen', 'rework'].includes(body.kind) && !body.decision) ? 'warn' : 'success');
    if (getCurrentProject() === project) refreshTasks(project);
    refresh();
    return true;
  }
  const { problem: said, over = false } = problemOf(res?.ok ? 0 : res?.status, body, request.kind, again);
  // It is over for this one only, as long as another one is open.
  const problem = over && others.length ? { type: 'first', message: said.message || 'The topic has changed meanwhile' } : said;
  change(id, { sending: null, problem, ...(over ? { open: others } : {}) });
  const where = getCurrentProject() === project ? `“${about.topic}”` : `“${about.topic}” in ${project}`;
  if (problem.type === 'gone' && !answerOf(id).text) showToast(`This was settled already in ${where}: ${about.point}`, 'info');
  // Whoever went elsewhere sees no form that says it.
  else if (!shown.get(id)) showToast(`${SAID[problem.type] || NOT_SAVED}, for ${where}: ${about.point}`, 'warn');
  // One of the files is another one now: that is what has to be on screen.
  if (body?.code === 'SCREENSHOT_NOT_USABLE') {
    for (const { path } of request.images || []) loadAgain(project, point, path);
    notify();
  }
  if (said.type === 'changed' || ['NOT_ENTERED', 'SCREENSHOT_NOT_USABLE'].includes(body?.code) || GONE.has(body?.code)) refresh();
  return false;
}

/**
 * Settle a point: `kind` as in the API. The text comes from the form. Nothing is sent
 * while another request about the same point is on its way. `images` are the chosen ones an
 * acceptance showed when it was asked for, see imagesOf: exactly those are sent.
 */
export async function sendAnswer(project, point, kind, images = []) {
  const form = answerOf(answerId(project, point));
  const { text: typed, open, sending } = form;
  if (WITH_TEXT.has(kind) && isOutdated(form, point)) return;
  const text = WITH_TEXT.has(kind) ? typed.trim() : undefined;
  if (sending || text === '') return;
  // Never without one that is chosen: it is taken, or somebody takes its mark away first.
  if (images.some(({ state }) => state !== 'ready')) return;
  const chosen = images.map(({ of, path, sha256 }) => ({ of, path, sha256 }));
  // What was sent was chosen by somebody, whatever becomes of the request.
  if (kind === 'accept') change(answerId(project, point), { images: { ...imagesOf(project, point).opened.first, ...form.images } }, aboutOf(point));
  await send(project, point, open.find(request => request.kind === kind && request.text === text && inOrderAsSeen(request.images) === inOrderAsSeen(chosen))
    || { kind, target: point.target, text, expectedRevision: point.revision ?? undefined, ...(chosen.length ? { images: chosen } : {}) });
}

/** Send the last request nobody knows the outcome of once more: that very one, whatever was changed since. */
export async function sendAgain(project, point) {
  const { open, sending } = answerOf(answerId(project, point));
  if (!sending && open.length) await send(project, point, open.at(-1));
}

/**
 * Learn what became of the requests nobody knows the outcome of, the newest first. It
 * enters none of them: somebody may have decided otherwise since.
 */
export async function askAgain(project, point) {
  const { open, sending } = answerOf(answerId(project, point));
  if (sending) return;
  for (const request of [...open].reverse()) {
    // Stops where asking does not help now.
    if (await send(project, point, request, { ask: true }) || answerOf(answerId(project, point)).open.includes(request)) return;
  }
}

/**
 * Answers somebody typed, or whose fate nobody knows, for points that are not there
 * any more: `[{ id, about, kind, text, open, savedBefore }]`. `isThere(topic, key)` is null where
 * that is not known.
 */
export function leftAnswers(project, isThere) {
  return draftsOf(DRAFT).flatMap(({ of: id, value }) => {
    if (!id.startsWith(`${project}/`) || answerOf(id).sending || !(value.text || value.open?.length)) return [];
    const [topic, key] = [id.slice(project.length + 1).split('/', 1)[0], id.slice(project.length + 1).replace(/^[^/]*\//, '')];
    return isThere(topic, key) === false ? [{ id, topic, key, ...value }] : [];
  });
}
