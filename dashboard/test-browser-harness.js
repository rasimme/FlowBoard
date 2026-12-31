'use strict';

/**
 * T-543-26: a browser test without the built page inside OpenClaw does not look like a complete
 * one. In CI it fails, elsewhere its last lines say what was not tested and what helps.
 * T-543-31: the same holds without a browser or the built dashboard, for every browser test. And
 * every test file is in `npm test`, and every browser test in one part of the `browser` job in CI.
 *
 * Run: node test-browser-harness.js
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { allTests, browserTests, usesBrowser } = require('./test-support/run-browser-tests.js');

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

const inCi = run(false, { CI: 'true' });
assert.equal(inCi.status, 1);
assert.match(inCi.stdout, /not ok - NOT TESTED: the page inside OpenClaw/);
console.log('  ok - in CI that is a failure');

for (const file of fs.readdirSync(__dirname).filter(name => /^test-.*\.js$/.test(name) && name !== path.basename(__filename))) {
  const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
  assert.ok(!text.includes('bundleDir()') && !/skip - .*not built/.test(text), `${file} has to give bundleDir its reporter`);
  // Without a browser a test is left out, also where the plugin is not built.
  if (text.includes('bundleDir(r)')) assert.ok(text.indexOf('withDashboard(async') > 0 && text.indexOf('withDashboard(async') < text.indexOf('bundleDir(r)'), `${file} has to ask for the build within withDashboard`);
}
console.log('  ok - every browser test says it this way');


// The browser itself. The tests are really started, but none of them gets one.
const none = path.join(os.tmpdir(), 'no-browser-here');
const start = (file, env) => spawnSync(process.execPath, [file], { cwd: __dirname, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: os.tmpdir(), ...env } });
const own = path.basename(__filename);
const needing = browserTests().filter(file => file !== own);
assert.ok(needing.length > 40, `only ${needing.length} browser tests found`);
for (const file of needing) {
  const { status, stdout, stderr } = start(file, { CI: 'true', FLOWBOARD_TEST_BROWSER: none });
  assert.ok(status !== 0 && `${stdout}${stderr}`.includes(`NOT TESTED: there is no browser at ${none}`), `${file} has to fail in CI without a browser: ${status}\n${stdout}${stderr}`);
}
console.log(`  ok - in CI, each of the ${needing.length} browser tests fails without a browser`);

const [example] = needing;
const skipped = start(example, { FLOWBOARD_TEST_BROWSER: none });
assert.equal(skipped.status, 0, skipped.stderr);
assert.match(lastLine(skipped), /NOT TESTED: there is no browser.*install Microsoft Edge/);
const leftOut = start(example, { CI: 'true', FLOWBOARD_TEST_BROWSER: 'none' });
assert.equal(leftOut.status, 0, leftOut.stderr);
assert.match(lastLine(leftOut), /skip - left out here.*npm run test:browser/);
console.log('  ok - elsewhere the last line says it, and `none` leaves them out on purpose');

const files = fs.readdirSync(__dirname).filter(name => /^test-.*\.m?js$/.test(name));
assert.deepEqual(files.filter(file => !allTests().includes(file)), [], 'every test file has to be in `npm test`');
for (const file of [...files, ...fs.readdirSync(path.join(__dirname, 'test-support')).map(name => `test-support/${name}`)]) {
  if (file === own || file === 'test-support/browser-harness.js') continue;
  const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
  assert.ok(!/Microsoft Edge\.app|executablePath: (?!BROWSER\b)/.test(text), `${file} has to take BROWSER from browser-harness.js`);
  assert.ok(!/test-support\/(?:browser-harness|prototype-browser)/.test(text) || file.startsWith('test-support/') || usesBrowser(file), `${file} names the browser harness, but not as require('./test-support/….js'): test:browser would not run it`);
  assert.ok(!text.includes('puppeteer') || file.startsWith('test-support/') || usesBrowser(file), `${file} uses Puppeteer, but test:browser does not run it`);
}
console.log('  ok - every test is in `npm test`, and finds the browser in one place');

const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
const job = name => ci.split(/^  (?=[\w-]+:$)/m).find(text => text.startsWith(`${name}:`)) || '';
const parts = JSON.parse(/^ +part: (\[.*\])$/m.exec(job('browser'))?.[1] || '[]');
assert.match(job('browser'), new RegExp(`run: npm run test:browser -- --shard=\\$\\{\\{ matrix\\.part \\}\\}/${parts.length}\n`));
assert.deepEqual(parts.flatMap(part => browserTests(`${part}/${parts.length}`)).sort(), browserTests().sort(), 'the parts have to be all browser tests, each once');
assert.match(job('test'), /run: npm test\n(?: +.*\n)*? +FLOWBOARD_TEST_BROWSER: none\n/);
assert.ok(!/FLOWBOARD_TEST_BROWSER: none/.test(job('browser')), 'the browser job must not leave them out');
console.log(`  ok - in CI the job \`browser\` runs all of them in ${parts.length} parts, and \`test\` everything else`);

process.exitCode = 0;
