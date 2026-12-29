'use strict';

/**
 * T-557: what is new on design topics since a visit, from the versions FlowBoard keeps, without
 * what the user settled there; and the prototypes in the list of topics.
 *
 * Run: node test-design-news.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { newsIn } = require('./design-news.js');
const { withDesignApp } = require('./test-support/design-app.js');
const { png } = require('./test-support/images.js');

process.exitCode = 1; // until the end is reached

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (error) { failed += 1; console.error(`  not ok - ${name}\n     ${error.stack}`); }
}

const at = minute => new Date(Date.UTC(2026, 2, 10, 10, minute)).toISOString();
/** Versions 1, 2, 3 … at the minutes given, and the visit at minute 10. */
const rows = (...minutes) => minutes.map((minute, i) => ({ version: i + 1, revision: `r${i + 1}`, at: at(minute) }));
const answer = (version, minute, after = `r${version}`) => ({ version, after, at: at(minute) });
const VISIT = Date.parse(at(10));
const said = (...given) => { const news = newsIn(...given, VISIT); return news && [news.isNew ? 'new' : news.from, news.to, news.earlier]; };

async function pure() {
  console.log('# 1. which versions are news');
  await check('versions after the visit, compared with the one there was then', () => {
    assert.deepEqual(newsIn(rows(1, 5, 20, 30), [], VISIT), { isNew: false, from: 2, to: 4, at: at(30), earlier: false });
    assert.equal(said(rows(1, 5), []), null);
    assert.equal(said(rows(1, 10), []), null, 'recorded at that very moment');
    assert.equal(said([], []), null);
  });
  await check('a topic without a version from before is new', () => {
    assert.deepEqual(newsIn(rows(20, 30), [], VISIT), { isNew: true, from: null, to: 2, at: at(30), earlier: false });
    assert.deepEqual(said(rows(20, 30), [answer(2, 30)]), ['new', 1, false]);
  });
  await check('answers of the user are none, before, after and between the changes of others', () => {
    assert.equal(said(rows(1, 20), [answer(2, 20)]), null);
    assert.equal(said(rows(1, 20, 30), [answer(2, 20), answer(3, 30)]), null);
    assert.deepEqual(said(rows(1, 20, 30), [answer(2, 20)]), [2, 3, false]);
    assert.deepEqual(said(rows(1, 20, 30), [answer(3, 30)]), [1, 2, false]);
    assert.deepEqual(said(rows(1, 20, 30, 40), [answer(3, 30)]), [3, 4, true]);
    assert.deepEqual(said(rows(1, 2, 20, 30), [answer(2, 2)]), [2, 4, false], 'one from before the visit changes nothing');
  });
  await check('a version that only took in a confirmed assumption stays the one of who wrote it', () => {
    assert.deepEqual(said(rows(1, 20), [answer(2, 30, 'other')]), [1, 2, false]);
  });
  await check('an answer whose version could not be noted is known by its text', () => {
    assert.equal(said(rows(1, 20), [answer(null, 20, 'r2')]), null);
    assert.deepEqual(said(rows(1, 20), [answer(null, 20, 'never written')]), [1, 2, false]);
  });
  await check('a version that took in another edit counts from that one on (T-570)', () => {
    const edited = (minute, ...minutes) => { const all = rows(...minutes); all.at(-1).editedAt = at(minute); return all; };
    assert.deepEqual(newsIn(edited(11, 1, 9), [], VISIT), { isNew: false, from: 1, to: 2, at: at(11), earlier: false });
    assert.equal(said(edited(10, 1, 9), []), null, 'both before the visit');
    assert.deepEqual(newsIn(edited(21, 1, 20), [], VISIT), { isNew: false, from: 1, to: 2, at: at(21), earlier: false });
    assert.deepEqual(said(edited(11, 1, 8, 9), [answer(2, 8)]), [2, 3, false]);
  });
  await check('a text that was changed and changed back is no news, but what came before it is', () => {
    const back = rows(1, 20, 30);
    back[2].revision = 'r1';
    assert.equal(said(back, []), null);
    const later = rows(1, 20, 30, 40, 50);
    later[4].revision = 'r3';
    assert.deepEqual(said(later, [answer(3, 30)]), [1, 2, false]);
  });
}

