/**
 * T-577-2: what the view beside a chat shows and in which order, when it asks FlowBoard and when
 * not, and how a single task is approved. Without a browser; see test-native-conversation-e2e.js
 * for the view itself.
 *
 * Run: node test-native-conversation.mjs
 */
import assert from 'node:assert/strict'
import { agoSaid, changedParts, durationSaid, familyOfTopic, frontOf, nextOf, ownTopics, progressSaid, signOf, startOfDay, topicStateSaid, waitingHere, workSaid } from '../openclaw/native-ui/conversation.js'
import { createConversations, LOOK_AFTER_MS } from '../openclaw/native-ui/conversation-store.js'
import { createFocus } from '../openclaw/native-ui/lib/focus.js'
import { approveTask, offText, onTaskAnswered, sendTaskBack, taskState, typeOff } from '../openclaw/native-ui/task-approval.js'
import { setApiTransport } from './src/utils/apiFetch.js'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = async (name, fn) => {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

// --- What comes first ------------------------------------------------------

const question = id => ({ id, text: `${id}?`, details: '', answers: [] })
const topic = (id, over = {}) => ({
  id, title: `Topic ${id}`, file: `design/${id}-x.md`, revision: 'r1', version: 2, interpreted: true, state: 'building',
  openQuestions: [], assumptions: [], deviations: [], images: [], lastCheck: null, approval: null, work: { review: [], open: [], sendBack: [] }, ...over,
})
const checked = (id, over = {}) => topic(id, { state: 'checked', lastCheck: { version: 2, result: 'matches', at: '2026-01-01' }, work: { review: [{ id: 'T-1-1', title: 'One' }], open: [], sendBack: [{ id: 'T-1-1', title: 'One' }] }, ...over })
const task = (id, over = {}) => ({ id, title: `Task ${id}`, status: 'in-progress', workState: 'working', design: null, enteredStatusAt: '2026-01-01T10:00:00Z', ...over })
const about = id => ({ design: { topic: id, version: 2 } })
const view = (over = {}) => ({ project: 'p', topic: null, tasks: [], unassigned: [], families: [], ...over })
const ids = items => items.map(({ id }) => id)

await check('what waits comes before the task, the task before the topic, and that before nothing', () => {
  const design = { topics: [topic('D-001', { openQuestions: [question('who')] })] }
  const works = view({ topic: 'D-001', tasks: [task('T-1', about('D-001'))] })
  assert.equal(frontOf(works, design).kind, 'waiting')
  const answered = { topics: [topic('D-001')] }
  assert.deepEqual([frontOf(works, answered).kind, frontOf(works, answered).task.id], ['building', 'T-1'])
  assert.deepEqual([frontOf(view({ topic: 'D-001' }), answered).kind, frontOf(view({ topic: 'D-001' }), answered).topic.id], ['topic', 'D-001'])
  assert.equal(frontOf(view(), answered).kind, 'quiet')
  assert.equal(frontOf(view({ topic: 'D-009' }), answered).kind, 'quiet', 'a topic that is gone is none')
  assert.equal(frontOf(view({ project: null, tasks: [task('T-1')] }), design).kind, 'no-project')
  assert.equal(frontOf(null, null).kind, 'loading')
})
await check('what is about this conversation comes before the rest of its project, both in the order of the overview', () => {
  const full = id => topic(id, { openQuestions: [question('q')], assumptions: [{ id: 'a', text: 'A' }] })
  const design = { topics: [full('D-001'), full('D-002'), checked('D-003')] }
  const here = view({ tasks: [task('T-7', about('D-002')), task('T-8', { status: 'review' })] })
  assert.deepEqual(ids(waitingHere(here, design)), ['D-002 question:q', 'D-002 assumption:a', 'task T-8', 'D-001 question:q', 'D-001 assumption:a', 'D-003 approval'])
  assert.deepEqual(ids(waitingHere(view({ topic: 'D-003' }), design))[0], 'D-003 approval', 'also for the topic it was opened for')
  assert.deepEqual([...ownTopics(view({ topic: 'D-001', tasks: [task('T-7', about('D-002'))], unassigned: [task('T-9', about('D-004'))] }))], ['D-001', 'D-002'])
})
await check('news and prototypes, which the overview shows, wait for nobody', () => {
  const design = { topics: [topic('D-001', { news: { isNew: true, to: 1, at: '2026-01-01' }, prototypes: [{ path: 'x.html', title: 'X', since: '2026-01-01' }] })] }
  assert.deepEqual(waitingHere(view(), design), [])
})
const NOW = Date.parse('2026-01-01T12:00:00Z')
const builtAgo = (id, minutes, over = {}) => topic(id, { state: 'built', work: { ...checked(id).work, workedAt: new Date(NOW - minutes * 60000).toISOString() }, ...over })
await check('what is built and nobody compares is the last thing to approve after half an hour, and the sign counts it', () => {
  const here = view({ tasks: [task('T-1-1', { status: 'review', ...about('D-001') }), task('T-8', { status: 'review' })] })
  const at = (minutes, ...more) => ids(waitingHere(here, { topics: [builtAgo('D-001', minutes), ...more] }, NOW))
  assert.deepEqual(at(29), ['task T-8'])
  assert.deepEqual(at(30), ['task T-8', 'D-001 approval'])
  assert.deepEqual(at(30, topic('D-002', { openQuestions: [question('q')] }), builtAgo('D-003', 90)), ['task T-8', 'D-002 question:q', 'D-001 approval'], 'behind the rest of the project; that of another topic waits on the overview')
  const alone = view({ tasks: here.tasks.slice(0, 1) })
  const sign = (minutes, more) => signOf(frontOf(alone, { topics: [builtAgo('D-001', minutes, more)] }, NOW)).text
  assert.deepEqual([sign(29), sign(30)], ['FlowBoard', 'FlowBoard · 1 waiting'])
  assert.deepEqual([frontOf(alone, { topics: [builtAgo('D-003', 90)] }, NOW).kind, signOf(frontOf(alone, { topics: [builtAgo('D-003', 90)] }, NOW)).text], ['waiting', 'FlowBoard · 1 waiting'], 'only the task in review')
  assert.equal(sign(30, { news: { isNew: true, to: 1, at: '2026-01-01' } }), 'FlowBoard · 1 waiting', 'news, which come first on the overview, do not hide it')
})
await check('topics nobody compares do not hide the task somebody works on; what somebody asks does', () => {
  const works = view({ tasks: [task('T-7', about('D-001'))] })
  const old = ['D-001', 'D-002', 'D-003'].map(id => builtAgo(id, 5000))
  const front = more => frontOf(works, { topics: [...old, ...more] }, NOW)
  assert.deepEqual([front([]).kind, front([]).task?.id, signOf(front([])).text], ['building', 'T-7', 'FlowBoard'])
  const asked = front([topic('D-004', { openQuestions: [question('q')] })])
  assert.deepEqual([asked.kind, ids(asked.items)], ['waiting', ['D-004 question:q', 'D-001 approval']])
  assert.deepEqual([frontOf(view(), { topics: old }, NOW).kind, ids(frontOf(view({ topic: 'D-002' }), { topics: old }, NOW).items)], ['quiet', ['D-002 approval']], 'without a task only that of the conversation')
})
await check('a topic nobody compares waits here as well if the conversation of its task in review is not known', () => {
  const unknown = (id, status = 'review') => ({ unassigned: [task('T-1-1', { status, ...about(id) })] })
  const front = (over, minutes = 31) => frontOf(view(over), { topics: [builtAgo('D-001', minutes), builtAgo('D-002', 5000)] }, NOW)
  assert.deepEqual([ids(front(unknown('D-001')).items), signOf(front(unknown('D-001'))).text], [['D-001 approval'], 'FlowBoard · 1 waiting'])
  assert.equal(front(unknown('D-001'), 29).kind, 'quiet')
  assert.equal(front({ ...unknown('D-001'), tasks: [task('T-7')] }).task?.id, 'T-7', 'it does not hide the work that goes on')
  assert.equal(front({ tasks: [], unassigned: [] }).kind, 'quiet', 'the tasks of old topics are through')
})
await check('a task that is stuck until somebody decides counts in the sign while it is in front', () => {
  const stuck = (over, more = {}) => signOf(frontOf(view({ tasks: [task('T-1', over)], ...more }), { topics: [] }, NOW)).text
  const blocked = waitingFor => ({ workState: 'blocked', workStateDetails: { waitingFor } })
  assert.deepEqual([stuck(blocked('Ada')), stuck(blocked(null)), stuck({ workState: 'blocked' })], Array(3).fill('FlowBoard · 1 waiting'))
  assert.deepEqual([stuck(blocked('T-7, T-8')), stuck({ workState: 'waiting', workStateDetails: { waitingFor: 'the build' } }), stuck({ workState: 'paused' }), stuck({})], Array(4).fill('FlowBoard'), 'not for other tasks, and not for something that comes by itself')
  assert.equal(stuck(blocked('Ada'), { unassigned: [task('T-2', { status: 'review' })] }), 'FlowBoard · 1 waiting', 'behind something else it is not in front')
})
await check('a task in review is approved with its topic, and by itself only where nothing else does that', () => {
  const inReview = view({ tasks: [task('T-1', { status: 'review', ...about('D-001') })] })
  const waits = entry => ids(waitingHere(inReview, { topics: entry ? [entry] : [] })).includes('task T-1')
  assert.equal(waits(topic('D-001', { work: { review: [], sendBack: [], open: [{ id: 'T-2', status: 'in-progress' }] } })), false, 'somebody works on the topic')
  assert.equal(waits(topic('D-001', { work: { review: [], sendBack: [], open: [{ id: 'T-2', status: 'open' }] } })), true, 'nobody does')
  assert.equal(waits(topic('D-001', { state: 'built' })), false, 'the comparison is next, or the topic waits as a whole')
  assert.equal(waits(checked('D-001')), false, 'the topic waits as a whole')
  assert.equal(waits(topic('D-001', { state: 'changed' })), true)
  assert.equal(waits(null), true, 'the topic is not there')
  const alone = view({ tasks: [task('T-1', { status: 'review' }), task('T-2', { status: 'review', workState: 'blocked' })], unassigned: [task('T-3', { status: 'review' })] })
  assert.deepEqual(ids(waitingHere(alone, { topics: [] })), ['task T-1', 'task T-3'], 'a blocked one does not wait for an approval; one of no conversation does')
})
await check('of a main task and its parts in review only the parts wait', () => {
  const parts = [{ id: 'T-1-1', title: 'One', status: 'review' }, { id: 'T-1-2', title: 'Two', status: 'done' }]
  const both = view({ tasks: [task('T-1', { status: 'review' }), task('T-1-1', { status: 'review' })], families: [{ id: 'T-1', title: 'Main', topic: null, parts }] })
  assert.deepEqual(ids(waitingHere(both, { topics: [] })), ['task T-1-1'])
  assert.deepEqual(ids(waitingHere({ ...both, tasks: both.tasks.slice(0, 1) }, { topics: [] })), ['task T-1'], 'then the main task')
})
await check('the task that is shown is a part, not the main task it moves', () => {
  const families = [{ id: 'T-1', title: 'Main', topic: null, parts: [{ id: 'T-1-1', title: 'One', status: 'in-progress' }] }]
  const front = frontOf(view({ tasks: [task('T-1'), task('T-1-1'), task('T-2')], unassigned: [task('T-3')], families }), { topics: [] })
  assert.deepEqual([front.task.id, ids(front.others)], ['T-1-1', ['T-2', 'T-3']])
  assert.equal(frontOf(view({ tasks: [task('T-1')], families }), { topics: [] }).task.id, 'T-1', 'the main task, if its part is worked on elsewhere')
  assert.equal(frontOf(view({ unassigned: [task('T-3')] }), { topics: [] }).task.id, 'T-3', 'and one without a known conversation is shown at its agent')
})
await check('another text, another report or a new round is something else to decide', () => {
  const basis = over => waitingHere(view({ tasks: [task('T-1', { status: 'review', lastReport: { text: 'Done', at: '1' }, ...over })] }), { topics: [] })[0].basis
  assert.notEqual(basis({}), basis({ title: 'Other' }))
  assert.notEqual(basis({}), basis({ lastReport: { text: 'Done', at: '2' } }))
  assert.notEqual(basis({}), basis({ enteredStatusAt: '2026-01-02T10:00:00Z' }))
  assert.equal(basis({}), basis({ leaseUntil: 'later' }))
})
await check('the sign says how many wait, or only that FlowBoard is there, and nothing without a project', () => {
  assert.deepEqual([signOf(frontOf(view(), { topics: [] })).text, signOf(frontOf(view(), { topics: [] })).name], ['FlowBoard', 'FlowBoard: nothing waits for you'])
  const one = signOf(frontOf(view(), { topics: [checked('D-001')] }))
  assert.deepEqual([one.text, one.name], ['FlowBoard · 1 waiting', 'FlowBoard: 1 thing waits for you'])
  assert.equal(signOf(frontOf(view({ project: null }), null)), null)
  assert.equal(signOf(frontOf(null, null)), null)
})

// --- What it says ----------------------------------------------------------

const family = (...statuses) => ({ id: 'T-1', title: 'Main', topic: 'D-001', parts: statuses.map((status, i) => ({ id: `T-1-${i + 1}`, title: `Part ${i + 1}`, status })) })
await check('progress counts what is done, names what waits in review, and counts it for what is built', () => {
  const said = (statuses, options) => { const { said: [before, after], percent, all } = progressSaid(family(...statuses), options); return [`${before}Main${after}`, percent, all] }
  assert.deepEqual(said(['done', 'done', 'in-progress', 'open', 'open']), ['2 of 5 parts of Main done', 40, false])
  assert.deepEqual(said(['done', 'review', 'in-progress']), ['1 of 3 parts of Main done, 1 in review', 33, false])
  assert.deepEqual(said(['done', 'done', 'review', 'review'], { built: true }), ['All 4 parts of Main built', 100, true])
  assert.deepEqual(said(['done', 'open'], { built: true }), ['1 of 2 parts of Main built', 50, false])
  assert.deepEqual(said(['open']), ['0 of 1 part of Main done', 0, false])
  assert.equal(familyOfTopic(view({ families: [family('open')] }), 'D-001').id, 'T-1')
  assert.equal(familyOfTopic(view({ families: [family('open')] }), 'D-002'), null)
})
await check('next are the open parts behind the task, then those before it, at most three', () => {
  assert.deepEqual(ids(nextOf(family('open', 'done', 'in-progress', 'open', 'review', 'backlog'), 'T-1-3').tasks), ['T-1-4', 'T-1-6', 'T-1-1'])
  const many = nextOf(family('in-progress', 'open', 'open', 'open', 'open', 'open'), 'T-1-1')
  assert.deepEqual([many.tasks.length, many.more], [3, 2])
  assert.deepEqual(nextOf(null, 'T-1'), { tasks: [], more: 0 }, 'a task without a main task has none')
})
await check('times are short, and one that is not known is not made up', () => {
  const now = Date.parse('2026-01-03T12:00:00Z')
  const since = minutes => new Date(now - minutes * 60000).toISOString()
  assert.deepEqual([0, 1, 59, 60, 47 * 60, 48 * 60].map(minutes => durationSaid(since(minutes), now)), ['just started', '1 min', '59 min', '1 h', '47 h', '2 days'])
  assert.deepEqual([agoSaid(since(0), now), agoSaid(since(4), now)], ['just now', '4 min ago'])
  assert.deepEqual([durationSaid(null, now), durationSaid('x', now), agoSaid(undefined, now)], ['', '', ''])
  assert.deepEqual(workSaid(task('T-1', { enteredStatusAt: since(24) }), now), { tone: 'works', said: 'In progress · 24 min', why: '' })
  assert.deepEqual(workSaid(task('T-1', { workState: 'blocked', workStateDetails: { reason: 'No key', waitingFor: 'Ada', setAt: since(5) } }), now), { tone: 'waits', said: 'Blocked · 5 min', why: 'No key. Waits for Ada' })
})
await check('changed parts are named once, at most three, and a topic has the words of the tab Design', () => {
  const changes = ['Shelf', 'Shelf', 'Font', 'Sign', 'Color'].map(title => ({ kind: 'screen', title, change: 'changed' }))
  assert.deepEqual(changedParts({ changes }), { names: ['Shelf', 'Font', 'Sign'], more: 1 })
  assert.deepEqual(changedParts(null), { names: [], more: 0 })
  assert.deepEqual(topicStateSaid(topic('D-001', { state: 'built' })), { tone: 'quiet', said: 'Built, not checked' })
  assert.equal(new Date(startOfDay(Date.now())).getHours(), 0)
})

// --- When it asks ----------------------------------------------------------

/** A store with a server and a clock of its own. */
function stand({ views = {}, topics = {} } = {}) {
  const s = { asked: [], focus: [], views, topics, hidden: false, day: 'today', timers: new Map(), listeners: new Set(), answered: new Set(), visible: new Set() }
  let timer = 0
  s.conversationOf = createConversations({
    readView: async ({ sessionKey }, etag) => {
      s.asked.push(`view ${sessionKey}`)
      const answer = await s.views[sessionKey]
      if (answer?.error) return answer
      return etag === JSON.stringify(answer) ? { unchanged: true } : { data: answer, etag: JSON.stringify(answer) }
    },
    readTopics: async (project) => { s.asked.push(`topics ${project}`); return s.topics[project]?.error ? s.topics[project] : { data: { topics: [], ...s.topics[project] } } },
    live: { subscribe: (listener) => { s.listeners.add(listener); return () => s.listeners.delete(listener) }, focus: project => s.focus.push(project) },
    onAnswered: (listener) => { s.answered.add(listener); return () => s.answered.delete(listener) },
    isHidden: () => s.hidden,
    onVisible: (listener) => { s.visible.add(listener); return () => s.visible.delete(listener) },
    today: () => s.day,
    timers: { setTimeout: (fn, ms) => { timer += 1; s.timers.set(timer, { fn, ms }); return timer }, clearTimeout: id => s.timers.delete(id) },
  })
  s.rest = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }
  s.waits = () => [...s.timers.values()].map(({ ms }) => ms)
  s.pass = async () => { const due = [...s.timers.values()]; s.timers.clear(); due.forEach(({ fn }) => fn()); await s.rest() }
  s.since = () => s.asked.splice(0)
  return s
}
const said = (project, designStamp, over = {}) => ({ project, designStamp, tasks: [], unassigned: [], families: [], ...over })
const one = { agentId: 'a', sessionKey: 'one' }
const two = { agentId: 'a', sessionKey: 'two' }

