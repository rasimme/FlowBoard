/**
 * Design topics (T-543-2): the format of docs/reference/design-topics.md as
 * pure functions. No file access and no Node APIs, so the server, the version
 * store and the UI can share one reading of a topic.
 *
 *   parseTopic(text)          what one text says on its own
 *   resolveTopic(parsed, …)   links and references checked against the project
 *
 * Topic text is untrusted and may be built to be expensive: CommonMark parsing
 * is quadratic for some inputs, so a server runs parseTopic in a process of its
 * own (design-reader.js). Everything here walks the tree without recursion.
 */

import { fromMarkdown } from 'mdast-util-from-markdown'

export const TOPIC_FILE_PATTERN = /^D-([0-9]+)-(.+)\.md$/

export const LIMITS = Object.freeze({
  elements: 5000,
  entries: 10000,
  warnings: 100,
  definitions: 64 * 1024, // characters of link definitions repeated in texts
  question: 4000, // characters of the text below one question, where the questions are listed
  questions: 64 * 1024, // and below all questions of a topic
  images: 12, // that are named for one question or assumption
  imageNames: 16 * 1024, // characters of paths and titles for all of them in a topic
  imagePath: 1024, // of one of them: a longer one is only counted
  answerName: 40, // characters of the name of an answer: it has to fit on a button
})

const SECTIONS = ['Why', 'Behavior', 'Limits', 'What goes away', 'Screens', 'Parts', 'Decisions', 'Assumptions', 'Open questions']
const KINDS = { Screens: 'screen', Parts: 'part', Decisions: 'decision', 'Open questions': 'question' }
const SECTION_BY_NAME = new Map(SECTIONS.map(name => [name.toLowerCase(), name]))

const WEB_ADDRESS = /^(?:\/\/|[a-z][a-z0-9+.-]+:)/i
const TOPIC_TARGET = /^D-([0-9]+)(?:#([\s\S]*))?$/
const IMAGE_PATH = /\.(?:png|jpe?g|webp)$/i
const LINKS = new Set(['link', 'linkReference', 'image', 'imageReference'])

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

/** The id of a topic number as written: leading zeros do not count. */
export function topicId(digits) {
  return `D-${digits.replace(/^0+(?=.)/, '').padStart(3, '0')}`
}

/** `D-2` → `D-002`; anything that is not a topic id → null. */
export function normalizeTopicId(value) {
  const match = /^D-([0-9]+)$/.exec(String(value))
  return match ? topicId(match[1]) : null
}

/** What a file name in design/ says, or null when it is no topic. */
export function readTopicFileName(fileName) {
  const match = TOPIC_FILE_PATTERN.exec(fileName)
  if (!match) return null
  const id = topicId(match[1])
  return { id, name: match[2], spelled: id === `D-${match[1]}` }
}

/** Steps 2 to 4 of the id rule: the same for headings and link targets. */
export function slug(text) {
  return text.toLowerCase()
    .replace(/\p{Variation_Selector}|[^\p{L}\p{M}\p{N}_\-\p{White_Space}]/gu, '')
    .replace(/\p{White_Space}/gu, '-')
    .normalize('NFC')
}

/** Decode `%` sequences once; one that is not valid stays as it is. */
export function decodePercent(text) {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, run => {
    const bytes = run.match(/%../g)
    let out = ''
    for (let i = 0; i < bytes.length;) {
      const lead = parseInt(bytes[i].slice(1), 16)
      const length = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2
      try {
        out += decodeURIComponent(bytes.slice(i, i + length).join(''))
        i += length
      } catch {
        out += bytes[i]
        i += 1
      }
    }
    return out
  })
}

// FNV-1a over UTF-16 units, two seeds: short, stable, and available everywhere.
function checksum(text) {
  let a = 0x811c9dc5, b = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    a = Math.imul(a ^ unit, 0x01000193)
    b = Math.imul(b ^ unit, 0x85ebca6b)
  }
  const hex = value => (value >>> 0).toString(16).padStart(8, '0')
  return `${hex(a)}${hex(b)}`.slice(0, 12)
}

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

/** A piece of topic text, made safe and short enough to quote in a notice. */
export function quote(text) {
  const flat = String(text).replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\s]+/gu, ' ').trim()
  const chars = Array.from(flat.slice(0, 130))
  return `"${chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : flat}"`
}

