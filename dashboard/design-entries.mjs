/**
 * T-543-17: settling a point of a design topic, as pure functions: a decision is
 * entered in its text, and the question or assumption it settles is taken out.
 * Everything else stays as it is, character by character.
 *
 * What is entered comes from a person or from the report of an agent. It is meant
 * as text, whatever it looks like, so Markdown in it is escaped where it would act.
 * That alone is not trusted: `onlyThat` compares the parsed texts before and after,
 * and a text in which anything else is different is never written.
 */

import { fromMarkdown } from 'mdast-util-from-markdown'
import { slug } from './design-format.mjs'

const HEADING_MAX = 90
// A heading needs only the beginning of a text, and parsing a long one takes long.
const LOOKED_AT = 1000
const NAMES_TRIED = 50

const LINE_END = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
// What the parser or a UTF-8 file cannot keep as it is, and other control characters.
const NO_TEXT = /[\p{Cs}\0]/gu
const CONTROLS = /[\p{Cc}]/gu
const BIDI = /\p{Bidi_Control}/gu

// ---------------------------------------------------------------------------
// Text that stays text
// ---------------------------------------------------------------------------

/** One line in which nothing is Markdown, wherever it stands after other text. */
function plainInline(line) {
  return line
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
    .replace(/[`*[\]~]/g, '\\$&')
    // Between letters it is only a character, as in snake_case.
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/<(?=[a-z/!?])/gi, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&')
    // A web address takes everything up to the next space, a backslash too. One that
    // needs an escape is no link then, but it reads as it was typed.
    .replace(/(https?)(:\/\/\S{0,2000}\\)|(www)(\.\S{0,2000}\\)/gi, '$1$3\\$2$4')
}

/** The same for a line of its own, where more characters have a meaning. */
function plainLine(line) {
  const text = plainInline(line)
  return text
    .replace(/^(?:#{1,6}(?=\s|$)|>|[-+](?=\s|$)|=+$|-+$|[|:](?=[-|: ]*-)|-(?=[-|: ]*$))/, '\\$&')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
}

const clean = text => text.replace(NO_TEXT, '\uFFFD').replace(/\t/g, ' ').replace(CONTROLS, '').trim()

/** The lines of a text as typed; empty ones only between others, never two in a row. */
function linesOf(given) {
  const lines = given.split(LINE_END).map(clean)
  return lines.filter((line, i) => line || (i > 0 && lines[i - 1])).join('\n').trim().split('\n')
}

/** `given` as Markdown that shows it as it was typed, line by line. */
export function plainText(given, eol = '\n') {
  const lines = linesOf(given)
  // Without it the lines of a paragraph would run together. A web address would take
  // the backslash along, so two spaces do the same after one.
  const lineBreak = line => (/(?:https?:\/\/|www\.)\S*$/i.test(line) ? '  ' : '\\')
  return lines.map((line, i) => plainLine(line) + (line && lines[i + 1] ? lineBreak(line) : '')).join(eol)
}

/** Is there anything to read in it? */
export const saysSomething = given => typeof given === 'string' && /[\p{L}\p{N}\p{S}\p{P}]/u.test(clean(given.split(LINE_END).join(' ')))

/** The words of a Markdown text on one line. */
function words(markdown) {
  let out = ''
  const stack = [fromMarkdown(markdown)]
  while (stack.length) {
    const node = stack.pop()
    if (node.type === 'text' || node.type === 'inlineCode') out += node.value
    else if (node.type === 'break') out += ' '
    else if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
    }
    if (['paragraph', 'listItem', 'heading', 'code'].includes(node.type)) out += ' '
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** One line for a heading: the first sentence, or as many words as fit. */
function short(given, max = HEADING_MAX) {
  const flat = clean(given.slice(0, LOOKED_AT).replace(BIDI, '').replace(/\s+/g, ' '))
  const sentence = /^.{8,}?[.!?](?=\s)/u.exec(flat)?.[0] || flat
  const text = sentence.replace(/[.:;,\s]+$/, '') || flat
  const chars = Array.from(text)
  if (chars.length <= max) return text
  const cut = chars.slice(0, max - 1).join('')
  const at = cut.lastIndexOf(' ')
  return `${(at > max / 2 ? cut.slice(0, at) : cut).trimEnd()}…`
}

// "2026-03-10, planner: …", as the format has it. Other dates count too.
const SIGNED = /^\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{2,4})(?:,[^:\n]{1,60})?:\s*/

/** The content of a heading `### Like this ###` as it is written. */
function withoutMarks(line) {
  const text = line.replace(/^#{3}/, '').trim()
  let end = text.length
  while (text[end - 1] === '#') end -= 1
  return end === 0 || (end < text.length && ' \t'.includes(text[end - 1])) ? text.slice(0, end).trimEnd() : text
}

// ---------------------------------------------------------------------------
// The entries
// ---------------------------------------------------------------------------

const BY = 'user'

/**
 * What to enter: `{ name, bodies, taken, relations }`. `name` is the heading as
 * Markdown, `bodies` the text below it, the one to be preferred first, and `taken`
 * the id of the point that goes. `relations` is how many the entry has then, or a list of
 * the numbers it can have, depending on the body. Null if the text has no such point.
 *
 * @param {object} parsed result of parseTopic
 * @param {string} content the text it is from
 * @param {object} answer `{ kind, target, text, date, deviation }`; `deviation` is
 *   `{ task, title, version, element, note }`, `task` null if it has no id of its own
 */
export function entryFor(parsed, content, { kind, target, text, date, deviation }, eol = '\n') {
  const signed = `${date}, ${BY}.`
  const paragraphs = (...parts) => parts.filter(Boolean).join(eol + eol)
  if (kind === 'accept') {
    const { task, title, version, element, note } = deviation
    const part = element ? parsed.elements.find(({ id }) => id === element) : null
    const built = task || 'the task'
    const lost = element && !part ? ` It was about the part “${plainInline(short(element))}”, which this topic no longer has.` : ''
    return {
      name: plainInline(short(`Accepted as built${task ? ` in ${task}` : ''}: ${title}`, HEADING_MAX + 30)),
      bodies: [paragraphs(
        `${signed} What ${built} built counts, also where this topic says something else.${lost} The agent compared it with ${version ? `version ${version}` : 'this topic'} and ${note ? 'reported:' : `gave no details${task ? `; the comments of ${task} may have some` : ''}.`}`,
        note && plainText(note, eol),
        part && `- concerns: [${plainInline(clean(part.title.replace(BIDI, ''))) || 'part'}](#${part.id})`,
      )],
      taken: null,
      relations: part ? 1 : 0,
    }
  }
  if (!Object.hasOwn(parsed.places.points, target)) return null
  if (kind === 'answer') {
    const question = parsed.elements.find(({ id }) => id === target)
    if (question?.kind !== 'question') return null
    const [from, to] = parsed.places.points[target]
    // The heading stays as it is written, so its id and the links to it do too.
    const source = content.slice(from, to)
    const heading = /^[^\r\n]*/.exec(source)[0]
    const rest = source.slice(heading.length).replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/, '')
    return {
      name: withoutMarks(heading),
      bodies: [paragraphs(`${signed} ${plainText(text, eol)}`, rest)],
      taken: target,
      relations: question.relations.length,
      references: question.references.length,
    }
  }
  const assumption = parsed.assumptions.find(({ id }) => id === target)
  if (!assumption) return null
  // Its links to elements are no part of what it says (T-543-28).
  const links = assumption.relations.length
  const all = words((assumption.said ?? assumption.text).slice(0, LOOKED_AT))
  const said = all.replace(SIGNED, '') || all
  if (kind === 'confirm') {
    const plain = plainText(assumption.text, eol)
    return {
      name: plainInline(short(said)) || 'Confirmed',
      // Its own Markdown, if that means the same outside the list.
      bodies: [assumption.text, plain].map(body => paragraphs(`${signed} This was an assumption, now it is decided:`, body)),
      taken: target,
      relations: links ? [links, 0] : 0,
    }
  }
  return {
    name: said ? `Instead of “${plainInline(short(said))}”` : 'Decided otherwise',
    bodies: [`${signed} ${plainText(text, eol)}`],
    taken: target,
    relations: 0,
  }
}

// ---------------------------------------------------------------------------
// Another image in the place of one (T-543-23)
// ---------------------------------------------------------------------------

const baseName = path => path.split('/').pop()
// Everything a link destination could end at, or be read as something else.
const asDestination = path => path.split('/').map(part => encodeURIComponent(part).replace(/[()'*!~]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')

/**
 * The text in which the references for which `newPath` gives another path lead there. A
 * decision keeps its images: it says what was agreed when it was made.
 * The words of a link stay, unless they are the name of the old file.
 * @param {(path: string) => string|undefined} newPath by the path as it is written
 */
export function withImages(parsed, content, newPath) {
  let result = ''
  let done = 0
  for (const { path, name, title, from, to, words, inDecision } of [...parsed.places.files].sort((a, b) => a.from - b.from)) {
    const next = newPath(path)
    if (next === undefined || inDecision) continue
    const shown = name === baseName(path) ? plainInline(baseName(next)) : words
    const about = title === null ? '' : ` "${title.replace(/["\\&]/g, '\\$&')}"`
    result += `${content.slice(done, from)}[${shown}](${asDestination(next)}${about})`
    done = to
  }
  return result + content.slice(done)
}

/**
 * Is the only difference between the two texts that references lead where `newPath`
 * says? As strict as `onlyThat` below.
 */
export function onlyImages(before, after, newPath) {
  const nextOf = ({ kind, path }) => (kind === 'code' ? undefined : newPath(path))
  const moves = element => element.kind !== 'decision' && element.references.some(reference => nextOf(reference) !== undefined)
  // The words of such a link can be other ones. In the text it stands in an item that is
  // also given as data, so the rest of the text has to be the same.
  const beside = ({ text, listed }) => {
    let rest = ''
    let done = 0
    for (const [from, to] of listed) {
      rest += `${text.slice(done, from)}\0`
      done = to
    }
    return rest + text.slice(done)
  }
  const wordless = ({ references, ...element }) => withoutPlace({ ...element, text: beside(element), references: references.map(({ name: _name, ...reference }) => reference) })
  const moved = element => ({ ...element, references: element.references.map(reference => ({ ...reference, ...(nextOf(reference) === undefined ? {} : { path: nextOf(reference), kind: 'image' }) })) })
  if (before.elements.length !== after.elements.length || !before.elements.some(moves)) return false
  if (!before.elements.every((element, i) => (moves(element)
    ? wordless(moved(element)) === wordless(after.elements[i])
    : withoutPlace(element) === withoutPlace(after.elements[i])))) return false
  const rest = ({ title, goal, outside, headings, sections, assumptions }) => JSON.stringify([title, goal, outside, headings, sections, assumptions])
  const notices = ({ notices: { items } }) => items.map(({ message }) => message)
  return rest(before) === rest(after) && after.notices.dropped <= before.notices.dropped && contains(notices(before), notices(after))
}

// ---------------------------------------------------------------------------
// The text with it
// ---------------------------------------------------------------------------

const lineStart = (text, at) => Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1

/** Takes the lines of a point out, with the blank lines that would be left doubled. */
function without(content, [start, end]) {
  const from = lineStart(content, start)
  let to = end
  const lineEnd = /[ \t]*(?:\r\n|\n|\r|$)/y
  const skip = () => {
    lineEnd.lastIndex = to
    const found = lineEnd.exec(content)
    if (!found?.[0]) return false
    to = lineEnd.lastIndex
    return true
  }
  skip()
  const before = content.slice(Math.max(0, from - 500), from)
  if (!before.trim() || /(?:\r\n|\n|\r)[ \t]*(?:\r\n|\n|\r)$/.test(before)) while (skip());
  return { from, to }
}

/** Where a decision goes: `{ at, text }` for the entry `entry`. */
function placeFor(parsed, content, entry, eol) {
  const { spans } = parsed.places
  if (spans.Decisions) return { at: spans.Decisions.to, text: eol + eol + entry }
  const section = `## Decisions${eol}${eol}${entry}`
  const next = ['Assumptions', 'Open questions'].filter(name => spans[name]).map(name => spans[name].from)
  if (next.length) return { at: lineStart(content, Math.min(...next)), text: section + eol + eol }
  const gap = /(?:\r\n|\n|\r)$/.test(content) ? eol : eol + eol
  return { at: content.length, text: gap + section + eol }
}

/**
 * The texts to choose from, the best first: `{ content, id }`, `id` the one the
 * decision has to get. Whether one is right is for `onlyThat` to say.
 */
export function* textsWith(parsed, content, { name, bodies, taken }) {
  const eol = /\r\n|\n|\r/.exec(content)?.[0] || '\n'
  const cut = taken ? without(content, parsed.places.points[taken]) : null
  const used = new Set(parsed.headings.map(({ id }) => id))
  if (taken) used.delete(taken)
  const names = []
  for (let n = 0; n <= NAMES_TRIED && names.length < 2; n++) {
    const heading = n ? `${name} (${n})` : name
    const id = slug(words(`### ${heading}`))
    if (id && !used.has(id)) names.push({ heading, id })
  }
  if (!names.length) names.push({ heading: `Decision ${used.size + 1}`, id: `decision-${used.size + 1}` })
  for (const { heading, id } of names) {
    for (const body of bodies) {
      const { at, text } = placeFor(parsed, content, `### ${heading}${eol}${eol}${body}`, eol)
      const edits = [{ from: at, to: at, text }, ...(cut ? [{ ...cut, text: '' }] : [])].sort((a, b) => a.from - b.from || a.to - b.to)
      let result = ''
      let done = 0
      for (const { from, to, text: added } of edits) {
        result += content.slice(done, from) + added
        done = Math.max(done, to)
      }
      yield { content: result + content.slice(done), id }
    }
  }
}

/** Every item of `few` is in `many`, as often as it is in `few`. */
function contains(many, few) {
  const left = new Map()
  for (const item of many) left.set(item, (left.get(item) || 0) + 1)
  return few.every((item) => {
    left.set(item, (left.get(item) || 0) - 1)
    return left.get(item) >= 0
  })
}

const withoutPlace = ({ listed: _listed, ...element }) => JSON.stringify(element, (key, value) => (key === 'line' ? undefined : value))

/**
 * Is the only difference between the two texts that the decision `id` is there and
 * the point `taken` is not? No other part may be gone, changed or under another id,
 * and there may be no notice that was not there before.
 */
export function onlyThat(before, after, { id, taken, relations, references = 0 }) {
  const entry = after.elements.find(element => element.id === id)
  if (!entry || entry.kind !== 'decision') return false
  if (![relations].flat().includes(entry.relations.length) || entry.references.length !== references) return false
  if (before.title !== after.title || before.goal !== after.goal || before.outside !== after.outside) return false

  const others = (parsed, gone) => parsed.elements.filter(element => element.id !== gone).map(withoutPlace)
  const [was, is] = [others(before, taken), others(after, id)]
  if (was.length !== is.length || was.some((element, i) => element !== is[i])) return false

  const assumptions = before.assumptions.filter(item => item.id !== taken).map(({ text }) => text)
  if (JSON.stringify(assumptions) !== JSON.stringify(after.assumptions.map(({ text }) => text))) return false

  const sections = parsed => parsed.sections.filter(({ title }) => title !== 'Assumptions').map(section => [section.id, section.title, section.text])
  const known = new Set(before.sections.map(({ title }) => title))
  const kept = sections(after).filter(([, title, text]) => known.has(title) || title !== 'Decisions' || text)
  if (JSON.stringify(sections(before)) !== JSON.stringify(kept)) return false

  const ids = parsed => parsed.headings.map(heading => heading.id)
  if (!contains(ids(after), ids(before).filter(other => other !== taken))) return false
  const notices = ({ notices: { items } }) => items.map(({ message }) => message)
  return after.notices.dropped <= before.notices.dropped && contains(notices(before), notices(after))
}