const TEXT = `# Loans

Goal.

## Behavior

- A loan takes fourteen days.

## Assumptions

- 2026-03-10, planner: One each.
- 2026-03-10, planner: Never sold.

## Open questions

### Who may extend?

- Members: longer.
- Volunteers: more work.
`;

async function endpoints() {
  console.log('# 2. the list, with a time');
  await withDesignApp(async (app) => {
    const ok = async (...request) => {
      const { status, body } = await app.api(...request);
      assert.ok(status < 300, JSON.stringify(body));
      return body;
    };
    const topic = () => ok('GET', '/D-001');
    const list = async since => (await ok('GET', `?since=${encodeURIComponent(since)}`)).topics;
    const newsSince = async since => (await list(since))[0].news;
    // Times have milliseconds: what comes next is later.
    const now = async () => { const time = new Date().toISOString(); await new Promise(resolve => { setTimeout(resolve, 5); }); return time; };
    const edit = async (change) => {
      const { content, revision } = await topic();
      return ok('PUT', '/D-001', { content: change(content), expectedRevision: revision });
    };
    const settle = async (kind, find, text) => {
      const found = await topic();
      return ok('POST', '/D-001/answers', { kind, target: find(found).id, text, expectedRevision: found.revision });
    };
    const start = await now();
    app.write('D-001-loans.md', TEXT);
    await topic();
    let visit = await now();

    await check('without a time nothing is said about news, and a wrong one is refused', async () => {
      assert.equal('news' in (await ok('GET', '')).topics[0], false);
      for (const wrong of ['', 'yesterday', '2026', '2026-13-40T99:00:00Z']) {
        const { status, body } = await app.api('GET', `?since=${wrong}`);
        assert.deepEqual([status, body.code], [400, 'SINCE_INVALID'], wrong);
      }
    });
    await check('a topic is new, or not, by its first version', async () => {
      assert.deepEqual([(await newsSince(start)).isNew, await newsSince(visit)], [true, null]);
    });
    await check('an answered question makes a version and no news', async () => {
      const { version } = await settle('answer', ({ openQuestions: [question] }) => question, 'Members');
      assert.equal(version, 2);
      assert.equal(await newsSince(visit), null);
    });
    await check('what an agent changes then is compared with the text that has the answer', async () => {
      await edit(content => content.replace('fourteen', 'ten'));
      const news = await newsSince(visit);
      assert.deepEqual([news.isNew, news.from, news.to, news.earlier], [false, 2, 3, false]);
      const { changes } = await ok('GET', `/D-001/changes?from=${news.from}&to=${news.to}`);
      assert.deepEqual(changes.map(({ change, title }) => [change, title]), [['changed', 'Behavior']]);
    });
    await check('a confirmed assumption hides no news, one that was decided otherwise is none', async () => {
      assert.equal((await settle('confirm', ({ assumptions: [first] }) => first)).version, 3);
      assert.deepEqual([(await newsSince(visit)).from, (await newsSince(visit)).to], [2, 3]);
      assert.equal((await settle('decide', ({ assumptions: [first] }) => first, 'Sold after ten years.')).version, 4);
      assert.deepEqual([(await newsSince(visit)).from, (await newsSince(visit)).to], [2, 3]);
      await edit(content => content.replace('ten days', 'nine days'));
      assert.deepEqual([(await newsSince(visit)).from, (await newsSince(visit)).earlier], [4, true]);
    });
    await check('an edit of the file is news as soon as the list finds it', async () => {
      visit = await now();
      app.write('D-001-loans.md', (await topic()).content.replace('nine', 'eight'));
      assert.deepEqual([(await newsSince(visit)).from, (await newsSince(visit)).to], [5, 6]);
    });
    await check('one more edit right after the visit is news too, although it goes into the same version (T-570)', async () => {
      visit = await now();
      assert.equal(await newsSince(visit), null);
      app.write('D-001-loans.md', (await topic()).content.replace('eight', 'seven'));
      const news = await newsSince(visit);
      assert.deepEqual([news?.from, news?.to], [5, 6]);
      assert.ok(news.at > visit);
      assert.equal(await newsSince(await now()), null, 'once');
      assert.equal((await topic()).versionAt < visit, true, 'the version keeps its time');
    });
    await check('versions from before that was kept are read as before', async () => {
      app.db.exec('ALTER TABLE design_versions DROP COLUMN edited_at');
      assert.equal(await newsSince(visit), null);
      app.write('D-001-loans.md', (await topic()).content.replace('seven', 'eight'));
      assert.equal((await newsSince(visit)).to, 6);
    });
    await check('a wording corrected as editorial is none', async () => {
      visit = await now();
      const { content, revision } = await topic();
      await ok('PUT', '/D-001', { content: content.replace('eight', '8'), expectedRevision: revision, editorial: true });
      assert.equal(await newsSince(visit), null);
    });
    await check('without the versions the list still comes, without news', async () => {
      app.db.exec('ALTER TABLE design_versions RENAME COLUMN created_at TO gone');
      try {
        const [{ news, title }] = await list(start);
        assert.deepEqual([news, title], [null, 'Loans']);
      } finally { app.db.exec('ALTER TABLE design_versions RENAME COLUMN gone TO created_at'); }
    });
  });
}

