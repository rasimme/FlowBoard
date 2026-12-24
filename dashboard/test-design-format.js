'use strict';

/**
 * T-543-1: what a design topic is, where it lives and what it is not. Checks the
 * format description against its example, the `design` rule section and every
 * place that leads to it, and the promises of that section against a running
 * dashboard.
 */

const fs = require('node:fs');
const path = require('node:path');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const REPO = path.resolve(__dirname, '..');
const FORMAT = 'docs/reference/design-topics.md';
const EXAMPLE = 'docs/reference/design-topic-example/context';
const FULL = 'D-002-loans.md';

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

const read = file => { try { return fs.readFileSync(path.join(REPO, file), 'utf8'); } catch { return ''; } };
const plain = s => s.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
const blocks = text => text.split(/\n\s*\n|\n(?=\s*(?:[-*] |\d+\. |\| |#{1,6} ))/).map(plain);
const says = (text, ...terms) => blocks(text).some(b => terms.every(t => t.test(b)));
const part = (text, heading) => (`\n${text}`.split(`\n## ${heading}\n`)[1] || '').split(/\n## /)[0];

const SECTIONS = ['Why', 'Behavior', 'Limits', 'What goes away', 'Screens', 'Parts', 'Decisions', 'Assumptions', 'Open questions'];
const KINDS = { Screens: 'screen', Parts: 'part', Decisions: 'decision', 'Open questions': 'question' };

// Just enough of the format to compare the example with its description.
const anchor = title => title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '').replace(/ /g, '-');
function outline(text) {
  const elements = [];
  let section = null, element = null;
  for (const line of text.split('\n')) {
    const h2 = /^## (.+)$/.exec(line), h3 = /^### (.+)$/.exec(line);
    if (h2) { section = h2[1]; element = null; continue; }
    if (h3) {
      element = { id: anchor(h3[1]), kind: KINDS[section] || 'other', relations: [], files: [], code: [] };
      elements.push(element);
      continue;
    }
    const link = /^- ([^:]+): \[[^\]]+\]\(([^)]+)\)$/.exec(line);
    if (element && link) (/^(D-\d+)?#/.test(link[2]) ? element.relations : element.files).push([link[1], link[2]]);
    const code = /^- code: (`[^`]+`(?:, `[^`]+`)*)$/.exec(line);
    if (element && code) element.code.push(...code[1].match(/[^`]+(?=`(?:,|$))/g));
  }
  return elements;
}

function decision() {
  console.log('# 1. the decision record');
  const file = fs.readdirSync(path.join(REPO, 'docs/adr')).find(f => /^0049-/.test(f));
  const adr = file ? read(`docs/adr/${file}`) : '';
  const decided = part(adr, 'Decision'), rejected = part(adr, 'Alternatives considered');
  ok(/^Accepted/m.test(part(adr, 'Status')), 'ADR-0049 exists and is accepted');
  ok(says(decided, /file/i, /source/i) && says(decided, /database/i, /only/i, /version/i), 'file is the source, the database only keeps versions');
  ok(says(decided, /task/i, /own/i, /never/i, /spec/i), 'a task refers to a topic in its own field, never through the spec link');
  ok(says(decided, /never/i, /required|prerequisite|precondition/i), 'a topic is never required');
  ok(says(rejected, /database/i, /source/i, /rejected/i) && says(rejected, /HTML/, /rejected/i) && says(rejected, /canvas/i, /tables/i, /rejected/i),
    'database as source, HTML as source and larger canvas tables are rejected');
}

function format() {
  console.log('# 2. the format description and its example');
  const doc = read(FORMAT), full = read(`${EXAMPLE}/${FULL}`);
  ok(doc.includes('context/D-<number>-<name>.md'), 'the description names the file name');
  ok(SECTIONS.every(s => says(doc, new RegExp(`^\\| ${s} \\|`))), 'the description explains every section');
  ok(['screen', 'part', 'decision', 'question', 'other'].every(k => says(part(doc, 'Elements'), new RegExp(`\\b${k}\\b`))), 'the description names every kind of element');
  ok(/\(#[a-z-]+\)/.test(part(doc, 'Relations')) && /\(D-\d{3}#[a-z-]+\)/.test(part(doc, 'Relations')), 'the description shows both forms of a relation');
  ok(says(part(doc, 'References'), /relative/i, /context\//) && /- code: `/.test(part(doc, 'References')), 'the description covers references to files and code');

  const found = [...full.matchAll(/^## (.+)$/gm)].map(m => m[1]);
  ok(JSON.stringify(found) === JSON.stringify(SECTIONS), 'the example has every section and no other');
  const elements = outline(full);
  ok(['screen', 'part', 'decision', 'question', 'other'].every(k => elements.some(e => e.kind === k)), 'the example has every kind of element');
  const anchors = [...full.matchAll(/^#{1,6} (.+)$/gm)].map(m => anchor(m[1]));
  ok(anchors.length > 0 && new Set(anchors).size === anchors.length, 'no heading of the example occurs twice');

  const topics = Object.fromEntries((fs.existsSync(path.join(REPO, EXAMPLE)) ? fs.readdirSync(path.join(REPO, EXAMPLE)) : [])
    .filter(f => /^D-\d{3}-.+\.md$/.test(f)).map(f => [f.slice(0, 5), outline(read(`${EXAMPLE}/${f}`)).map(e => e.id)]));
  const relations = elements.flatMap(e => e.relations.map(r => r[1]));
  const own = relations.filter(t => t.startsWith('#')), foreign = relations.filter(t => !t.startsWith('#'));
  ok(own.length > 0 && foreign.length > 0 && relations.every(t => topics[t.split('#')[0] || FULL.slice(0, 5)]?.includes(t.split('#')[1])),
    'both forms of a relation occur and lead to an element');
  const files = elements.flatMap(e => e.files.map(f => f[1]));
  ok(files.some(f => /\.png$/.test(f)) && files.length > 1 && files.every(f => fs.existsSync(path.join(REPO, EXAMPLE, f))), 'every file the example refers to is there');
  ok(elements.some(e => e.code.length > 0), 'the example has a code reference');
  ok(part(full, 'Assumptions').split('\n').filter(l => /^- \d{4}-\d{2}-\d{2}, /.test(l)).length > 1, 'the example has dated assumptions');
}

function boundaries() {
  console.log('# 3. topic, spec, DECISIONS.md, PROJECT.md and ADR are told apart');
  const files = part(read('docs/project-mode/project-files.md'), 'Which file takes what');
  ok(says(files, /design topic/i, /context\/D-/) && says(files, /spec/i, /one task/i) && says(files, /DECISIONS\.md/, /whole project/i)
    && says(files, /PROJECT\.md/, /stable/i) && says(files, /ADR/, /code repo/i), 'the files rule gives each of the five its content');
  ok(says(files, /without|no topic/i, /DECISIONS\.md/), 'a project without topics keeps every decision in DECISIONS.md');
  // Everyone who sends decisions to DECISIONS.md has to leave room for the topic.
  const claims = ['docs/project-mode/agent-bridge.md', 'docs/project-mode/key-principles.md', 'docs/project-mode/project-files.md', 'docs/concepts/project-file-structure.md', 'templates/PROJECT-RULES.md']
    .flatMap(f => blocks(read(f)).filter(b => /DECISIONS\.md/.test(b) && /\b(decisions?|rationale|reasoning)\b/.test(b) && !/whole project/.test(b)).map(b => [f, b]));
  const wrong = claims.filter(([, b]) => !/topic/i.test(b));
  ok(claims.length > 0 && wrong.length === 0, `no rule sends every decision to DECISIONS.md${wrong.length ? ` (${wrong.map(([f, b]) => `${f}: ${b.slice(0, 80)}`).join(' | ')})` : ''}`);
}

async function served({ api }) {
  console.log('# 4. the design rule is served and every entry point leads to it');
  const project = 'design-format';
  await api('POST', '/projects', { name: project });
  const base = `/projects/${project}`;
  const answer = await api('GET', `${base}/rules/design`);
  const rule = answer.status === 200 ? String(answer.body) : '';
  ok(rule.length > 0 && rule.length < 6000, `GET /rules/design answers with a short text (${rule.length} characters)`);
  ok(says(part(rule, 'Read'), /before/i, /task/i) && says(part(rule, 'Read'), /summari[sz]ed/i, /complet/i), 'it says when to read a topic, and to read it again');
  ok(says(part(rule, 'Change'), /never/i, /fit|match/i, /result|built/i) && says(part(rule, 'Change'), /expectedVersion/), 'it says when and how to change one');
  ok(['matches', 'deviates', 'unchecked'].every(r => part(rule, 'Check').includes(`\`${r}\``)) && says(part(rule, 'Check'), /deviat/i, /question/i, /user/i), 'it says how to check against one');
  ok(says(rule, /never|not/i, /required|prerequisite/i) && says(rule, /without a topic/i), 'it says that work without a topic is normal');
  ok(rule && !/\/design\b(?!-)/.test(rule.replace(/rules\/design/g, '')) && !/`design[:.]/.test(rule), 'it names no endpoint or field that does not exist yet');
  ok(SECTIONS.every(s => rule.includes(`## ${s}`)), 'it shows every section of the format');

  const when = text => String(text).split('\n').some(l => l.includes('→ `design`') && /D-/.test(l));
  const list = (await api('GET', `${base}/rules`)).body;
  ok(list.sections.some(s => s.name === 'design') && list.manifest.includes('- `design` — ') && when(list.manifest), 'the rules list has the section and says when to load it');
  await api('PUT', '/status', { agentId: 'design-reader', project });
  const status = (await api('GET', '/status?agentId=design-reader')).body;
  ok(/`design` before [^;]*D-/.test(status.rules?.directive || ''), 'the rules pointer in /status says when to load it');
  const snippet = (await api('GET', '/info')).body?.trigger_snippet || '';
  ok(/Sections:[^\n]*`design`/.test(snippet) && /rules\/design` before [^\n]*/.test(snippet), 'the external startup instruction names it and says when to load it');

  console.log('# 5. the promises of the rule hold');
  const create = () => api('POST', `${base}/files/context`, { filename: FULL, content: read(`${EXAMPLE}/${FULL}`) || '# Empty\n' });
  const first = await create();
  ok(first.status === 200 && (await create()).status === 409, 'a new topic never replaces an existing file');
  const url = `${base}/files/context/${FULL}`;
  const before = (await api('GET', url)).body;
  const tree = JSON.stringify((await api('GET', `${base}/files`)).body);
  ok(before.content === read(`${EXAMPLE}/${FULL}`) && tree.includes(`context/${FULL}`), 'a topic is listed and read as it was written');
  const content = `${before.content}\n`;
  const saved = await api('PUT', url, { content, expectedVersion: before.version });
  const stale = await api('PUT', url, { content: '# Lost\n', expectedVersion: before.version });
  ok(saved.status === 200 && stale.status === 409 && (await api('GET', url)).body.content === content, 'a change on an old version is refused and changes nothing');
}

(async () => {
  decision();
  format();
  boundaries();
  await withIsolatedDashboard(served, { prefix: 'flowboard-design-format-' });
})().catch(e => { ok(false, e.stack || e.message); }).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log(failures.map(f => `  - ${f}`).join('\n'));
  process.exit(fail ? 1 : 0);
});
