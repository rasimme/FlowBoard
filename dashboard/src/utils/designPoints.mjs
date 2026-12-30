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
// Of a link in it only the words are said: it is named in a sentence, where nobody can follow one.
const inWords = text => text.replace(/!?\[([^[\]]*)\]\([^()]*\)/g, '$1');
const textPoint = (type, { id, text, said = text }, { id: topic, title, revision }) => ({
  type, key: `${type}:${id}`, target: id, topic, topicTitle: title, revision, about: inWords(said) || 'Untitled', text,
});

/**
 * T-543-28: the images a question or an assumption is about, as the API names them: its own
 * and those of the elements it links to. What is known of a file comes from the same answer.
 */
const imagesFor = ({ images = [], moreImages = 0 }, topic) => ({
  images: images.map(image => ({ ...image, ...(image.topic === topic.id ? topic.images?.find(({ path }) => path === image.path) : null) })),
  moreImages,
});
/** Stands for what somebody has before them while they type: the words, and which images. */
const basisOf = (words, { images = [] }) => (images.length ? `${words}|${images.map(({ topic, path }) => `${topic}/${path}`).join('|')}` : words);
/** Has the text changed between two of them, or only the images? */
export const isNewText = (before, now) => before.split('|')[0] !== now.split('|')[0];

