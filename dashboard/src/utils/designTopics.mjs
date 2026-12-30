// T-543-10: what the design area shows of a topic, from the data of the design
// API. The text of a topic is never interpreted here again: ids and link
// targets follow the functions the server reads topics with.
import { decodePercent, normalizeTopicId, slug } from '../../design-format.mjs';

export { slug };

/** The order of the page. It is not the usual order in the file. */
export const SECTION_ORDER = ['Why', 'Screens', 'Behavior', 'Parts', 'What goes away', 'Limits', 'Decisions', 'Assumptions', 'Open questions'];

/** Longer texts are shown as they are: rendering them could stall the page. */
export const MAX_RENDERED = 100 * 1000;

// In the order in which they need somebody (T-576).
const STATES = {
  checked: 'Checked, waiting for you',
  changed: 'Changed since last check',
  built: 'Built, not checked',
  building: 'Building',
  draft: 'No tasks linked', // not "draft": it may have been built long ago
  done: 'Done',
};
const STATE_ORDER = Object.keys(STATES);

/** Was an approval the last thing somebody said about the text of a topic, and not a comparison? */
export const isApprovalLast = ({ approval, lastCheck } = {}) => Boolean(approval) && !(lastCheck?.result !== 'unchecked' && lastCheck?.version > approval.version);

/** `topic` is there to tell what a change came after. */
export function stateLabel(state, topic) {
  if (state === 'changed' && isApprovalLast(topic)) return 'Changed since approval';
  return STATES[state] || 'State not known';
}

/** The state on the page of a topic, where there is room for the versions. */
export function stateSentence(topic) {
  const { state, lastCheck, approval, version } = topic;
  if (state === 'changed' && version) {
    if (isApprovalLast(topic)) return `Version ${approval.version} approved, version ${version} open`;
    if (lastCheck?.version) return `Version ${lastCheck.version} checked, version ${version} open`;
  }
  return stateLabel(state, topic);
}

/** What needs attention first; otherwise by number, as the API lists them. */
export function sortTopics(topics) {
  const rank = ({ state }) => (STATE_ORDER.includes(state) ? STATE_ORDER.indexOf(state) : STATE_ORDER.length);
  return [...topics].sort((a, b) => rank(a) - rank(b));
}

export const countOf = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

