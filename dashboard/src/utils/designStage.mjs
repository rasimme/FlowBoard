// T-557 (D-004): the one thing of the design that matters most right now, from the answer of
// the design list. Pure, without a browser. What waits is found by designPoints.mjs, as for the
// tab "Design"; only the order is another one here.
import { imagesProblem, imagesSaid, openedImages, waitingIn } from './designPoints.mjs';
import { countOf, dateOf } from './designTopics.mjs';
import { approvalsIn } from './topicApproval.mjs';

/** The address of the design list. With the time of the last visit it says what is new since then. */
export const designListUrl = (project, visit = null) => `/api/projects/${project}/design${Number.isNaN(Date.parse(visit)) ? '' : `?since=${encodeURIComponent(visit)}`}`;

const timeOf = value => Date.parse(value) || 0;
const newestFirst = by => (a, b) => timeOf(b[by]) - timeOf(a[by]);

// An image of a topic as `images` of the list has it; null if the file is not there.
function imageOf(topic, path, title) {
  const found = topic.images?.find(image => image.path === path);
  return found ? { topic: topic.id, title, ...found } : null;
}

/** What is new on a topic since the last visit; see design-news.js for `isNew`, `from`, `to`, `at` and `earlier`. */
const newsOf = topic => ({
  type: 'news', id: `${topic.id} news`, topic: topic.id, topicTitle: topic.title, goal: topic.goal, ...topic.news,
  // Which image changed says only the comparison, see newsSaid.
  image: topic.news.isNew && topic.images?.length ? imageOf(topic, topic.images[0].path, topic.title) : null,
});

const prototypesOf = topic => (topic.prototypes || []).filter(({ problem }) => !problem).map(({ path, title, size, replaced, since, preview }) => ({
  type: 'prototype', id: `${topic.id} ${path}`, topic: topic.id, topicTitle: topic.title,
  path, title: title || topic.title, size, replaced, since, preview: imageOf(topic, preview, title || topic.title),
}));

/**
 * Everything of the design that waits for the user at the time `now`: all questions, then the
 * deviations, then the assumptions, as points of designPoints.mjs, and last the topics that wait
 * for their approval, as approvalsIn of topicApproval.mjs has them. What is open comes before that.
 * Every item has an `id` that stays the same while it is there.
 */
export function waitingOn(data, now) {
  const { needs, assumed } = waitingIn(data || {});
  const ofType = wanted => needs.filter(({ type }) => type === wanted);
  return [...ofType('question'), ...ofType('deviation'), ...assumed, ...approvalsIn(data || {}, now)].map(point => ({ ...point, id: `${point.topic} ${point.key}` }));
}

/**
 * What the stage shows at the time `now`: `{ kind, items, unread, problem }`.
 *
 *   kind     `waiting`: `items` are those of waitingOn. If they are only topics nobody compares,
 *            the news come first. Else `news`: the topics with news, the newest first.
 *            Else `prototype`: only the newest one, with its preview image if there is one.
 *            Else null, without items.
 *   unread   `[{ id, title }]`, the topics that could not be read. Something may wait there, so
 *            nobody may say that nothing does. Their news is left out: what they are about is not known.
 *   problem  why the topics of the project cannot be found at all, or null
 *
 * Every item has an `id` that stays the same while it is there.
 */
export function stageOf(data, now) {
  const topics = data?.topics || [];
  const waiting = waitingOn(data, now);
  const urgent = waiting.some(({ late }) => !late) ? waiting : [];
  const news = topics.filter(topic => topic.news && topic.interpreted).map(newsOf).sort(newestFirst('at'));
  const prototype = topics.flatMap(prototypesOf).sort(newestFirst('since')).slice(0, 1);
  const [kind, items] = [['waiting', urgent], ['news', news], ['waiting', waiting], ['prototype', prototype]].find(([, found]) => found.length) || [null, []];
  return {
    kind, items,
    unread: topics.filter(({ interpreted }) => !interpreted).map(({ id, title }) => ({ id, title })),
    problem: data?.problem?.message || null,
  };
}

/**
 * Where somebody is among the items: `{ item, place, next }`. `place` is "1 of 3", empty if
 * there is only one, `next` the id a tap leads to, after the last the first. An item that is
 * gone, because it was answered, makes room for the first one.
 */
export function placeAmong(items, id = null) {
  const at = Math.max(0, items.findIndex(item => item.id === id));
  const several = items.length > 1;
  return { item: items[at] || null, place: several ? `${at + 1} of ${items.length}` : '', next: several ? items[(at + 1) % items.length].id : null };
}