await check('nothing is asked before somebody looks, nor after, nor while the page is hidden', async () => {
  const s = stand({ views: { one: said('p', 's1') } })
  const talk = s.conversationOf(one)
  await s.rest()
  assert.deepEqual([s.asked, s.waits()], [[], []])
  const stop = talk.watch(() => {}, 'view')
  await s.rest()
  assert.deepEqual([s.since(), s.waits(), s.focus.at(-1)], [['view one', 'topics p'], [LOOK_AFTER_MS.view], 'p'])
  s.hidden = true
  await s.pass()
  s.listeners.forEach(listener => listener({ project: 'p' }))
  await s.rest()
  assert.deepEqual([s.asked, s.waits()], [[], []], 'in the background')
  s.hidden = false
  s.visible.forEach(listener => listener())
  await s.rest()
  assert.deepEqual(s.since(), ['view one'], 'and at once when it is back')
  stop()
  await s.pass()
  assert.deepEqual([s.asked, s.waits(), s.listeners.size, s.answered.size, s.visible.size, s.focus.at(-1)], [[], [], 0, 0, 0, null])
})
await check('the view and the sign share one look, and with only the sign there are fewer', async () => {
  const s = stand({ views: { one: said('p', 's1') } })
  const talk = s.conversationOf(one)
  assert.equal(s.conversationOf({ ...one }), talk)
  const stops = [talk.watch(() => {}, 'sign')]
  await s.rest()
  assert.deepEqual([s.since(), s.waits()], [['view one', 'topics p'], [LOOK_AFTER_MS.sign]])
  stops.push(talk.watch(() => {}, 'view'))
  await s.rest()
  assert.deepEqual([s.since(), s.waits()], [['view one'], [LOOK_AFTER_MS.view]])
  stops[1]()
  await s.pass()
  assert.deepEqual([s.since(), s.waits()], [['view one'], [LOOK_AFTER_MS.sign]])
  stops[0]()
})
await check('the topics are read again only if they are other ones, the day is, or something was answered', async () => {
  const s = stand({ views: { one: said('p', 's1') } })
  const talk = s.conversationOf(one)
  talk.watch(() => {}, 'view')
  await s.rest(); s.since()
  await s.pass()
  assert.deepEqual(s.since(), ['view one'])
  const before = talk.get()
  s.views.one = said('p', 's1', { topic: 'D-1' })
  await s.pass()
  assert.deepEqual([s.since(), talk.get().design === before.design], [['view one'], true], 'another task, the same topics')
  s.views.one = said('p', 's2')
  await s.pass()
  assert.deepEqual(s.since(), ['view one', 'topics p'])
  s.day = 'tomorrow'
  await s.pass()
  assert.deepEqual(s.since(), ['view one', 'topics p'])
  s.answered.forEach(listener => listener('other'))
  await s.rest()
  assert.deepEqual(s.since(), [], 'an answer in another project')
  s.answered.forEach(listener => listener('p'))
  await s.rest()
  assert.deepEqual(s.since(), ['view one', 'topics p'])
})
await check('a change of its board is looked at once, that of another one not, and several at a time once more', async () => {
  const s = stand({ views: { one: said('p', null) } })
  s.conversationOf(one).watch(() => {}, 'view')
  await s.rest()
  assert.deepEqual(s.since(), ['view one'], 'without topics none are read')
  const tell = payload => s.listeners.forEach(listener => listener(payload))
  tell({ project: 'q' })
  await s.rest()
  assert.deepEqual(s.since(), [])
  tell({ project: 'p' }); tell({ project: 'p' }); tell({})
  await s.rest()
  assert.deepEqual(s.since(), ['view one', 'view one'])
})
await check('every conversation has its own state, also when the answer of one comes late', async () => {
  let late
  const s = stand({ views: { one: new Promise((resolve) => { late = resolve }), two: said('q', 's9') }, topics: { p: { mark: 'p' }, q: { mark: 'q' } } })
  const [first, second] = [s.conversationOf(one), s.conversationOf(two)]
  const stop = first.watch(() => {}, 'view')
  stop()
  second.watch(() => {}, 'view')
  await s.rest()
  late(said('p', 's1'))
  await s.rest()
  assert.deepEqual([second.get().view.project, second.get().design.mark, first.get().view.project], ['q', 'q', 'p'])
})
await check('the topics of the project before are gone at once, before the new ones are there', async () => {
  const s = stand({ views: { one: said('p', 's1') }, topics: { p: { mark: 'p' }, q: { mark: 'q' } } })
  const talk = s.conversationOf(one)
  const seen = []
  talk.watch(() => seen.push([talk.get().view?.project, talk.get().design?.mark]), 'view')
  await s.rest()
  s.views.one = said('q', 's1')
  await s.pass()
  assert.deepEqual(seen, [['p', undefined], ['p', 'p'], ['q', undefined], ['q', 'q']])
})
await check('what is known stays if FlowBoard cannot be reached, with the reason, until it is back', async () => {
  const s = stand({ views: { one: said('p', 's1') } })
  const talk = s.conversationOf(one)
  talk.watch(() => {}, 'view')
  await s.rest()
  s.views.one = { error: { message: 'gone' } }
  await s.pass()
  assert.deepEqual([talk.get().view.project, talk.get().problem.message, s.waits()], ['p', 'gone', [LOOK_AFTER_MS.view]])
  s.views.one = said('p', 's1')
  await s.pass()
  assert.equal(talk.get().problem, null)
  s.topics.p = { error: { message: 'topics gone' } }
  s.views.one = said('p', 's2')
  await s.pass()
  assert.deepEqual([talk.get().designProblem.message, Array.isArray(talk.get().design.topics)], ['topics gone', true])
  s.topics.p = {}
  s.since()
  await s.pass()
  assert.deepEqual([s.since(), talk.get().designProblem], [['view one', 'topics p'], null], 'and is tried again')
})
await check('topics the server was not done with are read again soon, but not for ever', async () => {
  const s = stand({ views: { one: said('p', 's1') }, topics: { p: { topics: [{ id: 'D-1', interpreted: false }] } } })
  s.conversationOf(one).watch(() => {}, 'view')
  await s.rest()
  assert.ok(s.waits()[0] < LOOK_AFTER_MS.view)
  for (let i = 0; i < 12; i++) await s.pass()
  assert.equal(s.since().filter(it => it === 'topics p').length, 6)
  assert.deepEqual(s.waits(), [LOOK_AFTER_MS.view])
})
await check('the board that is watched is that of the conversation, then that of the page again', () => {
  const sent = []
  const focus = createFocus(project => sent.push(project))
  focus.page('board'); focus.page('board'); focus.beside('talk'); focus.page('other'); focus.beside('talk'); focus.beside(null); focus.renew()
  assert.deepEqual(sent, ['board', 'talk', 'other', 'other'])
})

