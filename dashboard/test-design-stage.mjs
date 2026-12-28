/**
 * T-557: the one thing of the design that matters most, from the design list, what is said
 * about news, and the time of the last visit that several widgets share. Without a browser.
 *
 * Run: node test-design-stage.mjs
 */
import assert from 'node:assert/strict'
import { chosenImages, openedImages, waitingIn } from './src/utils/designPoints.mjs'
import { aboutSeen, acceptOf, allSeen, alsoSeen, answerText, changeName, designListUrl, inPlain, leftSaid, newsSaid, placeAmong, savedSaid, shapeOf, stageOf, statementOf, tapOf, textSeen, thenSeen } from './src/utils/designStage.mjs'
import { startVisit } from './src/utils/lastVisit.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const deviation = (id, topic) => ({
  id, topic, version: 2, scope: 'task', element: null, agent: 'worker', at: '2026-03-10T10:00:00.000Z', note: 'Other.',
  task: { id: 'T-7', title: 'Lend a tool', status: 'review', sharesId: false }, finished: true, keptClosed: null,
})
const topic = (id, more = {}) => ({ id, title: `Topic ${id}`, goal: 'Goal.', revision: `r-${id}`, version: 3, interpreted: true, openQuestions: [], assumptions: [], deviations: [], images: [], prototypes: [], news: null, ...more })
const question = (id, more) => ({ id, text: `${id}?`, details: '', recommended: null, cut: false, checksum: 'c', ...more })
const news = (at, more = {}) => ({ isNew: false, from: 1, to: 3, at, earlier: false, ...more })
const prototype = (path, since, more = {}) => ({ path, size: 9, replaced: false, problem: null, title: 'Return dialog', preview: null, since, ...more })
const ids = ({ items }) => items.map(({ id }) => id)
// The text above the answers, as useScrolls measures it: read, not read, and none at all.
const words = (read, more) => ({ asked: true, high: 40, full: 60, read, ...more })
const [READ, UNREAD, NO_TEXT] = [{ parts: [words(true)] }, { parts: [words(false)] }, { parts: [] }]

