'use strict';

// T-305-1 — Overview API: registry manifest, default preset, validation, presets.

const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { createCredentialFixtures } = require('./test-support/credential-fixtures.js');

const CREDENTIALS = createCredentialFixtures('overview-api');
const ROOT = __dirname;
const PORT = 18811;

let pass = 0;
let fail = 0;
const failures = [];

function ok(condition, message) {
  if (condition) {
    pass++;
    console.log(`  ok - ${message}`);
  } else {
    fail++;
    failures.push(message);
    console.log(`  not ok - ${message}`);
  }
}

async function run() {
  console.log('# Overview API (T-305-1)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-overview-'));
  fs.mkdirSync(path.join(tmp, 'ws', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'projects'), { recursive: true });

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      FLOWBOARD_PORT: String(PORT),
      FLOWBOARD_HOST: '127.0.0.1',
      OPENCLAW_WORKSPACE: path.join(tmp, 'ws'),
      FLOWBOARD_PROJECTS_DIR: path.join(tmp, 'projects'),
      HZL_DB_PATH: path.join(tmp, 'fb.db'),
      NODE_ENV: 'test',
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_BOT_TOKENS: '',
      FLOWBOARD_GITHUB_TOKEN: '',
      GITHUB_TOKEN: '',
    },
    stdio: 'ignore',
  });

  const api = async (m, p, b) => {
    const res = await fetch(`http://127.0.0.1:${PORT}/api${p}`, {
      method: m,
      headers: { 'Content-Type': 'application/json' },
      body: b ? JSON.stringify(b) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  try {
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(300) });
        if (r.ok) break;
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }

    await api('POST', '/projects', { name: 'ov' });

    // registry manifest
    let r = await api('GET', '/overview/widgets');
    ok(r.status === 200 && Array.isArray(r.body?.widgets) && r.body.widgets.length >= 7, 'manifest lists the widget catalog');
    ok((r.body?.presets || []).map(p => p.name).sort().join(',') === 'coding,default,knowledge,mission', 'manifest lists the four presets');
    ok(r.body?.gridColumns === 12 && r.body?.rowHeight === 88, 'manifest carries the grid contract');

    // T-307: question/answer comments drive the questions feed
    r = await api('POST', '/projects/ov/tasks', { title: 'question host' });
    const qTask = r.body?.task?.id;
    ok(r.status === 200 && qTask, 'task for question flow created');
    r = await api('POST', `/projects/ov/tasks/${qTask}/comment`, { author: 'a1', message: 'q?', kind: 'question' });
    const qid = r.body?.comment?.id;
    ok(r.status === 200 && Number.isInteger(qid), 'question comment returns its event id');
    r = await api('GET', '/projects/ov/questions');
    ok(r.status === 200 && r.body?.questions?.length === 1 && r.body.questions[0].id === qid, 'open question surfaces in the feed');
    r = await api('POST', `/projects/ov/tasks/${qTask}/comment`, { author: 'human', message: 'a.', kind: 'answer', questionId: qid });
    ok(r.status === 200, 'answer accepted');
    r = await api('GET', '/projects/ov/questions');
    ok(r.status === 200 && r.body?.questions?.length === 0, 'answer resolves the question');
    r = await api('POST', `/projects/ov/tasks/${qTask}/comment`, { author: 'human', message: 'x', kind: 'answer' });
    ok(r.status === 400, 'answer without questionId is rejected');

    // repo-status endpoint validates input without touching the network
    r = await api('GET', '/github/repo-status');
    ok(r.status === 400, 'repo-status without repo is rejected');
    r = await api('GET', '/github/repo-status?repo=' + encodeURIComponent('../etc/passwd'));
    ok(r.status === 400, 'repo-status rejects non owner/name input');
    // path-traversal hardening: a `..` segment must never reach the GitHub API with the token
    r = await api('GET', '/github/repo-status?repo=' + encodeURIComponent('owner/..'));
    ok(r.status === 400, 'repo-status rejects a ".." path segment');

    // insight endpoint validation (all reject BEFORE any network call)
    r = await api('GET', '/github/insight?repo=rasimme/FlowBoard');
    ok(r.status === 400, 'insight without view is rejected');
    r = await api('GET', '/github/insight?repo=rasimme/FlowBoard&view=bogus');
    ok(r.status === 400, 'insight rejects an unknown view');
    r = await api('GET', '/github/insight?repo=owner/..&view=pulls');
    ok(r.status === 400, 'insight rejects a traversal repo');
    r = await api('GET', '/github/insight?repo=rasimme/FlowBoard&view=ci&branch=' + encodeURIComponent('../x'));
    ok(r.status === 400, 'insight rejects a traversal branch');

    // GitHub token store — WRITE-ONLY: the value must never be echoed back
    r = await api('GET', '/settings/github-token');
    ok(r.status === 200 && r.body?.set === false, 'token store starts empty');
    ok(r.body?.rejected === false, 'token store reports rejected=false without a token (T-519)');
    r = await api('PUT', '/settings/github-token', { token: 'short' });
    ok(r.status === 400, 'token store rejects a malformed token');
    const secret = CREDENTIALS.githubToken;
    r = await api('PUT', '/settings/github-token', { token: secret });
    ok(r.status === 200, 'token store accepts a valid PAT');
    r = await api('GET', '/settings/github-token');
    ok(r.status === 200 && r.body?.set === true && r.body?.source === 'settings', 'token store reports set without the value');
    ok(JSON.stringify(r.body).indexOf(secret) === -1, 'token value is NEVER returned by GET');
    r = await api('DELETE', '/settings/github-token');
    ok(r.status === 200, 'token store clears on DELETE');
    r = await api('GET', '/settings/github-token');
    ok(r.body?.set === false, 'token store is empty after DELETE');

    // project-level GitHub binding (T-328)
    r = await api('GET', '/projects/ov/github');
    ok(r.status === 200 && r.body?.github === null, 'project github binding starts null');
    r = await api('PUT', '/projects/ov/github', { repo: 'owner/..' });
    ok(r.status === 400, 'binding rejects a traversal repo');
    r = await api('PUT', '/projects/ov/github', { repo: 'rasimme/FlowBoard', branch: 'dev' });
    ok(r.status === 200 && r.body?.github?.repo === 'rasimme/FlowBoard' && r.body?.github?.branch === 'dev', 'binding persists repo + branch');
    r = await api('GET', '/projects/ov/github');
    ok(r.body?.github?.repo === 'rasimme/FlowBoard', 'binding is read back');
    r = await api('PUT', '/projects/ov/github', { repo: null });
    ok(r.status === 200 && r.body?.github === null, 'binding clears with {repo:null}');
    r = await api('PUT', '/projects/nope/github', { repo: 'a/b' });
    ok(r.status === 404, 'binding on a missing project is 404');

    // project stats endpoint (T-303)
    r = await api('GET', '/projects/ov/stats');
    ok(r.status === 200 && r.body?.stats && typeof r.body.stats.total === 'number'
       && r.body.stats.counts && typeof r.body.stats.throughput7d === 'number',
       'stats endpoint returns the metric shape');
    r = await api('GET', '/projects/nope/stats');
    ok(r.status === 404, 'stats on a missing project is 404');

    // an answer may not resolve a question that does not exist in this project
    r = await api('POST', `/projects/ov/tasks/${qTask}/comment`, { author: 'human', message: 'x', kind: 'answer', questionId: 999999 });
    ok(r.status === 400, 'answer with a bogus questionId is rejected');

    // default when no file exists
    r = await api('GET', '/projects/ov/overview');
    ok(r.status === 200 && r.body?.overview?.source === 'default', 'missing file serves the default');
    ok(r.body?.overview?.preset === 'default' && r.body.overview.widgets.length === 10, 'default is the standard preset (T-327)');

    // materialize a preset
    r = await api('PUT', '/projects/ov/overview', { preset: 'knowledge' });
    ok(r.status === 200 && r.body?.overview?.preset === 'knowledge', 'PUT preset materializes it');
    r = await api('GET', '/projects/ov/overview');
    ok(r.body?.overview?.source === 'file' && r.body.overview.preset === 'knowledge', 'persisted preset is served from file');

    // custom config (the agent path)
    r = await api('PUT', '/projects/ov/overview', {
      version: 1,
      layout: 'grid',
      widgets: [
        { id: 'a', type: 'active-agents', grid: { x: 0, y: 0, w: 12, h: 3 } },
        { id: 's', type: 'task-stats', title: 'Zahlen', grid: { x: 0, y: 3, w: 6, h: 2 } },
      ],
    });
    ok(r.status === 200 && r.body?.overview?.widgets?.length === 2, 'custom config accepted');

    // flow authoring (T-365): a coordinate-free, ordered list — the server packs
    // it into a valid grid, no x/y/w/h supplied by the caller.
    r = await api('PUT', '/projects/ov/overview', {
      layout: 'flow',
      widgets: [
        { type: 'task-stats', size: 'full' },
        { type: 'notes', size: 'm' },
      ],
    });
    ok(r.status === 200 && r.body?.overview?.widgets?.length === 2
       && r.body.overview.widgets[0]?.grid?.w === 12 && r.body.overview.widgets[1]?.grid?.y > 0,
       'flow layout is packed into a valid grid (no coordinates supplied)');
    r = await api('GET', '/projects/ov/overview');
    ok(r.body?.overview?.source === 'file' && r.body.overview.layout === 'grid'
       && r.body.overview.widgets.length === 2,
       'flow layout persists as a grid config');
    r = await api('PUT', '/projects/ov/overview', { layout: 'flow', widgets: [{ type: 'evil-widget', size: 'l' }] });
    ok(r.status === 400 && JSON.stringify(r.body?.errors).includes('not a registered widget'),
       'flow authoring rejects an unknown widget type through the trusted validator');

    // incremental patch-ops (T-365-2): refine the persisted layout with small
    // operations instead of rewriting it. The previous block left a 2-widget
    // flow layout (task-stats, notes) on disk.
    r = await api('POST', '/projects/ov/overview/ops', { ops: [{ op: 'add', type: 'blocked', size: 'm' }] });
    ok(r.status === 200 && r.body?.overview?.source === 'file' && r.body.overview.widgets.length === 3
       && r.body.overview.widgets.some(w => w.type === 'blocked'),
       'patch-ops add appends a widget and returns the packed grid');
    r = await api('GET', '/projects/ov/overview');
    ok(r.body?.overview?.source === 'file' && r.body.overview.widgets.length === 3
       && r.body.overview.widgets.some(w => w.type === 'blocked'),
       'patch-ops result is persisted to overview.json');
    r = await api('POST', '/projects/ov/overview/ops', { ops: [{ op: 'remove', id: 'ghost-id' }] });
    ok(r.status === 400 && typeof r.body?.error === 'string' && r.body.error.includes('ghost-id'),
       'patch-ops with an unknown id is rejected (400) with the offending id');
    r = await api('POST', '/projects/nope/overview/ops', { ops: [] });
    ok(r.status === 404, 'patch-ops on a missing project is 404');

    // creation-time best-fit preset suggestion (T-365 Increment 2)
    // headless create (no UI client header) -> auto-applies a non-default best fit
    r = await api('POST', '/projects', { name: 'createcode', displayName: 'API Gateway', description: 'backend service' });
    ok(r.status === 201 && r.body?.overview?.mode === 'auto' && r.body.overview.applied === true
       && r.body.overview.preset === 'coding' && typeof r.body.overview.rationale === 'string',
       'headless create auto-applies the best-fit preset with a rationale');
    r = await api('GET', '/projects/createcode/overview');
    ok(r.body?.overview?.source === 'file' && r.body.overview.preset === 'coding',
       'auto-applied preset is persisted to overview.json');
    // headless create with no strong signal -> default is NOT written (fallback serves it)
    r = await api('POST', '/projects', { name: 'createplain', displayName: 'Misc Thing' });
    ok(r.status === 201 && r.body?.overview?.preset === 'default' && r.body.overview.applied === false,
       'a default suggestion is not written (the fallback already serves default)');
    r = await api('GET', '/projects/createplain/overview');
    ok(r.body?.overview?.source === 'default', 'no-signal project keeps the unwritten default');
    // UI create (dashboard client header) -> suggest only, never write
    {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FlowBoard-Client': 'dashboard' },
        body: JSON.stringify({ name: 'createui', displayName: 'Research Wiki', description: 'research notes and docs' }),
      });
      const body = await res.json().catch(() => null);
      ok(res.status === 201 && body?.overview?.mode === 'suggested' && body.overview.applied === false
         && body.overview.preset === 'knowledge',
         'UI create suggests a preset without applying it');
      const g = await api('GET', '/projects/createui/overview');
      ok(g.body?.overview?.source === 'default', 'UI create leaves the overview unwritten (still default)');
    }

    // still-default nudge (T-365-3): a UI-created project (no auto-apply) that
    // later gains tasks gets a gentle best-fit nudge on GET overview.
    {
      // Keyword lives ONLY in the displayName (neutral project name) so this
      // exercises the existing-project signal path through fbMeta.getProject —
      // which stores the column as display_name (not displayName).
      await fetch(`http://127.0.0.1:${PORT}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FlowBoard-Client': 'dashboard' },
        body: JSON.stringify({ name: 'svc-alpha', displayName: 'Backend API' }),
      });
      let g = await api('GET', '/projects/svc-alpha/overview');
      ok(g.body?.overview?.source === 'default' && !g.body.overview.nudge,
         'a still-default project with no tasks gets no nudge');
      await api('POST', '/projects/svc-alpha/tasks', { title: 'do a thing' });
      g = await api('GET', '/projects/svc-alpha/overview');
      ok(g.body?.overview?.nudge && g.body.overview.nudge.suggested?.preset === 'coding'
         && g.body.overview.nudge.taskCount >= 1,
         'a still-default project with tasks gets a best-fit nudge (from displayName)');
    }

    // validation failures
    r = await api('PUT', '/projects/ov/overview', { version: 1, widgets: [{ id: 'x', type: 'evil-widget', grid: { x: 0, y: 0, w: 4, h: 2 } }] });
    ok(r.status === 400 && JSON.stringify(r.body?.errors).includes('not a registered widget'), 'unknown widget type is rejected (trusted registry)');
    r = await api('PUT', '/projects/ov/overview', { version: 1, widgets: [{ id: 'x', type: 'next-up', grid: { x: 10, y: 0, w: 6, h: 2 } }] });
    ok(r.status === 400 && JSON.stringify(r.body?.errors).includes('exceeds 12'), 'grid overflow is rejected');
    r = await api('PUT', '/projects/ov/overview', { version: 2, widgets: [] });
    ok(r.status === 400, 'wrong version is rejected');
    r = await api('PUT', '/projects/ov/overview', { preset: 'nope' });
    ok(r.status === 400 && (r.body?.presets || []).includes('coding'), 'unknown preset is rejected with the preset list');

    // corrupt file degrades gracefully to the default
    fs.writeFileSync(path.join(tmp, 'projects', 'ov', 'overview.json'), '{not json');
    r = await api('GET', '/projects/ov/overview');
    ok(r.status === 200 && r.body?.overview?.source === 'default', 'corrupt overview.json falls back to the default');

    // T-557: the widget Design comes by itself only where nobody has made a layout.
    const types = answer => (answer.body?.overview?.widgets || []).map(({ type }) => type);
    const addTopic = (name) => {
      fs.mkdirSync(path.join(tmp, 'projects', name, 'design'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'projects', name, 'design', 'D-001-loans.md'), '# Loans\n');
    };
    addTopic('ov');
    r = await api('GET', '/projects/ov/overview');
    ok(!types(r).includes('design-stage') && r.body.overview.invalid?.length === 1, 'a file that cannot be read is somebody\'s layout: no design-stage by itself');
    // T-557-4: ops refine a layout. The default that is shown for one that is not valid is not somebody's.
    const own = path.join(tmp, 'projects', 'ov', 'overview.json');
    const broken = [['is no JSON', '{not json'], ['has a widget nobody knows', JSON.stringify({ version: 1, layout: 'grid', widgets: [{ id: 'mine', type: 'gone-widget', grid: { x: 0, y: 0, w: 4, h: 2 } }] })]];
    for (const [why, text] of broken) {
      fs.writeFileSync(own, text);
      r = await api('POST', '/projects/ov/overview/ops', { ops: [{ op: 'add', type: 'notes' }] });
      ok(r.status === 409 && r.body?.code === 'OVERVIEW_INVALID' && /nothing was changed/.test(r.body.error) && r.body.errors?.length === 1 && fs.readFileSync(own, 'utf8') === text,
        `ops leave a layout that ${why} as it is, and say why`);
    }
    r = await api('PUT', '/projects/ov/overview', { preset: 'knowledge' });
    ok(r.status === 200 && (await api('POST', '/projects/ov/overview/ops', { ops: [{ op: 'add', type: 'blocked' }] })).status === 200, 'a whole new layout replaces it, and ops work again');
    await api('POST', '/projects', { name: 'staged' });
    const file = path.join(tmp, 'projects', 'staged', 'overview.json');
    fs.rmSync(file, { force: true });
    r = await api('GET', '/projects/staged/overview');
    ok(r.body.overview.source === 'default' && !types(r).includes('design-stage'), 'no design-stage without a design topic');
    const without = types(r);
    addTopic('staged');
    r = await api('GET', '/projects/staged/overview');
    const cells = r.body.overview.widgets.flatMap(({ grid }) => Array.from({ length: grid.w * grid.h }, (_, i) => `${grid.x + (i % grid.w)}/${grid.y + Math.floor(i / grid.w)}`));
    ok(r.body.overview.source === 'default' && types(r)[0] === 'design-stage' && !fs.existsSync(file), 'with a topic the default layout has it, and nothing is saved');
    ok(JSON.stringify(types(r).slice(1)) === JSON.stringify(without) && new Set(cells).size === cells.length, 'every widget of the default is still there, and none overlaps');
    const high = Math.max(...r.body.overview.widgets.map(({ grid }) => grid.y + grid.h));
    ok(r.body.overview.widgets[0].grid.h === 3 && cells.length === 12 * high, 'the stage is three rows high by itself, and there is no gap');
    ok((await api('PUT', '/projects/staged/overview', { version: 1, layout: 'grid', widgets: r.body.overview.widgets })).status === 200, 'what is shown can be sent back');
    fs.rmSync(file);
    r = await api('POST', '/projects/staged/overview/ops', { ops: [{ op: 'remove', id: 'w-stats' }, { op: 'resize', id: 'w-design', size: 's' }] });
    ok(r.status === 200 && r.body.overview.widgets.find(({ id }) => id === 'w-design')?.grid.w === 4, 'ops start from the layout that is shown');
    r = await api('PUT', '/projects/staged/overview', { preset: 'default' });
    ok(r.status === 200 && !types(await api('GET', '/projects/staged/overview')).includes('design-stage'), 'a preset somebody chose stays as it is');
    r = await api('PUT', '/projects/staged/overview', { layout: 'flow', widgets: [{ type: 'design-stage', size: 'l' }, { type: 'notes' }] });
    ok(r.status === 200 && types(r).join() === 'design-stage,notes', 'flow takes it like any other widget');

    r = await api('GET', '/projects/nope/overview');
    ok(r.status === 404, 'unknown project is a 404');
  } catch (err) {
    fail++;
    failures.push(err.message);
    console.log(`  not ok - ${err.message}`);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (fail === 0) {
    console.log(`\n✅ All ${pass} checks passed`);
  } else {
    console.log(`\n❌ ${fail} failed, ${pass} passed`);
    failures.forEach(f => console.log(`  - ${f}`));
  }
  process.exit(fail > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