async function prototypes() {
  console.log('# 3. prototypes in the list');
  await withDesignApp(async (app) => {
    const put = (file, content) => {
      const target = path.join(app.topicsDir, 'assets/D-001', file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    };
    const HTML = '<!doctype html><p>x</p>';
    const list = async () => (await app.api('GET', '')).body.topics;
    const item = (...files) => files.map(file => `- file: [x](assets/D-001/${file})`).join('\n');
    const first = `# T\n\n## Decisions\n\n### Old choice\n\n${item('a.html')}\n\n## Screens\n\n### Dialog\n\n${item('a.html', 'a.png', 'b.png')}\n`;
    put('a.html', HTML);
    put('a.png', png());
    put('b.png', png());
    app.write('D-001-t.md', first);

    await check('each comes with its element, its preview and the time of its first version', async () => {
      const [{ prototypes: [shown, ...more], versionAt }] = await list();
      assert.deepEqual([shown, more], [{ path: 'assets/D-001/a.html', size: HTML.length, replaced: false, problem: null, title: 'Dialog', preview: 'assets/D-001/a.png', since: versionAt }, []]);
      app.age(10);
      const [{ versionAt: before }] = await list();
      put('b.html', HTML);
      app.write('D-001-t.md', `${first}\n### Bare\n\n${item('b.html', 'gone.html')}\n`);
      const [topic] = await list();
      assert.deepEqual(topic.prototypes.map(({ title, preview, since }) => [title, preview, since]), [['Dialog', 'assets/D-001/a.png', before], ['Bare', null, topic.versionAt], ['Bare', null, topic.versionAt]]);
      assert.match(topic.prototypes[2].problem, /not there/);
      assert.ok(topic.versionAt > before);
    });
    await check('title and preview are those of the page of the topic', async () => {
      const { picturesOf } = await import('./src/utils/prototype.mjs');
      const [{ prototypes: listed }] = await list();
      const { body: topic } = await app.api('GET', '/D-001');
      assert.deepEqual(Object.keys(topic.prototypes[0]).sort(), ['path', 'problem', 'replaced', 'size']);
      const onPage = topic.elements.filter(({ kind }) => kind !== 'decision').flatMap(({ title, references }) => picturesOf(references, topic).prototypes.map(({ path: file, preview }) => [file, title, preview?.path ?? null]));
      assert.deepEqual(listed.map(({ path: file, title, preview }) => [file, title, preview]), onPage);
    });
    await check('a topic without one has an empty list', async () => {
      app.write('D-002-u.md', '# U\n');
      assert.deepEqual((await list())[1].prototypes, []);
    });
  });
}

(async () => {
  await pure();
  await endpoints();
  await prototypes();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
