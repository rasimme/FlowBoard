/**
 * T-557: the answers of an open question as data, only where its text leaves no doubt,
 * from the text of a topic up to what a view gets of it.
 *
 * Run: node test-design-question-answers.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LIMITS, parseTopic, resolveTopic } from './design-format.mjs'
import { pointsOf } from './src/utils/designPoints.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const parsed = text => parseTopic(`# T\n\n## Open questions\n\n### Which one?\n\n${text}\n\n## Parts\n\n### Loan\n`).openQuestions[0]
/** "Name*" for the one that stands out, null if there are no answers. */
const offered = (text) => {
  const { answers } = parsed(text)
  return answers ? answers.map(({ name, recommended }) => `${name}${recommended ? '*' : ''}`) : null
}
const none = (cases) => {
  for (const [why, text] of Object.entries(cases)) assert.equal(offered(text), null, why)
}

check('two or three items "Name: what follows" are the answers, beside what there was before', () => {
  const text = 'What it is about.\n\n- Yes: the list is\n  built **like this**.\n- Only the rows: late loans: as they are.\n\nRecommended: Yes.'
  const { checksum, ...question } = parsed(text)
  assert.deepEqual(question, {
    id: 'which-one', text: 'Which one?', details: text, recommended: 'Yes.', lead: 'What it is about.', cut: false,
    answers: [{ name: 'Yes', text: 'the list is built like this.', recommended: true }, { name: 'Only the rows', text: 'late loans: as they are.', recommended: false }],
  })
  assert.deepEqual(offered('- A: 1.\n- B: 2.\n- C: 3.'), ['A', 'B', 'C'])
  assert.deepEqual(offered('1. A: 1.\r\n2. B\r\n   or so: 2.\r\n'), ['A', 'B or so'])
  assert.deepEqual(offered('- **Yes:** all.\n- *No*: none.\n- `x`: that.'), ['Yes', 'No', 'x'])
  assert.deepEqual(offered('- Yes: use <b>.\n- No: see <https://example.org/a:b>.'), ['Yes', 'No'])
})
check('links, images and the recommendation are no answers, in the same list or in another one', () => {
  const aside = '- shows: [Loan](#loan)\n- file: [a.png](assets/D-001/a.png)\n- file: [a.html](assets/D-001/a.html)\n- code: `a`, `b`\n- manual: [Manual](https://example.org)\n- source: `app.pen`, page “Phone”, `q7XbT`'
  assert.deepEqual(offered(`- A: 1.\n- B: 2.\n- Recommended: B\n${aside}`), ['A', 'B*'])
  assert.deepEqual(offered(`${aside}\n\nText.\n\n- A: 1.\n- B: 2.\n\nRecommended: B`), ['A', 'B*'])
  assert.deepEqual(offered('- A: 1.\n- B: 2.\n- Recommended:'), ['A', 'B'])
})
check('only a name that is recommended exactly stands out', () => {
  const recommended = text => offered(`- Yes: 1.\n- No, never: 2.\n\n${text}`)
  assert.deepEqual(recommended('Recommended: yes'), ['Yes*', 'No, never'])
  assert.deepEqual(recommended('Recommended: **NO, never.**'), ['Yes', 'No, never*'])
  for (const text of ['', 'Recommended: Maybe', 'Recommended: Yes, once.', 'Recommended: Yes. It is safe.', 'Recommended: Yes or No, never', 'Recommended: No',
    'Recommended: Yes\n\nRecommended: No, never', '- Recommended: Yes\n- Recommended: No, never', 'Not recommended: Yes']) {
    assert.deepEqual(recommended(text), ['Yes', 'No, never'], text)
  }
  assert.deepEqual(recommended('Recommended: Yes\n\nRecommended: yes.'), ['Yes*', 'No, never'], 'the same twice is no contradiction')
  assert.deepEqual(offered('- Ja.: 1.\n- Für alle: 2.\n\nRecommended: fu\u0308r ALLE.'), ['Ja.', 'Für alle*'])
})
check('`lead` is the text without the answers and the recommendation, and only there if that is another one', () => {
  const lead = text => parsed(text).lead?.replace(/\n{2,}/g, '\n\n')
  assert.equal(lead('Text.\n\n- A: 1.\n- code: `a`\n- B: 2.\n- Recommended: A\n- source: `app.pen`\n\nWhy: it is fast.\n\nRecommended: A'), 'Text.\n\n- code: `a`\n\n- source: `app.pen`\n\nWhy: it is fast.')
  assert.equal(lead('- shows: [Loan](#loan)\n- A: 1.\n- B: 2.\n- file: [a.png](assets/D-001/a.png)'), '', 'images and relations are data as before')
  assert.equal(lead('One.\n\n- A: 1.\n- B\n\nRecommended: A'), 'One.\n\n- A: 1.\n- B', 'a list that is no answers stays')
  assert.equal(lead('One.\n\n- A: 1.\n- B'), undefined)
  assert.equal(lead('  - A: 1.\n  - B: 2.'), '')
})
check('another number of answers, or another list, gives none', () => none({
  'no text': '',
  'no list': 'Yes: 1.\n\nNo: 2.',
  'one answer': '- A: 1.',
  'one answer and a link': '- A: 1.\n- shows: [Loan](#loan)',
  'four answers': '- A: 1.\n- B: 2.\n- C: 3.\n- D: 4.',
  'two lists': '- A: 1.\n- B: 2.\n\nOr:\n\n- C: 3.\n- D: 4.',
  'two lists by their marker': '- A: 1.\n- B: 2.\n* C: 3.\n* D: 4.',
  'a list of something else too': '- A: 1.\n- B: 2.\n\nFirst\n\n1. ask',
  'a list in a quotation': '- A: 1.\n- B: 2.\n\n> - C: 3.\n> - D: 4.',
  'a list as code': '```\n- A: 1.\n- B: 2.\n```',
}))
check('an item that is anything but "Name: what follows" gives none', () => none({
  'a nested list': '- A: 1.\n  - more\n- B: 2.',
  'answers in a nested list': '- Either\n  - A: 1.\n  - B: 2.',
  'a second paragraph': '- A: 1.\n\n  More.\n- B: 2.',
  'no colon': '- A\n- B: 2.',
  'nothing after the colon': '- A:\n- B: 2.',
  'nothing before it': '- : 1.\n- B: 2.',
  'only signs before it': '- ?!: 1.\n- B: 2.',
  'an empty item': '-\n- A: 1.\n- B: 2.',
  'the same name twice': '- Yes: 1.\n- yes.: 2.',
  'a long name': `- ${'a'.repeat(LIMITS.answerName + 1)}: 1.\n- B: 2.`,
  'a colon in a word': '- See a:b\n- B: 2.',
  'a time': '- At 10:30: open.\n- B: 2.',
  'a colon in an address': '- See https://example.org for more\n- B: 2.',
  'a colon in a link': '- [Loan: all](https://example.org) of it\n- B: 2.',
  'a link before the colon': '- [Loan](https://example.org): all\n- B: 2.',
  'an address before the colon': '- <https://example.org>: all\n- B: 2.',
  'a colon in code': '- `a: b` is it\n- B: 2.',
  'HTML in the name': '- <b>A</b>: 1.\n- B: 2.',
  'an image in the name': '- ![x](a.png)A: 1.\n- B: 2.',
  'what turns the reading direction': '- A\u202Eb: 1.\n- B: 2.',
  'almost a relation, which has a notice': '- shows: the [Loan](#loan)\n- B: 2.',
  'almost a code entry': '- code: src/\n- B: 2.',
}))
check('a name of the longest length counts, by characters', () => {
  assert.deepEqual(offered(`- ${'😀a'.repeat(LIMITS.answerName / 2)}: 1.\n- B: 2.`)?.length, 2)
})
check('a text that is cut offers none, whatever it says', () => {
  const text = '- A: 1.\n- B: 2.\n\nRecommended: A'
  const long = parsed(`${text}\n\n${'word '.repeat(LIMITS.question / 5)}`)
  assert.deepEqual([long.cut, 'answers' in long, 'lead' in long, long.recommended], [true, false, false, null])
  // The room is that of all questions together.
  const many = parseTopic(`# T\n\n## Open questions\n${Array.from({ length: 30 }, (_, i) => `\n### Q${i}?\n\n${text}\n\n${'word '.repeat(700)}\n`).join('')}`).openQuestions
  assert.ok(many.some(({ cut }) => cut) && many.some(({ cut }) => !cut))
  for (const { cut, answers } of many) assert.equal(Boolean(answers), !cut)
})
check('they arrive at the point of a view, as an empty list if there are none', () => {
  const read = parseTopic('# T\n\n## Open questions\n\n### Q?\n\n- A: 1.\n- B: 2.\n\nRecommended: A\n\n### R?\n\nText.\n')
  const { openQuestions } = resolveTopic(read, { id: 'D-001', elementsOf: () => undefined, file: path => ({ state: 'ok', path }), topicAt: () => null })
  const { questions } = pointsOf({ id: 'D-001', title: 'T', revision: 'r', openQuestions, assumptions: [] })
  assert.deepEqual(questions.map(({ answers }) => answers), [[{ name: 'A', text: '1.', recommended: true }, { name: 'B', text: '2.', recommended: false }], []])
  assert.deepEqual([questions[0].recommended, questions.map(({ lead }) => lead)], ['A', ['', 'Text.']])
})
check('the examples of the format offer what they say', () => {
  const doc = fs.readFileSync(new URL('../docs/reference/design-topics.md', import.meta.url), 'utf8')
  const examples = [...doc.matchAll(/```markdown\n(### (?:Who may|Should)[\s\S]*?)```/g)].map(([, text]) => parseTopic(`# T\n\n## Open questions\n\n${text}`).openQuestions[0].answers?.map(({ name }) => name))
  assert.deepEqual(examples, [['Only volunteers', 'Members too, through the reminder'], ['Yes', 'Only the rows']])
})
check('many answers are read in time that grows with the text', () => {
  const textOf = count => `# T\n\n## Open questions\n\n### Q?\n\n${'- A: [x](#x) `a: b`\n'.repeat(count)}`
  // The time of this process on the processor: that of others does not count. The fastest of
  // some rounds, in turns, so that a slower moment meets both texts.
  const [short, long] = [2000, 8000].map(count => ({ text: textOf(count), best: Infinity }))
  const time = (one) => {
    const before = process.cpuUsage()
    parseTopic(one.text)
    const { user, system } = process.cpuUsage(before)
    one.best = Math.min(one.best, user + system)
  }
  time(short) // compiles
  short.best = Infinity
  for (let round = 0; round < 3; round++) [short, long, short].forEach(time)
  const times = long.best / short.best
  assert.ok(times < 9, `four times the text took ${times.toFixed(1)} times as long`) // about 6, and 16 with the square of it
})

console.log(`\n${passed} passed`)
process.exitCode = 0
