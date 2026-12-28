'use strict';

/**
 * T-543-2: the format of docs/reference/design-topics.md as FlowBoard reads it.
 * The example and every table (ids, link targets, relations, unusual
 * structure) are taken from that page and from its example files, so a change
 * there is checked against the code.
 *
 * Run: node test-design-topics.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createDesignReader } = require('./design-reader.js');

const REPO = path.resolve(__dirname, '..');
const DOC = fs.readFileSync(path.join(REPO, 'docs/reference/design-topics.md'), 'utf8');
const EXAMPLE = path.join(REPO, 'docs/reference/design-topic-example/design');
const example = file => fs.readFileSync(path.join(EXAMPLE, file), 'utf8');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.message}`); }
}

// The cells of a table row; | does not occur inside a cell.
const rows = head => (DOC.split(`${head}\n`)[1] || '').split('\n\n')[0].split('\n').slice(1)
  .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
// A cell that starts with a code span: the code, and what follows it.
function codeCell(cell) {
  const match = /^(`+) ?(.*?) ?\1(.*)$/.exec(cell);
  assert.ok(match, `no code span in ${cell}`);
  return { code: match[2], rest: match[3].trim() };
}
const code = cell => codeCell(cell).code;

// A reader over throwaway projects; the path guard is the one rule the reader
// relies on from the server: the real file lies in the area it was asked for.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-design-topics-'));
function resolveFile(projectDir, filePath) {
  let real;
  try { real = fs.realpathSync(path.join(projectDir, filePath)); } catch { return { ok: false, code: 404 }; }
  const area = path.join(fs.realpathSync(projectDir), filePath.split('/')[0]);
  return real.startsWith(area + path.sep) ? { ok: true, resolved: real } : { ok: false, code: 403 };
}
const reader = createDesignReader({ projectsDir: root, resolveFile });

let projects = 0;
function project(files) {
  const name = `p${++projects}`;
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, name, 'design', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return name;
}
const read = async (content, others = {}) => reader.getTopic(project({ 'D-002-probe.md': content, ...others }), 'D-002');
const relations = topic => topic.elements.flatMap(element => element.relations);
const references = topic => topic.elements.flatMap(element => element.references);
const element = (topic, id) => topic.elements.find(e => e.id === id);

async function ids() {
  console.log('# 1. ids and link targets, from the tables');
  const headings = rows('| Heading | Id |').map(([heading, id]) => [code(heading), code(id)]);
  const targets = rows('| Target | Id it leads to |').map(([target, id]) => [code(target), id === 'none' ? null : code(id)]);
  const text = headings.map(([heading]) => heading).join('\n\n');

  await check(`the ${headings.length} headings of the table get the listed ids`, async () => {
    const { parseTopic } = await import('./design-format.mjs');
    assert.ok(headings.length >= 17);
    assert.deepEqual(parseTopic(text).headings.map(h => h.id), headings.map(([, id]) => id));
  });
  await check('title, section and element whose id was taken get a notice, deeper headings do not', async () => {
    const topic = await read(text);
    const about = id => topic.warnings.filter(w => w.includes(`"${id}"`));
    // `### Steps` is an element whose id the `####` heading above it had taken.
    for (const id of ['rückmeldung-1', 'tool-2', 'untitled-1', 'steps-1']) assert.equal(about(id).length, 1, id);
    assert.equal(about('untitled').length, 1, 'an element without a usable id');
    const repeated = await read('# T\n\n#### Steps\n\n#### Steps\n');
    assert.deepEqual(repeated.warnings, []);
  });
  await check(`the ${targets.length} link targets of the table lead where it says`, async () => {
    assert.ok(targets.length >= 6);
    const items = targets.map(([target]) => `- to: [x](${target})`).join('\n');
    const topic = await read(`${text}\n\n## Behavior\n\n### Probe of targets\n\n${items}\n`);
    const found = element(topic, 'probe-of-targets').relations.map(r => r.target);
    assert.deepEqual(found, targets.map(([, id]) => id && `#${id}`));
    const unmatched = targets.filter(([, id]) => !id).length;
    assert.equal(topic.warnings.filter(w => /leads to no element/.test(w)).length, unmatched);
  });
}

async function relationRows() {
  console.log('# 2. list items, one topic per row of the relation table');
  const table = rows('| Markdown | Read as | Notice |');
  const image = fs.readFileSync(path.join(EXAMPLE, 'assets/D-002/loan-list.png'));
  await check(`the table has its rows (${table.length})`, () => assert.ok(table.length >= 20));

  for (const [markdown, readAs, notice] of table) {
    await check(`${markdown} → ${readAs}; notice: ${notice}`, async () => {
      const { code: item, rest: how } = codeCell(markdown);
      if (how === 'nested in an assumption') {
        const { assumptions: [assumption], warnings } = await read(`# Probe\n\n## Screens\n\n### Loan\n\n- file: [a.png](a.png)\n\n## Assumptions\n\n- One.\n  ${item}\n`, { 'a.png': image });
        assert.deepEqual([readAs, notice], ['relation of the assumption to `#loan`', 'no']);
        assert.deepEqual([assumption.said, assumption.images.map(({ title }) => title), warnings], ['One.', ['Loan'], []]);
        return;
      }
      const variants = {
        '': [item, ''],
        'without such a topic': [item, ''],
        'with a link definition': [item, '\n[loan]: #loan\n'],
        'nested in another item': [`- parent\n  ${item}`, ''],
        'with an item nested in it': [`${item}\n  - more`, ''],
      };
      assert.ok(how in variants, `the test does not know "${how}"`);
      const [list, after] = variants[how];
      const topic = await read(`# Probe\n\n## Parts\n\n### Loan\n\nText.\n\n### Tool\n\nText.\n\n### Probe element\n\n${list}\n${after}`, {
        'D-001-members.md': example('D-001-members.md'),
        'assets/D-002/loan-list.png': image,
      });
      const probe = element(topic, 'probe-element');
      const label = /^[-*] ([^:]+):/.exec(item)?.[1];
      const plain = probe.relations.length === 0 && probe.references.length === 0;
      let match;
      if ((match = /^relation to (?:the whole topic )?`([^`]+)`$/.exec(readAs))) {
        assert.deepEqual(probe.relations, [{ label, name: /\[([^\]]+)\]/.exec(item)[1], target: match[1] }]);
        assert.equal(probe.references.length, 0);
      } else if (readAs === 'relation without a target') {
        assert.deepEqual(probe.relations, [{ label, name: 'Gone', target: null }]);
      } else if (readAs === 'text') {
        assert.ok(plain, JSON.stringify(probe));
        assert.ok(probe.text.includes(item), 'the item stays in the text');
      } else if ((match = /^(reference|two references), `(\w+)`$/.exec(readAs))) {
        assert.equal(probe.relations.length, 0);
        assert.deepEqual(probe.references.map(r => [r.label, r.kind]), Array(match[1] === 'reference' ? 1 : 2).fill([label, match[2]]));
      } else assert.fail(`the test does not know "${readAs}"`);
      if (/^no$/.test(notice)) assert.deepEqual(topic.warnings, []);
      else {
        assert.ok(/^yes/.test(notice), `the test does not know the notice "${notice}"`);
        assert.ok(topic.warnings.length > 0, 'a notice');
        assert.ok(topic.warnings.every(w => /^Line \d+: /.test(w)), 'the notice names the line');
      }
    });
  }
}

async function structureRows() {
  console.log('# 3. unusual structure, one topic per row of its table');
  // What each row describes, written as a topic. A new row needs a case here.
  const cases = {
    'No title, or an empty one': async () => {
      for (const content of ['Goal.\n\n## Why\n\nBecause.\n', '#\n\nGoal.\n']) {
        const topic = await read(content);
        assert.equal(topic.title, 'probe');
        assert.equal(topic.goal, 'Goal.');
        assert.equal(topic.warnings.length, 1);
      }
    },
    'Another first-level heading': async () => {
      const topic = await read('# T\n\nGoal.\n\n# Parts\n\n### A\n\n# Other\n\nText.\n\n### B\n');
      assert.equal(topic.goal, 'Goal.');
      assert.deepEqual(topic.elements.map(e => [e.id, e.kind]), [['a', 'part'], ['b', 'other']]);
      assert.equal(topic.warnings.filter(w => /another first-level heading/.test(w)).length, 2);
    },
    'Text or headings before the title': async () => {
      const topic = await read('Before.\n\n## Parts\n\n### A\n\nOf A.\n\n# T\n\nAfter.\n\n### B\n');
      assert.equal(topic.goal, 'Before.\n\nAfter.');
      assert.equal(topic.title, 'T');
      assert.equal(element(topic, 'a').kind, 'part');
      assert.equal(element(topic, 'a').text, 'Of A.');
      assert.equal(element(topic, 'b').kind, 'other', 'the title ends the section before it');
      assert.equal(topic.warnings.filter(w => /before the title/.test(w)).length, 1);
    },
    'An element before the first section': async () => {
      const topic = await read('# T\n\nGoal.\n\n### Early\n\nOf it.\n\n## Why\n\nBecause.\n');
      assert.equal(topic.goal, 'Goal.');
      assert.deepEqual(topic.elements.map(e => [e.id, e.kind, e.text]), [['early', 'other', 'Of it.']]);
      assert.equal(topic.warnings.length, 1);
    },
    'The same section twice': async () => {
      const content = '# T\n\n## Parts\n\n### A\n\n## Why\n\nOne.\n\n## parts\n\n### B\n';
      const topic = await read(content);
      assert.deepEqual(topic.elements.map(e => [e.id, e.kind]), [['a', 'part'], ['b', 'part']]);
      assert.equal(topic.warnings.filter(w => /occurs twice/.test(w)).length, 1);
      const { parseTopic } = await import('./design-format.mjs');
      assert.deepEqual(parseTopic(content).sections.map(s => [s.title, s.text]), [["Parts", ""], ["Why", "One."]]);
    },
    'A heading under Assumptions': async () => {
      const topic = await read('# T\n\n## Assumptions\n\n- Kept.\n\n### Detail\n\n- not an assumption\n');
      assert.deepEqual(topic.assumptions.map(a => a.text), ['Kept.']);
      assert.deepEqual(topic.elements.map(e => [e.id, e.kind, e.text]), [['detail', 'other', '- not an assumption']]);
      assert.equal(topic.warnings.length, 1);
    },
    'A list item directly under Open questions': async () => {
      const topic = await read('# T\n\n## Open questions\n\n- really?\n\n### Why so?\n\nText.\n');
      assert.deepEqual(topic.openQuestions.map(({ checksum, ...rest }) => rest), [{ id: 'why-so', text: 'Why so?', details: 'Text.', recommended: null, cut: false }]);
      assert.equal(topic.warnings.length, 1);
    },
    'A YAML header': async () => {
      const content = '---\nowner: someone\n---\n# T\n\nGoal.\n';
      const topic = await read(content);
      assert.deepEqual([topic.title, topic.goal, topic.content], ['T', 'Goal.', content]);
      assert.equal(topic.warnings.length, 1);
      // With a blank line or a "#" line between, it is ordinary text.
      for (const ordinary of ['---\n\nowner: someone\n---\n# T\n', '---\n# owner\n---\n# T\n']) {
        assert.ok(!(await read(ordinary)).warnings.some(w => /YAML/.test(w)), ordinary);
      }
    },
  };
  const table = rows('| Case | Read as |').map(([name]) => name);
  await check('every row of the table has a case', () => assert.deepEqual(table, Object.keys(cases)));
  for (const name of table) await check(name, cases[name] || (() => assert.fail('no case')));

  await check('headings in code, quotations and list items structure nothing and get no id', async () => {
    const topic = await read('# T\n\n## Parts\n\n```\n### A\n```\n\n> ### A\n\n- ### A\n\n### A\n\n#### Deeper\n\nx\n');
    assert.deepEqual(topic.elements.map(e => e.id), ['a']);
    assert.ok(element(topic, 'a').text.includes('#### Deeper'));
    assert.deepEqual(topic.warnings, []);
  });
  await check('section names ignore case and nothing else; an unknown one gets a notice', async () => {
    const topic = await read('# T\n\n## OPEN QUESTIONS\n\n### Q?\n\n## Part\n\n### A\n');
    assert.deepEqual(topic.elements.map(e => e.kind), ['question', 'other']);
    assert.equal(topic.warnings.filter(w => /Unknown section "Part"/.test(w)).length, 1);
  });
}

// What the text of the example says, read line by line and independently of the
// code under test.
function outline(text) {
  const KINDS = { Screens: 'screen', Parts: 'part', Decisions: 'decision', 'Open questions': 'question' };
  const slug = title => title.toLowerCase().replace(/[^\p{L}\p{N}\- ]/gu, '').replace(/ /g, '-');
  const found = { title: /^# (.+)$/m.exec(text)[1], goal: /^# .+\n\n([\s\S]*?)\n\n## /m.exec(text)[1], elements: [], assumptions: [] };
  let section = null, current = null;
  for (const line of text.split('\n')) {
    let match;
    if ((match = /^## (.+)$/.exec(line))) { section = match[1]; current = null; continue; }
    if ((match = /^### (.+)$/.exec(line))) {
      current = { id: slug(match[1]), kind: KINDS[section] || 'other', section: slug(section), title: match[1], relations: [], references: [], items: [] };
      found.elements.push(current);
      continue;
    }
    if (section === 'Assumptions') {
      if (/^- /.test(line)) found.assumptions.push(line.slice(2));
      else if (/^ {2}\S/.test(line)) found.assumptions.push(`${found.assumptions.pop()}\n${line.slice(2)}`);
      continue;
    }
    if (current && (match = /^- code: (.+)$/.exec(line))) {
      for (const entry of match[1].match(/`[^`]+`/g)) current.references.push({ label: 'code', path: entry.slice(1, -1), kind: 'code' });
      current.items.push(line);
    } else if (current && (match = /^- ([^:]+): \[([^\]]+)\]\(([^)]+)\)$/.exec(line))) {
      const [, label, name, target] = match;
      if (/^(D-\d{3})?#/.test(target)) current.relations.push({ label, name, target });
      else current.references.push({ label, name, path: target, kind: /\.png$/.test(target) ? 'image' : 'file' });
      current.items.push(line);
    }
  }
  return found;
}

async function sectionsAndTexts() {
  console.log('# 6. sections');
  await check('sections come in file order with their own text, without elements; twice is one', async () => {
    const topic = await read('# T\n\n## Why\n\nBecause.\n\n#### Deeper\n\nStill why.\n\n## parts\n\n### A\n\nOf A.\n\n## Wishes\n\n## Parts\n\nMore on parts.\n\n### B\n\n# Behavior\n\n- One.\n\n```\n## not a section\n```\n');
    assert.deepEqual(topic.sections, [
      { id: 'why', title: 'Why', text: 'Because.\n\n#### Deeper\n\nStill why.', listed: [] },
      { id: 'parts', title: 'Parts', text: 'More on parts.', listed: [] },
      { id: 'wishes', title: 'Wishes', text: '', listed: [] },
      { id: 'behavior', title: 'Behavior', text: '- One.\n\n```\n## not a section\n```', listed: [] },
    ]);
  });
  await check('`listed` names the items given as data, and only those (T-543-10)', async () => {
    const cut = ({ text, listed }) => listed.map(([from, to]) => text.slice(from, to));
    const topic = await read(['# T', '', '## Assumptions', '', '', '- One.', '', '## Parts', '', '### A', '', '', 'Ä 😀 text.', '', '1. to: [B](#b)', '2. see [B](#b)', '3. code: `x`, `y`', '',
      '### B', '', '## Assumptions', '', 'A sentence.', '', '* Two,', '  going on.', '', '### Not one', '', '- no', ''].join('\r\n'));
    assert.deepEqual(cut(topic.sections[0]), ['- One.', '* Two,\r\n  going on.'], 'also over two parts of a section');
    assert.deepEqual(cut(element(topic, 'a')), ['1. to: [B](#b)', '3. code: `x`, `y`']);
    assert.deepEqual([cut(element(topic, 'b')), cut(element(topic, 'not-one'))], [[], []]);
  });
  await check('a question comes with its text, without its relations, and with what is recommended (T-543-22)', async () => {
    const questions = async (...texts) => (await read(`# T\n\n## Open questions\n\n${texts.map((text, i) => `### Q${i}?\n\n${text}`).join('\n\n')}\n\n## Parts\n\n### Loan\n`)).openQuestions.map(({ checksum, ...rest }) => rest);
    const text = 'What it is about.\n\n- A: safe.\n- B: fast.\n\nRecommended: **B**, once\nper `loan`.\n\nWhy: it is fast.';
    assert.deepEqual(await questions(`${text}\n\n- concerns: [Loan](#loan)`), [{ id: 'q0', text: 'Q0?', details: text, recommended: 'B, once per loan.', cut: false,
      lead: 'What it is about.\n\n\n\n\n\n\nWhy: it is fast.', answers: [{ name: 'A', text: 'safe.', recommended: false }, { name: 'B', text: 'fast.', recommended: false }] }]);
    assert.deepEqual(await questions('- concerns: [Loan](#loan)', ''), [0, 1].map(i => ({ id: `q${i}`, text: `Q${i}?`, details: '', recommended: null, cut: false })), 'a relation explains nothing');
    // What starts with the word counts, wherever it stands on the first level, and nothing else.
    const says = async (...texts) => (await questions(...texts)).map(({ recommended }) => recommended);
    assert.deepEqual(await says('- A\n- **Recommended:** A', 'recommended: A\n\nRecommended: B', 'Not Recommended: A', 'Recommended:', '```\nRecommended: A\n```', '> Recommended: A'), ['A', 'A', null, null, null, null]);
    assert.equal((await questions('- file: [a.txt](a.txt)'))[0].details, '- file: [a.txt](a.txt)', 'a file is part of the explanation');
  });
  await check('a question and an assumption name the images they link to themselves, one step and no further (T-543-28)', async () => {
    const topic = await read(`# T

## Screens

### List

- file: [list.png](list.png)
- shows: [Loan](#loan)

### Two

- file: [a.png](a.png)
- file: [b.png](b.png)
- file: [b again](b.png)
- file: [draft.html](draft.html)

## Parts

### Loan

- shown in: [List](#list)

## Assumptions

- 2026-03-10, planner: Rows, not cards.
  - shows: [List](#list)
- 2026-03-10, planner: Fourteen days.

## Open questions

### Like this?

Is it right?

- shows: [List](#list)
- concerns: [Two](#two)
- shows: [List again](#list)

### Which one?

- file: [new.png](new.png)
- Small: [small.png](small.png)

### How long?

- concerns: [Loan](#loan)

### And this?

- shows: [Gone](#gone)
- Recommended: [new.png](new.png)
`);
    const image = (file, title) => ({ topic: topic.id, path: file, title });
    const [like, which, long, gone] = topic.openQuestions;
    assert.deepEqual(like.images, [image('list.png', 'List'), image('a.png', 'Two: a.png'), image('b.png', 'Two: b.png')]);
    assert.deepEqual([which.images, which.details], [[image('new.png', 'new.png'), image('small.png', 'Small: small.png')], ''], 'what is given as data is not in the text too');
    assert.deepEqual([Object.hasOwn(long, 'images'), Object.hasOwn(long, 'moreImages')], [false, false], 'the screens that show a part are not meant by whoever names the part');
    assert.deepEqual([gone.images, gone.details], [[image('new.png', 'Recommended: new.png')], '- Recommended: [new.png](new.png)']);
    assert.deepEqual(topic.assumptions.map(({ images }) => images), [[image('list.png', 'List')], undefined]);
    assert.deepEqual([topic.assumptions[0].said, Object.keys(topic.assumptions[1])], ['2026-03-10, planner: Rows, not cards.', ['id', 'text']]);
    assert.ok(topic.assumptions[0].text.endsWith('\n- shows: [List](#list)'), 'the text stays as it is, and so does its id');
  });
  await check('a link below an assumption that shows nothing is named in a notice (T-543-28)', async () => {
    const { warnings, assumptions } = await read('# T\n\n## Assumptions\n\n- One.\n  - shows: [Gone](#gone)\n- Two.\n  - file: [a.png](a.png)\n- Three.\n  - more: [B](b.txt)\n');
    assert.equal(warnings.length, 2, warnings.join(' '));
    assert.match(warnings[0], /^Line 6: The link to "#gone" leads to no element/);
    assert.match(warnings[1], /^Line 8: An image below an assumption is kept as text; put it in an element under Screens/);
    assert.ok(assumptions.every(assumption => !assumption.images));
  });
  await check('a link that is not right below its assumption is named in a notice, and stays what it is (T-543-26)', async () => {
    const { warnings, assumptions } = await read('# T\n\n## Parts\n\n### List\n\n## Assumptions\n\n- One.\n- shows: [List](#list)\n- Two.\n  - Because:\n    - shows: [List](#list)\n- Three, as in [List](#list)\n- more: [B](https://example.org)\n');
    assert.deepEqual(warnings, [
      'Line 10: This link is read as an assumption of its own; if it belongs to the one above, indent it as far as the text of that one.',
      'Line 13: This link is kept as text; to belong to an assumption, it has to be an item right below it.',
    ]);
    assert.deepEqual(assumptions.map(({ text }) => text.split('\n')[0]), ['One.', 'shows: [List](#list)', 'Two.', 'Three, as in [List](#list)', 'more: [B](https://example.org)']);
  });
  await check('an assumption shows an image of another topic, though nothing else of its own topic leads there (T-543-26)', async () => {
    const { assumptions, warnings } = await read('# T\n\n## Assumptions\n\n- One.\n  - shows: [List](D-001#list)\n', { 'D-001-other.md': '# U\n\n## Screens\n\n### List\n\n- file: [l.png](l.png)\n', 'l.png': 'x' });
    assert.deepEqual([assumptions[0].images, warnings], [[{ topic: 'D-001', path: 'l.png', title: 'List' }], []]);
  });
  await check('an image of another topic comes with that topic, and very many are counted, not listed (T-543-28)', async () => {
    const { parseTopic, resolveTopic } = await import('./design-format.mjs');
    let looked = [];
    const resolve = (text, others = {}) => {
      looked = [];
      const parsed = Object.fromEntries(Object.entries(others).map(([id, other]) => [id, new Map(parseTopic(other).elements.map(element => [element.id, element]))]));
      return resolveTopic(parseTopic(text), { id: 'D-001', elementsOf: id => parsed[id], file: (written) => { looked.push(written); return { state: 'ok', path: written }; }, topicAt: () => null });
    };
    const { openQuestions: [elsewhere] } = resolve('# T\n\n## Open questions\n\n### Q?\n\n- shows: [List](D-002#list)\n', { 'D-002': '# U\n\n## Screens\n\n### List\n\n- file: [l.png](l.png)\n' });
    assert.deepEqual(elsewhere.images, [{ topic: 'D-002', path: 'l.png', title: 'List' }]);
    const files = (count, length = 1) => Array.from({ length: count }, (_, i) => `- file: [f](${'x'.repeat(length)}${i}.png)`).join('\n');
    const { openQuestions: [many] } = resolve(`# T\n\n## Open questions\n\n### Q?\n\n${files(30)}\n`);
    assert.deepEqual([many.images.length, many.moreImages], [12, 18]);
    // Also those of many elements together are 12, and no more files are looked for in another topic (T-543-26).
    const screens = count => Array.from({ length: count }, (_, i) => `### S${i}\n\n- file: [a](a${i}.png)\n- file: [b](b${i}.png)`).join('\n\n');
    const names = (count, from = '') => Array.from({ length: count }, (_, i) => `- shows: [S](${from}#s${i})`).join('\n');
    const { openQuestions: [together] } = resolve(`# T\n\n## Screens\n\n${screens(9)}\n\n## Open questions\n\n### Q?\n\n${names(9)}\n`);
    assert.deepEqual([together.images.length, together.moreImages, together.images.at(-1).path], [12, 6, 'b5.png']);
    const { openQuestions: [far] } = resolve(`# T\n\n## Open questions\n\n### Q?\n\n${names(400, 'D-002')}\n`, { 'D-002': `# U\n\n## Screens\n\n${screens(400)}\n` });
    assert.deepEqual([far.images.length, far.moreImages, looked.length], [12, 788, 12]);
    // A path no file can have takes no room from those that come after it.
    const { openQuestions: [first, second] } = resolve(`# T\n\n## Open questions\n\n### Q?\n\n- file: [x](${'x'.repeat(20000)}.png)\n- file: [a.png](a.png)\n\n### R?\n\n- file: [b.png](b.png)\n`);
    assert.deepEqual([first.images.map(({ path: file }) => file), first.moreImages, second.images.map(({ path: file }) => file)], [['a.png'], 1, ['b.png']]);
    // The same file counts once, however it is written, and so does a path no file can have.
    const twice = (count, more = '') => {
      const element = before => `${more}${Array.from({ length: count }, (_, i) => `- file: [f](${before}a${i}.png)`).join('\n')}`;
      const { openQuestions: [question] } = resolve(`# T\n\n## Screens\n\n### A\n\n${element('')}\n\n### B\n\n${element('./x/../')}\n\n## Open questions\n\n### Q?\n\n- shows: [A](#a)\n- shows: [B](#b)\n`);
      return [question.images.length, question.moreImages ?? 0];
    };
    assert.deepEqual(twice(12), [12, 0], 'none is left out');
    assert.deepEqual(twice(3, `- file: [x](${'x'.repeat(2000)}.png)\n`), [3, 1], 'only the long one is');
    // One element with very many images, named by very many questions.
    const text = `# T\n\n## Screens\n\n### All\n\n${files(4000, 60)}\n\n## Open questions\n\n${Array.from({ length: 4000 }, (_, i) => `### Q${i}?\n\n- shows: [All](#all)`).join('\n\n')}\n`;
    const started = performance.now();
    const parsed = parseTopic(text);
    const read = performance.now();
    const { openQuestions } = resolveTopic(parsed, { id: 'D-001', elementsOf: () => undefined, file: path => ({ state: 'ok', path }), topicAt: () => null });
    const [reading, resolving] = [read - started, performance.now() - read];
    const listed = openQuestions.flatMap(({ images = [] }) => images);
    assert.ok(listed.reduce((sum, { path: file, title }) => sum + file.length + title.length, 0) <= 16 * 1024 && listed.length > 100);
    assert.equal(openQuestions.at(-1).moreImages, 4000);
    // Compared on the same computer, however slow it is (T-543-31): 3 percent of the time reading
    // takes, but 65 if each question looks at each image.
    assert.ok(resolving < reading / 4, `${Math.round(resolving)} ms, and reading ${Math.round(reading)}`);
  });
  await check('an item that is a relation recommends nothing: only what can be read is offered (T-543-22)', async () => {
    const { openQuestions: [relation, both, file] } = await read('# T\n\n## Parts\n\n### Loan\n\n## Open questions\n\n### A?\n\n- Recommended: [Loan](#loan)\n\n### B?\n\n- Recommended: [Loan](#loan)\n- Recommended: Both\n\n### C?\n\n- Recommended: [a.png](a.png)\n');
    assert.deepEqual([relation.details, relation.recommended], ['', null]);
    assert.deepEqual([both.details, both.recommended], ['- Recommended: Both', 'Both']);
    assert.deepEqual([file.details, file.recommended], ['- Recommended: [a.png](a.png)', 'a.png']);
  });
  await check('the checksum of a question follows its words, and nothing else (T-543-22)', async () => {
    const of = async (text, more = '') => (await read(`# T\n\n${more}## Parts\n\n### Loan\n\n## Open questions\n\n### Q?\n\n${text}\n`)).openQuestions[0].checksum;
    const first = await of('One.\n\nRecommended: A');
    assert.match(first, /^[0-9a-f]{12}$/);
    assert.deepEqual(await Promise.all([of('One.\n\n\nRecommended:  A'), of('One.\n\nRecommended: A', 'A goal.\n\n'), of('One.\n\nRecommended: A\n\n- concerns: [Loan](#loan)')]), [first, first, first]);
    assert.notEqual(await of('One.\n\nRecommended: B'), first);
    assert.equal(await of('One.\n\nRecommended: A\n\n- file: [a.png](a.png)'), first, 'its images are named beside it');
    const long = 'word '.repeat(2000);
    assert.notEqual(await of(`${long}A`), await of(`${long}B`), 'also behind the place where the text is cut');
  });
  await check('a text without spaces is cut between two characters, and long white space costs no time (T-543-22)', async () => {
    const cut = async text => (await read(`# T\n\n## Open questions\n\n### Q?\n\n${text}\n`)).openQuestions[0];
    for (const text of ['x'.repeat(5000), `Yes: ${'\u6587'.repeat(5000)}`, `x${'\u{1F600}'.repeat(3000)}`]) {
      const { details, cut: isCut } = await cut(text);
      assert.ok(isCut && details.length >= 3999 && details.length <= 4000 && text.startsWith(details), String(details.length));
      assert.ok(details.isWellFormed());
    }
    const { parseTopic } = await import('./design-format.mjs');
    const parse = (length) => {
      const text = `# T\n\n## Open questions\n\n### Q?\n\nA${' '.repeat(length)}B\n`;
      const started = performance.now();
      parseTopic(text);
      return performance.now() - started;
    };
    parse(1000);
    // Quadratic time would be sixteen times as long, and seconds.
    const [short, long] = [Math.min(parse(20000), parse(20000)), Math.min(parse(80000), parse(80000))];
    assert.ok(long < Math.max(200, short * 12), `${Math.round(short)} ms became ${Math.round(long)} ms`);
  });
  await check('a long question is cut and says so, and all questions of a topic have a common limit (T-543-22)', async () => {
    const long = `${'word '.repeat(1000)}\n\nRecommended: yes`;
    const { openQuestions, elements } = await read(`# T\n\n## Open questions\n\n${Array.from({ length: 40 }, (_, i) => `### Q${i}?\n\n${long}`).join('\n\n')}\n\n### Last?\n\nShort.\n`);
    assert.ok(openQuestions[0].details.length <= 4000 && openQuestions[0].details.length > 3900 && openQuestions[0].details.endsWith('word'));
    assert.deepEqual([openQuestions[0].cut, openQuestions[0].recommended], [true, null], 'nobody is offered what cannot be read there');
    assert.ok(openQuestions.reduce((sum, { details }) => sum + details.length, 0) <= 64 * 1024);
    assert.deepEqual([openQuestions[40].details, openQuestions[40].cut], ['', true], 'cut is not the same as no explanation');
    assert.equal(elements[0].text, long, 'the topic has all of it');
  });
  await check('assumptions and list items under Open questions are text of their section', async () => {
    const topic = await read('# T\n\n## Assumptions\n\n- One.\n\n## Open questions\n\n- really?\n\n### Why so?\n');
    assert.deepEqual(topic.sections.map(s => s.text), ['- One.', '- really?']);
  });
  await check('a title whose section was interrupted by it, and no section at all', async () => {
    const topic = await read('## Why\n\nBefore.\n\n# T\n\nGoal.\n');
    assert.deepEqual([topic.goal, topic.sections.map(s => [s.id, s.text])], ['Goal.', [['why', 'Before.']]]);
    assert.deepEqual((await read('# T\n\nGoal.\n')).sections, []);
  });

  console.log('# 7. readings at the edges');
  const content = '# T\n\nGoal.\n\n## Parts\n\n### A\n\nOf A.\n\n- to: [B](#b)\n\n### B\n';
  const plain = await read(content);
  await check('a second byte order mark, also after the YAML header, shifts nothing', async () => {
    for (const marked of [`\uFEFF\uFEFF${content}`, `---\nk: v\n---\n\uFEFF${content}`, `\uFEFF\uFEFF---\nk: v\n---\n\uFEFF\uFEFF${content}`]) {
      const topic = await read(marked);
      assert.deepEqual([topic.title, topic.goal, topic.elements, topic.sections], [plain.title, plain.goal, plain.elements, plain.sections], JSON.stringify(marked.slice(0, 12)));
    }
  });
  await check('notices after a YAML header name the line of the file', async () => {
    const topic = await read('---\nk: v\nl: w\n---\n# T\n\n## Parts\n\n### A\n\n- x: [y](#no)\n\n![i](x.png)\n');
    assert.deepEqual(topic.warnings.map(w => /^Line (\d+)/.exec(w)[1]), ['1', '11', '13']);
  });
  await check('a text cut out of the file takes its link definitions along', async () => {
    const topic = await read(['# T', '', 'See [the plan][p].', '', '## Why', '', 'As [agreed][q].', '', '## Parts', '', '### A', '', 'Per [the plan][p].', '',
      '### B', '', '[p]: https://example.org/plan', '[q]: https://example.org/q', ''].join('\n'));
    assert.equal(topic.goal, 'See [the plan][p].\n\n[p]: https://example.org/plan');
    assert.equal(topic.sections[0].text, 'As [agreed][q].\n\n[q]: https://example.org/q');
    assert.equal(element(topic, 'a').text, 'Per [the plan][p].\n\n[p]: https://example.org/plan');
    assert.equal(element(topic, 'b').text, '[p]: https://example.org/plan\n[q]: https://example.org/q', 'not repeated where it stands');
  });
  await check('repeated definitions cannot blow up the answer', async () => {
    const uses = Array.from({ length: 2000 }, (_, i) => `### E${i}\n\n[x][p]`).join('\n\n');
    const topic = await read(`# T\n\n## Parts\n\n${uses}\n\n## Why\n\n[p]: https://example.org/${'a'.repeat(2000)}\n`);
    const size = topic.elements.reduce((sum, e) => sum + e.text.length, 0);
    assert.ok(size < 2000 * 6 + 70 * 1024, `${size}`);
  });
  await check('a heading without a usable id gets a notice on every level that has one', async () => {
    const topic = await read('# ???\n\n## !!!\n\n### &&&\n\n#### ;;;\n');
    const about = what => topic.warnings.filter(w => w.includes(`The ${what} `) && /no usable id/.test(w)).length;
    assert.deepEqual([about('title'), about('section'), about('element')], [1, 1, 1], topic.warnings.join(' | '));
  });
  await check('of two nested items that are both close to a relation, both are named', async () => {
    const lines = async list => (await read(`# T\n\n## Parts\n\n### A\n\n${list}\n`)).warnings.map(w => Number(/^Line (\d+)/.exec(w)[1]));
    assert.deepEqual(await lines('- on: [x](#a).\n  - in: [y](#a).'), [7, 8]);
    assert.deepEqual(await lines('- on: [x](#a)\n  - in: [y](#a)'), [7, 8]);
    assert.deepEqual(await lines('- parent: text\n  - in: [y](#a)'), [8], 'one link, one notice');
    assert.deepEqual(await lines('- parent\n  - in: [y](#a)'), [8]);
  });
  await check('only the first 10000 relations, references and assumptions are interpreted', async () => {
    const { parseTopic, resolveTopic } = await import('./design-format.mjs');
    const parsed = parseTopic(`# T\n\n## Parts\n\n### A\n\n${'- on: [a](#a)\n'.repeat(10003)}`);
    assert.equal(parsed.elements[0].relations.length, 10000);
    const { notices } = resolveTopic(parsed, { id: 'D-001', elementsOf: () => undefined, file: () => ({ state: 'ok', path: '' }), topicAt: () => null });
    assert.ok(notices.strings().some(w => /first 10000 .*3 more/.test(w)), notices.strings().join(' | '));
  });
}

// The text of a section: from its heading to its first element or the next section.
function sectionOutline(text) {
  return text.split(/^## /m).slice(1).map(part => {
    const [title, ...body] = part.split('\n');
    return { title, text: body.join('\n').split(/^### /m)[0].trim() };
  });
}

async function theExample() {
  console.log('# 4. the example');
  const files = {};
  for (const file of fs.readdirSync(EXAMPLE, { recursive: true })) {
    if (fs.statSync(path.join(EXAMPLE, file)).isFile()) files[file] = fs.readFileSync(path.join(EXAMPLE, file));
  }
  const name = project(files);
  for (const [id, file] of [['D-001', 'D-001-members.md'], ['D-002', 'D-002-loans.md']]) {
    const expected = outline(example(file));
    const topic = await reader.getTopic(name, id);
    await check(`${id}: title, goal and no notice`, () => {
      assert.deepEqual([topic.id, topic.title, topic.goal, topic.file, topic.warnings], [id, expected.title, expected.goal, `design/${file}`, []]);
      assert.equal(topic.content, example(file));
    });
    await check(`${id}: exactly the elements, relations and references of the text (${expected.elements.length})`, () => {
      const got = topic.elements.map(({ text, listed, ...rest }) => ({ ...rest, items: listed.map(([from, to]) => text.slice(from, to)) }));
      assert.deepEqual(got, expected.elements);
      for (const item of topic.elements) assert.ok(example(file).includes(`### ${item.title}\n\n${item.text}`), `text of ${item.id}`);
    });
    await check(`${id}: the sections of the text`, () => {
      assert.deepEqual(topic.sections.map(({ title, text }) => ({ title, text })), sectionOutline(example(file)));
    });
    await check(`${id}: open questions and assumptions`, () => {
      assert.deepEqual(topic.assumptions.map(a => a.text), expected.assumptions);
      const { text, listed } = topic.sections.find(s => s.title === 'Assumptions') || { text: '', listed: [] };
      assert.deepEqual(listed.map(([from, to]) => text.slice(from, to).replace(/^- /, '').replace(/\n {2}/g, '\n')), expected.assumptions, 'where they are in the text');
      assert.ok(topic.assumptions.every(a => /^assumption-[0-9a-f]{12}$/.test(a.id)));
      assert.deepEqual(topic.openQuestions.map(({ id, text }) => ({ id, text })), expected.elements.filter(e => e.kind === 'question').map(e => ({ id: e.id, text: e.title })));
    });
  }
}

async function assumptionIds() {
  console.log('# 5. assumption ids');
  const list = async items => (await read(`# T\n\n## Assumptions\n\n${items}\n`)).assumptions;
  const first = await list('- One thing\n  on two lines.\n- Another thing.');
  await check('the id stays when the order or the line breaks change', async () => {
    const moved = await list('- Another thing.\n- One thing on two\n  lines.');
    assert.deepEqual(moved.map(a => a.id), [first[1].id, first[0].id]);
  });
  await check('another text has another id, and the same text twice two ids', async () => {
    const changed = await list('- One thing on two lines!\n- Another thing.\n- Another thing.');
    assert.notEqual(changed[0].id, first[0].id);
    assert.equal(changed[1].id, first[1].id);
    assert.equal(changed[2].id, `${first[1].id}-1`);
  });
  await check('an assumption keeps everything nested in it', async () => {
    const [assumption] = await list('1. Top\n\n   More of it.\n\n   - nested: [x](#y)');
    assert.equal(assumption.text, 'Top\n\nMore of it.\n\n- nested: [x](#y)');
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  try {
    await ids();
    await relationRows();
    await structureRows();
    await theExample();
    await assumptionIds();
    await sectionsAndTexts();
  } finally {
    await reader.close();
    fs.rmSync(root, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
})().catch(error => { console.error(error); process.exit(1); });
