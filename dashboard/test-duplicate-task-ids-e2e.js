'use strict';

// T-545 — jumping from the search to a subtask opens the parent it belongs to,
// also when tasks are listed apart because they share a stored id.

const Database = require('libsql');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');

const PROJECT = 'dupjump';
const r = reporter('Jump to a subtask of a duplicated task (T-545)');

async function main() {
  const res = await withDashboard(async ({ api, page, base, restart }) => {
    await api('POST', '/projects', { name: PROJECT });
    const create = async body => (await api('POST', `/projects/${PROJECT}/tasks`, body)).body.task;
    const first = await create({ title: 'First parent' });
    await create({ title: 'First child', parentId: first.id });
    const second = await create({ title: 'Second parent' });
    await create({ title: 'Twin child', parentId: second.id });
    await create({ title: 'Lone child', parentId: second.id });

    // The second family stores the ids of the first; its second child has a
    // number the first one does not use.
    await restart(({ dbPath }) => {
      const db = new Database(dbPath.replace(/\.db$/, '-cache.db'));
      const set = (title, key, value) => db.prepare(
        `UPDATE tasks_current SET metadata = json_set(metadata, '$.flowboard.${key}', ?) WHERE title = ?`
      ).run(value, title);
      set('Second parent', 'id', first.id);
      for (const [title, number] of [['Twin child', 1], ['Lone child', 2]]) {
        set(title, 'id', `${first.id}-${number}`);
        set(title, 'parentId', first.id);
      }
      db.close();
    });
    const tasks = (await api('GET', `/projects/${PROJECT}/tasks`)).body.tasks;
    const byTitle = title => tasks.find(t => t.title === title);
    const twin = byTitle('Twin child').id;
    const lone = byTitle('Lone child').id;
    r.ok(twin.includes('.dup_') && lone === `${first.id}-2` && byTitle('Lone child').parentId.includes('.dup_'),
      `seeded: ${twin} and ${lone} under ${byTitle('Lone child').parentId}`);

    await page.goto(`${base}/?agentId=e2e`, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.app', { timeout: 8000 });

    // Search, pick the hit, and wait for the subtask card on the board.
    const jumpTo = async (query, title, id) => {
      // Start with every parent collapsed.
      await page.evaluate(() => localStorage.clear());
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForSelector('.app', { timeout: 8000 });
      await page.click('[aria-label="Search tasks"]');
      await page.type('[aria-label="Search query"]', query);
      try {
        await page.waitForFunction(t => [...document.querySelectorAll('[role="option"] button')]
          .some(b => b.textContent.includes(t)), { timeout: 4000 }, title);
        await page.evaluate(t => [...document.querySelectorAll('[role="option"] button')]
          .find(b => b.textContent.includes(t)).click(), title);
        await page.waitForSelector(`.subtask-card[data-task-id="${id}"]`, { visible: true, timeout: 4000 });
        return true;
      } catch { return false; }
    };

    r.ok(await jumpTo(twin, 'Twin child', twin), 'searching a listed id and picking it shows that subtask');
    r.ok(await jumpTo('Lone child', 'Lone child', lone), 'a subtask whose id points elsewhere opens its real parent');
    r.ok(await jumpTo('First child', 'First child', `${first.id}-1`), 'an ordinary subtask still opens its parent');
  });

  if (res?.skipped) r.skip(res.reason);
  r.done();
}

main().catch(err => { console.error(err); process.exit(1); });
