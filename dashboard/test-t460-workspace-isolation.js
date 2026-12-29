'use strict';

/**
 * T-460 — test runs must never write files outside their own directory.
 *
 * Root cause: hzl-service.js resolves its own WORKSPACE/PROJECTS_DIR (used
 * for project scaffolding, specs/_index.json, etc.) from OPENCLAW_WORKSPACE
 * at require-time. When it's unset, that was the repo root, where a later
 * `git add -A` could sweep up another agent's in-flight test artifacts. Since
 * T-567 it is the default of the server, the real workspace of whoever runs
 * the tests (workspace-dir.js), and policy-ledger.js uses the same one. So any
 * test that calls into hzl-service.js's task/project-creation paths has to set
 * OPENCLAW_WORKSPACE first.
 *
 * This pins two things:
 *  1. (static) every dashboard/test-*.{js,mjs} file that requires
 *     ./hzl-service.js directly (in-process, not via a spawned server.js
 *     subprocess) and performs at least one task/project-creation call also
 *     sets OPENCLAW_WORKSPACE before that require — a guard against a future
 *     test reintroducing the leak. This is exactly the audit that found the
 *     12 test files fixed by this task (test-compliance-detection.js,
 *     test-compliance-endpoints.js, test-handoff-package.js,
 *     test-handoff-smoke-integration.js, test-hzl-integration.js,
 *     test-hzl-race-recovery.js, test-lease-ownership.js,
 *     test-review-admin-transitions.js, test-spawn-wrapper.js,
 *     test-t447-2-policy-boundary.js, test-work-state-backend.js,
 *     test-workflows.js).
 *  2. (dynamic) actually running one of those previously-leaking tests does
 *     not create <repo>/projects/ and not touch the default workspace — a
 *     check of the real behavior, not just the source text.
 *
 * /projects/ is also gitignored at the repo root: earlier versions kept files
 * there when they were started by hand.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DASHBOARD_DIR = __dirname;
const REPO_ROOT = path.resolve(DASHBOARD_DIR, '..');

// Any call into hzl-service.js that can create a task or project — these are
// the entry points that end up under PROJECTS_DIR (specs/_index.json) or
// append to the policy ledger (.audit/policy-ledger.jsonl).
const TASK_CREATION_CALL_RE = /\.createTask\(|\.createTaskWithPolicy\(|\.createTaskForMigration\(|\.createProject\(|workflowDelegate\(|workflowHandoff\(/;
const ENV_OVERRIDE_RE = /OPENCLAW_WORKSPACE/;
const HZL_REQUIRE_RE = /require\(\s*['"]\.\/hzl-service(?:\.js)?['"]\s*\)/;

// This test file itself, and its T-462 sibling, are expected to set the
// override — excluding them would be circular, so no exclusion list is
// needed; they are asserted like every other file.

function listTestFiles() {
  return fs.readdirSync(DASHBOARD_DIR)
    .filter(name => /^test-.*\.(js|mjs)$/.test(name));
}

function main() {
  // --- 1. Static guard: every hzl-service-requiring, task-creating test
  //        sets a workspace/projects/ledger override before the require. ---
  let checked = 0;
  const uncheckedButRequiring = [];
  for (const name of listTestFiles()) {
    const filePath = path.join(DASHBOARD_DIR, name);
    const source = fs.readFileSync(filePath, 'utf8');
    const requireMatch = HZL_REQUIRE_RE.exec(source);
    if (!requireMatch) continue; // doesn't touch hzl-service.js in-process
    if (!TASK_CREATION_CALL_RE.test(source)) {
      uncheckedButRequiring.push(name);
      continue; // no filesystem-touching call — nothing to leak
    }
    checked++;
    const beforeRequire = source.slice(0, requireMatch.index);
    assert.ok(ENV_OVERRIDE_RE.test(beforeRequire),
      `${name}: requires ./hzl-service.js and creates tasks/projects but does not set ` +
      'OPENCLAW_WORKSPACE before the require — this writes into the real workspace whenever it is unset in the shell');
  }
  assert.ok(checked >= 10,
    `expected to check at least 10 task-creating, hzl-service-requiring test files, checked ${checked}`);
  console.log(`T-460 static workspace-isolation guard: ${checked} task-creating test file(s) checked ` +
    `(${uncheckedButRequiring.length} more require hzl-service.js without creating tasks/projects), ` +
    'all set an override before requiring hzl-service.js');

  // --- 2. Dynamic check: actually run a previously-leaking test and make
  //        sure <repo>/projects/ is untouched. -----------------------------
  const repoProjectsDir = path.join(REPO_ROOT, 'projects');
  const before = snapshotIfExists(repoProjectsDir);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-t460-home-'));
  const { OPENCLAW_WORKSPACE: _unset, ...env } = process.env;

  try {
    execFileSync(process.execPath, ['test-hzl-integration.js'], {
      cwd: DASHBOARD_DIR,
      stdio: 'pipe',
      env: { ...env, HOME: home },
    });
    assert.equal(fs.existsSync(path.join(home, '.openclaw')), false, 'the default workspace must stay untouched');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }

  const after = snapshotIfExists(repoProjectsDir);
  assert.deepEqual(after, before,
    'running test-hzl-integration.js (the test that used PROJECT=\'test-project\' / \'other-project\' ' +
    'and originally leaked into <repo>/projects/) must not create or change <repo>/projects/');

  console.log('T-460 dynamic workspace-isolation check: test-hzl-integration.js left <repo>/projects/ untouched');
}

function snapshotIfExists(dir) {
  // A clean tree has no <repo>/projects/ at all (it's gitignored test junk
  // if present at all). Whether or not one happens to exist for other
  // reasons, this just proves the run under test didn't add or change
  // anything in it.
  if (!fs.existsSync(dir)) return null;
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(`${full}:${fs.statSync(full).mtimeMs}:${fs.statSync(full).size}`);
    }
  };
  walk(dir);
  return out.sort();
}

main();
console.log('T-460 workspace isolation tests: all passed');
