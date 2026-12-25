'use strict';

/**
 * T-543-3: what changed between two versions of a design topic, per section and
 * per element: ordinary edits, renamed and moved headings, texts that cannot be
 * interpreted, and the time it takes for large topics.
 *
 * Run: node test-design-changes.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withDesignApp } = require('./test-support/design-app.js');

const EXAMPLE = fs.readFileSync(path.join(__dirname, '..', 'docs/reference/design-topic-example/context/D-002-loans.md'), 'utf8');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}

let parseTopic, diffTopics;
const side = content => ({ content, parsed: parseTopic(content) });
const diff = (before, after) => diffTopics(side(before), side(after));
// Short form of an entry: what happened to which part.
const brief = ({ changes }) => changes.map(c => [c.change, c.kind, c.title ?? '', ...(c.renamedFrom ? [`from ${c.renamedFrom}`] : []), ...(c.movedFrom !== undefined ? [`out of ${c.movedFrom}`] : [])].join(' ').replace(/ +/g, ' ').trim());

const BASE = `# Loans

Know what is out.

## Behavior

- One.
- Two.

## Parts

### Loan

A tool and a member.

- contains: [Tool](#tool)

### Tool

A thing with a number.

## Decisions

### Fourteen days

2026-03-02, team.

## Open questions

### Who may extend a loan?
`;
const edit = (...pairs) => pairs.reduce((text, [from, to]) => {
  assert.ok(text.includes(from), from);
  return text.replace(from, to);
}, BASE);

async function parts() {
  console.log('# 1. sections and elements');
  await check('nothing changed, or only white space', () => {
    assert.deepEqual(diff(BASE, BASE), { changes: [], notices: [] });
    assert.deepEqual(diff(BASE, BASE.replace(/\n/g, '\r\n').replace('One.', ' One. ')), { changes: [], notices: [] });
  });
  await check('every change with its old and new text, in the order of the file', () => {
    const after = edit(['# Loans', '# Tool loans'], ['Know what', 'See what'], ['- Two.', '- Two, or three.'], ['with a number', 'with a label'],
      ['### Fourteen days\n\n2026-03-02, team.\n\n', ''], ['## Open questions', '## Assumptions\n\n- Assumed.\n\n## Open questions'], ['## Parts\n', '## Parts\n\n### Member\n\nA person.\n']);
    const { changes } = diff(BASE, after);
    assert.deepEqual(changes, [
      { kind: 'title', change: 'changed', id: null, title: null, section: null, before: 'Loans', after: 'Tool loans' },
      { kind: 'goal', change: 'changed', id: null, title: null, section: null, before: 'Know what is out.', after: 'See what is out.' },
      { kind: 'section', change: 'changed', id: 'behavior', title: 'Behavior', section: null, before: '- One.\n- Two.', after: '- One.\n- Two, or three.' },
      { kind: 'element', change: 'added', id: 'member', title: 'Member', section: 'Parts', before: null, after: 'A person.' },
      { kind: 'element', change: 'changed', id: 'tool', title: 'Tool', section: 'Parts', before: 'A thing with a number.', after: 'A thing with a label.' },
      { kind: 'element', change: 'removed', id: 'fourteen-days', title: 'Fourteen days', section: 'Decisions', before: '2026-03-02, team.', after: null },
      { kind: 'section', change: 'added', id: 'assumptions', title: 'Assumptions', section: null, before: null, after: '- Assumed.' },
    ]);
  });
  await check('a section with its elements that is gone', () => {
    assert.deepEqual(brief(diff(BASE, BASE.split('## Decisions')[0])), ['removed section Decisions', 'removed element Fourteen days', 'removed section Open questions', 'removed element Who may extend a loan?']);
    assert.deepEqual(brief(diff('', BASE)).length, 10);
  });
  await check('of several elements with one name the unchanged ones are left out', () => {
    const texts = ['A\n', 'B\n', 'C\n'].map(t => `### Same\n\n${t}`);
    const { changes } = diff(`# T\n\n## Parts\n\n${texts.join('\n')}`, `# T\n\n## Parts\n\n${texts.slice(1).join('\n')}`);
    assert.deepEqual(changes.map(c => [c.change, c.before, c.after]), [['removed', 'A', null]]);
  });
}

async function names() {
  console.log('# 2. renamed, moved, reordered');
  await check('a renamed element is one change that names the old heading', () => {
    const [change, ...more] = diff(BASE, edit(['### Tool\n', '### Device\n'])).changes;
    assert.deepEqual([change, more], [{
      kind: 'element', change: 'changed', id: 'device', title: 'Device', section: 'Parts',
      before: 'A thing with a number.', after: 'A thing with a number.', renamedFrom: 'Tool',
    }, []]);
  });
  await check('also when its text changes a little, or it has none', () => {
    assert.deepEqual(brief(diff(BASE, edit(['### Tool\n\nA thing with a number.', '### Device\n\nA thing with a short number.']))), ['changed element Device from Tool']);
    assert.deepEqual(brief(diff(BASE, edit(['### Who may extend a loan?', '### Who may extend?']))), ['changed element Who may extend? from Who may extend a loan?']);
    assert.deepEqual(brief(diff(BASE, edit(['### Tool\n', '### TOOL\n']))), ['changed element TOOL from Tool']);
  });
  await check('something else in its place is one removed and one added', () => {
    assert.deepEqual(brief(diff(BASE, edit(['### Tool\n\nA thing with a number.', '### Shelf\n\nWhere it stands.']))), ['removed element Tool', 'added element Shelf']);
  });
  await check('a renamed section does not drag its elements along', () => {
    assert.deepEqual(brief(diff(edit(['## Parts', '## Pieces']), BASE)), ['changed section Parts from Pieces']);
    assert.deepEqual(brief(diff(edit(['## Behavior', '## Behaviour']), BASE)), ['changed section Behavior from Behaviour']);
  });
  await check('an element that moves to another section says where it was', () => {
    const after = edit(['\n## Open questions\n\n### Who may extend a loan?\n', '\n### Who may extend a loan?\n\nVolunteers.\n']);
    const { changes } = diff(BASE, after);
    assert.deepEqual(brief({ changes }), ['removed section Open questions', 'changed element Who may extend a loan? out of Open questions']);
    assert.deepEqual([changes[1].section, changes[1].before, changes[1].after], ['Decisions', '', 'Volunteers.']);
  });
  await check('a new order alone shows the whole topic and is named', () => {
    const [tool] = /### Tool\n\n.*\n\n/.exec(BASE);
    const after = edit([tool, '']).replace('### Loan\n', `${tool}### Loan\n`);
    const { changes, notices } = diff(BASE, after);
    assert.deepEqual([brief({ changes }), changes[0].before, changes[0].after], [['changed topic'], BASE, after]);
    assert.match(notices.join(), /^Only the order/);
    const more = diff(BASE, after.replace('- One.', '- Four.'));
    assert.deepEqual(brief(more), ['changed section Behavior']);
    assert.match(more.notices.join(), /^The order .* too\.$/);
  });
  await check('nothing is missed: header, link definitions, text before the title', () => {
    assert.deepEqual(brief(diff(`---\na: 1\n---\n${BASE}`, `---\na: 2\n---\n${BASE}`)), ['changed outside']);
    assert.deepEqual(brief(diff(BASE, edit(['Know what is out.', 'Know what is out.\n\n[x]: https://example.org']))), ['added outside']);
    assert.deepEqual(brief(diff(BASE, `First.\n\n${BASE}`)), ['changed goal']);
    const marked = diff(BASE, edit(['### Tool\n', '### **Tool**\n']));
    assert.deepEqual(brief(marked), ['changed topic']);
    assert.match(marked.notices.join(), /how a heading is written/);
    // Definitions a text uses belong to it, wherever they are written.
    const linked = url => edit(['- Two.', '- Two [x].']) + `\n[x]: ${url}\n`;
    assert.ok(brief(diff(linked('a'), linked('b'))).includes('changed section Behavior'));
  });
}

async function served() {
  console.log('# 3. the endpoint');
  await withDesignApp(async app => {
    const changes = async query => {
      const answer = await app.api('GET', `/D-002/changes?${query}`);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return answer.body;
    };
    app.write('D-002-loans.md', EXAMPLE);
    let { revision } = (await app.api('GET', '/D-002')).body;
    const put = async content => {
      const answer = await app.api('PUT', '/D-002', { content, expectedRevision: revision });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      ({ revision } = answer.body);
    };
    await put(EXAMPLE.replace('## Why', '## Why\n\nSomething new.'));
    await put(EXAMPLE.replace('# ', '# The '));

    await check('from one version to another, or to the current one', async () => {
      const { changes: list, ...rest } = await changes('from=1&to=2');
      assert.deepEqual(rest, { topic: 'D-002', from: 1, to: 2, currentVersion: 3, warnings: [] });
      assert.deepEqual(list.map(c => [c.kind, c.title, c.change]), [['section', 'Why', 'changed']]);
      assert.ok(list[0].after.startsWith('Something new.') && !list[0].before.includes('Something new.'));
      assert.deepEqual([(await changes('from=1')).to, brief(await changes('from=1'))], [3, ['changed title']]);
      assert.deepEqual((await changes('from=2&to=2')).changes, []);
      assert.deepEqual((await changes('from=2&to=1')).changes[0].before, list[0].after);
    });
    await check('an element with other images names the old and the new ones, any other change none (T-543-13)', async () => {
      const second = `# Second\n\nGoal.\n\n## Screens\n\n### List\n\nText.\n\n- file: [old](design-assets/D-003/old.png)\n\n### Same\n\n- file: [same](design-assets/D-003/same.png)\n\n### Gone\n\n- file: [gone](design-assets/D-003/gone.webp)\n- file: [draft](design-assets/D-003/draft.html)\n`;
      app.write('D-003-second.md', second);
      const { body } = await app.api('GET', '/D-003');
      await app.api('PUT', '/D-003', { expectedRevision: body.revision, content: second
        .replace('[old](design-assets/D-003/old.png)', '[new](./design-assets/D-003/new%20one.png)').replace('### List', '### The list').replace('### Same\n', '### Same\n\nMore.\n')
        .replace(/### Gone[\s\S]*/, '### Added\n\n- file: [added](/etc/added.jpg)\n') });
      const { body: answer } = await app.api('GET', '/D-003/changes?from=1');
      assert.deepEqual(answer.changes.map(({ change, title, images }) => [change, title, images]), [
        ['changed', 'The list', { before: [{ name: 'old', path: 'design-assets/D-003/old.png' }], after: [{ name: 'new', path: 'design-assets/D-003/new one.png' }] }],
        ['changed', 'Same', undefined],
        ['removed', 'Gone', { before: [{ name: 'gone', path: 'design-assets/D-003/gone.webp' }], after: [] }],
        ['added', 'Added', { before: [], after: [{ name: 'added', path: '/etc/added.jpg' }] }],
      ]);
      assert.equal(diff(second, second.replace('old.png', 'new.png')).changes[0].images, undefined, 'only for the view');
    });
    await check('an edit on disk is the current version at once', async () => {
      app.write('D-002-loans.md', EXAMPLE.replace('# ', '# Our '));
      const answer = await changes('from=3');
      assert.deepEqual([answer.to, answer.changes[0].after], [4, answer.changes[0].before.replace('The', 'Our')]);
    });
    await check('a text that is not interpreted: one change for the whole topic, with a notice', async () => {
      const large = `# Large\n\n${'Text.\n\n'.repeat(80000)}`;
      app.age(3);
      app.write('D-002-loans.md', large);
      const answer = await changes('from=3');
      assert.deepEqual(answer.changes.map(c => [c.kind, c.change, c.after === large, c.before.startsWith('# The ')]), [['topic', 'changed', true, true]]);
      assert.deepEqual(answer.warnings, ['Version 5 could not be interpreted, so the change is shown for the whole topic.']);
      app.age(3);
      app.write('D-002-loans.md', Buffer.from([0xff, 0xfe, 0x00, 0x01]));
      const binary = await changes('from=5');
      assert.deepEqual([binary.to, binary.changes.length, binary.warnings.length], [6, 1, 1]);
    });
  });
}

