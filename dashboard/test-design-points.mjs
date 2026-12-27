/**
 * T-543-17: what waits for the user, from the answers of the design API, without a
 * browser. See test-design-points-e2e.js for the list, the page and the answers.
 *
 * Run: node test-design-points.mjs
 */
import assert from 'node:assert/strict'
import { ageOf, chosenImages, imagesProblem, imagesSentence, limitOf, openedImages, pointsOf, reportedBy, topicsOf, waitingIn, waitingSentence } from './src/utils/designPoints.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const deviation = (id, topic, more = {}, task = {}) => ({
  id, topic, version: 2, scope: 'task', element: null, agent: 'worker', at: '2026-03-10T10:00:00.000Z', note: 'Other.',
  task: { id: 'T-7', title: 'Lend a tool', status: 'review', sharesId: false, ...task }, finished: true, keptClosed: null, ...more,
})
const topic = (id, title, more = {}) => ({ id, title, revision: `r-${id}`, openQuestions: [], assumptions: [], deviations: [], ...more })

check('needs are deviations, the newest first whatever their topic, then the questions; assumptions stand apart', () => {
  const { needs, assumed } = waitingIn({
    topics: [
      topic('D-001', 'Members', { openQuestions: [{ id: 'who', text: 'Who?' }], deviations: [deviation(4, 'D-001')], assumptions: [{ id: 'assumption-1', text: 'One.' }] }),
      topic('D-002', 'Loans', { openQuestions: [{ id: 'when', text: 'When?' }, { id: 'x', text: '' }], deviations: [deviation(9, 'D-002')] }),
    ],
    deviations: [deviation(6, 'D-007')],
  })
  assert.deepEqual(needs.map(({ topic: of, key }) => [of, key]), [['D-002', 'deviation:9'], ['D-007', 'deviation:6'], ['D-001', 'deviation:4'], ['D-001', 'question:who'], ['D-002', 'question:when'], ['D-002', 'question:x']])
  assert.deepEqual(needs.map(({ about }) => about), ['T-7 built something different', 'T-7 built something different', 'T-7 built something different', 'Who?', 'When?', 'Untitled'])
  assert.deepEqual(assumed.map(({ target, revision, topicTitle }) => [target, revision, topicTitle]), [['assumption-1', 'r-D-001', 'Members']])
  assert.deepEqual(topicsOf([...needs, ...assumed]), ['Loans', 'D-007, its file is gone', 'Members'])
  assert.deepEqual(waitingIn(undefined), { needs: [], assumed: [] })
})
check('each image of the design gets the first usable screenshot, unless somebody chose another one or none (T-543-23)', () => {
  const shot = (path, of, more = {}) => ({ path, of, title: `T ${of}`, places: [`T ${of}`], note: '', changed: false, usable: true, ...more })
  const screenshots = [shot('a1', 'a'), shot('a2', 'a'), shot('b1', 'b', { usable: false, changed: true }), shot('c1', 'c'), shot('x', null, { usable: false })]
  const [point] = pointsOf(topic('D-001', 'Loans', { images: [{ path: 'a' }], deviations: [deviation(1, 'D-001', { screenshots })] })).deviations
  const paths = choice => chosenImages(point, choice).map(({ path }) => path)
  assert.deepEqual([paths(), paths({ a: 'a2' }), paths({ a: null }), paths({ a: null, c: null }), paths({ a: 'gone', b: 'b1' })], [['a1', 'c1'], ['a2', 'c1'], ['c1'], [], ['c1']])
  assert.equal(imagesSentence(point), '“T a” and “T c” get the screenshots as their new images. Earlier versions keep the old ones. “T b” keeps its image.')
  assert.equal(imagesSentence(point, { a: null }), '“T c” gets the screenshot as its new image. Earlier versions keep the old one. “T a” and “T b” keep their images.')
  assert.equal(imagesSentence(point, { a: null, c: null }), 'Its images stay.')
  // Places are counted, also those with the same title. Five titles are named.
  const at = (...places) => ({ ...point, deviation: { ...point.deviation, screenshots: [shot('a1', 'a', { places })] } })
  assert.equal(imagesSentence(at('List', 'Loan', 'List')), '“List” (2 places) and “Loan” get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSentence(at('1', '2', '3', '4', '5', '', '7')), '“1”, “2”, “3”, “4”, “5” and 2 more places get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSentence(at('List', 'List')), '“List” (2 places) get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSentence(at('1', '1', '2', '3', '4', '5', '6', '6')), '“1” (2 places), “2”, “3”, “4”, “5” and 2 more places get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSentence(at('')), '“Untitled” gets the screenshot as its new image. Earlier versions keep the old one.')
  assert.equal(point.hasImages, true)
  // Without a file there is no design to update, and an older server sends no screenshots.
  assert.deepEqual([chosenImages({ ...point, accept: false }), chosenImages(pointsOf(topic('D-001', 'Loans', { deviations: [deviation(1, 'D-001')] })).deviations[0])], [[], []])
})
check('what is chosen beforehand is settled when somebody opens a deviation: nothing takes its place by itself (T-543-23)', () => {
  const shot = (path, of, usable = true) => ({ path, of, title: `T ${of}`, places: usable ? [`T ${of}`] : [], note: '', changed: false, usable })
  const at = (...screenshots) => pointsOf(topic('D-001', 'Loans', { deviations: [deviation(1, 'D-001', { screenshots })] })).deviations[0]
  const paths = (point, choice, opened) => chosenImages(point, choice, opened).map(({ path }) => path)
  const opened = openedImages(at(shot('a1', 'a'), shot('a2', 'a')))
  const lost = at(shot('a1', 'a', false), shot('a2', 'a'), shot('c1', 'c'))
  const later = openedImages(lost, opened)
  assert.deepEqual([paths(lost, {}, later), paths(lost, { a: 'a2' }, later), paths(lost, { a: null }, later)], [['a1', 'c1'], ['a2', 'c1'], ['c1']], 'it stays chosen, and only what is new is added')
  // Opened again, one that cannot be taken is not chosen, and neither is another one for it, nor what was chosen of it.
  assert.deepEqual([paths(lost), paths(lost, { a: 'a1' })], [['c1'], ['c1']])
  assert.equal(imagesSentence(at(shot('a1', 'a', false), shot('a2', 'a'))), 'Its image stays.')
})
check('why the design cannot be updated with what is chosen, and what helps (T-543-23)', () => {
  const image = (title, state, path = 'x/y.png') => ({ title, state, path })
  assert.deepEqual(imagesProblem([image('List', 'ready')]), [])
  assert.deepEqual(imagesProblem([image('List', 'failed'), image('Loan', 'loading')]).join(' '), 'The screenshot of “List” cannot be shown. Try again at the image, or take its mark away to update the design without it.')
  assert.deepEqual(imagesProblem([image('A', 'replaced'), image(null, 'replaced')]).join(' '), 'The screenshots of “A” and y.png were replaced since the agent sent them. Try again at the images, or take their marks away to update the design without them.')
  assert.deepEqual(imagesProblem([image('List', 'no-place')]).join(' '), 'The screenshot of “List” has no place in the design any more. Take its mark away to update the design without it.')
})
check('a question has what explains it, from the same answer as the revision it is answered with (T-543-22)', () => {
  const { needs: [full, bare] } = waitingIn({ topics: [topic('D-001', 'Members', { openQuestions: [
    { id: 'who', text: 'Who?', details: 'About it.', recommended: 'Me.', cut: false, checksum: 'c1' }, { id: 'when', text: 'When?', details: '', recommended: null, cut: true },
  ] })] })
  assert.deepEqual([full.details, full.recommended, full.cut, full.revision], ['About it.', 'Me.', false, 'r-D-001'])
  assert.deepEqual([full.basis, bare.basis], ['c1', null])
  assert.deepEqual([bare.details, bare.recommended, bare.cut], ['', null, true])
})
check('what waits in a sentence: each kind with its number, none that is not there (T-543-19)', () => {
  const says = (needs, assumed, left) => waitingSentence({ needs: needs.map(type => ({ type })), assumed: Array(assumed).fill({}), left })
  assert.equal(says([], 0), '')
  assert.equal(says(['question', 'deviation', 'question'], 10).replaceAll('\u00a0', ' '), '1 deviation from the design, 2 questions, 10 assumptions to confirm')
  assert.equal(says([], 1), '1\u00a0assumption to confirm', 'a number stays with its word')
  assert.equal(says(['question'], 0, 2).replaceAll('\u00a0', ' '), '2 answers not settled, 1 question')
})
check('which answers there are follows from the topic and the task', () => {
  const answers = (more, of = topic('D-001', 'Members')) => {
    const [point] = waitingIn(of ? { topics: [{ ...of, deviations: [deviation(1, 'D-001', more)] }] } : { deviations: [deviation(1, 'D-001', more)] }).needs
    return [point.accept, point.reopen, point.working, limitOf(point)]
  }
  assert.deepEqual(answers({}), [true, true, false, null])
  assert.deepEqual(answers({ finished: false }), [true, true, true, null])
  assert.deepEqual(answers({ keptClosed: 'trash' }), [true, false, false, 'T-7 is in the trash, so it cannot go back to work.'])
  assert.deepEqual(answers({ keptClosed: 'archive' }), [true, false, false, 'T-7 is archived together with its parent task, so it cannot go back to work.'])
  assert.deepEqual(answers({}, null), [false, true, false, 'The file of D-001 is gone, so there is no design to update.'])
  assert.match(answers({ keptClosed: 'trash' }, null)[3], /^Neither answer is possible: T-7 is in the trash, and the file of D-001 is gone\./)
})
check('a task whose id is shared is named by its title', () => {
  const [point] = pointsOf(topic('D-001', 'Members', { deviations: [deviation(1, 'D-001', { keptClosed: 'trash' }, { id: 'T-7.dup_0123456789abcdef', sharesId: true })] })).deviations
  assert.equal(point.about, '“Lend a tool” built something different')
  assert.ok(!/dup_|T-7/.test(point.about + limitOf(point)))
})
check('age in days of the calendar, a date once that says more', () => {
  const now = new Date(2026, 2, 10, 0, 30).getTime()
  const at = (...when) => new Date(2026, ...when).toISOString()
  assert.deepEqual([at(2, 10, 0, 10), at(2, 9, 23, 50), at(2, 6, 12), at(0, 5, 12), at(2, 10, 9)].map(when => ageOf(when, now)), ['today', 'yesterday', '4 days ago', '5 Jan 2026', 'today'])
  assert.equal(ageOf(null, now), '')
  assert.equal(reportedBy(deviation(1, 'D-001', { at: at(2, 9, 12) }), now), 'Reported by worker yesterday. Compared with version 2')
  assert.equal(reportedBy(deviation(1, 'D-001', { at: at(2, 9, 12), scope: 'topic', agent: null, version: null }), now), 'Reported yesterday. The whole topic was compared')
})

console.log(`\n${passed} passed`)
process.exitCode = 0