/** Collects notices; only a bounded number is kept, the rest is counted. */
export function noticeList() {
  const items = []
  let dropped = 0
  return {
    add(line, message) {
      // Twice the shown number, so that sorting by line later still has a choice.
      if (items.length < LIMITS.warnings * 2) items.push({ line, message })
      else dropped += 1
    },
    merge(other) {
      for (const item of other.items) this.add(item.line, item.message)
      dropped += other.dropped
    },
    export: () => ({ items, dropped }),
    /** File notices (no line) first, then in the order of the file. */
    strings() {
      const sorted = [...items].sort((x, y) => (x.line || 0) - (y.line || 0))
      const shown = sorted.slice(0, LIMITS.warnings).map(({ line, message }) => (line ? `Line ${line}: ${message}` : message))
      const hidden = dropped + sorted.length - shown.length
      if (hidden > 0) shown.push(`${hidden} more notices are not listed.`)
      return shown
    },
  }
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

/** Visible text: formatting is dropped, images count as nothing, HTML too unless asked for. */
function visibleText(node, withHtml = false) {
  let out = ''
  const stack = [node]
  while (stack.length) {
    const current = stack.pop()
    if (current.type === 'text' || current.type === 'inlineCode' || (withHtml && current.type === 'html')) out += current.value
    else if (current.type === 'break') out += ' '
    else if (current.children) for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i])
  }
  return out.replace(/\r\n?/g, '\n')
}

const oneLine = text => text.replace(/\s+/g, ' ').trim()

/** Every node below `root` (included), parents before children, in file order. */
function flatten(root) {
  const nodes = [{ node: root, parent: -1 }]
  const stack = [0]
  while (stack.length) {
    const index = stack.pop()
    const { children } = nodes[index].node
    if (!children) continue
    const first = nodes.length
    for (const child of children) nodes.push({ node: child, parent: index })
    for (let i = nodes.length - 1; i >= first; i--) stack.push(i)
  }
  return nodes
}

const startOf = node => node.position.start.offset
const endOf = node => node.position.end.offset
const lineOf = node => node.position.start.line

const BLANK_LINES = /^(?:[ \t]*(?:\r\n|\n|\r))+/
const stripBlankLines = text => text.replace(BLANK_LINES, '').trimEnd() // a pattern for the end takes quadratic time

/** A text without some places in it, given in their order. */
function without(text, places = []) {
  let rest = ''
  let at = 0
  for (const [from, to] of places) {
    rest += text.slice(at, from)
    at = to
  }
  return rest + text.slice(at)
}

/** Up to `most` characters, to the end of a word if there is one near, and never half a character. */
function shortened(text, most) {
  if (text.length <= most) return text
  let end = most
  for (let at = most; at > Math.max(0, most - 100); at--) {
    if (/\s/.test(text[at])) return text.slice(0, at).trimEnd()
  }
  if (/[\uD800-\uDBFF]/.test(text[end - 1] || '')) end -= 1
  return text.slice(0, end).trimEnd()
}

/** What a paragraph says after "Recommended:", null if it does not begin like that. */
const recommendedBy = node => (node?.type === 'paragraph' ? /^\s*Recommended:([\s\S]*)/i.exec(visibleText(node, true))?.[1] ?? null : null)

/**
 * What the paragraphs or list items of one block below a question recommend.
 * An item that is a relation is no part of the text, so it recommends nothing.
 */
const recommendationsIn = (block, relations) => (block.type === 'list' ? block.children.filter(item => !relations.has(item)).map(item => item.children[0]) : [block])
  .map(node => oneLine(recommendedBy(node) ?? '')).filter(Boolean)

/** `{ name, text }` of a list item that reads "Name: what follows" and nothing else, or null. */
function answerIn(item) {
  if (item.children.length !== 1 || item.children[0].type !== 'paragraph') return null
  // The colon has to be in the text itself, before any link, image, code with a colon or HTML.
  let name = ''
  const stack = [item.children[0]]
  while (stack.length) {
    const node = stack.pop()
    if (LINKS.has(node.type) || node.type === 'html' || node.type === 'break') return null
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
      continue
    }
    const at = node.value.indexOf(':')
    name += at === -1 ? node.value : node.value.slice(0, at)
    if (at === -1) continue
    if (node.type !== 'text') return null
    break
  }
  const said = visibleText(item.children[0], true)
  const rest = said.slice(name.replace(/\r\n?/g, '\n').length)
  const [short, text] = [oneLine(name), oneLine(rest.slice(1))]
  if (!/^:\s/.test(rest) || !text || !/[\p{L}\p{N}]/u.test(short) || /[\p{Cc}\p{Bidi_Control}]/u.test(short)) return null
  return Array.from(short).length <= LIMITS.answerName ? { name: short, text } : null
}

/** What two names of answers are compared by. */
const answerKey = name => name.normalize('NFC').toLowerCase().replace(/[\s.]+$/, '')

/**
 * T-557: the answers a question offers, `[{ name, text, recommended }]`, or null. Only if its
 * text leaves no doubt: one list with two or three items "Name: what follows". `isAside` says
 * which items do not count, `isUnclear` which ones might be meant as something else.
 */
