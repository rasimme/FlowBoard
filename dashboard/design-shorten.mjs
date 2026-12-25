/**
 * A design topic, and what changed in it, short enough to be handed to an agent
 * (T-543-5), as pure functions. A topic within the limit stays as it is.
 *
 * A longer one keeps what decides whether a result is right: goal, the element
 * the task refers to, Behavior, Limits and Decisions share the room, the rest
 * follows in the order of the file as far as there is room left. Wherever
 * something is missing, a note says so and names the address of the whole text.
 * Those notes count too, so a result is never longer than the limit.
 *
 * Works in time linear to the text.
 */

import { LIMITS as FORMAT_LIMITS, quote } from './design-format.mjs'
import { closeOpenFence, cutAt } from './task-assignment.js'

export const MAX_CHARS = 16000

const FIRST = ['Behavior', 'Limits', 'Decisions'] // after the goal and the element
const REST = 2 + FIRST.length
const MIN_PART = 300    // a shorter piece of a text says nothing
const MAX_NAMES = 200   // characters of names in one note
const MAX_TITLE = 200

/** A title for a field of its own: on one line and not endless. */
export function shortTitle(title) {
  return title.length > MAX_TITLE ? `${cutAt(title, MAX_TITLE - 1)}…` : title
}

/** At most `room` characters of a text, with a code block closed that is cut. */
function cut(text, room) {
  const closed = closeOpenFence(cutAt(text, room - 1))
  // The marker that closes a block is as long as the one that opened it.
  return closed.length <= room ? closed : closeOpenFence(cutAt(text, Math.floor(room / 2) - 1))
}

/** The parts of a topic in the order of the file, each with its importance. */
function partsOf(parsed, element) {
  const parts = []
  const add = part => parts.push(part) - 1
  const addElement = (item, head, group) => add({
    head, group: item.id === element ? 1 : group, name: item.title, text: `### ${item.title}${item.text ? `\n\n${item.text}` : ''}`,
  })
  const elements = new Map()
  for (const item of parsed.elements) {
    if (elements.has(item.section)) elements.get(item.section).push(item)
    else elements.set(item.section, [item])
  }

  if (parsed.outside) add({ group: REST, name: 'text outside the sections', text: parsed.outside })
  const start = [parsed.title && `# ${parsed.title}`, parsed.goal].filter(Boolean).join('\n\n')
  if (start) add({ group: 0, name: 'the goal', text: start })
  for (const item of elements.get(null) || []) addElement(item, undefined, REST)
  for (const section of parsed.sections) {
    const first = section.known ? FIRST.indexOf(section.title) : -1
    const group = first < 0 ? REST : 2 + first
    const head = add({ group: null, name: section.title, text: `## ${section.title}` })
    if (section.text) add({ head, group, name: section.title, text: section.text })
    for (const item of elements.get(section.id) || []) addElement(item, head, group)
  }
  // Elements beyond the limit of the format are in the text only.
  if (parsed.elements.length >= FORMAT_LIMITS.elements) add({ group: null, name: 'more elements', text: null })
  return parts
}

/**
 * @param {{ content: string, parsed: object|null }} topic parsed: the result of
 *   parseTopic, null if the text could not be interpreted
 * @param {object} options
 * @param {string} [options.element] id of the element that matters most
 * @param {string} options.url address of the whole text
 * @param {number} [options.maxChars]
 * @returns {{ content: string, truncated: boolean }}
 */