export const CHANGE_WORDS = { changed: 'Changed', added: 'Added', removed: 'Removed' };
const PART_NAMES = { title: 'Title', goal: 'Goal', outside: 'Text before the first section', topic: 'The whole topic' };
/** What one entry of a comparison of two versions is called. */
export const changeName = ({ kind, title }) => PART_NAMES[kind] || title || 'Untitled';

const NAMED = 3;
const namesOf = (entries) => {
  // What somebody wrote stands in quotation marks: it can end like a sentence.
  const names = [...new Set(entries.map(entry => (Object.hasOwn(PART_NAMES, entry.kind) ? changeName(entry) : `“${changeName(entry)}”`)))];
  const more = names.length - NAMED;
  // One more is named as well: that is no longer than to count it.
  return more > 1 ? `${names.slice(0, NAMED).join(', ')} and ${countOf(more, 'more part')}` : names.join(', ');
};

/**
 * What can be said about news, `{ label, text, image }`. `comparison` is the answer of
 * `GET …/changes?from=…&to=…` for its versions, null while it is not there. Only names of parts
 * and what happened to them: nobody wrote down what a change is about. `image` is the first one
 * that came with it and that the topic still has. `topic` is that of the list.
 */
export function newsSaid(news, comparison = null, topic = null) {
  if (news.isNew) return { label: 'New topic', text: '', image: news.image };
  const changes = comparison?.changes || [];
  const said = Object.keys(CHANGE_WORDS)
    .map(change => [CHANGE_WORDS[change], changes.filter(entry => entry.change === change)])
    .filter(([, entries]) => entries.length).map(([word, entries]) => `${word}: ${namesOf(entries)}.`);
  if (news.earlier) said.push('More had changed before your last answer.');
  let image = null;
  for (const { images, title } of topic ? changes : []) {
    const before = new Set(images?.before.map(({ path }) => path));
    for (const { path, name } of images?.after || []) if (!before.has(path)) image ??= imageOf(topic, path, title || name);
  }
  return { label: 'New version', text: said.join(' '), image };
}

// "2026-03-10, planner: …", as the format has it.
const SIGNED = /^\s*(\d{4}-\d{2}-\d{2})(?:,\s*([^:\n]{1,60}))?:\s*(?=\S)/;

/** An assumption as a statement, and who assumed it when, if it says so: `{ text, by }`. */
export function statementOf(said) {
  const [signed, date, who] = SIGNED.exec(said) || [''];
  return { text: said.slice(signed.length), by: signed ? `Assumed${who ? ` by ${who.trim()}` : ''}${dateOf(date) && ` on ${dateOf(date)}`}.` : '' };
}

/** One line of Markdown as somebody would say it: without the signs for bold, italic and code. */
export const inPlain = text => text.replace(/(\*\*|__|\*|`)(\S|\S.*?\S)\1/g, '$2');

const NAME_LENGTH = 80;
/** Which answers of somebody are not settled though what they are about is gone, see leftAnswers; empty without one. */
export function leftSaid(left) {
  if (!left.length) return '';
  const names = left.slice(0, 2).map(({ about }) => {
    const name = inPlain(statementOf(about?.point || '').text);
    return `“${name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH).trimEnd()}…` : name}”`;
  });
  const more = left.length - names.length;
  if (left.length === 1) return `Your answer to ${names[0]} is not settled. You find it under Design.`;
  return `${left.length} answers of yours are not settled: to ${names.join(more ? ', ' : ' and ')}${more ? ` and ${more} more` : ''}. You find them under Design.`;
}

/** What a tap on one of the answers of a question enters. */
export const answerText = ({ name, text }) => `${name}: ${text}`;

const A_LINE = 24; // pixels: less than that shows nothing that could be read

/**
 * What was in sight of a part that is `full` pixels high, as `[[from, to]]` from its top: `seen`,
 * and now what lies between `from` and `to` as well. Joined where they meet.
 */
export function alsoSeen(seen, full, from, to) {
  const now = [Math.max(0, from), Math.min(full, to)];
  if (now[1] <= now[0]) return seen;
  const joined = [];
  for (const [start, end] of [...seen, now].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else joined.push([start, end]);
  }
  return joined;
}
/** Whether that is all of it, without a gap. */
export const allSeen = (seen, full) => full > 0 && seen.length === 1 && seen[0][0] <= 1 && seen[0][1] >= full - 1;

