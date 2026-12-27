/**
 * T-543-29: which tasks a waiting one waits for, read from what somebody wrote, and when the
 * panel says "Needs attention", without a browser. See test-task-view-e2e.js for the panel.
 *
 * Run: node test-waits-for.mjs
 */
import assert from 'node:assert/strict'
import { tasksNamedIn, waitsFor } from './src/utils/waitsFor.mjs'
import { saysMoreThanState } from './src/utils/workState.js'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const where = { project: 'garden', projects: ['garden', 'library'] }
const ids = text => tasksNamedIn(text, where).named.map(({ id, project }) => (project ? `${project}/${id}` : id))
const only = text => tasksNamedIn(text, where).only
const task = (id, status, more = {}) => ({ id, status, title: `Title of ${id}`, trashedAt: null, ...more })
const tasks = [task('T-1', 'done'), task('T-2', 'review'), task('T-2-1', 'archived'), task('T-3', 'done', { trashedAt: '2026-03-01T00:00:00.000Z' }), task('T-4', 'done')]
const label = text => waitsFor(text, tasks, where)?.label ?? null

check('task numbers are found however they are listed, each once', () => {
  for (const text of ['T-1, T-2-1', 'T-1 and T-2-1', 'tasks T-1; T-2-1.', '(T-1 + T-2-1)', 'T-1,T-2-1,T-1']) assert.deepEqual([ids(text), only(text)], [['T-1', 'T-2-1'], true], text)
  assert.deepEqual(ids('T-7.dup_ab12'), ['T-7.dup_ab12'])
})
check('what only looks like one is none', () => {
  for (const text of ['ACT-12', 'T-shirt', 'T-', 'PR #12', 'T-12-3-4', '', null, undefined, 'Release manager']) assert.deepEqual([ids(text), only(text)], [[], false], String(text))
})
check('a text that says more than numbers is not cut down to them', () => {
  assert.deepEqual([ids('T-2 and a go from Ann'), only('T-2 and a go from Ann')], [['T-2'], false])
  assert.equal(label('T-2 and a go from Ann'), 'Waits for: T-2 and a go from Ann')
  assert.equal(label('Release manager'), null)
})
check('a number of another project is never taken for one of this project', () => {
  assert.deepEqual(ids('library/T-1, garden/T-2'), ['library/T-1', 'T-2'])
  assert.deepEqual(waitsFor('library/T-1', tasks, where).rows, [{ id: 'T-1', project: 'library', task: null }])
  assert.deepEqual([ids('T-1 in library'), only('T-1 in library')], [[], false], 'nobody can tell')
  assert.deepEqual(ids('elsewhere/T-1'), [], 'no such project')
  // However the name is written (T-543-26).
  assert.deepEqual([ids('Library T-1'), ids('T-1 in LIBRARY')], [[], []])
  assert.deepEqual([ids('Library/T-1, GARDEN/T-2'), only('Library/T-1, GARDEN/T-2')], [['library/T-1', 'T-2'], true], 'and it is the project it is')
  assert.deepEqual([ids('Garden T-2'), only('Garden T-2')], [['T-2'], false], 'its own name leaves no doubt')
})
check('one, several and finished ones are counted in words', () => {
  assert.deepEqual(['T-2', 'T-2, T-2-1', 'T-1, T-2', 'T-1, T-4', 'T-1'].map(label), ['Waits for 1 task', 'Waits for 2 tasks', 'Waits for 2 tasks, 1 done', 'Waits for 2 tasks, all done', 'Waits for 1 task, done'])
  assert.equal(label('T-2, T-3, T-99'), 'Waits for 3 tasks', 'one in the trash, or that is not there, is not done')
})
check('a long run of marks takes no time, and what stands beside it is found', () => {
  const start = performance.now()
  assert.deepEqual([ids(`T-1 ${'.'.repeat(100000)}x T-2`), only(`T-1 ${'.'.repeat(100000)}x`)], [['T-1', 'T-2'], false])
  assert.ok(performance.now() - start < 1000, `${Math.round(performance.now() - start)} ms`)
})
check('waiting and blocked alone are no reason for attention, everything else is', () => {
  assert.deepEqual(['waiting', 'blocked', 'stale', 'expired', 'routed-unclaimed', 'check-again', null].map(reason => saysMoreThanState({ reason })), [false, false, true, true, true, true, true])
  assert.equal(saysMoreThanState(null), false)
})

console.log(`\n${passed} passed`)
process.exitCode = 0
