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
const EXAMPLE = 'docs/reference/design-topic-example/design';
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
const visible = heading => heading.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
const anchor = title => title.toLowerCase().replace(/\p{Variation_Selector}|[^\p{L}\p{M}\p{N}_\-\s]/gu, '').replace(/\s/g, '-').normalize('NFC');
const decode = target => target.replace(/(?:%[0-9a-f]{2})+/gi, part => { try { return decodeURIComponent(part); } catch { return part; } });
function ids(headings) {
  const taken = new Set();
  return headings.map(heading => {
    const base = anchor(visible(heading)) || 'untitled';
    let id = base;
    for (let n = 1; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
  });
}
// The cells of a table row, code marks removed; | does not occur inside a cell.
const rows = (text, head) => (text.split(`${head}\n`)[1] || '').split('\n\n')[0].split('\n').slice(1)
  .map(line => line.split('|').slice(1, -1).map(cell => cell.trim().replace(/^`(.*)`$/, '$1')));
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
  ok(says(decided, /file/i, /source/i) && says(decided, /database/i, /only/i, /version/i) && says(decided, /current text/i, /never only/i), 'file is the source, the database only keeps versions');
  ok(says(decided, /task/i, /own/i, /never/i, /spec/i), 'a task refers to a topic in its own field, never through the spec link');
  ok(says(decided, /never/i, /required|prerequisite|precondition/i), 'a topic is never required');
  ok(says(rejected, /database/i, /source/i, /rejected/i) && says(rejected, /HTML/, /rejected/i) && says(rejected, /canvas/i, /tables/i, /rejected/i),
    'database as source, HTML as source and larger canvas tables are rejected');
}

