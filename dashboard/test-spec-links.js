'use strict';

// T-542-2 — the task <-> spec link survives re-parenting and project moves,
// deleting a task removes only a spec that is its own, and a failure in the
// middle loses neither file nor link.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Database = require('libsql');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let pass = 0;
const failures = [];

function ok(condition, message) {
  if (condition) {
    pass++;
    console.log(`  ok - ${message}`);
  } else {
    failures.push(message);
    console.log(`  not ok - ${message}`);
  }
}

const faultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-fault-'));
const faultFile = path.join(faultDir, 'armed');
const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

async function run({ api, projectsDir, workspace, cacheDbPath }) {
  // The API answers from a read model; a half-done database write only shows
  // in the database itself.
  const rows = (sql, ...params) => {
    const db = new Database(cacheDbPath, { readonly: true });
    try { return db.prepare(sql).all(...params); } finally { db.close(); }
  };
  const stored = project => rows('SELECT metadata, parent_id FROM tasks_current WHERE project = ?', project)
    .map(row => ({ ...JSON.parse(row.metadata).flowboard, parentUlid: row.parent_id }));
  // Spec files live in the projects dir; the link index is read by the service
  // from the workspace. The harness keeps the two apart on purpose.
  const file = (project, rel) => path.join(projectsDir, project, rel);
  const indexPath = project => path.join(workspace, 'projects', project, 'specs', '_index.json');
  const index = project => {
    try { return JSON.parse(fs.readFileSync(indexPath(project), 'utf8')); } catch { return {}; }
  };
  const read = (project, rel) => {
    try { return fs.readFileSync(file(project, rel), 'utf8'); } catch { return null; }
  };
  const exists = (project, rel) => fs.existsSync(file(project, rel));
  const specFiles = project => {
    try { return fs.readdirSync(file(project, 'specs')).filter(f => f.endsWith('.md')).sort(); } catch { return []; }
  };
  const write = (target, content) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };

  const projects = async (...names) => {
    for (const name of names) {
      const r = await api('POST', '/projects', { name });
      if (r.status >= 300) throw new Error(`create project ${name}: ${r.status}`);
    }
  };
  const create = async (project, body) => {
    const r = await api('POST', `/projects/${project}/tasks`, body);
    if (!r.body?.task) throw new Error(`create task in ${project}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.task;
  };
  const get = async (project, id) => (await api('GET', `/projects/${project}/tasks/${id}`)).body?.task;
  const link = (project, id, specFile) => api('PUT', `/projects/${project}/tasks/${id}`, { specFile });
  const reparent = (project, id, parentId) => api('POST', `/projects/${project}/tasks/${id}/parent`, { parentId });
  const move = (project, id, toProject) => api('POST', `/projects/${project}/tasks/${id}/move`, { toProject });
  const remove = (project, id) => api('DELETE', `/projects/${project}/tasks/${id}`);
  const comments = async (project, id) => JSON.stringify((await api('GET', `/projects/${project}/tasks/${id}/comments`)).body);

  // True when the task's spec is linked, present and still has its content.
  const carries = async (project, id, content) => {
    const task = await get(project, id);
    return Boolean(task?.specFile) && task.specExists === true && read(project, task.specFile) === content
      && index(project)[id] === task.specFile;
  };

  console.log('# (1) re-parent keeps the spec');
  await projects('re');
  const main = await create('re', { title: 'Main', spec: 'main spec' });           // T-001
  const solo = await create('re', { title: 'Solo', spec: 'solo spec' });           // T-002
  let r = await reparent('re', solo.id, main.id);
  const childId = r.body?.task?.id;
  ok(r.status === 200 && r.body.task.specFile === solo.specFile, 'task -> subtask: response still names the spec');
  ok(await carries('re', childId, 'solo spec'), 'task -> subtask: the spec follows the new id');
  ok(!(solo.id in index('re')), 'task -> subtask: no entry is left under the old id');
  ok(await carries('re', main.id, 'main spec'), 'the main task keeps its spec while it gains a subtask');

  const second = await create('re', { title: 'Second main', spec: 'second spec' });
  r = await reparent('re', childId, second.id);
  const otherChild = r.body?.task?.id;
  ok(await carries('re', otherChild, 'solo spec'), 'subtask -> other main task: the spec follows');
  ok(await carries('re', main.id, 'main spec') && await carries('re', second.id, 'second spec'),
    'both main tasks keep their specs');

  r = await reparent('re', second.id, main.id);
  ok(r.status >= 400 && r.status < 500 && await carries('re', second.id, 'second spec') && await carries('re', otherChild, 'solo spec'),
    'a main task with subtasks cannot become a subtask and nothing changes');

  r = await reparent('re', otherChild, null);
  const promoted = r.body?.task?.id;
  ok(await carries('re', promoted, 'solo spec'), 'subtask -> top level: the spec follows');
  ok(await carries('re', second.id, 'second spec'), 'the main task keeps its spec while it loses a subtask');

  // The freed id is reused: the newcomer gets neither the link nor the file.
  await projects('reuse');
  const first = await create('reuse', { title: 'Parent' });
  const freed = await create('reuse', { title: 'Same title', spec: 'original' });
  r = await reparent('reuse', freed.id, first.id);
  const kept = r.body?.task?.id;
  const newcomer = await create('reuse', { title: 'Same title' });
  ok(newcomer.id === freed.id && !(await get('reuse', newcomer.id)).specFile, 'a task reusing the freed id has no spec');
  r = await api('POST', `/projects/reuse/specs/${newcomer.id}`, {});
  ok(r.status === 200 && r.body.specFile !== freed.specFile && await carries('reuse', kept, 'original'),
    'scaffolding a spec for it does not overwrite the re-parented task\'s file');

  console.log('# (2) move takes link and file along');
  await projects('src', 'dst');
  await create('dst', { title: 'Epic', spec: 'foreign spec' });                     // dst T-001, same file name
  const epic = await create('src', { title: 'Epic', spec: 'epic spec' });           // src T-001
  const a = await create('src', { title: 'Child A', parentId: epic.id, spec: 'spec a' });
  await create('src', { title: 'Child B', parentId: epic.id });
  r = await move('src', epic.id, 'dst');
  const moved = r.body?.task?.id;
  ok(r.status === 200 && moved === 'T-002', `main task with subtasks moves (status ${r.status})`);
  ok(await carries('dst', moved, 'epic spec'), 'main task: link and file are in the target project');
  ok(await carries('dst', `${moved}-1`, 'spec a'), 'subtask: link and file are in the target project');
  ok(path.basename((await get('dst', moved)).specFile || '').startsWith(`${moved}-`), 'the moved file is named after the new id');
  ok(!(await get('dst', `${moved}-2`)).specFile, 'a subtask without spec gets none');
  ok(await carries('dst', 'T-001', 'foreign spec'), 'the target\'s own spec is untouched');
  ok(!exists('src', epic.specFile) && !exists('src', a.specFile), 'the files left the source project');
  ok(!(epic.id in index('src')) && !(a.id in index('src')), 'the source index has no leftovers');

  // Same target name as an unrelated file: never overwritten.
  await projects('col-src', 'col-dst');
  const colliding = await create('col-src', { title: 'Collide', spec: 'mine' });
  write(file('col-dst', colliding.specFile), 'somebody else');
  r = await move('col-src', colliding.id, 'col-dst');
  ok(read('col-dst', colliding.specFile) === 'somebody else', 'an existing target file is not overwritten');
  ok(await carries('col-dst', r.body?.task?.id, 'mine'), 'the moved spec gets a free name instead');

  // A spec another task still links is copied, not taken away.
  await projects('sh-src', 'sh-dst');
  const holder = await create('sh-src', { title: 'Holder', spec: 'shared' });
  const goer = await create('sh-src', { title: 'Goer' });
  await link('sh-src', goer.id, holder.specFile);
  r = await move('sh-src', goer.id, 'sh-dst');
  ok(await carries('sh-dst', r.body?.task?.id, 'shared'), 'shared spec: the moved task has it in the target');
  ok(await carries('sh-src', holder.id, 'shared'), 'shared spec: the task that stays keeps file and link');

  // A context document is copied; it stays where other readers expect it.
  await projects('cx-src', 'cx-dst');
  const themed = await create('cx-src', { title: 'Themed' });
  write(file('cx-src', 'context/theme.md'), 'theme');
  await link('cx-src', themed.id, 'context/theme.md');
  r = await move('cx-src', themed.id, 'cx-dst');
  ok(await carries('cx-dst', r.body?.task?.id, 'theme') && read('cx-src', 'context/theme.md') === 'theme',
    'a linked context document is copied and stays in the source');

  // Links that cannot be carried never pull in a foreign file.
  await projects('odd-src', 'odd-dst');
  const gone = await create('odd-src', { title: 'Gone', spec: 'soon gone' });
  fs.rmSync(file('odd-src', gone.specFile));
  write(file('odd-dst', gone.specFile), 'foreign');
  r = await move('odd-src', gone.id, 'odd-dst');
  let got = await get('odd-dst', r.body?.task?.id);
  ok(r.status === 200 && got?.specFile && got.specExists === false && read('odd-dst', gone.specFile) === 'foreign',
    'a link to a missing file stays a link and does not attach to a foreign file');

  const escaping = await create('odd-src', { title: 'Escaping' });
  write(path.join(workspace, 'secret.md'), 'secret');
  fs.mkdirSync(file('odd-src', 'specs'), { recursive: true });
  fs.symlinkSync(path.join(workspace, 'secret.md'), file('odd-src', 'specs/escape.md'));
  write(indexPath('odd-src'), JSON.stringify({ ...index('odd-src'), [escaping.id]: 'specs/escape.md' }));
  r = await move('odd-src', escaping.id, 'odd-dst');
  got = await get('odd-dst', r.body?.task?.id);
  ok(r.status === 200 && !got?.specFile && !specFiles('odd-dst').some(f => read('odd-dst', `specs/${f}`) === 'secret'),
    'a symlink out of the project is not followed by a move');
  ok((await comments('odd-dst', r.body?.task?.id)).includes('specs/escape.md') && index('odd-src')[escaping.id] === 'specs/escape.md',
    'the link that was not carried over stays on record');

  const outside = await create('odd-src', { title: 'Outside' });
  write(file('odd-src', 'PROJECT.md'), 'source project doc');
  write(indexPath('odd-src'), JSON.stringify({ ...index('odd-src'), [outside.id]: 'PROJECT.md' }));
  write(file('odd-dst', 'PROJECT.md'), 'target project doc');
  r = await move('odd-src', outside.id, 'odd-dst');
  got = await get('odd-dst', r.body?.task?.id);
  ok(r.status === 200 && !got?.specFile && read('odd-src', 'PROJECT.md') === 'source project doc'
    && read('odd-dst', 'PROJECT.md') === 'target project doc', 'a link outside specs/ and context/ moves no file');

  await projects('st-src', 'st-dst');
  const plain = await create('st-src', { title: 'Plain' });
  write(file('st-dst', 'specs/old.md'), 'old');
  write(indexPath('st-dst'), JSON.stringify({ 'T-001': 'specs/old.md' }));
  r = await move('st-src', plain.id, 'st-dst');
  ok(r.body?.task?.id === 'T-001' && !(await get('st-dst', 'T-001')).specFile,
    'a moved task without spec does not inherit a stale target link');

  console.log('# (3) delete removes only the task\'s own spec');
  await projects('del');
  const own = await create('del', { title: 'Own', spec: 'own' });
  await remove('del', own.id);
  ok(!exists('del', own.specFile) && !(own.id in index('del')), 'a spec of exactly this task is removed with it');

  const keeper = await create('del', { title: 'Keeper', spec: 'both' });
  const borrower = await create('del', { title: 'Borrower' });
  await link('del', borrower.id, keeper.specFile);
  await remove('del', borrower.id);
  ok(await carries('del', keeper.id, 'both'), 'deleting one of two linkers keeps the shared file');
  ok(!(borrower.id in index('del')), 'and removes only its link');

  const lender = await create('del', { title: 'Lender', spec: 'lent' });
  const stays = await create('del', { title: 'Stays' });
  await link('del', stays.id, lender.specFile);
  await remove('del', lender.id);
  ok(await carries('del', stays.id, 'lent'), 'deleting the original author keeps a file another task links');

  const reader = await create('del', { title: 'Reader' });
  write(file('del', 'context/design.md'), 'design');
  await link('del', reader.id, 'context/design.md');
  await remove('del', reader.id);
  ok(read('del', 'context/design.md') === 'design' && !(reader.id in index('del')),
    'a linked context document survives, only the link goes');

  const family = await create('del', { title: 'Family', spec: 'family' });
  const sharing = await create('del', { title: 'Sharing', parentId: family.id });
  const single = await create('del', { title: 'Single', parentId: family.id, spec: 'single' });
  await link('del', sharing.id, family.specFile);
  r = await api('DELETE', `/projects/del/tasks/${family.id}?mode=all`, { confirmation: 'delete-task-cascade' });
  ok(r.status === 200 && read('del', family.specFile) === 'family' && !exists('del', single.specFile),
    'cascade: a file shared between tasks stays, a single-owner spec goes');
  ok([family.id, sharing.id, single.id].every(id => !(id in index('del'))), 'cascade: all their links are gone');

  await projects('trash');
  const binned = await create('trash', { title: 'Binned', spec: 'binned' });
  await api('PUT', `/projects/trash/tasks/${binned.id}`, { trashedAt: new Date().toISOString() });
  ok(index('trash')[binned.id] === binned.specFile, 'a trashed task keeps its link (it can be restored)');
  r = await api('DELETE', '/projects/trash/tasks/trash', { confirmation: 'empty-trash' });
  ok(r.status === 200 && read('trash', binned.specFile) === 'binned' && !(binned.id in index('trash')),
    'emptying the trash removes the link and leaves the file');

  // A leftover entry (an older version left them behind) must not attach to a
  // new task, or deleting that task would remove a file that was never its own.
  await projects('left');
  write(file('left', 'specs/earlier.md'), 'earlier');
  write(indexPath('left'), JSON.stringify({ 'T-001': 'specs/earlier.md' }));
  const fresh = await create('left', { title: 'Fresh' });
  r = await api('PUT', `/projects/left/tasks/${fresh.id}`, { priority: 'low' });
  ok(fresh.id === 'T-001' && !r.body.task.specFile, 'a new task does not inherit a leftover link');
  await remove('left', fresh.id);
  ok(read('left', 'specs/earlier.md') === 'earlier', 'and deleting it leaves the earlier file alone');

  console.log('# (4) a failure in the middle loses neither file nor link');
  const untouched = async (from, tasks, to) => {
    let fine = true;
    for (const [task, content] of tasks) fine = fine && await carries(from, task.id, content);
    const there = (await api('GET', `/projects/${to}/tasks`)).body.tasks;
    return fine && there.length === 0;
  };
  const family2 = async name => {
    await projects(`${name}-src`, `${name}-dst`);
    const parent = await create(`${name}-src`, { title: 'P', spec: 'p' });
    const child = await create(`${name}-src`, { title: 'C', parentId: parent.id, spec: 'c' });
    return { parent, child, pair: [[parent, 'p'], [child, 'c']] };
  };

  let f = await family2('nodir');
  fs.rmSync(file('nodir-dst', 'specs'), { recursive: true, force: true });
  write(file('nodir-dst', 'specs'), 'a file where the directory belongs');
  r = await move('nodir-src', f.parent.id, 'nodir-dst');
  ok(r.status >= 400 && await untouched('nodir-src', f.pair, 'nodir-dst'), `target cannot take files: move refused (status ${r.status})`);

  f = await family2('half');
  fs.chmodSync(file('half-src', f.child.specFile), 0o000);
  r = await move('half-src', f.parent.id, 'half-dst');
  fs.chmodSync(file('half-src', f.child.specFile), 0o644);
  ok(r.status === 409 && r.body?.code === 'SPEC_TRANSFER_FAILED', `second copy fails: move refused (status ${r.status})`);
  ok(await untouched('half-src', f.pair, 'half-dst') && specFiles('half-dst').length === 0,
    'second copy fails: source complete, the first copy is removed again');

  f = await family2('noidx');
  fs.mkdirSync(path.dirname(indexPath('noidx-dst')), { recursive: true });
  fs.chmodSync(path.dirname(indexPath('noidx-dst')), 0o555);
  r = await move('noidx-src', f.parent.id, 'noidx-dst');
  fs.chmodSync(path.dirname(indexPath('noidx-dst')), 0o755);
  ok(r.status >= 400 && await untouched('noidx-src', f.pair, 'noidx-dst') && specFiles('noidx-dst').length === 0,
    `target index cannot be written: nothing moves (status ${r.status})`);

  f = await family2('bad');
  write(indexPath('bad-dst'), '{ not json');
  r = await move('bad-src', f.parent.id, 'bad-dst');
  ok(r.status === 409 && fs.readFileSync(indexPath('bad-dst'), 'utf8') === '{ not json'
    && await untouched('bad-src', f.pair, 'bad-dst'), 'unreadable target index: refused, not replaced');

  f = await family2('late');
  fs.chmodSync(path.dirname(indexPath('late-src')), 0o555);
  r = await move('late-src', f.parent.id, 'late-dst');
  fs.chmodSync(path.dirname(indexPath('late-src')), 0o755);
  ok(r.status === 200 && await carries('late-dst', r.body.task.id, 'p') && await carries('late-dst', `${r.body.task.id}-1`, 'c'),
    'source index cannot be written after the move: link and file are in the target');
  ok(read('late-src', f.parent.specFile) === 'p' && read('late-src', f.child.specFile) === 'c',
    'and the originals are kept');

  f = await family2('db');
  fs.writeFileSync(faultFile, 'moveWithSubtasks');
  r = await move('db-src', f.parent.id, 'db-dst');
  ok(r.status >= 400 && !fs.existsSync(faultFile), `database fails mid-move: the move reports it (status ${r.status})`);
  ok(await untouched('db-src', f.pair, 'db-dst') && specFiles('db-dst').length === 0 && !Object.keys(index('db-dst')).length
    && stored('db-dst').length === 0 && stored('db-src').map(t => t.id).sort().join() === `${f.parent.id},${f.child.id}`,
    'database fails mid-move: tasks, links and files are back where they were');

  await projects('rp');
  const target = await create('rp', { title: 'Target' });
  const subject = await create('rp', { title: 'Subject', spec: 'subject' });
  fs.chmodSync(path.dirname(indexPath('rp')), 0o555);
  r = await reparent('rp', subject.id, target.id);
  fs.chmodSync(path.dirname(indexPath('rp')), 0o755);
  ok(r.status >= 400 && await carries('rp', subject.id, 'subject'), `index cannot be written: re-parent refused (status ${r.status})`);
  fs.writeFileSync(faultFile, 'setParent');
  r = await reparent('rp', subject.id, target.id);
  const after = await get('rp', subject.id);
  ok(r.status >= 400 && after?.parentId === null && await carries('rp', subject.id, 'subject')
    && Object.keys(index('rp')).length === 1 && stored('rp').every(t => !t.parentUlid && !t.parentId),
    'database fails mid-re-parent: task and link are unchanged');

  await projects('rm');
  const stuck = await create('rm', { title: 'Stuck', spec: 'stuck' });
  fs.chmodSync(file('rm', 'specs'), 0o555);
  r = await remove('rm', stuck.id);
  fs.chmodSync(file('rm', 'specs'), 0o755);
  ok(r.status === 200 && read('rm', stuck.specFile) === 'stuck' && index('rm')[stuck.id] === stuck.specFile,
    'a spec that cannot be removed keeps its link');
}

(async () => {
  console.log('# Spec links: re-parent, move, delete (T-542-2)');
  try {
    await withIsolatedDashboard(run, {
      prefix: 'flowboard-spec-links-',
      env: { NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile },
    });
  } catch (err) {
    failures.push(err.stack || err.message);
    console.log(`  not ok - ${err.stack || err.message}`);
  } finally {
    fs.rmSync(faultDir, { recursive: true, force: true });
  }
  if (failures.length === 0) {
    console.log(`\n✅ All ${pass} checks passed`);
  } else {
    console.log(`\n❌ ${failures.length} failed, ${pass} passed`);
    failures.forEach(f => console.log(`  - ${f}`));
  }
  process.exit(failures.length ? 1 : 0);
})();