/** What waits on one topic, as the list or the page has it. */
export function pointsOf(topic) {
  return {
    deviations: (topic.deviations || []).map(deviation => deviationPoint(deviation, topic)),
    // What explains a question comes with it: the text belongs to the revision that is answered.
    // `answers` are those its text offers, none if it leaves a doubt (T-557); `lead` is the text
    // without them and without the recommendation.
    // `basis` stands for this text and its images. An assumption with another text is another
    // one, by its id, so only its images can change.
    questions: topic.openQuestions.map(question => ({
      ...textPoint('question', question, topic), details: question.details, recommended: question.recommended || null, answers: question.answers || [], lead: question.lead ?? question.details, cut: Boolean(question.cut), basis: question.checksum ? basisOf(question.checksum, question) : null,
      ...imagesFor(question, topic),
    })),
    assumptions: topic.assumptions.map(assumption => ({ ...textPoint('assumption', assumption, topic), said: assumption.said ?? assumption.text, basis: basisOf('same', assumption), ...imagesFor(assumption, topic) })),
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
 * nothing does. `approvals` are topics that wait for theirs (T-576), `left` is the number of answers that were typed and are not settled.
 */
export function waitingSentence({ needs, approvals = [], assumed, left = 0 }) {
  const deviations = needs.filter(({ type }) => type === 'deviation').length;
  return [
    [left, 'answer not settled', 'answers not settled'],
    [deviations, 'deviation from the design', 'deviations from the design'],
    [needs.length - deviations, 'question'],
    [approvals.length, 'topic to approve', 'topics to approve'],
    [assumed.length, 'assumption to confirm', 'assumptions to confirm'],
  ].filter(([number]) => number > 0).map(words => countOf(...words).replace(' ', '\u00a0')).join(', '); // a number stays with its word
}

const screenshotsOf = ({ deviation, accept }) => (accept ? deviation?.screenshots || [] : []).filter(({ of }) => of !== null);

/**
 * T-543-23: the images of the design a deviation is about, as they are while somebody has it
 * open. `first` has for each the screenshot that is chosen beforehand: the first the agent sent
 * for it, or null if that one cannot be taken. That is settled once: only what comes later is
 * added, and a screenshot that is known already is never chosen for another image by itself.
 * `images` are title and places of each, `known` and `offered` the screenshots there were and
 * those that could be taken.
 */
export function openedImages(point, { first = {}, images = {}, known = [], offered = [] } = {}) {
  const now = { first: { ...first }, images: { ...images }, known: [...known], offered: [...offered] };
  for (const { of, path, title, places, usable } of screenshotsOf(point)) {
    if (!Object.hasOwn(first, of) && !Object.hasOwn(now.first, of)) now.first[of] = usable && !known.includes(path) ? path : null;
    now.images[of] = { title, places: places || [title] };
    if (!known.includes(path)) now.known.push(path);
    if (usable && !offered.includes(path)) now.offered.push(path);
  }
  return now;
}

/**
 * The screenshots that take the place of images of the design when a deviation is accepted,
 * `[{ of, path, title, places, usable, moved }]`. `choice` is what somebody chose, by the image
 * of the design: a screenshot, or null to keep that image. For every other image it is `first`
 * of openedImages. It is chosen until somebody chooses otherwise, whatever happens to it:
 * `moved` says that the agent has assigned it to another image since, to `{ title }`. Then it is
 * not chosen beforehand for that one as well.
 */
export function chosenImages(point, choice = {}, opened = openedImages(point)) {
  if (!point.accept) return [];
  const shots = new Map((point.deviation.screenshots || []).map(shot => [shot.path, shot]));
  const own = new Set(Object.values(choice));
  const beforehand = Object.entries(opened.first).filter(([, path]) => !own.has(path));
  return Object.entries({ ...Object.fromEntries(beforehand), ...choice }).filter(([, path]) => shots.has(path)).map(([of, path]) => {
    const shot = shots.get(path);
    const stays = shot.of === of;
    const { title = null, places = [] } = opened.images[of] || {};
    return { of, path, title, places: stays ? places : [], usable: Boolean(stays && shot.usable), moved: stays ? null : { title: shot.of ? shot.title : null } };
  });
}

const PLACES_NAMED = 5;
const listed = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
const quoted = title => `“${title || 'Untitled'}”`;

/** Places by their titles, up to a number: those with the same title are different ones all the same. */
function placesNamed(titles, name = quoted) {
  const count = new Map();
  for (const title of titles) count.set(name(title), (count.get(name(title)) || 0) + 1);
  const first = [...count].slice(0, PLACES_NAMED);
  const more = titles.length - first.reduce((sum, [, number]) => sum + number, 0);
  const names = first.map(([one, number]) => (number > 1 ? `${one} (${number} places)` : one));
  return listed(more ? [...names, countOf(more, 'more place')] : names);
}

const withoutScreenshots = count => `Update design without ${count > 1 ? 'screenshots' : 'screenshot'}`;
const fileOf = path => path.split('/').pop();
const TEXT_SHOWN = 60;
const lineOf = text => Array.from(text.replace(/\s+/g, ' ').trim());
/** The first words of a text, or also those around `at`, if that is what tells it from another one. */
const inShort = (text, at = 0) => {
  const line = lineOf(text);
  if (line.length <= TEXT_SHOWN) return `“${line.join('')}”`;
  if (at < TEXT_SHOWN - 1) return `“${line.slice(0, TEXT_SHOWN - 1).join('').trimEnd()}…”`;
  const [start, end] = [at - 10, at + 30];
  return `“${line.slice(0, 20).join('').trimEnd()}… ${line.slice(start, end).join('').trim()}${line.length > end ? '…' : ''}”`;
};
/** How far a text says the same as the one of `others` that is most like it, without being the same. */
function sameUntil(text, others) {
  const line = lineOf(text);
  return Math.max(0, ...others.map(lineOf).filter(other => other.join('') !== line.join('')).map((other) => {
    const at = line.findIndex((letter, index) => letter !== other[index]);
    return at === -1 ? line.length : at;
  }));
}
/** The end of the name of a file says as much as its beginning, such as a number. */
const fileInShort = (path) => {
  const name = Array.from(fileOf(path));
  return name.length > TEXT_SHOWN ? `${name.slice(0, 25).join('')}…${name.slice(-30).join('')}` : name.join('');
};

/**
 * A request as somebody would call it: what they pressed, with what they chose or typed. `all`
 * are the requests that are named with it, which it must not be taken for.
 */
function answerNamed({ kind, text = '', images = [] }, { deviation }, opened, all) {
  const words = inShort(text, sameUntil(text, all.filter(other => other.kind === kind).map(other => other.text || '')));
  if (kind === 'answer') return words;
  if (kind === 'decide') return `“Decide differently” with ${words}`;
  if (kind === 'reopen') return `“Keep design” with the reason ${words}`;
  if (kind === 'rework') return `“Something is off”: ${words}`;
  if (kind === 'confirm') return '“Confirm”';
  if (images.length) {
    const known = [...deviation?.screenshots || [], ...all.flatMap(other => other.images || [])];
    const named = ({ of, path }) => {
      const title = opened.images[of]?.title;
      const oneOfSeveral = known.some(other => other.of === of && other.path !== path);
      return `${title ? inShort(title) : fileInShort(of)}${oneOfSeveral ? ` (${fileInShort(path)})` : ''}`;
    };
    return `“Update design” with the ${images.length > 1 ? 'screenshots' : 'screenshot'} for ${placesNamed(images, named)}`;
  }
  const count = deviation?.screenshots?.length;
  return `“${count ? withoutScreenshots(count) : 'Update design'}”`;
}

/**
 * The answers nobody knows the outcome of, by name, and whether what somebody has chosen,
 * opened or typed now is another one than the last of them: that one is sent again as it was.
 * `kind` is the answer whose field is open, `chosen` as chosenImages has it, `choice` what
 * somebody chose themselves: the agent can send another screenshot meanwhile as well.
 */
export function earlierAnswers(open, { kind = null, text = '', chosen = [], choice = {} }, point, opened = openedImages(point)) {
  const last = open.at(-1);
  if (!last) return { said: '', other: false, does: '' };
  const names = open.map(request => answerNamed(request, point, opened, open));
  const typed = text.trim();
  const pairs = images => JSON.stringify(images.map(({ of, path }) => [of, path]).sort());
  const other = (kind !== null && kind !== last.kind) || (typed !== '' && typed !== (last.text ?? ''))
    || (last.kind === 'accept' && pairs(chosen) !== pairs(last.images || []));
  const sent = last.images || [];
  const isSent = ({ of, path }) => sent.some(image => image.of === of && image.path === path);
  const choseSince = (kind !== null && kind !== last.kind) || (last.kind === 'accept'
    && (sent.some(({ of, path }) => choice[of] !== path) || chosen.some(image => choice[image.of] === image.path && !isSent(image))));
  const notSent = (typed && ', without what you typed here') || (choseSince ? ', without what you chose since' : ' as it was, whatever is chosen now');
  const which = names.length > 1 ? 'the last one' : 'that one';
  return {
    said: names.length > 1 ? `Your earlier answers were ${names.join(', then ')}.` : `Your earlier answer was ${names[0]}.`,
    other,
    does: other ? `The button sends ${which} again${notSent}.` : `Try again sends ${which} once more: nothing is entered twice.`,
  };
}

/**
 * What is said about the images when a deviation is accepted: `button` is what the button does,
 * `kept` which images of the design stay, `taken` which places get a new one. The last two are
 * empty if there is nothing to say.
 */
export function imagesSaid(point, choice, opened = openedImages(point)) {
  const chosen = chosenImages(point, choice, opened);
  // Also one nobody knows the place of: it is on screen, and is not taken.
  const shots = point.accept ? point.deviation?.screenshots?.length : 0;
  const button = shots && !chosen.length ? withoutScreenshots(shots) : 'Update design';
  const taking = chosen.filter(({ moved }) => !moved);
  const changed = taking.flatMap(({ places, title }) => (places.length ? places : [title]));
  // An image without a place in the topic is not there any more, so it does not stay either.
  const staying = Object.keys(opened.images).filter(of => !chosen.some(image => image.of === of)).flatMap(of => opened.images[of].places);
  const names = staying.length ? placesNamed(staying, title => `${changed.includes(title) ? 'another ' : ''}${quoted(title)}`) : '';
  const several = taking.length > 1;
  const gets = changed.length ? `${placesNamed(changed)} ${changed.length > 1 ? 'get' : 'gets'} the ${several ? 'screenshots' : 'screenshot'} as ${changed.length > 1 ? 'their' : 'its'} new ${several ? 'images' : 'image'}.` : '';
  return {
    button,
    kept: names && `${names[0].toUpperCase()}${names.slice(1)} ${staying.length > 1 ? 'keep their images' : 'keeps its image'}.`,
    gets,
    taken: gets && `${gets} Earlier versions keep the old ${several ? 'ones' : 'one'}.`,
  };
}

/**
 * Why a design cannot be updated with the chosen screenshots now, and what to do: `[sentence]`,
 * empty if it can. `state` of each is `ready`, `loading`, or what is wrong with it.
 */
export function imagesProblem(chosen) {
  const wrong = {
    failed: ['cannot be shown', 'cannot be shown'],
    replaced: ['was replaced since the agent sent it', 'were replaced since the agent sent them'],
    unusable: ['is there, but cannot be used for the design at the moment', 'are there, but cannot be used for the design at the moment'],
    'no-place': ['has no place in the design any more', 'have no place in the design any more'],
  };
  const said = Object.entries(wrong).flatMap(([state, [one, many]]) => {
    const names = chosen.filter(image => image.state === state).map(({ title, path }) => (title ? quoted(title) : fileOf(path)));
    return names.length ? [`${names.length > 1 ? 'The screenshots' : 'The screenshot'} of ${listed(names)} ${names.length > 1 ? many : one}.`] : [];
  });
  // Opened again, nothing says any more what the image it was chosen for is called.
  const moved = chosen.filter(({ state }) => state === 'moved').map(({ title, moved: to }) => `The screenshot chosen for ${title ? quoted(title) : 'another image'} ${to.title ? `belongs to ${quoted(to.title)} now` : 'does not belong to it any more'}.`);
  if (moved.length) moved.push(`Take ${moved.length > 1 ? 'their marks' : 'its mark'} away, then choose again.`);
  if (said.length) {
    const again = chosen.some(({ state }) => ['failed', 'replaced'].includes(state));
    const one = chosen.filter(({ state }) => Object.hasOwn(wrong, state)).length === 1;
    return [...said, `${again ? 'Try again at “Built”, or take' : 'Take'} ${one ? 'its mark away to update the design without it' : 'their marks away to update the design without them'}.`, ...moved];
  }
  if (moved.length) return moved;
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
