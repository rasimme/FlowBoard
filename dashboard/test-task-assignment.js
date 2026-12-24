'use strict';

/**
 * T-542-1: claim, workflows/start and the handoff package deliver the same full
 * assignment (title, description, spec; for a subtask the parent's too), every
 * shortened text names an address that returns the whole of it, the handoff
 * releases only the caller's own session, other selectable tasks stay brief at
 * start, and no machine-specific path is left in the code.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isDeepStrictEqual } = require('util');

const ROOT = __dirname;
const REPO = path.join(ROOT, '..');
const PORT = 18881;
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0, fail = 0;
const failures = [];
function ok(c, m) { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; failures.push(m); console.log(`  not ok - ${m}`); } }

async function api(method, urlPath, body) {
  const res = await fetch(new URL(urlPath, BASE), {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json, text };
}

async function waitForServer(child) {
  const t = Date.now();
  while (Date.now() - t < 10000) {
    if (child.exitCode !== null) throw new Error(`dashboard exited early with ${child.exitCode}`);
    try { if ((await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(300) })).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('dashboard did not become ready');
}

const tasksUrl = project => `/api/projects/${project}/tasks`;

async function newProject(name) {
  const r = await api('POST', '/api/projects', { name });
  if (r.status >= 300) throw new Error(`project ${name}: ${r.text}`);
}

async function newTask(project, fields, spec) {
  const r = await api('POST', tasksUrl(project), { status: 'open', ...fields });
  if (!r.body?.task) throw new Error(`task create failed: ${r.text}`);
  if (spec !== undefined) {
    const s = await api('POST', `/api/projects/${project}/specs/${r.body.task.id}`, { content: spec });
    if (s.status !== 200) throw new Error(`spec create failed: ${s.text}`);
  }
  return r.body.task;
}

const claim = (project, id, agent) => api('POST', `${tasksUrl(project)}/${id}/claim`, { agent });
const start = (project, agent) => api('POST', '/api/workflows/start', { agent, project });
const handoffJson = (project, id) => api('GET', `${tasksUrl(project)}/${id}/handoff?format=json`);
const handoffText = async (project, id, agent) =>
  (await api('GET', `${tasksUrl(project)}/${id}/handoff${agent ? `?agentId=${agent}` : ''}`)).text;

async function sameAssignmentOnEveryPath() {
  console.log('# 1. one assignment on claim, start and handoff');
  const project = 'assignment';
  await newProject(project);
  const parent = await newTask(project, { title: 'PARENT-TITLE', description: 'PARENT-DESCRIPTION' }, '# Parent\n\n## Done When\nPARENT-SPEC\n');
  const sub = await newTask(project, { title: 'SUB-TITLE', description: 'SUB-DESCRIPTION', parentId: parent.id }, '# Sub\n\nSUB-SPEC\n');

  const claimed = (await claim(project, sub.id, 'worker-one')).body;
  const a = claimed?.assignment;
  ok(a?.id === sub.id && a.title === 'SUB-TITLE' && a.description === 'SUB-DESCRIPTION' && a.spec?.content === '# Sub\n\nSUB-SPEC\n',
    'claim delivers title, description and spec');
  ok(a?.parent?.id === parent.id && a.parent.title === 'PARENT-TITLE' && a.parent.description === 'PARENT-DESCRIPTION'
    && a.parent.spec?.content.includes('PARENT-SPEC'), 'claim delivers the parent task of a subtask, marked as parent');
  ok(claimed?.task?.id === sub.id, 'claim keeps the existing task field');

  const resumed = (await start(project, 'worker-one')).body;
  ok(resumed?.mode === 'resume' && resumed.resumed?.id === sub.id && isDeepStrictEqual(resumed.assignment, a),
    'workflows/start (resume) delivers the identical assignment');

  const json = (await handoffJson(project, sub.id)).body;
  ok(isDeepStrictEqual(json?.assignment, a), 'handoff format=json delivers the identical assignment');
  ok(json?.spec === '# Sub\n\nSUB-SPEC\n' && json.taskId === sub.id, 'handoff format=json keeps its existing fields');

  const md = await handoffText(project, sub.id);
  ok(['SUB-TITLE', 'SUB-DESCRIPTION', 'SUB-SPEC'].every(s => md.includes(s)), 'handoff package delivers title, description and spec');
  const block = md.slice(md.indexOf(`<<<PARENT_TASK ${parent.id}`), md.indexOf(`<<<END_PARENT_TASK ${parent.id}`));
  ok(md.includes('## Parent Task') && ['PARENT-TITLE', 'PARENT-DESCRIPTION', 'PARENT-SPEC'].every(s => block.includes(s)),
    'handoff package delivers the parent task inside its own marked block');
  ok(!block.includes('SUB-SPEC') && !md.includes('PROJECT.md not found'),
    'the parent block holds only the parent; project files are read from the configured projects dir');

  const parent2 = await newTask(project, { title: 'PARENT2-TITLE', description: 'PARENT2-DESCRIPTION' });
  const sub2 = await newTask(project, { title: 'SUB2-TITLE', priority: 'critical', parentId: parent2.id });
  const next = (await start(project, 'worker-two')).body;
  ok(next?.mode === 'claim_next' && next.claimed?.id === sub2.id && next.assignment?.parent?.description === 'PARENT2-DESCRIPTION',
    'workflows/start (claim_next) delivers the parent task too');
  ok(next?.assignment?.description === '' && next.assignment.spec === null && next.assignment.parent?.spec === null,
    'a missing description or spec blocks nothing');

  const plain = await newTask(project, { title: 'PLAIN' });
  const p = (await claim(project, plain.id, 'worker-three')).body?.assignment;
  ok(p?.id === plain.id && p.parent === null && p.spec === null, 'a top-level task has no parent in its assignment');

  const gone = await newTask(project, { title: 'GONE' }, 'soon deleted');
  const specFile = (await api('GET', `${tasksUrl(project)}/${gone.id}`)).body.task.specFile;
  await api('DELETE', `/api/projects/${project}/files/${specFile}`);
  const g = (await claim(project, gone.id, 'worker-four')).body;
  ok(g?.ok === true && (g.assignment?.spec === null || g.assignment?.spec?.missing === true),
    'an unreadable spec does not block the claim');
}

async function freshAssignmentAnyTime(projectsDir) {
  console.log('# 1b. the assignment can be re-read, in its current version');
  const project = 'reread';
  await newProject(project);
  const parent = await newTask(project, { title: 'Goal', description: 'goal v1' }, 'goal spec v1');
  const sub = await newTask(project, { title: 'Part', description: 'part v1', parentId: parent.id }, 'part spec v1');
  await claim(project, sub.id, 'worker-one');

  // Texts change while the agent works.
  for (const [task, name] of [[parent, 'goal'], [sub, 'part']]) {
    await api('PUT', `${tasksUrl(project)}/${task.id}`, { description: `${name} v2` });
    const { specFile } = (await api('GET', `${tasksUrl(project)}/${task.id}`)).body.task;
    fs.writeFileSync(path.join(projectsDir, project, specFile), `${name} spec v2`);
  }
  const current = a => a?.description === 'part v2' && a.spec?.content === 'part spec v2'
    && a.parent?.description === 'goal v2' && a.parent.spec?.content === 'goal spec v2';

  ok(current((await claim(project, sub.id, 'worker-one')).body?.assignment), 'claiming the held task again delivers the current version');
  ok(current((await start(project, 'worker-one')).body?.assignment), 'starting again delivers the current version');

  const md = await handoffText(project, sub.id);
  const reread = /Re-read[\s\S]*?`GET (\S+handoff\?format=json)`/.exec(md)?.[1];
  ok(!!reread && current((await api('GET', reread)).body?.assignment), 'the handoff package names a working way to re-read it');
  await api('POST', `${tasksUrl(project)}/${sub.id}/complete`, { agent: 'worker-one' });
  ok(!!reread && current((await api('GET', reread)).body?.assignment), 'that way still works after the task went to review');
}

// The address named at the point of truncation, fetched as a caller would.
async function fetchedContent(url) {
  if (!url) return null;
  return (await api('GET', url)).body?.content ?? null;
}
const namedUrl = text => /Full text: GET (\S+)/.exec(text || '')?.[1] || null;

async function truncationNamesAWorkingAddress() {
  console.log('# 2. every shortened text names a working address');
  const project = 'truncation';
  await newProject(project);
  const ownSpec = `# Own\n${'o'.repeat(12000)}\nOWN-TAIL\n`;
  const parentSpec = `# Parent\n${'p'.repeat(15000)}\nPARENT-TAIL\n`;
  const parent = await newTask(project, { title: 'Long parent' }, parentSpec);
  const sub = await newTask(project, { title: 'Long sub', parentId: parent.id }, ownSpec);

  const paths = {
    claim: (await claim(project, sub.id, 'worker-one')).body?.assignment,
    start: (await start(project, 'worker-one')).body?.assignment,
    'handoff json': (await handoffJson(project, sub.id)).body?.assignment,
  };
  for (const [name, a] of Object.entries(paths)) {
    ok(a?.spec?.truncated === true && !a.spec.content.includes('OWN-TAIL') && await fetchedContent(namedUrl(a.spec.content)) === ownSpec,
      `${name}: the truncation note of the spec leads to the whole spec`);
    ok(a?.parent?.spec?.truncated === true && await fetchedContent(namedUrl(a.parent.spec.content)) === parentSpec,
      `${name}: the truncation note of the parent spec leads to the whole spec`);
  }

  const md = await handoffText(project, sub.id);
  const urls = [...md.matchAll(/Full text: GET (\S+)/g)].map(m => m[1]);
  ok(urls.length === 2 && await fetchedContent(urls[0]) === ownSpec && await fetchedContent(urls[1]) === parentSpec,
    'handoff package: both truncation notes lead to the whole spec');

  const source = await newTask(project, { title: 'Handed on' });
  await claim(project, source.id, 'worker-two');
  const message = `carried ${'c'.repeat(200)} CARRY-TAIL`;
  await api('POST', `${tasksUrl(project)}/${source.id}/checkpoint`, { agent: 'worker-two', message });
  const handed = await api('POST', '/api/workflows/handoff', { project, fromTaskId: source.id, title: 'Follow on', carryMaxChars: 60 });
  const followOn = handed.body?.followOnTask?.id;
  const comment = (await api('GET', `${tasksUrl(project)}/${followOn}/comments`)).body?.comments?.[0]?.message || '';
  const where = /Full text: GET (\/[^\s\]]+)/.exec(comment)?.[1];
  const full = where ? (await api('GET', where)).body?.checkpoints : null;
  ok(!comment.includes('CARRY-TAIL') && !!full?.some(c => c.message === message),
    'carried checkpoints (workflows/handoff) say they are truncated and where the whole text is');
}

// Runs the ```json request blocks of a handoff package exactly as written.
function requestBlocks(markdown) {
  return [...markdown.matchAll(/```json\n(PUT|POST) (\S+)\n([\s\S]*?)\n```/g)]
    .map(([, method, url, body]) => ({ method, url, body }));
}

async function handoffReleasesOnlyItsOwnSession() {
  console.log('# 3. the handoff releases only the own session');
  await newProject('release-work');
  await newProject('release-other');
  const task = await newTask('release-work', { title: 'Delegated' });
  const agent = 'releaser';
  const main = `agent:${agent}:main`;
  const second = `agent:${agent}:chat`;
  const own = `agent:${agent}:sub`;
  await api('PUT', '/api/status', { agentId: agent, project: 'release-other' });
  await api('PUT', '/api/status', { agentId: agent, project: 'release-other', sessionKey: second });
  const status = async key => (await api('GET', `/api/status?agentId=${agent}&sessionKey=${key}`)).body;

  const blocks = requestBlocks(await handoffText('release-work', task.id, agent));
  const release = blocks.find(b => b.url.endsWith('/api/status') && b.body.includes('"project": null'));
  ok(!!release && release.body.includes('"sessionKey"'), 'the release request names a session');

  let boundWhileWorking = null;
  for (const b of blocks) {
    const body = JSON.parse(b.body.replaceAll('<YOUR_SESSION_KEY>', own));
    const r = await api(b.method, b.url, body);
    if (r.status !== 200) ok(false, `handoff request ${b.method} ${b.url} -> ${r.status} ${r.text}`);
    if (b.url.endsWith('/claim')) boundWhileWorking = await status(own);
  }
  ok(boundWhileWorking?.activeProject === 'release-work' && boundWhileWorking.binding === 'session',
    'while working, the own session holds the project');
  const afterMain = await status(main);
  ok(afterMain.activeProject === 'release-other' && afterMain.binding === 'agent',
    'following the package leaves the agent-wide project of other sessions alone');
  const afterSecond = await status(second);
  ok(afterSecond.activeProject === 'release-other' && afterSecond.binding === 'session',
    'another session binding survives');
  ok((await status(own)).binding !== 'session', 'the own session is released');

  const md = await handoffText('release-work', task.id, agent);
  ok(/no session key[^\n]*skip/i.test(md), 'a caller without a session key is told to skip the release');
}

async function otherTasksStayBrief() {
  console.log('# 4. other selectable tasks are brief at start');
  const project = 'alternates';
  await newProject(project);
  const tasks = [];
  for (const n of [1, 2, 3]) {
    tasks.push(await newTask(project, { title: `Task ${n}`, description: `LONG-DESCRIPTION-${n}`, priority: 'medium' }, `SPEC-${n}`));
  }
  const brief = list => list.every(t => isDeepStrictEqual(Object.keys(t).sort(), ['id', 'priority', 'status', 'title']));

  const next = (await start(project, 'picker')).body;
  ok(next?.mode === 'claim_next' && next.alternates.length === 2 && brief(next.alternates),
    'claim_next lists the other tasks with id, title, status and priority only');
  ok(next?.claimed?.description?.startsWith('LONG-DESCRIPTION') && next.assignment?.spec?.content.startsWith('SPEC-'),
    'the claimed task itself stays complete');

  const other = tasks.find(t => t.id !== next.claimed.id);
  await claim(project, other.id, 'picker');
  const resumed = (await start(project, 'picker')).body;
  ok(resumed?.mode === 'resume' && resumed.alternates.length === 1 && brief(resumed.alternates),
    'resume lists the other held tasks briefly');
}

// Placeholder user names that documentation and fixtures may use in a home path.
const PLACEHOLDER_USERS = new Set(['youruser', '<USER>', 'example', 'op', 'test', 'file', 'private']);
const CODE_DIRS = ['dashboard', 'hooks', 'openclaw', 'scripts', 'templates', 'snippets'];
const SKIP_DIRS = /^(node_modules|dist|projects|test-workspace.*|\..*)$/;
const CODE_FILE = /\.(c?js|mjs|jsx|ts|tsx|sh|json|ya?ml|example|service|plist)$/;

function codeFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.test(entry.name) ? [] : codeFiles(full);
    return entry.isFile() && CODE_FILE.test(entry.name) && entry.name !== 'package-lock.json' ? [full] : [];
  });
}

async function noMachinePath(projectsDir) {
  console.log('# 5. no machine-specific path');
  const hits = [];
  for (const file of CODE_DIRS.flatMap(d => codeFiles(path.join(REPO, d)))) {
    for (const [, user] of fs.readFileSync(file, 'utf8').matchAll(/(?:\/Users|\/home)\/([A-Za-z<][\w.<>-]*)/g)) {
      if (!PLACEHOLDER_USERS.has(user)) hits.push(path.relative(REPO, file));
    }
  }
  ok(hits.length === 0, `no home directory of a specific machine in the code (${[...new Set(hits)].join(', ') || 'none'})`);

  // The server under test runs without HOME, the case the old fallback covered.
  const project = 'home-dir';
  await newProject(project);
  fs.writeFileSync(path.join(projectsDir, project, 'PROJECT.md'), '# Home\n\n## Git Repositories\n- Repo: ~/some-repo\n');
  const task = await newTask(project, { title: 'Where is the repo' });
  const repo = (await handoffJson(project, task.id)).body?.repo;
  ok(repo === path.join(os.homedir(), 'some-repo'), `"~" expands to this user's home directory without HOME (${repo})`);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-assignment-'));
  // Workspace and projects dir are deliberately separate, as on installs that
  // set FLOWBOARD_PROJECTS_DIR.
  const projectsDir = path.join(tmp, 'projects');
  fs.mkdirSync(path.join(tmp, 'workspace/projects'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  const env = {
    ...process.env, FLOWBOARD_PORT: String(PORT), FLOWBOARD_HOST: '127.0.0.1',
    OPENCLAW_WORKSPACE: path.join(tmp, 'workspace'), FLOWBOARD_PROJECTS_DIR: projectsDir,
    HZL_DB_PATH: path.join(tmp, 'fb.db'), NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_TOKENS: '',
  };
  delete env.HOME;
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  try {
    await waitForServer(child);
    const sections = [
      sameAssignmentOnEveryPath, () => freshAssignmentAnyTime(projectsDir), truncationNamesAWorkingAddress,
      handoffReleasesOnlyItsOwnSession, otherTasksStayBrief, () => noMachinePath(projectsDir),
    ];
    for (const section of sections) {
      try { await section(); } catch (e) { ok(false, `${section.name || 'section'} threw: ${e.message}`); }
    }
  } catch (e) {
    ok(false, `${e.message}\n${log.slice(-2000)}`);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log(failures.map(f => `  - ${f}`).join('\n')); process.exit(1); }
}

main();
