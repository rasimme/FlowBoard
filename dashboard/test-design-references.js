'use strict';

/**
 * T-543-4: the reference from a task to a design topic: what is stored, what a
 * request may ask for, what subtasks inherit, and that no way of changing,
 * moving or deleting tasks loses it silently.
 *
 * Run: node test-design-references.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { NO_TASK_REFERENCES } = require('./design-versions.js');
const { createReferenceIndex, createReferenceRequests, ownReference, referencePatch, visibleReference } = require('./design-references.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}
const has = (warnings, pattern) => (warnings || []).some(warning => pattern.test(warning));
const preload = pathToFileURL(path.join(__dirname, 'test-support', 'hzl-fault-preload.mjs')).href;

const LOANS = '# Loans\n\nWho has what.\n\n## Parts\n\n### Loan\n\n### Tool\n';

/**
 * A dashboard with the projects `p` and `other`. `p` has the topics D-001, at
 * version 3 (the element "tool" only since version 2), and D-002.
 */
async function withProject(fn, { restartFrom } = {}) {
  const faults = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-reference-faults-'));
  const faultFile = path.join(faults, 'armed');
  try {
    await withIsolatedDashboard(async server => {
      const { api, projectsDir } = server;
      const context = path.join(projectsDir, 'p', 'context');
      const tasks = '/projects/p/tasks';
      const ok = async (method, url, body) => {
        const answer = await api(method, url, body);
        assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
        return answer.body;
      };
      const app = {
        ...server, context, ok, tasks,
        topic: (id, query = '') => ok('GET', `/projects/p/design/${id}${query}`),
        create: async (title, more = {}) => ok('POST', tasks, { title, ...more }),
        put: (id, body) => ok('PUT', `${tasks}/${id}`, body),
        design: async (id, project = 'p') => (await ok('GET', `/projects/${project}/tasks/${id}`)).task.design,
        stored: id => {
          const db = new DatabaseSync(server.cacheDbPath, { readOnly: true });
          try {
            return JSON.parse(db.prepare("SELECT metadata FROM tasks_current WHERE json_extract(metadata, '$.flowboard.id') = ?").get(id).metadata).flowboard;
          } finally { db.close(); }
        },
        sql: (file, statement) => { const db = new DatabaseSync(file); try { db.exec(statement); } finally { db.close(); } },
        change: async (id, content) => {
          const { revision } = await app.topic(id);
          return (await ok('PUT', `/projects/p/design/${id}`, { content, expectedRevision: revision })).version;
        },
        trash: id => app.put(id, { trashedAt: new Date().toISOString() }),
        emptyTrash: () => ok('DELETE', `${tasks}/trash`, { confirmation: 'empty-trash' }),
        arm: fault => fs.writeFileSync(faultFile, fault),
      };
      if (!restartFrom) {
        for (const name of ['p', 'other']) await ok('POST', '/projects', { name });
        await ok('POST', '/projects/p/design', { title: 'Loans', content: '# Loans\n\n## Parts\n\n### Loan\n' });
        await app.change('D-001', LOANS);
        await app.change('D-001', `${LOANS}\nA thing.\n`);
        await ok('POST', '/projects/p/design', { title: 'Members' });
      }
      await fn(app);
    }, {
      prefix: 'flowboard-references-',
      env: { NODE_OPTIONS: `--import ${preload}`, FLOWBOARD_TEST_FAULT_FILE: faultFile },
      prepare: paths => { if (restartFrom) fs.cpSync(restartFrom, paths.tempRoot, { recursive: true }); },
    });
  } finally {
    fs.rmSync(faults, { recursive: true, force: true });
  }
}

