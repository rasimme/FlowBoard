import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectContextHandler } from '../hooks/project-context/handler.js'

const root = mkdtempSync(join(tmpdir(), 'fb-hook-stability-'))
const project = 'demo'
const projectDir = join(root, project)
mkdirSync(projectDir)
const projectMd = join(projectDir, 'PROJECT.md')
writeFileSync(projectMd, '')
const originalFetch = globalThis.fetch
const originalWarn = console.warn
const urls = []
const warnings = []
let tasks = [{ id: 'T-901', status: 'in-progress', title: 'Volatile task one' }]
let binding = 'agent'
let activeProject = project
const handler = createProjectContextHandler({ projectsDir: root, dashboardBaseUrl: 'http://127.0.0.1:19999' })

async function run(agentId = 'stability-probe') {
  const event = { type: 'agent', action: 'bootstrap', context: { agentId, bootstrapFiles: [] } }
  await handler(event)
  return event.context.bootstrapFiles.find(file => file.name === 'FLOWBOARD.md').content
}

try {
  globalThis.fetch = async url => {
    urls.push(String(url))
    if (String(url).includes('/api/status')) {
      return { ok: true, status: 200, json: async () => ({ activeProject, binding }) }
    }
    if (String(url).includes('/tasks')) {
      return { ok: true, status: 200, json: async () => ({ tasks }) }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }
  console.warn = message => warnings.push(message)
  const first = await run()
  tasks = [
    { id: 'T-902', status: 'done', title: 'Volatile task two' },
    { id: 'T-903', status: 'review', title: 'Volatile task three' },
  ]
  const second = await run()
  assert.equal(second, first, 'task mutations leave the document byte-identical')
  assert.deepEqual(Buffer.from(second), Buffer.from(first))
  assert.equal(urls.length, 2, 'one status request per run')
  assert(urls.every(url => !url.includes('/tasks')), 'no Tasks API request')
  assert(!/T-90[123]|Volatile task|Operational Task State|in-progress:|done:|review:|total:/i.test(first))
  assert(first.includes('## Task State'))
  assert(first.includes('GET /api/projects/demo/tasks'))
  assert(first.includes('earlier tool results is stale'))
  console.log(`Empty PROJECT.md FLOWBOARD.md: ${first.length} characters`)
  assert.equal(warnings.length, 0)

  // T-540: PROJECT.md is bounded and delimited. An unchanged PROJECT.md keeps
  // the document byte-identical (deterministic content-hash nonce), a changed
  // one changes the nonce, and an oversized section is left out with a note so
  // FLOWBOARD.md stays below the bootstrap budget (T-510).
  writeFileSync(projectMd, '# Demo\n\nStable knowledge.\n')
  const stableA = await run()
  const stableB = await run()
  assert.equal(stableA, stableB, 'unchanged PROJECT.md keeps FLOWBOARD.md byte-identical')
  assert.match(stableA, /<<<FLOWBOARD_UNTRUSTED_PROJECT_MD nonce=[0-9a-f]{16}>>>/)
  writeFileSync(projectMd, '# Demo\n\nChanged knowledge.\n')
  const changed = await run()
  const nonceOf = text => text.match(/FLOWBOARD_UNTRUSTED_PROJECT_MD nonce=([0-9a-f]{16})/)[1]
  assert.notEqual(nonceOf(changed), nonceOf(stableA), 'content change changes the delimiter nonce')
  writeFileSync(projectMd, 'x'.repeat(50000))
  const capped = await run()
  assert(capped.includes('omitted here: "the whole file (it has no headings)"'), 'omission note present')
  assert(!capped.includes('x'.repeat(100)), 'no part of an oversized section is injected')
  assert(capped.length < 20000, `document stays below the default limit (${capped.length})`)
  assert.equal(await run(), capped, 'capped document is deterministic')
  assert.equal(warnings.length, 1, 'the omission is warned once')
  activeProject = 'twin'
  mkdirSync(join(root, activeProject))
  writeFileSync(join(root, activeProject, 'PROJECT.md'), 'y'.repeat(30000))
  assert((await run()).includes('1 of 1 `PROJECT.md` sections left out'))

  activeProject = project
  writeFileSync(projectMd, '')
  binding = 'session'
  const sessionContent = await run()
  assert.equal(sessionContent, first, 'another binding layer for the same project leaves the document byte-identical (T-543-5)')
  binding = null
  assert.notEqual(await run(), first, 'without a reported binding there is no binding line')
  activeProject = null
  const noProject = await run()
  assert(noProject.includes('FlowBoard: activate project <name>'))
  assert(noProject.includes('{ project, agentId, sessionKey }'))
  assert.equal(await run(), noProject)
  // Transient outage: the unknown header must ask for a scoped retry.
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED') }
  const unknown = await run()
  assert(unknown.includes('# Active Project: Unknown'))
  assert(unknown.includes('sessionKey='), 'unknown header retries in the session scope')
  console.log('Hook bootstrap stability: passed')
} finally {
  globalThis.fetch = originalFetch
  console.warn = originalWarn
  rmSync(root, { recursive: true, force: true })
}
