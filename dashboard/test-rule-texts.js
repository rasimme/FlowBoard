'use strict';

/**
 * T-542-3: the agent rule texts (docs/project-mode) match what FlowBoard does.
 * Guards statements that were wrong before: every named endpoint exists, the
 * new ways to an assignment are named, and a few promises are checked against a
 * running dashboard.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const REPO = path.resolve(__dirname, '..');
const RULES = path.join(REPO, 'docs', 'project-mode');

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

const read = file => fs.readFileSync(path.join(REPO, file), 'utf8');
const texts = [
  ...fs.readdirSync(RULES).filter(f => f.endsWith('.md')).map(f => `docs/project-mode/${f}`),
  'templates/PROJECT-RULES.md',
];

// "/api/projects/:name/tasks/<id>" and "{project}" compare as "/api/projects/:/tasks/:".
const shape = url => url.split('?')[0].replace(/\[.*$/, '').replace(/[.,;:]+$/, '')
  .split('/').map(part => (/^[:<{]/.test(part) ? ':' : part)).join('/').replace(/\/$/, '');

function namedEndpoints(text) {
  const found = [];
  const add = (method, url) => {
    let full = url.startsWith('…/') ? `/api/projects/:/tasks/:/${url.slice(2)}` : url;
    if (!full.startsWith('/api/')) full = `/api${full}`;
    found.push({ method, url: shape(full) });
  };
  // Prose and code: POST /api/projects/:name/tasks
  for (const m of text.matchAll(/\b(GET|POST|PUT|DELETE)(?:\/(?:GET|POST|PUT|DELETE))* (\/(?:api|projects|workflows|tasks|status|specify|overview)\b[^\s`"),]*)/g)) add(m[1], m[2]);
  // Tables: | `GET` / `POST` | `/path`, `…/other` |
  for (const row of text.matchAll(/^\| ((?:`(?:GET|POST|PUT|DELETE)`(?: \/ )?)+) \| ((?:`[^`]+`(?:, )?)+)/gm)) {
    for (const method of row[1].match(/[A-Z]+/g)) {
      for (const url of row[2].match(/`[^`]+`/g)) add(method, url.slice(1, -1));
    }
  }
  return found;
}

function endpointsExist() {
  console.log('# 1. every endpoint the rules name has a route');
  // server.js and the route modules beside it (T-543-2).
  const sources = ['server.js', ...fs.readdirSync(path.join(__dirname)).filter(name => name.endsWith('-routes.js'))];
  const routes = sources.flatMap(file => [...read(`dashboard/${file}`).matchAll(/^\s*app\.(get|post|put|delete)\('([^']+)'/gm)])
    .map(([, method, url]) => ({ method: method.toUpperCase(), url: shape(url), wildcard: url.includes('{*') }));
  const exists = e => routes.some(r => r.method === e.method
    && (r.wildcard ? e.url.startsWith(r.url.slice(0, r.url.indexOf('{*'))) : r.url === e.url));
  const sample = namedEndpoints('GET /api/nothing\n| `POST` | `…/claim` |\n');
  ok(sample.length === 2 && !exists(sample[0]) && exists(sample[1]), 'the check tells a route from a missing one');
  let count = 0;
  const missing = [];
  for (const file of texts) {
    for (const e of namedEndpoints(read(file))) {
      count++;
      if (!exists(e)) missing.push(`${file}: ${e.method} ${e.url}`);
    }
  }
  ok(count > 80 && missing.length === 0, `${count} named endpoints exist${missing.length ? ` (missing: ${missing.join(' | ')})` : ''}`);
}

// Harmless rewording, other line breaks and other formatting must not fail these
// checks, so they look for key terms inside one statement: a block (paragraph,
// list item, table row) or one sentence of it, without markdown emphasis.
const plain = s => s.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
const blocks = file => read(file).split(/\n\s*\n|\n(?=\s*(?:[-*] |\d+\. |\| |#{1,6} ))/).map(plain);
const sentences = file => blocks(file).flatMap(b => b.split(/(?<=[.!?])(?<!e\.g\.|i\.e\.)\s+/));
const matching = (parts, terms) => parts.filter(part => terms.every(term => term.test(part)));
const rulePath = name => `docs/project-mode/${name}.md`;
const says = (name, ...terms) => matching(sentences(rulePath(name)), terms).length > 0;
const saysInBlock = (name, ...terms) => matching(blocks(rulePath(name)), terms).length > 0;
const allSentences = () => texts.flatMap(sentences);
// A wrong claim: the terms in one sentence without the words that would turn it round.
const claims = (terms, unless) => matching(allSentences(), terms).filter(part => !unless?.test(part));
const never = /\b(never|not|no|nothing)\b/i;

function guard(label, ...conditions) {
  ok(conditions.every(Boolean), `${label}${conditions.every(Boolean) ? '' : ` (condition ${conditions.findIndex(c => !c) + 1})`}`);
}

function textsStayTrue() {
  console.log('# 2. the protective rules are there, former wrong statements stay out');
  const user = /\buser\b/i;
  const onlyWhen = /\b(only|unless)\b/i;

  guard('approval: review waits for the user, nobody approves their own work',
    says('agent-bridge', /review/i, user, /wait|decid/i),
    says('agent-bridge', never, /your own|own work/i, /approv/i),
    says('agent-bridge', /approve/i, onlyWhen, user),
    says('commands', never, /your own|own work/i, /approv/i),
    saysInBlock('tasks-api', /\/approve/, onlyWhen, user, /your own|own work/i),
    says('agent-bridge', /adminOverride/, onlyWhen, user),
    says('tasks-api', /adminOverride/, onlyWhen, user),
    says('design', /never approve a topic/i, /unless the user/i),
    saysInBlock('design', /\/approval/, /expectedRevision/, /expectedWork/),
    claims([/approver need not|may approve (your|its|their) own/i]).length === 0);

  guard('trash: emptying it is final and needs the user, trashing a parent keeps its subtasks',
    saysInBlock('tasks-api', /empty/i, /trash/i, /permanent|no undo|cannot be undone|for good|irrevers|unrecoverable/i, user, /only|unless|explicit/i),
    says('tasks-api', /trash/i, /parent/i, /subtask/i, /\b(leaves?|keeps?|not|never|stays?)\b/i),
    claims([/trash/i, /parent/i, /subtask/i], /\b(leaves?|keeps?|not|never|stays?)\b/i).length === 0);

  // T-543-22: when a design topic is suggested, and that nothing waits for one.
  const newWork = read(rulePath('tasks-api')).split('\n## New work\n')[1]?.split('\n## ')[0] || '';
  const inNewWork = (...terms) => newWork.split(/\n\s*\n|\n(?=- )/).map(plain).some(part => terms.every(term => term.test(part)));
  guard('new work: a design topic is suggested once, before the tasks, and only to somebody who is there',
    inNewWork(/before you create tasks/i, /suggest once/i, /only if all/i),
    inNewWork(/talking with the user/i, /cron/i, /subagent/i, /took over/i, /suggests nothing/i, /not wait/i),
    inNewWork(/two or more tasks/i, /open/i, /look or behave/i),
    inNewWork(/no design topic covers it/i, /GET \/projects\/:name\/design/, /says No design topic/),
    inNewWork(/suggest nothing/i, /bug fix/i, /single task/i, /maintenance/i, /described the result exactly/i, /expressly wants tasks without a design first/i),
    // Asking for tasks is the usual case and no reason to say nothing.
    inNewWork(/suggest once/i, /also if the user asked for tasks/i),
    !/(nor if|suggest nothing)[^\n]*\basked for tasks/i.test(newWork),
    read(rulePath('tasks-api')).indexOf('\n## New work\n') < read(rulePath('tasks-api')).indexOf('\n### Create Task\n'));
  guard('new work: a no is kept in the main task, for later agents too, and a topic is never required',
    inNewWork(/\bNo\b/, /right away/i, /main task/i, /No design topic \(/, /description/, /later agents/i),
    inNewWork(/\bYes\b/, /design/, /once the user agrees/i),
    inNewWork(/never required/i, /nothing waits/i),
    inNewWork(/create one only if the user wants it/i),
    inNewWork(/cron/i, /subagent/i, /creates no topic/i),
    says('design', /New topic/, /only if the user wants it/i),
    claims([/topic/i, /do not ask for one/i]).length === 0,
    says('project-files', /topic/i, /New work/, /comes first/i),
    saysInBlock('specify-workflow', /design topic comes first/i, /files/),
    matching(sentences('templates/PROJECT-RULES.md'), [/New work/, /suggest a design topic once/i, /also if the user asked for tasks/i]).length > 0,
    matching(sentences('templates/PROJECT-RULES.md'), [/without a design first/i]).length > 0,
    matching(sentences('templates/PROJECT-RULES.md'), [/created only if the user wants it/i]).length > 0,
    // The guide, the concept and the changelog say the same.
    ['docs/guide/how-to/read-design-topics.md', 'docs/concepts/design-topics.md', 'CHANGELOG.md'].every(file => /asked for tasks/.test(read(file)) && /tasks without a design first/.test(read(file))));

  guard('design: the version of a result is explained, and the reference is not looked for in another repository',
    saysInBlock('design', /with complete/, /version: the one compared/),
    saysInBlock('design', /FlowBoard's own docs/, /docs\/reference\/design-topics\.md/),
    fs.existsSync(path.join(REPO, 'docs/reference/design-topics.md')));

  // T-543-24: a prototype can have megabytes, and it does not say what counts.
  guard('design: an HTML prototype is only a link, and never read as a whole',
    says('design', /Text and images count/i),
    says('design', /HTML prototype/i, /only a link/i),
    says('design', /single places/i, never, /read it whole/i),
    saysInBlock('design', /HTML prototype/i, /self-contained/i, /\/prototypes/, /first image/i, /preview/i, /too large/i, /add images/i, /link the original/i),
    !/GET[^`]*\/prototypes/.test(read(rulePath('design'))));
  // T-543-25: a .pen file has megabytes as well, and a topic is about single frames of it.
  guard('design: of a .pen file only the named frame is read, and the image counts',
    says('design', /\.pen/, /only a link/i, /frame at `?source`?/, never, /read it whole/i),
    saysInBlock('design', /\.pen/, /differs/i, /image counts/i, /\bask\b/i, /missing/i, /say so/i),
    saysInBlock('design', /\.pen/, /one per frame/i, /source:/, /page/, /\bid\b/, /date/));
  guard('design: addresses and fields are written so that they can be used as they are',
    says('design', /POST (?:…|\/api\/projects\/:name)\/tasks\/:id\/deviation\/screenshots/),
    says('design', /`?assignment\.parent\.design`?/));

  guard('taking a task over, with start or claim, sends the session key; checkpoint and complete take it too',
    saysInBlock('agent-bridge', /sessionKey/, /take a task over/i, /start or claim/),
    saysInBlock('agent-bridge', /checkpoint/i, /\bcomplete\b/, /sessionKey/, /moves the task/i));

  guard('release: back to open or backlog',
    says('agent-bridge', /releas/i, /\bopen\b/, /backlog/),
    claims([/releas/i, /\bready\b/i, /task/i]).length === 0);

  guard('cache database: not to be deleted, no rebuild, restored only as a pair by the user\'s decision',
    saysInBlock('hzl', never, /delet/i, /flowboard-cache\.db/),
    saysInBlock('hzl', /stop/i, user, /pair|both/i, /same backup/i),
    claims([/rebuil|regenerat/i, /cache|projection/i], never).length === 0,
    claims([/restor/i, /\b(old|older|previous)\b( cache)? (file|database|copy)/i, /everything|all/i], never).length === 0);

  guard('subtask priority and dependencies',
    says('tasks-api', /subtask/i, /parent/i, /priority/i),
    claims([/priority/i, /unless (explicitly )?overridden/i]).length === 0,
    claims([/depend/i, /reject|block|cannot be claimed/i], never).length === 0);

  guard('git and external actions need an explicit request in the current task',
    says('agent-bridge', /commit/i, /push/i, /explicit/i, /current task/i));

  guard('claim for a task just created; release before another agent takes it; work state is set back',
    says('agent-bridge', /claim/i, /created/i, /request/i),
    says('agent-bridge', /releas/i, /another agent|other agent/i),
    says('agent-bridge', /workState: working/, /again/i),
    says('agent-bridge', never, /blocked/i, /start/i));

  guard('claim, start and handoff deliver the assignment, re-read after a summary and before completion',
    says('agent-bridge', /claim/i, /start/i, /handoff/i, /assignment/i),
    saysInBlock('agent-bridge', /summari[sz]|compact/i, /before/i, /complet|finish/i, /handoff\?format=json/));

  guard('specs: changed with their version, linked in the index, written after their task',
    saysInBlock('project-files', /PUT/, /specs\//, /expectedVersion/),
    saysInBlock('project-files', /DECISIONS\.md/, /not write|cannot write|refuses|edit the file/i),
    saysInBlock('project-files', /SPEC_EXISTS/),
    says('specify-workflow', /task/i, /first|before/i, /spec/i),
    says('specify-workflow', /confirm/i, never, /before/i, /proposal/i),
    claims([/spec/i, /\b(via|in|through) (the )?(links|metadata)\b|\blinks or metadata\b/i]).length === 0,
    claims([/spec files?(\(s\))?( →| ->|, then| and then).*creat\w* (the )?task/i]).length === 0);

  guard('files: the read limit is the one in the code',
    saysInBlock('project-files', /\b(read|serve|return|open)/i, /5 ?MB/),
    read('dashboard/server.js').includes('stat.size > 5 * 1024 * 1024'));

  guard('errors and compliance name what really happens',
    saysInBlock('error-handling', /Active Project: Unknown/),
    saysInBlock('error-handling', /NOT_CLAIMED/),
    claims([/\[(OVERSIZED|CONSTRAINT|DETAIL)\]/]).length === 0,
    claims([/appState|app\.js\b/]).length === 0);

  const server = read('dashboard/server.js') + read('dashboard/rules-api.js');
  guard('no server text asks to set a task in progress by hand, or to write specs before tasks',
    !/set (a task|one|it|the task) to `?in-progress/i.test(server),
    !/Write spec file\(s\)/i.test(server));

  guard('no server text tells the agent to confirm its own review, or to repeat a confirm that may have worked',
    !/Confirm done or continue/i.test(server),
    !/Nothing was kept/.test(server),
    /second confirm|do not call confirm again|Do not call confirm again/i.test(server),
    !/Remember to set to review/i.test(server));

  guard('after a lost or failed confirm the session is read first, so that no tasks are created twice',
    /If confirm answers with an error[^\n]*lost[^\n]*GET \/api\/specify\/sessions\//i.test(server),
    /"done"[^\n]*tasks exist/i.test(server),
    saysInBlock('specify-workflow', /confirm/i, /lost/i, /GET \/specify\/sessions\/:id/, /done/));
}

async function behaviour() {
  console.log('# 3. promises checked against a running dashboard');
  const project = 'rule-texts';
  const tasks = `/projects/${project}/tasks`;

  const copy = (from, to, keep) => {
    for (const name of fs.readdirSync(from).filter(keep)) fs.copyFileSync(path.join(from, name), path.join(to, name));
  };
  let dir = null; // the first run's files, kept for the two restarts
  try {
    const count = await withIsolatedDashboard(async ({ api, dbPath, workspace, projectsDir }) => {
      dir = path.dirname(dbPath);
      await api('POST', '/projects', { name: project });

      const hints = '/projects/rule-hints/tasks';
      await api('POST', '/projects', { name: 'rule-hints' });
      const hint = async () => (await api('GET', hints)).body.taskContext || '';
      const add = async title => (await api('POST', hints, { title, status: 'open' })).body.task.id;
      const [thrown, reviewed, foreign] = [await add('Thrown away'), await add('Reviewed'), await add('Foreign')];
      const trash = id => api('PUT', `${hints}/${id}`, { trashedAt: new Date().toISOString() });
      for (const id of [thrown, reviewed, foreign]) await api('POST', `${hints}/${id}/claim`, { agent: 'worker-one' });
      await trash(thrown);
      const running = await hint();
      ok(!running.includes(thrown) && /worker-one/.test(running) && /if it is yours/i.test(running) && /leave/i.test(running),
        'the task list hint skips the trash and leaves other agents\' tasks alone');
      for (const id of [reviewed, foreign]) await api('POST', `${hints}/${id}/complete`, { agent: 'worker-one' });
      await trash(foreign);
      const waiting = await hint();
      ok(waiting.includes(reviewed) && !waiting.includes(foreign), 'a trashed task does not count as in review');

      const parent = (await api('POST', tasks, { title: 'Parent', priority: 'high' })).body.task;
      const child = (await api('POST', tasks, { title: 'Child', parentId: parent.id, priority: 'low' })).body.task;
      ok(child.priority === 'high', 'a subtask created alone takes the priority of its parent');
      await api('PUT', `${tasks}/${parent.id}`, { trashedAt: new Date().toISOString() });
      const listed = (await api('GET', tasks)).body.tasks;
      ok(listed.some(t => t.id === parent.id && t.trashedAt) && listed.some(t => t.id === child.id && !t.trashedAt),
        'the list keeps trashed tasks, and trashing a parent leaves its subtasks');

      const session = (await api('POST', '/specify/sessions', { project, agentId: 'writer', origin: 'chat' })).body.session;
      const url = `/specify/sessions/${session.id}`;
      await api('POST', `${url}/answer`, { action: 'proposal', summary: 's', specContent: '# Spec', taskBreakdown: [{ title: 'Specified' }] });
      const id = (await api('POST', `${url}/confirm`, { approved: true })).body.createdTasks?.[0];
      const task = (await api('GET', `${tasks}/${id}`)).body.task;
      // The index sits under <workspace>/projects, which a standard install links
      // to the projects directory; accept either.
      const index = [workspace + '/projects', projectsDir].map(dir => path.join(dir, project, 'specs', '_index.json'))
        .filter(fs.existsSync).map(file => JSON.parse(fs.readFileSync(file, 'utf8')))[0] || {};
      ok(Boolean(task.specFile) && index[id] === task.specFile && task.links.length === 0,
        'specify persists on confirm and links the spec in specs/_index.json');

      return (await api('GET', tasks)).body.tasks.length;
    }, { prefix: 'flowboard-rule-texts-', keepTemp: true });

    await withIsolatedDashboard(async ({ api, dbPath }) => {
      const answer = await api('GET', tasks);
      const refused = await api('POST', tasks, { title: 'Beside the history' });
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const events = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
      db.close();
      ok([answer, refused].every(({ status, body }) => status === 503 && body.code === 'CACHE_DATABASE_LOST') && events > 0
        && says('hzl', /missing/i, /locked/i, /CACHE_DATABASE_LOST/),
      'without the cache database FlowBoard refuses every request, and the rules say so');
    }, { prepare: paths => copy(dir, paths.tempRoot, n => /^flowboard\.db/.test(n)) });

    await withIsolatedDashboard(async ({ api }) => {
      ok((await api('GET', tasks)).body.tasks?.length === count, 'with the old cache file everything is back');
    }, { prepare: paths => copy(dir, paths.tempRoot, n => /^flowboard(-cache)?\.db/.test(n)) });
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  endpointsExist();
  textsStayTrue();
  await behaviour();
})().catch(e => { ok(false, e.stack || e.message); }).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log(failures.map(f => `  - ${f}`).join('\n'));
  process.exit(fail ? 1 : 0);
});