async function units() {
  console.log('# 1. the stored value and the index');
  await check('a new reference replaces the old one as a whole, whatever that had', () => {
    const old = { topic: 'D-001', version: 2, element: 'loan', pinned: true, later: 'field' };
    assert.deepEqual(referencePatch(old, { topic: 'D-002', version: 1 }),
      { topic: 'D-002', version: 1, pinned: false, element: undefined, later: undefined });
    assert.equal(referencePatch(old, null), undefined);
  });
  await check('an inherited reference names the parent and is not pinned for the subtask', () => {
    const parent = { id: 'T-001', design: { topic: 'D-001', version: 2, element: 'loan', pinned: true } };
    assert.deepEqual(visibleReference(null, parent), { topic: 'D-001', version: 2, element: 'loan', pinned: false, inheritedFrom: 'T-001' });
    assert.deepEqual(visibleReference(parent.design, { id: 'T-9', design: { topic: 'D-009', version: 1 } }), parent.design);
    assert.equal(visibleReference(null, null), null);
    for (const broken of [undefined, null, 'D-001', [], {}, { topic: 5 }, { topic: '' }]) assert.equal(ownReference(broken), null);
  });
  await check('the index answers the three questions of the versions, per project', () => {
    const index = createReferenceIndex();
    const { topicIds, highestVersion, holdsVersion } = index.questions;
    assert.deepEqual(Object.keys(index.questions), Object.keys(NO_TASK_REFERENCES));
    assert.deepEqual([topicIds('p'), highestVersion('p', 'D-001'), holdsVersion('p', 'D-001', 1)], [[], 0, false]);
    index.set('a', 'p', { topic: 'D-001', version: 2 });
    index.set('b', 'p', { topic: 'D-001', version: 5 });
    index.set('c', 'p', { topic: 'D-001', version: 5 });
    index.set('d', 'q', { topic: 'D-001', version: 9 });
    index.set('e', 'p', { topic: 'D-007', version: null });
    assert.deepEqual([topicIds('p'), highestVersion('p', 'D-001'), highestVersion('p', 'D-007')], [['D-001', 'D-007'], 5, 0]);
    index.remove('b');
    assert.ok(holdsVersion('p', 'D-001', 5), 'another task still holds it');
    index.set('c', 'p', null);
    assert.deepEqual([highestVersion('p', 'D-001'), holdsVersion('p', 'D-001', 5)], [2, false]);
    index.set('a', 'q', { topic: 'D-001', version: 2 });
    index.remove('e');
    assert.deepEqual([topicIds('p'), highestVersion('q', 'D-001')], [[], 9]);
  });
  await check('and as fast with thousands of tasks', () => {
    const index = createReferenceIndex();
    for (let i = 0; i < 20000; i++) index.set(`t${i}`, 'p', { topic: 'D-001', version: 1 + (i % 20) });
    const from = performance.now();
    for (let i = 0; i < 10000; i++) {
      index.questions.highestVersion('p', 'D-001');
      index.questions.holdsVersion('p', 'D-001', 21);
      index.questions.topicIds('p');
    }
    const took = performance.now() - from;
    assert.ok(took < 500, `${Math.round(took)} ms for 10000 texts`);
  });
  await check('a topic that is not interpreted in time does not keep the task waiting', async () => {
    const { fromBody } = createReferenceRequests({
      reader: { identify: async id => ({ id: 'D-001', version: 3, gone: false }), elementIds: () => new Promise(() => {}) },
      versions: {}, projectFound: () => true, checkMs: 50,
    });
    const req = { params: { name: 'p' }, body: { title: 'x', design: { topic: 'D-001', element: 'loan' } } };
    await fromBody()(req, null, () => {});
    assert.deepEqual(req.taskDesign.fields(req.body), { design: { topic: 'D-001', version: 3, pinned: false } });
    assert.ok(has(req.taskDesign.answer().warnings, /cannot be checked/));
    assert.deepEqual(req.taskDesign.fields(req.body, { topic: 'D-001', version: 2, element: 'loan' }),
      { design: { topic: 'D-001', version: 2, element: 'loan', pinned: false } }, 'an element it already had stays');
  });
  await check('the version is settled on what the task refers to when it is written', async () => {
    const { fromBody } = createReferenceRequests({
      reader: { identify: async () => ({ id: 'D-001', version: 3, gone: false }) }, versions: {}, projectFound: () => true,
    });
    const req = { params: { name: 'p' }, body: { design: { topic: 'D-001' } } };
    await fromBody(() => null)(req, null, () => {});
    assert.equal(req.taskDesign.fields(req.body, { topic: 'D-001', version: 2 }).design.version, 2);
  });
}

