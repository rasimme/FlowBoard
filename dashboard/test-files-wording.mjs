/**
 * T-543-16, T-543-20: saving a correction of the wording of a design topic, without a
 * browser: which text it replaces, and what is said if the answer cannot be read. See
 * test-files-conflict-e2e.js for the editor.
 *
 * Run: node test-files-wording.mjs
 */
import assert from 'node:assert/strict'
import { setApiTransport } from './src/utils/apiFetch.js'
import { ownTextIn, saveWording, topicOfFile } from './src/utils/topicWording.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
async function check(name, fn) {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const path = 'design/D-001-loans.md'
const UNKNOWN = /^It is not known whether your text was saved: .*Your text is still here\. Save again; nothing is saved twice\.$/
const answer = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

/** A FlowBoard with one topic. `on(method, url, go)` answers in its place, `go` does what was asked for. */
function board(text = 'Wich tool is out.', on = (_method, _url, go) => go()) {
  const state = { text, puts: [] }
  const revision = () => `r:${state.text}`
  setApiTransport(async (url, { method = 'GET', body } = {}) => on(method, url, () => {
    if (url.includes('/files/')) {
      return state.text === null ? answer(404, { error: 'File not found' }) : answer(200, { path, content: state.text, version: `v:${state.text}` })
    }
    if (state.text === null) return answer(404, { code: 'TOPIC_NOT_FOUND', error: 'Topic not found' })
    if (method === 'GET') return answer(200, { id: 'D-001', file: path, content: state.text, revision: revision() })
    const sent = JSON.parse(body)
    state.puts.push(sent)
    if (sent.expectedRevision !== revision()) return answer(409, { code: 'TOPIC_REVISION_CONFLICT', error: 'The topic has changed since that revision; read it again' })
    state.text = sent.content
    return answer(200, { ok: true, version: 3 })
  }))
  return state
}
const base = 'Wich tool is out.'
const content = 'Which tool is out.'
const save = more => saveWording({ project: 'p', path, content, base, ...more })
const isPut = (method, url) => method === 'PUT' && url.includes('/p/design/')

await check('only a file with the name of a topic is one', () => {
  assert.deepEqual([path, 'context/notes.md', 'specs/D-001-loans.md', 'design/D-001-a/b.md', 'context/D-001-loans.md', null].map(topicOfFile), ['D-001', null, null, null, null, null])
})
await check('the text is replaced as a correction, over the revision it was made from, and the file has its new version', async () => {
  const state = board()
  assert.deepEqual(await save(), { path, content, version: `v:${content}` })
  assert.deepEqual(state.puts, [{ content, expectedRevision: `r:${base}`, editorial: true }])
})
await check('somebody else was there: refused, before it is sent or on its way', async () => {
  const theirs = board('Theirs.')
  assert.deepEqual(await save(), { refused: { path, version: 'v:Theirs.', deleted: false, refused: true } })
  assert.deepEqual([theirs.text, theirs.puts], ['Theirs.', []])
  const late = board(base, (method, url, go) => { if (isPut(method, url)) late.text = 'Theirs.'; return go() })
  assert.deepEqual(await save(), { refused: { path, version: 'v:Theirs.', deleted: false, refused: true } })
  assert.equal(late.text, 'Theirs.')
  board(null)
  assert.deepEqual(await save(), { refused: { path, version: null, deleted: true, refused: true } })
})
await check('saved, but which version the file has now cannot be told: it is not known, so the next save replaces nothing unseen', async () => {
  const cases = {
    'somebody wrote again already': (go) => { state.text = 'Theirs.'; return go() },
    'the file cannot be read': () => answer(503, { error: 'Not now' }),
    'nor the answer': () => answer(200, '<html>'),
    'the connection is lost': () => Promise.reject(new TypeError('Failed to fetch')),
  }
  let state
  for (const [name, after] of Object.entries(cases)) {
    state = board(base, (method, url, go) => (url.includes('/files/') ? after(go) : go()))
    const saved = await save()
    assert.deepEqual(saved, { path, version: 'not known' }, name)
    assert.equal(state.puts.length, 1, name)
  }
})
await check('an answer that cannot be read does not say that nothing was saved, whether it was or not', async () => {
  const unreadable = {
    'a proxy': () => answer(502, '<html>Bad gateway</html>'),
    'the Gateway': () => answer(502, { ok: false, code: 'GATEWAY_UPSTREAM_UNAVAILABLE', error: 'FlowBoard dashboard timed out' }),
    'half an answer': () => answer(200, '{"ok": tr'),
    'an answer of something else': () => answer(200, {}),
    'no answer': () => { throw new TypeError('Failed to fetch') },
  }
  for (const [name, reply] of Object.entries(unreadable)) {
    for (const arrives of [true, false]) {
      let lost = 1
      const state = board(base, (method, url, go) => {
        if (!isPut(method, url) || !lost) return go()
        lost -= 1
        if (arrives) go()
        return reply()
      })
      await assert.rejects(save(), ({ message, unknown, certain }) => unknown === true && !certain && UNKNOWN.test(message) && !/not saved/i.test(message), name)
      assert.equal(state.text, arrives ? content : base, name)
      // As the message says: saving again ends it, and nothing is written twice.
      assert.deepEqual(await save(), { path, content, version: `v:${content}` }, name)
      assert.deepEqual([state.text, state.puts.length], [content, 1], name)
    }
  }
})
await check('what FlowBoard refuses, or could not do, was not saved, and it says why', async () => {
  const refusals = [[413, { code: 'TOPIC_TOO_LARGE', error: 'The topic is too large' }], [500, { code: 'TOPIC_WRITE_FAILED', error: 'The topic could not be written' }], [503, { code: 'VERSIONS_UNAVAILABLE', error: 'The versions cannot be reached' }]]
  for (const [status, body] of refusals) {
    board(base, (method, url, go) => (isPut(method, url) ? answer(status, body) : go()))
    await assert.rejects(save(), { message: `Not saved: ${body.error}`, certain: true })
  }
  board(base, (_method, url, go) => (url.includes('/p/design/') ? answer(503, { error: 'Not now' }) : go()))
  await assert.rejects(save(), { message: 'Not saved: Not now', certain: false }, 'nothing was sent, but that says nothing about an earlier attempt')
  board(base, (_method, url, go) => (url.includes('/p/design/') ? answer(200, '<html>') : go()))
  await assert.rejects(save(), { message: 'Not saved: the topic cannot be read', certain: false })
  board('Theirs.', (_method, url, go) => (url.includes('/files/') ? answer(200, '<html>') : go()))
  await assert.rejects(save(), { message: 'Not saved: the file cannot be read', certain: false })
  board(base, () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(save(), { message: 'Not saved: the file cannot be read', certain: false }, 'without a connection')
})
await check('an earlier text that was sent and may have arrived is as good as the one it was made from; any other is not (T-543-20)', async () => {
  const [sent, more] = [['First try.', 'Second try.'], 'Second try. And more.']
  for (const there of [base, ...sent, more]) {
    const state = board(there)
    assert.deepEqual(await save({ content: more, sent }), { path, content: more, version: `v:${more}` }, there)
    assert.equal(state.text, more)
  }
  const theirs = board('Theirs.')
  assert.deepEqual(await save({ content: more, sent }), { refused: { path, version: 'v:Theirs.', deleted: false, refused: true } })
  assert.deepEqual([theirs.text, theirs.puts], ['Theirs.', []])
  // The first try arrives between the look and the second: it is no one else's.
  const late = board(base, (method, url, go) => { if (isPut(method, url) && !late.puts.length) late.text = sent[0]; return go() })
  await assert.rejects(save({ content: more, sent }), { unknown: true })
  assert.equal(late.text, sent[0])
  assert.equal((await save({ content: more, sent })).content, more)
})
await check('the same for a save that is a new version: the version of the own text, and of no other', async () => {
  const own = () => ownTextIn({ project: 'p', path, sent: ['Mine.'] })
  board('Mine.')
  assert.equal((await own()).version, 'v:Mine.')
  for (const text of ['Theirs.', null]) {
    board(text)
    assert.equal(await own(), null)
  }
  board('Mine.', () => answer(502, '<html>'))
  await assert.rejects(own(), { certain: false })
})
await check('leaving the file ends it without a word', async () => {
  const controller = new AbortController()
  board(base, (method, url, go) => {
    if (!isPut(method, url)) return go()
    controller.abort()
    throw controller.signal.reason
  })
  await assert.rejects(save({ signal: controller.signal }), { name: 'AbortError' })
})

setApiTransport(null)
console.log(`\n${passed} passed`)
process.exitCode = 0
