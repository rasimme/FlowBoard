'use strict';

/**
 * T-543-2: the parser process behind the design endpoints. A text never fails
 * because of what the process read before, a process that does not start is not
 * taken for a bad text, a list answers within its budget, and no process stays
 * behind. Failures that cannot be caused on purpose use a stand-in parser
 * (test-support/design-parser-fake.mjs).
 *
 * Run: node test-design-host.js
 */

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createParserHost } = require('./design-parse-host.js');
const { LIMITS, createDesignReader } = require('./design-reader.js');

const FAKE = path.join(__dirname, 'test-support', 'design-parser-fake.mjs');
const posix = process.platform !== 'win32';

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.message}`); }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const outcome = promise => promise.then(() => 'ok', error => error.code);
// pgrep -P prints process ids only, no command lines.
function childrenOf(pid) {
  try { return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number); }
  catch { return []; }
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

const head = '# T\n\n## Parts\n\n### A\n\n';
let ordinary = head;
for (let i = 0; ordinary.length < 50 * 1024; i++) ordinary += `### P ${i}\n\nSome ordinary text about part ${i} of the topic.\n\n- uses: [n](#p-${i + 1})\n\n`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-design-host-'));
const log = path.join(root, 'parser.log');
process.env.DESIGN_FAKE_LOG = log;
const received = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);

function resolveFile(projectDir, filePath) {
  const resolved = path.join(projectDir, filePath);
  return fs.existsSync(resolved) ? { ok: true, resolved } : { ok: false, code: 404 };
}
const readers = [];
function reader(limits) {
  const created = createDesignReader({ projectsDir: root, resolveFile, limits });
  readers.push(created);
  return created;
}
let projects = 0;
function project(files) {
  const name = `p${++projects}`;
  fs.mkdirSync(path.join(root, name, 'context'), { recursive: true });
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name, 'context', file), content);
  return name;
}

async function usedProcess() {
  console.log('# 1. what the process read before never makes a text fail');
  // The real parser with less memory than the default, so that what an earlier
  // text left behind is enough to break the next one. Where that happens depends
  // on the Node version, so several sizes are tried, each with a row of texts.
  await check('a text that fits a fresh process is interpreted, whatever was read before it', async () => {
    const heavy = (relations, tag) => `${head}${tag}\n\n${'- a: [b](#a)\n'.repeat(relations)}`;
    let rows = 0;
    // Sizes well inside what a fresh process reads; newer Node needs less memory.
    const sizes = Number(process.versions.node.split('.')[0]) >= 26 ? [[4000, 300], [3000, 250]] : [[4000, 350], [3000, 300]];
    for (const [relations, parseRssMb] of sizes) {
      const host = createParserHost({ ...LIMITS, parseRssMb });
      try {
        // A size that a fresh process cannot read says nothing here.
        if (await outcome(host.parse(heavy(relations, 't0'))) !== 'ok') continue;
        rows += 1;
        const texts = [heavy(relations, 't1'), heavy(relations, 't2'), heavy(relations, 't3'), ordinary];
        const results = [];
        for (const text of texts) results.push(await outcome(host.parse(text)));
        assert.deepEqual(results, Array(texts.length).fill('ok'), `${relations} relations at ${parseRssMb} MB`);
      } finally { host.close(); }
    }
    assert.ok(rows > 0, 'at least one size fits a fresh process');
  });
  await check('a process that died while idle is replaced without the next text noticing', async () => {
    if (!posix) return;
    const host = createParserHost(LIMITS);
    try {
      await host.parse(ordinary);
      const pids = childrenOf(process.pid);
      assert.equal(pids.length, 1);
      // No await in between: the host has not yet heard that it is gone.
      process.kill(pids[0], 'SIGKILL');
      assert.equal(await outcome(host.parse(`${ordinary}x`)), 'ok');
    } finally { host.close(); }
  });

  const fake = () => createParserHost({ ...LIMITS, parseMs: 500, script: FAKE });
  for (const [what, code] of [['dies-when-used', null], ['throws-when-used', null], ['dies', 'PARSE_MEMORY'], ['throws', 'PARSE_FAILED']]) {
    await check(`in a used process, "${what}" is tried once more in a fresh one${code ? ` and then given up (${code})` : ''}`, async () => {
      const host = fake();
      try {
        await host.parse('# first');
        const before = received().length;
        assert.equal(await outcome(host.parse(`# fake:${what}`)), code || 'ok');
        const tries = received().slice(before).map(line => line.split(' ')[0]);
        assert.equal(new Set(tries).size, 2, `tried in ${tries}`);
        assert.equal(await outcome(host.parse('# next')), 'ok');
      } finally { host.close(); }
    });
  }
  await check('in a fresh process a failing text is tried once', async () => {
    const host = fake();
    try {
      const before = received().length;
      assert.equal(await outcome(host.parse('# fake:dies')), 'PARSE_MEMORY');
      assert.equal(received().length - before, 1);
    } finally { host.close(); }
  });
  const answered = promise => Promise.race([outcome(promise), sleep(2500).then(() => 'never answered')]);
  await check('the end of an idle time never meets a text, also if texts nobody wants came in between', async () => {
    const host = createParserHost({ ...LIMITS, idleMs: 200, script: FAKE });
    try {
      await host.parse('# first');
      for (let i = 0; i < 2; i++) assert.equal(await outcome(host.parse('# unwanted', () => false)), 'PARSE_UNWANTED');
      assert.equal(await answered(host.parse('# fake:slow:600')), 'ok');
      assert.equal(await answered(host.parse('# next')), 'ok');
    } finally { host.close(); }
  });
  await check('closing answers the text at work and those that wait, and the next one is read', async () => {
    const host = createParserHost({ ...LIMITS, script: FAKE });
    try {
      await host.parse('# first');
      const open = ['# fake:slow:1000', '# waiting'].map(text => answered(host.parse(text)));
      host.close();
      assert.deepEqual(await Promise.all(open), ['PARSE_FAILED', 'PARSE_FAILED']);
      assert.equal(await answered(host.parse('# later')), 'ok');
    } finally { host.close(); }
  });
  await check('a text that takes too long is not tried again', async () => {
    const host = fake();
    try {
      await host.parse('# first');
      const before = received().length;
      assert.equal(await outcome(host.parse('# fake:slow:5000')), 'PARSE_TIMEOUT');
      assert.equal(received().length - before, 1);
    } finally { host.close(); }
  });
}