async function requests() {
  console.log('# 2. creating and changing');
  await withProject(async app => {
    const { create, put, design, topic, ok, tasks, stored } = app;
    await check('a task without design has null and an answer without warnings', async () => {
      const body = await create('Plain');
      assert.equal(body.task.design, null);
      assert.ok(!('warnings' in body) && !('design' in stored(body.task.id)));
      assert.ok(!('warnings' in await put(body.task.id, { title: 'Still plain' })));
    });
    await check('create: without version the current one, read and list agree', async () => {
      const { task, warnings } = await create('One', { design: { topic: 'D-1' } });
      assert.deepEqual([task.design, warnings], [{ topic: 'D-001', version: 3, pinned: false }, []]);
      assert.deepEqual(await design(task.id), task.design);
      assert.deepEqual((await ok('GET', tasks)).tasks.find(t => t.id === task.id).design, task.design);
      assert.deepEqual((await create('Two', { design: { topic: 'D-001', version: 2, element: 'tool' } })).task.design,
        { topic: 'D-001', version: 2, element: 'tool', pinned: false });
    });
    await check('the current version is that of the file, also if nobody has read the edit yet', async () => {
      fs.appendFileSync(path.join(app.context, 'D-002-members.md'), '\nEdited by hand.\n');
      assert.equal((await create('After an edit', { design: { topic: 'D-002' } })).task.design.version, 2);
      // Now a task holds on to it, so the next edit is a version of its own at once.
      fs.appendFileSync(path.join(app.context, 'D-002-members.md'), '\nAnd again.\n');
      assert.equal((await topic('D-002')).version, 3);
      assert.match((await topic('D-002', '?version=2')).content, /Edited by hand\.\n$/);
    });
    await check('several at once: parent and each subtask, warnings name the item', async () => {
      const body = await ok('POST', tasks, {
        parent: { title: 'Parent', design: { topic: 'D-001', version: 1 } },
        subtasks: [{ title: 'Inherits' }, { title: 'Own', design: { topic: 'D-002', version: 77 } }, { title: 'Null', design: null }],
      });
      const { id } = body.parent;
      assert.deepEqual(body.parent.design, { topic: 'D-001', version: 1, pinned: false });
      const inherited = { topic: 'D-001', version: 1, pinned: false, inheritedFrom: id };
      assert.deepEqual(body.subtasks.map(t => t.design), [inherited, { topic: 'D-002', version: 3, pinned: false }, inherited]);
      assert.equal(body.warnings.length, 1);
      assert.match(body.warnings[0], /^Subtask 2: D-002 has no version 77/);
      const refused = await app.api('POST', tasks, { parent: { title: 'x', design: { topic: 'D-001' } }, subtasks: 'none' });
      assert.equal(refused.status, 400);
    });

    const { id } = (await create('Changing', { design: { topic: 'D-001', version: 2, element: 'loan' } })).task;
    await check('the same topic without version keeps the stored one', async () => {
      assert.deepEqual((await put(id, { design: { topic: 'D-001', element: 'tool' } })).task.design, { topic: 'D-001', version: 2, element: 'tool', pinned: false });
      assert.equal((await put(id, { title: 'Changed' })).task.design.element, 'tool', 'another change leaves it alone');
    });
    await check('a new reference replaces the old one whole: element and pinned go', async () => {
      assert.deepEqual((await put(id, { design: { topic: 'D-001' } })).task.design, { topic: 'D-001', version: 2, pinned: false });
      app.sql(app.cacheDbPath, `UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.design', json('{"topic":"D-001","version":2,"element":"loan","pinned":true}')) WHERE json_extract(metadata, '$.flowboard.id') = '${id}'`);
      assert.equal((await put(id, { title: 'Pinned' })).task.design.pinned, true);
      const { task } = await put(id, { design: { topic: 'D-002', pinned: true, inheritedFrom: 'T-001' } });
      assert.deepEqual(task.design, { topic: 'D-002', version: 3, pinned: false });
      assert.deepEqual(stored(id).design, task.design);
    });
    await check('a version is moved to on purpose, forward and back', async () => {
      assert.equal((await put(id, { design: { topic: 'D-001', version: 1 } })).task.design.version, 1);
      assert.equal((await put(id, { design: { topic: 'D-001', version: 3 } })).task.design.version, 3);
    });
    await check('a version that does not exist: the current one, a notice, and the count does not rise', async () => {
      for (const version of [4, 999999, Number.MAX_SAFE_INTEGER, 1e300, 0, -1, 1.5, '3', {}, true]) {
        const { task, warnings } = await create('Too high', { design: { topic: 'D-001', version } });
        assert.equal(task.design.version, 3, String(version));
        assert.ok(has(warnings, /version/), String(version));
      }
      assert.equal((await put(id, { design: { topic: 'D-001', version: 500 } })).task.design.version, 3);
      assert.equal(await app.change('D-001', `${LOANS}\nFour.\n`), 4);
    });
    await check('a version is held from the PUT that names it until the one that lets it go', async () => {
      const { id: held } = (await create('Holds')).task;
      const made = await ok('POST', '/projects/p/design', { title: 'Edited' });
      const edit = async text => {
        fs.writeFileSync(path.join(app.projectsDir, 'p', made.file), `# Edited\n\n${text}\n`);
        return (await topic(made.id)).version;
      };
      assert.deepEqual([await edit('a'), await edit('b')], [2, 2], 'edits in a row are one version');
      await put(held, { design: { topic: made.id } });
      assert.deepEqual([await edit('c'), await edit('d')], [3, 3], 'but not one a task refers to');
      await put(held, { design: { topic: made.id, version: 3 } });
      await put(held, { design: null });
      assert.equal(await edit('e'), 3);
    });
    await check('null removes it', async () => {
      const { task, warnings } = await put(id, { design: null });
      assert.deepEqual([task.design, warnings], [null, []]);
      assert.ok(!('design' in stored(id)));
    });
    await check('unknown topic, unknown element, wrong form: saved, with warnings', async () => {
      const wrong = [{ topic: 'D-404' }, { topic: 'loans' }, { topic: ['D-001'] }, {}, 'D-001', 5, [], true];
      for (const value of wrong) {
        const { task, warnings } = await create('Wrong', { design: value });
        assert.deepEqual([task.title, task.design], ['Wrong', null], JSON.stringify(value));
        assert.ok(has(warnings, /^design was not used: /), JSON.stringify(value));
      }
      await put(id, { design: { topic: 'D-001', version: 2 } });
      for (const value of wrong) {
        const { task, warnings } = await put(id, { title: 'Kept', design: value });
        assert.deepEqual([task.title, task.design], ['Kept', { topic: 'D-001', version: 2, pinned: false }], JSON.stringify(value));
        assert.equal(warnings.length, 1);
      }
      for (const element of ['nowhere', 'Loan', '', 5, {}]) {
        const { task, warnings } = await put(id, { design: { topic: 'D-001', element } });
        assert.deepEqual(task.design, { topic: 'D-001', version: 2, pinned: false }, String(element));
        assert.ok(has(warnings, /element/), String(element));
      }
      const early = await create('Not there yet', { design: { topic: 'D-001', version: 1, element: 'tool' } });
      assert.ok(has(early.warnings, /no element "tool" in version 1/));
    });
    await check('a topic no task may count: an unknown number is not reserved', async () => {
      await create('Typo', { design: { topic: 'D-900' } });
      assert.equal((await ok('POST', '/projects/p/design', { title: 'Next' })).id, 'D-004');
    });
    await check('a request that is refused changes nothing', async () => {
      const refused = await app.api('PUT', `${tasks}/${id}`, { design: null, status: 'nonsense' });
      assert.equal(refused.status, 400);
      assert.equal((await design(id)).topic, 'D-001');
      assert.equal((await app.api('PUT', `${tasks}/T-999`, { design: { topic: 'D-001' } })).status, 404);
      assert.equal((await app.api('POST', '/projects/nothing/tasks', { title: 'x', design: { topic: 'D-001' } })).status, 404);
    });
    await check('the spec link is another thing: neither touches the other', async () => {
      const { task } = await create('Both', { spec: '# Spec', design: { topic: 'D-001' } });
      const { specFile } = task;
      assert.match(specFile, /^specs\//);
      for (const value of [{ topic: 'D-002' }, { topic: 'D-404' }, null]) assert.equal((await put(task.id, { design: value })).task.specFile, specFile);
      await put(task.id, { design: { topic: 'D-001' } });
      const unlinked = (await put(task.id, { specFile: null })).task;
      assert.deepEqual([unlinked.specFile, unlinked.design.topic], [null, 'D-001']);
      const linked = (await put(task.id, { specFile: 'context/D-002-members.md' })).task;
      assert.deepEqual([linked.specFile, linked.design.topic], ['context/D-002-members.md', 'D-001']);
    });
  });
}

async function family() {
  console.log('# 3. what subtasks inherit, and when it becomes their own');
  await withProject(async app => {
    const { create, put, design, ok, tasks, stored } = app;
    const LOAN = { topic: 'D-001', version: 2, element: 'loan', pinned: false };
    const parentWith = async (value = LOAN) => (await create('Parent', { design: value })).task.id;
    const child = async (parentId, more) => (await create('Child', { parentId, ...more })).task.id;

    await check('a subtask shows the reference of its parent, follows it, and inherits again after null', async () => {
      const parent = await parentWith();
      const sub = await child(parent);
      const inherited = { ...LOAN, inheritedFrom: parent };
      assert.deepEqual(await design(sub), inherited);
      assert.ok(!('design' in stored(sub)));
      await put(parent, { design: { topic: 'D-002' } });
      assert.deepEqual(await design(sub), { topic: 'D-002', version: 1, pinned: false, inheritedFrom: parent });
      await put(sub, { design: { topic: 'D-001', version: 1 } });
      assert.deepEqual(await design(sub), { topic: 'D-001', version: 1, pinned: false });
      const { task } = await put(sub, { design: null });
      assert.deepEqual(task.design, { topic: 'D-002', version: 1, pinned: false, inheritedFrom: parent });
      await put(parent, { design: null });
      assert.equal(await design(sub), null);
    });
    await check('naming the inherited topic without a version stays with the version it showed', async () => {
      const sub = await child(await parentWith());
      assert.deepEqual((await put(sub, { design: { topic: 'D-001', element: 'tool' } })).task.design, { ...LOAN, element: 'tool' });
    });
    await check('another parent, or none: the inherited reference becomes its own', async () => {
      const [from, to] = [await parentWith(), await parentWith({ topic: 'D-002' })];
      const [moved, detached, own, none] = [await child(from), await child(from), await child(from, { design: { topic: 'D-002' } }), (await create('Free')).task.id];
      const reparent = async (id, parentId) => (await ok('POST', `${tasks}/${id}/parent`, { parentId })).task;
      const a = await reparent(moved, to);
      assert.deepEqual([a.parentId, a.design], [to, LOAN]);
      assert.deepEqual(stored(a.id).design, LOAN);
      assert.deepEqual((await reparent(detached, null)).design, LOAN);
      assert.equal((await reparent(own, null)).design.topic, 'D-002');
      const b = await reparent(none, from);
      assert.deepEqual(b.design, { ...LOAN, inheritedFrom: from }, 'without one it inherits from the new parent');
    });
    await check('a re-parent that fails leaves the reference inherited', async () => {
      const parent = await parentWith();
      const sub = await child(parent);
      for (const fault of ['setParent', 'metadata:1']) {
        app.arm(fault);
        assert.ok((await app.api('POST', `${tasks}/${sub}/parent`, { parentId: null })).status >= 400, fault);
        assert.deepEqual(await design(sub), { ...LOAN, inheritedFrom: parent }, fault);
        assert.ok(!('design' in stored(sub)), fault);
      }
    });
    await check('deleting the parent and keeping the subtasks: own, also for a trashed one', async () => {
      const parent = await parentWith();
      const [kept, trashed, own] = [await child(parent), await child(parent), await child(parent, { design: { topic: 'D-002' } })];
      await app.trash(trashed);
      await ok('DELETE', `${tasks}/${parent}?mode=keep-children`);
      assert.deepEqual([await design(kept), await design(trashed)], [LOAN, LOAN]);
      assert.equal((await design(own)).topic, 'D-002');
      assert.deepEqual(stored(kept).design, LOAN);
    });
    await check('emptying the trash: own before the parent is gone', async () => {
      const parent = await parentWith();
      const [kept, gone] = [await child(parent), await child(parent)];
      await app.trash(parent);
      await app.trash(gone);
      assert.deepEqual(await design(kept), { ...LOAN, inheritedFrom: parent }, 'a parent in the trash still counts');
      const { removed } = await app.emptyTrash();
      assert.ok(removed.includes(parent) && removed.includes(gone) && !removed.includes(kept));
      assert.deepEqual(await design(kept), LOAN);
    });

    await check('moved to another project: removed, with a line in the history', async () => {
      const parent = await parentWith();
      const [, second] = [await child(parent), await child(parent, { design: { topic: 'D-002' } })];
      const { task } = await ok('POST', `${tasks}/${parent}/move`, { toProject: 'other' });
      assert.equal(task.design, null);
      const there = (await ok('GET', '/projects/other/tasks')).tasks;
      assert.deepEqual(there.map(t => t.design), [null, null, null]);
      const { comments } = await ok('GET', `/projects/other/tasks/${task.id}/comments`);
      const text = comments.map(c => c.message).join('\n');
      assert.match(text, new RegExp(`design reference of ${parent} \\(D-001, version 2, element "loan"\\) was removed`));
      assert.match(text, new RegExp(`design reference of ${second} \\(D-002, version 1\\) was removed`));
      const plain = (await create('No topic')).task.id;
      const moved = (await ok('POST', `${tasks}/${plain}/move`, { toProject: 'other' })).task.id;
      assert.doesNotMatch(JSON.stringify((await ok('GET', `/projects/other/tasks/${moved}/comments`)).comments), /design reference/);
    });
    await check('a move that fails puts it back', async () => {
      const parent = await parentWith();
      const sub = await child(parent, { design: { topic: 'D-002' } });
      for (const fault of ['moveWithSubtasks', 'metadata:1', 'metadata:2']) {
        app.arm(fault);
        assert.ok((await app.api('POST', `${tasks}/${parent}/move`, { toProject: 'other' })).status >= 400, fault);
        assert.deepEqual([await design(parent), (await design(sub)).topic], [LOAN, 'D-002'], fault);
      }
    });

    await check('handoff and delegate pass it on, also from a subtask that inherits', async () => {
      const follow = async (kind, fromTaskId, more) => ok('POST', `/workflows/${kind}`, { project: 'p', fromTaskId, title: 'Next', agent: 'worker', ...more });
      const running = async id => { await ok('POST', `${tasks}/${id}/claim`, { agent: 'worker' }); return id; };
      const top = await running(await parentWith());
      assert.deepEqual((await follow('handoff', top)).followOnTask.design, LOAN);
      const sub = await running(await child(await parentWith()));
      assert.deepEqual((await follow('handoff', sub)).followOnTask.design, LOAN);
      const source = await parentWith();
      assert.deepEqual((await follow('delegate', source)).delegatedTask.design, { ...LOAN, inheritedFrom: source });
      assert.deepEqual((await follow('delegate', source, { noDepends: true })).delegatedTask.design, LOAN);
      const none = await running((await create('None')).task.id);
      assert.equal((await follow('handoff', none)).followOnTask.design, null);
    });
    await check('Specify creates tasks without a reference and links its spec as before', async () => {
      const { session } = await ok('POST', '/specify/sessions', { project: 'p', agentId: 'writer', origin: 'chat' });
      await ok('POST', `/specify/sessions/${session.id}/answer`, {
        action: 'proposal', summary: 's', specContent: '# Spec', taskStructure: 'Parent + subtasks',
        taskBreakdown: [{ title: 'Specified', role: 'parent' }, { title: 'Part', role: 'subtask', design: { topic: 'D-001', version: 99 } }],
      });
      const { createdTasks } = await ok('POST', `/specify/sessions/${session.id}/confirm`, { approved: true });
      const [parent, sub] = await Promise.all(createdTasks.map(async id => (await ok('GET', `${tasks}/${id}`)).task));
      assert.deepEqual([parent.design, sub.design, Boolean(parent.specFile)], [null, null, true]);
      await put(parent.id, { design: LOAN });
      assert.equal((await design(sub.id)).inheritedFrom, parent.id);
    });
    await check('claim, release, complete and approve leave it alone', async () => {
      const { id } = (await create('Life', { design: LOAN, status: 'open' })).task;
      for (const [action, body] of [['claim', { agent: 'w2' }], ['release', { agent: 'w2' }], ['claim', { agent: 'w2' }], ['checkpoint', { agent: 'w2', message: 'm' }], ['complete', { agent: 'w2' }], ['reject', { reason: 'r' }]]) {
        await ok('POST', `${tasks}/${id}/${action}`, body);
        assert.deepEqual(await design(id), LOAN, action);
      }
      await put(id, { status: 'done' });
      await put(id, { status: 'archived' });
      assert.deepEqual(await design(id), LOAN);
    });

    await check('deleting tasks touches neither topic, versions nor images', async () => {
      const image = path.join(app.context, 'design-assets', 'D-001', 'loan.png');
      fs.mkdirSync(path.dirname(image), { recursive: true });
      fs.writeFileSync(image, 'png');
      const before = await app.topic('D-001');
      const files = () => fs.readdirSync(app.context, { recursive: true }).sort();
      const listed = files();
      const [single, parent] = [await parentWith(), await parentWith()];
      await child(parent);
      const linked = await parentWith();
      await put(linked, { specFile: 'context/D-001-loans.md' });
      await ok('DELETE', `${tasks}/${single}`);
      await ok('DELETE', `${tasks}/${linked}`);
      await ok('DELETE', `${tasks}/${parent}?mode=all`, { confirmation: 'delete-task-cascade' });
      const thrown = await parentWith();
      await app.trash(thrown);
      await app.emptyTrash();
      assert.deepEqual(files(), listed);
      assert.deepEqual(await app.topic('D-001'), before);
      for (const version of [1, 2, 3]) await app.topic('D-001', `?version=${version}`);
    });
  });
}

async function outages() {
  console.log('# 4. a missing topic or missing versions never block a task');
  await withProject(async app => {
    const { create, put, sql, dbPath, context } = app;
    const { id } = (await create('Before', { design: { topic: 'D-001', version: 2, element: 'loan' } })).task;
    await check('a topic whose file is gone: its last version, with a notice', async () => {
      fs.rmSync(path.join(context, 'D-002-members.md'));
      const { task, warnings } = await create('Gone', { design: { topic: 'D-002' } });
      assert.deepEqual(task.design, { topic: 'D-002', version: 1, pinned: false });
      assert.ok(has(warnings, /file of D-002 is gone/));
    });
    await check('a file that cannot be read: the last version FlowBoard has', async () => {
      fs.renameSync(path.join(context, 'D-001-loans.md'), path.join(context, 'aside'));
      fs.writeFileSync(path.join(context, 'D-001-loans.md'), Buffer.alloc(6 * 1024 * 1024, 'x'));
      assert.equal((await create('Large', { design: { topic: 'D-001', element: 'loan' } })).task.design.version, 3);
      fs.renameSync(path.join(context, 'aside'), path.join(context, 'D-001-loans.md'));
    });
    await check('versions out of reach: saved with a notice, what the task had stays', async () => {
      sql(dbPath, 'ALTER TABLE design_versions RENAME TO aside; CREATE TABLE design_versions (something TEXT)');
      const made = await create('Meanwhile', { design: { topic: 'D-001', element: 'loan' } });
      assert.deepEqual(made.task.design, { topic: 'D-001', version: null, pinned: false });
      assert.ok(has(made.warnings, /version of D-001 is not known/) && has(made.warnings, /element "loan" cannot be checked/));
      const asked = await create('Asked', { design: { topic: 'D-001', version: 2 } });
      assert.equal(asked.task.design.version, null);
      assert.ok(has(asked.warnings, /version 2 cannot be checked/));
      const same = await put(id, { title: 'Same', design: { topic: 'D-001', element: 'loan' } });
      assert.deepEqual([same.task.title, same.task.design, same.warnings], ['Same', { topic: 'D-001', version: 2, element: 'loan', pinned: false }, []]);
      assert.equal((await create('Unknown', { design: { topic: 'D-404' } })).task.design, null);
      sql(dbPath, 'DROP TABLE design_versions; ALTER TABLE aside RENAME TO design_versions');
      await new Promise(resolve => setTimeout(resolve, 2100)); // the versions rest after a failure
      const later = await put(made.task.id, { design: { topic: 'D-001' } });
      assert.deepEqual([later.task.design.version, later.warnings], [3, []], 'the version is added later');
    });
  });
}

async function restarts() {
  console.log('# 5. restart, rebuild from the events, and the numbers of versions');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-references-kept-'));
  const names = ['parent', 'sub', 'archivedSub', 'trashed', 'deleted'];
  const ids = {};
  let before;
  const LOAN = { topic: 'D-001', version: 3, element: 'loan', pinned: false };
  const read = async app => Object.fromEntries(await Promise.all(names.map(async name => {
    const { status, body } = await app.api('GET', `${app.tasks}/${ids[name]}`);
    return [name, status === 200 ? body.task.design : status];
  })));
  // Versions are numbered above what any task refers to, once the table is lost.
  const countsOn = async app => {
    app.sql(app.dbPath, 'DROP TABLE design_versions');
    assert.equal((await app.topic('D-001')).version, 4);
    assert.equal((await app.topic('D-002')).version, 2, 'the trash counts');
    fs.rmSync(path.join(app.context, 'D-003-short.md'));
    assert.equal((await app.ok('POST', '/projects/p/design', { title: 'New' })).id, 'D-004', 'so does a deleted task');
  };
  try {
    await withProject(async app => {
      const { create, ok, tasks } = app;
      await ok('POST', '/projects/p/design', { title: 'Short' });
      const make = async (name, more) => { ids[name] = (await create(name, more)).task.id; };
      await make('parent', { design: { topic: 'D-001', element: 'loan' } });
      await make('sub', { parentId: ids.parent });
      await make('trashed', { design: { topic: 'D-002' } });
      await make('deleted', { design: { topic: 'D-003' } });
      // An archived subtask is not listed under its parent after a restart.
      await make('archivedSub', { parentId: ids.parent });
      await app.trash(ids.archivedSub);
      await app.trash(ids.trashed);
      await ok('DELETE', `${tasks}/${ids.deleted}`);
      before = await read(app);
      assert.deepEqual([before.parent, before.sub, before.archivedSub], [LOAN, { ...LOAN, inheritedFrom: ids.parent }, { ...LOAN, inheritedFrom: ids.parent }]);
      for (const name of ['projects', 'workspace', 'policy']) fs.cpSync(path.join(app.tempRoot, name), path.join(dir, name), { recursive: true });
      for (const [from, to] of [[app.dbPath, 'flowboard.db'], [app.cacheDbPath, 'flowboard-cache.db']]) {
        app.sql(from, `VACUUM INTO '${path.join(dir, to)}'`);
      }
    });
    const same = async app => {
      const now = await read(app);
      for (const name of ['parent', 'sub', 'archivedSub', 'trashed']) assert.deepEqual(now[name], before[name], name);
    };
    await check('after a restart every reference is there, and trashed and deleted tasks still count', () => withProject(async app => {
      await same(app);
      await countsOn(app);
    }, { restartFrom: dir }));
    await check('and after the task table was rebuilt from the events', async () => {
      const { createDatastore } = await import('hzl-core/db/datastore.js');
      const { ProjectionEngine } = await import('hzl-core/projections/engine.js');
      const { TasksCurrentProjector } = await import('hzl-core/projections/tasks-current.js');
      const { rebuildAllProjections } = await import('hzl-core/projections/rebuild.js');
      const store = createDatastore({ events: { path: path.join(dir, 'flowboard.db') }, cache: { path: path.join(dir, 'flowboard-cache.db') } });
      const engine = new ProjectionEngine(store.cacheDb, store.eventsDb);
      engine.register(new TasksCurrentProjector());
      store.cacheDb.exec("UPDATE tasks_current SET metadata = json_remove(metadata, '$.flowboard.design')");
      rebuildAllProjections(store.cacheDb, engine);
      store.close();
      await withProject(async app => {
        await same(app);
        await countsOn(app);
      }, { restartFrom: dir });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function duplicates() {
  console.log('# 6. tasks that share a stored id');
  await withProject(async app => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-references-dup-'));
    try {
      const { create } = app;
      const [a, b] = [(await create('First', { design: { topic: 'D-001' } })).task.id, (await create('Second', { design: { topic: 'D-002' } })).task.id];
      const [ofA, ofB] = [(await create('Of first', { parentId: a })).task.id, (await create('Of second', { parentId: b })).task.id];
      for (const name of ['projects', 'workspace', 'policy']) fs.cpSync(path.join(app.tempRoot, name), path.join(dir, name), { recursive: true });
      for (const [from, to] of [[app.dbPath, 'flowboard.db'], [app.cacheDbPath, 'flowboard-cache.db']]) app.sql(from, `VACUUM INTO '${path.join(dir, to)}'`);
      app.sql(path.join(dir, 'flowboard-cache.db'), `UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.id', '${a}') WHERE title = 'Second'`);
      await withProject(async again => {
        const list = (await again.ok('GET', again.tasks)).tasks;
        const second = list.find(t => t.title === 'Second');
        await check('each subtask inherits from its own parent, whatever that is listed as', () => {
          assert.match(second.id, /\.dup_/);
          assert.deepEqual([list.find(t => t.id === ofA).design.topic, list.find(t => t.id === ofA).design.inheritedFrom], ['D-001', a]);
          assert.deepEqual([list.find(t => t.id === ofB).design.topic, list.find(t => t.id === ofB).design.inheritedFrom], ['D-002', second.id]);
        });
        await check('a duplicate can be given a reference, and deleting it leaves its subtask the inherited one', async () => {
          assert.equal((await again.put(second.id, { design: { topic: 'D-001', version: 1 } })).task.design.version, 1);
          assert.equal((await again.design(a)).version, 3);
          await again.ok('DELETE', `${again.tasks}/${second.id}?mode=keep-children`);
          assert.deepEqual(await again.design(ofB), { topic: 'D-001', version: 1, pinned: false });
          assert.equal((await again.design(ofA)).inheritedFrom, a);
        });
      }, { restartFrom: dir });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

(async () => {
  await units();
  await requests();
  await family();
  await outages();
  await restarts();
  await duplicates();
})().catch(error => { failed += 1; console.error(error.stack || error); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