function answersIn(blocks, recommendations, { isAside, isUnclear }) {
  const lists = []
  for (const block of blocks) {
    if (block.type === 'list') {
      const items = block.children.filter(item => recommendedBy(item.children[0]) === null && !isAside(item))
      if (items.length) lists.push(items)
    } else if (flatten(block).some(({ node }) => node.type === 'list')) return null
  }
  if (lists.length !== 1 || lists[0].length < 2 || lists[0].length > 3 || lists[0].some(isUnclear)) return null
  const answers = lists[0].map(answerIn)
  if (answers.includes(null)) return null
  const keys = answers.map(({ name }) => answerKey(name))
  if (new Set(keys).size < keys.length) return null
  // Two that recommend different things recommend none.
  const [wanted, ...others] = new Set(recommendations.map(answerKey))
  return answers.map((answer, i) => ({ ...answer, recommended: !others.length && keys[i] === wanted }))
}

/** A YAML header is skipped: `---`, lines that are neither blank nor `#…`, `---`. */
function yamlHeader(text) {
  const lines = /([^\r\n]*)(\r\n|\n|\r|$)/y
  let count = 0
  for (let match = lines.exec(text); match && match[0]; match = lines.exec(text)) {
    const line = match[1]
    count += 1
    const fence = /^---[ \t]*$/.test(line)
    if (count === 1) {
      if (!fence) return null
    } else if (fence) return { length: lines.lastIndex, lines: count }
    else if (line.trim() === '' || line.startsWith('#')) return null
  }
  return null
}

// ---------------------------------------------------------------------------
// Reading one text
// ---------------------------------------------------------------------------

/**
 * What one topic text says on its own. Link targets are not checked yet; see
 * resolveTopic. The result is plain data (it crosses a process boundary).
 */
