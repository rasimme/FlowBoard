/**
 * T-543-11: links to a project, a task or a design topic, and where the back
 * button leads, without a browser. See test-design-reach-e2e.js for the pages.
 *
 * Run: node test-page-links.mjs
 */
import assert from 'node:assert/strict'
import { addressOf, createPageHistory, placeOf, topicKey } from './src/state/pageHistory.mjs'
import { buildPageParams, readPageParams } from './src/utils/pageLink.mjs'
import { createHostAddress } from '../openclaw/native-ui/lib/host-address.js'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

check('a topic and an element of it round-trip through a link', () => {
  const link = { project: 'library', topic: 'D-002', element: 'rückmeldung-100--mehr' }
  assert.deepEqual(buildPageParams(link), link)
  const read = readPageParams(Object.fromEntries(new URLSearchParams(`${new URLSearchParams(link)}`)))
  assert.deepEqual([read.project, read.topic, read.element, read.task, read.invalid], ['library', 'D-002', 'rückmeldung-100--mehr', null, undefined])
})
check('a topic number is read like a link in a topic, an element also as its heading is written', () => {
  assert.equal(readPageParams({ project: 'p', topic: 'd-2' }).topic, 'D-002')
  assert.equal(readPageParams({ project: 'p', topic: 'D-002', element: 'Rückmeldung: 100% & mehr?' }).element, 'rückmeldung-100--mehr')
  assert.equal(readPageParams({ project: 'p', topic: 'D-002', element: '<script>' }).element, 'script')
  for (const element of ['', '???', 'x'.repeat(600), 7, null]) assert.equal(readPageParams({ project: 'p', topic: 'D-002', element }).element, null)
})
check('an element needs a topic, a topic a project', () => {
  assert.deepEqual(buildPageParams({ topic: 'D-002', element: 'x' }), {})
  assert.deepEqual(buildPageParams({ project: 'p', element: 'x' }), { project: 'p' })
})
check('what cannot be a link says which part is wrong', () => {
  assert.equal(readPageParams({ project: 'p', topic: '../D-002' }).invalid, 'topic')
  assert.equal(readPageParams({ project: 'p', topic: `D-${'9'.repeat(200)}` }).invalid, 'topic')
  assert.equal(readPageParams({ project: 'a b', topic: 'D-002' }).invalid, 'project')
  assert.equal(readPageParams({ topic: 'D-002' }).invalid, 'project')
  assert.equal(readPageParams({ project: 'a b' }).invalid, 'project')
  for (const fine of [undefined, {}, { project: 'p' }, { project: 'p', task: 'T-1' }]) assert.equal(readPageParams(fine).invalid, undefined)
})

const at = (viewedProject, currentTab, topic = null, element = null) => ({
  viewedProject, currentTab, design: topic ? { project: viewedProject, view: 'topics', topic, element, jump: false } : null,
})
check('the address names a topic only while it is on screen', () => {
  assert.deepEqual(addressOf(at('p', 'ideas', 'D-002', 'loan')), { project: 'p', topic: 'D-002', element: 'loan' })
  assert.deepEqual(addressOf(at('p', 'files', 'D-002')), { project: 'p' })
  assert.deepEqual(addressOf({ ...at('p', 'ideas', 'D-002'), viewedProject: 'q' }), { project: 'q' })
  assert.deepEqual(addressOf(at(null, 'overview')), {})
  assert.equal(topicKey({ project: 'p', task: 'T-1' }), topicKey({}))
  assert.notEqual(topicKey({ project: 'p', topic: 'D-002' }), topicKey({ project: 'p', topic: 'D-002', element: 'x' }))
})

