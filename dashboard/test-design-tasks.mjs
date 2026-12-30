/**
 * T-543-13: what a task and its design topic say about each other, and the
 * difference of two texts, without a browser. See test-design-tasks-e2e.js for
 * the panel, the page and the list.
 *
 * Run: node test-design-tasks.mjs
 */
import assert from 'node:assert/strict'
import { placeOf } from './src/state/pageHistory.mjs'
import {
  checkSentence, comparedFrom, countsByTopic, countSentence, currentVersion, designNotice, inheritorsOf, isBehind, isOnlyCheck, lastChecked, progressOf, openWithoutTopic, tasksOfTopic, versionSentence,
} from './src/utils/designTasks.mjs'
import { diffLines, diffWords, foldSame } from './src/utils/textDiff.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const task = (id, status, topic, more = {}) => ({ id, status, trashedAt: null, design: topic ? { topic, version: 1, pinned: false } : null, ...more })
const tasks = [
  task('T-10', 'done', 'D-001'), task('T-2', 'archived', 'D-001'), task('T-3', 'review', 'D-001'), task('T-4', 'in-progress', 'D-001'),
  task('T-5', 'backlog', 'D-001'), task('T-5-1', 'open', 'D-001', { design: { topic: 'D-001', version: 1, pinned: false, inheritedFrom: 'T-5' } }),
  task('T-6', 'open', 'D-001', { trashedAt: '2026-03-01T00:00:00.000Z' }), task('T-7', 'open', 'D-002'),
  task('T-8', 'open'), task('T-9', 'in-progress'), task('T-11', 'done'), task('T-12', 'archived'), task('T-13', 'backlog', null, { trashedAt: '2026-03-01T00:00:00.000Z' }),
]

check('a topic has the tasks that refer to it, also by their parent, but none from the trash; what is going on comes first', () => {
  assert.deepEqual(tasksOfTopic(tasks, 'D-001').map(({ id }) => id), ['T-4', 'T-3', 'T-5-1', 'T-5', 'T-10', 'T-2'])
})
check('what goes with the topic of a task: the one its subtasks have from it, and the only check of the whole topic', () => {
  const below = (id, more = {}) => task(id, 'open', 'D-001', { design: { topic: 'D-001', version: 1, inheritedFrom: 'T-1' }, ...more })
  assert.deepEqual(inheritorsOf([task('T-1', 'open', 'D-001'), below('T-1-1'), task('T-1-2', 'open', 'D-001'), below('T-1-3', { trashedAt: '2026-03-01T00:00:00.000Z' })], 'T-1').map(({ id }) => id), ['T-1-1'])
  const checked = (id, topic, more = {}) => task(id, 'done', topic, { designCheck: { result: 'matches', version: 1, scope: 'topic', ...more } })
  const own = checked('T-1', 'D-001')
  assert.equal(isOnlyCheck(own, [own, checked('T-2', 'D-002'), checked('T-3', 'D-001', { scope: 'task' }), checked('T-4', 'D-001', { result: 'deviates' }), task('T-5', 'done', 'D-001')]), true)
  assert.equal(isOnlyCheck(own, [own, checked('T-2', 'D-001')]), false)
  for (const other of [checked('T-1', 'D-001', { scope: 'task' }), checked('T-1', 'D-001', { result: 'deviates' }), task('T-1', 'open', 'D-001'), task('T-1', 'open')]) assert.equal(isOnlyCheck(other, [other]), false)
})
check('done, in review, in progress and open are counted for each topic', () => {
  const counts = countsByTopic(tasks)
  assert.deepEqual(counts.get('D-001'), { done: 1, review: 1, active: 1, open: 2, total: 5 }, 'nothing says whether an archived task was done')
  assert.deepEqual(counts.get('D-002'), { done: 0, review: 0, active: 0, open: 1, total: 1 })
  assert.equal(counts.size, 2)
})
check('an archived task is neither done nor behind, and a topic with nothing else has no tasks to count', () => {
  assert.equal(progressOf({ status: 'archived' }), 'archived')
  assert.equal(countsByTopic([task('T-1', 'archived', 'D-001')]).get('D-001').total, 0)
  assert.deepEqual(['in-progress', 'review', 'backlog', 'done', 'archived'].map(status => isBehind(task('T-1', status, 'D-001'), 2)), [true, true, true, false, false])
})
check('an older version is never called the current one', () => {
  assert.equal(currentVersion(2, 1, undefined, null), 2)
  assert.equal(currentVersion(1, 2), null, 'the task knows a newer one')
  assert.equal(currentVersion(1, 1, 2), null, 'its result does')
  assert.equal(currentVersion(null, 1), null)
})
check('the numbers are complete in words, for few and for many', () => {
  assert.deepEqual(countSentence({ done: 3, active: 1, open: 1, total: 5 }), { text: '3 of 5 tasks', spoken: ': 3 done, 1 in progress, 1 open' })
  assert.deepEqual(countSentence({ done: 1, review: 2, active: 0, open: 0, total: 3 }), { text: '1 of 3 tasks', spoken: ': 1 done, 2 in review, 0 in progress, 0 open' }, 'built, and nobody works on it (T-576)')
  assert.equal(countSentence({ done: 1, active: 0, open: 0, total: 1 }).text, '1 task')
  assert.deepEqual(countSentence({ done: 30, active: 4, open: 16, total: 50 }), { text: '50 tasks: 30 done, 4 in progress, 16 open', spoken: '' })
})
check('without a topic are only open tasks that nobody has put into the trash', () => {
  assert.deepEqual(openWithoutTopic(tasks).map(({ id }) => id), ['T-8', 'T-9'])
})