export function dateOf(value) {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "Line 12: Something." → `{ line: 12, message: 'Something.' }` */
export function readNotice(warning) {
  const match = /^Line (\d+): ([\s\S]*)$/.exec(warning);
  return match ? { line: Number(match[1]), message: match[2] } : { line: null, message: warning };
}

/** A text without the items the API gives as data as well. */
export function withoutListed(text, listed = []) {
  let rest = '';
  let at = 0;
  for (const [from, to] of listed) {
    rest += text.slice(at, from);
    at = to;
  }
  return (rest + text.slice(at)).replace(/^\s*\n/, '').trimEnd();
}

/**
 * The sections in the order of the page: the known ones, then the others as in
 * the file, then elements that are in no section. Empty ones are left out.
 */
export function pageSections({ sections = [], elements = [], assumptions = [] }) {
  const inSection = new Map();
  for (const element of elements) {
    if (!inSection.has(element.section)) inSection.set(element.section, []);
    inSection.get(element.section).push(element);
  }
  const place = ({ title }) => (SECTION_ORDER.includes(title) ? SECTION_ORDER.indexOf(title) : SECTION_ORDER.length);
  const page = [...sections].sort((a, b) => place(a) - place(b)).map(section => ({
    id: section.id,
    title: section.title,
    text: withoutListed(section.text, section.listed),
    elements: inSection.get(section.id) || [],
    assumptions: section.title === 'Assumptions' ? assumptions : [],
  }));
  page.push({ id: null, title: 'In no section', text: '', elements: inSection.get(null) || [], assumptions: [] });
  return page.filter(section => section.text || section.elements.length || section.assumptions.length);
}

// What belongs in a section, for the page only: nothing of it is ever in a file.
const EXPLANATIONS = {
  Why: 'Why this is needed, and what goes wrong without it.',
  Screens: 'What it looks like, with an image for each screen.',
  Behavior: 'What it does, one statement per line.',
  Parts: 'What it consists of, and how the parts belong together.',
  'What goes away': 'What exists today and is no longer needed then.',
  Limits: 'What it does not do, and what must not happen.',
  Decisions: 'What people decided, with the date and the reason.',
  Assumptions: 'What agents assumed to keep going, until somebody decides it.',
  'Open questions': 'What only a person can answer.',
};

/**
 * T-543-14: the sections of a page, and for a topic without tasks an `explanation` in the place
 * of each one that is not written yet. An earlier text or one FlowBoard could not
 * read has none, and neither has a topic that tasks refer to.
 */
export function withExplanations(sections, { state, file, interpreted, currentVersion }) {
  if (state !== 'draft' || !file || !interpreted || currentVersion !== undefined) return sections;
  const written = title => sections.find(section => section.title === title);
  return [
    ...SECTION_ORDER.map(title => written(title) || { title, explanation: EXPLANATIONS[title] }),
    ...sections.filter(({ title }) => !SECTION_ORDER.includes(title)),
  ];
}

/**
 * Where a link in the text of the topic `topicId` leads:
 * `web`, `element` (`topic`, `element` or null for the whole topic), `file`
 * (`path` relative to design/, or as written if it leads out of the project) or `none`.
 */
export function readLink(href, topicId) {
  if (!href) return { type: 'none' };
  if (/^(?:https?:|mailto:|\/\/)/i.test(href)) return { type: 'web' };
  if (href.startsWith('#')) return { type: 'element', topic: topicId, element: slug(decodePercent(href.slice(1))) };
  const topic = /^(D-[0-9]+)(?:#([\s\S]*))?$/.exec(href);
  if (topic) return { type: 'element', topic: normalizeTopicId(topic[1]), element: topic[2] ? slug(decodePercent(topic[2])) : null };
  if (/^[a-z][a-z0-9+.-]+:/i.test(href)) return { type: 'none' };
  const written = decodePercent(href.split('#')[0]);
  const { path, outside } = projectPath(written);
  if (outside) return written ? { type: 'file', path: written } : { type: 'none' };
  if (path === 'design') return { type: 'none' };
  return { type: 'file', path: path.startsWith('design/') ? path.slice('design/'.length) : `../${path}` };
}

/** `D-001#member` or `#loan`, as the API gives the target of a relation. */
export const readTarget = (target, topicId) => (target ? readLink(target, topicId) : { type: 'none' });

/**
 * What a click on a referenced file (relative to design/) can do. The file view reads
 * Markdown that lies directly in design/, context/ or specs/ (see file-visibility.js);
 * everything else is opened in another program, so its path is copied.
 */
export function fileAction(path, images = []) {
  if (images.some(image => image.path === path)) return 'show';
  return /^(?:context|design|specs)\/[^/\\]+\.md$/i.test(projectPath(path).path) ? 'open' : 'copy';
}

/**
 * A reference path (relative to design/) as a path in the project. One that
 * leads out of the project stays as it is written and is `outside`.
 */
export function projectPath(reference) {
  const parts = ['design'];
  for (const part of reference.split('/')) {
    if (part === '..') {
      if (!parts.length) return { path: reference, outside: true };
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return reference.startsWith('/') || !parts.length ? { path: reference, outside: true } : { path: parts.join('/'), outside: false };
}

/**
 * A path as it is shown and copied: nothing in it can act as a key in a
 * terminal or change the order in which it is read.
 */
export const copyablePath = path => path.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, '');

/** Images the server has not finished looking at; a later answer knows more. */
export const isPending = image => image.size === null && image.replaced === null;