async function start() {
  console.log('# 2. a process that does not start');
  await check('the start has a generous limit of its own', () => assert.ok(LIMITS.startMs >= 20000, `${LIMITS.startMs}`));
  for (const how of ['hang', 'exit']) {
    await check(`a parser that ${how === 'hang' ? 'never answers' : 'ends at once'} fails every waiting text once, with PARSE_START`, async () => {
      process.env.DESIGN_FAKE_START = how;
      const host = createParserHost({ ...LIMITS, startMs: 1000, script: FAKE });
      try {
        const from = Date.now();
        const all = await Promise.race([Promise.all(['a', 'b', 'c'].map(text => outcome(host.parse(text)))), sleep(8000).then(() => 'still waiting')]);
        assert.deepEqual(all, Array(3).fill('PARSE_START'));
        assert.ok(Date.now() - from < 2500, `one wait for all, not one each: ${Date.now() - from} ms`);
        delete process.env.DESIGN_FAKE_START;
        assert.equal(await outcome(host.parse('# later')), 'ok');
      } finally { delete process.env.DESIGN_FAKE_START; host.close(); }
    });
  }
  await check('a failed start is not remembered as a fault of the text', async () => {
    const reading = reader({ script: FAKE, startMs: 1000 });
    const name = project({ 'D-001-x.md': '# T\n\n## Parts\n\n### A\n' });
    process.env.DESIGN_FAKE_START = 'hang';
    let topic;
    try { topic = await Promise.race([reading.getTopic(name, 'D-001'), sleep(8000)]); } finally { delete process.env.DESIGN_FAKE_START; }
    assert.ok(topic, 'still waiting for the parser to start');
    assert.ok(topic.warnings.some(w => /the parser did not start/.test(w)), topic.warnings.join(' | '));
    assert.ok(topic.content.startsWith('# T'));
    const again = await reading.getTopic(name, 'D-001');
    assert.deepEqual([again.elements.map(e => e.id), again.warnings], [['a'], []]);
  });
}

