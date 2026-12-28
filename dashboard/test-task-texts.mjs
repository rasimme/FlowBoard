/**
 * T-562: titles and descriptions that are not saved stay with their task, however many and
 * however long other drafts are, and take nothing away from those. With a full storage they
 * last as long as the page, the browser asks, and no older one is left in the storage.
 *
 * Run: node test-task-texts.mjs
 */
import assert from 'node:assert/strict'

const inStorage = new Map()
let room = Infinity
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
  get length() { return inStorage.size },
  key: i => [...inStorage.keys()][i],
  getItem: key => inStorage.get(key) ?? null,
  setItem: (key, value) => {
    const others = [...inStorage].filter(([name]) => name !== key).reduce((sum, [, text]) => sum + text.length, 0)
    if (others + value.length > room) throw new Error('QuotaExceededError')
    inStorage.set(key, value)
  },
  removeItem: key => { inStorage.delete(key) },
} })
const leave = []
globalThis.window = { addEventListener: (type, listener) => { if (type === 'beforeunload') leave.push(listener) } }
const asks = () => { let asked = false; leave.forEach(listener => listener({ preventDefault: () => { asked = true } })); return asked }

// The page loaded again: only what is in the storage is there.
let loads = 0
const load = async () => {
  leave.length = 0
  loads += 1
  return { ...await import(`./src/state/taskTexts.mjs?${loads}`), ...await import(`./src/state/drafts.mjs?${loads}`) }
}
const edit = text => ({ text, base: 'Old.' })
const check = (message, fn) => { inStorage.clear(); room = Infinity; return fn().then(() => console.log(`  ok - ${message}`)) }

await check('titles and descriptions of 40 tasks and 30 comments stay side by side', async () => {
  const { keepTaskText, taskText, keepDraft, draftOf } = await load()
  for (let i = 0; i < 30; i++) keepDraft('comment', `shed/T-${i}`, `Comment ${i}`)
  for (let i = 0; i < 40; i++) for (const field of ['title', 'description']) keepTaskText(field, 'shed', `T-${i}`, edit(`${field} ${i}`))
  for (let i = 0; i < 30; i++) keepDraft('answer', `shed/${i}`, 'More') // these take the place of the comments
  const again = await load()
  for (let i = 0; i < 40; i++) for (const field of ['title', 'description']) {
    assert.equal(taskText(field, 'shed', `T-${i}`)?.text, `${field} ${i}`)
    assert.equal(again.taskText(field, 'shed', `T-${i}`)?.text, `${field} ${i}`)
  }
  assert.equal(draftOf('answer', 'shed/0'), 'More')
})
await check('a pasted text of 1.5 MB takes away nothing, and nothing takes it away', async () => {
  const { keepTaskText, taskText, keepDraft, draftOf } = await load()
  const long = 'x'.repeat(1500000)
  keepDraft('comment', 'shed/T-1', 'Mine')
  keepTaskText('title', 'shed', 'T-1', edit('Barn'))
  keepTaskText('description', 'shed', 'T-2', edit(long))
  assert.deepEqual([draftOf('comment', 'shed/T-1'), taskText('title', 'shed', 'T-1').text], ['Mine', 'Barn'])
  keepDraft('comment', 'shed/T-3', long)
  assert.deepEqual([taskText('description', 'shed', 'T-2').text.length, taskText('title', 'shed', 'T-1').text], [long.length, 'Barn'])
})
await check('with a full storage it lasts as long as the page, the browser asks, and no older one is left', async () => {
  const { keepTaskText, taskText, keepDraft } = await load()
  keepTaskText('description', 'shed', 'T-1', edit('First'))
  room = 200
  keepTaskText('description', 'shed', 'T-1', edit(`First and ${'more '.repeat(100)}`))
  assert.ok(taskText('description', 'shed', 'T-1').text.startsWith('First and more'))
  assert.equal(asks(), true)
  assert.equal([...inStorage.values()].some(text => text.includes('First')), false)
  keepDraft('comment', 'shed/T-1', 'Fits')
  assert.ok(inStorage.get('flowboard:drafts').includes('Fits'), 'others are still stored')
  assert.equal((await load()).taskText('description', 'shed', 'T-1'), null)
})
await check('saved, given up or changed back there is nothing left, and nobody is asked', async () => {
  const { keepTaskText, taskText } = await load()
  keepTaskText('title', 'shed', 'T-1', edit('Barn'))
  assert.equal(asks(), true)
  keepTaskText('title', 'shed', 'T-1', edit('Old.'))
  assert.deepEqual([taskText('title', 'shed', 'T-1'), inStorage.size, asks()], [null, 0, false])
})
console.log('\n✅ Texts of tasks that are not saved (T-562)')
