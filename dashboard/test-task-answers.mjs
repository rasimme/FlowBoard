/**
 * T-563: every answer that has a task has a complete one. The dashboard refuses any other,
 * so claiming a task in its panel said it had failed although the server had done it.
 *
 * Run: node test-task-answers.mjs
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { validateTaskPayload } from './src/utils/dashboardApi.js'

const { withIsolatedDashboard } = createRequire(import.meta.url)('./test-support/server-harness.js')

await withIsolatedDashboard(async ({ base }) => {
  const api = async (method, path, body) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    const answer = await res.json()
    assert.ok(res.ok, `${method} ${path}: ${JSON.stringify(answer)}`)
    return answer
  }
  const wrong = []
  const complete = (what, task, spec = false) => {
    try {
      validateTaskPayload(task)
      assert.equal(task.specExists, spec)
      console.log(`  ok - ${what}`)
    } catch (error) {
      wrong.push(what)
      console.log(`  not ok - ${what}: ${error.message}`)
    }
  }
  for (const name of ['shed', 'barn']) await api('POST', '/projects', { name })
  const add = async (more = {}) => (await api('POST', '/projects/shed/tasks', { title: 'Roof', status: 'open', ...more })).task.id
  const post = (id, action, body = {}) => api('POST', `/projects/shed/tasks/${id}/${action}`, body)
  const agent = 'worker'

  const id = await add()
  await api('POST', `/projects/shed/specs/${id}`)
  complete('route', (await post(id, 'route', { agent })).task, true)
  complete('route to nobody', (await post(id, 'route', { agent: null })).task, true)
  complete('claim', (await post(id, 'claim', { agent })).task, true)
  complete('complete', (await post(id, 'complete', { agent })).task, true)
  complete('reject', (await post(id, 'reject', { reason: 'Leaks' })).task, true)
  await post(id, 'claim', { agent })
  await post(id, 'complete', { agent })
  complete('approve', (await post(id, 'approve')).task, true)

  const next = await add()
  complete('workflows/start, a new one', (await api('POST', '/workflows/start', { agent, project: 'shed' })).claimed)
  complete('workflows/start, the same again', (await api('POST', '/workflows/start', { agent, project: 'shed' })).resumed)
  const delegated = await api('POST', '/workflows/delegate', { project: 'shed', fromTaskId: next, title: 'Tiles' })
  complete('workflows/delegate, the source', delegated.sourceTask)
  complete('workflows/delegate, the new one', delegated.delegatedTask)
  const source = await add()
  await post(source, 'claim', { agent: 'other' })
  const handed = await api('POST', '/workflows/handoff', { project: 'shed', fromTaskId: source, title: 'Gutter' })
  complete('workflows/handoff, the source', handed.completedTask)
  complete('workflows/handoff, the new one', handed.followOnTask)

  complete('parent', (await post(await add(), 'parent', { parentId: next })).task)
  const leaves = await add()
  await api('POST', `/projects/shed/specs/${leaves}`)
  complete('move, with its spec', (await post(leaves, 'move', { toProject: 'barn' })).task, true)
  assert.deepEqual(wrong, [])
})
console.log('\n✅ The tasks in answers are complete (T-563)')