const A_ROW = 18; // pixels: the text above the answers may have less room than what follows
const legible = ({ high, full }, line) => full > 0 && high >= Math.min(line, full);
/**
 * Has somebody been able to read what follows from this one answer? `measured` is it as it is, or
 * was, on screen, `{ high, full, read }`: how high the place of the list is, how high the words
 * are, and whether all of them were in sight, see allSeen. Without a measure nobody has.
 */
export const thenSeen = measured => Boolean(measured) && measured.read && legible(measured, A_LINE);
/** The same for the text of the card, where `read` is whether it was scrolled to its end. */
export const textSeen = measured => Boolean(measured) && legible(measured, A_ROW) && (measured.read || measured.full <= measured.high + 1);
/**
 * Has somebody been able to read what a question or a deviation is about? Only those of the
 * `parts` of the text count that are `asked`; without one there is nothing to read.
 */
export const aboutSeen = measured => Boolean(measured) && measured.parts.every(part => !part?.asked || (part.read && legible(part, A_ROW)));

const HIGH = 0.75; // width for each pixel of height: the end of such an image is cut off beside the text
/**
 * The shape of what is shown, from the sizes `[{ width, height }]` of its images: `{ shape, high }`,
 * or null as long as one is not known. `shape` is the width for each pixel of height. Two images
 * lie on top of each other, as wide as each other, so the higher one counts.
 */
export function shapeOf(sizes) {
  if (!sizes.length || !sizes.every(size => size?.width > 0 && size.height > 0)) return null;
  const shape = Math.min(...sizes.map(({ width, height }) => width / height));
  return { shape: Math.round(shape * 1000) / 1000, high: shape < HIGH };
}

/**
 * What the button for an answer does: `{ label, direct, fill }`. `direct`: a tap saves it. That
 * needs the text of the question to be seen, `text` is that of aboutSeen, and what follows from
 * this answer, `then` is that of thenSeen; else the tap leads to the dialog, where `fill` says that
 * the answer is put in the field. What is `written` there already is never replaced.
 */
export function tapOf({ name }, { text, then }, written = '') {
  const seen = aboutSeen(text) && thenSeen(then);
  const fill = !written.trim();
  return { label: seen ? name : `${name}…`, direct: seen && fill, fill };
}

/**
 * What was saved about a point, in a sentence. `request` is the one that settled it, as
 * designAnswers.mjs sent it; `again` says that it was sent before, and then only the topic
 * knows what is there now. Null if another part of the page sent it.
 */
export function savedSaid({ topic, topicTitle }, request) {
  const where = `“${topicTitle || topic}”`;
  if (!request || request.again) return `This is settled now. Look at the decisions of ${where}.`;
  const { kind, text } = request;
  if (kind === 'confirm') return `Confirmed. It is a decision of ${where} now.`;
  if (kind === 'accept') return `What was built is a decision of ${where} now.`;
  if (kind === 'reopen') return `The design stays as it is. The task has your reason: “${text}”`;
  return `Your decision in ${where}: “${text}”`;
}

/**
 * What the button that takes what was built does on the stage: `{ label, direct, then }`.
 * `direct`: it saves with the images `chosen`, as the same button in the dialog would. That
 * needs the only screenshot whole, on screen and uncovered, nothing to be said about it, and
 * the report, the note on the screenshot and what follows to be seen; else the button leads to the dialog. `choice`, `chosen` and `opened`
 * are as in imagesOf of designAnswers.mjs. `whole` is whether all of the screenshot can be seen,
 * null as long as that is not known; `covered` whether too much of it still lies under the
 * design; `hints` whether anything is wrong with it; `text` is that of aboutSeen, `measured` that of thenSeen for `then`,
 * which is said before the button is pressed, as short as it can be: the "…" says
 * that it leads to the dialog. It is the same whether it was seen or not, so that it stays seen.
 */
export function acceptOf(point, choice, { chosen, opened = openedImages(point) }, { whole = true, covered = false, hints = false, text = null, measured = null } = {}) {
  const { button, gets, kept } = imagesSaid(point, choice, opened);
  const count = point.deviation.screenshots?.length || 0;
  const wrong = chosen.some(({ state }) => !['ready', 'loading'].includes(state));
  const look = count > 1 || wrong || hints || covered || whole === false;
  const seen = aboutSeen(text) && thenSeen(measured);
  const images = wrong ? 'The screenshot cannot take the place of its image as it is.' : gets || kept || (count > 0 && 'The design keeps its images.');
  return {
    label: look || !seen ? `${button}…` : button,
    direct: !look && seen && (!count || whole === true) && !imagesProblem(chosen).length,
    then: ['what was built becomes a decision.', images].filter(Boolean).join(' '),
  };
}
