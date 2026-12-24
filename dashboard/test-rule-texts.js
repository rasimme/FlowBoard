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
const rule = name => read(`docs/project-mode/${name}`);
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
  const routes = [...read('dashboard/server.js').matchAll(/^app\.(get|post|put|delete)\('([^']+)'/gm)]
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

function textsStayTrue() {
  console.log('# 2. former wrong statements stay out, the new ways are named');
  const all = texts.map(read).join('\n');
  ok(!/appState|app\.js\b/.test(all), 'no rule text describes the removed frontend runtime');
  ok(!/returns? (the )?task to `ready`|\[release\] → open\n/i.test(all), 'release is not described as a fixed status');
  ok(!/reference their spec via `links`|write spec file\(s\) → create/i.test(all), 'specify: no spec link in links, no spec before its task');
  ok(!/rebuild projections from the event store|regenerable from the event store/i.test(all)
    && /Do not delete `flowboard-cache\.db\*`/.test(rule('hzl.md')), 'no rebuild is promised for the cache database');

  const bridge = rule('agent-bridge.md');
  ok(/`claim`, `workflows\/start` and the handoff deliver the same `assignment`/.test(bridge), 'claim, start and handoff deliver the assignment');
  ok(/summarized[^\n]*before you complete[^\n]*\n[^\n]*handoff\?format=json/.test(bridge), 'and it is re-read after a summary and before completion');
  ok(/PUT \/api\/projects\/\{project\}\/specs\/\{taskId\}\n\{[^}]*expectedVersion/.test(rule('project-files.md')), 'a spec is changed with its version');
  const source = read('dashboard/server.js');
  ok(/read up to 5 MB/.test(rule('project-files.md')) && source.includes('stat.size > 5 * 1024 * 1024'), 'the read limit is the one in the code');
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
      const projects = (await api('GET', '/projects')).body.projects;
      const answer = await api('GET', tasks);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const events = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
      db.close();
      ok(projects.length === 0 && answer.status === 404 && events > 0,
        'without the cache database the board is empty although the events are there');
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
