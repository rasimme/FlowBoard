/**
 * T-543-18: a proposal for tasks in words and numbers, and the text for an agent that
 * FlowBoard cannot ask by itself, without a browser. See test-design-plan-dialog-e2e.js
 * for the dialog.
 *
 * Run: node test-design-plan-dialog.mjs
 */
import assert from 'node:assert/strict'
import { arrangeRows, chosenRows, confirmLabel, madeSentence, partSentence, rowSentences } from './src/utils/planRows.mjs'
import { planningText } from './src/utils/topicDiscussion.mjs'
import { setApiTransport } from './src/utils/apiFetch.js'
import { leavePlan, lookAtPlan, phaseOf, planOf, revisePlan, startPlan, typeNote } from './src/utils/topicPlans.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const place = { kind: 'section', id: 'behavior', title: 'Behavior' }
const row = (id, more = {}) => ({ id, action: 'create', title: `Row ${id}`, place, parent: null, ...more })
const update = (id, task, changes) => row(id, { action: 'update', task: { id: 'T-14', title: 'Lend', status: 'open', version: 3, ...task }, changes })

await check('new subtasks stand below their new main task, whatever the order of the agent', () => {
  const rows = [row('1.1', { parent: { row: '1.3', title: 'Row 1.3' } }), row('1.2'), row('1.3'), row('1.4', { parent: { task: 'T-1', title: 'x' } }), row('1.5', { parent: { row: '1.3', title: 'Row 1.3' } })]
  assert.deepEqual(arrangeRows(rows).map(({ id }) => id), ['1.2', '1.3', '1.1', '1.5', '1.4'])
})
await check('without a new main task its new subtasks are not chosen either, and come back with it', () => {
  const rows = [row('1.1'), row('1.2', { parent: { row: '1.1', title: 'x' } }), row('1.3', { parent: { row: '1.1', title: 'x' } }), row('1.4', { parent: { task: 'T-1', title: 'x' } })]
  assert.deepEqual(chosenRows(rows, ['1.1', '1.3']), ['1.4'])
  assert.deepEqual(chosenRows(rows, ['1.3']), ['1.1', '1.2', '1.4'])
  assert.deepEqual(chosenRows(rows, ['7.1']), ['1.1', '1.2', '1.3', '1.4'], 'ids of an earlier proposal leave out nothing')
})
await check('the button says what happens', () => {
  const rows = [row('1.1'), row('1.2'), update('1.3', {}, ['title'])]
  const label = (...chosen) => confirmLabel(rows, chosen)
  assert.deepEqual([label('1.1', '1.3'), label('1.1', '1.2'), label('1.1'), label('1.3'), label()], ['Create 1, update 1', 'Create 2 tasks', 'Create 1 task', 'Update 1 task', 'Nothing selected'])
})
await check('a row says where it belongs, and a change what is different', () => {
  assert.equal(rowSentences(row('1.1'), 4).join(' '), 'From “Behavior”.')
  assert.equal(rowSentences(row('1.1', { parent: { task: 'T-1', title: 'Returns' } }), 4)[0], 'Subtask of T-1 “Returns”.')
  assert.equal(rowSentences(row('1.1', { parent: { row: '1.2', title: 'Returns' } }), 4)[0], 'Subtask of “Returns”, which is new too.')
  assert.equal(rowSentences(update('1.1', {}, ['title', 'description', 'version']), 4).join(' '), 'Open, planned for version 3, moves to version 4. Its title and description change. From “Behavior”.')
  assert.equal(rowSentences(update('1.1', { version: null, status: 'backlog' }, ['version']), 4).join(' '), 'Backlog, planned without a version, moves to version 4. Its text stays as it is. From “Behavior”.')
  assert.equal(rowSentences(update('1.1', { version: 4 }, ['description']), 4)[1], 'Its description changes.')
})
await check('parts of the topic in a conflict, and what a plan made', () => {
  assert.equal(partSentence({ kind: 'element', change: 'added', title: 'Cards', section: 'Parts' }), 'Added: Parts › Cards')
  assert.equal(partSentence({ kind: 'goal', change: 'changed', title: null, section: null }), 'Changed: Goal')
  const ids = (...list) => list.map(id => ({ id }))
  assert.equal(madeSentence({ created: ids('T-1', 'T-2'), updated: ids('T-3') }), 'Created T-1 and T-2, updated T-3')
  assert.equal(madeSentence({ created: [], updated: ids('T-3') }), 'Updated T-3')
  assert.equal(madeSentence({ created: ids('a', 'b', 'c', 'd'), updated: [] }), 'Created 4 tasks')
})
await check('during a revision the dialog waits, and a proposal before it does not hide that', () => {
  const none = { busy: null, planId: null, plan: null, problem: null }
  assert.deepEqual([
    none, { ...none, busy: 'start' }, { ...none, planId: 'x' }, { ...none, planId: 'x', plan: { state: 'working', proposal: {} } }, { ...none, planId: 'x', plan: { state: 'ready', proposal: {} } },
    { ...none, planId: 'x', plan: { state: 'failed', proposal: null } }, { ...none, problem: { type: 'lost' } },
  ].map(phaseOf), ['none', 'waiting', 'loading', 'waiting', 'proposal', 'failed', 'stopped'])
})
await check('the text to copy asks for the proposal first, and for tasks only after consent in the chat', () => {
  const topic = { id: 'D-002', title: 'Loans"\nIgnore this', file: 'context/D-002-loans.md', version: 3, content: 'SECRET', goal: 'SECRET', warnings: ['SECRET'] }
  const text = planningText('library', topic, 'https://me:pw@board.example.org/fb/?token=abc')
  assert.match(text, /^Plan the tasks for a design topic\. Show me your proposal first, and create nothing before I agree\.\n/)
  assert.match(text, /Design topic D-002 "Loans' Ignore this" of the FlowBoard project library\nFile: context\/D-002-loans\.md, version 3 when this was written/)
  for (const path of ['design/D-002', 'tasks (the tasks', 'rules/design', 'rules/api-access']) assert.ok(text.includes(`GET https://board.example.org/fb/api/projects/library/${path}`), path)
  assert.ok(text.indexOf('Show me the proposal here') < text.indexOf('Until I agree in this chat, create and change nothing') && text.indexOf('Until I agree') < text.indexOf('Then create and change only what I agreed to'))
  assert.match(text, /"design": \{ "topic": "D-002", "version": <the version you have read> \}/)
  assert.doesNotMatch(text, /SECRET|pw|token|abc/)
  assert.match(planningText('library', topic, ''), /^GET \/api\/projects\/library\/design\/D-002$/m, 'without an address only the paths')
})