check('the version of a task and the current one are named, and what is not known is not claimed', () => {
  assert.deepEqual(versionSentence({ version: 3, pinned: false }, 4), { text: 'Planned for version 3, now version 4', changed: true })
  assert.deepEqual(versionSentence({ version: 3, pinned: true }, 4), { text: 'Held at version 3, now version 4', changed: true })
  assert.deepEqual(versionSentence({ version: 4, pinned: true }, 4), { text: 'Held at version 4, the current one', changed: false })
  assert.deepEqual(versionSentence({ version: 3, pinned: false }, null), { text: 'Planned for version 3', changed: false })
  assert.deepEqual(versionSentence({ version: null, pinned: false }, 4), { text: 'Planned without a version, now version 4', changed: false })
})
check('a result only looks good if it matches the version the topic has now', () => {
  const said = (more, current = 4) => checkSentence({ result: 'matches', version: 4, scope: 'task', agent: 'builder', at: '2026-03-14T09:00:00.000Z', ...more }, current)
  assert.deepEqual(said({}), { tone: 'ok', text: 'The result matches version 4', by: 'Reported by builder, 14 Mar 2026' })
  assert.deepEqual([said({ version: 3 }).tone, said({ version: 3 }).text], ['none', 'The result matches version 3. It was not compared with version 4'])
  assert.equal(said({}, null).tone, 'none', 'while the current version is not known')
  assert.deepEqual([said({ version: null }).tone, /counts for none/.test(said({ version: null }).text)], ['none', true])
  assert.deepEqual([said({ result: 'unchecked' }).tone, said({ result: 'unchecked' }).text], ['none', 'The result was not compared with the design'])
  assert.deepEqual([said({ result: 'deviates' }).tone, said({ result: 'deviates' }).text], ['warn', 'The result deviates from version 4'])
  assert.match(said({ scope: 'topic' }).text, /^The whole topic was checked/)
  assert.equal(checkSentence({ topic: 'D-001', result: 'unchecked', version: null, scope: 'task', agent: null, at: null }, 4).by, '')
  assert.equal(checkSentence(null, 4), null)
})
check('of what there is to know about the design of a task only the most urgent is said (T-543-29)', () => {
  const at = (design, designCheck, known) => designNotice({ design: { topic: 'D-001', version: 1, pinned: true, ...design }, designCheck: designCheck && { version: 1, ...designCheck } }, { current: 1, ...known })
  const said = (...args) => { const { text, action, tone } = at(...args) || {}; return text ? [text, action, tone] : null }
  const deviates = { result: 'deviates' }
  const matches = { result: 'matches' }
  const everything = { gone: true, kept: 3, failed: true, waits: true, current: 3, lostPart: 'x' }
  // From the most urgent one down, each time without the one before.
  assert.deepEqual(said({}, deviates, everything), ['Design file is missing', 'Last version', 'warn'])
  assert.deepEqual(said({}, deviates, { ...everything, gone: false }), ['Built differently', 'Compare', 'warn'])
  assert.deepEqual(said({}, matches, { ...everything, gone: false, waits: false }), ['Design may be out of date', 'Try again', 'warn'])
  assert.deepEqual(said({}, matches, { current: 3, lostPart: 'x' }), ['Design changed since start', 'See changes', 'warn'])
  assert.deepEqual(said({}, matches, { lostPart: 'x' }), ['“x” is no longer in the design', null, 'warn'])
  assert.deepEqual(said({}, matches), ['Matches the design', null, 'ok'])
  assert.deepEqual(said({}, { result: 'unchecked', version: null }), ['Not checked against the design', null, 'open'])
  assert.equal(said({}, null), null)
})
check('nothing is said about the design that is not known, or that does not matter yet', () => {
  const at = (design, designCheck, known) => designNotice({ design: { topic: 'D-001', version: 1, pinned: true, ...design }, designCheck: designCheck && { version: 1, ...designCheck } }, { current: 1, ...known })?.text ?? null
  assert.equal(at({ pinned: false }, null, { current: 3 }), null, 'nobody has taken it, and whoever does gets the newest version')
  assert.equal(at({}, null, { current: null }), null)
  assert.equal(at({}, { result: 'matches' }, { current: null }), 'Matched the design when it was checked')
  assert.equal(at({ pinned: false }, { result: 'matches' }, { current: 2 }), 'Matched the design when it was checked')
  const later = (status, designCheck) => designNotice({ status, design: { topic: 'D-001', version: 1, pinned: true }, designCheck }, { current: 3 })?.text ?? null
  assert.deepEqual(['in-progress', 'review', 'done'].map(status => later(status, { version: 1, result: 'matches' })), ['Design changed since start', 'Design changed since start', 'Matched the design when it was checked'])
  assert.equal(later('archived', { version: 1, result: 'matches' }), 'Matched the design when it was checked')
  assert.deepEqual(['done', 'archived'].map(status => later(status, null)), [null, null], 'what is over has nothing to say about a later version')
  // A part that is gone is no news to what is over, and does not hide that nobody compared it (T-543-26).
  const lost = (status, result) => designNotice({ status, design: { topic: 'D-001', version: 1, pinned: true }, designCheck: result && { version: null, result } }, { current: 1, lostPart: 'x' })?.text ?? null
  assert.deepEqual(['review', 'done', 'archived'].map(status => lost(status, 'unchecked')), ['“x” is no longer in the design', 'Not checked against the design', 'Not checked against the design'])
  assert.equal(lost('done', null), null)
  assert.equal(at({}, { result: 'matches', version: null }), 'Matched the design when it was checked')
  assert.equal(at({}, { result: 'matches', version: 2 }, { current: 2 }), 'Matches the design', 'also if the task holds an earlier one')
  assert.equal(comparedFrom({ design: { version: 1 }, designCheck: { result: 'matches', version: 2 } }), 2)
  assert.equal(at({}, null, { gone: true }), 'Design file is missing')
  assert.equal(designNotice({ design: { version: 1 }, designCheck: null }, { gone: true }).action, null, 'no version was kept')
  assert.equal(at({}, { result: 'deviates' }, { failed: true, read: false, waits: null }), 'Design cannot be loaded')
})
check('a deviation is said as long as it waits, also at a task that is open again; one that was decided asks for nothing', () => {
  const at = (designCheck, known) => { const { text, action } = designNotice({ design: { topic: 'D-001', version: 1, pinned: true }, designCheck }, { current: 2, ...known }) || {}; return [text, action] }
  assert.deepEqual(at(null, { waits: true }), ['Built differently', 'Compare'])
  assert.deepEqual(at({ result: 'deviates', version: 1 }, { waits: null }), ['Built differently', 'Compare'], 'not known: rather once too often')
  assert.deepEqual(at({ result: 'deviates', version: 1 }, { waits: false }), ['Built differently, already decided', null])
})
check('a topic is compared with the version that was checked last, never with one nobody checked', () => {
  const topic = { state: 'changed', version: 4, lastCheck: { result: 'matches', version: 3 } }
  assert.equal(lastChecked(topic), 3)
  assert.equal(lastChecked({ ...topic, state: 'building', lastCheck: { result: 'deviates', version: 3 } }), 3)
  assert.equal(lastChecked({ ...topic, state: 'building', lastCheck: { result: 'unchecked', version: 3 } }), null)
  assert.equal(lastChecked({ ...topic, lastCheck: { result: 'matches', version: null } }), null)
  assert.equal(lastChecked({ ...topic, state: 'checked' }), null, 'another number with the same text')
  assert.equal(lastChecked({ ...topic, state: 'done' }), null)
  assert.equal(lastChecked({ ...topic, version: 6, approval: { version: 5 } }), 5, 'or approved')
  assert.equal(lastChecked({ ...topic, version: 3, currentVersion: 5 }), 3)
  assert.equal(lastChecked({ ...topic, version: 3 }), null)
  assert.equal(lastChecked({ ...topic, lastCheck: null }), null)
})

