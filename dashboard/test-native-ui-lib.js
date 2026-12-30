'use strict';

/**
 * The pure logic behind the native Control UI views (T-487-8, T-515-7).
 *
 * The views themselves are React and only run inside the Gateway's Control UI;
 * what can be decided without a DOM lives in `openclaw/native-ui/lib/*.js`:
 *
 *   deep links — what the page reads from the Control UI URL.
 *
 * Run: node test-native-ui-lib.js
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const LIB_DIR = path.resolve(__dirname, '..', 'openclaw', 'native-ui', 'lib');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${error.message}`);
  }
}

function section(title) {
  console.log(`\n## ${title}`);
}

function load(file) {
  return import(pathToFileURL(path.join(LIB_DIR, file)).href);
}

async function deepLinkTests() {
  section('deep links');
  const { buildPageParams, readPageParams } = await load('deep-link.js');

  check('a selection becomes Control UI page params', () => {
    assert.deepEqual(buildPageParams({ project: 'alpha', task: 'T-001' }), { project: 'alpha', task: 'T-001' });
  });

  check('a task without a project is not a link', () => {
    assert.deepEqual(buildPageParams({ task: 'T-001' }), {});
  });

  check('params that are not identifiers are refused', () => {
    assert.deepEqual(buildPageParams({ project: '../../etc/passwd', task: 'T-1' }), {});
    assert.deepEqual(buildPageParams({ project: 'a b', task: 'T-1' }), {});
    assert.deepEqual(buildPageParams({ project: 'x'.repeat(200), task: 'T-1' }), {});
  });

  check('props round-trip back into a selection', () => {
    assert.deepEqual(readPageParams({ project: 'alpha', task: 'T-001' }), { project: 'alpha', task: 'T-001', tab: 'board', file: null });
    assert.deepEqual(readPageParams({ task: 'T-001' }), { project: null, task: null, tab: 'board', file: null });
    assert.deepEqual(readPageParams(undefined), { project: null, task: null, tab: 'board', file: null });
  });

  check('the tab and the Files file round-trip through the page params (T-499)', () => {
    const files = buildPageParams({ project: 'alpha', tab: 'files', file: 'specs/T-1-plan.md' });
    assert.deepEqual(files, { project: 'alpha', tab: 'files', file: 'specs/T-1-plan.md' });
    assert.deepEqual(readPageParams(files), { project: 'alpha', task: null, tab: 'files', file: 'specs/T-1-plan.md' });
    for (const tab of ['ideas', 'projects']) {
      const params = buildPageParams({ project: 'alpha', task: 'T-1', tab });
      assert.deepEqual(params, { project: 'alpha', task: 'T-1', tab });
      assert.deepEqual(readPageParams(params), { project: 'alpha', task: 'T-1', tab, file: null });
    }
    // Projects needs no project to be restored.
    assert.deepEqual(readPageParams(buildPageParams({ tab: 'projects' })), { project: null, task: null, tab: 'projects', file: null });
  });

  check('a link without a tab is the board, and the board is never written', () => {
    assert.deepEqual(buildPageParams({ project: 'alpha', tab: 'board' }), { project: 'alpha' });
    assert.equal(readPageParams({ project: 'alpha' }).tab, 'board');
  });

  check('an invalid tab or file in the params is ignored', () => {
    for (const tab of ['nope', 'specify', 'BOARD', '', 7, null]) {
      assert.deepEqual(buildPageParams({ project: 'alpha', tab }), { project: 'alpha' });
      assert.equal(readPageParams({ project: 'alpha', tab }).tab, 'board');
    }
    for (const file of ['../secret.md', '/etc/passwd', 'a/../../b', 'x\u0000y', 'x'.repeat(600), '', 42]) {
      assert.deepEqual(buildPageParams({ project: 'alpha', tab: 'files', file }), { project: 'alpha', tab: 'files' });
      assert.equal(readPageParams({ project: 'alpha', tab: 'files', file }).file, null);
    }
    // A file belongs to Files only, and to a project.
    assert.deepEqual(buildPageParams({ project: 'alpha', tab: 'ideas', file: 'a.md' }), { project: 'alpha', tab: 'ideas' });
    assert.equal(readPageParams({ project: 'alpha', tab: 'ideas', file: 'a.md' }).file, null);
    assert.equal(readPageParams({ tab: 'files', file: 'a.md' }).file, null);
  });
}

async function main() {
  await deepLinkTests();
  console.log(`\n${failed ? '❌' : '✅'} native UI lib: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
