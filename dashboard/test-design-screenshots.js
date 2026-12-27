'use strict';

/**
 * T-543-23: a deviation can be looked at. An agent sends screenshots of what was built
 * with the completion or later, whatever is wrong with them never keeps a task from being
 * completed, and the user can put one in the place of an image of the design: in one step
 * with the decision, once, and only over the text and the images that were on screen.
 *
 * Run: node test-design-screenshots.js
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Database = require('libsql');
const { png } = require('./test-support/images.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

process.exitCode = 1; // until the end is reached

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack.slice(0, 2500)}`); }
}
const has = (warnings, pattern) => assert.ok((warnings || []).some(warning => pattern.test(warning)), `${pattern} in ${JSON.stringify(warnings)}`);

const AGENT = 'worker';
const LIST = 'assets/D-001/list.png';
const PAGE = 'screens/loan page.png';
const LOANS = `# Loans

Volunteers see at any time which tool is out.

## Screens

### List

It decides colors and order.

- file: [list.png](assets/D-001/list.png)
- shows: [Loan](#loan)

### Page of a loan

- file: [the page, *drawn*](<screens/loan page.png> "As agreed")

## Parts

### Loan

One tool, one member.

- drawing: [list.png](./assets/D-001/list.png)

## Decisions

### Counter only

2026-03-02, library team. No loans by mail.

### This drawing

2026-03-03, library team. We chose this one.

- drawing: [list.png](assets/D-001/list.png)
`;
const RED = png({ color: [200, 40, 40] });
const BLUE = png({ color: [40, 40, 200] });
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const GREEN = png({ color: [40, 160, 40], width: 30, height: 90 });
const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

/** A dashboard with the projects `p` and `other`; `p` has the topic D-001 with two images. */
async function withProject(fn, { restartFrom, faultFile } = {}) {
  await withIsolatedDashboard(async (server) => {
    const { api, projectsDir } = server;
    const ok = async (method, url, body) => {
      const answer = await api(method, url, body);
      assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body;
    };
    const tasks = '/projects/p/tasks';
    const design = path.join(projectsDir, 'p', 'design');
    const app = {
      ...server, ok, tasks, design,
      file: path.join(design, 'D-001-loans.md'),
      text: () => fs.readFileSync(app.file, 'utf8'),
      topic: (query = '') => ok('GET', `/projects/p/design/D-001${query}`),
      task: async id => (await ok('GET', `${tasks}/${id}`)).task,
      comments: async (id, project = 'p') => (await ok('GET', `/projects/${project}/tasks/${id}/comments`)).comments,
      act: (id, action, body = {}) => ok('POST', `${tasks}/${id}/${action}`, { agent: AGENT, ...body }),
      upload: async (filename, bytes = BLUE) => (await ok('POST', '/projects/p/design/D-001/assets', { filename, contentBase64: bytes.toString('base64') })).path,
      image: async (file, query = '') => api('GET', `/projects/p/design/D-001/assets?path=${encodeURIComponent(file)}${query}`),
      start: async (title = 'Lend a tool') => {
        const { task } = await ok('POST', tasks, { title, description: 'One step.', status: 'open', design: { topic: 'D-001' } });
        const { version } = (await app.act(task.id, 'claim')).task.design;
        return { id: task.id, version };
      },
      /** A task that built something else, with these screenshots. */
      deviate: async (screenshots, { note = 'Loans take 21 days.', title, ...more } = {}) => {
        const { id, version } = await app.start(title);
        const answer = await app.act(id, 'complete', { design: { result: 'deviates', version, note, screenshots, ...more } });
        return { id, version, question: answer.question?.id, warnings: answer.warnings, status: answer.task.status };
      },
      add: (id, screenshots, agent = AGENT) => api('POST', `${tasks}/${id}/deviation/screenshots`, { agent, screenshots }),
      deviations: async () => (await app.topic()).deviations,
      deviation: async question => (await app.deviations()).find(({ id }) => id === question),
      send: body => api('POST', '/projects/p/design/D-001/answers', body),
      accept: async (question, images, more = {}) => app.send({ kind: 'accept', target: question, expectedRevision: (await app.topic()).revision, ...(images ? { images: Array.isArray(images) ? app.seen(images) : images } : {}), ...more }),
      // What a dialog sends: the checksum of the file as it is, unless a test says another one.
      seen: images => images.map(image => (image?.path && image.sha256 === undefined && fs.existsSync(path.join(design, image.path)) ? { ...image, sha256: sha256(fs.readFileSync(path.join(design, image.path))) } : image)),
      // Everything as at the beginning: one version more, no task and no screenshot.
      fresh: async () => {
        for (const { id } of (await ok('GET', tasks)).tasks) await ok('PUT', `${tasks}/${id}`, { trashedAt: new Date().toISOString() });
        await api('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' });
        const { content, revision } = await app.topic();
        if (content !== LOANS) await ok('PUT', '/projects/p/design/D-001', { content: LOANS, expectedRevision: revision });
      },
      sql: (statement) => { const db = new Database(server.dbPath); try { return db.prepare(statement).all(); } finally { db.close(); } },
      run: (statement) => { const db = new Database(server.dbPath); try { db.exec(statement); } finally { db.close(); } },
    };
    if (!restartFrom) {
      for (const name of ['p', 'other']) await ok('POST', '/projects', { name });
      await ok('POST', '/projects/p/design', { title: 'Loans', content: LOANS });
      fs.mkdirSync(path.join(design, 'screens'), { recursive: true });
      await app.upload('list.png', RED);
      fs.writeFileSync(path.join(design, PAGE), RED);
    }
    await fn(app);
  }, {
    prefix: 'flowboard-screenshots-',
    env: faultFile ? { NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile } : {},
    prepare: (paths) => { if (restartFrom) fs.cpSync(restartFrom, paths.tempRoot, { recursive: true }); },
  });
}