check('going back knows the open task and a limited board, each only in its own project', () => {
  const at = { viewedProject: 'p', currentTab: 'tasks', design: null, openTask: { project: 'p', id: 'T-1' }, taskFilter: { project: 'p', only: 'no-topic' } }
  assert.deepEqual(placeOf(at), { project: 'p', tab: 'tasks', design: null, task: 'T-1', filter: at.taskFilter, scroll: null })
  const elsewhere = placeOf({ ...at, viewedProject: 'q' })
  assert.deepEqual([elsewhere.task, elsewhere.filter], [null, null])
  assert.equal(placeOf({ ...at, currentTab: 'files' }).filter, null)
})

const brief = parts => parts.map(part => (part.type === 'changed' ? [part.before, part.after] : part.lines.join('|')))
check('lines: what stayed, what went and what came', () => {
  assert.deepEqual(brief(diffLines('a\nb\nc', 'a\nx\nc\nd')), ['a', [['b'], ['x']], 'c', [[], ['d']]])
  assert.deepEqual(brief(diffLines(null, 'a\nb')), [[[], ['a', 'b']]])
  assert.deepEqual(brief(diffLines('a', null)), [[['a'], []]])
  assert.deepEqual(brief(diffLines('a  \r\nb', 'a\nb')), ['a|b'], 'line ends say nothing')
  assert.deepEqual(brief(diffLines('- a\n  - b', '- a\n    - b')), ['- a', [['  - b'], ['    - b']]], 'an indentation does')
  assert.deepEqual(brief(diffLines('a\n\nb', 'a\n\nnew\n\nb')), ['a|', [[], ['new']], 'b'])
})
check('lines: both texts can be read from the parts, whatever they are', () => {
  let seed = 11
  const random = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  const text = () => Array.from({ length: random(12) }, () => 'abc'[random(3)])
  for (let i = 0; i < 2000; i++) {
    const [a, b] = [text(), text()]
    const parts = diffLines(a.join('\n'), b.join('\n'))
    const read = side => parts.flatMap(part => (part.type === 'same' ? part.lines : part[side]))
    assert.deepEqual([read('before'), read('after')], [a, b])
    assert.deepEqual(foldSame(parts, 1).flatMap(part => (part.type === 'changed' ? part.after : part.lines)), b)
  }
})
check('words: only the ones that differ are marked, and nothing gets lost', () => {
  const { before, after } = diffWords('A loan lasts 14 days, see [a](#a).', 'A loan lasts 21 days, see [a](#b).')
  const marked = pieces => pieces.filter(({ changed }) => changed).map(({ text }) => text)
  assert.deepEqual([marked(before), marked(after)], [['14', 'a'], ['21', 'b']])
  assert.equal(after.map(({ text }) => text).join(''), 'A loan lasts 21 days, see [a](#b).')
  assert.equal(diffWords('Something else entirely.', 'No word of it stayed here'), null, 'then the marks would only be in the way')
  assert.equal(diffWords('x '.repeat(20000), 'y'), null)
})
check('long runs of the same lines fold, short ones stay', () => {
  const same = count => Array.from({ length: count }, (_, i) => `line ${i}`)
  const kinds = parts => parts.map(part => `${part.type} ${part.lines?.length ?? ''}`.trim())
  const between = count => foldSame(diffLines(['a', ...same(count), 'b'].join('\n'), ['x', ...same(count), 'y'].join('\n')))
  assert.deepEqual(kinds(between(5)), ['changed', 'same 5', 'changed'])
  assert.deepEqual(kinds(between(50)), ['changed', 'same 2', 'fold 46', 'same 2', 'changed'])
  assert.deepEqual(kinds(foldSame(diffLines([...same(50), 'a'].join('\n'), [...same(50), 'b'].join('\n')))), ['fold 48', 'same 2', 'changed'])
})
check('texts that have nothing in common are shown one after the other, without looking for long', () => {
  const lines = word => Array.from({ length: 30000 }, (_, i) => `${word} ${i}`)
  const parts = diffLines(['same', ...lines('a'), 'end'].join('\n'), ['same', ...lines('b'), 'end'].join('\n'))
  assert.deepEqual(parts.map(part => part.type), ['same', 'changed', 'same'])
  assert.equal(parts[1].after.length, 30000)
})

console.log(`\n${passed} passed`)
process.exitCode = 0
