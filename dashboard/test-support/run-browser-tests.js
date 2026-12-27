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
const usesBrowser = file => /require\('(?:\.\/test-support\/(?:browser-harness|prototype-browser)\.js|puppeteer-core)'\)/.test(fs.readFileSync(path.join(ROOT, file), 'utf8'));

/** The files `npm test` runs, in its order. */
function allTests() {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return [...new Set(`${scripts.pretest} && ${scripts.test}`.split(' && ').map(command => command.replace(/^node /, '')))];
}

function browserTests(shard = '1/1') {
  const [part, parts] = shard.split('/').map(Number);
  if (!(part >= 1 && part <= parts)) throw new Error(`--shard=${shard}: use 1/3, 2/3 or 3/3 for three parts`);
  return allTests().filter(usesBrowser).filter((file, index) => index % parts === part - 1);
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