export function parseTopic(text) {
  const notices = noticeList()
  // The parser skips a byte order mark at the start of its input without
  // counting it, which would shift every position by one.
  const unmarked = string => string.replace(/^\uFEFF+/, '')
  const whole = unmarked(text)
  const header = yamlHeader(whole)
  const body = header ? unmarked(whole.slice(header.length)) : whole
  const lineOffset = header ? header.lines : 0
  const note = (node, message) => notices.add(node ? lineOf(node) + lineOffset : 1, message)
  if (header) notices.add(1, 'The YAML header is kept in the file but not interpreted.')

  const tree = fromMarkdown(body)
  const blocks = tree.children

  // Link definitions, anywhere in the file; the first one of a name counts.
  const all = flatten(tree)
  const definitions = new Map()
  for (const { node } of all) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
  }
  const urlOf = node => (node.type === 'linkReference' || node.type === 'imageReference' ? definitions.get(node.identifier) ?? '' : node.url)

  // The block (child of the root) every node belongs to.
  const blockOf = new Array(all.length).fill(-1)
  let block = 0
  for (let i = 1; i < all.length; i++) blockOf[i] = all[i].parent === 0 ? block++ : blockOf[all[i].parent]

  // A text cut out of the file takes the link definitions it uses along.
  const uses = blocks.map(() => [])
  const definedIn = new Map()
  all.forEach(({ node }, i) => {
    if (node.type === 'linkReference' || node.type === 'imageReference') uses[blockOf[i]].push(node.identifier)
    else if (node.type === 'definition' && !definedIn.has(node.identifier)) definedIn.set(node.identifier, { block: blockOf[i], node })
  })
  let room = LIMITS.definitions
  const withDefinitions = (string, within) => {
    const inside = new Set(within)
    const missing = new Set()
    for (const index of within) {
      for (const identifier of uses[index]) {
        const found = definedIn.get(identifier)
        if (found && !inside.has(found.block)) missing.add(found.node)
      }
    }
    const added = []
    for (const node of missing) {
      const source = body.slice(startOf(node), endOf(node))
      if (source.length > room) continue
      room -= source.length
      added.push(source)
    }
    return added.length ? [string, added.join('\n')].filter(Boolean).join('\n\n') : string
  }

  // Ids are given to the headings of all six levels, from top to bottom.
  const taken = new Set()
  const next = new Map()
  const headings = []
  const headingOf = new Map()
  for (const node of blocks) {
    if (node.type !== 'heading') continue
    const visible = visibleText(node)
    const base = slug(visible) || 'untitled'
    let id = base
    if (taken.has(id)) {
      let n = next.get(base) || 1
      while (taken.has(`${base}-${n}`)) n += 1
      id = `${base}-${n}`
      next.set(base, n + 1)
    }
    taken.add(id)
    const heading = { level: node.depth, id, base, name: oneLine(visibleText(node, true)), plain: oneLine(visible), usable: slug(visible) !== '' }
    headings.push({ level: heading.level, id })
    headingOf.set(node, heading)
  }

  // --- Structure -----------------------------------------------------------
  const titleNode = blocks.find(node => node.type === 'heading' && node.depth === 1)
  const title = titleNode ? headingOf.get(titleNode).name : ''
  if (!titleNode) notices.add(1 + lineOffset, 'There is no title; the name in the file name is used.')
  else if (!title) note(titleNode, 'The title is empty; the name in the file name is used.')

  const idTaken = (node, heading, what) => {
    if (heading.usable && heading.id !== heading.base) note(node, `The id of the ${what} ${quote(heading.name)} was taken, it is ${quote(heading.id)}.`)
  }

  const sections = new Map()
  const elements = []
  const openQuestions = []
  const below = new Map() // question -> the blocks of its text
  const goal = []
  const goalBlocks = []
  const places = [] // for every block: the section and the element it lies in
  let section = null
  let element = null
  let beforeTitle = false
  let droppedElements = 0

  const noId = (node, heading, what) => {
    if (!heading.usable) note(node, `The ${what} ${quote(heading.name)} has no usable id, it is ${quote(heading.id)}.`)
  }

  const openSection = (node, heading) => {
    const known = SECTION_BY_NAME.get(heading.plain.toLowerCase())
    const key = (known || heading.name).toLowerCase()
    let found = sections.get(key)
    if (found) note(node, `The section ${quote(found.title)} occurs twice; both parts count as one section.`)
    else {
      found = { id: heading.id, title: known || heading.name, known: !!known, parts: [] }
      sections.set(key, found)
      if (!known) note(node, `Unknown section ${quote(heading.name)}; it is kept and shown.`)
    }
    noId(node, heading, 'section')
    return found
  }

  for (const [index, node] of blocks.entries()) {
    const heading = headingOf.get(node)
    if (node === titleNode) {
      if (beforeTitle) note(node, 'There is text or a heading before the title.')
      section = null
      element = null
      idTaken(node, heading, 'title')
      if (title) noId(node, heading, 'title')
    } else if (heading && heading.level <= 2) {
      if (heading.level === 1) note(node, `${quote(heading.name)} is another first-level heading; it is read as a section.`)
      section = openSection(node, heading)
      element = null
      idTaken(node, heading, 'section')
    } else if (heading && heading.level === 3) {
      const kind = (section && section.known && KINDS[section.title]) || 'other'
      if (!section) note(node, `The element ${quote(heading.name)} is in no section.`)
      else if (section.title === 'Assumptions') note(node, `${quote(heading.name)} is a heading under Assumptions; it is read as an element of kind "other".`)
      noId(node, heading, 'element')
      idTaken(node, heading, 'element')
      element = { id: heading.id, kind, section: section ? section.id : null, title: heading.name, text: '', relations: [], references: [], listed: [], from: endOf(node), to: endOf(node), blocks: [] }
      if (elements.length < LIMITS.elements) {
        elements.push(element)
        if (kind === 'question') openQuestions.push(element)
      } else droppedElements += 1
    } else if (element) {
      element.to = endOf(node)
      element.blocks.push(index)
    } else if (!section && node.type !== 'definition') {
      goal.push(body.slice(startOf(node), endOf(node)))
      goalBlocks.push(index)
    }
    if (titleNode && startOf(node) < startOf(titleNode) && node.type !== 'definition') beforeTitle = true
    // The text of a section runs from its heading to its first element.
    if (section && node !== titleNode) {
      if (heading && heading.level <= 2) section.parts.push({ from: endOf(node), to: endOf(node), blocks: [], listed: [] })
      else if (!element) {
        const part = section.parts[section.parts.length - 1]
        part.to = endOf(node)
        part.blocks.push(index)
      }
    }
    places.push({ section, element, part: section ? section.parts[section.parts.length - 1] : null })
  }
  if (droppedElements) notices.add(1, `Only the first ${LIMITS.elements} elements are interpreted; ${droppedElements} more are in the text.`)

  // Where the text cut out from `from` on starts, without its blank lines.
  const textStart = ({ from, to }) => from + (BLANK_LINES.exec(body.slice(from, to))?.[0].length || 0)

  const startOfText = new Map()
  for (const item of elements) {
    item.text = withDefinitions(stripBlankLines(body.slice(item.from, item.to)), item.blocks)
    startOfText.set(item, textStart(item))
    delete item.from
    delete item.to
    delete item.blocks
  }

  // What no title, goal, section or element holds, so that a comparison of two
  // versions misses nothing: the header, and definitions before the sections.
  const outside = blocks.filter((node, index) => node.type === 'definition' && !places[index].section && !places[index].element)
    .map(node => body.slice(startOf(node), endOf(node)))
  if (header) outside.unshift(whole.slice(0, header.length).trimEnd())

  // --- Links, images and list items ----------------------------------------
  const colons = []
  for (let at = body.indexOf(':'); at !== -1; at = body.indexOf(':', at + 1)) colons.push(at)
  const colonBetween = (from, to) => {
    let low = 0, high = colons.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (colons[middle] < from) low = middle + 1
      else high = middle
    }
    return low < colons.length && colons[low] < to
  }

  // What every node holds, summed up from the leaves.
  const facts = all.map(({ node }) => ({
    first: LINKS.has(node.type) ? startOf(node) : Infinity,
    notWeb: LINKS.has(node.type) && !WEB_ADDRESS.test(urlOf(node)),
    hasLink: node.type === 'link' || node.type === 'linkReference',
    hasImage: node.type === 'image' || node.type === 'imageReference',
    claimed: false, // the first link lies in a list item that is reported
    report: false,
  }))
  const isClose = index => {
    const { node } = all[index]
    const fact = facts[index]
    return node.type === 'listItem' && fact.notWeb && colonBetween(startOf(node), fact.first)
  }
  for (let i = all.length - 1; i > 0; i--) {
    const fact = facts[i]
    const parent = facts[all[i].parent]
    // An item that is close to a relation is reported, unless that is only for
    // a link that an item nested in it is already reported for.
    if (isClose(i)) {
      fact.report = !fact.claimed
      fact.claimed = true
    }
    if (fact.first < parent.first) {
      parent.first = fact.first
      parent.claimed = fact.claimed
    }
    parent.notWeb ||= fact.notWeb
    parent.hasLink ||= fact.hasLink
    parent.hasImage ||= fact.hasImage
  }

  // T-543-17: where in `text` the points are that can be settled, and where a
  // section starts and ends, in UTF-16 units. For whoever changes the text. `files`
  // are the links of the references to files (T-543-23): `words` is what stands between
  // the brackets, `inDecision` whether the element is one.
  const skipped = text.length - body.length
  const points = Object.create(null)
  const spans = Object.create(null)
  const files = []
  for (const [index, node] of blocks.entries()) {
    const { section: within, element: inside } = places[index]
    if (within?.known) {
      spans[within.title] ||= { from: startOf(node) + skipped }
      spans[within.title].to = endOf(node) + skipped
    }
    if (inside?.kind !== 'question') continue
    if (!below.has(inside)) below.set(inside, [])
    below.get(inside).push(node)
    points[inside.id] ||= [startOf(node) + skipped]
    points[inside.id][1] = endOf(node) + skipped
  }

  const links = []
  const assumptions = []
  const assumptionIds = new Map()
  const assumptionOf = new Map() // list item -> the assumption it is
  let entries = 0
  let droppedEntries = 0
  const keep = (list, value) => {
    if (entries < LIMITS.entries) {
      entries += 1
      list.push(value)
      return true
    }
    droppedEntries += 1
    return false
  }
  // An item whose content is given as data: a view need not show it twice.
  const asData = new Map() // question -> where its relations and images are
  const relationItems = new Set()
  const unclearItems = new Set() // kept as text, with a notice
  const listIn = (element, item, { isRelation = false, isImage = false } = {}) => {
    const start = startOfText.get(element)
    if (start === undefined) return
    const place = [startOf(item) - start, endOf(item) - start]
    element.listed.push(place)
    if (element.kind !== 'question' || !(isRelation || isImage)) return
    if (!asData.has(element)) asData.set(element, [])
    asData.get(element).push(place)
    if (isRelation) relationItems.add(item)
  }

  const addAssumption = (item, part) => {
    if (!item.children.length) return
    const first = item.children[0]
    const indent = new RegExp(`(\\r\\n|\\n|\\r)[ \\t]{0,${first.position.start.column - 1}}`, 'g')
    const cutOut = string => stripBlankLines(string).replace(indent, '$1')
    const source = cutOut(body.slice(startOf(first), endOf(item)))
    if (!source) return
    const base = `assumption-${checksum(source.normalize('NFC').replace(/\s+/g, ' '))}`
    const count = assumptionIds.get(base) || 0
    assumptionIds.set(base, count + 1)
    const id = count ? `${base}-${count}` : base
    const assumption = { id, text: source, relations: [] }
    if (!keep(assumptions, assumption)) return
    // What it says without its links, for whoever shows them in another way.
    const from = startOf(first)
    const links = []
    const withoutLinks = () => cutOut(without(body.slice(from, endOf(item)), links.map(link => [startOf(link) - from, endOf(link) - from])))
    assumptionOf.set(item, { assumption, links, withoutLinks })
    part.listed.push([startOf(item), endOf(item)])
    points[id] = [startOf(item) + skipped, endOf(item) + skipped]
  }

  // `label: [name](target)` or `code: `a`, `b``, as the only thing in the item.
  const exactLink = item => {
    if (item.children.length !== 1 || item.children[0].type !== 'paragraph') return null
    const [label, link, ...rest] = item.children[0].children
    if (rest.length || label?.type !== 'text' || link?.type !== 'link' || body[startOf(link)] !== '[') return null
    const match = /^([^:]*):\s*$/.exec(label.value)
    if (!match || !match[1].trim()) return null
    if (flatten(link).some(({ node }) => LINKS.has(node.type) && node !== link)) return null
    return { label: match[1].replace(/\s+/g, ' ').trim(), name: oneLine(visibleText(link, true)), url: link.url, link }
  }
  const exactCode = item => {
    if (item.children.length !== 1 || item.children[0].type !== 'paragraph') return null
    const [label, ...rest] = item.children[0].children
    if (label?.type !== 'text' || !/^code\s*:\s*$/.test(label.value) || rest.length % 2 !== 1) return null
    const fits = rest.every((node, i) => (i % 2 ? node.type === 'text' && /^\s*,\s*$/.test(node.value) : node.type === 'inlineCode'))
    return fits ? rest.filter((_, i) => i % 2 === 0).map(node => node.value) : null
  }
  const startsWithCode = item => {
    const paragraph = item.children[0]
    return paragraph?.type === 'paragraph' && paragraph.children[0]?.type === 'text' && /^code\s*:/i.test(paragraph.children[0].value)
  }

  const leadsToElement = url => url.startsWith('#') || TOPIC_TARGET.test(url)
  const addLinked = (target, node, { label, name, url, link }) => {
    const line = lineOf(node) + lineOffset
    const topic = TOPIC_TARGET.exec(url)
    if (url.startsWith('#') || topic) {
      const hash = url.startsWith('#') ? url.slice(1) : topic[2]
      return keep(target.relations, {
        label,
        name,
        topic: topic ? topicId(topic[1]) : null,
        anchor: hash === undefined ? null : slug(decodePercent(hash)),
        written: url,
        line,
      })
    }
    const path = decodePercent(url.split('#')[0])
    if (!keep(target.references, { label, name, path, kind: IMAGE_PATH.test(path) ? 'image' : 'file', line })) return false
    const last = link.children[link.children.length - 1]
    files.push({ path, name, title: link.title || null, from: startOf(link) + skipped, to: endOf(link) + skipped, inDecision: target.kind === 'decision', words: body.slice(startOf(link) + 1, last ? endOf(last) : startOf(link) + 1) })
    return true
  }

  for (let i = 1; i < all.length; i++) {
    const { node, parent } = all[i]
    const place = places[blockOf[i]]

    if (node.type === 'image' || node.type === 'imageReference') {
      note(node, 'An image written as ![…](…) is no reference; use a list item such as "- file: [name](path)".')
    }
    if (node.type === 'link' || node.type === 'linkReference') {
      const url = urlOf(node)
      if (url && !url.startsWith('#') && !TOPIC_TARGET.test(url) && !WEB_ADDRESS.test(url) && links.length < LIMITS.entries) {
        links.push({ path: decodePercent(url.split('#')[0]), line: lineOf(node) + lineOffset })
      }
    }
    if (node.type !== 'listItem') continue

    const direct = all[parent].parent === 0
    const inElement = !!place.element
    const sectionName = place.section?.known ? place.section.title : null
    const assumptionArea = !inElement && sectionName === 'Assumptions'
    if (direct && assumptionArea) addAssumption(node, place.part)
    else if (direct && !inElement && sectionName === 'Open questions') {
      note(node, 'A list item directly under Open questions is not a question; a question needs a "###" heading.')
    }

    const linked = exactLink(node)
    if (linked && WEB_ADDRESS.test(linked.url)) continue
    const code = linked ? null : exactCode(node)
    if (linked && direct && inElement) {
      const { relations, references } = place.element
      const before = relations.length
      if (addLinked(place.element, node, linked)) {
        const isRelation = relations.length > before
        // An image is shown beside the text, unless it is what is recommended.
        listIn(place.element, node, { isRelation, isImage: !isRelation && references.at(-1).kind === 'image' && !/^recommended$/i.test(linked.label) })
      }
    } else if (code && direct && inElement) {
      const kept = code.filter(path => keep(place.element.references, { label: 'code', path, kind: 'code' }))
      if (kept.length === code.length) listIn(place.element, node)
    } else if (code || (startsWithCode(node) && !facts[i].hasLink)) {
      unclearItems.add(node)
      note(node, 'This "code:" item is kept as text; write "- code: `a`, `b`" as a top-level item inside an element.')
    } else if (linked && assumptionArea) {
      // T-543-28: a link right below an assumption is a relation of it. It stays in its text.
      const above = assumptionOf.get(all[all[parent].parent].node)
      if (above && leadsToElement(linked.url)) {
        if (addLinked(above.assumption, node, linked)) above.links.push(node)
      } else if (above && IMAGE_PATH.test(decodePercent(linked.url.split('#')[0]))) {
        note(node, 'An image below an assumption is kept as text; put it in an element under Screens and write "- shows: [name](#element)" here.')
      } else if (!above && leadsToElement(linked.url)) {
        // Easily written at the left edge by mistake (T-543-26). It stays what it is: somebody may have settled it.
        note(node, direct
          ? 'This link is read as an assumption of its own; if it belongs to the one above, indent it as far as the text of that one.'
          : 'This link is kept as text; to belong to an assumption, it has to be an item right below it.')
      }
    } else if (linked && !inElement) {
      note(node, 'This looks like a relation or reference but is not inside an element; it is kept as text.')
    } else if (inElement && facts[i].report) {
      unclearItems.add(node)
      note(node, 'This list item is close to a relation or reference and is kept as text; write "- label: [name](target)" as a top-level item with nothing else.')
    }
  }
  for (const { assumption, links, withoutLinks } of assumptionOf.values()) if (links.length) assumption.said = withoutLinks()
  if (droppedEntries) notices.add(1, `Only the first ${LIMITS.entries} relations, references and assumptions are interpreted; ${droppedEntries} more are in the text.`)

  // T-543-22: what has to be read before a question can be answered: the text below it
  // without its relations and images, which are given as data (T-543-28, see imagesFor). Where it is too long for a list, `cut` says so. `checksum` tells
  // whether somebody still sees the text an answer was written for.
  // `answers` is there only if the text offers some (T-557), `lead` only if it differs from `details`.
  let questionRoom = LIMITS.questions
  // `- source: `file`, …` says where an image is from.
  const isSource = ({ children: [first] }) => first?.type === 'paragraph' && first.children[1]?.type === 'inlineCode' && /^source:\s*$/i.test(first.children[0].value ?? '')
  const isAside = item => Boolean(exactLink(item) || exactCode(item) || isSource(item))
  const withText = (question) => {
    const whole = stripBlankLines(without(question.text, asData.get(question)))
    const most = Math.min(LIMITS.question, questionRoom)
    const cut = whole.length > most
    const details = cut ? shortened(whole, most) : whole
    questionRoom -= details.length
    const blocks = cut ? [] : below.get(question) || []
    const recommendations = blocks.flatMap(block => recommendationsIn(block, relationItems))
    const answers = answersIn(blocks, recommendations, { isAside, isUnclear: item => unclearItems.has(item) })
    // For a view that shows both as buttons or in another place (T-557).
    const start = startOfText.get(question)
    const beside = blocks.flatMap(block => (block.type === 'list' ? block.children.filter(item => !relationItems.has(item) && (recommendedBy(item.children[0]) !== null || (answers && !isAside(item)))) : [block].filter(node => recommendedBy(node) !== null)))
      .map(node => [startOf(node) - start, endOf(node) - start])
    const lead = beside.length ? stripBlankLines(without(question.text, [...asData.get(question) || [], ...beside].sort((a, b) => a[0] - b[0]))) : null
    return { id: question.id, text: question.title, details, recommended: recommendations[0] ?? null, ...(answers && { answers }), ...(lead !== null && { lead }), cut, checksum: checksum(oneLine(whole.normalize('NFC'))) }
  }

  // The parts of a section as one text, and where its assumptions are in it.
  const joined = parts => {
    let text = ''
    const listed = []
    for (const part of parts) {
      const piece = stripBlankLines(body.slice(part.from, part.to))
      if (!piece) continue
      if (text) text += '\n\n'
      const shift = text.length - textStart(part)
      for (const [from, to] of part.listed) listed.push([from + shift, to + shift])
      text += piece
    }
    return { text, listed }
  }

  return {
    title: title || null,
    goal: withDefinitions(goal.join('\n\n'), goalBlocks),
    sections: [...sections.values()].map(({ id, title, known, parts }) => {
      const { text, listed } = joined(parts)
      return { id, title, known, text: withDefinitions(text, parts.flatMap(part => part.blocks)), listed }
    }),
    headings,
    elements,
    outside: outside.join('\n'),
    openQuestions: openQuestions.map(withText),
    assumptions,
    links,
    places: { points, spans, files },
    notices: notices.export(),
  }
}

