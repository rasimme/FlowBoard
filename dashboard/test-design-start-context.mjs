/**
 * T-543-5: what FlowBoard puts in front of a conversation (FLOWBOARD.md, with
 * the rules manifest) stays the same, character for character, whatever happens
 * to topics, versions, references and tasks. A change there would make the model
 * read the whole conversation anew. Topics reach an agent only in the answers to
 * its own requests. Nor does it change when a session is bound to the project its
 * agent already has, or lets go of it (ADR-0039).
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
// Sessions that have the project from their agent until the step named here.
const UNBOUND = Object.fromEntries(['claim', 'start', 'activation'].map(by => [by, `agent:${AGENT}:first-${by}`]))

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
    ...Object.fromEntries(await Promise.all(Object.entries(UNBOUND).map(async ([by, key]) => [`first ${by}`, await injected(key)]))),
    rules: (await ok('GET', '/projects/p/rules')).manifest,
  })

  await ok('POST', '/projects', { name: 'p' })
  const projectMd = path.join(projectsDir, 'p', 'PROJECT.md')
  fs.writeFileSync(projectMd, '# P\n\n## Goal\n\nKNOWLEDGE-OF-THE-PROJECT\n')
  await ok('PUT', '/status', { agentId: AGENT, project: 'p' })
  await ok('PUT', '/status', { agentId: AGENT, project: 'p', sessionKey: SESSION })

  const before = await everything()
  const texts = Object.keys(before).filter(part => part !== 'rules')
  for (const name of texts) {
    assert.ok(before[name].startsWith('# Active Project: p\n'), `the active project is injected: ${before[name].slice(0, 200)}`)
    assert.ok(before[name].includes('\nBinding: ') && before[name].includes('KNOWLEDGE-OF-THE-PROJECT'))
    assert.ok(before[name].includes(before.rules.split('\n')[0]) && before[name].includes('- `design` — '), 'with the rules manifest')
  }

  // T-543-22: what has an agent suggest a topic for new work is fixed text, also where only
  // the short form of the document fits, and the same in a project with topics and without.
  const started = async (project, cfg) => {
    const agent = `reader-of-${project}`
    await ok('PUT', '/status', { agentId: agent, project })
    const event = { type: 'agent', action: 'bootstrap', context: { agentId: agent, cfg, bootstrapFiles: [] } }
    await handler(event)
    return event.context.bootstrapFiles[0].content.replaceAll(agent, 'AGENT').replaceAll(project, 'PROJECT')
  }
  const rulesOf = text => text.split('## Project Rules')[1].split('\n## Task State')[0]
  await ok('POST', '/projects', { name: 'with-topics' })
  await ok('POST', '/projects', { name: 'topicless' })
  await ok('POST', '/projects/with-topics/design', { title: 'Loans', content: '# Loans\n\n## Open questions\n\n### Who?\n' })
  for (const [form, cfg] of [['whole', undefined], ['short', { agents: { defaults: { bootstrapMaxChars: 1800 } } }]]) {
    const [one, other] = [rulesOf(await started('with-topics', cfg)), rulesOf(await started('topicless', cfg))]
    assert.equal(one, other, `${form}: the same in both`)
    assert.match(one, /api-access.*planning|planning.*api-access/, `${form}: planning leads to api-access`)
    assert.equal(one.includes('When to load what'), form === 'whole')
  }
  console.log('  ok - planning leads to the rule on new work, with the same words in every project')

  const layer = async key => (await ok('GET', `/status?agentId=${AGENT}&sessionKey=${key}`)).binding
  for (const key of [SESSION, ...Object.values(UNBOUND)]) assert.equal(await layer(key), key === SESSION ? 'session' : 'agent')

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
  const complete = design => ok('POST', `${tasks}/${task.id}/complete`, { agent: AGENT, sessionKey: SESSION, design })
  const deviates = { result: 'deviates', version: 3, note: 'FEEDBACK-NOTE' }
  const { question } = await step('completing the task with a result that deviates', () => complete(deviates))
  const open = async () => (await ok('GET', '/projects/p/questions')).questions.map(q => q.id)
  assert.deepEqual(await open(), [question.id], 'the user is asked')
  await step('sending the task back', () => ok('POST', `${tasks}/${task.id}/reject`, { actor: 'user', reason: 'REJECT-REASON' }))
  await step('claiming it again', () => ok('POST', `${tasks}/${task.id}/claim`, { agent: AGENT, sessionKey: SESSION }))
  const second = await step('a second deviation, which answers the first', () => complete(deviates))
  assert.deepEqual(await open(), [second.question.id])
  await step('an answer of the user in words', () => ok('POST', `${tasks}/${task.id}/comment`, { author: 'human', message: 'ANSWER-TEXT', kind: 'answer', questionId: second.question.id }))
  assert.deepEqual(await open(), [second.question.id], 'it takes a decision')
  await step('the decision of the user', () => ok('POST', `${url}/answers`, { kind: 'reopen', target: second.question.id, text: 'ANSWER-REASON' }))
  assert.deepEqual(await open(), [])
  const third = await step('claiming it with the reason', () => ok('POST', `${tasks}/${task.id}/claim`, { agent: AGENT, sessionKey: SESSION }))
  assert.equal(third.assignment.sentBack.reason, 'ANSWER-REASON')
  await step('completing it as designed', () => complete({ result: 'matches', version: 3, note: 'FEEDBACK-NOTE' }))
  const whole = await ok('POST', tasks, { title: 'Check', status: 'open', design: { topic: topic.id } })
  await step('the check of the whole topic', async () => {
    await ok('POST', `${tasks}/${whole.task.id}/claim`, { agent: AGENT, sessionKey: SESSION })
    await ok('POST', `${tasks}/${whole.task.id}/complete`, { agent: AGENT, sessionKey: SESSION, design: { result: 'matches', version: 3, scope: 'topic', note: 'EVIDENCE' } })
    assert.equal((await ok('GET', url)).state, 'checked')
  })

  // The layer changes and the project does not.
  const binds = (what, key, work) => step(`${what}, which binds the session`, async () => {
    assert.equal(await layer(key), 'agent')
    await work()
    assert.equal(await layer(key), 'session')
  })
  const [one, two] = [await ok('POST', tasks, { title: 'One', status: 'open' }), await ok('POST', tasks, { title: 'Two', status: 'open' })]
  await binds('the first claim with a session key', UNBOUND.claim, () => ok('POST', `${tasks}/${one.task.id}/claim`, { agent: AGENT, sessionKey: UNBOUND.claim }))
  await ok('POST', `${tasks}/${one.task.id}/complete`, { agent: AGENT })
  await binds('the first start with a session key', UNBOUND.start, async () => {
    assert.equal((await ok('POST', '/workflows/start', { agent: AGENT, project: 'p', sessionKey: UNBOUND.start })).claimed.id, two.task.id)
  })
  await binds('activating the same project', UNBOUND.activation, () => ok('PUT', '/status', { agentId: AGENT, project: 'p', sessionKey: UNBOUND.activation }))
  for (const key of [SESSION, ...Object.values(UNBOUND)]) {
    await step(`letting go of the session binding (${key.split(':').pop()})`, () => ok('PUT', '/status', { agentId: AGENT, project: null, sessionKey: key }))
    assert.equal(await layer(key), 'agent')
  }
  await step('an entry about the session', () => ok('POST', '/projects/p/sessions', { agent: AGENT, summary: 'SESSION-TEXT' }))
  await step('removing the topic file', async () => { fs.rmSync(path.join(projectsDir, 'p', topic.file)); await ok('GET', '/projects/p/design') })

  fs.writeFileSync(projectMd, '# P\n\n## Goal\n\nOTHER-KNOWLEDGE\n')
  const after = await everything()
  for (const part of texts) {
    assert.notEqual(after[part], before[part])
    assert.ok(after[part].includes('OTHER-KNOWLEDGE'), 'the counter-check: a change of PROJECT.md shows')
  }
  assert.equal(after.rules, before.rules)
  console.log(`  ok - and PROJECT.md does change it\n\n${steps + 1} passed, 0 failed`)
}, { prefix: 'flowboard-start-context-' })

process.exitCode = 0
