// T-543-17: what waits for the user on design topics, as the design API lists it:
// deviations and open questions, which need an answer, and assumptions of agents.
// Pure, without a browser. Nothing is counted or found in a second way here.
import { countOf, dateOf } from './designTopics.mjs';

/** How a deviation names its task. One whose id is shared has only its title. */
const taskName = ({ id, title, sharesId }) => (sharesId ? `“${title}”` : id);

/** Whole days between two moments, by the calendar of whoever is looking. */
function daysSince(at, now) {
  const day = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((day(new Date(now)) - day(new Date(at))) / 86400000);
}

/** "today", "yesterday", "4 days ago", or the date once that says more. */
export function ageOf(at, now = Date.now()) {
  if (Number.isNaN(Date.parse(at))) return '';
  const days = daysSince(at, now);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return days <= 30 ? `${days} days ago` : dateOf(at);
}

/**
 * One thing to settle. `key` tells it from the others of its topic, `target` is what
 * the API calls it by, `about` what it says in a few words.
 */
function deviationPoint(deviation, topic) {
  const { id, task, finished, keptClosed } = deviation;
  return {
    type: 'deviation', key: `deviation:${id}`, target: id, topic: deviation.topic, topicTitle: topic?.title || null, revision: topic?.revision || null,
    about: `${taskName(task)} built something different`,
    deviation,
    // Whether there is anything in the design to compare a screenshot with (T-543-23).
    hasImages: Boolean(topic?.images?.length),
    accept: Boolean(topic),
    reopen: !keptClosed,
    working: !finished,
  };
}
const textPoint = (type, { id, text }, { id: topic, title, revision }) => ({
  type, key: `${type}:${id}`, target: id, topic, topicTitle: title, revision, about: text || 'Untitled', text,
});

/** What waits on one topic, as the list or the page has it. */
export function pointsOf(topic) {
  return {
    deviations: (topic.deviations || []).map(deviation => deviationPoint(deviation, topic)),
    // What explains a question comes with it: the text belongs to the revision that is answered.
    // `basis` stands for this text. An assumption with another text is another one, by its id.
    questions: topic.openQuestions.map(question => ({
      ...textPoint('question', question, topic), details: question.details, recommended: question.recommended || null, cut: Boolean(question.cut), basis: question.checksum || null,
    })),
    assumptions: topic.assumptions.map(assumption => textPoint('assumption', assumption, topic)),
  };
}

/** The deviations from a topic that has no file any more. */
export const pointsWithoutFile = deviations => deviations.map(deviation => deviationPoint(deviation, null));

/**
 * What waits in a project: `needs` are the deviations, the newest first, then the
 * questions in the order of the topics. `without` are deviations whose topic has no
 * file any more.
 */
export function waitingIn({ topics = [], deviations: without = [] } = {}) {
  const all = topics.map(pointsOf);
  const deviations = [...all.flatMap(points => points.deviations), ...pointsWithoutFile(without)]
    .sort((a, b) => b.target - a.target);
  return { needs: [...deviations, ...all.flatMap(points => points.questions)], assumed: all.flatMap(points => points.assumptions) };
}

/** The titles of the topics some points are about, each once. */
export const topicsOf = points => [...new Set(points.map(({ topic, topicTitle }) => topicTitle || `${topic}, its file is gone`))];

/**
 * How many of each kind wait, in words: "1 deviation from the design, 2 questions", empty if
 * nothing does. `left` is the number of answers that were typed and are not settled.
 */
export function waitingSentence({ needs, assumed, left = 0 }) {
  const deviations = needs.filter(({ type }) => type === 'deviation').length;
  return [
    [left, 'answer not settled', 'answers not settled'],
    [deviations, 'deviation from the design', 'deviations from the design'],
    [needs.length - deviations, 'question'],
    [assumed.length, 'assumption to confirm', 'assumptions to confirm'],
  ].filter(([number]) => number > 0).map(words => countOf(...words).replace(' ', '\u00a0')).join(', '); // a number stays with its word
}

const screenshotsOf = ({ deviation, accept }) => (accept ? deviation?.screenshots || [] : []).filter(({ of }) => of !== null);

/**
 * T-543-23: what can be chosen for the images of the design, as it is when somebody opens a
 * deviation: `first` has for each image the screenshot that is chosen beforehand, the first the
 * agent sent for it, or null if that one cannot be taken; `boxes` are all that can. While it is
 * open, `before` is handed in: whatever happens to a screenshot, what was chosen stays, and no
 * other one takes its place by itself. Only what came since is added.
 */
export function openedImages(point, before = { first: {}, boxes: [] }) {
  const first = { ...before.first };
  const boxes = new Set(before.boxes);
  for (const { of, path, usable } of screenshotsOf(point)) {
    if (!Object.hasOwn(first, of)) first[of] = usable ? path : null;
    if (usable) boxes.add(path);
  }
  return { first, boxes: [...boxes] };
}

