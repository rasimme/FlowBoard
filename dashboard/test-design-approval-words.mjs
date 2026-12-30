/**
 * T-576: what is said before somebody approves a design topic, what an answer means, and
 * where it waits. Without a browser: every view takes it from these modules.
 *
 * Run: node test-design-approval-words.mjs
 */
import assert from 'node:assert/strict'
import { waitingSentence } from './src/utils/designPoints.mjs'
import { stageOf } from './src/utils/designStage.mjs'
import { approvalInShort, approvalOf, approvalsIn, approvedSaid, LEFT_ALONE_MS, OFF_KEY, offPoint } from './src/utils/topicApproval.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const at = '2026-03-14T09:00:00.000Z'
const task = (id, more) => ({ id, title: `Task ${id}`, ...more })
const matches = { version: 3, result: 'matches', task: null, agent: 'reviewer', at, note: 'Test 7.' }
const topic = (state, more = {}) => ({
  id: 'D-001', title: 'Loans', file: 'design/D-001-loans.md', revision: 'r1', version: 3, interpreted: true, state,
  openQuestions: [], assumptions: [], deviations: [], images: [], lastCheck: null, approval: null,
  work: { review: [task('T-1'), task('T-2')], open: [], sendBack: [task('T-2'), task('T-1')] }, ...more,
})
const all = said => approvalInShort(said).join(' ')