export function shortenTopic({ content, parsed }, { element, url, maxChars = MAX_CHARS }) {
  if (content.length <= maxChars) return { content, truncated: false }
  const address = `Full text: GET ${url} (JSON field "content")`
  const cutNote = `[FlowBoard: shortened here. ${address}]`
  const parts = parsed ? partsOf(parsed, element) : []
  if (!parts.length) {
    return { content: `${cut(content, maxChars - cutNote.length - 2)}\n\n${cutNote}`, truncated: true }
  }
  const shown = new Array(parts.length).fill(null)

  function gapNote(from, to) {
    const names = []
    let chars = 0
    let more = 0
    for (let i = from; i < to; i++) {
      const { head, name } = parts[i]
      if (head >= from) continue // its section is named
      const quoted = more ? '' : quote(name)
      if (more || chars + quoted.length > MAX_NAMES) { more += 1; continue }
      names.push(quoted)
      chars += quoted.length + 2
    }
    return `[FlowBoard: left out here: ${names.join(', ')}${more ? ` and ${more} more` : ''}. ${address}]`
  }
  // What a note takes at most, with the blank line around it.
  const NOTE = address.length + MAX_NAMES + 60

  // Everything is left out at first, in one gap. A part that is added closes a
  // gap, makes it smaller or splits it.
  let used = NOTE
  const missing = i => i >= 0 && i < parts.length && shown[i] === null
  const price = (i, length) => length + 2 + NOTE * (Number(missing(i - 1)) + Number(missing(i + 1)) - 1)
  const show = (i, text) => { used += price(i, text.length); shown[i] = text }

  /** Show a part with its heading, if there is `room`; cut it if that is allowed. */
  function keep(i, room, mayCut) {
    const { head, text } = parts[i]
    const before = used
    const withHead = head !== undefined && missing(head)
    if (withHead) show(head, parts[head].text)
    const left = room - (used - before)
    if (price(i, text.length) <= left) show(i, text)
    else {
      const space = left - price(i, cutNote.length + 2)
      if (mayCut && space >= Math.min(MIN_PART, text.length)) show(i, `${cut(text, space)}\n\n${cutNote}`)
      else if (withHead) {
        shown[head] = null
        used = before
      }
    }
    return used - before
  }

  // The important groups share the room, the smallest first, so that a long one
  // gets what the others do not need.
  const groups = Array.from({ length: REST }, () => ({ parts: [], size: 0 }))
  const rest = []
  parts.forEach(({ group, text }, i) => {
    if (group === null) return
    if (group === REST) { rest.push(i); return }
    groups[group].parts.push(i)
    groups[group].size += text.length
  })
  const waiting = groups.filter(group => group.parts.length).sort((a, b) => a.size - b.size)
  waiting.forEach((group, n) => {
    let room = Math.floor((maxChars - used) / (waiting.length - n))
    for (const i of group.parts) room -= keep(i, room, true)
  })
  for (const i of rest) keep(i, maxChars - used, false)

  const out = []
  for (let i = 0; i < parts.length; i++) {
    if (shown[i] !== null) { out.push(shown[i]); continue }
    const from = i
    while (missing(i + 1)) i += 1
    out.push(gapNote(from, i + 1))
  }
  return { content: out.join('\n\n'), truncated: true }
}

const TEXTS = ['before', 'after']
const TITLES = ['id', 'title', 'section', 'renamedFrom', 'movedFrom']
const ENTRY = 120 // characters for the names of the fields

/**
 * The entries of diffTopics within the limit: the long texts are cut to the same
 * length, and if that is not enough, the entries that matter least are left out.
 *
 * @param {object[]} entries
 * @param {{ element?: string, url: string, maxChars?: number }} options
 * @returns {{ entries: object[], omitted: number, truncated: boolean }}
 */
export function shortenChanges(entries, { element, url, maxChars = MAX_CHARS }) {
  const note = `\n\n[FlowBoard: shortened here. Full text: GET ${url}]`
  const named = entries.map(entry => {
    const copy = { ...entry }
    for (const field of TITLES) if (typeof copy[field] === 'string') copy[field] = shortTitle(copy[field])
    return copy
  })
  const fixed = entry => TITLES.reduce((sum, field) => sum + (entry[field]?.length || 0), ENTRY)
  const textCost = (text, cap) => (!text ? 0 : text.length <= cap ? text.length : cap + note.length)
  const cost = (entry, cap) => fixed(entry) + TEXTS.reduce((sum, field) => sum + textCost(entry[field], cap), 0)
  const total = cap => named.reduce((sum, entry) => sum + cost(entry, cap), 0)
  if (total(Infinity) <= maxChars) return { entries: named, omitted: 0, truncated: false }

  // The longest cut at which everything fits, but no snippets.
  let [cap, high] = [MIN_PART, maxChars]
  while (high - cap > 50) {
    const middle = (cap + high) >> 1
    if (total(middle) <= maxChars) cap = middle
    else high = middle
  }
  const rank = ({ kind, id, title, section }) => {
    if (kind === 'title' || kind === 'goal' || kind === 'topic') return 0
    if (kind === 'element' && id === element) return 1
    return FIRST.includes(kind === 'section' ? title : section) ? 2 : 3
  }
  const chosen = new Set()
  let used = 0
  for (const wanted of [0, 1, 2, 3]) {
    entries.forEach((entry, i) => {
      if (rank(entry) !== wanted || used + cost(named[i], cap) > maxChars) return
      used += cost(named[i], cap)
      chosen.add(i)
    })
  }
  const kept = named.filter((_, i) => chosen.has(i))
  for (const entry of kept) {
    for (const field of TEXTS) if (entry[field]?.length > cap) entry[field] = `${cut(entry[field], cap)}${note}`
  }
  return { entries: kept, omitted: named.length - kept.length, truncated: true }
}