check('questions come first, then deviations, then assumptions, whatever their topic; the tab keeps its order', () => {
  const data = {
    topics: [
      topic('D-001', { assumptions: [{ id: 'assumption-1', text: 'One.' }], deviations: [deviation(4, 'D-001')], news: news('2026-03-12T00:00:00.000Z'), prototypes: [prototype('p', '2026-03-12T00:00:00.000Z')] }),
      topic('D-002', { openQuestions: [question('when', { answers: [{ name: 'Now', text: 'soon.', recommended: true }, { name: 'Later', text: 'late.', recommended: false }] }), question('who')], deviations: [deviation(9, 'D-002')] }),
    ],
    deviations: [deviation(6, 'D-007')],
  }
  const stage = stageOf(data)
  assert.equal(stage.kind, 'waiting')
  assert.deepEqual(ids(stage), ['D-002 question:when', 'D-002 question:who', 'D-002 deviation:9', 'D-007 deviation:6', 'D-001 deviation:4', 'D-001 assumption:assumption-1'])
  assert.deepEqual(stage.items[0].answers.map(({ name }) => name), ['Now', 'Later'])
  assert.deepEqual([stage.items[3].accept, stage.items[3].topicTitle], [false, null], 'a deviation without a file waits too')
  assert.deepEqual(waitingIn(data).needs.map(({ type }) => type), ['deviation', 'deviation', 'deviation', 'question', 'question'])
})
check('each kind alone decides, in the fixed order', () => {
  const all = {
    openQuestions: [question('who')], deviations: [deviation(1, 'D-001')], assumptions: [{ id: 'a', text: 'A.' }],
    news: news('2026-03-12T00:00:00.000Z'), prototypes: [prototype('p', '2026-03-12T00:00:00.000Z')],
  }
  const seen = []
  for (const [part, nothing] of [['openQuestions', []], ['deviations', []], ['assumptions', []], ['news', null], ['prototypes', []], [null]]) {
    const { kind, items } = stageOf({ topics: [topic('D-001', all)] })
    seen.push([kind, items[0]?.type])
    if (part) all[part] = nothing
  }
  assert.deepEqual(seen, [['waiting', 'question'], ['waiting', 'deviation'], ['waiting', 'assumption'], ['news', 'news'], ['prototype', 'prototype'], [null, undefined]])
})
check('what was built is taken with one tap only if its one screenshot was seen whole and nothing is wrong with it', () => {
  const shot = (n, more) => ({ path: `built-${n}.png`, of: `list-${n}.png`, title: `List ${n}`, places: [`List ${n}`], usable: true, ...more })
  const accept = (screenshots, { state = 'ready', choice = {}, measured = { high: 60, full: 60, read: true }, ...seen } = {}) => {
    const [point] = waitingIn({ topics: [topic('D-001', { deviations: [{ ...deviation(1, 'D-001'), screenshots }] })] }).needs
    const opened = openedImages(point)
    return acceptOf(point, choice, { opened, chosen: chosenImages(point, choice, opened).map(image => ({ ...image, state })) }, { measured, text: READ, ...seen })
  }
  const taken = 'what was built becomes a decision. “List 1” gets the screenshot as its new image.'
  assert.deepEqual(accept([shot(1)]), { label: 'Update design', direct: true, then: taken })
  assert.deepEqual(accept([shot(1)], { state: 'loading', whole: null }), { label: 'Update design', direct: false, then: taken }, 'the words do not change once it is there')
  assert.equal(accept([shot(1)], { whole: null }).direct, false)
  for (const measured of [null, { high: 60, full: 60, read: false }, { high: 40, full: 60, read: false }]) assert.deepEqual(accept([shot(1)], { measured }), { label: 'Update design…', direct: false, then: taken }, 'what follows was not seen')
  assert.equal(accept([shot(1)], { measured: { high: 40, full: 60, read: true } }).direct, true)
  for (const text of [null, UNREAD, { parts: [words(true), words(false)] }]) assert.deepEqual(accept([shot(1)], { text }), { label: 'Update design…', direct: false, then: taken }, 'the report or the note was not seen')
  assert.equal(accept([], { text: UNREAD }).direct, false, 'also without a screenshot')
  for (const [shots, seen] of [[[shot(1)], { whole: false }], [[shot(1)], { hints: true }], [[shot(1)], { covered: true }], [[shot(1), shot(2)], {}]]) {
    const { label, direct, then } = accept(shots, seen)
    assert.deepEqual([label, direct, then], ['Update design…', false, shots.length > 1 ? 'what was built becomes a decision. “List 1” and “List 2” get the screenshots as their new images.' : taken], 'what follows is the same')
  }
  for (const state of ['failed', 'replaced', 'unusable', 'no-place', 'moved']) {
    const { direct, then } = accept([shot(1)], { state })
    assert.deepEqual([direct, then.includes('gets the screenshot'), then.includes('cannot take the place')], [false, false, true], state)
  }
  // Nothing takes the place of an image: chosen so in the dialog, or it never could.
  assert.deepEqual(accept([shot(1)], { choice: { 'list-1.png': null } }), { label: 'Update design without screenshot', direct: true, then: 'what was built becomes a decision. “List 1” keeps its image.' })
  assert.match(accept([shot(1, { of: null, places: null, usable: false })], { hints: true }).then, /The design keeps its images\.$/)
  assert.deepEqual(accept([]), { label: 'Update design', direct: true, then: 'what was built becomes a decision.' })
})
check('one tap saves an answer only once the question and what follows from this one were seen, and never replaces what is written', () => {
  const measures = [[null, false], [undefined, false], [{ high: 0, full: 0, read: false }, false], [{ high: 40, full: 60, read: false }, false], [{ high: 40, full: 60, read: true }, true],
    // It would have room, but is below the end of its place, or folded.
    [{ high: 60, full: 60, read: false }, false], [{ high: 60, full: 60, read: true }, true], [{ high: 6, full: 60, read: true }, false], [{ high: 18, full: 18, read: true }, true]]
  for (const [then, seen] of measures) {
    assert.equal(thenSeen(then), seen, JSON.stringify(then))
    for (const [text, read] of [[READ, true], [NO_TEXT, true], [UNREAD, false], [null, false]]) {
      const direct = seen && read
      const said = JSON.stringify({ then, text })
      assert.deepEqual(tapOf({ name: 'Yes' }, { text, then }), { label: direct ? 'Yes' : 'Yes…', direct, fill: true }, said)
      assert.deepEqual(tapOf({ name: 'Yes' }, { text, then }, ' \n'), tapOf({ name: 'Yes' }, { text, then }), said)
      assert.deepEqual(tapOf({ name: 'Yes' }, { text, then }, 'Mine.'), { label: direct ? 'Yes' : 'Yes…', direct: false, fill: false }, said)
    }
  }
})
check('of the text of the card only what is asked has to be read, and where there is none nothing is missing', () => {
  const aside = { asked: false, high: 40, full: 18, read: false }
  for (const [measured, seen] of [
    [null, false], [undefined, false], [NO_TEXT, true], [{ parts: [null, aside] }, true],
    [READ, true], [UNREAD, false], [{ parts: [words(true), aside, null] }, true],
    [{ parts: [words(true), words(false)] }, false], [{ parts: [words(true), words(true)] }, true],
    // Laid out nowhere, and in less than a line.
    [{ parts: [words(false, { high: 0, full: 0 })] }, false], [{ parts: [words(true, { high: 9 })] }, false], [{ parts: [words(true, { high: 19 })] }, true], [{ parts: [words(true, { high: 9, full: 9 })] }, true],
  ]) assert.equal(aboutSeen(measured), seen, JSON.stringify(measured))
})
check('what somebody scrolls past in steps was seen, what is skipped was not', () => {
  const look = (full, ...places) => places.reduce((seen, [from, to]) => alsoSeen(seen, full, from, to), [])
  assert.deepEqual(look(100, [-20, 40], [30, 70], [69, 130]), [[0, 100]])
  assert.deepEqual(look(100, [60, 120], [-5, 61]), [[0, 100]], 'from its end to its beginning')
  assert.deepEqual(look(100, [0, 40], [60, 100]), [[0, 40], [60, 100]])
  assert.deepEqual(look(100, [-90, 0], [100, 150]), [], 'only beside it')
  const steps = look(100, [0, 40])
  look(100, [0, 40], [20, 60])
  assert.deepEqual(steps, [[0, 40]], 'nothing that was measured before is changed')
  for (const [seen, full, all] of [[[], 0, false], [[], 100, false], [[[0, 100]], 100, true], [[[0.6, 99.4]], 100, true], [[[0, 90]], 100, false], [[[4, 100]], 100, false], [[[0, 40], [60, 100]], 100, false]]) {
    assert.equal(allSeen(seen, full), all, JSON.stringify([seen, full]))
  }
})
check('the shape of what is shown: of two images the higher one counts, and nothing is guessed', () => {
  const [wide, high, square] = [{ width: 2160, height: 1350 }, { width: 824, height: 1720 }, { width: 1000, height: 1000 }]
  assert.deepEqual(shapeOf([wide]), { shape: 1.6, high: false })
  assert.deepEqual(shapeOf([high]), { shape: 0.479, high: true })
  assert.deepEqual(shapeOf([square]), { shape: 1, high: false })
  for (const pair of [[wide, high], [high, wide]]) assert.deepEqual(shapeOf(pair), shapeOf([high]))
  for (const sizes of [[], [null], [wide, null], [{ width: 0, height: 0 }], [undefined, wide]]) assert.equal(shapeOf(sizes), null)
})
check('an assumption is only confirmed once all of its text was in sight', () => {
  for (const [measured, seen] of [[null, false], [{ high: 0, full: 0, read: false }, false], [{ high: 90, full: 90, read: false }, true], [{ high: 90, full: 140, read: false }, false], [{ high: 90, full: 140, read: true }, true], [{ high: 19, full: 60, read: true }, true], [{ high: 8, full: 60, read: true }, false]]) {
    assert.equal(textSeen(measured), seen, JSON.stringify(measured))
  }
})
check('without topics, without an answer and with one of an older server there is nothing', () => {
  const nothing = { kind: null, items: [], unread: [], problem: null }
  for (const data of [null, undefined, {}, { topics: [], deviations: [] }]) assert.deepEqual(stageOf(data), nothing)
  assert.deepEqual(stageOf({ topics: [{ id: 'D-001', title: 'T', interpreted: true, openQuestions: [], assumptions: [] }] }), nothing)
  assert.equal(stageOf({ topics: [], deviations: [deviation(6, 'D-007')] }).kind, 'waiting')
  assert.equal(stageOf({ topics: [], deviations: [], problem: { message: 'design is a file', topics: 0 } }).problem, 'design is a file')
})
check('a topic that could not be read is named, and nothing is said about its news', () => {
  const stage = stageOf({ topics: [topic('D-001', { interpreted: false, title: 'loans', news: news('2026-03-12T00:00:00.000Z') }), topic('D-002', { news: news('2026-03-11T00:00:00.000Z') })] })
  assert.deepEqual([stage.unread, ids(stage)], [[{ id: 'D-001', title: 'loans' }], ['D-002 news']])
  // A deviation comes from a task, so it is known all the same.
  assert.equal(stageOf({ topics: [topic('D-001', { interpreted: false, deviations: [deviation(1, 'D-001')] })] }).kind, 'waiting')
})
check('news are the newest first; a new topic has its first image, another one none before the comparison', () => {
  const images = [{ path: 'a.png', size: 5, replaced: false }, { path: 'b.png', size: 5, replaced: false }]
  const { items } = stageOf({ topics: [
    topic('D-001', { images, news: news('2026-03-10T00:00:00.000Z') }),
    topic('D-002', { images, news: news('2026-03-12T00:00:00.000Z', { isNew: true, from: null }) }),
    topic('D-003', { news: news('2026-03-11T00:00:00.000Z', { isNew: true, from: null }) }),
  ] })
  assert.deepEqual(items.map(({ topic: of, isNew, from, to, image }) => [of, isNew, from, to, image]), [
    ['D-002', true, null, 3, { topic: 'D-002', title: 'Topic D-002', path: 'a.png', size: 5, replaced: false }], ['D-003', true, null, 3, null], ['D-001', false, 1, 3, null]])
})
check('the newest prototype that can be opened, with its preview if that is there', () => {
  const images = [{ path: 'a.png', size: 5, replaced: false }]
  const of = (...prototypes) => stageOf({ topics: [topic('D-001', { images, prototypes }), topic('D-002', { prototypes: [prototype('other.html', '2026-03-11T00:00:00.000Z')] })] })
  const [shown, ...more] = of(prototype('old.html', '2026-03-10T00:00:00.000Z'), prototype('new.html', '2026-03-12T00:00:00.000Z', { preview: 'a.png' }), prototype('broken.html', '2026-03-13T00:00:00.000Z', { problem: 'Too large.' })).items
  assert.deepEqual([shown.path, shown.title, shown.preview, more], ['new.html', 'Return dialog', { topic: 'D-001', title: 'Return dialog', path: 'a.png', size: 5, replaced: false }, []])
  assert.equal(of(prototype('new.html', '2026-03-12T00:00:00.000Z', { preview: 'gone.png' })).items[0].preview, null)
  assert.equal(of(prototype('new.html', null)).items[0].path, 'other.html', 'one whose time is not known is not called the newest')
  assert.equal(of(prototype('new.html', '2026-03-12T00:00:00.000Z', { title: null })).items[0].title, 'Topic D-001')
})
check('"1 of 3" goes on to the next and round; what was answered makes room for the first', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const at = id => { const { item, place, next } = placeAmong(items, id); return [item.id, place, next] }
  assert.deepEqual([at(null), at('b'), at('c'), at('gone')], [['a', '1 of 3', 'b'], ['b', '2 of 3', 'c'], ['c', '3 of 3', 'a'], ['a', '1 of 3', 'b']])
  assert.deepEqual(placeAmong([{ id: 'a' }]), { item: { id: 'a' }, place: '', next: null })
  assert.deepEqual(placeAmong([]), { item: null, place: '', next: null })
})
check('news say which parts changed and nothing else', () => {
  const entry = (change, title, more = {}) => ({ kind: 'element', change, title, ...more })
  const said = (changes, more) => newsSaid({ ...news('x'), ...more }, { changes }).text
  assert.equal(said([entry('changed', 'Behavior', { kind: 'section' }), entry('added', 'List'), entry('removed', 'Who may?'), entry('changed', null, { kind: 'goal' })]), 'Changed: “Behavior”, Goal. Added: “List”. Removed: “Who may?”.')
  assert.equal(said(['A', 'B', 'C', 'D'].map(title => entry('added', title))), 'Added: “A”, “B”, “C”, “D”.')
  assert.equal(said(['A', 'B', 'C', 'D', 'E', 'A'].map(title => entry('added', title))), 'Added: “A”, “B”, “C” and 2 more parts.')
  assert.equal(said([entry('changed', '')], { earlier: true }), 'Changed: “Untitled”. More had changed before your last answer.')
  assert.deepEqual(newsSaid(news('x')), { label: 'New version', text: '', image: null }, 'nothing before the comparison is there')
  assert.deepEqual(newsSaid(news('x', { isNew: true, image: null })), { label: 'New topic', text: '', image: null })
  assert.equal(changeName({ kind: 'topic', title: null }), 'The whole topic')
})
check('the image of news is the first one that came with it and that is still there', () => {
  const images = (before, after) => ({ before: before.map(path => ({ name: path, path })), after: after.map(path => ({ name: path, path })) })
  const of = topic('D-001', { images: [{ path: 'b.png', size: 5, replaced: false }, { path: 'a.png', size: 5, replaced: false }] })
  const changes = [{ kind: 'element', change: 'changed', title: 'Text' }, { kind: 'element', change: 'changed', title: 'List', images: images(['a.png'], ['a.png', 'gone.png', 'b.png']) }]
  assert.deepEqual(newsSaid(news('x'), { changes }, of).image, { topic: 'D-001', title: 'List', path: 'b.png', size: 5, replaced: false })
  assert.equal(newsSaid(news('x'), { changes: [{ kind: 'element', change: 'removed', title: 'List', images: images(['a.png'], []) }] }, of).image, null)
})
check('the list is asked for news only with a time', () => {
  assert.deepEqual([designListUrl('p'), designListUrl('p', null), designListUrl('p', 'nonsense'), designListUrl('p', '2026-03-12T00:00:00.000Z')],
    ['/api/projects/p/design', '/api/projects/p/design', '/api/projects/p/design', '/api/projects/p/design?since=2026-03-12T00%3A00%3A00.000Z'])
})