await check('a compared topic: who compared it, what came out, and which tasks are approved with it', () => {
  const said = approvalOf(topic('checked', { lastCheck: matches }))
  assert.deepEqual([said.head, said.title, said.canApprove, said.canWithdraw, said.note], ['Checked, waiting for you', 'Does the result look good?', true, false, 'Test 7.'])
  assert.deepEqual(approvalInShort(said), [
    'The result was compared with the whole topic by reviewer on 14 Mar 2026: it matches.',
    'Its note: Test 7.',
    'Looks good also approves 2 tasks in review: “Task T-1” (T-1), “Task T-2” (T-2).',
  ])
  assert.deepEqual(said.request, { expectedRevision: 'r1', tasks: ['T-1', 'T-2'] }, 'exactly what is said')
  assert.deepEqual(approvalOf(topic('checked', { lastCheck: matches, work: { ...topic('checked').work, seen: 'w1' } })).request, { expectedRevision: 'r1', tasks: ['T-1', 'T-2'], expectedWork: 'w1' }, 'with what the work looked like')
  const deviates = { lastCheck: { ...matches, result: 'deviates' } }
  assert.match(all(approvalOf(topic('checked', { ...deviates, deviations: [{ id: 7, task: { id: 'T-1', title: 'T' } }] }))), /: it differs\./)
  assert.match(all(approvalOf(topic('checked', deviates))), /: it differed, and you have accepted what was built\./)
})
await check('who approved is said, also that nobody said it; of whoever sits at the dashboard there is nothing to say', () => {
  const by = name => approvalOf(topic('done', { approval: { version: 3, by: name, at, compared: true } })).said[0]
  assert.deepEqual([by('alice'), by('human'), by(null)], ['Version 3 was approved on 14 Mar 2026 by alice.', 'Version 3 was approved on 14 Mar 2026.', 'Version 3 was approved on 14 Mar 2026, but nobody said by whom.'])
})
await check('without a comparison, or after an old one, that is said', () => {
  const never = approvalOf(topic('built'))
  assert.deepEqual([never.head, never.canApprove], ['Built, not checked', true])
  assert.match(all(never), /^Nobody has compared the result with the whole topic yet\./)
  assert.match(all(approvalOf(topic('built', { lastCheck: { ...matches, result: 'unchecked' } }))), /^Nobody has compared/)
  assert.match(all(approvalOf(topic('built', { lastCheck: matches }))), /in version 3\. Since then the topic or its tasks have changed, so that does not count any more/)
  assert.equal(approvalOf(topic('built', { lastCheck: matches })).note, '', 'nor does its note')
  assert.match(all(approvalOf(topic('done', { approval: { version: 3, by: 'human', at, compared: false } }))), /^Version 3 was approved on 14 Mar 2026\. Nobody had compared the result with the whole topic before that\./)
})
await check('what stays as it is, is named with the reason, and what is open with its number', () => {
  const said = approvalOf(topic('checked', {
    lastCheck: matches, openQuestions: [{ id: 'who', text: 'Who?' }], assumptions: [{ id: 'a', text: 'One.' }],
    work: { review: [], open: [task('T-3', { status: 'backlog', blocked: false }), task('T-4', { status: 'review', blocked: true })], sendBack: [] },
  }))
  assert.deepEqual(approvalInShort(said).slice(2), [
    'No task is in review, so no task changes.',
    '2 tasks stay as they are: “Task T-3” (T-3), backlog; “Task T-4” (T-4), blocked.',
    'Still open on this topic: 1\u00a0question, 1\u00a0assumption to confirm. Your approval does not answer that.',
  ])
  assert.match(all(approvalOf(topic('built', { interpreted: false }))), /cannot say whether something is still open/)
  const work = { review: [], sendBack: [task('T-1')], open: [task('T-5', { status: 'review', blocked: false, left: ['T-5-1'] })], dropped: [task('T-6')] }
  assert.deepEqual(approvalInShort(approvalOf(topic('checked', { lastCheck: matches, work }))).slice(3), [
    '1 task stays as it is: “Task T-5” (T-5), in review, but not all of its parts are finished.',
    '1 task was archived without being finished.',
  ])
  assert.equal(approvalOf(topic('done', { work, approval: { version: 3, by: 'human', at, compared: true } })).droppedSaid, '', 'only before the approval')
})
await check('while somebody works there is nothing to approve; with something left for later there is', () => {
  const open = (status, sendBack = [task('T-1')]) => topic('building', { work: { review: [], open: [task('T-3', { status, blocked: false })], sendBack } })
  assert.equal(approvalOf(open('in-progress')), null)
  assert.equal(approvalOf(open('backlog', [])), null, 'nothing is built')
  assert.equal(approvalOf(open('backlog')).canApprove, true)
  assert.equal(approvalOf(topic('draft', { work: { review: [], open: [], sendBack: [] } })), null)
  // An approval that does not count any more can still be seen.
  const before = approvalOf({ ...open('in-progress'), approval: { version: 2, by: 'alice', at, compared: true } })
  assert.deepEqual([before.canApprove, before.canWithdraw, before.said], [false, false, ['Version 2 was approved on 14 Mar 2026 by alice. Since then the topic or its tasks have changed.']])
})
await check('a change after the approval is said; an earlier text and one without a file have nothing to approve', () => {
  const said = approvalOf(topic('changed', { version: 4, approval: { version: 3, by: 'human', at, compared: true } }))
  assert.deepEqual([said.head, said.canApprove, said.said[0]], ['Changed since approval', true, 'Version 3 was approved on 14 Mar 2026. Since then the topic or its tasks have changed.'])
  for (const more of [{ currentVersion: 4 }, { file: null }, { revision: null }, { work: undefined }]) assert.equal(approvalOf(topic('built', more)), null, JSON.stringify(more))
  assert.equal(approvalOf(null), null)
})
await check('a task whose id is shared is named by its title only', () => {
  assert.match(all(approvalOf(topic('built', { work: { review: [task('T-1.dup_a', { title: 'Lend' })], open: [], sendBack: [] } }))), /1 task in review: “Lend”\./)
})
const now = Date.parse('2026-03-20T12:00:00.000Z')
const builtAgo = (minutes, more = {}) => topic('built', { work: { ...topic('built').work, workedAt: new Date(now - minutes * 60000).toISOString() }, ...more })
await check('compared topics wait for the user, last on the stage, and are counted', () => {
  const later = { ...matches, at: '2026-03-15T09:00:00.000Z' }
  const topics = [topic('checked', { id: 'D-002', lastCheck: later }), builtAgo(10, { id: 'D-003' }), topic('done', { id: 'D-004' }), topic('checked', { lastCheck: matches, assumptions: [{ id: 'a', text: 'One.' }] })]
  assert.deepEqual(approvalsIn({ topics }, now).map(({ topic: id }) => id), ['D-001', 'D-002'], 'the oldest comparison first')
  const { kind, items } = stageOf({ topics }, now)
  assert.deepEqual([kind, items.map(({ id }) => id)], ['waiting', ['D-001 assumption:a', 'D-001 approval', 'D-002 approval']])
  assert.equal(waitingSentence({ needs: [], approvals: approvalsIn({ topics }, now), assumed: [] }), '2\u00a0topics to approve')
  const [one, other] = [matches, later].map(lastCheck => approvalsIn({ topics: [topic('checked', { lastCheck })] })[0].basis)
  assert.notEqual(one, other, 'another comparison is something else to decide')
  assert.deepEqual(approvalsIn(undefined), [])
})
await check('one that is built and that nobody compares waits after half an hour, behind those that were compared', () => {
  const waits = (entry, at = now) => approvalsIn({ topics: [entry] }, at).length
  assert.deepEqual([0, 29, 30, 5000].map(minutes => waits(builtAgo(minutes))), [0, 0, 1, 1])
  assert.deepEqual([waits(builtAgo(0), now + LEFT_ALONE_MS - 1), waits(builtAgo(0), now + LEFT_ALONE_MS)], [0, 1], 'the time goes on')
  assert.equal(waits(topic('built')), 1, 'nobody knows since when: long ago')
  const only = more => waits(builtAgo(90, { work: { review: [], open: [], sendBack: [], dropped: [task('T-6')], ...more } }))
  assert.deepEqual([only({}), only({ sendBack: [task('T-1')] }), only({ review: [task('T-1')] })], [0, 1, 1], 'not if every task was archived without being finished')
  for (const state of ['building', 'changed', 'done', 'draft']) assert.equal(waits(builtAgo(90, { state })), 0, state)
  const topics = [builtAgo(40, { id: 'D-001' }), builtAgo(90, { id: 'D-002' }), topic('checked', { id: 'D-003', lastCheck: matches })]
  const found = approvalsIn({ topics }, now)
  assert.deepEqual(found.map(({ topic: id, late }) => [id, late]), [['D-003', false], ['D-002', true], ['D-001', true]])
  assert.match(found[1].about, /is built, but not checked\. Does it look good\?$/)
  assert.match(all(approvalOf(found[1].entry)), /^Nobody has compared the result with the whole topic yet\./)
})
await check('on the stage it takes the place of nothing that matters more', () => {
  const news = { isNew: true, from: null, to: 1, at }
  const left = builtAgo(40, { id: 'D-001' })
  const show = (...topics) => { const { kind, items } = stageOf({ topics }, now); return [kind, items.map(({ id }) => id)] }
  assert.deepEqual(show(left, builtAgo(1, { id: 'D-002', openQuestions: [{ id: 'who', text: 'Who?' }] })), ['waiting', ['D-002 question:who', 'D-001 approval']], 'behind what waits')
  assert.deepEqual(show(left, builtAgo(1, { id: 'D-002', news })), ['news', ['D-002 news']], 'after the news')
  assert.deepEqual(show(left, builtAgo(1, { id: 'D-002', prototypes: [{ path: 'x.html', title: 'X', since: at, problem: null }] })), ['waiting', ['D-001 approval']], 'before a prototype, which waits for nobody')
})
await check('what was done is said, and what is wrong is a point like the others', () => {
  assert.equal(approvedSaid('Loans', { approved: ['T-1'] }), '“Loans” is done. 1 task is approved.')
  assert.equal(approvedSaid('Loans', { approved: ['T-1', 'T-2'] }), '“Loans” is done. 2 tasks are approved.')
  assert.equal(approvedSaid('Loans'), '“Loans” is done.')
  assert.equal(approvedSaid('Loans', { repeated: true }), '“Loans” was approved already.')
  const point = offPoint(topic('checked'), 'T-2')
  assert.deepEqual([point.key, point.target, point.topic], [OFF_KEY, 'T-2', 'D-001'])
})

