'use strict';

/**
 * T-543-2: hostile topic files must neither stall nor crash the server.
 * CommonMark parsing is quadratic for some inputs, so the reader interprets
 * only up to 512 KB, in a process of its own, with a time and memory budget.
 * While each file is read, /api/health is polled: the longest answer is how
 * long the server was blocked. Prints what it measured.
 *
 * Run: node test-design-limits.js
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { LIMITS } = require('./design-reader.js');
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
        assert.equal((await fetch(`${base}/api/health`)).status, 200);
        stall = Math.max(stall, performance.now() - from);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    })();
    const from = performance.now();
    const answer = await api('GET', url);
    const took = performance.now() - from;
    done = true;
    await poll;
    return { answer, took: Math.round(took), stall: Math.round(stall) };
  }

  let number = 0;
  for (const [label, size] of [['500 KB', 500 * 1024], ['5 MB', 5 * 1024 * 1024]]) {
    console.log(`# ${label}`);
    for (const [shape, build] of Object.entries(SHAPES)) {
      const id = `D-${String(++number).padStart(3, '0')}`;
      const content = build(size);
      fs.writeFileSync(path.join(dir, `${id}-x.md`), content);
      await check(`${shape}, ${label}`, async () => {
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
      });
      fs.rmSync(path.join(dir, `${id}-x.md`));
    }
  }

  // Every list is bounded, and the notice says so.
  console.log('# many elements');
  await check('only the first 5000 elements are interpreted', async () => {
    fs.writeFileSync(path.join(dir, 'D-700-x.md'), `# T\n\n## Parts\n\n${Array.from({ length: 5003 }, (_, i) => `### e${i}`).join('\n\n')}\n`);
    const { answer, took, stall } = await measured('/projects/limits/design/D-700');
    console.log(`     ${took} ms, server blocked at most ${stall} ms`);
    assert.equal(answer.body.elements.length, 5000);
    assert.ok(answer.body.warnings.some(w => /first 5000 elements.*3 more/.test(w)), answer.body.warnings.join(' | '));
    fs.rmSync(path.join(dir, 'D-700-x.md'));
  });

  // The limits must leave room for real topics, far beyond the 100 KB that
  // FlowBoard will write.
  console.log('# ordinary topics');
  const element = n => `### Part number ${n}\n\nOne tool, one member, a start and a due date. It ends when the tool is back\nand is *kept* after that, see [the rules](https://example.org/rules).\n\n- contains: [Next](#part-number-${n + 1})\n- code: \`src/loans/\`, \`POST /loans\`\n\n`;
  for (const size of [100 * 1024, 500 * 1024]) {
    await check(`an ordinary topic of ${size / 1024} KB is interpreted in full`, async () => {
      let content = '# Big\n\nGoal.\n\n## Parts\n\n';
      let count = 0;
      while (content.length + element(count).length <= size) content += element(count++);
      fs.writeFileSync(path.join(dir, 'D-800-x.md'), content);
      const { answer, took, stall } = await measured('/projects/limits/design/D-800');
      console.log(`     ${took} ms, server blocked at most ${stall} ms; ${answer.body.elements.length} of ${count} elements`);
      assert.equal(answer.body.elements.length, count);
      assert.equal(answer.body.warnings.length, 1, 'only the link of the last element leads nowhere');
      assert.ok(stall < MAX_STALL_MS, `blocked ${stall} ms`);
      fs.rmSync(path.join(dir, 'D-800-x.md'));
    });
  }

  console.log('# several at once');
  for (let n = 1; n <= 4; n++) fs.writeFileSync(path.join(dir, `D-90${n}-x.md`), `# Slow ${n}\n\n${'>'.repeat(200000 + n)}\n`);
  fs.writeFileSync(path.join(dir, 'D-905-x.md'), '# Fine\n\n## Parts\n\n### A\n');
  await check('a list with slow files answers, and the other topics are still interpreted', async () => {
    const { answer, took, stall } = await measured('/projects/limits/design');
    console.log(`     ${took} ms, server blocked at most ${stall} ms`);
    assert.equal(answer.status, 200);
    assert.equal(answer.body.topics.length, 5);
    assert.equal((await api('GET', '/projects/limits/design/D-905')).body.elements.length, 1);
    assert.ok(stall < MAX_STALL_MS, `blocked ${stall} ms`);
  });
  await check('a failed text is remembered: the next request does not try again', async () => {
    const { took } = await measured('/projects/limits/design');
    console.log(`     ${took} ms`);
    assert.ok(took < 1000, `${took} ms`);
  });
}

// The parser process must not stay behind, busy, when the server is killed.
async function orphan({ api, projectsDir, child }) {
  await api('POST', '/projects', { name: 'limits' });
  const dir = path.join(projectsDir, 'limits', 'context');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'D-001-x.md'), '>'.repeat(500 * 1024));
  // pgrep -P prints process ids only, no command lines.
  const parsers = () => {
    try { return execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number); }
    catch { return []; }
  };
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const pending = api('GET', '/projects/limits/design/D-001').catch(() => null);
  await check('a killed server leaves no parser process behind', async () => {
    let found = [];
    for (let i = 0; i < 100 && !found.length; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
      found = parsers();
    }
    assert.equal(found.length, 1, 'one parser process is at work');
    // Long enough for its watchdog to be running, shorter than the time budget.
    await new Promise(resolve => setTimeout(resolve, 800));
    child.kill('SIGKILL');
    for (let i = 0; i < 40 && alive(found[0]); i++) await new Promise(resolve => setTimeout(resolve, 100));
    const left = alive(found[0]);
    if (left) process.kill(found[0], 'SIGKILL');
    assert.ok(!left, 'the parser process is gone');
  });
  await pending;
}

(async () => {
  await withIsolatedDashboard(run, { prefix: 'flowboard-design-limits-' });
  if (process.platform !== 'win32') await withIsolatedDashboard(orphan, { prefix: 'flowboard-design-orphan-' });
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
