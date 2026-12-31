'use strict';

/**
 * Runs the browser tests of `npm test` (T-543-31), all of them also after a failure, and
 * says how long each took. `--shard=2/3` runs the second of three parts.
 *
 * There is no list to keep: a browser test is one that loads the harness or Puppeteer.
 * test-browser-harness.js proves that every test is in `npm test`, and that CI runs all parts.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/**
 * Seconds the slow ones took in CI, only to give the parts about the same length. A test
 * that is not here counts as a short one and is run all the same.
 */
const SLOW = {
  'test-task-view-e2e.js': 420, 'test-design-plan-dialog-e2e.js': 370, 'test-design-screenshots-e2e.js': 310,
  'test-files-conflict-e2e.js': 265, 'test-design-question-images-e2e.js': 230, 'test-design-points-e2e.js': 205,
  'test-design-prototype-isolation-e2e.js': 75, 'test-design-prototype-gestures-e2e.js': 80, 'test-design-reach-e2e.js': 180,
  'test-design-list-e2e.js': 170, 'test-design-new-topic-e2e.js': 140, 'test-design-tasks-e2e.js': 110,
  'test-design-stage-e2e.js': 890, 'test-design-approval-e2e.js': 340, 'test-task-panel-late-answers-e2e.js': 100,
  'test-native-conversation-e2e.js': 80, 'test-task-panel-unsaved-e2e.js': 70, 'test-dashboard-shell.js': 60, 'test-files-unsaved-e2e.js': 50,
  'test-design-prototypes-e2e.js': 110, 'test-design-area-e2e.js': 80, 'test-design-deep-text-e2e.js': 65,
};
const usesBrowser = file => /require\('(?:\.\/test-support\/(?:browser-harness|prototype-browser)\.js|puppeteer-core)'\)/.test(fs.readFileSync(path.join(ROOT, file), 'utf8'));

/** The files `npm test` runs, in its order. */
function allTests() {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return [...new Set(`${scripts.pretest} && ${scripts.test}`.split(' && ').map(command => command.replace(/^node /, '')))];
}

function browserTests(shard = '1/1') {
  const [part, parts] = shard.split('/').map(Number);
  if (!(part >= 1 && part <= parts)) throw new Error(`--shard=${shard}: use 1/3, 2/3 or 3/3 for three parts`);
  const seconds = file => SLOW[file] || 8;
  const files = allTests().filter(usesBrowser);
  const lengths = Array(parts).fill(0);
  const partOf = new Map();
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a))) { // the longest first, each to the shortest part
    const shortest = lengths.indexOf(Math.min(...lengths));
    partOf.set(file, shortest + 1);
    lengths[shortest] += seconds(file);
  }
  return files.filter(file => partOf.get(file) === part);
}

if (require.main === module) {
  const { BROWSER, noBrowser } = require('./browser-harness.js');
  const why = noBrowser();
  if (why) throw new Error(why);
  const files = browserTests(process.argv[2]?.replace(/^--shard=/, ''));
  console.log(`${files.length} browser tests in ${spawnSync(BROWSER, ['--version'], { encoding: 'utf8' }).stdout?.trim() || BROWSER}`);
  const results = files.map((file) => {
    console.log(`\n=== ${file}`);
    const started = Date.now();
    const { status, signal } = spawnSync(process.execPath, [file], { cwd: ROOT, stdio: 'inherit' });
    return { file, seconds: (Date.now() - started) / 1000, failed: status !== 0, how: signal || `exit ${status}` };
  });
  console.log('\n=== Result');
  for (const { file, seconds, failed, how } of results) console.log(`${failed ? '❌' : '✅'} ${seconds.toFixed(1).padStart(6)} s  ${file}${failed ? ` (${how})` : ''}`);
  const failed = results.filter(result => result.failed).length;
  console.log(`${results.length - failed} of ${results.length} passed, ${Math.round(results.reduce((sum, { seconds }) => sum + seconds, 0))} s`);
  process.exitCode = failed || !results.length ? 1 : 0;
}

module.exports = { allTests, browserTests, usesBrowser };
