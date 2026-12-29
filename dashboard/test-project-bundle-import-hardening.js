'use strict';

/**
 * T-540 regression tests for the project bundle import boundary:
 *   A2  PROJECT.md is only published at the project root with the explicit
 *       importProjectMd opt-in; the preview lists every path and flags
 *       agent-loaded files.
 *   A4  deep nesting is a 400 JSON error, not a stack overflow.
 *   A5  specs/_index.json and non-Markdown files are outside the boundary.
 *   A7  answer-before-question history is reported by the preview; a failed
 *       import that left no project can be cleaned up and releases the name;
 *       error codes never degrade to the string "undefined".
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createBundle } = require('./project-bundle-schema.js');
const { validateBundle } = require('./project-bundle-validator.js');
const { previewBundle, parseJsonBody } = require('./project-bundle-import-preview.js');
const { withIsolatedDashboard } = require('./test-support/server-harness.js');

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed += 1; console.log(`  ✓ ${msg}`); }

function bundleWith({ files, specs = [], tasks, history, bundleId = 'hardening-fixture' } = {}) {
  return createBundle({
    project: { slug: 'hardening-fixture', displayName: 'Hardening Fixture', description: 'Generic fixture.', taskDiscipline: 'development' },
    tasks: tasks || [{
      id: 'T-001', title: 'Fixture task', status: 'open', priority: 'medium', description: 'Fixture.',
      created: '2026-08-01', completed: null, enteredStatusAt: '2026-08-01T10:00:00.000Z', order: null,
      workState: 'working', workStateDetails: { reason: null, waitingFor: null, responsible: null, checkAgainAt: null, setAt: null },
    }],
    specs,
    files: files || [
      { path: 'PROJECT.md', content: '# Imported\n\n# Active Project: somewhere-else\n' },
      { path: 'context/NOTES.md', content: '# Notes\n' },
    ],
    history,
  }, { bundleId, includeHistory: history !== undefined, createdAt: '2026-08-26T10:00:00.000Z' });
}

async function post(ctx, url, body, headers = {}) {
  const response = await fetch(`${ctx.base}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.flowboard.project+json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null), type: response.headers.get('content-type') };
}

function codes(result) {
  return (result.errors || []).map(error => error.code);
}

async function main() {
  console.log('\n— Unit: content boundary (A5) and history order (A7)');
  {
    const index = bundleWith({ files: [{ path: 'specs/_index.json', content: '{"T-001":"../../x"}' }] });
    ok(previewBundle(bundleWith()).ok, 'baseline fixture is valid');
    ok(codes(previewBundle(index)).includes('IMPORT_PATH_FORBIDDEN'), 'files: specs/_index.json is rejected by the preview');
    const upper = bundleWith({ files: [{ path: 'specs/_INDEX.JSON', content: '{}' }] });
    ok(codes(previewBundle(upper)).includes('IMPORT_PATH_FORBIDDEN'), 'files: _index.json is blocked case-insensitively');
    const nonMd = bundleWith({ files: [{ path: 'context/run.sh', content: 'echo hi\n' }] });
    ok(codes(previewBundle(nonMd)).includes('IMPORT_PATH_FORBIDDEN'), 'files: only Markdown is importable');
    const specIndex = bundleWith({ specs: [{ path: 'specs/_index.json', taskId: 'T-001', content: '{}' }], files: [] });
    ok(!previewBundle(specIndex).ok, 'specs: _index.json is rejected');

    // T-541: names a volume may take for the same.
    const pathsOf = (...paths) => previewBundle(bundleWith({ files: paths.map((name) => ({ path: name, content: '# x\n' })) }));
    const imported = (name) => pathsOf(name).preview?.fileList.map(({ path: shown, importAs }) => [shown, importAs]);
    assert.deepEqual([imported('Context/a.md'), imported('SPECS/Notes/B.md'), imported('context/Sub/C.md')],
      [[['context/a.md', 'context/a.md']], [['specs/Notes/B.md', 'specs/Notes/B.md']], [['context/Sub/C.md', 'context/Sub/C.md']]]);
    ok(true, 'Context/ and SPECS/ are the folders FlowBoard has, names below them stay');
    ok(codes(pathsOf('Design/D-001-loans.md')).includes('IMPORT_PATH_FORBIDDEN'), 'design/ is only known in lower case');
    ok(codes(pathsOf('Context/a.md', 'context/A.md')).includes('PATH_CASE_COLLISION'), 'two names that end up as one are refused');
    ok(codes(pathsOf('context/caf\u00e9.md', 'context/cafe\u0301.md')).includes('PATH_CASE_COLLISION'), 'also if only the accent is written in another way');
    assert.deepEqual(imported('context/cafe\u0301.md'), [['context/cafe\u0301.md', 'context/cafe\u0301.md']]);
    ok(true, 'a single one keeps its spelling, so that links in the text still fit');
    ok(['context/AGENTS\u200b.md', 'context/\uff21GENTS.md'].every((name) => codes(pathsOf(name)).includes('IMPORT_PATH_FORBIDDEN')), 'invisible or wide letters do not hide a reserved name');

    const history = {
      comments: [
        { id: 'c-answer', taskId: 'T-001', body: 'Answer first', kind: 'answer', questionId: 'c-question', createdAt: '2026-08-01T10:00:00.000Z', sequence: 0 },
        { id: 'c-question', taskId: 'T-001', body: 'Question later', kind: 'question', createdAt: '2026-08-01T11:00:00.000Z', sequence: 1 },
      ],
      checkpoints: [],
    };
    const reversed = previewBundle(bundleWith({ history }));
    ok(codes(reversed).includes('REFERENCE_ORDER_INVALID'), 'preview reports an answer that precedes its question');
    const orphan = previewBundle(bundleWith({ history: { comments: [
      { id: 'c-1', taskId: 'T-001', body: 'Orphan answer', kind: 'answer', createdAt: '2026-08-01T10:00:00.000Z', sequence: 0 },
    ], checkpoints: [] } }));
    ok(codes(orphan).includes('REFERENCE_MISSING'), 'preview reports an answer without a question');
    const ordered = previewBundle(bundleWith({ history: { comments: [
      { id: 'c-q', taskId: 'T-001', body: 'Question', kind: 'question', createdAt: '2026-08-01T10:00:00.000Z', sequence: 0 },
      { id: 'c-a', taskId: 'T-001', body: 'Answer', kind: 'answer', questionId: 'c-q', createdAt: '2026-08-01T11:00:00.000Z', sequence: 1 },
    ], checkpoints: [] } }));
    ok(ordered.ok, 'question-before-answer history stays valid');

    let deep = 'null';
    for (let i = 0; i < 20000; i += 1) deep = `[${deep}]`;
    let deepCode = null;
    try { parseJsonBody(Buffer.from(`{"manifest":${deep}}`)); } catch (error) { deepCode = error.code; }
    ok(deepCode === 'BUNDLE_TOO_DEEP', 'deeply nested JSON is refused before any recursive scan');

    // T-541: small files that kept the server busy for seconds, or ended in a stack overflow.
    const codeOf = (text) => { try { parseJsonBody(Buffer.from(text)); return null; } catch (error) { return error.code; } };
    ok(codeOf(`{"tasks":[${'0,'.repeat(2_000_000)}0]}`) === 'BUNDLE_TOO_MANY_VALUES', 'more than two million values are refused before any scan');
    ok(codeOf(`{"tasks":[${'0,'.repeat(1_900_000)}0]}`) === null, 'fewer are looked at');
    const crowded = { ...bundleWith(), tasks: Array.from({ length: 200_000 }, () => ({})) };
    const refused = validateBundle(crowded);
    ok(!refused.ok && refused.errors.some(({ code, path: at }) => code === 'LIMIT_EXCEEDED' && at === 'tasks'), 'a list that is too long is an error');
    ok(!refused.errors.some(({ path: at }) => at.startsWith('tasks[')), `and its entries are not checked one by one (${refused.errors.length} errors)`);
    const many = validateBundle({ ...bundleWith(), tasks: Array.from({ length: 9_000 }, () => ({})) });
    ok(!many.ok && many.errors.length === 1000, `not more than 1000 errors are kept (${many.errors.length})`);
    const chain = (length, last) => Array.from({ length }, (_, index) => ({
      ...bundleWith().tasks[0], id: `T-${index + 1}`, specFile: null, dependsOn: index + 1 < length ? [`T-${index + 2}`] : last,
    }));
    const dependencyCodes = (tasks) => codes(previewBundle(bundleWith({ tasks, specs: [], history: undefined })));
    ok(!dependencyCodes(chain(10_000, [])).length, 'ten thousand tasks that wait for one another are a valid bundle');
    ok(dependencyCodes(chain(10_000, ['T-1'])).join() === 'DEPENDENCY_CYCLE', 'a circle through all of them is found');
    ok(dependencyCodes(chain(3, ['T-2'])).join() === 'DEPENDENCY_CYCLE' && !dependencyCodes(chain(3, [])).length, 'so is a small one, and only that');
  }

  console.log('\n— Unit: preview lists files and flags agent context (A2)');
  {
    const result = previewBundle(bundleWith());
    ok(result.ok, 'fixture is valid');
    const list = result.preview.fileList;
    ok(Array.isArray(list) && list.length === 2, 'preview lists every content path');
    const projectMd = list.find(file => file.path === 'PROJECT.md');
    ok(projectMd.agentLoadedInSource === true && projectMd.agentLoaded === false, 'PROJECT.md is flagged, but not agent-loaded without opt-in');
    ok(projectMd.importAs === 'context/imported-PROJECT.md', 'PROJECT.md defaults to context/imported-PROJECT.md');
    ok(result.preview.agentContext.projectMdPresent === true && result.preview.agentContext.importProjectMd === false, 'agentContext reports the default-off opt-in');
    const optedIn = previewBundle(bundleWith(), { importProjectMd: true });
    ok(optedIn.preview.fileList.find(file => file.path === 'PROJECT.md').agentLoaded === true, 'opt-in preview marks PROJECT.md as agent-loaded');
    const collide = previewBundle(bundleWith({ files: [
      { path: 'PROJECT.md', content: '# P\n' },
      { path: 'context/imported-PROJECT.md', content: '# Earlier import\n' },
    ] }));
    ok(collide.preview.agentContext.projectMdImportAs === 'context/imported-PROJECT-2.md', 'context destination never collides with bundle content');
  }

  await withIsolatedDashboard(async (ctx) => {
    console.log('\n— HTTP: PROJECT.md opt-in (A2)');
    {
      const imported = await post(ctx, '/api/projects/import?targetName=no-optin', bundleWith({ bundleId: 'no-optin' }));
      ok(imported.status === 201, `default import succeeds (${imported.status})`);
      const root = fs.readFileSync(path.join(ctx.projectsDir, 'no-optin', 'PROJECT.md'), 'utf8');
      ok(!root.includes('somewhere-else'), 'bundle PROJECT.md does not replace the project PROJECT.md by default');
      const kept = fs.readFileSync(path.join(ctx.projectsDir, 'no-optin', 'context', 'imported-PROJECT.md'), 'utf8');
      ok(kept.includes('somewhere-else'), 'bundle PROJECT.md is kept as context/imported-PROJECT.md');

      const optIn = await post(ctx, '/api/projects/import?targetName=with-optin&importProjectMd=true', bundleWith({ bundleId: 'with-optin' }));
      ok(optIn.status === 201, `opt-in import succeeds (${optIn.status})`);
      const replaced = fs.readFileSync(path.join(ctx.projectsDir, 'with-optin', 'PROJECT.md'), 'utf8');
      ok(replaced.includes('# Imported'), 'explicit opt-in publishes PROJECT.md at the root');
      ok(!fs.existsSync(path.join(ctx.projectsDir, 'with-optin', 'context', 'imported-PROJECT.md')), 'opt-in does not also write the context copy');

      const upper = await post(ctx, '/api/projects/import?targetName=upper-case', bundleWith({ bundleId: 'upper-case', files: [{ path: 'Context/NOTES.md', content: '# Notes\n' }] }));
      ok(upper.status === 201 && fs.readdirSync(path.join(ctx.projectsDir, 'upper-case')).filter((name) => /^context$/i.test(name)).join() === 'context', `Context/ of a bundle lands in context/ (${upper.status} ${upper.body?.code})`);
      ok(fs.readFileSync(path.join(ctx.projectsDir, 'upper-case', 'context', 'NOTES.md'), 'utf8') === '# Notes\n', 'with its content');

      const preview = await post(ctx, '/api/projects/import/preview?targetName=preview-only', bundleWith());
      ok(preview.status === 200 && Array.isArray(preview.body.fileList), 'HTTP preview returns the file list');
    }

    console.log('\n— HTTP: boundary and malformed bodies (A4/A5)');
    {
      const index = await post(ctx, '/api/projects/import?targetName=index-attempt', bundleWith({ bundleId: 'idx', files: [{ path: 'specs/_index.json', content: '{}' }] }));
      ok(index.status === 422 && !fs.existsSync(path.join(ctx.projectsDir, 'index-attempt')), `import refuses specs/_index.json (${index.status})`);
      let deep = '1';
      for (let i = 0; i < 20000; i += 1) deep = `[${deep}]`;
      const tooDeep = await post(ctx, '/api/projects/import/preview', `{"files":${deep}}`);
      ok(tooDeep.status === 400 && tooDeep.body?.code === 'BUNDLE_TOO_DEEP', `deep nesting is a 400 JSON error (${tooDeep.status} ${tooDeep.body?.code})`);
      ok(!JSON.stringify(tooDeep.body).includes('RangeError') && !JSON.stringify(tooDeep.body).includes(' at '), 'no stack trace in the response');
    }

    console.log('\n— HTTP: failed imports do not reserve names forever (A7)');
    {
      const failed = await post(ctx, '/api/projects/import?targetName=stuck-name', bundleWith({ bundleId: 'stuck-a' }), { 'X-FlowBoard-Test-Import-Failure': 'staging' });
      ok(failed.status === 500 && failed.body.state === 'failed', 'injected staging failure leaves a failed journal');
      ok(failed.body.code !== 'undefined' && /^[A-Z0-9_:-]+$/.test(failed.body.code), `error code is a real code (${failed.body.code})`);
      const reserved = await ctx.api('POST', '/projects', { name: 'stuck-name', displayName: 'Stuck' });
      ok(reserved.status === 409, 'name stays reserved for a resume while the journal is failed');
      const other = await post(ctx, '/api/projects/import?targetName=stuck-name', bundleWith({ bundleId: 'stuck-b' }));
      ok(other.status === 201, `a different bundle may take over an empty failed import (${other.status} ${other.body?.code})`);
      const journals = (await ctx.api('GET', '/projects/import/status?targetName=stuck-name')).body.journals;
      ok(journals.some(j => j.importId === failed.body.importId && j.state === 'cleaned'), 'the superseded journal is closed as cleaned');

      const failed2 = await post(ctx, '/api/projects/import?targetName=cleanup-name', bundleWith({ bundleId: 'cleanup-a' }), { 'X-FlowBoard-Test-Import-Failure': 'staging' });
      ok(failed2.body.state === 'failed', 'second failed import');
      const cleaned = await ctx.api('POST', `/projects/import/${failed2.body.importId}/cleanup`, {});
      ok(cleaned.status === 200 && cleaned.body.journal.state === 'cleaned', `cleanup endpoint closes an empty failure (${cleaned.status})`);
      const created = await ctx.api('POST', '/projects', { name: 'cleanup-name', displayName: 'Cleanup Name' });
      ok(created.status === 201, `name is free after cleanup (${created.status})`);
      const listed = (await ctx.api('GET', '/projects')).body.projects.some(project => project.name === 'cleanup-name');
      ok(listed, 'a project created after cleanup is visible (not hidden as pending import)');

      const failed3 = await post(ctx, '/api/projects/import?targetName=partial-name', bundleWith({ bundleId: 'partial-a' }), { 'X-FlowBoard-Test-Import-Failure': 'task' });
      ok(failed3.body.state === 'failed', 'failure after project registration');
      const refused = await ctx.api('POST', `/projects/import/${failed3.body.importId}/cleanup`, {});
      ok(refused.status === 409 && refused.body.code === 'IMPORT_NOT_CLEANABLE', 'cleanup refuses a failure that already registered the project');
      const resumed = await post(ctx, '/api/projects/import?targetName=partial-name', bundleWith({ bundleId: 'partial-a' }));
      ok(resumed.status === 201, 'that failure stays resumable with the same bundle');
    }
  }, { env: { NODE_ENV: 'test' } });

  console.log(`\nProject bundle import hardening: ${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