async function speed() {
  console.log('# 4. large topics');
  const topic = (count, name, text) => `# Big\n\n## Parts\n\n${Array.from({ length: count }, (_, i) => `### ${name(i)}\n\n${text(i)}\n`).join('\n')}`;
  const words = seed => Array.from({ length: 12 }, (_, i) => `w${(seed * 31 + i * 7) % 997}`).join(' ');
  const timed = (name, before, after, expected) => check(name, () => {
    const sides = [side(before), side(after)];
    const own = [1, 2, 3].map(() => {
      const from = performance.now();
      const result = diffTopics(sides[0], sides[1]);
      assert.ok(expected(result), JSON.stringify(brief(result).slice(0, 3)));
      return performance.now() - from;
    });
    console.log(`     ${Math.round(Math.max(sides[0].content.length, sides[1].content.length) / 1024)} KB, ${sides[1].parsed.elements.length} elements: ${Math.round(Math.min(...own))} ms`);
    // This runs in the server's own thread; a whole second would be noticed.
    assert.ok(Math.min(...own) < 250, `${Math.min(...own)} ms`);
  });
  const all = topic(4900, i => `Part ${i}`, words);
  await timed('one of 4900 elements changed', all, all.replace('### Part 2500\n\n', '### Part 2500\n\nNew. '), r => r.changes.length === 1);
  await timed('every heading renamed', all, topic(4900, i => `Piece ${i}`, words), r => r.changes.length === 4900 && r.changes.every(c => c.renamedFrom));
  await timed('every heading and every text different', all, topic(4900, i => `Piece ${i}`, i => words(i + 5000)), r => r.changes.length > 4900);
  // No word occurs twice, so nothing pairs before the comparison by similarity.
  const own = side => i => Array.from({ length: 12 }, (_, n) => `${side}${i}x${n}`).join(' ');
  await timed('no text like another, more pairs than are compared', topic(4900, i => `Old ${i}`, own('a')), topic(4900, i => `New ${i}`, own('b')), r => r.changes.length === 9800);
  await timed('every text changed', all, topic(4900, i => `Part ${i}`, i => `${words(i)}.`), r => r.changes.length === 4900);
  await timed('few long elements that share all their words', topic(30, i => `A ${i}`, () => 'same words here '.repeat(1000)),
    topic(30, i => `B ${i}`, i => `${i} ${'same words here '.repeat(1000)}`), r => r.changes.length === 30);
  await timed('white space in the way of every comparison', topic(200, i => `A ${i}`, i => `${i}${' '.repeat(2000)}x`),
    topic(200, i => `A ${i}`, i => `${i}${'\t '.repeat(1000)}y`), r => r.changes.length === 200);
  await check('elements beyond the limit of the format are not missed', () => {
    const many = topic(5003, i => `Part ${i}`, i => `${i}`);
    const result = diff(many, many.replace('\n5002\n', '\nother\n'));
    assert.deepEqual(brief(result), ['changed topic']);
    assert.match(result.notices.join(), /more elements than are interpreted/);
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  ({ parseTopic } = await import('./design-format.mjs'));
  ({ diffTopics } = await import('./design-changes.mjs'));
  await parts();
  await names();
  await served();
  await speed();
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
