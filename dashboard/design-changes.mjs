/**
 * What changed between two versions of a design topic (T-543-3), as a pure
 * function: per section and per element, with the old and the new text.
 *
 * Headings are the only names a topic gives its parts, so a renamed heading
 * would look like one part removed and another one added. Parts that found no
 * partner by name are therefore compared by their text.
 *
 * Works in time linear to the texts, apart from that last comparison, which is
 * bounded.
 */

import { LIMITS as FORMAT_LIMITS } from './design-format.mjs'

const LIMITS = Object.freeze({
  pairs: 1000,    // compared by similarity, per kind of part
  words: 1000,    // of a part, for the same comparison
  similar: 0.5,   // shared words that make two parts the same one
})

const flat = text => text.replace(/\s+/g, ' ').trim()
const same = (a, b) => a === b || flat(a) === flat(b)
const nameOf = title => title.toLowerCase()

/** The parts of a parsed topic, in the order of the file. */
function partsOf(parsed) {
  const bySection = new Map([[null, []]])
  for (const section of parsed.sections) bySection.set(section.id, [])
  for (const { id, title, text, section, references = [] } of parsed.elements) {
    bySection.get(section).push({ kind: 'element', id, title, text, sectionId: section, words: [title, text], references })
  }
  const single = (kind, text) => (text ? [{ kind, id: null, title: null, text, sectionId: null }] : [])
  const parts = [
    ...single('title', parsed.title || ''),
    ...single('goal', parsed.goal),
    ...bySection.get(null),
    ...parsed.sections.flatMap(({ id, title, text }) => {
      const elements = bySection.get(id)
      // A section without a text of its own is known by its elements.
      return [{ kind: 'section', id, title, text, sectionId: null, words: [title, text, ...elements.map(e => e.title)] }, ...elements]
    }),
    ...single('outside', parsed.outside),
  ]
  const titles = new Map(parsed.sections.map(({ id, title }) => [id, title]))
  parts.forEach((part, index) => Object.assign(part, { index, partner: null, section: titles.get(part.sectionId) ?? null }))
  return parts
}

function join(before, after) {
  before.partner = after
  after.partner = before
}

const open = parts => parts.filter(part => !part.partner)

/** Pair the parts that agree in `key`, in the order of the file. */
function pairBy(before, after, key) {
  const waiting = new Map()
  for (const part of open(after)) {
    const name = key(part)
    if (name === null) continue
    if (waiting.has(name)) waiting.get(name).push(part)
    else waiting.set(name, [part])
  }
  for (const list of waiting.values()) list.reverse()
  for (const part of open(before)) {
    const other = waiting.get(key(part))?.pop()
    if (other) join(part, other)
  }
}

function wordCounts(part) {
  const counts = new Map()
  let total = 0
  for (const [word] of part.words.join(' ').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    counts.set(word, (counts.get(word) || 0) + 1)
    if (++total === LIMITS.words) break
  }
  return { counts, total }
}

/** Pair what is left by similarity, the best pairs first. */
function pairSimilar(before, after, group) {
  const [left, right] = [open(before), open(after)]
  if (!left.length || !right.length || left.length * right.length > LIMITS.pairs) return
  const counted = new Map([...left, ...right].map(part => [part, wordCounts(part)]))
  const pairs = []
  for (const a of left) {
    for (const b of right) {
      if (group(a) !== group(b)) continue
      const [x, y] = [counted.get(a), counted.get(b)]
      let shared = 0
      for (const [word, count] of x.counts) shared += Math.min(count, y.counts.get(word) || 0)
      const score = x.total + y.total ? (2 * shared) / (x.total + y.total) : 0
      if (score >= LIMITS.similar) pairs.push({ a, b, score })
    }
  }
  pairs.sort((p, q) => q.score - p.score)
  for (const { a, b } of pairs) if (!a.partner && !b.partner) join(a, b)
}

