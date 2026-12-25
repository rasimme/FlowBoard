/**
 * T-543-5: what FlowBoard puts in front of a conversation (FLOWBOARD.md, with
 * the rules manifest) stays the same, character for character, whatever happens
 * to topics, versions, references and tasks. A change there would make the model
 * read the whole conversation anew. Topics reach an agent only in the answers to
 * its own requests.
 *
 * Against a running dashboard of its own, with the real project-context hook. A
 * change of PROJECT.md is the counter-check: that one has to show.
 *
 * Run: node test-design-start-context.mjs
 */
process.exitCode = 1 // until the end is reached

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createProjectContextHandler } from '../hooks/project-context/handler.js'

const require = createRequire(import.meta.url)
const { withIsolatedDashboard } = require('./test-support/server-harness.js')
const { png } = require('./test-support/images.js')

const AGENT = 'context-reader'
const SESSION = `agent:${AGENT}:main`

await withIsolatedDashboard(async ({ api, base, projectsDir }) => {
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body)
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body
  }
  const handler = createProjectContextHandler({ projectsDir, dashboardBaseUrl: base })
  const injected = async sessionKey => {
    const event = { type: 'agent', action: 'bootstrap', context: { agentId: AGENT, sessionKey, bootstrapFiles: [] } }
    await handler(event)
    return event.context.bootstrapFiles.find(file => file.name === 'FLOWBOARD.md')?.content
  }
  // One session with the project active for itself, and one that has it from
  // its agent.
  const everything = async () => ({
    session: await injected(SESSION),
    agent: await injected(undefined),
    rules: (await ok('GET', '/projects/p/rules')).manifest,
  })

  await ok('POST', '/projects', { name: 'p' })
  const projectMd = path.join(projectsDir, 'p', 'PROJECT.md')
  fs.writeFileSync(projectMd, '# P\n\n## Goal\n\nKNOWLEDGE-OF-THE-PROJECT\n')
  await ok('PUT', '/status', { agentId: AGENT, project: 'p' })
  await ok('PUT', '/status', { agentId: AGENT, project: 'p', sessionKey: SESSION })

  const before = await everything()
  for (const [name, binding] of [['session', 'session'], ['agent', 'agent']]) {
    assert.ok(before[name].startsWith('# Active Project: p\n'), `the active project is injected: ${before[name].slice(0, 200)}`)
    assert.ok(before[name].includes(`Binding: ${binding} `) && before[name].includes('KNOWLEDGE-OF-THE-PROJECT'))
    assert.ok(before[name].includes(before.rules.split('\n')[0]) && before[name].includes('- `design` — '), 'with the rules manifest')
  }

  let steps = 0
  const step = async (what, work) => {
    const result = await work()
    const now = await everything()
    for (const part of Object.keys(before)) assert.equal(now[part], before[part], `${what} changes the text in front of the conversation (${part})`)
    steps += 1
    console.log(`  ok - unchanged after: ${what}`)
    return result
  }

  const tasks = '/projects/p/tasks'
  const text = more => `# Loans\n\nTOPIC-GOAL\n\n## Behavior\n\n${more}\n\n## Parts\n\n### Loan\n`
  const topic = await step('a new topic', () => ok('POST', '/projects/p/design', { title: 'Loans', content: text('One.') }))
  const url = `/projects/p/design/${topic.id}`
  await step('an image of the topic', () => ok('POST', `${url}/assets`, { filename: 'list.png', contentBase64: png().toString('base64') }))
  const { task } = await step('a task that refers to it', () => ok('POST', tasks, { title: 'TASK-TITLE', status: 'open', description: 'TASK-DESCRIPTION' }))
  await step('the reference', () => ok('PUT', `${tasks}/${task.id}`, { design: { topic: topic.id, element: 'loan' } }))
  const change = async more => {
    const { revision } = await ok('GET', url)
    return ok('PUT', url, { content: text(more), expectedRevision: revision })
  }
  await step('a new version', () => change('Two.'))
  await step('the handoff', () => ok('GET', `${tasks}/${task.id}/handoff`))
  const claimed = await step('the claim', () => ok('POST', `${tasks}/${task.id}/claim`, { agent: AGENT, sessionKey: SESSION }))
  assert.deepEqual([claimed.assignment.design.version, claimed.assignment.design.changes.from], [2, 1], 'the claim did deliver the topic')
  await step('a checkpoint', () => ok('POST', `${tasks}/${task.id}/checkpoint`, { agent: AGENT, message: 'CHECKPOINT-TEXT' }))
  await step('an edit of the file', async () => {
    fs.writeFileSync(path.join(projectsDir, 'p', topic.file), text('Three.'))
    assert.equal((await ok('GET', url)).version, 3)
  })
  const again = await step('starting again', () => ok('POST', '/workflows/start', { agent: AGENT, project: 'p', sessionKey: SESSION }))
  assert.deepEqual([again.assignment.design.version, again.assignment.design.changes.to], [2, 3], 'the start did deliver the difference')
  await step('moving the task to the new version', () => ok('PUT', `${tasks}/${task.id}`, { design: { topic: topic.id, version: 3 } }))
  await step('a comment', () => ok('POST', `${tasks}/${task.id}/comment`, { agent: AGENT, message: 'COMMENT-TEXT' }))
  await step('completing the task', () => ok('POST', `${tasks}/${task.id}/complete`, { agent: AGENT, sessionKey: SESSION }))
  await step('an entry about the session', () => ok('POST', '/projects/p/sessions', { agent: AGENT, summary: 'SESSION-TEXT' }))
  await step('removing the topic file', async () => { fs.rmSync(path.join(projectsDir, 'p', topic.file)); await ok('GET', '/projects/p/design') })

  fs.writeFileSync(projectMd, '# P\n\n## Goal\n\nOTHER-KNOWLEDGE\n')
  const after = await everything()
  for (const part of ['session', 'agent']) {
    assert.notEqual(after[part], before[part])
    assert.ok(after[part].includes('OTHER-KNOWLEDGE'), 'the counter-check: a change of PROJECT.md shows')
  }
  assert.equal(after.rules, before.rules)
  console.log(`  ok - and PROJECT.md does change it\n\n${steps + 1} passed, 0 failed`)
}, { prefix: 'flowboard-start-context-' })

process.exitCode = 0
