'use strict';

/**
 * T-543-26: a browser test without the built page inside OpenClaw does not look like a complete
 * one. In CI it fails, elsewhere its last lines say what was not tested and what helps.
 *
 * Run: node test-browser-harness.js
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

process.exitCode = 1; // until the end is reached

// A browser test that is over at once. `built` is whether its page is there.
const run = (built, env) => spawnSync(process.execPath, ['-e', `
  const fs = require('node:fs');
  const there = fs.existsSync;
  fs.existsSync = file => (String(file).includes('control-ui') ? ${built} : there(file));
  const r = require('./test-support/browser-harness.js').reporter('Some test');
  r.ok(true, 'the dashboard');
  const dir = require('./test-support/native-page.js').bundleDir(r);
  if (dir) r.ok(true, 'the page inside OpenClaw');
  r.done();
`], { cwd: __dirname, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
const lastLine = ({ stdout }) => stdout.trim().split('\n').at(-1);

const built = run(true, { CI: 'true' });
assert.deepEqual([built.status, lastLine(built)], [0, '✅ Some test: all 2 checks passed'], built.stderr);
console.log('  ok - with the build nothing is said');

const local = run(false, {});
assert.equal(local.status, 0, local.stderr);
assert.match(lastLine(local), /NOT TESTED: the page inside OpenClaw.*run `npm run build:plugin` in the repository root$/);
console.log('  ok - without it, the last line says what was not tested, and what to run');

const ci = run(false, { CI: 'true' });
assert.equal(ci.status, 1);
assert.match(ci.stdout, /not ok - NOT TESTED: the page inside OpenClaw/);
console.log('  ok - in CI that is a failure');

for (const file of fs.readdirSync(__dirname).filter(name => /^test-.*\.js$/.test(name) && name !== path.basename(__filename))) {
  const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
  assert.ok(!text.includes('bundleDir()') && !/skip - .*not built/.test(text), `${file} has to give bundleDir its reporter`);
}
console.log('  ok - every browser test says it this way');

process.exitCode = 0;
