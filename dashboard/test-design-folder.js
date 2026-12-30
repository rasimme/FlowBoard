#!/usr/bin/env node
'use strict';

/**
 * T-543-21: design topics have the directory design/ of a project to themselves.
 * What is a topic there and what is not, where a topic can lead, the file API in
 * design/, and that versions and references do not depend on the directory.
 *
 * Run: node test-design-folder.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { png } = require('./test-support/images.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}

const SECRET = 'Not for topics';
const topicText = (title, files) => `# ${title}\n\nA goal.\n\n## Screens\n\n### One\n\n${files.map(file => `- file: [x](${file})`).join('\n')}\n`;
/** Every file of a directory with its checksum, and every directory. */
function snapshot(root) {
  if (!fs.existsSync(root)) return null;
  return fs.readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return `${path.relative(root, file)} ${entry.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'directory'}`;
  }).sort();
}

function tools(ctx, project) {
  const dir = path.join(ctx.projectsDir, project);
  const design = `/projects/${project}/design`;
  return {
    dir,
    design,
    write(file, content) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    },
    create: () => ctx.api('POST', '/projects', { name: project }),
    topics: async () => (await ctx.api('GET', design)).body.topics,
    get: async (id, query = '') => (await ctx.api('GET', `${design}/${id}${query}`)).body,
    asset: (id, file) => ctx.api('GET', `${design}/${id}/assets?path=${encodeURIComponent(file)}`),
    file: (method, file, body) => ctx.api(method, `/projects/${project}/files/${file}`, body),
  };
}