// ---------------------------------------------------------------------------
// Checking a parsed text against its project
// ---------------------------------------------------------------------------

/**
 * Turn what a text says into elements with checked relations and references.
 *
 * @param {object} parsed result of parseTopic
 * @param {object} context
 * @param {string} context.id id of this topic
 * @param {(id: string) => (Map<string, object>|null|undefined)} context.elementsOf
 *   elements of another topic by id, as parseTopic has them; undefined: no such
 *   topic; null: not interpreted
 * @param {(path: string) => { state: 'ok'|'missing'|'outside', path: string }} context.file
 *   where a reference path, relative to design/, leads
 * @param {(path: string) => (string|null)} context.topicAt id of the topic whose
 *   file a link path names, or null
 * @returns {{ elements: object[], openQuestions: object[], assumptions: object[],
 *   notices: ReturnType<typeof noticeList> }}
 */
export function resolveTopic(parsed, { id, elementsOf, file, topicAt }) {
  const notices = noticeList()
  notices.merge(parsed.notices)
  const own = new Map(parsed.elements.map(element => [element.id, element]))

  const target = ({ topic, anchor, written, line }) => {
    const none = (result, why) => {
      notices.add(line, `The link to ${quote(written)} ${why}`)
      return result
    }
    if (!topic || topic === id) {
      if (anchor === null) return none(id, 'names no element.')
      return own.has(anchor) ? `#${anchor}` : none(null, 'leads to no element of this topic.')
    }
    const ids = elementsOf(topic)
    if (ids === undefined) return none(null, `leads nowhere: there is no topic ${topic}.`)
    if (anchor === null) return none(topic, 'names no element.')
    if (ids === null) return none(topic, `cannot be checked: ${topic} is not interpreted.`)
    return ids.has(anchor) ? `${topic}#${anchor}` : none(topic, `leads to no element of ${topic}.`)
  }

  const elements = parsed.elements.map(element => ({
    id: element.id,
    kind: element.kind,
    section: element.section,
    title: element.title,
    text: element.text,
    relations: element.relations.map(relation => ({ label: relation.label, name: relation.name, target: target(relation) })),
    references: element.references.map(reference => {
      if (reference.kind === 'code') return { label: reference.label, path: reference.path, kind: 'code' }
      const found = file(reference.path)
      // A topic file is named by the link notice below, not a second time here.
      if (found.state === 'missing') notices.add(reference.line, `The referenced file ${quote(reference.path)} does not exist.`)
      if (found.state === 'outside') notices.add(reference.line, `The reference ${quote(reference.path)} leads outside design/.`)
      return { label: reference.label, name: reference.name, path: found.path, kind: reference.kind }
    }),
    listed: element.listed,
  }))

  for (const link of parsed.links) {
    const topic = topicAt(link.path)
    if (topic) notices.add(link.line, `The link to ${quote(link.path)} names the file of a topic; link it as ${topic}#element.`)
  }

  // T-543-28: the images a question or an assumption is about: its own ones, and those of
  // the elements it links to itself, whatever the label. One step and no further: what is
  // linked from there, or links there too, is not meant by it.
  // Many can name an element with many images, so no more of them are looked at than shown.
  let room = LIMITS.imageNames
  const nameOf = ({ name, path }) => name || path.split('/').pop()
  const pictures = new Map()
  const picturesOf = (element) => {
    if (!pictures.has(element)) {
      const byPath = new Map()
      for (const reference of element.references) if (reference.kind === 'image' && !byPath.has(reference.path)) byPath.set(reference.path, reference)
      pictures.set(element, { first: [...byPath.values()].slice(0, LIMITS.images), count: byPath.size })
    }
    return pictures.get(element)
  }
  // One file can be written in several ways, and is still one image. Without looking for it.
  const plain = (written) => {
    const parts = []
    for (const part of decodePercent(written.split('#')[0]).split('/')) {
      if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
      else if (part && part !== '.') parts.push(part)
    }
    return parts.join('/')
  }
  const imagesFor = (relations, question = null) => {
    const found = new Map()
    const tooLong = new Set()
    let more = 0
    const add = (topic, element, titleOf) => {
      const { first, count } = picturesOf(element)
      more += count - first.length
      for (const reference of first) {
        if (reference.path.length > LIMITS.imagePath) { tooLong.add(`${topic}/${reference.path}`); continue }
        // Only one that can be named is looked for: nobody else gets an answer while that goes on.
        const { path } = room > 0 && found.size < LIMITS.images ? file(reference.path) : reference
        const key = `${topic}/${plain(path)}`
        if (!found.has(key)) found.set(key, { topic, path, title: shortened(titleOf(reference, count), 200) })
      }
    }
    if (question) add(id, question, image => (/^file$/i.test(image.label) ? nameOf(image) : `${image.label}: ${nameOf(image)}`))
    const linked = new Set([question])
    for (const { topic, anchor } of relations) {
      const from = topic || id
      const element = anchor === null ? null : (from === id ? own : elementsOf(from))?.get(anchor)
      if (!element || linked.has(element)) continue
      linked.add(element)
      add(from, element, (image, count) => (count > 1 && element.title ? `${element.title}: ${nameOf(image)}` : element.title || nameOf(image)))
    }
    const images = []
    for (const image of found.values()) {
      if (images.length === LIMITS.images) break
      room -= image.path.length + image.title.length
      if (room < 0) break
      images.push(image)
    }
    more += found.size - images.length + tooLong.size
    // Most have none, and nothing is said about it then: the list of topics has all of them.
    return { ...(images.length ? { images } : {}), ...(more ? { moreImages: more } : {}) }
  }
  for (const { relations } of parsed.assumptions) relations.forEach(target)
  return {
    elements,
    openQuestions: parsed.openQuestions.map(question => ({ ...question, ...imagesFor(own.get(question.id).relations, own.get(question.id)) })),
    assumptions: parsed.assumptions.map(({ relations, ...assumption }) => ({ ...assumption, ...imagesFor(relations) })),
    notices,
  }
}
