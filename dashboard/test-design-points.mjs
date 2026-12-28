/**
 * T-543-17: what waits for the user, from the answers of the design API, without a
 * browser. See test-design-points-e2e.js for the list, the page and the answers.
 *
 * Run: node test-design-points.mjs
 */
import assert from 'node:assert/strict'
import { draftOf, keepDraft } from './src/state/drafts.mjs'
import { ageOf, chosenImages, earlierAnswers, imagesProblem, imagesSaid, isNewText, limitOf, openedImages, pointsOf, reportedBy, topicsOf, waitingIn, waitingSentence } from './src/utils/designPoints.mjs'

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
  assert.deepEqual([paths(), paths({ a: 'a2' }), paths({ a: null }), paths({ a: null, c: null }), paths({ a: 'gone', b: 'b1' })], [['a1', 'c1'], ['a2', 'c1'], ['c1'], [], ['b1', 'c1']])
  const said = (choice, of = point) => {
    const { gets, ...all } = imagesSaid(of, choice)
    assert.ok(gets ? all.taken.startsWith(`${gets} Earlier versions`) : !all.taken, 'the short words are the beginning of the long ones')
    return Object.values(all).filter(Boolean)
  }
  assert.deepEqual(said(), ['Update design', '“T b” keeps its image.', '“T a” and “T c” get the screenshots as their new images. Earlier versions keep the old ones.'])
  assert.deepEqual(said({ a: null }), ['Update design', '“T a” and “T b” keep their images.', '“T c” gets the screenshot as its new image. Earlier versions keep the old one.'])
  assert.deepEqual(said({ a: null, c: null }), ['Update design without screenshots', '“T a”, “T b” and “T c” keep their images.'])
  // Places are counted, also those with the same title. Five titles are named.
  const at = (...places) => ({ ...point, deviation: { ...point.deviation, screenshots: [shot('a1', 'a', { places })] } })
  assert.equal(imagesSaid(at('List', 'Loan', 'List')).taken, '“List” (2 places) and “Loan” get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSaid(at('1', '2', '3', '4', '5', '', '7')).taken, '“1”, “2”, “3”, “4”, “5” and 2 more places get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSaid(at('List', 'List')).taken, '“List” (2 places) get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSaid(at('1', '1', '2', '3', '4', '5', '6', '6')).taken, '“1” (2 places), “2”, “3”, “4”, “5” and 2 more places get the screenshot as their new image. Earlier versions keep the old one.')
  assert.equal(imagesSaid(at('')).taken, '“Untitled” gets the screenshot as its new image. Earlier versions keep the old one.')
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
  // Opened again, one that cannot be taken is not chosen, and neither is another one for it.
  assert.deepEqual(paths(lost), ['c1'])
  const { button, kept } = imagesSaid(at(shot('a1', 'a', false), { ...shot('a2', 'a'), title: 'List', places: ['List'] }))
  assert.deepEqual([button, kept], ['Update design without screenshots', '“List” keeps its image.'])
  // What somebody chose themselves stays, also if it cannot be taken now.
  assert.deepEqual(paths(lost, { a: 'a1' }), ['a1', 'c1'])
})
check('why the design cannot be updated with what is chosen, and what helps (T-543-23)', () => {
  const image = (title, state, path = 'x/y.png') => ({ title, state, path })
  assert.deepEqual(imagesProblem([image('List', 'ready')]), [])
  assert.deepEqual(imagesProblem([image('List', 'failed'), image('Loan', 'loading')]).join(' '), 'The screenshot of “List” cannot be shown. Try again at “Built”, or take its mark away to update the design without it.')
  assert.deepEqual(imagesProblem([image('A', 'replaced'), image(null, 'replaced')]).join(' '), 'The screenshots of “A” and y.png were replaced since the agent sent them. Try again at “Built”, or take their marks away to update the design without them.')
  assert.deepEqual(imagesProblem([image('List', 'no-place')]).join(' '), 'The screenshot of “List” has no place in the design any more. Take its mark away to update the design without it.')
  assert.deepEqual(imagesProblem([image('List', 'unusable')]).join(' '), 'The screenshot of “List” is there, but cannot be used for the design at the moment. Take its mark away to update the design without it.')
})
check('a screenshot the agent assigns to another image is not chosen for that by itself, and it is said (T-543-23)', () => {
  const shot = (path, of) => ({ path, of, title: `T ${of}`, places: [`T ${of}`], note: '', changed: false, usable: true })
  const at = (...screenshots) => pointsOf(topic('D-001', 'Loans', { deviations: [deviation(1, 'D-001', { screenshots })] })).deviations[0]
  const opened = openedImages(at(shot('a1', 'a')))
  const point = at(shot('a1', 'b'))
  const chosen = chosenImages(point, {}, openedImages(point, opened))
  assert.deepEqual(chosen.map(({ of, path, usable, moved }) => [of, path, usable, moved]), [['a', 'a1', false, { title: 'T b' }]])
  assert.equal(imagesProblem([{ ...chosen[0], state: 'moved' }]).join(' '), 'The screenshot chosen for “T a” belongs to “T b” now. Take its mark away, then choose again.')
  assert.equal(imagesSaid(point, {}, openedImages(point, opened)).taken, '', 'nothing gets it')
  // Opened again (T-543-26): it is chosen once, and what it was chosen for has no name any more.
  const again = chosenImages(point, { a: 'a1' })
  assert.deepEqual(again.map(({ of, title, moved }) => [of, title, moved]), [['a', null, { title: 'T b' }]])
  assert.equal(imagesProblem([{ ...again[0], state: 'moved' }]).join(' '), 'The screenshot chosen for another image belongs to “T b” now. Take its mark away, then choose again.')
  assert.deepEqual([imagesSaid(point, { a: 'a1' }).taken, imagesSaid(point, { a: 'a1' }).kept], ['', '“T b” keeps its image.'])
})
check('only images that still have a place stay, and one with the name of a changed one is another (T-543-23)', () => {
  const shot = (path, of, places) => ({ path, of, title: 'List', places, note: '', changed: !places.length, usable: Boolean(places.length) })
  const said = (...screenshots) => imagesSaid(pointsOf(topic('D-001', 'Loans', { deviations: [deviation(1, 'D-001', { screenshots })] })).deviations[0], { b: null })
  assert.equal(said(shot('a1', 'a', ['List']), shot('b1', 'b', ['List'])).kept, 'Another “List” keeps its image.')
  assert.equal(said(shot('a1', 'a', ['List']), shot('b1', 'b', ['Loan', 'List', 'List'])).kept, '“Loan” and another “List” (2 places) keep their images.')
  assert.deepEqual([said(shot('b1', 'b', [])).button, said(shot('b1', 'b', [])).kept], ['Update design without screenshot', ''])
})
check('an answer nobody knows the outcome of is named, and whether something else is chosen now (T-543-23)', () => {
  const shot = (path, of) => ({ path, of, title: `T ${of}`, places: [`T ${of}`], note: '', changed: false, usable: true })
  const [point] = pointsOf(topic('D-001', 'Loans', { deviations: [deviation(1, 'D-001', { screenshots: [shot('a1', 'a'), shot('b1', 'b')] })] })).deviations
  const [a, b] = [{ of: 'a', path: 'a1' }, { of: 'b', path: 'b1' }]
  const said = (request, now = {}, of = point) => { const { said: names, other, does } = earlierAnswers([request].flat(), now, of); return [names, other, does] }
  const again = 'Try again sends that one once more: nothing is entered twice.'
  const accept = { kind: 'accept', images: [a, b] }
  assert.deepEqual(said(accept, { chosen: [b, a] }), ['Your earlier answer was “Update design” with the screenshots for “T a” and “T b”.', false, again])
  assert.deepEqual(said(accept, { chosen: [a] }).slice(1), [true, 'The button sends that one again, without what you chose since.'])
  assert.deepEqual(said({ kind: 'accept' }, { chosen: [a], choice: { a: 'a1' } }), ['Your earlier answer was “Update design without screenshots”.', true, 'The button sends that one again, without what you chose since.'])
  // The agent sent another one meanwhile, or the file of the topic is gone: nobody chose anything (T-543-26).
  const own = { a: 'a1' }
  assert.deepEqual(said({ kind: 'accept', images: [a] }, { chosen: [a, b], choice: own }).slice(1), [true, 'The button sends that one again as it was, whatever is chosen now.'])
  assert.deepEqual(said({ kind: 'accept', images: [a] }, { chosen: [], choice: own }).slice(1), [true, 'The button sends that one again as it was, whatever is chosen now.'])
  assert.deepEqual(said({ kind: 'accept', images: [a] }, { chosen: [a, b], choice: { a: 'a1', b: 'b1' } })[2], 'The button sends that one again, without what you chose since.')
  assert.deepEqual(said(accept, { chosen: [a, b], kind: 'reopen' })[1], true, 'another answer is open')
  assert.deepEqual(said(accept, { chosen: [a, b], kind: 'reopen', text: 'No.' })[2], 'The button sends that one again, without what you typed here.')
  assert.equal(said({ kind: 'reopen', text: 'Fourteen\n days.' }, { kind: 'reopen', text: 'Fourteen\n days. ' })[1], false)
  assert.equal(said({ kind: 'reopen', text: 'Fourteen\n days.' })[0], 'Your earlier answer was “Keep design” with the reason “Fourteen days.”.')
  assert.equal(said({ kind: 'answer', text: 'x'.repeat(200) })[0], `Your earlier answer was “${'x'.repeat(59)}…”.`)
  assert.deepEqual(said([{ kind: 'confirm' }, { kind: 'decide', text: 'Three.' }], { kind: 'decide', text: 'Four.' }), ['Your earlier answers were “Confirm”, then “Decide differently” with “Three.”.', true, 'The button sends the last one again, without what you typed here.'])
  assert.deepEqual(said([]), ['', false, ''])
})
check('the names of earlier answers are short, and two different ones are told apart (T-543-26)', () => {
  const shot = (path, of, title) => ({ path, of, title, places: [title], note: '', changed: false, usable: true })
  const at = (...screenshots) => pointsOf(topic('D-001', 'Loans', { deviations: [deviation(1, 'D-001', { screenshots })] })).deviations[0]
  const said = (point, ...open) => earlierAnswers(open, {}, point).said
  const accept = (...shots) => ({ kind: 'accept', images: shots.map(({ of, path }) => ({ of, path })) })
  // Long titles, and many of them.
  const long = shot('a1', 'a', 'x'.repeat(490))
  assert.equal(said(at(long), accept(long)), `Your earlier answer was “Update design” with the screenshot for “${'x'.repeat(59)}…”.`)
  const many = Array.from({ length: 20 }, (_, i) => shot(`p${i}`, `o${i}`, `T${i}`))
  assert.equal(said(at(...many), accept(...many)), 'Your earlier answer was “Update design” with the screenshots for “T0”, “T1”, “T2”, “T3”, “T4” and 15 more places.')
  // Two screenshots for one image, also if one of them is not there any more.
  const [one, two] = [shot('s/list-1.png', 'a', 'List'), shot('s/list-2.png', 'a', 'List')]
  assert.equal(said(at(one, two), accept(one)), 'Your earlier answer was “Update design” with the screenshot for “List” (list-1.png).')
  assert.equal(said(at(two), accept(one), accept(two)), 'Your earlier answers were “Update design” with the screenshot for “List” (list-1.png), then “Update design” with the screenshot for “List” (list-2.png).')
  assert.equal(said(at(one), accept(one)), 'Your earlier answer was “Update design” with the screenshot for “List”.')
  const file = end => shot(`s/${'y'.repeat(90)}${end}.png`, 'a', 'List')
  const [, first, second] = /\((.*)\), then .*\((.*)\)/.exec(said(at(), accept(file('-1')), accept(file('-2'))))
  assert.ok(first !== second && first.length < 60, `${first}, ${second}`)
  // Texts that begin alike.
  const texts = (...words) => [...said({ deviation: null }, ...words.map(text => ({ kind: 'answer', text }))).matchAll(/“([^”]*)”/g)].map(([, name]) => name)
  const start = 'Only a volunteer may extend a loan, and whoever wants to keep a tool has to wait'
  assert.deepEqual(texts(`${start} two weeks for it.`, `${start} three weeks for it.`), ['Only a volunteer may… to wait two weeks for it.', 'Only a volunteer may… to wait three weeks for it.'])
  assert.deepEqual(texts(start, `${start}, or two.`), ['Only a volunteer may… as to wait', 'Only a volunteer may… as to wait, or two.'])
  assert.deepEqual(texts('Two weeks.', `${start}.`), ['Two weeks.', 'Only a volunteer may extend a loan, and whoever wants to ke…'])
  const far = [1, 2, 3].map(n => `${'z'.repeat(9000)}${n}${'z'.repeat(500)}`)
  assert.equal(new Set(texts(...far)).size, 3)
  assert.ok(texts(...far).every(name => name.length < 65))
})
check('a mark is kept without a text, and is forgotten before anything somebody typed (T-543-26)', () => {
  for (let i = 0; i < 29; i++) keepDraft('comment', `c${i}`, `Text ${i}`)
  keepDraft('answer', 'marked', { images: { a: null }, goesFirst: true })
  assert.ok(draftOf('answer', 'marked') && draftOf('comment', 'c0'))
  keepDraft('comment', 'c29', 'One more')
  assert.deepEqual([draftOf('answer', 'marked'), draftOf('comment', 'c0'), draftOf('comment', 'c29')], [null, 'Text 0', 'One more'])
})
check('a question has what explains it, from the same answer as the revision it is answered with (T-543-22)', () => {
  const { needs: [full, bare] } = waitingIn({ topics: [topic('D-001', 'Members', { openQuestions: [
    { id: 'who', text: 'Who?', details: 'About it.', recommended: 'Me.', cut: false, checksum: 'c1' }, { id: 'when', text: 'When?', details: '', recommended: null, cut: true },
  ] })] })
  assert.deepEqual([full.details, full.recommended, full.cut, full.revision], ['About it.', 'Me.', false, 'r-D-001'])
  assert.deepEqual([full.basis, bare.basis], ['c1', null])
  assert.deepEqual([bare.details, bare.recommended, bare.cut], ['', null, true])
})
check('what somebody answers has its images, and other images are noticed like another text (T-543-28)', () => {
  const image = path => ({ topic: 'D-001', path, title: path })
  const known = [{ path: 'a.png', size: 5, replaced: true }]
  const point = images => waitingIn({ topics: [topic('D-001', 'Members', {
    images: known, openQuestions: [{ id: 'who', text: 'Who?', details: '', recommended: null, cut: false, checksum: 'c1', ...images }], assumptions: [{ id: 'assumption-1', text: 'One.', ...images }],
  })] })
  const { needs: [question], assumed: [assumption] } = point({ images: [image('a.png'), { ...image('a.png'), topic: 'D-002' }], moreImages: 3 })
  assert.deepEqual([question.images, question.moreImages], [[{ ...image('a.png'), size: 5, replaced: true }, { ...image('a.png'), topic: 'D-002' }], 3], 'what is known of a file is that of its own topic')
  assert.deepEqual(assumption.images, question.images)
  const none = point({})
  assert.deepEqual([none.needs[0].images, none.needs[0].moreImages, none.needs[0].basis], [[], 0, 'c1'], 'without images everything is as before')
  const other = point({ images: [image('b.png')] })
  assert.deepEqual([question.basis === other.needs[0].basis, isNewText(question.basis, other.needs[0].basis), isNewText('c1', other.needs[0].basis), isNewText('c2|x', other.needs[0].basis)], [false, false, false, true])
  assert.notEqual(assumption.basis, other.assumed[0].basis)
  assert.notEqual(assumption.basis, none.assumed[0].basis)
})
check('an assumption is named without its links (T-543-26)', () => {
  const about = more => pointsOf(topic('D-001', 'Members', { assumptions: [{ id: 'assumption-1', ...more }] })).assumptions[0].about
  assert.equal(about({ text: 'One.\n- shows: [List](#list)', said: 'One.' }), 'One.')
  assert.equal(about({ text: 'As in [the list](D-002#list) and ![x](a.png).' }), 'As in the list and x.')
  assert.equal(about({ text: 'Seven [days] (or so).' }), 'Seven [days] (or so).')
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
