'use strict';

/**
 * T-543-2: GET /api/projects/:name/design[/:topicId] against an isolated
 * dashboard: which files are topics, broken and hostile files, paths that
 * leave design/, and that reading changes nothing.
 *
 * Run: node test-design-api.js
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

const LIST_KEYS = ['assumptions', 'deviations', 'file', 'goal', 'id', 'images', 'interpreted', 'openQuestions', 'prototypes', 'revision', 'title', 'version', 'versionAt', 'warnings', 'lastCheck', 'approval', 'state', 'work'].sort();
const TOPIC_KEYS = ['assumptions', 'content', 'deviations', 'elements', 'file', 'goal', 'id', 'images', 'interpreted', 'openQuestions', 'prototypes', 'revision', 'sections', 'title', 'version', 'versionAt', 'warnings', 'lastCheck', 'approval', 'state', 'work'].sort();
const SECRET = 'outside-content-that-must-not-be-served';

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.message}`); }
}
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const has = (warnings, pattern) => warnings.some(warning => pattern.test(warning));

// Every file of a project with its content and time, to see that nothing changed.
function snapshot(dir) {
  return fs.readdirSync(dir, { recursive: true }).sort().map(name => {
    const stat = fs.lstatSync(path.join(dir, name));
    const content = stat.isFile() && (stat.mode & 0o400) ? sha(fs.readFileSync(path.join(dir, name))) : '';
    return `${name} ${stat.isFile() ? stat.mtimeMs : ''} ${content}`;
  }).join('\n');
}

async function run({ api, base, projectsDir, cacheDbPath }) {
  const make = async name => {
    const created = await api('POST', '/projects', { name });
    assert.ok(created.status < 300, `create ${name}: ${created.status}`);
    const dir = path.join(projectsDir, name);
    fs.mkdirSync(path.join(dir, 'design'), { recursive: true });
    return dir;
  };
  const write = (dir, file, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  const list = async project => {
    const answer = await api('GET', `/projects/${project}/design`);
    assert.equal(answer.status, 200, `list: ${answer.status}`);
    return answer.body.topics;
  };
  const get = async (project, id) => {
    const answer = await api('GET', `/projects/${project}/design/${id}`);
    assert.equal(answer.status, 200, `${id}: ${answer.status}`);
    return answer.body;
  };

  console.log('# 1. which files are topics');
  const files = await make('files');
  await check('a project without topics answers an empty list', async () => {
    assert.deepEqual(await list('files'), []);
    fs.rmSync(path.join(files, 'design'), { recursive: true });
    assert.deepEqual(await list('files'), []);
  });
  const others = ['design/d-001-x.md', 'design/D-001.md', 'design/D-001-.md', 'design/D-002-x.markdown', 'design/D-003-x.MD',
    'design/sub/D-004-x.md', 'specs/D-005-x.md', 'D-006-x.md', 'design/notes.md', 'context/D-011-x.md', 'design/assets/D-012-x.md'];
  for (const file of others) write(files, file, '# Not a topic\n\n![x](y)\n');
  fs.mkdirSync(path.join(files, 'design/D-007-directory.md'));
  write(files, 'design/D-002-two.md', '# Two\n\nSecond goal.\n\n## Open questions\n\n### Why?\n\n## Assumptions\n\n- Assumed.\n');
  write(files, 'design/D-010-ten.md', '# Ten\n');
  write(files, 'design/D-009-Über uns.md', 'No title.\n');
  const before = snapshot(files);

  await check('only design/D-<number>-<name>.md is listed, by number, with these fields', async () => {
    const topics = await list('files');
    assert.deepEqual(topics.map(t => [t.id, t.title, t.file]), [
      ['D-002', 'Two', 'design/D-002-two.md'],
      ['D-009', 'Über uns', 'design/D-009-Über uns.md'],
      ['D-010', 'Ten', 'design/D-010-ten.md'],
    ]);
    for (const topic of topics) assert.deepEqual(Object.keys(topic).sort(), LIST_KEYS);
    assert.equal(topics[0].goal, 'Second goal.');
    assert.deepEqual(topics[0].openQuestions.map(({ checksum, ...rest }) => [rest, /^[0-9a-f]{12}$/.test(checksum)]), [[{ id: 'why', text: 'Why?', details: '', recommended: null, cut: false }, true]]);
    assert.deepEqual(topics[0].assumptions.map(a => a.text), ['Assumed.']);
    assert.deepEqual(topics[0].warnings, []);
  });
  await check('one topic comes with text, checksum and elements', async () => {
    const topic = await get('files', 'D-002');
    const bytes = fs.readFileSync(path.join(files, topic.file));
    assert.deepEqual(Object.keys(topic).sort(), TOPIC_KEYS);
    assert.equal(topic.content, bytes.toString('utf8'));
    assert.equal(topic.revision, sha(bytes));
    assert.deepEqual(topic.sections, [
      { id: 'open-questions', title: 'Open questions', text: '', listed: [] },
      { id: 'assumptions', title: 'Assumptions', text: '- Assumed.', listed: [[0, 10]] },
    ]);
    assert.deepEqual(topic.elements, [{ id: 'why', kind: 'question', section: 'open-questions', title: 'Why?', text: '', relations: [], references: [], listed: [] }]);
    assert.equal((await get('files', 'D-2')).id, 'D-002');
    assert.equal((await get('files', 'D-0002')).id, 'D-002');
  });
  await check('reading changes no file', () => assert.equal(snapshot(files), before));
  await check('a change on disk is read by the next request', async () => {
    write(files, 'design/D-010-ten.md', '# Ten again\n');
    assert.equal((await get('files', 'D-010')).title, 'Ten again');
    fs.rmSync(path.join(files, 'design/D-010-ten.md'));
    assert.equal((await api('GET', '/projects/files/design/D-010')).status, 404);
  });

  console.log('# 2. numbers');
  const numbers = await make('numbers');
  write(numbers, 'design/D-004-a.md', '# Lower\n');
  write(numbers, 'design/D-004-Z.md', '# Upper\n');
  // U+FF21 comes before U+1F600 by code point, after it by UTF-16 code unit.
  write(numbers, 'design/D-005-\u{1F600}.md', '# Face\n');
  write(numbers, 'design/D-005-\uFF21.md', '# Wide\n');
  write(numbers, 'design/D-7-short.md', '# Short\n');
  write(numbers, 'design/D-0008-long.md', '# Long\n');
  write(numbers, 'design/D-1000-big.md', '# Big\n\n## Parts\n\n### A\n\n- uses: [B](D-07#b)\n');
  await check('of two files with one number the first name counts, the other is only named', async () => {
    const topics = await list('numbers');
    assert.deepEqual(topics.map(t => [t.id, t.title]), [
      ['D-004', 'Upper'], ['D-005', 'Wide'], ['D-007', 'Short'], ['D-008', 'Long'], ['D-1000', 'Big'],
    ]);
    assert.ok(has(topics[0].warnings, /D-004 is also used by "design\/D-004-a\.md"/));
    assert.ok(has(topics[1].warnings, /D-005 is also used by/));
    assert.ok(!JSON.stringify(topics).includes('Lower'));
    assert.equal((await get('numbers', 'D-004')).title, 'Upper');
  });
  await check('a number not written with three digits is read, with a notice; links are read the same way', async () => {
    assert.ok(has((await get('numbers', 'D-007')).warnings, /not written with three digits; it is read as D-007/));
    assert.ok(has((await get('numbers', 'D-008')).warnings, /read as D-008/));
    assert.deepEqual((await get('numbers', 'D-1000')).elements[0].relations, [{ label: 'uses', name: 'B', target: 'D-007' }]);
  });

  console.log('# 3. mistakes lead to notices, the text is delivered');
  const broken = await make('broken');
  const messy = ['# Messy', '', '## Parts', '', '### Same', '', '### Same', '',
    '- uses: [Nothing](#nothing)', '- file: [Gone](assets/D-001/gone.png)', '- see [Draft](D-002-other.md)', '',
    '## Wishes', '', '### Wish', '', '![pasted](x.png)', ''].join('\n');
  write(broken, 'design/D-001-messy.md', messy);
  write(broken, 'design/D-002-other.md', '# Other\n');
  await check('duplicate headings, broken links, unknown sections and pasted images are named with their line', async () => {
    const topic = await get('broken', 'D-001');
    assert.equal(topic.content, messy);
    assert.deepEqual(topic.elements.map(e => [e.id, e.kind]), [['same', 'part'], ['same-1', 'part'], ['wish', 'other']]);
    for (const expected of [/^Line 7: The id of the element "Same" was taken, it is "same-1"/, /^Line 9: .*"#nothing" leads to no element/,
      /^Line 10: The referenced file "assets\/D-001\/gone\.png" does not exist/, /^Line 11: .*names the file of a topic; link it as D-002#element/,
      /^Line 13: Unknown section "Wishes"/, /^Line 17: An image written as/]) assert.ok(has(topic.warnings, expected), `${expected}: ${topic.warnings.join(' | ')}`);
    assert.equal(topic.warnings.length, 6, topic.warnings.join(' | '));
    assert.deepEqual((await list('broken'))[0].warnings, topic.warnings);
  });
  await check('notices are bounded and quote topic text safely', async () => {
    write(broken, 'design/D-003-loud.md', `# Loud\n\n## ${'x'.repeat(500)}\u202e\u0007\n\n## Parts\n\n### A\n\n${'- to: [x](#no)\n'.repeat(500)}`);
    const { warnings } = await get('broken', 'D-003');
    assert.equal(warnings.length, 101);
    assert.equal(warnings[100], '401 more notices are not listed.');
    assert.ok(warnings.every(w => w.length < 250 && !/[\u0000-\u001f\u202e]/.test(w)));
  });

  console.log('# 4. files that cannot be read as usual');
  const odd = await make('odd');
  write(odd, 'design/D-001-empty.md', '');
  write(odd, 'design/D-002-blank.md', ' \n\n');
  write(odd, 'design/D-003-bytes.md', Buffer.concat([Buffer.from('# Bytes '), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('\n')]));
  write(odd, 'design/D-004-bom.md', '\uFEFF# Marked\n\nGoal.\n');
  write(odd, 'design/D-005-binary.md', Buffer.from([0x89, 0x50, 0, 0, 0x1a, 0]));
  const filler = size => `# Large\n\n${'A sentence of the large topic.\n\n'.repeat(Math.ceil(size / 32))}`.slice(0, size);
  write(odd, 'design/D-006-five.md', filler(5 * 1024 * 1024));
  write(odd, 'design/D-007-over.md', filler(5 * 1024 * 1024 + 1));
  write(odd, 'design/D-008-locked.md', '# Locked\n');
  fs.chmodSync(path.join(odd, 'design/D-008-locked.md'), 0o000);
  write(odd, 'design/D-009-links.md', '# Links\n\n## Parts\n\n### A\n\n- on: [x](D-006#y)\n');
  await check('every one of them is listed', async () => {
    assert.equal((await list('odd')).length, 9);
  });
  await check('an empty file', async () => {
    for (const id of ['D-001', 'D-002']) {
      const topic = await get('odd', id);
      assert.ok(has(topic.warnings, /The file is empty/) && has(topic.warnings, /no title/), topic.warnings.join(' | '));
      assert.equal(topic.title, id === 'D-001' ? 'empty' : 'blank');
    }
  });
  await check('bytes that are not UTF-8 become replacement characters', async () => {
    const topic = await get('odd', 'D-003');
    assert.ok(topic.content.includes('\uFFFD') && has(topic.warnings, /not valid UTF-8/));
    assert.equal(topic.revision, sha(fs.readFileSync(path.join(odd, topic.file))));
  });
  await check('a byte order mark is skipped', async () => {
    const topic = await get('odd', 'D-004');
    assert.deepEqual([topic.title, topic.content.startsWith('#'), topic.warnings], ['Marked', true, []]);
  });
  await check('a binary file', async () => {
    assert.ok(has((await get('odd', 'D-005')).warnings, /may not be a text file/));
  });
  await check('a file of 5 MB is delivered in full, not interpreted', async () => {
    const topic = await get('odd', 'D-006');
    assert.equal(topic.content.length, 5 * 1024 * 1024);
    assert.ok(has(topic.warnings, /larger than 512 KB: the text is delivered but not interpreted/));
    assert.deepEqual([topic.title, topic.elements], ['five', []]);
    const listed = (await list('odd')).filter(t => !t.interpreted).map(t => t.id);
    assert.deepEqual([topic.interpreted, listed.includes('D-006'), listed.includes('D-009')], [false, true, false], 'the list and the topic say so (T-543-10)');
  });
  await check('a link into a topic that is not interpreted says so', async () => {
    const topic = await get('odd', 'D-009');
    assert.deepEqual(topic.elements[0].relations, [{ label: 'on', name: 'x', target: 'D-006' }]);
    assert.ok(has(topic.warnings, /cannot be checked: D-006 is not interpreted/));
  });
  await check('a file over 5 MB answers 200 without its text', async () => {
    const topic = await get('odd', 'D-007');
    assert.deepEqual([topic.content, topic.revision], ['', null]);
    assert.ok(has(topic.warnings, /larger than 5 MB and is not read/));
  });
  await check('a file without read permission', async () => {
    if (process.getuid?.() === 0) return;
    const topic = await get('odd', 'D-008');
    assert.deepEqual([topic.content, topic.revision], ['', null]);
    assert.ok(has(topic.warnings, /cannot be read/));
  });

  console.log('# 5. paths stay in design/');
  const paths = await make('paths');
  const outsideDir = path.join(path.dirname(projectsDir), 'outside');
  write(outsideDir, 'secret.md', `# ${SECRET}\n`);
  write(outsideDir, 'D-001-linked-dir.md', `# ${SECRET}\n`);
  write(paths, 'specs/T-001.md', `# ${SECRET}\n`);
  write(paths, 'PROJECT.md', `# ${SECRET}\n`);
  write(paths, 'design/real.md', '# Through a link\n');
  fs.symlinkSync(path.join(outsideDir, 'secret.md'), path.join(paths, 'design/D-001-out.md'));
  fs.symlinkSync('../specs/T-001.md', path.join(paths, 'design/D-002-spec.md'));
  fs.symlinkSync('real.md', path.join(paths, 'design/D-003-inside.md'));
  fs.symlinkSync('nowhere.md', path.join(paths, 'design/D-004-dangling.md'));
  fs.symlinkSync(outsideDir, path.join(paths, 'design/D-005-directory.md'));
  fs.symlinkSync(outsideDir, path.join(paths, 'design/away'));
  const references = ['away/secret.md', '../PROJECT.md', '%2e%2e/PROJECT.md', '..%2FPROJECT.md', '/etc/hosts', 'a%00b',
    'x'.repeat(5000), 'a%5Cb.png', 'sub/../../design/real.md', 'real.md#part', 'no%20such.png', 'real.md'];
  write(paths, 'design/D-006-refs.md', `# Refs\n\n## Parts\n\n### A\n\n${references.map(r => `- file: [x](${r})`).join('\n')}\n`);
  await check('a topic file that leads out of design/ is listed without its text', async () => {
    const topics = await list('paths');
    assert.deepEqual(topics.map(t => t.id), ['D-001', 'D-002', 'D-003', 'D-004', 'D-006']);
    for (const id of ['D-001', 'D-002']) {
      const topic = await get('paths', id);
      assert.deepEqual([topic.content, topic.revision], ['', null]);
      assert.ok(has(topic.warnings, /does not lie in design\/ and is not read/), topic.warnings.join(' | '));
    }
    assert.ok(has((await get('paths', 'D-004')).warnings, /cannot be read/));
    assert.equal((await get('paths', 'D-003')).title, 'Through a link');
    assert.ok(!JSON.stringify([topics, await get('paths', 'D-001'), await get('paths', 'D-002')]).includes(SECRET));
  });
  await check('references are checked where they really lead', async () => {
    const topic = await get('paths', 'D-006');
    assert.equal(topic.elements[0].references.length, references.length);
    const line = index => topic.warnings.filter(w => w.startsWith(`Line ${7 + index}: `));
    for (let i = 0; i < 6; i++) assert.ok(has(line(i), /leads outside design\/|does not exist/), `${references[i]}: ${line(i)}`);
    for (let i = 0; i < 5; i++) assert.ok(has(line(i), /leads outside design\//), `${references[i]}: ${line(i)}`);
    for (const i of [6, 7, 10]) assert.equal(line(i).length, 1, references[i].slice(0, 20));
    for (const i of [8, 9, 11]) assert.deepEqual(line(i), [], references[i]);
    assert.deepEqual(topic.elements[0].references[8], { label: 'file', name: 'x', path: 'real.md', kind: 'file' });
    assert.deepEqual(topic.elements[0].references[10], { label: 'file', name: 'x', path: 'no such.png', kind: 'image' });
    assert.ok(!JSON.stringify(topic).includes(SECRET));
  });
  await check('a design/ that is a link elsewhere holds no topics', async () => {
    const elsewhere = await make('elsewhere');
    fs.rmSync(path.join(elsewhere, 'design'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(elsewhere, 'design'));
    assert.deepEqual(await list('elsewhere'), []);
    assert.equal((await api('GET', '/projects/elsewhere/design/D-001')).status, 404);
  });

  console.log('# 6. what is at the end of a way out of design/ makes no difference');
  const ways = await make('ways');
  fs.symlinkSync(outsideDir, path.join(ways, 'design/away'));
  fs.symlinkSync(path.join(outsideDir, 'secret.md'), path.join(ways, 'design/there.md'));
  fs.symlinkSync(path.join(outsideDir, 'gone.md'), path.join(ways, 'design/gone.md'));
  fs.symlinkSync('../../outside', path.join(ways, 'design/relative'));
  fs.symlinkSync('away', path.join(ways, 'design/twice'));
  fs.symlinkSync('loop', path.join(ways, 'design/loop'));
  // Through a folder that is not there, and back out: judged by where it points.
  fs.symlinkSync('nope/../../../../outside/secret.md', path.join(ways, 'design/round'));
  fs.symlinkSync('nope/../../../../outside/gone.md', path.join(ways, 'design/round-gone'));
  const pairs = [['away/secret.md', 'away/gone.md'], ['there.md', 'gone.md'], ['relative/secret.md', 'relative/no/gone.md'],
    ['twice/secret.md', 'twice/gone.md'], ['loop', 'loop/gone.md'], ['../PROJECT.md', '../gone.md'], ['round', 'round-gone']];
  write(ways, 'PROJECT.md', 'x\n');
  write(ways, 'design/D-001-refs.md', `# Refs\n\n## Parts\n\n### A\n\n${pairs.flat().map(r => `- file: [x](${r})`).join('\n')}\n`);
  fs.symlinkSync(path.join(outsideDir, 'secret.md'), path.join(ways, 'design/D-002-there.md'));
  fs.symlinkSync(path.join(outsideDir, 'gone.md'), path.join(ways, 'design/D-003-gone.md'));
  await check('references out of design/ get one notice, whether there is something or not', async () => {
    const { warnings } = await get('ways', 'D-001');
    assert.equal(warnings.length, pairs.length * 2, warnings.join(' | '));
    for (const warning of warnings) assert.match(warning, /leads outside design\/\.$/);
  });
  await check('and so does a topic file', async () => {
    const [there, gone] = [await get('ways', 'D-002'), await get('ways', 'D-003')];
    assert.deepEqual(there.warnings.filter(w => /design/.test(w)), ['The file does not lie in design/ and is not read.']);
    assert.deepEqual(gone.warnings, there.warnings);
  });
  await check('a link to a pipe is not opened', async () => {
    if (process.platform === 'win32') return;
    const pipes = await make('pipes');
    const pipe = path.join(pipes, 'design/pipe');
    execFileSync('mkfifo', [pipe]);
    fs.symlinkSync('pipe', path.join(pipes, 'design/D-001-pipe.md'));
    let answer;
    try {
      answer = await (await fetch(`${base}/api/projects/pipes/design/D-001`, { signal: AbortSignal.timeout(5000) })).json();
    } finally {
      // Releases a read that waits on the pipe, if the server did open it.
      try { fs.closeSync(fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)); } catch { /* nobody reads */ }
    }
    assert.ok(has(answer.warnings, /not a regular file/), answer.warnings.join(' | '));
  });

  console.log('# 7. names and visibility, as for the file API');
  await check('unknown topic, unknown project and invalid project name', async () => {
    for (const id of ['D-999', 'd-002', 'D-002-two', 'x', '..%2f..%2fPROJECT.md', 'D-002%00']) {
      const answer = await api('GET', `/projects/files/design/${id}`);
      assert.deepEqual([answer.status, answer.body.code], [404, 'TOPIC_NOT_FOUND'], id);
    }
    // Also a name in another case, which some volumes would find.
    for (const url of ['/projects/no-such-project/design', '/projects/no-such-project/design/D-001', '/projects/Files/design/D-002']) {
      assert.equal((await api('GET', url)).status, 404, url);
    }
    for (const url of ['/projects/a.b/design', '/projects/%2e%2e%2fx/design/D-001']) {
      assert.equal((await api('GET', url)).status, 400, url);
    }
  });
  await check('a project the file API hides has no topics', async () => {
    assert.equal((await api('GET', '/projects/numbers/design')).status, 200);
    const db = new DatabaseSync(cacheDbPath);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO flowboard_project_imports (import_id, target_name, bundle_digest, state, progress, error_code, created_at, updated_at)
      VALUES ('t5432', 'numbers', 'x', 'validating', '{}', NULL, ?, ?)`).run(now, now);
    db.close();
    assert.equal((await api('GET', '/projects/numbers/files/design/D-004-a.md')).status, 404);
    for (const url of ['/projects/numbers/design', '/projects/numbers/design/D-004']) {
      assert.equal((await api('GET', url)).status, 404, url);
    }
  });
  await check('a topic is not deleted through these endpoints', async () => {
    for (const url of ['/projects/files/design', '/projects/files/design/D-002']) assert.equal((await api('DELETE', url)).status, 404, url);
    assert.equal((await api('POST', '/projects/files/design/D-002', {})).status, 404);
  });
}

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process
(async () => {
  await withIsolatedDashboard(run, { prefix: 'flowboard-design-api-' });
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