/**
 * The screenshots that take the place of images of the design when a deviation is accepted,
 * `[{ of, path, title, places }]`. `choice` is what somebody chose, by the image of the
 * design: a screenshot, or null to keep that image. For every other image it is the one that
 * was chosen beforehand, see openedImages.
 */
export function chosenImages(point, choice = {}, opened = openedImages(point)) {
  const wanted = { ...opened.first, ...choice };
  return screenshotsOf(point).filter(({ of, path }) => wanted[of] === path && opened.boxes.includes(path))
    .map(({ of, path, title, places, usable }) => ({ of, path, title, places: places || [title], usable }));
}

const PLACES_NAMED = 5;
const listed = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
const quoted = title => `“${title || 'Untitled'}”`;

/**
 * What becomes of the images of the design when this is accepted, or '' if none is concerned.
 * It names the places in the topic that change, up to a number, and the images that stay.
 */
export function imagesSentence(point, choice, opened) {
  const concerned = new Map(screenshotsOf(point).map(({ of, title }) => [of, title]));
  if (!concerned.size) return '';
  const chosen = chosenImages(point, choice, opened);
  if (!chosen.length) return concerned.size === 1 ? 'Its image stays.' : 'Its images stay.';
  const count = new Map(); // places with the same title are different ones all the same
  for (const title of chosen.flatMap(image => (image.places.length ? image.places : [image.title]))) count.set(quoted(title), (count.get(quoted(title)) || 0) + 1);
  const all = [...count.values()].reduce((sum, number) => sum + number, 0);
  const names = [...count].slice(0, PLACES_NAMED).map(([name, number]) => (number > 1 ? `${name} (${number} places)` : name));
  const more = all - [...count.values()].slice(0, PLACES_NAMED).reduce((sum, number) => sum + number, 0);
  const several = chosen.length > 1;
  const kept = [...concerned].filter(([of]) => !chosen.some(image => image.of === of)).map(([, title]) => quoted(title));
  return `${listed(more ? [...names, countOf(more, 'more place')] : names)} ${all > 1 ? 'get' : 'gets'} the ${several ? 'screenshots' : 'screenshot'} as ${all > 1 ? 'their' : 'its'} new ${several ? 'images' : 'image'}. Earlier versions keep the old ${several ? 'ones' : 'one'}.`
    + (kept.length ? ` ${listed(kept)} ${kept.length > 1 ? 'keep their images' : 'keeps its image'}.` : '');
}

/**
 * Why a design cannot be updated with the chosen screenshots now, and what to do: `[sentence]`,
 * empty if it can. `state` of each is `ready`, `loading`, or what is wrong with it.
 */
export function imagesProblem(chosen) {
  const wrong = {
    failed: ['cannot be shown', 'cannot be shown'],
    replaced: ['was replaced since the agent sent it', 'were replaced since the agent sent them'],
    'no-place': ['has no place in the design any more', 'have no place in the design any more'],
  };
  const said = Object.entries(wrong).flatMap(([state, [one, many]]) => {
    const names = chosen.filter(image => image.state === state).map(({ title, path }) => (title ? quoted(title) : path.split('/').pop()));
    return names.length ? [`${names.length > 1 ? 'The screenshots' : 'The screenshot'} of ${listed(names)} ${names.length > 1 ? many : one}.`] : [];
  });
  if (said.length) {
    const again = chosen.some(({ state }) => ['failed', 'replaced'].includes(state));
    const one = chosen.filter(({ state }) => Object.hasOwn(wrong, state)).length === 1;
    return [...said, `${again ? `Try again at the ${one ? 'image' : 'images'}, or take` : 'Take'} ${one ? 'its mark away to update the design without it' : 'their marks away to update the design without them'}.`];
  }
  return chosen.some(({ state }) => state !== 'ready') ? ['The screenshots are still loading. You can update the design once you see them, or take their marks away.'] : [];
}

const REASON = { trash: 'is in the trash', archive: 'is archived together with its parent task' };

/** What cannot be done about a deviation, and why; null if both answers are possible. */
export function limitOf({ accept, reopen, topic, deviation }) {
  const why = !reopen && `${taskName(deviation.task)} ${REASON[deviation.keptClosed] || 'cannot be opened'}`;
  const gone = !accept && `the file of ${topic} is gone`;
  if (why && gone) return `Neither answer is possible: ${why}, and ${gone}. Restore one of them first.`;
  if (why) return `${why}, so it cannot go back to work.`;
  return gone ? `${gone[0].toUpperCase()}${gone.slice(1)}, so there is no design to update.` : null;
}

/** Of a deviation: who reported it, when, and what it was compared with. */
export function reportedBy({ agent, at, version, scope }, now) {
  const by = [agent ? `Reported by ${agent}` : 'Reported', ageOf(at, now)].filter(Boolean).join(' ');
  const what = scope === 'topic' ? 'The whole topic was compared' : null;
  return [by, version ? `${what || 'Compared'} with version ${version}` : what].filter(Boolean).join('. ');
}