async function sending() {
  console.log('# 1. with the completion, and later');
  await withProject(async (app) => {
    const { upload, deviate, deviation, add, act, start, image, task, comments, ok, tasks, fresh } = app;

    await check('screenshots come with the deviation, each beside its image of the design, with one sentence', async () => {
      const [a, b] = [await upload('list-built.png'), await upload('page-built.png', GREEN)];
      const { id, question, version, warnings } = await deviate([
        { path: a, of: LIST, note: 'Names come first: they are looked for most.' },
        { path: `design/${b}`, of: `design/${PAGE}`, note: 'One\ncolumn.' },
      ]);
      assert.deepEqual(warnings, []);
      assert.deepEqual((await deviation(question)).screenshots, [
        { path: a, of: LIST, title: 'List', note: 'Names come first: they are looked for most.', agent: AGENT, changed: false, places: ['List', 'Loan'], usable: true },
        { path: b, of: PAGE, title: 'Page of a loan', note: 'One column.', agent: AGENT, changed: false, places: ['Page of a loan'], usable: true },
      ]);
      const { topics: [listed] } = await ok('GET', '/projects/p/design');
      assert.deepEqual(listed.deviations, (await app.topic()).deviations, 'the list says the same');
      const [asked] = (await comments(id)).filter(({ kind }) => kind === 'question');
      assert.ok(asked.message.includes(`design/${a}, beside design/${LIST}`) && asked.message.includes('> Names come first'), asked.message);
      assert.equal((await deviation(question)).note, 'Loans take 21 days.', 'the report stays what the agent sent');
      assert.equal(version, (await deviation(question)).version);
    });
    await check('without the field everything is as before, for an older agent too', async () => {
      const { question, status, warnings } = await deviate(undefined);
      assert.deepEqual([status, (await deviation(question)).screenshots], ['review', []]);
      assert.equal(warnings.length, 1);
      has(warnings, /^D-001 has images, and there is no screenshot with this deviation\. If it is about the look, add one: POST \/api\/projects\/p\/tasks\/T-\d+\/deviation\/screenshots/);
      const { id, version } = await start();
      const matching = await act(id, 'complete', { design: { result: 'matches', version, note: 'test 1' } });
      assert.deepEqual(matching.warnings, []);
    });
    await check('whatever is wrong with a screenshot, the task is completed and `warnings` says it', async () => {
      const good = await upload('good.png');
      fs.writeFileSync(path.join(app.design, 'assets/D-001/text.png'), 'no image');
      fs.writeFileSync(path.join(app.design, 'assets/D-001/half.png'), BLUE.subarray(0, BLUE.length - 20));
      fs.writeFileSync(path.join(app.design, 'secret.png'), BLUE);
      fs.symlinkSync(path.join(app.tempRoot || path.dirname(app.projectsDir), 'flowboard.db'), path.join(app.design, 'assets/D-001/link.png'));
      const cases = [
        [[{ path: 'assets/D-001/none.png', of: LIST, note: 'x' }], /The screenshot .*assets\/D-001\/none\.png.* was not used: there is no such file/, 0],
        [[{ path: 'assets/D-001/text.png', of: LIST, note: 'x' }], /was not used: it is no PNG, JPEG or WebP image/, 0],
        [[{ path: 'assets/D-001/half.png', of: LIST, note: 'x' }], /was not used: it is not complete or is damaged/, 0],
        [[{ path: 'assets/D-001/link.png', of: LIST, note: 'x' }], /was not used/, 0],
        [[{ path: 'secret.png', of: LIST, note: 'x' }], /it has to lie in design\/assets\/D-001\/\. Upload it with POST/, 0],
        [[{ path: '../../../etc/passwd', of: LIST, note: 'x' }], /it has to lie in design\/assets\/D-001\//, 0],
        [[{ path: good, of: 'assets/D-001/other.png', note: 'x' }], /was saved without an image to compare it with: .*other\.png.* is no image of version \d+ of D-001\. There are .*list\.png/, 1],
        [[{ path: good, of: good, note: 'x' }], /was saved without an image to compare it with/, 1],
        [[{ path: good, note: 'x' }], /does not say with `of`/, 1],
        [[{ path: good, of: LIST }], /has no note/, 1],
        [[{ path: good, of: LIST, note: 'x'.repeat(900) }], /was shortened after 500 characters/, 1],
        [[{ path: good, of: LIST, note: 'x' }, { path: good, of: PAGE, note: 'x' }], /named more than once counts as it was named last/, 1],
        [[{ of: LIST }, null, 7], /Screenshot 1 was not used: it needs a path/, 0],
        ['assets/D-001/good.png', /screenshots must be a list/, 0],
        [Array.from({ length: 25 }, () => ({ path: good, of: LIST, note: 'x' })), /Only the first 20 of 25/, 1],
      ];
      for (const [screenshots, pattern, kept] of cases) {
        const { question, status, warnings } = await deviate(screenshots);
        assert.equal(status, 'review');
        has(warnings, pattern);
        assert.equal((await deviation(question)).screenshots.length, kept, JSON.stringify(screenshots).slice(0, 100));
      }
      const { id, version } = await start();
      const { warnings, task: { status } } = await act(id, 'complete', { design: { result: 'matches', version, note: 'x', screenshots: [{ path: good }] } });
      assert.equal(status, 'review');
      has(warnings, /they belong to a result that deviates/);
    });
    await check('a screenshot is added to a deviation that is still open, also after the completion and the approval, and there is one question', async () => {
      await fresh();
      const { id, question } = await deviate(undefined);
      await ok('POST', `${tasks}/${id}/approve`, { actor: 'user' });
      const late = await upload('late.png');
      const stamp = async () => (await ok('GET', '/dashboard/snapshot/v1?project=p')).designStamp;
      const before = JSON.stringify(await stamp());
      const added = await add(id, [{ path: late, of: LIST, note: 'Sent later.' }]);
      assert.deepEqual([added.status, added.body], [200, { ok: true, question: { id: question }, screenshots: [{ path: late, of: LIST, note: 'Sent later.' }], warnings: [] }]);
      assert.notEqual(JSON.stringify(await stamp()), before, 'views notice it');
      assert.deepEqual((await deviation(question)).screenshots.map(({ path: file, note }) => [file, note]), [[late, 'Sent later.']]);
      assert.equal((await task(id)).status, 'done');
      const again = await add(id, [{ path: late, of: LIST, note: 'Sent later.' }]);
      assert.equal(again.body.repeated, true);
      const { body: corrected } = await add(id, [{ path: late, of: PAGE, note: 'It is the page.' }], 'other-agent');
      assert.equal(corrected.warnings.length, 2);
      has(corrected.warnings, /belonged to .*list\.png.* before, from .*worker.*, and belongs to .*loan page\.png.* now/);
      has(corrected.warnings, /^The note of .*late\.png.* was replaced\. Before, from .*worker.*, it was: Sent later\.$/);
      const kept = await add(id, [{ path: late }]);
      assert.deepEqual([kept.body.repeated, kept.body.warnings], [true, []], 'what is not said again stays');
      const wrong = await add(id, [{ path: late, of: 'assets/D-001/nothing.png' }]);
      has(wrong.body.warnings, /nothing\.png.* is no image of version .* stays beside .*loan page\.png/);
      const [{ agent, screenshots }, ...others] = await app.deviations();
      assert.deepEqual([agent, screenshots.map(shot => [shot.of, shot.note, shot.agent]), others], [AGENT, [[PAGE, 'It is the page.', 'other-agent']], []], 'named again, it is corrected, and it says by whom');
      const said = await comments(id);
      assert.deepEqual([said.filter(({ kind }) => kind === 'question').length, said.filter(({ message }) => /^Screenshots of what was built/.test(message)).length], [1, 2]);
      assert.equal((await ok('GET', '/projects/p/questions')).questions.length, 1);
    });
    await check('nothing is added where nothing waits, and it is said why', async () => {
      const { id, question } = await deviate(undefined);
      const shot = await upload('one.png');
      const bad = await add(id, [{ path: 'assets/D-001/none.png', of: LIST, note: 'x' }]);
      assert.deepEqual([bad.status, bad.body.code], [400, 'SCREENSHOTS_NOT_USED']);
      assert.match(bad.body.error, /there is no such file/);
      assert.equal((await add(id, undefined)).status, 400);
      assert.equal((await add(id, [{ path: shot, of: LIST }], 'no such agent!')).status, 400);
      assert.equal((await add('T-999', [{ path: shot }])).status, 404);
      assert.equal((await app.accept(question)).status, 200);
      const late = await add(id, [{ path: shot, of: LIST, note: 'x' }]);
      assert.deepEqual([late.status, late.body.code], [409, 'NO_OPEN_DEVIATION']);
    });
    await check('a name stands for one image: with another one it is not accepted, neither later nor with a new completion', async () => {
      await fresh();
      const shot = await upload('one-image.png');
      const { id, question, version } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      fs.writeFileSync(path.join(app.design, shot), GREEN);
      const again = await add(id, [{ path: shot, of: LIST, note: 'x' }], 'stranger');
      assert.deepEqual([again.status, again.body.code], [400, 'SCREENSHOTS_NOT_USED']);
      assert.match(again.body.error, /another image was reported under this name before, and a name stands for one image\. Upload the new one under a new name/);
      const [{ screenshots: [still] }] = await app.deviations();
      assert.deepEqual([still.usable, still.agent, (await image(shot)).body.replaced], [false, AGENT, true]);
      const other = await upload('one-image-new.png', GREEN);
      const both = await add(id, [{ path: shot, of: LIST, note: 'x' }, { path: other, of: LIST, note: 'y' }]);
      assert.deepEqual([both.status, both.body.warnings.length, both.body.screenshots.map(({ path: file }) => file)], [200, 1, [shot, other]]);
      // Completed again while the question is open, and once more when the name is on no open question any more.
      for (const status of ['open', 'settled']) {
        await ok('PUT', `${tasks}/${id}`, { status: 'in-progress' });
        await act(id, 'claim');
        const done = await act(id, 'complete', { design: { result: 'deviates', version, note: 'Again.', screenshots: [{ path: shot, of: LIST, note: 'x' }] } });
        has(done.warnings, /another image was reported under this name before/);
        assert.notEqual(done.question.id, question);
        assert.deepEqual([done.task.status, (await deviation(done.question.id)).screenshots], ['review', []], status);
      }
      assert.equal((await add(id, [{ path: shot, of: LIST, note: 'x' }])).status, 400);
      // The name stays taken for the upload too, also when the file is gone.
      fs.rmSync(path.join(app.design, shot));
      const upload409 = await app.api('POST', '/projects/p/design/D-001/assets', { filename: 'one-image.png', contentBase64: GREEN.toString('base64') });
      assert.deepEqual([upload409.status, upload409.body.code, upload409.body.suggestion], [409, 'ASSET_EXISTS', 'one-image-2.png']);
      assert.equal(await upload('one-image.png'), shot, 'but not for the image it stood for');
      fs.writeFileSync(path.join(app.design, shot), BLUE);
      assert.equal((await add(id, [{ path: shot, of: LIST, note: 'x' }])).status, 200, 'the image it stood for is welcome');
    });
    await check('up to 20 of them, and none gets lost without a word', async () => {
      const { id, question } = await deviate(undefined);
      const paths = [];
      for (let i = 0; i < 21; i++) paths.push(await upload(`many-${i}.png`));
      const of = LIST;
      assert.equal((await add(id, paths.slice(0, 20).map(file => ({ path: file, of, note: 'x' })))).status, 200);
      const more = await add(id, [{ path: paths[20], of, note: 'x' }]);
      assert.deepEqual([more.status, more.body.code], [409, 'SCREENSHOTS_TOO_MANY']);
      assert.equal((await add(id, [{ path: paths[3], of, note: 'corrected' }])).status, 200);
      assert.equal((await deviation(question)).screenshots.length, 20);
    });
    await check('only what a topic or an open deviation refers to is delivered, and only from design/', async () => {
      await fresh();
      const shot = await upload('shown.png');
      assert.equal((await image(shot)).body.code, 'ASSET_NOT_FOUND', 'uploaded alone is not enough');
      const { id: other } = await ok('POST', '/projects/p/design', { title: 'Members', goal: 'Who may borrow.' });
      const elsewhere = async () => (await app.api('GET', `/projects/p/design/${other}/assets?path=${encodeURIComponent(shot)}`)).body.code;
      const { question } = await deviate([{ path: shot, of: 'secret.png', note: 'x' }]);
      const shown = await image(shot);
      assert.deepEqual([shown.status, shown.body.mime, shown.body.replaced, shown.body.contentBase64, shown.body.sha256], [200, 'image/png', false, BLUE.toString('base64'), sha256(BLUE)]);
      assert.equal(await elsewhere(), 'ASSET_NOT_FOUND', 'and only by the topic of the deviation');
      assert.equal((await image('secret.png')).body.code, 'ASSET_NOT_FOUND', 'naming an image as `of` opens nothing');
      fs.writeFileSync(path.join(app.design, shot), GREEN);
      assert.equal((await image(shot)).body.replaced, true);
      fs.writeFileSync(path.join(app.design, shot), 'text now');
      assert.equal((await image(shot)).body.code, 'ASSET_NOT_IMAGE');
      fs.rmSync(path.join(app.design, shot));
      fs.symlinkSync(path.join(path.dirname(app.projectsDir), 'flowboard.db'), path.join(app.design, shot));
      assert.equal((await image(shot)).body.code, 'ASSET_MISSING', 'a link leads nowhere');
      fs.rmSync(path.join(app.design, shot));
      fs.writeFileSync(path.join(app.design, shot), BLUE);
      assert.equal((await app.accept(question)).status, 200);
      assert.equal((await image(shot)).body.code, 'ASSET_NOT_FOUND', 'and no longer once it is settled');
    });
    await check('“Design” is the image of the version that was compared, and a newer one is said', async () => {
      await fresh();
      const shot = await upload('compared.png');
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      const newer = await upload('newer.png', GREEN);
      const { revision, content } = await app.topic();
      await ok('PUT', '/projects/p/design/D-001', { content: content.replaceAll('assets/D-001/list.png', newer), expectedRevision: revision });
      const [{ screenshots: [seen] }] = await app.deviations();
      assert.deepEqual([seen.of, seen.title, seen.changed, seen.places, seen.usable], [LIST, 'List', true, [], false]);
      assert.equal((await image(LIST)).body.contentBase64, RED.toString('base64'));
      const refused = await app.accept(question, [{ of: LIST, path: shot }]);
      assert.deepEqual([refused.status, refused.body.code], [409, 'SCREENSHOT_NOT_USABLE']);
      assert.ok(app.text().includes(newer) && !app.text().includes(shot));
      // One that was compared with the version nobody knows has the image that is there now.
      const { id } = await start();
      const without = await act(id, 'complete', { design: { result: 'deviates', version: 999, note: 'x', screenshots: [{ path: shot, of: newer, note: 'x' }] } });
      const [{ version, screenshots: [other] }] = await app.deviations();
      assert.deepEqual([version, other.of, other.changed], [null, newer, false]);
      has(without.warnings, /has no version 999/);
    });
  });
}

async function taking() {
  console.log('# 2. a screenshot takes the place of an image');
  await withProject(async (app) => {
    const { upload, deviate, accept, topic, text, image, comments, send, fresh, ok } = app;
    const swapped = (from, to) => text => text.replace(`[list.png](${from})`, `[${path.basename(to)}](${to})`).replace(`[list.png](./${from})`, `[${path.basename(to)}](${to})`);

    await check('the reference leads to the new file and the decision is entered, in one new version; nothing else changes', async () => {
      const shot = await upload('list-built.png');
      const { id, question, version } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      const answer = await accept(question, [{ of: LIST, path: shot }]);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.deepEqual([answer.body.version, answer.body.images, answer.body.warnings, answer.body.repeated], [version + 1, [{ of: LIST, path: shot }], [], undefined]);
      const now = text();
      const [head, decision] = now.split(/(?=\n\n### Accepted as built)/);
      assert.equal(`${head}\n`, swapped(LIST, shot)(LOANS));
      assert.match(decision, new RegExp(`### Accepted as built in ${id}: Lend a tool\\n\\n\\d{4}-\\d\\d-\\d\\d, user\\. What ${id} built counts`));
      const page = await topic();
      assert.deepEqual([page.version, page.deviations, page.images.map(entry => entry.path), page.warnings], [version + 1, [], [shot, PAGE, LIST], []]);
      assert.equal(fs.readFileSync(path.join(app.design, LIST)).equals(RED), true, 'the old file stays');
      const old = await topic(`?version=${version}`);
      assert.deepEqual([old.content, old.images.map(entry => [entry.path, entry.replaced])], [LOANS, [[LIST, false], [PAGE, null]]]);
      assert.equal((await image(LIST)).body.contentBase64, RED.toString('base64'));
      const { changes } = await ok('GET', `/projects/p/design/D-001/changes?from=${version}`);
      assert.deepEqual(changes.find(({ id: part }) => part === 'list').images, { before: [{ name: 'list.png', path: LIST }], after: [{ name: 'list-built.png', path: shot }] });
      const said = (await comments(id)).filter(({ kind }) => kind === 'answer');
      assert.equal(said.length, 1);
      assert.ok(said[0].message.includes(`In the place of the image ${LIST} it has the screenshot ${shot}.`));
    });
    await check('decisions keep the image they were made about, and if only they show it there is nothing to take', async () => {
      await fresh();
      const shot = await upload('kept-decision.png');
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      assert.equal((await accept(question, [{ of: LIST, path: shot }])).status, 200);
      assert.ok(text().includes('We chose this one.\n\n- drawing: [list.png](assets/D-001/list.png)\n'), text());
      const page = await topic();
      const imagesOf = wanted => page.elements.find(({ id }) => id === wanted).references.map(reference => reference.path);
      assert.deepEqual([imagesOf('list'), imagesOf('loan'), imagesOf('this-drawing')], [[shot], [shot], [LIST]]);
      // The next result is compared with the image that only the decision shows now.
      const { question: next } = await deviate([{ path: await upload('kept-decision-2.png', GREEN), of: LIST, note: 'x' }]);
      const [{ screenshots: [seen] }] = await app.deviations();
      assert.deepEqual([seen.title, seen.changed, seen.places, seen.usable], ['This drawing', false, [], false]);
      const refused = await accept(next, [{ of: LIST, path: seen.path }]);
      assert.deepEqual([refused.status, refused.body.code], [409, 'SCREENSHOT_NOT_USABLE']);
      assert.match(refused.body.error, /Only decisions of the topic still show the image/);
    });
    await check('nothing but the links may be different: every other difference is noticed', async () => {
      const [{ parseTopic }, { onlyImages, withImages }] = await Promise.all([import('./design-format.mjs'), import('./design-entries.mjs')]);
      const whole = `${LOANS}\n## Assumptions\n\n- 2026-03-10, planner: One each.\n`;
      const newPath = written => ({ [LIST]: 'assets/D-001/x.png', [`./${LIST}`]: 'assets/D-001/x.png' })[written];
      const before = parseTopic(whole);
      const swappedText = withImages(before, whole, newPath);
      const says = changed => onlyImages(before, parseTopic(changed), newPath);
      assert.equal(says(swappedText), true);
      for (const [from, to] of [
        ['# Loans', '# Loan'], ['which tool is out', 'which tool is in'], ['## Decisions', '## Limits'], ['### Counter only', '### Counter'],
        ['No loans by mail', 'Loans by mail'], ['One tool, one member', 'Two tools'], ['One each', 'Two each'], ['[Loan](#loan)', '[Loan](#list)'],
        ['screens/loan page.png', 'screens/other.png'], ['- drawing: [x.png](assets/D-001/x.png)', ''], ['- drawing: [list.png]', '- picture: [list.png]'],
        ['We chose this one.\n\n- drawing: [list.png](assets/D-001/list.png)', 'We chose this one.\n\n- drawing: [x.png](assets/D-001/x.png)'], ['One tool', '![a](b.png) One tool'],
      ]) {
        assert.ok(swappedText.includes(from), from);
        assert.equal(says(swappedText.replace(from, to)), false, `${from} -> ${to}`);
      }
      assert.equal(says(whole), false, 'nothing was replaced');
    });
    await check('without a choice it is what it was: only the decision', async () => {
      await fresh();
      const shot = await upload('unused.png');
      for (const images of [undefined, []]) {
        const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
        const before = text();
        const { body } = await accept(question, images);
        assert.deepEqual([body.images, body.warnings], [[], []]);
        assert.ok(text().startsWith(before.trimEnd()) && !text().includes(shot));
      }
    });
    await check('several images at once; the words and the title of a link stay, a path with odd characters is written so that it leads there', async () => {
      await fresh();
      const odd = 'assets/D-001/page (50%) é.png';
      fs.writeFileSync(path.join(app.design, odd), GREEN);
      const shot = await upload('both.png');
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }, { path: odd, of: PAGE, note: 'y' }]);
      const answer = await accept(question, [{ of: PAGE, path: odd }, { of: LIST, path: shot }]);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.ok(text().includes('- file: [the page, *drawn*](assets/D-001/page%20%2850%25%29%20%C3%A9.png "As agreed")'), text());
      assert.deepEqual((await topic()).images.map(entry => entry.path), [shot, odd, LIST]);
    });
    await check('CRLF, a byte order mark and everything beside the link stay as they are', async () => {
      await fresh();
      const windows = `\uFEFF${LOANS.replace(/\n/g, '\r\n')}`;
      fs.writeFileSync(app.file, windows);
      const shot = await upload('windows.png');
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      assert.equal((await accept(question, [{ of: LIST, path: shot }])).status, 200);
      const [head] = text().split(/(?=\r\n\r\n### Accepted as built)/);
      assert.equal(`${head}\r\n`, swapped(LIST, shot)(windows));
    });
    await check('a request that makes no sense is refused, and nothing is written', async () => {
      await fresh();
      const [shot, other] = [await upload('sense.png'), await upload('else.png')];
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      const before = text();
      const pair = { of: LIST, path: shot, sha256: sha256(BLUE) };
      for (const [images, status, code] of [
        ['x', 400, 'ANSWER_INVALID'], [[null], 400, 'ANSWER_INVALID'], [[{ of: LIST }], 400, 'ANSWER_INVALID'], [[pair, { of: LIST, path: other }], 400, 'ANSWER_INVALID'],
        [[{ of: LIST, path: other }], 409, 'SCREENSHOT_NOT_USABLE'], [[{ of: PAGE, path: shot }], 409, 'SCREENSHOT_NOT_USABLE'], [[{ of: LIST, path: '../../x.png', sha256: sha256(BLUE) }], 409, 'SCREENSHOT_NOT_USABLE'],
        [[{ of: LIST, path: shot, sha256: '' }], 400, 'ANSWER_INVALID'], [[{ of: LIST, path: shot, sha256: sha256(GREEN) }], 409, 'SCREENSHOT_NOT_USABLE'],
      ]) {
        const answer = await accept(question, images);
        assert.deepEqual([answer.status, answer.body.code], [status, code], JSON.stringify(images));
      }
      assert.equal((await send({ kind: 'reopen', target: question, text: 'No.', images: [pair] })).body.code, 'ANSWER_INVALID');
      fs.writeFileSync(path.join(app.design, shot), GREEN);
      const replaced = await accept(question, [pair]);
      assert.deepEqual([replaced.status, replaced.body.code], [409, 'SCREENSHOT_NOT_USABLE'], 'nobody has seen this image');
      assert.equal((await app.deviations())[0].screenshots[0].usable, false);
      fs.rmSync(path.join(app.design, shot));
      assert.match((await accept(question, [pair])).body.error, /there is no such file/);
      assert.equal(text(), before);
      assert.equal((await app.deviations()).length, 1);
    });
  });
}

async function once() {
  console.log('# 3. once, whatever happens in between');
  await withProject(async (app) => {
    const { upload, deviate, accept, topic, text, send, fresh } = app;
    const count = pattern => (text().match(pattern) || []).length;

    await check('sent again, also at the same time and with the old revision, nothing is entered twice', async () => {
      const shot = await upload('again.png');
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      const images = [{ of: LIST, path: shot }];
      const request = { kind: 'accept', target: question, expectedRevision: (await topic()).revision, images: app.seen(images) };
      const answers = await Promise.all([send(request), send(request), send(request)]);
      assert.deepEqual(answers.map(({ status, body }) => [status, body.images, body.warnings]), Array(3).fill([200, images, []]));
      assert.equal(new Set(answers.map(({ body }) => body.version)).size, 1);
      assert.deepEqual([count(/### Accepted as built/g), count(/again\.png\)/g)], [1, 2], 'one decision, and the two references of the old image');
      const asked = await send({ ...request, ask: true });
      assert.deepEqual([asked.status, asked.body.images], [200, images]);
    });
    await check('two windows: the first choice counts, and the second one is told so', async () => {
      await fresh();
      const shot = await upload('window.png');
      const pair = { of: LIST, path: shot };
      for (const [first, second, words] of [[[], [pair], /accepted before, without new images/], [[pair], [], /accepted before, with a new image/]]) {
        await fresh();
        const { question } = await deviate([{ ...pair, note: 'x' }]);
        assert.equal((await accept(question, first)).status, 200);
        const before = text();
        const late = await accept(question, second);
        assert.deepEqual([late.status, late.body.repeated, late.body.images], [200, true, first]);
        has(late.body.warnings, words);
        assert.equal(text(), before);
      }
    });
    await check('a topic that changed meanwhile is not written over', async () => {
      await fresh();
      const shot = await upload('meanwhile.png');
      const { question } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      const { revision } = await topic();
      fs.writeFileSync(app.file, `${LOANS}\nOne more line.\n`);
      const answer = await send({ kind: 'accept', target: question, expectedRevision: revision, images: app.seen([{ of: LIST, path: shot }]) });
      assert.deepEqual([answer.status, answer.body.code], [409, 'TOPIC_REVISION_CONFLICT']);
      assert.equal(text(), `${LOANS}\nOne more line.\n`);
      const asked = await send({ kind: 'accept', target: question, images: app.seen([{ of: LIST, path: shot }]), ask: true });
      assert.equal(asked.body.code, 'NOT_ENTERED');
    });
    await check('a table of answers from before is extended, and its answers still count', async () => {
      await fresh();
      const { question } = await deviate(undefined);
      const { revision } = await topic();
      assert.equal((await accept(question)).status, 200);
      app.run('ALTER TABLE design_answers DROP COLUMN images');
      assert.equal((await send({ kind: 'accept', target: question, expectedRevision: revision })).body.repeated, true);
      const shot = await upload('table.png');
      const { question: next } = await deviate([{ path: shot, of: LIST, note: 'x' }]);
      assert.deepEqual((await accept(next, [{ of: LIST, path: shot }])).body.images, [{ of: LIST, path: shot }]);
    });
  });

  const faultFile = path.join(process.env.TMPDIR || require('node:os').tmpdir(), `flowboard-shot-fault-${process.pid}`);
  await check('the answer on the task fails after the file was written: sent again, with other images too, the first choice stays and the task gets its answer', async () => {
    await withProject(async (app) => {
      const shot = await app.upload('fault.png');
      const { id, question } = await app.deviate([{ path: shot, of: LIST, note: 'x' }]);
      app.run("CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.type = 'comment_added' BEGIN SELECT RAISE(ABORT, 'refused'); END");
      const first = await app.accept(question, [{ of: LIST, path: shot }]);
      assert.deepEqual([first.status, first.body.code], [503, 'ANSWER_NOT_SAVED']);
      app.run('DROP TRIGGER refuse');
      const written = app.text();
      assert.ok(written.includes(`](${shot})`));
      const second = await app.accept(question, []);
      assert.deepEqual([second.status, second.body.repeated, second.body.images], [200, true, [{ of: LIST, path: shot }]]);
      has(second.body.warnings, /accepted before, with a new image/);
      assert.deepEqual([app.text(), await app.deviations()], [written, []]);
      assert.equal((await app.comments(id)).filter(({ kind }) => kind === 'answer').length, 1);
    }, { faultFile });
  });
}

async function keeping() {
  console.log('# 4. nothing gets lost without a word');
  await withProject(async (app) => {
    const { upload, deviate, deviation, act, ok, tasks, image, comments, fresh, start } = app;
    const pair = async name => ({ path: await upload(name), of: LIST, note: 'x' });

    await check('opened again the deviation keeps its screenshots; completed again without them, their names are said', async () => {
      const shot = await pair('reopened.png');
      const { id, question, version } = await deviate([shot]);
      await ok('POST', `${tasks}/${id}/reject`, { actor: 'user', reason: 'again' });
      assert.equal((await deviation(question)).screenshots.length, 1);
      await act(id, 'claim');
      const again = await act(id, 'complete', { design: { result: 'deviates', version, note: 'Still.' } });
      assert.equal(again.warnings.length, 1);
      has(again.warnings, /The earlier question had a screenshot that this one does not have: assets\/D-001\/reopened\.png\..* add them: POST/);
      assert.notEqual(again.question.id, question);
      assert.equal((await app.add(id, [shot])).status, 200);
      assert.equal((await deviation(again.question.id)).screenshots.length, 1);
    });
    await check('in the trash and restored, and under another parent, they are still there', async () => {
      await fresh();
      const { id, question } = await deviate([await pair('trash.png')]);
      await ok('PUT', `${tasks}/${id}`, { trashedAt: new Date().toISOString() });
      assert.deepEqual([(await deviation(question)).screenshots.length, (await image('assets/D-001/trash.png')).status], [1, 200]);
      await ok('PUT', `${tasks}/${id}`, { trashedAt: null });
      const { task: parent } = await ok('POST', tasks, { title: 'Parent', status: 'open' });
      await ok('POST', `${tasks}/${id}/parent`, { parentId: parent.id });
      const moved = await deviation(question);
      assert.deepEqual([moved.screenshots.length, moved.task.id.startsWith(`${parent.id}-`)], [1, true]);
      const more = await app.add(moved.task.id, [await pair('trash-2.png')]);
      assert.equal(more.body.screenshots.length, 2);
    });
    await check('a task deleted for good leaves the files, and one that moves to another project says where they are', async () => {
      await fresh();
      const shot = await pair('moved.png');
      const { id } = await deviate([shot]);
      const { task } = await ok('POST', `${tasks}/${id}/move`, { toProject: 'other' });
      const said = await comments(task.id, 'other');
      assert.ok(said.some(({ message }) => message.includes(`The open deviation of ${id} from D-001 is not shown in this project. Its screenshots stay in project "p": design/${shot.path}.`)), JSON.stringify(said));
      const gone = await deviate([shot]);
      await ok('PUT', `${tasks}/${gone.id}`, { trashedAt: new Date().toISOString() });
      await app.api('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' });
      assert.ok(fs.existsSync(path.join(app.design, shot.path)));
    });
    await check('an export takes the images along and says that the deviation stays; an import has them', async () => {
      await fresh();
      await deviate([await pair('exported.png')]);
      const { body: exported } = await app.api('GET', '/projects/p/export');
      const bundle = typeof exported === 'string' ? JSON.parse(exported) : exported;
      const { message } = bundle.manifest.warnings.find(({ code }) => code === 'DESIGN_DEVIATIONS_LEFT_OUT');
      assert.match(message, /^1 open deviation from the design with screenshots stays in this project\. The screenshot comes along as an image in design\/assets\//);
      assert.ok(bundle.designImages.images.some(({ path: file }) => file === 'design/assets/D-001/exported.png'));
      assert.ok(!JSON.stringify(bundle.history || {}).includes('exported.png'), 'results stay behind as before');
      const response = await fetch(`${app.base}/api/projects/import?targetName=copy`, {
        method: 'POST', headers: { 'Content-Type': 'application/vnd.flowboard.project+json' }, body: JSON.stringify(bundle),
      });
      assert.ok(response.ok, await response.text());
      const copy = path.join(app.projectsDir, 'copy', 'design');
      assert.equal(fs.readFileSync(path.join(copy, 'assets/D-001/exported.png')).equals(BLUE), true);
    });
    await check('stopped before the question was written, it is asked at the next start and says that screenshots have to be added again', async () => {
      await fresh();
      const { id, version } = await start();
      app.run("CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.type = 'comment_added' BEGIN SELECT RAISE(ABORT, 'refused'); END");
      const shot = await pair('stopped.png');
      const done = await act(id, 'complete', { design: { result: 'deviates', version, note: 'x', screenshots: [shot] } });
      app.run('DROP TRIGGER refuse');
      has(done.warnings, /Name the screenshots in it: design\/assets\/D-001\/stopped\.png/);
      const copy = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flowboard-shot-restart-'));
      fs.cpSync(path.dirname(app.projectsDir), copy, { recursive: true });
      try {
        await withProject(async (next) => {
          for (let i = 0; i < 100 && !(await next.deviations()).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
          assert.match((await next.comments(id)).at(-1).message, /they have to be added again/);
          assert.equal((await next.add(id, [shot])).status, 200);
          assert.equal((await next.deviations())[0].screenshots.length, 1);
        }, { restartFrom: copy });
      } finally { fs.rmSync(copy, { recursive: true, force: true }); }
    });
    await check('a restart knows them again, also those that came later', async () => {
      await fresh();
      const { id, question } = await deviate([await pair('kept.png')]);
      await app.add(id, [await pair('kept-later.png')]);
      const copy = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flowboard-shot-restart-'));
      fs.cpSync(path.dirname(app.projectsDir), copy, { recursive: true });
      const before = await deviation(question);
      assert.deepEqual(before.screenshots?.map(({ path: file, agent }) => [file, agent]), [['assets/D-001/kept.png', AGENT], ['assets/D-001/kept-later.png', AGENT]]);
      try {
        await withProject(async next => assert.deepEqual(await next.deviation(question), before), { restartFrom: copy });
      } finally { fs.rmSync(copy, { recursive: true, force: true }); }
    });
  });
}

(async () => {
  for (const part of [sending, taking, once, keeping]) await part();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