// --- The last visit ----------------------------------------------------------
const stored = new Map()
const listeners = new Set()
globalThis.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) }
globalThis.window = { addEventListener: (type, fn) => listeners.add(fn), removeEventListener: (type, fn) => listeners.delete(fn) }
const EARLIER = '2026-03-10T10:00:00.000Z'
let clock = 0
performance.now = () => clock
const later = () => { clock += 60000 } // long enough for a visit of its own
const noted = () => stored.get('ov-visit:p')

check('one widget alone: it reads the time, and notes the new one when it goes or the page does', () => {
  stored.set('ov-visit:p', EARLIER)
  const visit = startVisit('p')
  assert.deepEqual([visit.since, noted(), listeners.size], [EARLIER, EARLIER, 1])
  listeners.forEach(fn => fn())
  assert.ok(noted() > EARLIER)
  stored.set('ov-visit:p', EARLIER)
  visit.leave()
  assert.ok(noted() > EARLIER)
  assert.equal(listeners.size, 0)
})
check('what was saved is said with the words that were sent, and only of what was sent here for the first time', () => {
  const point = { topic: 'D-001', topicTitle: 'Loans' }
  assert.equal(answerText({ name: 'Yes', text: 'the list gets shorter.' }), 'Yes: the list gets shorter.')
  assert.equal(savedSaid(point, { kind: 'answer', text: 'Yes: all.' }), 'Your decision in “Loans”: “Yes: all.”')
  assert.equal(savedSaid(point, { kind: 'decide', text: 'No.' }), 'Your decision in “Loans”: “No.”')
  assert.equal(savedSaid(point, { kind: 'confirm' }), 'Confirmed. It is a decision of “Loans” now.')
  assert.equal(savedSaid({ topic: 'D-007', topicTitle: null }, { kind: 'reopen', text: 'As agreed.' }), 'The design stays as it is. The task has your reason: “As agreed.”')
  for (const request of [null, { kind: 'answer', text: 'Yes.', again: true }]) assert.equal(savedSaid(point, request), 'This is settled now. Look at the decisions of “Loans”.')
})
check('an assumption is a statement; who assumed it when stands beside it', () => {
  assert.deepEqual(statementOf('2026-03-10, planner: Late: **no** box.'), { text: 'Late: **no** box.', by: 'Assumed by planner on 10 Mar 2026.' })
  assert.deepEqual(statementOf('2026-03-10: One each.'), { text: 'One each.', by: 'Assumed on 10 Mar 2026.' })
  assert.equal(inPlain('Tools are **never** sold, *nor* `lent`: 2 * 3 * 4.'), 'Tools are never sold, nor lent: 2 * 3 * 4.')
  for (const text of ['One each.', 'planner: One each.', '2026-03-10, planner:', '']) assert.deepEqual(statementOf(text), { text, by: '' })
})
check('which answers are not settled is said by name', () => {
  const left = (...points) => leftSaid(points.map(point => ({ about: { point, topic: 'Loans' } })))
  assert.equal(left(), '')
  assert.equal(left('Who may extend a loan?'), 'Your answer to “Who may extend a loan?” is not settled. You find it under Design.')
  assert.equal(left('2026-03-10, planner: Tools are **never** sold.', 'B?'), '2 answers of yours are not settled: to “Tools are never sold.” and “B?”. You find them under Design.')
  assert.equal(left('A?', 'B?', 'C?', 'D?'), '4 answers of yours are not settled: to “A?”, “B?” and 2 more. You find them under Design.')
  assert.match(left('long '.repeat(40)), /^Your answer to “(long )+long…” is not settled\./)
  assert.ok(left('long '.repeat(40)).length < 150)
  assert.match(leftSaid([{ about: null }]), /not settled/)
})
check('two widgets see the same time, however late one comes; it is noted when the last one goes', () => {
  later()
  stored.set('ov-visit:p', EARLIER)
  const [first, second] = [startVisit('p'), startVisit('p')]
  first.leave()
  first.leave() // twice counts once
  assert.equal(noted(), EARLIER)
  const third = startVisit('p')
  assert.deepEqual([second.since, third.since, listeners.size], [EARLIER, EARLIER, 1])
  second.leave()
  third.leave()
  assert.ok(noted() > EARLIER)
  later()
  const next = startVisit('p')
  assert.equal(next.since, noted(), 'the next visit starts from there')
  next.leave()
})
check('widgets that are away for a moment come back to the same visit, unless another window noted one', () => {
  later()
  stored.set('ov-visit:p', EARLIER)
  for (let i = 0; i < 3; i++) {
    const { since, leave } = startVisit('p')
    assert.equal(since, EARLIER)
    leave()
    assert.ok(noted() > EARLIER)
    clock += 5000
  }
  const elsewhere = '2026-03-11T10:00:00.000Z'
  stored.set('ov-visit:p', elsewhere)
  const visit = startVisit('p')
  assert.equal(visit.since, elsewhere)
  visit.leave()
  later()
  const next = startVisit('p')
  assert.equal(next.since, noted())
  next.leave()
})
check('a first visit stays the first one while its widgets come and go', () => {
  startVisit('new').leave()
  const again = startVisit('new')
  assert.equal(again.since, null)
  again.leave()
})
check('projects do not share it, without a visit there is none, and neither is there without a storage', () => {
  const other = startVisit('q')
  assert.equal(other.since, null)
  other.leave()
  globalThis.localStorage = { getItem() { throw new Error('refused') }, setItem() { throw new Error('refused') } }
  const refused = startVisit('r')
  assert.equal(refused.since, null)
  refused.leave()
})

console.log(`\n${passed} passed`)
process.exitCode = 0