async function listBudget() {
  console.log('# 3. a list answers within its budget');
  const LATE = /not interpreted within the time of this list/;
  const slowTopic = (n, ms) => `# Slow ${n}\n\nfake:slow:${ms}\n${'.'.repeat(200 + n)}\n`;
  await check('what does not fit is listed by number and file, and a later request gets it', async () => {
    const reading = reader({ script: FAKE, listBudgetMs: 1200 });
    const files = Object.fromEntries([1, 2, 3, 4].map(n => [`D-00${n}-slow.md`, slowTopic(n, 700)]));
    const name = project({ ...files, 'D-005-fine.md': '# Fine\n\nGoal.\n' });
    const before = received().length;
    const from = Date.now();
    let topics = await reading.listTopics(name);
    const took = Date.now() - from;
    assert.ok(took < 2200, `answered after ${took} ms`);
    assert.deepEqual(topics.map(t => t.id), ['D-001', 'D-002', 'D-003', 'D-004', 'D-005']);
    assert.equal(topics[4].goal, 'Goal.', 'the small topic is read first');
    const late = topics.filter(t => t.warnings.some(w => LATE.test(w)));
    assert.ok(late.length >= 2 && late.length < 5, `${late.length} late`);
    for (const t of late) assert.deepEqual([t.title, t.file, t.goal], ['slow', `context/${t.id}-slow.md`, '']);
    for (let i = 0; i < 5 && topics.some(t => t.warnings.some(w => LATE.test(w))); i++) topics = await reading.listTopics(name);
    assert.deepEqual(topics.map(t => t.title), ['Slow 1', 'Slow 2', 'Slow 3', 'Slow 4', 'Fine']);
    assert.equal(received().length - before, 5, 'every text was parsed once');
  });
  await check('texts that failed before come last, so that the others are reached', async () => {
    // retryMs 1: every failure is forgotten at once and would be tried again.
    const reading = reader({ script: FAKE, parseMs: 500, listBudgetMs: 700, retryMs: 1 });
    const files = Object.fromEntries([1, 2, 3].map(n => [`D-00${n}-slow.md`, slowTopic(n, 5000)]));
    const name = project({ ...files, 'D-004-fine.md': `# Fine\n\nGoal.\n${'.'.repeat(1000)}\n` });
    let fine;
    for (let i = 0; i < 8 && !fine?.goal; i++) fine = (await reading.listTopics(name))[3];
    assert.equal(fine.title, 'Fine');
  });
}

async function copies() {
  console.log('# 4. what is returned belongs to the caller');
  await check('changing a result changes no later one', async () => {
    const reading = reader();
    const content = '# T\n\n## Why\n\nBecause.\n\n## Assumptions\n\n- One.\n\n## Open questions\n\n### Why so?\n';
    const names = [project({ 'D-001-x.md': content }), project({ 'D-001-x.md': content })];
    const first = await reading.getTopic(names[0], 'D-001');
    const expected = JSON.parse(JSON.stringify(first));
    first.openQuestions[0].text = 'changed';
    first.openQuestions.push({});
    first.assumptions[0].text = 'changed';
    first.assumptions.length = 0;
    first.sections[0].text = 'changed';
    first.elements[0].title = 'changed';
    for (const name of names) assert.deepEqual(await reading.getTopic(name, 'D-001'), expected);
  });
}

async function orphan() {
  console.log('# 5. no process stays behind');
  await check('a busy parser ends when the server is killed', async () => {
    if (!posix) return;
    // Deep quotations: minutes of work and little memory, so that neither limit
    // ends the parser before the check of its parent does.
    const server = spawn(process.execPath, ['-e', `
      const { createParserHost } = require(${JSON.stringify(path.join(__dirname, 'design-parse-host.js'))});
      createParserHost({ startMs: 30000, parseMs: 600000, parseRssMb: 100000, parseHeapMb: 4096, idleMs: 60000 })
        .parse('>'.repeat(300 * 1024)).catch(() => {});
    `], { stdio: 'ignore' });
    let parser;
    try {
      for (let i = 0; i < 250 && !parser; i++) { await sleep(20); [parser] = childrenOf(server.pid); }
      assert.ok(parser, 'a parser process is at work');
      await sleep(1500);
      assert.ok(alive(parser), 'still busy');
      server.kill('SIGKILL');
      for (let i = 0; i < 50 && alive(parser); i++) await sleep(100);
      assert.ok(!alive(parser), 'the parser process is gone');
    } finally {
      server.kill('SIGKILL');
      if (parser && alive(parser)) process.kill(parser, 'SIGKILL');
    }
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  try {
    await usedProcess();
    await start();
    await listBudget();
    await copies();
    await orphan();
  } finally {
    for (const created of readers) created.close();
    fs.rmSync(root, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
})().catch(error => { console.error(error); process.exit(1); });