function pair(before, after) {
  const only = (parts, kind) => parts.filter(part => part.kind === kind)
  for (const kind of ['title', 'goal', 'outside']) pairBy(only(before, kind), only(after, kind), () => kind)

  const sections = [only(before, 'section'), only(after, 'section')]
  pairBy(...sections, part => nameOf(part.title))
  pairSimilar(...sections, () => null)

  // From here on a renamed section counts as the same one.
  const home = new Map(sections[0].filter(part => part.partner).map(part => [part.id, part.partner.id]))
  const elements = [only(before, 'element'), only(after, 'element')]
  const old = new Set(elements[0])
  const place = part => (old.has(part) && part.sectionId !== null ? home.get(part.sectionId) ?? `gone ${part.sectionId}` : part.sectionId)
  const key = (...values) => JSON.stringify(values)
  // Headings can repeat, so the ones whose text is unchanged come first.
  pairBy(...elements, part => key(place(part), nameOf(part.title), flat(part.text)))
  pairBy(...elements, part => key(place(part), nameOf(part.title)))
  pairBy(...elements, part => nameOf(part.title))
  pairBy(...elements, part => (part.text ? key(place(part), flat(part.text)) : null))
  pairSimilar(...elements, place)
  return place
}

/** Did parts that stayed in their section change places? */
function isReordered(after) {
  let last = -1
  for (const { partner, moved } of after) {
    if (!partner || moved) continue
    if (partner.index < last) return true
    last = partner.index
  }
  return false
}

/** The images a part refers to, `[{ name, path }]`. */
const imagesOf = part => (part?.references || []).filter(({ kind }) => kind === 'image').map(({ name, path }) => ({ name, path }))

/** `{ images: { before, after } }` if a part refers to other images than before, else nothing. */
function otherImages(was, now) {
  const [before, after] = [imagesOf(was), imagesOf(now)]
  const paths = images => JSON.stringify(images.map(({ path }) => path))
  return paths(before) === paths(after) ? {} : { images: { before, after } }
}

/** The change of two texts of which one could not be interpreted. */
export const whole = (before, after) => [{
  kind: 'topic', change: 'changed', id: null, title: null, section: null, before: before.content, after: after.content,
}]

/**
 * @param {{ content: string, parsed: object|null }} before
 * @param {{ content: string, parsed: object|null }} after parsed: the result of
 *   parseTopic, null if the text could not be interpreted
 * @param {{ images?: boolean }} [options] images: name the images of an element
 *   whose references to images are other ones, for a view that shows them
 * @returns {{ changes: object[], notices: string[] }} in the order of the new
 *   text; what was removed stands where it was
 */
export function diffTopics(before, after, { images = false } = {}) {
  if (same(before.content, after.content)) return { changes: [], notices: [] }
  // Elements beyond the limit of the format are not listed, so they would be missed.
  const tooMany = side => side.parsed?.elements.length >= FORMAT_LIMITS.elements
  if (tooMany(before) || tooMany(after)) {
    return { changes: whole(before, after), notices: ['A version has more elements than are interpreted, so the change is shown for the whole topic.'] }
  }
  if (!before.parsed || !after.parsed) return { changes: whole(before, after), notices: [] }

  const [old, now] = [partsOf(before.parsed), partsOf(after.parsed)]
  const place = pair(old, now)
  const found = []
  const add = (at, change, part, more) => found.push({
    at,
    entry: { kind: part.kind, change, id: part.id, title: part.title, section: part.section, ...more },
  })
  for (const part of now) {
    const was = part.partner
    if (!was) {
      add(part.index, 'added', part, { before: null, after: part.text, ...(images && otherImages(null, part)) })
      continue
    }
    part.moved = part.kind === 'element' && place(was) !== part.sectionId
    const renamed = was.title !== part.title
    if (!renamed && !part.moved && same(was.text, part.text)) continue
    add(part.index, 'changed', part, {
      before: was.text,
      after: part.text,
      ...(renamed && { renamedFrom: was.title }),
      ...(part.moved && { movedFrom: was.section }),
      ...(images && otherImages(was, part)),
    })
  }
  let at = -1
  for (const part of old) {
    if (part.partner) at = part.partner.index
    else add(at + 0.5, 'removed', part, { before: part.text, after: null, ...(images && otherImages(part, null)) })
  }
  const reordered = isReordered(now)
  if (!found.length) {
    return {
      changes: whole(before, after),
      notices: [reordered
        ? 'Only the order of sections or elements has changed, so the whole topic is shown.'
        : 'The difference is not in the text of a section or element, for example in how a heading is written, so the whole topic is shown.'],
    }
  }
  return {
    changes: found.sort((x, y) => x.at - y.at).map(({ entry }) => entry),
    notices: reordered ? ['The order of sections or elements has changed too.'] : [],
  }
}