// What is sent, and what an answer means. The requests need a window with the way to FlowBoard.
const asked = []
let answer = null
globalThis.window = { appState: { viewedProject: 'elsewhere' }, setTimeout, clearTimeout, location: { search: '' }, addEventListener() {}, removeEventListener() {} }
globalThis.document = { querySelector: () => null }
globalThis.fetch = async (url, options) => { asked.push([String(url), JSON.parse(options.body)]); return answer() }
const reply = (status, body) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const { approvalProblem, approvalState, approveTopic, withdrawApproval } = await import('./src/utils/approvalRequests.mjs')
const { onReread } = await import('./src/utils/designAnswers.mjs')

await check('exactly what was said is sent, and the views read the topic again', async () => {
  const heard = []
  const off = onReread((...where) => heard.push(where))
  answer = reply(200, { ok: true, approved: ['T-1', 'T-2'] })
  const done = await approveTopic('p', topic('checked', { lastCheck: matches }))
  assert.deepEqual(done.approved, ['T-1', 'T-2'])
  assert.match(asked[0][0], /\/api\/projects\/p\/design\/D-001\/approval$/)
  assert.deepEqual(asked[0][1], { expectedRevision: 'r1', tasks: ['T-1', 'T-2'], actor: 'human' })
  assert.deepEqual([heard, approvalState('p', 'D-001')], [[['p', 'D-001']], { sending: null, problem: null }])
  assert.equal(await approveTopic('p', topic('done')), null, 'nothing to approve, nothing sent')
  assert.equal(asked.length, 1)
  await withdrawApproval('p', topic('done'))
  assert.match(asked[1][0], /\/approval\/withdraw$/)
  off()
})
await check('while one is on its way there is no second one', async () => {
  let go
  answer = () => new Promise((resolve) => { go = () => resolve(reply(200, { ok: true, approved: [] })()) })
  const first = approveTopic('p', topic('built'))
  const count = asked.length
  assert.equal(approvalState('p', 'D-001').sending, 'approve')
  assert.equal(await approveTopic('p', topic('built')), null)
  assert.equal(asked.length, count)
  await new Promise((resolve) => { const wait = () => (go ? resolve() : setTimeout(wait, 1)); wait() })
  go()
  await first
  assert.equal(approvalState('p', 'D-001').sending, null)
})
await check('whatever goes wrong, somebody reads what happened and what to do', async () => {
  const text = 'Approved so far: T-1. T-2 could not be approved, and the topic is not approved yet. Send the request again: it goes on from there'
  answer = reply(503, { error: text, code: 'APPROVAL_NOT_FINISHED', approved: ['T-1'], left: ['T-2'] })
  assert.equal(await approveTopic('p', topic('built')), null)
  assert.deepEqual(approvalState('p', 'D-001').problem, { title: 'Not finished yet', text: `${text}.` })
  for (const code of ['APPROVAL_CHANGED', 'TOPIC_REVISION_CONFLICT']) assert.match(approvalProblem(409, { code, error: 'x' }, 'approve').title, /have changed meanwhile/)
  for (const [status, body] of [[0, null], [502, { error: 'Bad gateway' }], [500, null]]) assert.match(approvalProblem(status, body, 'approve').title, /^Nobody knows yet whether this was approved/)
  assert.deepEqual(approvalProblem(404, { error: 'Topic not found', code: 'TOPIC_NOT_FOUND' }, 'approve'), { title: 'Nothing was approved', text: 'Topic not found.' })
  assert.equal(approvalProblem(409, { error: 'x', code: 'NOT_APPROVED' }, 'withdraw'), null, 'that is what was wanted')
  answer = () => { throw new TypeError('offline') }
  assert.equal(await approveTopic('p', topic('built')), null)
  assert.match(approvalState('p', 'D-001').problem.text, /Try again: nothing is approved twice/)
})

console.log(`\n${passed} passed, 0 failed`)
process.exitCode = 0
