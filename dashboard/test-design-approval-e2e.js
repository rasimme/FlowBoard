'use strict';

/**
 * T-576: finishing a design topic in a real browser, in the dashboard itself and in the
 * Control UI page (there also with a light host), on a wide window and at 390 pixels: how far
 * a topic is, the approval on its page and on the overview, what it says before, what is
 * wrong with a result, and what happens if something else comes first or nothing answers.
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-approval-e2e.js [part of a name] [directory for pictures]
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { contrasts, driver, instrument, WAIT, WIDE } = require('./test-support/design-views.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Finishing a design topic (T-576)');
const only = process.argv[2] || '';
const SHOTS = process.argv[3] || '';

async function step(message, fn) {
  if (only && !message.includes(only)) return;
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const PANEL = '.design-approval';
const PRESS = `${PANEL} .design-actions button`;
const STAGE = '.is-stage';
const TAP = `${STAGE} .ds-actions button`;
const DIALOG = '[role="dialog"]';
const FIELD = `${DIALOG} textarea`;
const STATE = '.design-meta .design-state';

const TEXT = '# Loans\n\nVolunteers see at any time which tool is out.\n\n## Behavior\n\n- The list shows every tool that is out.\n- Late loans are red.\n';
const WAITS = '\n## Assumptions\n\n- 2026-03-10, planner: The newest loan is at the top.\n';
const layout = (w, h) => ({ version: 1, layout: 'grid', widgets: [{ id: 'design', type: 'design-stage', grid: { x: 0, y: 0, w, h } }] });

/** Projects of their own for each step, so that nothing of another one waits there. */
function maker(api, prefix) {
  let made = 0;
  const ok = async (method, url, body) => {
    const answer = await api(method, url, body);
    assert.ok(answer.status < 300, `${method} ${url}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  return async ({ text = TEXT, built = ['Print the list', 'Mark late loans'], check = null, overview = layout(8, 3) } = {}) => {
    made += 1;
    const name = `${prefix}-${made}`;
    await ok('POST', '/projects', { name });
    await ok('POST', `/projects/${name}/design`, { title: 'Loans', content: text });
    await ok('PUT', `/projects/${name}/overview`, overview);
    const s = {
      name, ok,
      task: async title => (await ok('POST', `/projects/${name}/tasks`, { title, description: 'One step.', status: 'open', design: { topic: 'D-001' } })).task.id,
      claim: id => ok('POST', `/projects/${name}/tasks/${id}/claim`, { agent: 'worker' }),
      complete: id => ok('POST', `/projects/${name}/tasks/${id}/complete`, { agent: 'worker', design: { result: 'matches', version: 1, note: 'Seen.' } }),
      build: async (title) => { const id = await s.task(title); await s.claim(id); await s.complete(id); return id; },
      check: async (more = {}) => ok('POST', `/projects/${name}/design/D-001/check`, { agent: 'reviewer', result: 'matches', version: (await s.topic()).version, note: 'All points, on the phone as well.', ...more }),
      topic: () => ok('GET', `/projects/${name}/design/D-001`),
      write: async content => ok('PUT', `/projects/${name}/design/D-001`, { content, expectedRevision: (await s.topic()).revision }),
      state: async () => (await s.topic()).state,
      get: async id => (await ok('GET', `/projects/${name}/tasks/${id}`)).task,
      statuses: async () => Promise.all(s.ids.map(async id => (await s.get(id)).status)),
      ids: [],
    };
    for (const title of built) s.ids.push(await s.build(title));
    if (check) await s.check(check === true ? {} : check);
    return s;
  };
}

function flow(d, at, make, { phone }) {
  const { page } = d;
  // A dialog fades in, and nothing of it can be read or looked at before.
  const still = () => page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect.getTiming().iterations === Infinity), WAIT);
  const readable = async (selector) => {
    await still();
    const [faintest] = await contrasts(page, selector);
    assert.ok(faintest[0] >= 4.5, `${faintest}`);
    await d.fits(selector);
  };
  const stateIs = text => d.has(STATE, text);
  const open = async (s) => {
    await d.open({ project: s.name, topic: 'D-001' });
    await d.title('Loans');
    await d.has('.design-tasks', 'Print the list'); // the tasks come with another answer
  };
  const panelIs = state => page.waitForSelector(`${PANEL}[data-approval="${state}"]`, WAIT);
  const overview = async (s) => {
    await d.open({ project: s.name });
    await d.isTab('overview');
    await page.waitForSelector(`${STAGE} .ds[data-stage="approval"][data-steady] .ds-card[data-ready]`, WAIT);
    await d.frames();
  };
  const labels = selector => page.$$eval(selector, nodes => nodes.map(node => node.textContent));
  const noDialog = () => page.waitForFunction(selector => !document.querySelector(selector), WAIT, DIALOG);
  const shot = async (name) => {
    if (!SHOTS) return;
    await still();
    await page.evaluate(() => document.querySelectorAll('.toast').forEach(node => node.remove()));
    await page.screenshot({ path: path.join(SHOTS, `${name}-${at.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`) });
  };
  const isApproval = url => /\/design\/D-001\/approval$/.test(url);

  return [
    () => step(`${at}: a topic whose tasks are built says that it was not checked, and nothing on its card looks like work`, async () => {
      const s = await make();
      const other = await make({ built: ['Print the list'] });
      await other.task('Later');
      await d.open({ project: s.name });
      await d.tab('ideas');
      await d.has('.design-card .design-state.is-built', 'Built, not checked');
      await d.has('.design-card .design-marks', '0 of 2 tasks');
      assert.deepEqual(await page.$$eval('.design-card .design-mark', nodes => nodes.map(node => node.className)), ['design-mark is-review', 'design-mark is-review']);
      await d.project(other.name);
      await d.tab('ideas');
      await d.has('.design-card .design-state.is-building', 'Building');
      await open(s);
      await stateIs('Built, not checked');
      await panelIs('built');
      await d.has(PANEL, 'Nobody has compared the result with the whole topic yet.');
      await readable(PANEL);
      await readable('.design-meta');
      await shot('built');
      await open(other);
      await page.waitForFunction(selector => !document.querySelector(selector), WAIT, `${PANEL} .design-main`).catch(() => {});
      await panelIs('building');
      await d.has(PANEL, '1 task stays as it is');
    }),
    () => step(`${at}: a compared topic waits under “Needs you”, its page names what is approved, and one press finishes it`, async () => {
      const s = await make({ text: TEXT + WAITS, check: true });
      const running = await s.task('Later');
      await s.ok('PUT', `/projects/${s.name}/tasks/${running}`, { trashedAt: new Date().toISOString() });
      await d.open({ project: s.name });
      await d.tab('ideas');
      await d.has('.design-card .design-state.is-checked', 'Checked, waiting for you');
      if (phone) await d.has('button.design-waits', '1\u00a0topic to approve');
      await d.click('.design-waiting', '“Loans” is checked. Does it look good?');
      await d.title('Loans');
      await panelIs('checked');
      const said = await d.text(PANEL);
      for (const words of ['Does the result look good?', 'compared with the whole topic by reviewer', 'it matches.', 'Its note: All points, on the phone as well.', 'Looks good also approves 2 tasks in review:', `“Print the list” (${s.ids[0]})`, `“Mark late loans” (${s.ids[1]})`, '1\u00a0assumption to confirm']) assert.ok(said.includes(words), `${words}: ${said}`);
      assert.ok(!said.includes('Later'), 'nothing of the trash');
      await readable(PANEL);
      // It can be seen without scrolling.
      assert.ok(await page.$eval(PRESS, node => node.getBoundingClientRect().bottom <= window.innerHeight), 'the button is in sight');
      await shot('checked');
      // With the keyboard, which goes on at the panel once the button is gone.
      await page.focus(PRESS);
      await page.keyboard.press('Enter');
      await panelIs('done');
      await d.toast('“Loans” is done. 2 tasks are approved.');
      await stateIs('Done');
      assert.deepEqual([await s.state(), await s.statuses(), (await s.get(running)).status], ['done', ['done', 'done'], 'open']);
      await d.has('.design-tasks .design-task-status', 'Done');
      await page.waitForFunction(selector => document.querySelector(selector).contains(document.activeElement), WAIT, PANEL);
      await d.has(PANEL, 'The approval did not answer that.');
      await readable(PANEL);
      await readable('.design-meta');
      await shot('done');
      await d.click('.design-crumbs button', 'All topics');
      await d.has('.design-card.is-done .design-state.is-done', 'Done');
    }),
    () => step(`${at}: an approval can be taken back, a change of the content overtakes it, one of the language does not`, async () => {
      const s = await make({ check: true });
      await s.ok('POST', `/projects/${s.name}/design/D-001/approval`, { expectedRevision: (await s.topic()).revision, tasks: s.ids, actor: 'human' });
      await open(s);
      await d.click(PRESS, 'Take approval back');
      await panelIs('checked');
      assert.deepEqual([await s.state(), await s.statuses()], ['checked', ['done', 'done']]);
      await d.click(PRESS, 'Looks good');
      await panelIs('done');
      const { revision, content } = await s.topic();
      await s.ok('PUT', `/projects/${s.name}/design/D-001`, { content: content.replace('Late loans', 'Loans that are late'), expectedRevision: revision, editorial: true });
      await d.look();
      await d.has('.design-topic', 'Loans that are late');
      await stateIs('Done');
      await s.write(content.replace('are red', 'are orange'));
      await d.look();
      await stateIs('Version 1 approved, version 2 open');
      await panelIs('changed');
      await d.has(PANEL, 'Version 1 was approved on');
      await d.click('.design-meta button', 'Compare with version 1');
      await d.has(DIALOG, 'Version 1 was approved on');
      await d.has(DIALOG, 'orange');
    }),
    () => step(`${at}: “Something is off” wants words, and sends the chosen task back to work with them`, async () => {
      const s = await make({ check: true });
      await open(s);
      await d.click(PRESS, 'Something is off');
      await page.waitForSelector(FIELD, WAIT);
      assert.equal(await page.$eval(`${DIALOG} button[type="submit"]`, node => node.disabled), true, 'not without words');
      await readable(DIALOG);
      assert.deepEqual(await labels(`${DIALOG} option`), [`“Mark late loans” (${s.ids[1]})`, `“Print the list” (${s.ids[0]})`], 'the one finished last is chosen');
      await page.type(FIELD, 'The date is missing.');
      // What was typed is there again.
      await page.keyboard.press('Escape');
      await noDialog();
      await d.click(PRESS, 'Something is off');
      await page.waitForFunction(selector => document.querySelector(selector)?.value === 'The date is missing.', WAIT, FIELD);
      await page.select(`${DIALOG} select`, s.ids[0]);
      await shot('off');
      await d.click(`${DIALOG} button[type="submit"]`, 'Send back to work');
      await noDialog();
      await stateIs('Building');
      assert.deepEqual([await s.statuses(), (await s.topic()).deviations], [['in-progress', 'review'], []]);
      assert.equal((await s.claim(s.ids[0])).assignment.sentBack.reason, 'The date is missing.');
    }),
    () => step(`${at}: if another task came to review meanwhile, nothing is approved, and the page shows how it is now`, async () => {
      const s = await make({ check: true });
      await open(s);
      await panelIs('checked');
      s.ids.push(await s.build('Third'));
      await d.click(PRESS, 'Looks good');
      await d.has(PANEL, 'The topic or its tasks have changed meanwhile');
      await d.has(PANEL, '“Third”');
      assert.deepEqual(await s.statuses(), ['review', 'review', 'review']);
      await d.click(PRESS, 'Looks good');
      await panelIs('done');
      assert.deepEqual(await s.statuses(), ['done', 'done', 'done']);
      assert.ok(!(await d.text(PANEL)).includes('meanwhile'));
      await d.has(PANEL, 'Nobody had compared the result with the whole topic before that.');
    }),
    () => step(`${at}: a comparison or work since then approves nothing, and page and overview show how it is now, with the reason`, async () => {
      const cases = [
        ['Checked, waiting for you', 'checked', 'it differs.', s => s.check({ result: 'deviates', note: 'Late loans are orange.' })],
        ['Built, not checked', 'built', 'does not count any more', async (s) => {
          await s.ok('POST', `/projects/${s.name}/tasks/${s.ids[0]}/reject`, { actor: 'human', reason: 'Not yet.' });
          await s.claim(s.ids[0]);
          await s.complete(s.ids[0]);
        }],
        ['Building', 'refused', '', async (s) => { await s.claim(await s.task('Late')); }],
      ];
      for (const [state, panel, words, happens] of cases) {
        for (const where of ['page', 'overview']) {
          const s = await make({ check: true });
          if (where === 'page') await open(s); else await overview(s);
          // It has all happened when the press arrives, and nothing of it was on screen before.
          d.answer = (request, url) => {
            if (!isApproval(url)) return false;
            d.answer = null;
            happens(s).finally(() => request.continue());
            return true;
          };
          if (where === 'page') {
            await panelIs('checked');
            await d.click(PRESS, 'Looks good');
          } else {
            const inDialog = (await d.text(TAP)) === 'Looks good…';
            await d.click(TAP, 'Looks good');
            if (inDialog) await d.click(`${DIALOG} .design-actions button`, 'Looks good');
            if (inDialog) { await d.has(DIALOG, 'The topic or its tasks have changed meanwhile'); await page.keyboard.press('Escape'); await noDialog(); }
          }
          const at = where === 'page' ? PANEL : STAGE;
          await d.has(at, 'The topic or its tasks have changed meanwhile');
          if (where === 'page') {
            await panelIs(panel);
            await stateIs(state);
            await d.has(at, words);
            await readable(PANEL);
          } else if (panel === 'checked') await d.has(at, words);
          else await page.waitForFunction(selector => document.querySelector(`${selector} .ds`).dataset.stage !== 'approval', WAIT, STAGE);
          assert.deepEqual([await s.statuses(), (await s.topic()).approval], [['review', 'review'], null], `${state}, ${where}`);
        }
      }
    }),
    () => step(`${at}: a topic nobody compares is asked for on the overview and under Design after half an hour`, async () => {
      const s = await make();
      const { identifier } = await page.evaluateOnNewDocument(() => {
        const real = Date.now;
        Date.now = () => real() + (sessionStorage.getItem('ahead') ? 31 * 60000 : 0);
      });
      try {
        await d.open({ project: s.name });
        await page.waitForSelector(`${STAGE} .ds[data-stage="quiet"]`, WAIT);
        await page.evaluate(() => sessionStorage.setItem('ahead', '1'));
        await overview(s);
        await d.has(STAGE, 'Built, not checked');
        await d.has(STAGE, 'Nobody has compared the result with the whole topic yet.');
        await d.tab('ideas');
        await d.click('.design-waiting', '“Loans” is built, but not checked. Does it look good?');
        await panelIs('built');
        await d.click(PRESS, 'Looks good');
        await panelIs('done');
        assert.equal((await s.topic()).approval.compared, false);
      } finally {
        await page.evaluate(() => sessionStorage.removeItem('ahead'));
        await page.removeScriptToEvaluateOnNewDocument(identifier);
      }
    }),
    () => step(`${at}: if it stops halfway or nothing answers, that is said, and another press goes on`, async () => {
      const s = await make({ check: true });
      await open(s);
      const answers = [
        [503, { error: `Approved so far: ${s.ids[0]}. ${s.ids[1]} could not be approved, and the topic is not approved yet. Send the request again: it goes on from there`, code: 'APPROVAL_NOT_FINISHED' }, 'could not be approved, and the topic is not approved yet'],
        [502, {}, 'Nobody knows yet whether this was approved'],
      ];
      for (const [status, body, words] of answers) {
        d.answer = (request, url) => {
          if (!isApproval(url)) return false;
          d.answer = null;
          return d.reply(request, status, body);
        };
        await d.click(PRESS, 'Looks good');
        await d.has(PANEL, words);
        await readable(PANEL);
      }
      await d.click(PRESS, 'Looks good');
      await panelIs('done');
      assert.deepEqual(await s.statuses(), ['done', 'done']);
    }),
    () => step(`${at}: the overview asks for the approval after everything else, says what goes with it, and saves with one tap`, async () => {
      const s = await make({ text: TEXT + WAITS, check: true });
      await d.open({ project: s.name });
      await d.isTab('overview');
      await page.waitForSelector(`${STAGE} .ds[data-stage="assumption"]`, WAIT);
      assert.equal(await d.text(`${STAGE} .ds-pager`), '1 of 2');
      const { assumptions: [{ id }], revision } = await s.topic();
      await s.ok('POST', `/projects/${s.name}/design/D-001/answers`, { kind: 'confirm', target: id, expectedRevision: revision });
      await overview(s);
      await d.has(`${STAGE} .ds-kind`, 'Checked, waiting for you · Loans');
      await d.has(`${STAGE} .ds-text`, `Looks good also approves 2 tasks in review: “Print the list” (${s.ids[0]}), “Mark late loans” (${s.ids[1]}).`);
      await page.waitForFunction(selector => document.querySelector(selector)?.textContent === 'Looks good', WAIT, TAP);
      assert.deepEqual(await labels(TAP), ['Looks good', 'Something is off']);
      await readable(STAGE);
      await shot('stage');
      await d.click(TAP, 'Looks good');
      await page.waitForSelector(`${STAGE} .ds[data-stage="saved"]`, WAIT);
      await d.has(`${STAGE} .ds-saved`, '“Loans” is done. 2 tasks are approved.');
      assert.deepEqual([await s.state(), await s.statuses()], ['done', ['done', 'done']]);
      await page.waitForSelector(`${STAGE} .ds[data-steady]`, WAIT);
      await d.click(TAP, 'Done');
      await page.waitForFunction(selector => !['saved', 'approval'].includes(document.querySelector(`${selector} .ds`).dataset.stage), WAIT, STAGE);
    }),
    () => step(`${at}: what does not fit on the card is read in a dialog first, and nothing is approved before`, async () => {
      const s = await make({ built: Array.from({ length: 9 }, (_, i) => `Print the list of all tools that are out in room ${i + 1}`), check: { note: 'Point by point. '.repeat(60) }, overview: layout(4, 3) });
      await overview(s);
      const label = await d.text(TAP);
      if (!phone) assert.equal(label, 'Looks good…', 'not all of it was in sight');
      if (label === 'Looks good…') {
        await d.click(TAP, 'Looks good…');
        await page.waitForSelector(DIALOG, WAIT);
        assert.equal(await s.state(), 'checked');
        await d.click(`${DIALOG} .design-link`, 'Show 4 more tasks');
        await d.has(`${DIALOG} li`, 'room 9');
        await readable(DIALOG);
        await d.click(`${DIALOG} .design-actions button`, 'Looks good');
        await noDialog();
      } else await d.click(TAP, 'Looks good');
      await page.waitForSelector(`${STAGE} .ds[data-stage="saved"]`, WAIT);
      assert.deepEqual(new Set(await s.statuses()), new Set(['done']));
    }),
    () => step(`${at}: “Something is off” works on the overview, too`, async () => {
      const s = await make({ check: { result: 'deviates', note: 'Late loans are orange.' } });
      const [{ id }] = (await s.topic()).deviations;
      await s.ok('POST', `/projects/${s.name}/design/D-001/answers`, { kind: 'reopen', target: id, text: 'Red.' }); // so that only the approval waits
      await s.claim(s.ids[1]);
      await s.complete(s.ids[1]);
      await s.check();
      await overview(s);
      await d.click(TAP, 'Something is off');
      await page.waitForSelector(FIELD, WAIT);
      await page.type(FIELD, 'Still orange.');
      await d.click(`${DIALOG} button[type="submit"]`);
      await noDialog();
      await page.waitForFunction(selector => document.querySelector(`${selector} .ds`).dataset.stage !== 'approval', WAIT, STAGE);
      assert.deepEqual([await s.state(), await s.statuses()], ['building', ['review', 'in-progress']]);
    }),
  ];
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-approval-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const views = [{ view: 'dashboard', base, prefix: '', name: 'library' }];
      const dir = bundleDir(r);
      const host = dir ? await pageHost(dir, base) : null;
      if (host) {
        const at = `http://127.0.0.1:${host.address().port}`;
        views.push({ view: 'Control UI page', base: at, prefix: 'p.', name: 'archive' });
        views.push({ view: 'light Control UI page', base: at, prefix: 'p.', name: 'garden', theme: 'light' });
      }
      try {
        for (const { view, name, ...where } of views) {
          for (const phone of [false, true]) {
            const page = await first.browser().newPage();
            await page.setViewport(phone ? PHONE : WIDE);
            await instrument(page);
            const d = driver(page, { ...where, asked: [] });
            await page.setRequestInterception(true);
            page.on('request', (request) => { if (!d.answer?.(request, d.pathOf(request))) request.continue().catch(() => {}); });
            page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
            await page.bringToFront();
            const at = `${view}, ${phone ? 'phone' : 'wide'}`;
            for (const run of flow(d, at, maker(api, `${name}-${phone ? 'phone' : 'wide'}`), { phone })) await run();
            await page.close();
          }
        }
      } finally {
        if (host) await close(host);
      }
      r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), (error) => {
  console.error(error);
  process.exit(1);
});