// --- A single task ---------------------------------------------------------

const requests = []
let answerWith = null
globalThis.window ??= {}
setApiTransport(async (path, init) => {
  requests.push([init.method, path, JSON.parse(init.body)])
  if (!answerWith) throw new TypeError('failed to fetch')
  return new Response(JSON.stringify(answerWith[1]), { status: answerWith[0], headers: { 'content-type': 'application/json' } })
})
const it = { id: 'T-1', title: 'Print the list' }

await check('an approval says what was done, and who watches hears of it', async () => {
  const heard = []
  const stop = onTaskAnswered(project => heard.push(project))
  answerWith = [200, { ok: true, task: {} }]
  assert.equal(await approveTask('p', it), '“Print the list” (T-1) is done.')
  assert.deepEqual([requests.pop(), heard], [['POST', '/api/projects/p/tasks/T-1/approve', { actor: 'human' }], ['p']])
  stop()
})
await check('without an answer nobody claims anything, and one that is through already is no error', async () => {
  answerWith = null
  assert.equal(await approveTask('p', it), null)
  assert.match(taskState('p', 'T-1').problem.title, /^Nobody knows yet whether this was approved$/)
  answerWith = [409, { error: 'Task T-1 is not in review (status: done); cannot approve', code: 'NOT_IN_REVIEW' }]
  assert.match(await approveTask('p', it), /was not in review any more\. Nothing was changed\.$/)
  assert.equal(taskState('p', 'T-1').problem, null)
  answerWith = [400, { error: 'No' }]
  assert.equal(await approveTask('p', it), null)
  assert.deepEqual(taskState('p', 'T-1').problem, { title: 'Nothing was approved', text: 'No.' })
})
await check('a task goes back with words only, and they stay until they have arrived', async () => {
  requests.length = 0
  assert.equal(await sendTaskBack('p', it), null)
  typeOff('p', 'T-1', '   ')
  assert.equal(await sendTaskBack('p', it), null)
  assert.deepEqual(requests, [], 'nothing is sent without')
  typeOff('p', 'T-1', ' The date is missing. ')
  answerWith = null
  await sendTaskBack('p', it)
  assert.equal(offText('p', 'T-1'), ' The date is missing. ')
  answerWith = [200, { ok: true, task: {} }]
  assert.match(await sendTaskBack('p', it), /is back at work, with your words\.$/)
  assert.deepEqual(requests.pop(), ['POST', '/api/projects/p/tasks/T-1/reject', { reason: 'The date is missing.', actor: 'human' }])
  assert.equal(offText('p', 'T-1'), '')
})

setApiTransport(null)
console.log(`\n✅ the view beside a chat: all ${passed} checks passed`)
process.exitCode = 0