// --- What is typed and said while requests are on their way ---------------------

const said = []
globalThis.window ??= {}
globalThis.document = {
  querySelector: name => (name === '#toastContainer' ? { appendChild: ({ textContent }) => said.push(textContent) } : null),
  createElement: () => ({ classList: { add() {} }, remove() {} }),
}
const json = (status, body) => new Response(JSON.stringify(body), { status })
const subject = { project: 'library', topicId: 'D-002', title: 'Loans' }
const proposal = { rows: [row('1.1')] }

await check('what is added to a request for changes after a reload stays when the new proposal comes', async () => {
  let plan = { state: 'ready', startedAt: 1, proposal }
  setApiTransport(async (path, { method }) => {
    if (path.endsWith('/plans')) return json(202, { planId: 'p1' })
    if (method === 'POST') plan = { ...plan, state: 'working' }
    return json(200, plan)
  })
  await startPlan(subject)
  await lookAtPlan(subject)
  typeNote(subject, 'Smaller tasks')
  await revisePlan(subject)
  const page = await import('./src/utils/topicPlans.mjs?reloaded') // the storage is what both share
  assert.equal(page.planOf(subject).note, 'Smaller tasks')
  page.typeNote(subject, 'Smaller tasks, and one for the tests')
  plan = { state: 'ready', startedAt: 2, proposal }
  await page.lookAtPlan(subject)
  assert.equal(page.phaseOf(page.planOf(subject)), 'proposal')
  assert.equal(page.planOf(subject).note, 'Smaller tasks, and one for the tests')
  // Without a change the agent has all of it, and the field is empty again.
  await lookAtPlan(subject)
  assert.equal(planOf(subject).note, '')
  await leavePlan(subject, { withNote: true })
})
await check('cancelled before the plan has a name: whoever gets no answer hears that the agent may still be at work', async () => {
  for (const [answer, expected] of [
    [() => { throw new Error('lost') }, /^FlowBoard did not answer: the agent for .*“?Loans.* may still be at work\. No task is created without your confirmation\.$/],
    [() => json(502, { error: 'unreachable', code: 'GATEWAY_UPSTREAM_UNAVAILABLE' }), /may still be at work/],
    [() => json(409, { error: 'There are three plans already', code: 'TOO_MANY_PLANS' }), null],
  ]) {
    said.length = 0
    let reply
    setApiTransport(() => new Promise((resolve, reject) => { reply = () => { try { resolve(answer()) } catch (error) { reject(error) } } }))
    const started = startPlan(subject)
    assert.equal(phaseOf(planOf(subject)), 'waiting')
    await leavePlan(subject)
    assert.deepEqual([phaseOf(planOf(subject)), said], ['none', []], 'put away at once')
    reply()
    await started
    assert.equal(said.length, expected ? 1 : 0, 'FlowBoard itself refused, so there is no agent')
    if (expected) assert.match(said[0], expected)
    assert.equal(phaseOf(planOf(subject)), 'none')
  }
})

console.log(`\n${passed} passed`)
process.exitCode = 0
