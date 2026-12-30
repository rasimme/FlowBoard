/**
 * T-543-10: what the design area makes of the data of the design API, without a
 * browser: the order of the page, texts without what is given as data, where a
 * link leads and what a click on a file does. See test-design-area-e2e.js for
 * the pages themselves.
 *
 * Run: node test-design-view.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import visibility from './file-visibility.js'
import { parseTopic, resolveTopic } from './design-format.mjs'
import {
  copyablePath, countOf, dateOf, fileAction, isPending, pageSections, projectPath, readLink, readNotice, readTarget, SECTION_ORDER,
  sortTopics, stateLabel, stateSentence, withoutListed,
} from './src/utils/designTopics.mjs'

process.exitCode = 1 // until the end is reached

let passed = 0
const check = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

const read = (text) => {
  const parsed = parseTopic(text)
  const { elements } = resolveTopic(parsed, { id: 'D-002', elementsOf: () => new Map([['member', { references: [] }]]), file: path => ({ state: 'ok', path }), topicAt: () => null })
  return { ...parsed, elements }
}

check('the page of the example has its sections in the order of the page', () => {
  const topic = read(readFileSync(new URL('../docs/reference/design-topic-example/design/D-002-loans.md', import.meta.url), 'utf8'))
  const page = pageSections(topic)
  assert.deepEqual(page.map(section => section.title), SECTION_ORDER)
  const loan = page.find(section => section.title === 'Parts').elements[0]
  assert.equal(withoutListed(loan.text, loan.listed), 'One tool, one member, a start and a due date. It ends when the tool is back and is kept after that.')
  const assumptions = page.find(section => section.title === 'Assumptions')
  assert.deepEqual([assumptions.text, assumptions.assumptions.length], ['', 2])
})
check('unknown sections follow in the order of the file, then what is in none; empty ones are left out', () => {
  const page = pageSections(read('# T\n\n### Loose\n\n## Wishes\n\nA.\n\n## why\n\nB.\n\n## Limits\n\n## Also\n\n### In it\n'))
  assert.deepEqual(page.map(section => [section.title, section.text, section.elements.map(element => element.id)]),
    [['Why', 'B.', []], ['Wishes', 'A.', []], ['Also', '', ['in-it']], ['In no section', '', ['loose']]])
})
check('text around items that are given as data stays, whatever it is', () => {
  const [a] = read('# T\n\n## Parts\n\n### A\n\nBefore.\n\n- to: [B](#b)\n- see [B](#b)\n- code: `x`\n\nAfter.\n\n### B\n').elements
  assert.equal(withoutListed(a.text, a.listed).replace(/\n+/g, '\n'), 'Before.\n- see [B](#b)\nAfter.')
  assert.equal(withoutListed('  indented', []), '  indented')
  assert.equal(withoutListed('no list'), 'no list')
})

check('links are read as the server reads them', () => {
  const lead = href => readLink(href, 'D-002')
  assert.deepEqual(lead('#R%C3%BCckmeldung'), { type: 'element', topic: 'D-002', element: 'rückmeldung' })
  assert.deepEqual(lead('D-1#Member'), { type: 'element', topic: 'D-001', element: 'member' })
  assert.deepEqual(lead('D-001'), { type: 'element', topic: 'D-001', element: null })
  for (const href of ['https://example.org', 'HTTP://example.org', 'mailto:a@example.org', '//example.org']) assert.equal(lead(href).type, 'web', href)
  for (const href of ['', undefined, 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/hosts', '.']) assert.equal(lead(href).type, 'none', String(href))
  assert.deepEqual(lead('./a/../no%20such.md#part'), { type: 'file', path: 'no such.md' })
  assert.deepEqual(lead('../specs/x.md'), { type: 'file', path: '../specs/x.md' })
  assert.deepEqual(lead('a/../../context/no%20such.md#part'), { type: 'file', path: '../context/no such.md' })
  assert.deepEqual(readTarget('#loan', 'D-002'), { type: 'element', topic: 'D-002', element: 'loan' })
  assert.equal(readTarget(null, 'D-002').type, 'none')
})
const { isEditorVisible } = visibility
check('Markdown directly in design/, context/ and specs/ opens in Files, as the file API allows, and nothing else', () => {
  const opens = { 'notes.md': 'design/notes.md', 'NOTES.MD': 'design/NOTES.MD', 'a b.md': 'design/a b.md', '../specs/T-001.md': 'specs/T-001.md', '../context/a.md': 'context/a.md' }
  for (const [file, path] of Object.entries(opens)) {
    assert.deepEqual([fileAction(file), projectPath(file).path, isEditorVisible(path)], ['open', path, true], file)
  }
  for (const file of ['assets/D-002/x.md', 'x.html', 'x.pen', 'x.json', '../specs/sub/T-001.md', '../context/x.html', '../PROJECT.md', '../other/x.md', '../../context/x.md', '/context/x.md', 'a\\b.md']) {
    assert.equal(fileAction(file), 'copy', file)
  }
  assert.equal(fileAction('a/list.png', [{ path: 'a/list.png' }]), 'show')
  assert.equal(fileAction('a/list.png', []), 'copy')
})
check('a copied path cannot press Enter in a terminal or read as another one', () => {
  assert.equal(copyablePath('a\nrm\u001b x'), 'arm x')
  assert.equal(copyablePath('src/\u202Egnp.\u2066exe\u2069\u200F'), 'src/gnp.exe')
  assert.equal(copyablePath('Räume/עברית \u{1F468}\u200D\u{1F33E}.md'), 'Räume/עברית \u{1F468}\u200D\u{1F33E}.md', 'ordinary names stay')
})
check('a reference is a path in the project, or said to be outside of it', () => {
  for (const [reference, path, outside] of [
    ['a/b.html', 'design/a/b.html', false], ['./a/../b.html', 'design/b.html', false], ['../specs/x.md', 'specs/x.md', false],
    ['/etc/hosts', '/etc/hosts', true], ['../../other/x.md', '../../other/x.md', true], ['..', '..', true],
  ]) assert.deepEqual(projectPath(reference), { path, outside }, reference)
})
check('HTML in a heading is part of the title, not of the id, and hides no section', () => {
  const topic = read('# A <Box>\n\n## Limits <!-- x -->\n\n### List<String>\n\n- to: [Map<K>](#list)\n')
  assert.deepEqual([topic.title, topic.sections[0].title], ['A <Box>', 'Limits'])
  const [{ id, title, relations }] = topic.elements
  assert.deepEqual([id, title, relations[0].name, relations[0].target], ['list', 'List<String>', 'Map<K>', '#list'])
})

check('states, versions and dates in words', () => {
  assert.equal(stateLabel('changed'), 'Changed since last check')
  assert.equal(stateLabel('something new'), 'State not known')
  assert.deepEqual([stateLabel('draft'), stateSentence({ state: 'draft', version: 1 })], ['No tasks linked', 'No tasks linked'], 'nothing says that it is unfinished')
  assert.equal(stateSentence({ state: 'changed', lastCheck: { version: 3 }, version: 4 }), 'Version 3 checked, version 4 open')
  assert.equal(stateSentence({ state: 'changed', lastCheck: { version: null }, version: 4 }), 'Changed since last check')
  assert.equal(stateSentence({ state: 'checked', lastCheck: { version: 4 }, version: 4 }), 'Checked, waiting for you')
  assert.deepEqual([stateLabel('built'), stateLabel('done')], ['Built, not checked', 'Done'])
  // What somebody said last about the text is what the change came after (T-576).
  const approved = { state: 'changed', version: 4, approval: { version: 3 } }
  assert.deepEqual([stateLabel('changed', approved), stateSentence(approved)], ['Changed since approval', 'Version 3 approved, version 4 open'])
  const comparedLater = { ...approved, approval: { version: 2 }, lastCheck: { version: 3, result: 'matches' } }
  assert.deepEqual([stateLabel('changed', comparedLater), stateSentence(comparedLater)], ['Changed since last check', 'Version 3 checked, version 4 open'])
  assert.match(dateOf('2026-03-14T12:00:00.000Z'), /^14 Mar 2026$/)
  assert.deepEqual([dateOf(null), dateOf('nonsense')], ['', ''])
  assert.deepEqual([countOf(1, 'open question'), countOf(2, 'open question')], ['1 open question', '2 open questions'])
})
check('topics that need a look come first, otherwise the order stays', () => {
  const topics = [['D-001', 'checked'], ['D-002', 'draft'], ['D-003', undefined], ['D-004', 'changed'], ['D-005', 'building'], ['D-006', 'changed'], ['D-007', 'done'], ['D-008', 'built']].map(([id, state]) => ({ id, state }))
  assert.deepEqual(sortTopics(topics).map(topic => topic.id), ['D-001', 'D-004', 'D-006', 'D-008', 'D-005', 'D-002', 'D-007', 'D-003'])
  assert.equal(topics[0].id, 'D-001', 'the given list stays')
})
check('a notice is split from its line; an image nobody looked at yet is known', () => {
  assert.deepEqual(readNotice('Line 12: Odd: this.'), { line: 12, message: 'Odd: this.' })
  assert.deepEqual(readNotice('The file is empty.'), { line: null, message: 'The file is empty.' })
  assert.deepEqual([isPending({ size: null, replaced: null }), isPending({ size: 3, replaced: null })], [true, false])
})

console.log(`\n${passed} passed, 0 failed`)
process.exitCode = 0
