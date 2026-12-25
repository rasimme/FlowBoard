'use strict';

/**
 * T-543-2: hostile topic files must neither stall nor crash the server.
 * CommonMark parsing is quadratic for some inputs, so the reader interprets
 * only up to 512 KB, in a process of its own, with a time and memory budget.
 * While each file is read, /api/health is polled: the longest answer is how
 * long the server was blocked. Prints what it measured.
 *
 * A busy machine slows parsing down, so what must be interpreted in full is
 * checked with a long time budget, and its speed against the machine's own.
 *
 * Run: node test-design-limits.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LIMITS, createDesignReader } = require('./design-reader.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

// Generous against a loaded test machine; a blocked server takes seconds.
const MAX_STALL_MS = 500;
const MAX_ANSWER_MS = 3 * LIMITS.parseMs;

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.message}`); }
}

const repeat = (unit, size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
function nestedLists(size) {
  let out = '';
  for (let depth = 0; out.length < size; depth++) out += `${'  '.repeat(depth)}- a\n`;
  return out.slice(0, size);
}
const head = '# T\n\n## Parts\n\n### A\n\n';
const underHead = unit => size => head + repeat(unit, size - head.length);
const SHAPES = {
  'the same heading again and again': size => repeat('### a\n', size),
  'deeply nested lists': nestedLists,
  'deeply nested quotations': size => repeat('>', size),
  'long lines of special characters': size => repeat('*a_ [![`<&', size),
  'unmatched emphasis': size => repeat('*a_ ', size),
  'one list item after the other': underHead('- a\n'),
  'many broken relations': underHead('- a: [b](#c)\n'),
  'many references': underHead('- file: [b](c)\n'),
  'many link definitions': size => repeat('[a]: b\n', size),
};

async function run({ api, base, projectsDir, child }) {
  await api('POST', '/projects', { name: 'limits' });
  const dir = path.join(projectsDir, 'limits', 'context');
  fs.mkdirSync(dir, { recursive: true });

  // One request while the health endpoint is asked over and over.
  async function measured(url) {
    let done = false;
    let stall = 0;
    const poll = (async () => {
      while (!done) {
        const from = performance.now();
        await fetch(`${base}/api/health`).then(response => response.arrayBuffer(), () => null);
        stall = Math.max(stall, performance.now() - from);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    })();
    const from = performance.now();
    let answer;
    try { answer = await api('GET', url); } finally { done = true; }
    const took = performance.now() - from;
    await poll;
    return { answer, took: Math.round(took), stall: Math.round(stall) };
  }

  // A topic file for the time of one check, removed also when it fails.
  async function withTopic(id, content, fn) {
    const file = path.join(dir, `${id}-x.md`);
    fs.writeFileSync(file, content);
    try { await fn(); } finally { fs.rmSync(file, { force: true }); }
  }

  let number = 0;
  for (const [label, size] of [['500 KB', 500 * 1024], ['5 MB', 5 * 1024 * 1024]]) {
    console.log(`# ${label}`);
    for (const [shape, build] of Object.entries(SHAPES)) {
      const id = `D-${String(++number).padStart(3, '0')}`;
      const content = build(size);
      await check(`${shape}, ${label}`, () => withTopic(id, content, async () => {
        const { answer, took, stall } = await measured(`/projects/limits/design/${id}`);
        const body = answer.body;
        const outcome = body?.warnings?.find(w => /not interpreted/.test(w))?.split(': ').pop() || `${body?.elements?.length} elements`;
        console.log(`     ${took} ms, server blocked at most ${stall} ms; ${outcome}`);
        assert.equal(answer.status, 200);
        assert.ok(body.content === content, `the text is delivered (${body.content.length} of ${content.length} characters)`);
        assert.ok(body.warnings.length > 0, 'with a notice');
        assert.ok(stall < MAX_STALL_MS, `blocked ${stall} ms`);
        assert.ok(took < MAX_ANSWER_MS, `answered after ${took} ms`);
        assert.equal(child.exitCode, null);
      }));
    }
  }

  // Every list is bounded, and the notice says so.
  console.log('# many elements');
  await check('only the first 5000 elements are interpreted', () => withTopic('D-700',
    `# T\n\n## Parts\n\n${Array.from({ length: 5003 }, (_, i) => `### e${i}`).join('\n\n')}\n`, async () => {
      const { answer, took, stall } = await measured('/projects/limits/design/D-700');
      console.log(`     ${took} ms, server blocked at most ${stall} ms`);
      assert.equal(answer.body.elements.length, 5000);
      assert.ok(answer.body.warnings.some(w => /first 5000 elements.*3 more/.test(w)), answer.body.warnings.join(' | '));
    }));

  // References are looked up on the main thread: neither one path as long as a
  // topic nor thousands of paths may hold up other requests.
  console.log('# long and many references');
  const there = Array(350).fill('d').join('/');
  fs.mkdirSync(path.join(dir, there), { recursive: true });
  const missing = Array(445).fill('a').join('/');
  const REFERENCES = {
    'one reference through 20,000 folders': [Array(20000).fill('a').join('/')],
    'one reference that goes back and forth': [`${'a'.repeat(240 * 1024)}/${'b/../'.repeat(46 * 1024)}x.png`],
    '500 references of 900 characters': Array.from({ length: 500 }, (_, i) => `${missing}/${i}`),
    '500 references through folders that are there': Array.from({ length: 500 }, (_, i) => `${there}/${i}`),
  };
  for (const [label, list] of Object.entries(REFERENCES)) {
    const content = `${head}${list.map(target => `- file: [x](${target})`).join('\n')}\n`;
    await check(`${label} do not block the server`, () => withTopic('D-600', content, async () => {
      const { answer, took, stall } = await measured('/projects/limits/design/D-600');
      console.log(`     ${took} ms, server blocked at most ${stall} ms`);
      assert.equal(answer.body.elements[0]?.references.length, list.length, answer.body.warnings[0]);
      assert.ok(stall < MAX_STALL_MS, `blocked ${stall} ms`);
    }));
  }

  await ordinaryTopics(measured, withTopic);

  console.log('# several at once');
  for (let n = 1; n <= 6; n++) fs.writeFileSync(path.join(dir, `D-90${n}-x.md`), `# Slow ${n}\n\n${'>'.repeat(200000 + n)}\n`);
  fs.writeFileSync(path.join(dir, 'D-907-x.md'), '# Fine\n\n## Parts\n\n### A\n');
  const late = topics => topics.filter(t => t.warnings.some(w => /within the time of this list/.test(w))).length;
  await check('a list with slow files answers within its budget, and the small topic is interpreted', async () => {
    const { answer, took, stall } = await measured('/projects/limits/design');
    console.log(`     ${took} ms, server blocked at most ${stall} ms; ${late(answer.body.topics)} listed for later`);
    assert.equal(answer.status, 200);
    assert.equal(answer.body.topics.length, 7);
    assert.ok(late(answer.body.topics) > 0 && late([answer.body.topics[6]]) === 0);
    assert.ok(took < LIMITS.listBudgetMs + 2000, `answered after ${took} ms`);
    assert.ok(stall < MAX_STALL_MS, `blocked ${stall} ms`);
  });
  await check('later requests get the rest; a failed text is not tried again', async () => {
    let answer;
    for (let i = 0; i < 6; i++) {
      ({ answer } = await measured('/projects/limits/design'));
      if (!late(answer.body.topics)) break;
    }
    assert.equal(late(answer.body.topics), 0);
    const { took } = await measured('/projects/limits/design');
    console.log(`     ${took} ms`);
    assert.ok(took < 2000, `${took} ms`);
  });
}

// The limits must leave room for real topics, far beyond the 100 KB that
// FlowBoard will write.
async function ordinaryTopics(measured, withTopic) {
  console.log('# ordinary topics');
  const element = n => `### Part number ${n}\n\nOne tool, one member, a start and a due date. It ends when the tool is back\nand is *kept* after that, see [the rules](https://example.org/rules).\n\n- contains: [Next](#part-number-${n + 1})\n- code: \`src/loans/\`, \`POST /loans\`\n\n`;
  const build = size => {
    let content = '# Big\n\nGoal.\n\n## Parts\n\n';
    let count = 0;
    while (content.length + element(count).length <= size) content += element(count++);
    return { content, count };
  };
  const reading = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-design-ordinary-'));
  const reader = createDesignReader({
    projectsDir: reading,
    resolveFile: (projectDir, file) => ({ ok: true, resolved: path.join(projectDir, file) }),
    limits: { parseMs: 120000 },
  });
  fs.mkdirSync(path.join(reading, 'p', 'context'), { recursive: true });
  try {
    for (const size of [100 * 1024, 500 * 1024]) {
      const { content, count } = build(size);
      await check(`an ordinary topic of ${size / 1024} KB is interpreted in full`, async () => {
        fs.writeFileSync(path.join(reading, 'p', 'context', 'D-001-x.md'), content);
        const from = performance.now();
        const topic = await reader.getTopic('p', 'D-001');
        console.log(`     ${Math.round(performance.now() - from)} ms; ${topic.elements.length} of ${count} elements`);
        assert.equal(topic.elements.length, count);
        assert.equal(topic.warnings.length, 1, 'only the link of the last element leads nowhere');
      });
      await check(`and reading it does not block the server (${size / 1024} KB)`, () => withTopic('D-800', content, async () => {
        const { answer, stall } = await measured('/projects/limits/design/D-800');
        console.log(`     server blocked at most ${stall} ms`);
        assert.equal(answer.status, 200);
        assert.ok(stall < MAX_STALL_MS, `blocked ${stall} ms`);
      }));
    }
  } finally {
    reader.close();
    fs.rmSync(reading, { recursive: true, force: true });
  }

  // How fast is judged against the same machine under the same load: against
  // the CommonMark parser alone, and against a fifth of the text.
  await check('interpreting costs little more than parsing and grows with the text, not its square', async () => {
    const { parseTopic } = await import('./design-format.mjs');
    const { fromMarkdown } = await import('mdast-util-from-markdown');
    const best = fn => Math.min(...[1, 2, 3, 4, 5].map(() => { const from = performance.now(); fn(); return performance.now() - from; }));
    const small = build(100 * 1024).content, large = build(500 * 1024).content;
    best(() => parseTopic(small)); // warm up
    const [ofSmall, ofLarge, library] = [best(() => parseTopic(small)), best(() => parseTopic(large)), best(() => fromMarkdown(large))];
    console.log(`     100 KB ${Math.round(ofSmall)} ms, 500 KB ${Math.round(ofLarge)} ms, parser alone ${Math.round(library)} ms`);
    assert.ok(ofLarge < library * 2.5, `${Math.round(ofLarge)} ms against ${Math.round(library)} ms of the parser`);
    assert.ok(ofLarge < ofSmall * 12, `five times the text took ${(ofLarge / ofSmall).toFixed(1)} times as long`);
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  await withIsolatedDashboard(run, { prefix: 'flowboard-design-limits-' });
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