check('back and forward find the step with the address, the nearest one if there are several', () => {
  const steps = createPageHistory()
  const go = (state, scroll) => { steps.push(addressOf(state)); steps.note(placeOf(state, scroll)) }
  go(at('p', 'tasks'))
  go(at('p', 'ideas', 'D-001'), 100)
  go(at('p', 'files'))
  go(at('p', 'ideas', 'D-001'), 300)
  assert.equal(steps.arrive({ project: 'p', topic: 'D-001' }), false, 'where it is already')
  assert.equal(steps.arrive({ project: 'p' }), true)
  assert.equal(steps.current.place.tab, 'files')
  assert.equal(steps.arrive({ project: 'p', topic: 'D-001' }), true)
  assert.equal(steps.current.place.scroll, 100)
  steps.arrive({ project: 'p' })
  assert.equal(steps.current.place.tab, 'tasks')
  steps.arrive({ topic: 'D-001', project: 'p' })
  assert.equal(steps.current.place.scroll, 100, 'forward, whatever the order of the parameters')
})
check('an address nobody was at is a new step without a place, and ends the way forward', () => {
  const steps = createPageHistory()
  steps.push({ project: 'p' })
  steps.push({ project: 'p', topic: 'D-001' })
  steps.arrive({ project: 'p' })
  assert.equal(steps.arrive({ project: 'q', topic: 'D-009' }), true)
  assert.equal(steps.current.place, null)
  steps.note({ tab: 'ideas' })
  steps.arrive({ project: 'p', topic: 'D-001' })
  assert.equal(steps.current.place, null)
})
check('with the id of a step the step itself is found, not another one with its address', () => {
  const steps = createPageHistory()
  const ids = [{ project: 'p' }, { project: 'p', topic: 'D-001' }, { project: 'p' }].map((params, i) => {
    steps.push(params)
    steps.note({ i })
    return steps.current.id
  })
  assert.equal(new Set(ids).size, 3)
  steps.arrive({ project: 'p', topic: 'D-001' }, ids[1])
  assert.equal(steps.arrive({ project: 'p' }, ids[2]), true)
  assert.equal(steps.current.place.i, 2)
  assert.equal(steps.arrive({ project: 'p' }, ids[2]), false)
  steps.replace({ project: 'q' })
  assert.equal(steps.current.id, ids[2], 'another address of the same step')
  assert.equal(steps.arrive({ project: 'p' }, 'from-an-earlier-visit'), true)
  assert.deepEqual([steps.current.id, steps.current.place], ['from-an-earlier-visit', null])
})
check('very many steps are not kept', () => {
  const steps = createPageHistory()
  for (let i = 0; i < 1000; i++) { steps.push({ project: 'p', topic: `D-${i}` }); steps.note({ i }) }
  steps.arrive({ project: 'p', topic: 'D-998' })
  assert.equal(steps.current.place.i, 998)
  steps.arrive({ project: 'p', topic: 'D-5' })
  assert.equal(steps.current.place, null)
})

const hosted = (props) => {
  const opened = []
  let news = 0
  const address = createHostAddress((params, options) => opened.push([params, Boolean(options?.replace)]), { props, presented: true })
  address.subscribe(() => { news += 1 })
  return { address, opened, news: () => news }
}
check('in a host: only other parameters are news', () => {
  const { address, news } = hosted({ project: 'p', task: 'T-1' })
  address.update({ props: { task: 'T-1', project: 'p' } })
  assert.equal(news(), 0)
  address.update({ props: { project: 'p' } })
  assert.deepEqual([news(), address.read()], [1, { project: 'p' }])
})
check('in a host: an update from before a step is not a way back', () => {
  const { address, opened, news } = hosted({})
  address.push({ project: 'p', topic: 'D-001' })
  address.push({ project: 'p', topic: 'D-002' })
  address.update({ props: {} })
  address.update({ props: { project: 'p', topic: 'D-001' } })
  assert.deepEqual([news(), address.read().topic, opened.length], [0, 'D-002', 2])
  address.update({ props: { project: 'p', topic: 'D-002' } })
  address.update({ props: { project: 'p', topic: 'D-001' } })
  assert.deepEqual([news(), address.read().topic], [1, 'D-001'])
})
check('in a host: replacing is said, and a page that is not on screen never navigates', () => {
  const { address, opened } = hosted({})
  address.replace({ project: 'p' })
  assert.deepEqual(opened, [[{ project: 'p' }, true]])
  address.update({ props: { project: 'p' }, presented: false })
  address.push({ project: 'q' })
  assert.equal(opened.length, 1)
  const broken = createHostAddress(() => { throw new Error('gone') }, { props: {} })
  broken.push({ project: 'p' })
  assert.deepEqual(broken.read(), { project: 'p' })
})

console.log(`\nPASS: ${passed} passed`)
process.exitCode = 0