function format() {
  console.log('# 2. the format description and its example');
  const doc = read(FORMAT), full = read(`${EXAMPLE}/${FULL}`);
  ok(doc.includes('design/D-<number>-<name>.md'), 'the description names the file name');
  ok(SECTIONS.every(s => says(doc, new RegExp(`^\\| ${s} \\|`))), 'the description explains every section');
  const kinds = Object.fromEntries(rows(doc, '| Section | Kind |'));
  ok(JSON.stringify(kinds) === JSON.stringify({ ...KINDS, 'Every other section': 'other' }), 'the description gives every section its kind of element');

  const table = rows(doc, '| Heading | Id |'), targets = rows(doc, '| Target | Id it leads to |');
  const made = ids(table.map(([heading]) => heading.replace(/^#+ /, '')));
  const wrong = table.filter(([, id], i) => id !== made[i]);
  ok(table.length >= 17 && wrong.length === 0, `the ids in the table follow from the rule${wrong.length ? ` (${JSON.stringify(wrong)})` : ''}`);
  const has = id => table.some(([, listed]) => listed === id);
  ok(['tool-2', 'untitled', 'untitled-1', 'rückmeldung-1', 'हिन्दी', '-risk', 'steps-1'].every(has), 'the table covers taken, empty and composed ids');
  const lost = targets.filter(([target, id]) => (has(anchor(decode(target.slice(1)))) ? anchor(decode(target.slice(1))) : 'none') !== id);
  ok(targets.length >= 6 && targets.some(([t]) => t.includes('%')) && lost.length === 0, `link targets lead to the ids in the table${lost.length ? ` (${JSON.stringify(lost)})` : ''}`);
  const idRule = part(doc, 'Elements').split('### Ids')[1] || '';
  ok(says(idRule, /visible text/i) && says(idRule, /combining marks/i) && says(idRule, /NFC/) && says(idRule, /`?untitled/i, /notice/i)
    && says(idRule, /first one that is free/i) && says(idRule, /all six levels/i) && says(idRule, /decoded once/i), 'the rule for ids names every step');

  const items = part(doc, 'Relations').split('\n').filter(l => /^\| `+[-*] /.test(l));
  const notice = (start, answer) => items.some(l => l.startsWith(start) && new RegExp(`\\| ${answer}[^|]*\\|$`).test(l));
  ok(notice('| `- shows: [Loan](#loan)` |', 'no') && notice('| `- shows: [Loan](#loan).`', 'yes') && notice('| `- shows: [Loan](#loan), [Tool]', 'yes')
    && notice('| `- **shows**:', 'yes') && notice('| `- shows: [Loan](#loan)` nested', 'yes') && notice('| `- uses: [Members](D-001)`', 'yes')
    && notice('| `- file: ![', 'yes') && notice('| `- code: src', 'yes'), 'list items close to a relation are decided one by one, with a notice');
  const structure = (doc.split('\n## Structure\n')[1] || '').split('\n## Sections\n')[0];
  ok([/^\| No title/, /^\| Another first-level/, /^\| Text or headings before the title/, /^\| An element before the first section/, /^\| The same section twice/,
    /^\| A heading under Assumptions/, /^\| A list item directly under Open questions/, /^\| A YAML header/].every(r => says(structure, r)) && /always with a notice/.test(structure),
  'every unusual structure has one reading, with a notice');
  ok(says(part(doc, 'Notices'), /never/i, /refusal/i, /always kept and shown/i), 'a mistake is shown and never refused');

  const pattern = new RegExp(/^```\n(\^D-.+\$)\n```$/m.exec(part(doc, 'File'))?.[1] || '(?!)');
  ok(['D-001-members.md', 'D-003-Über.md', 'D-1-x.md', 'D-0001-x.md', 'D-1000-x.md'].every(f => pattern.test(f))
    && ['d-001-x.md', 'D-001.md', 'D-001-.md', 'D-x-y.md', 'D-001-x.markdown', 'T-001-x.md'].every(f => !pattern.test(f)), 'the pattern tells topic files from others');
  ok(/\(#[a-z-]+\)/.test(part(doc, 'Relations')) && /\(D-\d{3}#[a-z-]+\)/.test(part(doc, 'Relations')), 'the description shows both forms of a relation');
  ok(says(part(doc, 'References'), /relative/i, /design\//) && /- code: `/.test(part(doc, 'References')), 'the description covers references to files and code');

  const found = [...full.matchAll(/^## (.+)$/gm)].map(m => m[1]);
  ok(JSON.stringify(found) === JSON.stringify(SECTIONS), 'the example has every section and no other');
  const elements = outline(full);
  ok(['screen', 'part', 'decision', 'question', 'other'].every(k => elements.some(e => e.kind === k)), 'the example has every kind of element');
  const anchors = [...full.matchAll(/^#{1,6} (.+)$/gm)].map(m => anchor(visible(m[1])));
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
  ok(says(files, /design topic/i, /design\/D-/) && says(files, /spec/i, /one task/i) && says(files, /DECISIONS\.md/, /whole project/i)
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
  const text = answer.status === 200 ? String(answer.body) : '';
  ok(text.length > 0 && text.length < 6000, `GET /rules/design answers with a short text (${text.length} characters)`);
  // Only the first address is written out; "…" stands for its beginning in the others (T-543-24).
  ok(text.indexOf('/api/projects/:name/design') < text.indexOf('…/design'), 'an address is written out before it is shortened');
  const rule = text.replace(/…(?=\/(?:design|tasks))/g, '/api/projects/:name');
  ok(says(part(rule, 'Read'), /before/i, /task/i) && says(part(rule, 'Read'), /summari[sz]ed/i, /complet/i), 'it says when to read a topic, and to read it again');
  ok(says(part(rule, 'Change'), /never/i, /fit|match/i, /result|built/i) && says(part(rule, 'Change'), /expectedRevision/, /409/, /again/), 'it says when and how to change one');
  ok(['matches', 'deviates', 'unchecked'].every(r => part(rule, 'Check').includes(`\`${r}\``)) && says(part(rule, 'Check'), /deviat/i, /question/i, /user/i), 'it says how to check against one');
  ok(says(part(rule, 'Read'), /project data/i, /never permits/i), 'a topic is data and permits nothing');
  ok(says(part(rule, 'Change'), /assume/i, /under Assumptions/, /never under Decisions/), 'own assumptions are never entered as decisions');
  ok(says(part(rule, 'Change'), /exception/i, /own assumptions and questions/i), 'own assumptions and questions may be added without being asked');
  ok(says(part(rule, 'Change'), /before you work/i, /decisions/i, /do not follow yet/) && says(part(rule, 'Change'), /adjust/i, /never the decision/) && says(part(rule, 'Change'), /in FlowBoard/, /only adds the decision/) && says(read('docs/project-mode/agent-bridge.md'), /sentBack/, /rejected/, /reason/),
    'whoever comes next adjusts the text to what the user decided in FlowBoard, and learns why a task came back (T-543-17)');
  ok(says(part(rule, 'Change'), /editorial/, /only/i, /meaning/i) && !/files\/design/.test(rule), 'it says what editorial is for, and sends nobody to the file API');
  ok(says(part(rule, 'Change'), /assumption the user expressly confirms/, /kind: "confirm"/) && !/editorial[^\n]*assumption/.test(rule), 'a confirmed assumption is entered by FlowBoard, never with editorial (T-543-20)');
  ok(says(part(rule, 'Check'), /does not stop you/i, /complet/i), 'a deviation does not block the task');
  ok(says(part(rule, 'Check'), /checkpoint/, /256 characters/, /comment/), 'the short result goes in the checkpoint, the details in a comment');
  ok(says(rule, /never|not/i, /required|prerequisite/i) && says(rule, /without a topic/i), 'it says that work without a topic is normal');
  const asking = part(rule, 'Questions and assumptions');
  ok(says(asking, /only what the user has to decide/i, /goal/, /behavior/, /look/, /cost/, /risk/) && says(asking, /technical details/i, /task, spec or ADR/) && says(asking, /assumption/, /notice/, /result/),
    'only what the user has to decide becomes a question, and only what the user would notice an assumption (T-543-22)');
  ok(says(asking, /without background/, /everyday words/, /two or three answers/, /what follows/, /Recommended:/) && /### Who may extend[^#]*\n- [^\n]+: [^\n]+\n- [^\n]+: [^\n]+\n\nRecommended: /.test(rule),
    'a question is understood without background, and the example shows how (T-543-22)');
  ok(says(asking, /question about the look links its images/, /- shows: \[Name\]\(#screen\) or - file: \[name\]\(path\)/, /below an assumption only an indented - shows:/) && says(asking, /without background or the rest of the page/, /never "above" or "below"/),
    'a question about the look links its images, and nobody needs the rest of the page to understand it (T-543-28)');
  ok(says(asking, /raise/i, /affect your work/, /in the chat/, /not as a bare list/, /asks back, explain/, /only the outcome/, /No answer: go on/)
    && says(part(rule, 'Change'), /never the decision, unless it is a question/, /answer it in the chat/, /open question again/, /background/) && says(part(rule, 'Change'), /also from the chat/, /under Decisions with date and name/, /same write/, /remove/, /adjust the rest/),
    'open questions are raised in the chat, and an answer there is entered in one write (T-543-22)');
  ok(says(asking, /settles a question/, /show the result/, /enter no decision without consent/, /nobody there/i, /recommendation below it/), 'what a test settled is confirmed before it is a decision (T-543-22)');
  const manifest = JSON.parse(read('docs/reference/api-manifest.json')).endpoints.map(e => `${e.method} ${e.path}`);
  const named = [...rule.matchAll(/`(GET|POST|PUT|DELETE) (\/api\/projects\/:name\/design[^`]*)`/g)].map(m => `${m[1]} ${m[2].replace('<id>', ':topicId').split('?')[0]}`);
  ok(new Set(named).size === 10 && named.every(endpoint => manifest.includes(endpoint)), `it names the design endpoints that exist (${named.join(', ')})`);
  const refer = part(rule, 'Refer to it from a task');
  ok(/`design: \{ topic: "D-001" \}`/.test(refer) && says(refer, /not the spec link/) && says(refer, /not stored/, /saved anyway/) && says(refer, /inheritedFrom/),
    'it says how a task refers to a topic, and that a mistake there blocks nothing');
  const reading = part(rule, 'Read');
  ok(says(reading, /assignment\.design/, /claim/i, /start/, /handoff/) && says(reading, /hold on to the version/i) && says(reading, /changes/, /newer/) && says(reading, /note/i, /left out/, /address/)
    && says(reading, /not yours until/i, /on purpose/i) && says(reading, /do not switch silently/i, /checkpoint/) && !/does not hand topics out/i.test(rule), 'it says that the topic comes with the assignment, what is held, and that nobody switches silently');
  const checking = part(rule, 'Check');
  ok(/`design: \{ result, version, note \}`/.test(checking) && says(checking, /before you complete/i, /read it again/, /compare/) && says(checking, /evidence/, /note/) && says(checking, /warnings/), 'before completing: read again, compare, and send the result with evidence');
  ok(says(checking, /no result replaces/i, /approval/) && says(checking, /do not post it again/) && says(checking, /checksDue/, /topic is built/, /compare/i, /all of it now/, /POST \/api\/projects\/:name\/design\/<id>\/check/, /\{ agent, result, version, note \}/),
    'a result is no approval, a deviation is asked once, and once a topic is built it is compared as a whole without being asked (T-576)');
  ok(says(checking, /never approve a topic/i, /unless the user tells you/, /POST \/api\/projects\/:name\/design\/<id>\/approval/, /\{ expectedRevision, tasks, expectedWork, actor \}/), 'only the user approves a topic (T-576)');
  ok(says(checking, /about the look/, /screenshot/, /cropped like the design image/, /screenshots: \[\{ path, of, note \}\]/, /design image's path/, /what differs and why/, /POST \/api\/projects\/:name\/tasks\/:id\/deviation\/screenshots/),
    'a deviation in the look comes with a screenshot, also later (T-543-23)');
  ok(says(checking, /fresh agent/, /larger or visual work/, /not only its builder/, /cannot start one, say so in the result/), 'larger or visual work is also checked by a fresh agent, or it is said that it was not (T-543-23)');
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
  // The addresses are taken from the rule, so that a wrong one there fails here.
  const address = (method, end) => (new RegExp(`${method} /api(/projects/:name/[^\`]*${end})\``).exec(rule)?.[1] || '/missing').replace(':name', project);
  const full = read(`${EXAMPLE}/${FULL}`);
  const created = await api('POST', address('POST', 'design'), { title: 'Members', goal: 'Who may borrow.' });
  const second = await api('POST', address('POST', 'design'), { title: 'Loans', content: full });
  ok(created.status === 201 && created.body.warnings.length === 0 && second.body.id === 'D-002' && second.body.file === `design/${FULL}`,
    'FlowBoard picks the number and the file name of a new topic, and names both');
  const topicUrl = address('GET', '<id>').replace('<id>', second.body.id), putUrl = address('PUT', '<id>').replace('<id>', second.body.id);
  const before = (await api('GET', topicUrl)).body;
  const listed = (await api('GET', address('GET', 'design'))).body.topics || [];
  ok(before.content === full && listed.some(t => t.file === `design/${FULL}` && t.version === before.version), 'a topic is listed and read as it was written');
  const content = full.replace('## Why', '## Why\n\nOne more reason.');
  const saved = await api('PUT', putUrl, { content, expectedRevision: before.revision });
  const stale = await api('PUT', putUrl, { content: '# Lost\n', expectedRevision: before.revision });
  ok(saved.status === 200 && Array.isArray(saved.body.warnings) && saved.body.version === before.version + 1
    && stale.status === 409 && (await api('GET', topicUrl)).body.content === content, 'a change is a new version, one on an old text is refused and changes nothing');
  const difference = (await api('GET', address('GET', 'changes\\?from=<version>').replace('<id>', second.body.id).replace('<version>', before.version))).body;
  ok(difference.changes?.length === 1 && difference.changes[0].title === 'Why', 'the difference to the version an agent started with is shown');
  const language = await api('PUT', putUrl, { content: content.replace('One more', 'Another'), expectedRevision: saved.body.revision, editorial: true });
  ok(language.status === 200 && language.body.version === saved.body.version, 'an editorial change makes no version');

  const task = (await api('POST', `${base}/tasks`, { title: 'With a topic', status: 'open' })).body.task;
  await api('POST', `${base}/tasks/${task.id}/claim`, { agent: 'design-reader' });
  const comment = length => api('POST', address('POST', 'comment').replace(':id', task.id), { agent: 'design-reader', message: 'x'.repeat(length) });
  const checkpoint = length => api('POST', `${base}/tasks/${task.id}/checkpoint`, { agent: 'design-reader', message: 'x'.repeat(length) });
  ok((await checkpoint(256)).status === 200 && (await checkpoint(257)).status === 400 && (await comment(3000)).status < 300,
    'a checkpoint holds 256 characters, a comment holds the details');
  // What the rule says to send, as it is written there.
  const holds = await api('PUT', `${base}/tasks/${task.id}`, { design: { topic: second.body.id } });
  const { version } = holds.body.task.design;
  const completed = await api('POST', `${base}/tasks/${task.id}/complete`, { agent: 'design-reader', design: { result: 'deviates', version, note: 'x' } });
  const asked = (await api('GET', `${base}/questions`)).body.questions;
  ok(completed.status === 200 && completed.body.warnings.length === 1 && /has images, and there is no screenshot/.test(completed.body.warnings[0]) && completed.body.task.designCheck.version === version && asked.length === 1 && asked[0].taskId === task.id,
    'a deviation is sent with complete, stops nothing, and becomes one question');
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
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
