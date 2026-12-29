'use strict';

/**
 * T-541 (B8): a link in a project that leads out of it is neither read nor written through:
 * SESSIONS.md, canvas.json, overview.json, linked specs of a bundle, PROJECT.md in the hints
 * of the snippets doctor. Links that people use go on working: inside the project, and the
 * directory of a project or of all projects.
 *
 * Run: node test-project-links.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');
const { collectBootstrapDocAdvisories } = require('./snippets-doctor.js');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); } catch (error) { failures.push(name); console.log(`  not ok - ${name}\n     ${error.stack}`); }
}

const PRIVATE = 'private text from elsewhere';
const CANVAS = JSON.stringify({ notes: [{ id: 'N-001', text: PRIVATE, x: 0, y: 0 }], connections: [] });
const OVERVIEW = JSON.stringify({ version: 1, layout: 'grid', widgets: [{ id: 'w1', type: 'task-stats', title: PRIVATE, grid: { x: 0, y: 0, w: 7, h: 2 } }] });

async function walk({ api, base, projectsDir, tempRoot, readLogs }, how) {
  const outside = fs.mkdtempSync(path.join(tempRoot, 'outside-'));
  const project = async (name) => {
    assert.equal((await api('POST', '/projects', { name })).status, 201);
    return path.join(projectsDir, name);
  };
  const link = (target, file) => { fs.rmSync(file, { recursive: true, force: true }); fs.symlinkSync(target, file); };
  /** `file` of a new project is a link to a file outside with this content, or to nothing. */
  const linkedOut = async (name, file, content) => {
    const dir = await project(name);
    const target = path.join(outside, `${name}-${path.basename(file)}`);
    if (content !== undefined) fs.writeFileSync(target, content);
    link(target, path.join(dir, file));
    return { target, unchanged: () => assert.equal(fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined, content) };
  };
  const refused = ({ status, body }) => {
    assert.deepEqual([status, body.code], [403, 'LINK_LEAVES_PROJECT'], JSON.stringify(body));
    assert.ok(!JSON.stringify(body).includes(PRIVATE) && !JSON.stringify(body).includes(outside), JSON.stringify(body));
  };

  console.log(`# ${how}: links out of the project`);
  for (const [what, content] of [['a file', `# Notes\n${PRIVATE}\n`], ['nothing', undefined]]) {
    const n = content === undefined ? 'none' : 'some';
    await check(`SESSIONS.md, a link to ${what}: 403, and it is not written`, async () => {
      const { unchanged } = await linkedOut(`sessions-${n}`, 'SESSIONS.md', content);
      refused(await api('POST', `/projects/sessions-${n}/sessions`, { agent: 'worker', summary: 'x' }));
      unchanged();
    });
    await check(`overview.json, a link to ${what}: the default is shown, and nothing is written`, async () => {
      const { unchanged } = await linkedOut(`overview-${n}`, 'overview.json', content && OVERVIEW);
      const { body } = await api('GET', `/projects/overview-${n}/overview`);
      assert.equal(body.overview.source, 'default');
      assert.match(body.overview.invalid.join(), /leads out of the project/);
      assert.ok(!JSON.stringify(body).includes(PRIVATE));
      refused(await api('PUT', `/projects/overview-${n}/overview`, JSON.parse(OVERVIEW)));
      assert.equal((await api('POST', `/projects/overview-${n}/overview/ops`, { ops: [{ op: 'add', type: 'task-stats' }] })).status, 409);
      unchanged();
    });
  }
  await check('PROJECT.md: /bootstrap says so in its place, and the project still counts as ready', async () => {
    await linkedOut('knowledge-out', 'PROJECT.md', `# Out\n${PRIVATE}\n`);
    const response = await fetch(`${base}/api/projects/knowledge-out/bootstrap`);
    const text = await response.text();
    assert.equal(response.status, 200, text.slice(0, 200));
    assert.match(text, /PROJECT\.md is a link that leads out of the project/);
    assert.ok(!text.includes(PRIVATE) && !text.includes(outside));
  });
  await check('canvas.json: its notes are not shown, not imported and not written', async () => {
    const { unchanged } = await linkedOut('canvas-out', 'canvas.json', CANVAS);
    unmigrate('canvas-out');
    assert.deepEqual((await api('GET', '/projects/canvas-out/canvas')).body.notes, []);
    refused(await api('POST', '/projects/canvas-out/canvas/notes', { text: 'mine' }));
    const { body } = await api('POST', '/migrations/canvas/run', { projects: ['canvas-out'] });
    const [result] = body.results;
    assert.deepEqual([result.ok, /leads out of the project/.test(result.error)], [false, true], JSON.stringify(body));
    unchanged();
  });
  await check('a bundle has no spec from a specs/ that leads out of the project', async () => {
    const dir = await project('specs-out');
    const { body: { task } } = await api('POST', '/projects/specs-out/tasks', { title: 'With spec', spec: `# Spec\n${PRIVATE}\n` });
    assert.ok(task.specFile.startsWith('specs/'), task.specFile);
    fs.renameSync(path.join(dir, 'specs'), path.join(outside, 'specs'));
    link(path.join(outside, 'specs'), path.join(dir, 'specs'));
    const { status, body } = await api('GET', '/projects/specs-out/export');
    assert.equal(status, 500, JSON.stringify(body).slice(0, 300));
    assert.deepEqual([body.code, body.diagnostics[0].taskId], ['SPEC_SYMLINK_UNSUPPORTED', task.id]);
    assert.ok(!JSON.stringify(body).includes(PRIVATE));
  });
  await check('the hints of the snippets doctor quote no PROJECT.md from elsewhere', async () => {
    const line = '- [ ] T-001 in progress, claimed by worker';
    const home = fs.mkdtempSync(path.join(tempRoot, 'home-'));
    for (const name of ['own', 'out']) fs.mkdirSync(path.join(home, 'projects', name), { recursive: true });
    fs.writeFileSync(path.join(home, 'projects', 'own', 'notes.md'), `# Own\n## Current Status\n${line}\n`);
    fs.symlinkSync('notes.md', path.join(home, 'projects', 'own', 'PROJECT.md'));
    fs.writeFileSync(path.join(outside, 'PROJECT.md'), `# Out\n## Current Status\n${line}\n`);
    fs.symlinkSync(path.join(outside, 'PROJECT.md'), path.join(home, 'projects', 'out', 'PROJECT.md'));
    assert.deepEqual([...new Set(collectBootstrapDocAdvisories(home).map(({ project: name }) => name))], ['own']);
  });

  console.log(`# ${how}: links that go on working`);
  await check('inside the project', async () => {
    const dir = await project('inside');
    fs.mkdirSync(path.join(dir, 'context'), { recursive: true });
    for (const [file, content] of [['SESSIONS.md', '# Log\n'], ['overview.json', OVERVIEW], ['canvas.json', CANVAS]]) {
      fs.writeFileSync(path.join(dir, 'context', file), content);
      link(path.join('context', file), path.join(dir, file));
    }
    unmigrate('inside');
    assert.equal((await api('POST', '/projects/inside/sessions', { agent: 'worker', summary: 'was here' })).status, 200);
    assert.match(fs.readFileSync(path.join(dir, 'context', 'SESSIONS.md'), 'utf8'), /was here/);
    assert.equal((await api('GET', '/projects/inside/overview')).body.overview.source, 'file');
    assert.equal((await api('PUT', '/projects/inside/overview', { preset: 'classic' })).status < 500, true);
    assert.equal((await api('POST', '/projects/inside/canvas/notes', { text: 'mine' })).status < 300, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'context', 'canvas.json'), 'utf8')).notes.length, 2);
  });
  await check('the directory of the project itself', async () => {
    const dir = await project('moved');
    const real = path.join(outside, 'moved');
    fs.renameSync(dir, real);
    fs.symlinkSync(real, dir);
    assert.equal((await api('POST', '/projects/moved/sessions', { agent: 'worker', summary: 'was here' })).status, 200);
    assert.match(fs.readFileSync(path.join(real, 'SESSIONS.md'), 'utf8'), /was here/);
    assert.equal((await api('PUT', '/projects/moved/overview', JSON.parse(OVERVIEW))).status, 200);
    assert.equal((await api('GET', '/projects/moved/overview')).body.overview.source, 'file');
    await api('POST', '/projects/moved/tasks', { title: 'With spec', spec: '# Spec\n' });
    assert.equal((await api('GET', '/projects/moved/export')).body.specs?.length, 1);
  });
  assert.ok(!readLogs().includes(PRIVATE), 'nothing of it is in the log');
}

// New projects have their canvas in the database; the ones from before 5.0 had a file.
let unmigrate = null;

async function run(how, options) {
  await withIsolatedDashboard(async (server) => {
    const Database = require('libsql');
    unmigrate = (name) => {
      const db = new Database(server.dbPath);
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare('UPDATE canvas_meta SET migrated_at = NULL WHERE project = ?').run(name);
      db.close();
    };
    await walk(server, how);
  }, { prefix: 'flowboard-links-', ...options });
}

const linkedRoot = {};
run('its own projects directory', {})
  .then(() => run('<workspace>/projects is a link to it', {
    prepare: ({ workspace, projectsDir }) => {
      fs.rmdirSync(path.join(workspace, 'projects'));
      fs.symlinkSync(projectsDir, path.join(workspace, 'projects'));
      linkedRoot.FLOWBOARD_PROJECTS_DIR = path.join(workspace, 'projects');
    },
    env: linkedRoot, // read after `prepare`
  }))
  .then(() => {
    console.log(`\n${passed} passed, ${failures.length} failed`);
    process.exit(failures.length ? 1 : 0);
  }, (error) => {
    console.error(error);
    process.exit(1);
  });