/** A request with the path exactly as given: fetch would tidy it up. */
const raw = ({ port }, method, target, body) => new Promise((resolve, reject) => {
  const data = body && JSON.stringify(body);
  const request = http.request({ host: '127.0.0.1', port, method, path: target, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (response) => {
    response.resume();
    response.on('end', () => resolve(response.statusCode));
  });
  request.on('error', reject);
  request.end(data);
});

async function directory(ctx) {
  console.log('# 1. the directory');
  const p = tools(ctx, 'fresh');
  await check('a new project has none, and looking for topics makes none', async () => {
    assert.equal((await p.create()).status, 201);
    assert.deepEqual([await p.topics(), (await p.get('D-001')).code], [[], 'TOPIC_NOT_FOUND']);
    assert.ok(!fs.existsSync(path.join(p.dir, 'design')));
    assert.ok(fs.existsSync(path.join(p.dir, 'context')) && fs.existsSync(path.join(p.dir, 'specs')));
  });
  await check('a topic that is refused makes none either; the first one does, and an image goes to a folder of its topic', async () => {
    assert.equal((await ctx.api('POST', p.design, { title: '' })).status, 400);
    assert.ok(!fs.existsSync(path.join(p.dir, 'design')));
    const created = await ctx.api('POST', p.design, { title: 'Loans' });
    assert.deepEqual([created.status, created.body.file], [201, 'design/D-001-loans.md']);
    const image = await ctx.api('POST', `${p.design}/D-001/assets`, { filename: 'list.png', contentBase64: png().toString('base64') });
    assert.deepEqual([image.status, image.body.path, image.body.file], [201, 'assets/D-001/list.png', 'design/assets/D-001/list.png']);
    assert.deepEqual(fs.readdirSync(path.join(p.dir, 'design'), { recursive: true }).sort(), ['D-001-loans.md', 'assets', 'assets/D-001', 'assets/D-001/list.png']);
  });
  await check('a file D-*.md in context/ is an ordinary one: no topic, and its number is free', async () => {
    p.write('context/D-002-old.md', '# Old\n');
    p.write('context/D-001-loans.md', '# Not this one\n');
    assert.deepEqual((await p.topics()).map(topic => [topic.id, topic.title, topic.warnings]), [['D-001', 'Loans', []]]);
    assert.equal((await p.get('D-002')).code, 'TOPIC_NOT_FOUND');
    assert.equal((await ctx.api('POST', p.design, { title: 'Members' })).body.id, 'D-002');
    assert.equal(fs.readFileSync(path.join(p.dir, 'context/D-002-old.md'), 'utf8'), '# Old\n');
    assert.equal((await p.file('PUT', 'context/D-002-old.md', { content: '# Still ordinary\n' })).status, 200);
  });

  const own = tools(ctx, 'own');
  await check('a design/ of the project itself stays as it is, and nothing in it is taken for a topic', async () => {
    await own.create();
    for (const file of ['design/README.md', 'design/D-001.md', 'design/d-001-x.md', 'design/drafts/D-004-x.md', 'design/assets/D-005-x.md', 'design/tokens.json']) own.write(file, `# ${file}\n`);
    for (const file of ['design/logo.png', 'design/assets/logo.png']) own.write(file, png());
    const before = snapshot(own.dir);
    assert.deepEqual(await own.topics(), []);
    const { body } = await ctx.api('GET', '/dashboard/snapshot/v1?project=own');
    assert.equal(body.designStamp, null, 'the project counts as one without topics');
    await own.file('GET', '');
    assert.deepEqual(snapshot(own.dir), before);
  });
  await check('its first topic comes beside those files, and they are not part of it', async () => {
    const before = snapshot(own.dir);
    const { body } = await ctx.api('POST', own.design, { title: 'Look' });
    await ctx.api('POST', `${own.design}/D-001/assets`, { filename: 'logo.png', contentBase64: png().toString('base64') });
    assert.deepEqual([body.id, body.warnings], ['D-001', []]);
    assert.deepEqual((await own.topics()).map(({ id, images, warnings }) => [id, images, warnings]), [['D-001', [], []]]);
    const added = ['design/D-001-look.md', 'design/assets/D-001', 'design/assets/D-001/logo.png'];
    assert.deepEqual(snapshot(own.dir).filter(line => !added.includes(line.split(' ')[0])), before);
  });
}

/** Does the volume the tests run on take `Design/` for `design/`? */
function ignoresCase(directory) {
  fs.writeFileSync(path.join(directory, 'case-probe'), '');
  const is = fs.existsSync(path.join(directory, 'CASE-PROBE'));
  fs.rmSync(path.join(directory, 'case-probe'));
  return is;
}

async function otherNames(ctx) {
  console.log('# 1b. something else in the place of design/');
  const image = { filename: 'a.png', contentBase64: png().toString('base64') };
  const list = async p => (await ctx.api('GET', p.design)).body;
  const refusedAll = async (p, message) => {
    const before = snapshot(p.dir);
    for (const [what, answer] of [
      ['a new topic', await ctx.api('POST', p.design, { title: 'New' })],
      ['an upload', await p.file('POST', 'design', { filename: 'D-009-x.md', content: 'x' })],
      ['a written file', await p.file('PUT', 'design/D-009-x.md', { content: 'x' })],
    ]) {
      assert.equal(answer.status, 409, `${what}: ${answer.status} ${JSON.stringify(answer.body)}`);
      assert.match(answer.body.error, message, what);
    }
    assert.deepEqual(snapshot(p.dir), before, 'nothing is changed, and nothing renamed');
  };

  const other = tools(ctx, 'other-case');
  await other.create();
  other.write('Design/D-001-loans.md', '# Loans\n');
  other.write('Design/notes.md', '# Notes\n');
  if (ignoresCase(ctx.tempRoot)) {
    const message = /^The folder Design\/ of this project has to be called design\/.*Rename the folder$/;
    await check('a folder Design/ is not read: the list says so and how to go on, and so does the topic', async () => {
      const { topics, problem } = await list(other);
      assert.deepEqual([topics, problem.topics], [[], 1]);
      assert.match(problem.message, message);
      const topic = await ctx.api('GET', `${other.design}/D-001`);
      assert.deepEqual([topic.status, topic.body.code], [404, 'TOPIC_NOT_FOUND']);
      assert.match(topic.body.error, /has to be called design\//);
      assert.equal((await ctx.api('GET', '/dashboard/snapshot/v1?project=other-case')).body.designStamp, null);
    });
    await check('nothing is created, uploaded or written there', () => refusedAll(other, message));
    await check('the export names what stays behind, and why', async () => {
      const { files, manifest } = (await ctx.api('GET', '/projects/other-case/export')).body;
      assert.deepEqual(files.map(file => file.path).filter(file => /^design/i.test(file)), []);
      const { message: said } = manifest.warnings.find(({ code }) => code === 'DESIGN_FILES_LEFT_OUT');
      assert.match(said, /^2 Markdown files in Design\/ are not in this bundle\. The folder Design\/ .*: Design\/D-001-loans\.md, Design\/notes\.md$/);
    });
    await check('an image for a topic whose folder was renamed meanwhile is refused as well, and after the way back all is there', async () => {
      const p = tools(ctx, 'renamed');
      await p.create();
      await ctx.api('POST', p.design, { title: 'Loans' });
      const rename = (from, to) => { fs.renameSync(path.join(p.dir, from), path.join(p.dir, 'aside')); fs.renameSync(path.join(p.dir, 'aside'), path.join(p.dir, to)); };
      rename('design', 'DESIGN');
      assert.deepEqual((await list(p)).problem.topics, 1);
      const answer = await ctx.api('POST', `${p.design}/D-001/assets`, image);
      assert.equal(answer.status, 404, 'there is no topic to have one');
      assert.match(answer.body.error, /The folder DESIGN\/ of this project/);
      rename('DESIGN', 'design');
      const { topics, problem } = await list(p);
      assert.deepEqual([topics.map(({ id, version }) => [id, version]), problem], [[['D-001', 1]], undefined]);
    });
  } else {
    await check('where the volume tells them apart, Design/ and design/ are two folders', async () => {
      const before = snapshot(path.join(other.dir, 'Design'));
      assert.deepEqual(await list(other), { topics: [], deviations: [] });
      const { body } = await ctx.api('POST', other.design, { title: 'Members' });
      assert.deepEqual([body.id, body.file], ['D-001', 'design/D-001-members.md']);
      assert.equal((await p200(other.file('POST', 'design', { filename: 'D-002-x.md', content: '# X\n' }))).path, 'design/D-002-x.md');
      assert.deepEqual((await other.topics()).map(topic => topic.title), ['Members', 'X']);
      assert.deepEqual(snapshot(path.join(other.dir, 'Design')), before);
      assert.deepEqual(fs.readdirSync(other.dir).filter(name => /^design$/i.test(name)).sort(), ['Design', 'design']);
    });
  }

  await check('a file called design: the same requests are refused in words, not as a fault or a name that is taken', async () => {
    const p = tools(ctx, 'a-file');
    await p.create();
    p.write('design', 'x');
    const message = /^"design" is a file in this project.*Rename or move the file$/;
    await refusedAll(p, message);
    const { topics, problem } = await list(p);
    assert.deepEqual([topics, problem.topics], [[], 0]);
    assert.match(problem.message, message);
    assert.equal((await ctx.api('GET', '/projects/a-file/export')).status, 200);
  });
}
const p200 = async (promise) => { const { status, body } = await promise; assert.equal(status, 200, JSON.stringify(body)); return body; };

async function links(ctx) {
  console.log('# 2. where a topic can lead');
  const p = tools(ctx, 'links');
  await p.create();
  const outside = path.join(ctx.tempRoot, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.md'), SECRET);
  for (const file of ['context/hours.md', 'context/sub/more.md', 'specs/T-001-x.md', 'context/page.html', 'other/x.md', 'PROJECT.md', 'design/near.md']) p.write(file, `# ${SECRET}\n`);
  for (const file of ['context/plan.png', 'specs/plan.png', 'design/plan.png']) p.write(file, png());
  p.write('context/picture.md', png());
  fs.symlinkSync(path.join(outside, 'secret.md'), path.join(p.dir, 'context/away.md'));
  fs.symlinkSync(outside, path.join(p.dir, 'context/folder'));
  fs.symlinkSync('../PROJECT.md', path.join(p.dir, 'context/project.md'));
  fs.symlinkSync('../context/hours.md', path.join(p.dir, 'design/hours.md'));
  fs.symlinkSync('../context/plan.png', path.join(p.dir, 'design/linked.png'));
  fs.symlinkSync('../context', path.join(p.dir, 'design/through'));

  const good = { '../context/hours.md': '../context/hours.md', '../context/sub/more.md#part': '../context/sub/more.md', './x/../../specs/T-001-x.md': '../specs/T-001-x.md', '../design/near.md': 'near.md', '%2e%2e/context/hours.md': '../context/hours.md' };
  const refused = ['../context/page.html', '../context/plan.png', '../specs/plan.png', '../other/x.md', '../PROJECT.md', '../../links/context/hours.md', '../context/../PROJECT.md',
    '../context/away.md', '../context/folder/secret.md', '../context/project.md', 'hours.md', 'linked.png', 'through/plan.png', '/etc/hosts.md', '../context', '../context/.md/../../PROJECT.md'];
  const missing = ['../context/gone.md', '../specs/gone.md', 'gone.png'];
  const all = [...Object.keys(good), ...refused, ...missing, '../context/picture.md', 'plan.png'];
  p.write('design/D-001-links.md', topicText('Links', all));
  const topic = await p.get('D-001');
  const about = file => topic.warnings.filter(warning => warning.startsWith(`Line ${9 + all.indexOf(file)}: `)).map(warning => warning.replace(/^Line \d+: /, ''));

  await check('Markdown in context/ and specs/ is a file like one beside the topic, without a notice', () => {
    for (const [written, relative] of Object.entries(good)) {
      assert.deepEqual([about(written), topic.elements[0].references[all.indexOf(written)].path], [[], relative], written);
    }
  });
  await check('a file that is missing there is said to be missing, everything else outside to be outside', () => {
    for (const file of missing) assert.match(about(file).join(), /^The referenced file .* does not exist\.$/, file);
    for (const file of refused) assert.match(about(file).join(), /^The reference .* leads outside design\/\.$/, file);
  });
  await check('images are only looked at, listed and delivered from design/', async () => {
    assert.deepEqual(topic.images.map(image => image.path), ['plan.png']);
    assert.equal((await p.asset('D-001', 'plan.png')).status, 200);
    for (const file of [...refused, ...Object.values(good).filter(name => name.startsWith('../')), '../context/picture.md']) {
      const { status, body } = await p.asset('D-001', file);
      assert.deepEqual([status, body.contentBase64], [404, undefined], file);
    }
    assert.ok(!JSON.stringify(topic).includes(SECRET));
  });
  await check('an agent gets only images of design/ along, and their path', async () => {
    const { body: { task } } = await ctx.api('POST', '/projects/links/tasks', { title: 'Build', design: { topic: 'D-001' } });
    const { body: { assignment: { design } } } = await ctx.api('POST', `/projects/links/tasks/${task.id}/claim`, { agent: 'worker' });
    assert.deepEqual(design.screens.map(({ file, path: absolute }) => [file, absolute]), [['design/plan.png', path.join(p.dir, 'design/plan.png')]]);
    assert.ok(design.warnings.some(text => /plan\.png.*lies outside design\//.test(text)));
  });
  await check('the dashboard hears when a linked file in context/ or specs/ comes or goes', async () => {
    const stamp = async () => (await ctx.api('GET', '/dashboard/snapshot/v1?project=links')).body.designStamp;
    let last = await stamp();
    const moved = async () => { const now = await stamp(); const is = now !== last; last = now; return is; };
    p.write('context/gone.md', 'x');
    assert.equal(await moved(), true);
    fs.rmSync(path.join(p.dir, 'specs/T-001-x.md'));
    assert.equal(await moved(), true);
    p.write('context/gone.md', 'other');
    p.write('context/data.json', '{}');
    assert.equal(await moved(), false, 'neither a text there nor other files matter to a topic');
  });
}

async function files(ctx) {
  console.log('# 3. the file API in design/');
  const p = tools(ctx, 'files');
  await p.create();
  await check('the file of a topic is uploaded, listed, read, changed against its version and deleted', async () => {
    const uploaded = await p.file('POST', 'design', { filename: 'D-001-loans.md', content: '# Loans\n' });
    assert.deepEqual([uploaded.status, uploaded.body.path], [200, 'design/D-001-loans.md']);
    assert.equal((await p.get('D-001')).version, 1);
    assert.equal((await p.file('POST', 'design', { filename: 'D-001-loans.md', content: 'x' })).status, 409);
    const { tree } = (await p.file('GET', '')).body;
    assert.deepEqual(tree.find(entry => entry.path === 'design').children.map(entry => [entry.path, entry.hidden]), [['design/D-001-loans.md', false]]);
    const { version } = (await p.file('GET', 'design/D-001-loans.md')).body;
    assert.equal((await p.file('PUT', 'design/D-001-loans.md', { content: '# Other\n', expectedVersion: 'old' })).status, 409);
    assert.equal((await p.file('PUT', 'design/D-001-loans.md', { content: '# Loans\n\nMore.\n', expectedVersion: version })).status, 200);
    assert.equal((await p.get('D-001')).content, '# Loans\n\nMore.\n');
    assert.equal((await p.file('DELETE', 'design/D-001-loans.md')).status, 200);
    assert.deepEqual(await p.topics(), []);
  });
  await check('an upload is Markdown of up to 5 MB and stays in design/', async () => {
    for (const filename of ['../D-002-x.md', 'a/D-002-x.md', '..\\D-002-x.md', '.D-002-x.md', 'D-002-x.png', '']) {
      assert.equal((await p.file('POST', 'design', { filename, content: 'x' })).status, 400, filename);
    }
    assert.equal((await p.file('POST', 'design', { filename: 'D-002-x.md', content: 'x'.repeat(4 * 1024 * 1024) })).status, 200);
    assert.equal((await p.file('POST', 'design', { filename: 'D-003-x.md', content: 'x'.repeat(6 * 1024 * 1024) })).status, 413);
  });
  await check('hidden files and files in folders are not shown and not read by default', async () => {
    p.write('design/drafts/x.md', 'x');
    p.write('design/tokens.json', '{}');
    for (const file of ['design/drafts/x.md', 'design/tokens.json']) assert.equal((await p.file('GET', file)).status, 403, file);
  });
  await check('no path leads out of design/, however it is written, and the name counts as it is', async () => {
    p.write('PROJECT.md', SECRET);
    const base = '/api/projects/files/files/';
    for (const file of ['design/../PROJECT.md', 'design/%2e%2e/PROJECT.md', 'design/..%2fPROJECT.md', 'design/a/../../PROJECT.md', 'design%2f..%2fPROJECT.md', 'design/..%5cPROJECT.md',
      'design//x.md', 'design/%00x.md', 'design', 'design/', 'Design/x.md', 'DESIGN/x.md', 'designs/x.md']) {
      for (const [method, body] of [['PUT', { content: 'x' }], ['DELETE']]) {
        const status = await raw(ctx, method, base + file, body);
        assert.ok(status >= 400 && status < 500, `${method} ${file}: ${status}`);
      }
    }
    assert.equal(fs.readFileSync(path.join(p.dir, 'PROJECT.md'), 'utf8'), SECRET);
    assert.deepEqual(fs.readdirSync(p.dir).filter(name => /^designs?$/i.test(name)), ['design']);
  });
  await check('a refusal names the three directories', async () => {
    assert.equal((await p.file('PUT', 'PROJECT.md', { content: 'x' })).body.error, 'Only files in context/, design/ and specs/ can be written');
    assert.equal((await p.file('DELETE', 'PROJECT.md')).body.error, 'Only files in context/, design/ and specs/ can be deleted');
  });
  await check('nothing is written, deleted or read through a link, whether the directory, a folder or the file is one', async () => {
    const away = path.join(ctx.tempRoot, 'away');
    fs.mkdirSync(path.join(away, 'D-007'), { recursive: true });
    fs.writeFileSync(path.join(away, 'D-007-x.md'), `# ${SECRET}\n`);
    fs.writeFileSync(path.join(away, 'D-007/a.png'), png());
    const before = snapshot(away);
    const everything = async (q, prefix) => {
      for (const [method, body] of [['PUT', { content: 'x' }], ['DELETE']]) assert.equal((await q.file(method, `${prefix}/D-007-x.md`, body)).status, 403, `${method} ${prefix}`);
    };

    for (const [name, target] of [['whole', away], ['inside', 'context']]) {
      const q = tools(ctx, name);
      await q.create();
      q.write('context/D-007-x.md', '# Ordinary\n');
      fs.symlinkSync(target, path.join(q.dir, 'design'));
      const kept = snapshot(path.join(q.dir, 'context'));
      await everything(q, 'design');
      assert.equal((await q.file('POST', 'design', { filename: 'D-008-x.md', content: 'x' })).status, 403);
      assert.equal((await ctx.api('POST', q.design, { title: 'New' })).status, 403);
      assert.deepEqual(await q.topics(), [], 'a directory that is a link holds no topics');
      assert.deepEqual(snapshot(path.join(q.dir, 'context')), kept);
    }
    const r = tools(ctx, 'parts');
    await r.create();
    r.write('design/D-007-y.md', topicText('Y', ['assets/D-007/a.png']));
    fs.symlinkSync(away, path.join(r.dir, 'design/assets'));
    fs.symlinkSync(path.join(away, 'D-007-x.md'), path.join(r.dir, 'design/D-009-x.md'));
    await everything(r, 'design/assets');
    for (const method of ['PUT', 'DELETE']) assert.equal((await r.file(method, 'design/D-009-x.md', method === 'PUT' ? { content: 'x' } : undefined)).status, 403);
    assert.equal((await r.get('D-009')).content, '');
    assert.equal((await r.asset('D-007', 'assets/D-007/a.png')).body.code, 'ASSET_MISSING');
    assert.equal((await ctx.api('POST', `${r.design}/D-007/assets`, { filename: 'b.png', contentBase64: png().toString('base64') })).body.code, 'ASSET_NOT_WRITABLE');
    assert.deepEqual(snapshot(away), before);
  });
  await check('a spec stays in specs/ or context/: a topic is none', async () => {
    const { body: { task } } = await ctx.api('POST', '/projects/files/tasks', { title: 'Task' });
    const { status, body } = await ctx.api('PUT', `/projects/files/tasks/${task.id}`, { specFile: 'design/D-002-x.md' });
    assert.deepEqual([status, /specs\/ or context\//.test(body.error)], [400, true]);
    p.write('context/doc.md', 'x');
    assert.equal((await ctx.api('PUT', `/projects/files/tasks/${task.id}`, { specFile: 'context/doc.md' })).body.task.specFile, 'context/doc.md');
  });
}

/** Topics as people see them: everything the API says about each version, and what tasks say. */
async function told(ctx, project, id) {
  const p = tools(ctx, project);
  const now = await p.get(id);
  const versions = [];
  for (let version = 1; version <= now.version; version += 1) {
    const { content, revision, versionAt, images, warnings } = await p.get(id, `?version=${version}`);
    const shown = [];
    for (const { path: file, replaced } of images) {
      const { status, body } = await p.asset(id, file);
      shown.push([file, replaced, status, crypto.createHash('sha256').update(body.contentBase64 || '').digest('hex')]);
    }
    versions.push({ version, content, revision, versionAt, warnings, shown });
  }
  const { body: { tasks } } = await ctx.api('GET', `/projects/${project}/tasks`);
  return { file: now.file, version: now.version, state: now.state, lastCheck: now.lastCheck, versions, tasks: tasks.map(task => [task.id, task.design, task.designCheck]).sort() };
}

async function moving() {
  console.log('# 4. moving topics while the server is stopped');
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-design-moved-'));
  const fromKept = { prefix: 'flowboard-design-folder-', prepare: ({ tempRoot }) => fs.cpSync(kept, tempRoot, { recursive: true }) };
  let before;
  try {
    // A project with two versions, each with an image of its own, and tasks for both.
    let first;
    await withIsolatedDashboard(async (ctx) => {
      first = ctx.tempRoot;
      const p = tools(ctx, 'moved');
      await p.create();
      // Paths that name no directory of FlowBoard: they are the same wherever the topic lies.
      p.write('design/design-assets/D-001/old.png', png({ width: 10, height: 10 }));
      p.write('design/loans/screens/new.png', png({ width: 20, height: 10 }));
      for (const file of ['design/design-assets/D-001/old.png', 'design/loans/screens/new.png']) fs.utimesSync(path.join(p.dir, file), 1e9, 1e9);
      p.write('design/D-001-loans.md', topicText('Loans', ['design-assets/D-001/old.png']));
      await new Promise(resolve => setTimeout(resolve, 5500));   // until a checksum is noted
      assert.equal((await p.get('D-001')).images[0].replaced, false);
      const task = async (title, body) => (await ctx.api('POST', '/projects/moved/tasks', { title, ...body })).body.task;
      const one = await task('First', { design: { topic: 'D-001', element: 'one' } });
      await ctx.api('POST', `/projects/moved/tasks/${one.id}/claim`, { agent: 'worker' });
      await ctx.api('POST', `/projects/moved/tasks/${one.id}/complete`, { agent: 'worker', design: { result: 'matches', scope: 'topic', version: 1, note: 'Compared.' } });
      const { revision } = await p.get('D-001');
      const put = await ctx.api('PUT', `${p.design}/D-001`, { content: topicText('Loans', ['loans/screens/new.png']), expectedRevision: revision });
      assert.equal(put.body.version, 2);
      await task('Second', { design: { topic: 'D-001' } });
      before = await told(ctx, 'moved', 'D-001');
      assert.deepEqual(before.versions.map(({ shown }) => shown.map(([file, replaced, status]) => [file, replaced, status])),
        [[['design-assets/D-001/old.png', false, 200]], [['loans/screens/new.png', false, 200]]]);
      assert.deepEqual([before.state, before.lastCheck.version, before.tasks.length], ['building', 1, 2], 'the change is being built');
    }, { prefix: 'flowboard-design-folder-', keepTemp: true });
    const between = (from, to) => {
      const project = path.join(kept, 'projects/moved');
      fs.mkdirSync(path.join(project, to), { recursive: true });
      for (const name of ['D-001-loans.md', 'design-assets', 'loans']) fs.renameSync(path.join(project, from, name), path.join(project, to, name));
    };
    fs.rmSync(kept, { recursive: true, force: true });
    fs.renameSync(first, kept);
    between('design', 'context');
    fs.rmdirSync(path.join(kept, 'projects/moved/design'));

    let second;
    await withIsolatedDashboard(async (ctx) => {
      second = ctx.tempRoot;
      await check('with its file in context/ there is no topic: the versions wait, and nothing is moved by itself', async () => {
        const p = tools(ctx, 'moved');
        const state = snapshot(p.dir);
        assert.deepEqual(await p.topics(), []);
        const gone = await ctx.api('GET', `${p.design}/D-001`);
        assert.deepEqual([gone.status, gone.body.version], [404, 2]);
        assert.deepEqual(snapshot(p.dir), state);
      });
    }, { ...fromKept, keepTemp: true });
    fs.rmSync(kept, { recursive: true, force: true });
    fs.renameSync(second, kept);
    between('context', 'design');

    await withIsolatedDashboard(async (ctx) => {
      await check('moved to design/ with the same relative paths it is the same topic: version, checksums, images of earlier versions, results and tasks', async () => {
        assert.deepEqual(await told(ctx, 'moved', 'D-001'), before);
      });
      await check('nobody hears of a change, and the next one counts on', async () => {
        const { body: { assignment: { design } } } = await ctx.api('GET', '/projects/moved/tasks/T-002/handoff?format=json');
        assert.deepEqual([design.version, design.currentVersion, design.changes], [2, 2, null]);
        const { body } = await ctx.api('PUT', '/projects/moved/design/D-001', { content: '# Loans\n\nNext.\n', expectedRevision: before.versions[1].revision });
        assert.equal(body.version, 3);
      });
    }, fromKept);
  } finally {
    fs.rmSync(kept, { recursive: true, force: true });
  }
}

(async () => {
  await withIsolatedDashboard(async (ctx) => {
    await directory(ctx);
    await otherNames(ctx);
    await links(ctx);
    await files(ctx);
  }, { prefix: 'flowboard-design-folder-' });
  await moving();
  console.log(`\nT-543-21 the directory of design topics: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
