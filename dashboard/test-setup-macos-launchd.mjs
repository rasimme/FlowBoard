#!/usr/bin/env node
// Regression coverage for scripts/setup.mjs macOS launchd configuration.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DASH = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(DASH);
const LABEL = 'ai.openclaw.flowboard-dashboard';

let pass = 0;
let fail = 0;
const failures = [];

function ok(condition, message) {
  if (condition) {
    pass += 1;
    console.log(`  ok - ${message}`);
  } else {
    fail += 1;
    failures.push(message);
    console.log(`  not ok - ${message}`);
  }
}

function readLines(path) {
  try {
    return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function createInstallerFixtures() {
  const next = () => randomBytes(32).toString('hex');
  return Object.freeze({
    persistedJwt: next(),
    persistedBot: next(),
    shellJwt: next(),
    launchctlStdout: next(),
    launchctlStderr: next(),
    failedLaunchctlStdout: next(),
    failedLaunchctlStderr: next(),
  });
}

const INSTALLER_FIXTURES = createInstallerFixtures();

function makeHarness(initialPlist) {
  const dir = mkdtempSync(join(tmpdir(), 'fb-setup-launchd-'));
  const bin = join(dir, 'bin');
  const home = join(dir, 'home');
  const plistDir = join(home, 'Library', 'LaunchAgents');
  const plistPath = join(plistDir, `${LABEL}.plist`);
  const logDir = join(home, 'Library', 'Logs', 'FlowBoard');
  const logPath = join(logDir, 'flowboard-dashboard.log');
  const legacyArchivePath = join(logDir, 'flowboard-dashboard.legacy.log');
  const legacyLogPath = join(dir, 'legacy-flowboard-dashboard.log');
  mkdirSync(bin, { recursive: true });
  mkdirSync(plistDir, { recursive: true });
  writeFileSync(plistPath, initialPlist, { mode: 0o644 });

  const commandLog = join(dir, 'commands.log');
  const plutilBin = join(bin, 'plutil');
  writeFileSync(plutilBin, `#!/usr/bin/env python3
import json
import plistlib
import sys

with open(sys.argv[-1], 'rb') as handle:
    value = plistlib.load(handle)
sys.stdout.write(json.dumps(value))
`, { mode: 0o755 });
  for (const command of ['npm', 'launchctl']) {
    const body = command === 'npm'
      ? `if (process.argv[2] === '--version') console.log('10.0.0');`
      // Like launchd: after `bootout` the old service is still there for a while, and until
      // then a new one cannot be started (T-541).
      : `const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const stateFile = process.env.FAKE_COMMAND_LOG + '.state';
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8'))
  : { loaded: true, ending: 0, failures: Number(process.env.FAKE_LAUNCHCTL_START_FAILURES || 0) };
const end = (status) => { writeFileSync(stateFile, JSON.stringify(state)); process.exit(status); };
if (process.argv[2] === 'bootout') {
  state.loaded = false;
  state.ending = Number(process.env.FAKE_LAUNCHCTL_ENDING || 0);
  end(0);
}
if (process.argv[2] === 'bootstrap') {
  if (state.ending > 0 || state.failures > 0) {
    if (state.failures > 0) state.failures -= 1;
    state.loaded = Boolean(process.env.FAKE_LAUNCHCTL_LOADS_ANYWAY);
    process.stderr.write('Bootstrap failed: 5: Input/output error\\n');
    end(5);
  }
  state.loaded = true;
  end(0);
}
if (process.argv[2] === 'print') {
  if (state.ending > 0) { state.ending -= 1; end(0); }
  if (!state.loaded) end(113);
  if (process.env.FAKE_LAUNCHCTL_PRINT_STDOUT) process.stdout.write(process.env.FAKE_LAUNCHCTL_PRINT_STDOUT);
  if (process.env.FAKE_LAUNCHCTL_PRINT_STDERR) process.stderr.write(process.env.FAKE_LAUNCHCTL_PRINT_STDERR);
  if (process.env.FAKE_LAUNCHCTL_PRINT_STATUS) process.exit(Number(process.env.FAKE_LAUNCHCTL_PRINT_STATUS));
}`;
    writeFileSync(join(bin, command), `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
appendFileSync(process.env.FAKE_COMMAND_LOG, '${command} ' + process.argv.slice(2).join(' ') + '\\n');
${body}
process.exit(0);
`, { mode: 0o755 });
  }

  const safeEnv = {};
  for (const key of ['LANG', 'LC_ALL', 'TMPDIR']) {
    if (process.env[key]) safeEnv[key] = process.env[key];
  }

  return {
    home,
    plistPath,
    commandLog,
    env: {
      ...safeEnv,
      HOME: home,
      NODE_ENV: 'test',
      FLOWBOARD_SETUP_TEST_PLATFORM: 'darwin',
      FLOWBOARD_SETUP_TEST_PLUTIL: process.platform === 'darwin' ? '' : plutilBin,
      FLOWBOARD_SETUP_TEST_LEGACY_LOG_PATH: legacyLogPath,
      FAKE_COMMAND_LOG: commandLog,
      PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter),
    },
    logDir,
    logPath,
    legacyArchivePath,
    legacyLogPath,
    artifact() {
      const safeStat = path => {
        try { return lstatSync(path); } catch { return null; }
      };
      const aclInfo = path => {
        const result = spawnSync('/bin/ls', ['-lde', path], { encoding: 'utf8' });
        return result.status === 0 ? result.stdout : '';
      };
      const logStat = safeStat(logPath);
      const legacyStat = safeStat(legacyLogPath);
      const archiveStat = safeStat(legacyArchivePath);
      return {
        commands: readLines(commandLog),
        plist: readFileSync(plistPath, 'utf8'),
        mode: statSync(plistPath).mode & 0o777,
        plistDirMode: statSync(dirname(plistPath)).mode & 0o777,
        logMode: logStat && !logStat.isSymbolicLink() ? logStat.mode & 0o777 : null,
        logIsSymlink: Boolean(logStat?.isSymbolicLink()),
        logIsFifo: Boolean(logStat?.isFIFO?.()),
        logDirMode: existsSync(logDir) ? statSync(logDir).mode & 0o777 : null,
        plistAcl: aclInfo(plistPath),
        plistDirAcl: aclInfo(dirname(plistPath)),
        logDirAcl: aclInfo(logDir),
        logAcl: aclInfo(logPath),
        legacyExists: Boolean(legacyStat),
        legacyIsSymlink: Boolean(legacyStat?.isSymbolicLink()),
        legacyArchiveMode: archiveStat && !archiveStat.isSymbolicLink() ? archiveStat.mode & 0o777 : null,
        legacyArchiveContent: archiveStat && !archiveStat.isSymbolicLink() ? readFileSync(legacyArchivePath, 'utf8') : null,
      };
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function runSetup(args, initialPlist, extraEnv = {}, options = {}) {
  const server = createServer((req, res) => {
    if (req.url === '/api/health') {
      const statusCode = options.healthStatus || 200;
      res.writeHead(statusCode, { 'content-type': 'application/json' });
      res.end(statusCode === 200 ? '{"ok":true}' : '{"ok":false}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const harness = makeHarness(initialPlist.replaceAll('__FLOWBOARD_PORT__', String(port)));
  if (options.prepare) options.prepare(harness);

  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(ROOT, 'scripts', 'setup.mjs'), ...args], {
        cwd: ROOT,
        env: {
          ...harness.env,
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let timeout;
      child.stdout.on('data', data => { stdout += data; });
      child.stderr.on('data', data => { stderr += data; });
      child.on('error', reject);
      const finish = code => {
        if (timeout) clearTimeout(timeout);
        resolve({
          code,
          timedOut,
          stdout,
          stderr,
          ...harness.artifact(),
          ...(options.capture ? options.capture(harness) : {}),
        });
      };
      if (options.timeoutMs) {
        timeout = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, options.timeoutMs);
      }
      child.on('close', finish);
    });
  } finally {
    harness.cleanup();
    await new Promise(resolve => server.close(resolve));
  }
}

const existingPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>EnvironmentVariables</key><dict>
    <key>JWT_SECRET</key><string>${INSTALLER_FIXTURES.persistedJwt}</string>
    <key>TELEGRAM_BOT_TOKEN</key><string>${INSTALLER_FIXTURES.persistedBot}</string>
    <key>ALLOWED_USER_IDS</key><string>100</string>
    <key>DASHBOARD_ORIGIN</key><string>https://flowboard.example.invalid</string>
    <key>FLOWBOARD_ENABLE_SELF_UPDATE</key><string>true</string>
    <key>FLOWBOARD_PORT</key><string>__FLOWBOARD_PORT__</string>
    <key>CUSTOM_PROXY_LABEL</key><string>blue &amp; green</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
`;

console.log('# setup.mjs macOS launchd configuration');

let generatedLaunchdPlist = '';

{
  const launchctlStdoutSecret = INSTALLER_FIXTURES.launchctlStdout;
  const launchctlStderrSecret = INSTALLER_FIXTURES.launchctlStderr;
  const result = await runSetup(['--update'], existingPlist, {
    DASHBOARD_ORIGIN: 'https://shell-override.example.invalid',
    JWT_SECRET: INSTALLER_FIXTURES.shellJwt,
    FAKE_LAUNCHCTL_PRINT_STDOUT: launchctlStdoutSecret,
    FAKE_LAUNCHCTL_PRINT_STDERR: launchctlStderrSecret,
  });
  generatedLaunchdPlist = result.plist;
  ok(result.code === 0, 'launchd update exits successfully');
  assert.deepEqual(result.commands.map(line => line.replace(/gui\/\d+/g, 'gui/UID')), [
    'npm --version',
    'npm --version',
    'npm install --ignore-scripts --no-audit --no-fund',
    'npm run build',
    `launchctl bootout gui/UID/${LABEL}`,
    `launchctl print gui/UID/${LABEL}`,
    `launchctl bootstrap gui/UID ${result.commands[6]?.split(' ').slice(-1)[0]}`,
    `launchctl print gui/UID/${LABEL}`,
  ]);
  for (const expected of [
    `<key>JWT_SECRET</key><string>${INSTALLER_FIXTURES.persistedJwt}</string>`,
    `<key>TELEGRAM_BOT_TOKEN</key><string>${INSTALLER_FIXTURES.persistedBot}</string>`,
    '<key>ALLOWED_USER_IDS</key><string>100</string>',
    '<key>DASHBOARD_ORIGIN</key><string>https://flowboard.example.invalid</string>',
    '<key>FLOWBOARD_ENABLE_SELF_UPDATE</key><string>true</string>',
    '<key>CUSTOM_PROXY_LABEL</key><string>blue &amp; green</string>',
  ]) {
    ok(result.plist.includes(expected), `launchd update preserves ${expected.match(/<key>(.*?)<\/key>/)?.[1]}`);
  }
  ok(result.plist.includes('<key>RunAtLoad</key><true/>'), 'launchd service remains RunAtLoad');
  ok(result.plist.includes('<key>KeepAlive</key><true/>'), 'launchd service remains KeepAlive');
  ok(result.mode === 0o600, 'launchd plist is tightened to owner-only permissions');
  ok(!result.stdout.includes(INSTALLER_FIXTURES.persistedJwt), 'launchd JWT secret is not printed');
  ok(!result.stdout.includes(INSTALLER_FIXTURES.persistedBot), 'launchd bot token is not printed');
  ok(!result.plist.includes('shell-override.example.invalid'), 'update ignores an implicit shell override of persistent config');
  ok(!result.plist.includes(INSTALLER_FIXTURES.shellJwt), 'update ignores an implicit shell JWT replacement');
  ok(!result.stdout.includes(launchctlStdoutSecret) && !result.stderr.includes(launchctlStdoutSecret), 'launchctl print stdout is never relayed');
  ok(!result.stdout.includes(launchctlStderrSecret) && !result.stderr.includes(launchctlStderrSecret), 'launchctl print stderr is never relayed');
  ok(result.stdout.includes('remote auth configuration has all required variables'), 'launchd remote configuration is diagnosed');
  const expectedLogPath = join(result.plist.match(/<key>StandardOutPath<\/key><string>(.*?)<\/string>/)?.[1] || '');
  ok(expectedLogPath.endsWith('/Library/Logs/FlowBoard/flowboard-dashboard.log'), 'launchd writes to the owner-scoped Library log path');
  ok(!result.plist.includes('/tmp/flowboard-dashboard.log'), 'launchd no longer uses the predictable shared /tmp log');
  ok(result.plist.includes('<key>Umask</key><integer>63</integer>'), 'launchd service enforces owner-only file creation via umask 077');
  ok(result.logDirMode === 0o700, 'launchd log directory is owner-only');
  ok(result.plistDirMode === 0o700, 'launchd plist directory is owner-only');
  ok(result.logMode === 0o600, 'launchd log file is pre-created owner-only');
}

{
  const whitespaceAndEntities = existingPlist
    .replace('<key>CUSTOM_PROXY_LABEL</key><string>blue &amp; green</string>', '<key>CUSTOM_PROXY_LABEL</key>\n    <string>  blue &amp; &quot;green&quot;  </string>')
    .replace('<key>FLOWBOARD_PORT</key><string>__FLOWBOARD_PORT__</string>', '<key>FLOWBOARD_PORT</key>\n    <string> __FLOWBOARD_PORT__ </string>');
  const result = await runSetup(['--update'], whitespaceAndEntities);
  ok(result.code === 0, 'real plist parsing accepts whitespace and XML entities');
  ok(result.plist.includes('<key>CUSTOM_PROXY_LABEL</key><string>  blue &amp; &quot;green&quot;  </string>'), 'plist parser preserves decoded value bytes and surrounding whitespace');
}

{
  const result = await runSetup(['--update', '--override-env=DASHBOARD_ORIGIN'], existingPlist, {
    DASHBOARD_ORIGIN: 'https://explicit-override.example.invalid',
  });
  ok(result.code === 0, 'explicit launchd environment override succeeds');
  ok(result.plist.includes('<key>DASHBOARD_ORIGIN</key><string>https://explicit-override.example.invalid</string>'), 'named --override-env change is persisted');
  ok(result.stdout.includes('explicit service environment override requested for: DASHBOARD_ORIGIN'), 'explicit override is reported by key without its value');
}

// T-487-7 / T-487-10: the OpenClaw feature layer's service token and frame
// ancestors can be persisted with setup; the token is never printed.
{
  const serviceToken = randomBytes(32).toString('hex');
  const frameAncestors = 'http://127.0.0.1:18860,https://gateway.example.invalid';
  for (const dry of [true, false]) {
    const args = [...(dry ? ['--dry-run'] : []), '--update', '--override-env', 'FLOWBOARD_SERVICE_TOKEN,FLOWBOARD_FRAME_ANCESTORS'];
    const result = await runSetup(args, existingPlist, {
      FLOWBOARD_SERVICE_TOKEN: serviceToken,
      FLOWBOARD_FRAME_ANCESTORS: frameAncestors,
    });
    const label = dry ? 'launchd --dry-run' : 'launchd';
    ok(result.code === 0, `${label} override of the feature-layer variables succeeds`);
    ok(!result.stdout.includes(serviceToken) && !result.stderr.includes(serviceToken), `${label} never prints FLOWBOARD_SERVICE_TOKEN`);
    ok(result.stdout.includes('explicit service environment override requested for: FLOWBOARD_SERVICE_TOKEN, FLOWBOARD_FRAME_ANCESTORS'), `${label} reports the feature-layer override by key only`);
    ok(!result.stdout.includes('FLOWBOARD_SERVICE_TOKEN is shorter'), `${label} accepts a 64-hex service token without a length warning`);
    if (!dry) {
      ok(result.plist.includes(`<key>FLOWBOARD_SERVICE_TOKEN</key><string>${serviceToken}</string>`), 'launchd persists FLOWBOARD_SERVICE_TOKEN via --override-env');
      ok(result.plist.includes(`<key>FLOWBOARD_FRAME_ANCESTORS</key><string>${frameAncestors}</string>`), 'launchd persists FLOWBOARD_FRAME_ANCESTORS via --override-env');
      ok(result.plist.includes(`<key>JWT_SECRET</key><string>${INSTALLER_FIXTURES.persistedJwt}</string>`), 'launchd feature-layer override keeps the existing JWT_SECRET');
      ok(result.mode === 0o600, 'launchd plist holding the service token is owner-only');
    }
  }

  const withFeatureLayer = existingPlist.replace(
    '    <key>CUSTOM_PROXY_LABEL</key>',
    `    <key>FLOWBOARD_SERVICE_TOKEN</key><string>${serviceToken}</string>\n    <key>FLOWBOARD_FRAME_ANCESTORS</key><string>${frameAncestors}</string>\n    <key>CUSTOM_PROXY_LABEL</key>`,
  );
  const shellToken = randomBytes(32).toString('hex');
  const preserved = await runSetup(['--update'], withFeatureLayer, {
    FLOWBOARD_SERVICE_TOKEN: shellToken,
    FLOWBOARD_FRAME_ANCESTORS: 'https://shell-only.example.invalid',
  });
  ok(preserved.code === 0, 'launchd update with persisted feature-layer variables succeeds');
  ok(preserved.plist.includes(`<key>FLOWBOARD_SERVICE_TOKEN</key><string>${serviceToken}</string>`), 'launchd --update preserves FLOWBOARD_SERVICE_TOKEN');
  ok(preserved.plist.includes(`<key>FLOWBOARD_FRAME_ANCESTORS</key><string>${frameAncestors}</string>`), 'launchd --update preserves FLOWBOARD_FRAME_ANCESTORS');
  ok(!preserved.plist.includes(shellToken) && !preserved.plist.includes('shell-only.example.invalid'), 'launchd --update ignores unnamed shell values for the feature-layer variables');
  ok(![serviceToken, shellToken].some(value => preserved.stdout.includes(value) || preserved.stderr.includes(value)), 'launchd --update prints neither the persisted nor the shell service token');

  const shortToken = randomBytes(8).toString('hex');
  const short = await runSetup(['--dry-run', '--update', '--override-env=FLOWBOARD_SERVICE_TOKEN'], existingPlist, {
    FLOWBOARD_SERVICE_TOKEN: shortToken,
  });
  ok(short.code === 0, 'launchd dry-run with a short service token still completes');
  ok(short.stdout.includes('FLOWBOARD_SERVICE_TOKEN is shorter than 32 characters and is IGNORED'), 'setup warns that a short service token is ignored by the server');
  ok(!short.stdout.includes(shortToken), 'the short-token warning does not print the value');
}

{
  const leakedStdout = INSTALLER_FIXTURES.failedLaunchctlStdout;
  const leakedStderr = INSTALLER_FIXTURES.failedLaunchctlStderr;
  const result = await runSetup(['--update'], existingPlist, {
    FAKE_LAUNCHCTL_PRINT_STDOUT: leakedStdout,
    FAKE_LAUNCHCTL_PRINT_STDERR: leakedStderr,
    FAKE_LAUNCHCTL_PRINT_STATUS: '1',
  });
  ok(result.code === 1, 'launchctl print failure aborts setup');
  ok(!result.stdout.includes(leakedStdout) && !result.stderr.includes(leakedStdout), 'failed launchctl print stdout remains suppressed');
  ok(!result.stdout.includes(leakedStderr) && !result.stderr.includes(leakedStderr), 'failed launchctl print stderr remains suppressed');
}

// T-541: an update used to leave the dashboard stopped, when launchd had not ended the old
// service yet and refused to start the new one.
{
  const starts = result => result.commands.filter(line => line.startsWith('launchctl bootstrap')).length;
  const slow = await runSetup(['--update'], existingPlist, { FAKE_LAUNCHCTL_ENDING: '4' });
  ok(slow.code === 0 && starts(slow) === 1, `an old service that takes its time: the new one is started once it is gone (exit ${slow.code}, ${starts(slow)} attempts)`);
  const again = await runSetup(['--update'], existingPlist, { FAKE_LAUNCHCTL_START_FAILURES: '3' });
  ok(again.code === 0 && starts(again) === 4, `a start that fails is tried again (exit ${again.code}, ${starts(again)} attempts)`);
  const loaded = await runSetup(['--update'], existingPlist, { FAKE_LAUNCHCTL_START_FAILURES: '9', FAKE_LAUNCHCTL_LOADS_ANYWAY: '1' });
  ok(loaded.code === 0 && starts(loaded) === 1, `one that says it failed, but is loaded, is enough (exit ${loaded.code}, ${starts(loaded)} attempts)`);
  const never = await runSetup(['--update'], existingPlist, { FAKE_LAUNCHCTL_START_FAILURES: '99' });
  ok(never.code === 1 && starts(never) === 6, `not for ever (exit ${never.code}, ${starts(never)} attempts)`);
  ok(/could not be started and is stopped now \(Bootstrap failed: 5: Input\/output error\)\. Start it with: launchctl bootstrap gui\/\d+ \S+\.plist/.test(never.stdout), 'then it says that the dashboard is stopped, why, and how to start it');
  const stays = await runSetup(['--update'], existingPlist, { FAKE_LAUNCHCTL_ENDING: '999' });
  ok(stays.code === 1 && /has not ended yet/.test(stays.stdout), `an old service that never ends is not taken for the new one (exit ${stays.code})`);
}

// T-495: a plist that never set FLOWBOARD_PORT ran on the previous default;
// an update pins it instead of moving the dashboard to 18700.
{
  const unpinnedPlist = existingPlist.replace('    <key>FLOWBOARD_PORT</key><string>__FLOWBOARD_PORT__</string>\n', '');
  const result = await runSetup(['--dry-run', '--update'], unpinnedPlist);
  ok(result.code === 0, 'launchd update of a plist without FLOWBOARD_PORT succeeds (T-495)');
  ok(result.stdout.includes('FLOWBOARD_PORT: pinned to the previous default 18790'), 'launchd update pins the previous default port (T-495)');
  ok(result.stdout.includes('would poll http://127.0.0.1:18790/api/health'), 'launchd pinned port drives the health check (T-495)');
  ok(result.stdout.includes('plugins.entries.flowboard.config.dashboardPort 18790'), 'launchd update prints the hook command (T-495)');
}

{
  const result = await runSetup(['--dry-run', '--update'], existingPlist);
  ok(result.code === 0, 'launchd dry-run update exits successfully');
  ok(!result.commands.some(line => line.startsWith('launchctl ')), 'launchd dry-run executes no launchctl commands');
  ok(result.stdout.includes('launchctl bootstrap'), 'launchd dry-run shows service bootstrap');
  ok(result.stdout.includes('launchctl print'), 'launchd dry-run shows loaded-service verification');
  ok(!result.stdout.includes(INSTALLER_FIXTURES.persistedJwt), 'launchd dry-run never prints preserved secrets');
}

{
  const result = await runSetup(['--dry-run', '--update'], existingPlist, {}, {
    prepare(harness) {
      chmodSync(harness.plistPath, 0o644);
    },
    capture(harness) {
      return {
        plistModeAfterDryRun: statSync(harness.plistPath).mode & 0o777,
        logDirExistsAfterDryRun: existsSync(harness.logDir),
        logExistsAfterDryRun: existsSync(harness.logPath),
      };
    },
  });
  ok(result.code === 0, 'launchd dry-run remains successful with an unsafe-but-readable plist mode');
  ok(result.plistModeAfterDryRun === 0o644, 'launchd dry-run owner-only inspection does not chmod the existing plist');
  ok(!result.logDirExistsAfterDryRun && !result.logExistsAfterDryRun, 'launchd dry-run does not create or harden log paths');
  ok(!result.commands.some(line => line.startsWith('chmod ') || line.startsWith('launchctl ')), 'launchd dry-run performs no hardening or service mutation commands');
}

{
  const result = await runSetup(['--update'], existingPlist, {}, {
    prepare(harness) {
      mkdirSync(harness.logDir, { recursive: true, mode: 0o777 });
      writeFileSync(harness.logPath, 'pre-created log\n', { mode: 0o666 });
      chmodSync(harness.logDir, 0o777);
      chmodSync(harness.logPath, 0o666);
    },
  });
  ok(result.code === 0, 'same-owner pre-created launchd log is secured before use');
  ok(result.logDirMode === 0o700 && result.logMode === 0o600, 'pre-created log path permissions are tightened to owner-only');
}

if (process.platform === 'darwin') {
  const result = await runSetup(['--update'], existingPlist, {}, {
    prepare(harness) {
      mkdirSync(harness.logDir, { recursive: true, mode: 0o700 });
      writeFileSync(harness.logPath, 'acl-protected log\n', { mode: 0o600 });
      for (const [path, rule] of [
        [harness.plistPath, 'everyone allow read,write,append,execute,delete'],
        [harness.logDir, 'everyone allow read,write,append,execute,delete'],
        [harness.logPath, 'everyone allow read,write,append,execute,delete'],
      ]) {
        const acl = spawnSync('/bin/chmod', ['+a', rule, path], { stdio: 'ignore' });
        if (acl.status !== 0) throw new Error(`ACL setup failed for ${path}`);
      }
    },
  });
  ok(result.code === 0, 'permissive macOS ACLs are removed before service use');
  ok(result.mode === 0o600 && result.logDirMode === 0o700 && result.logMode === 0o600, 'ACL cleanup leaves owner-only mode bits');
  ok(!/[+]\s/.test(result.plistAcl) && !/[+]\s/.test(result.plistDirAcl) && !/[+]\s/.test(result.logDirAcl) && !/[+]\s/.test(result.logAcl), 'plist, plist directory, log directory, and log have no remaining ACL marker');
} else {
  console.log('  # macOS ACL mutation unavailable; ACL hardening test skipped');
}

{
  let victimPath;
  const result = await runSetup(['--update'], existingPlist, {}, {
    prepare(harness) {
      victimPath = join(harness.home, 'victim.log');
      mkdirSync(harness.logDir, { recursive: true, mode: 0o700 });
      writeFileSync(victimPath, 'must remain untouched\n', { mode: 0o644 });
      chmodSync(victimPath, 0o644);
      symlinkSync(victimPath, harness.logPath);
    },
    capture() {
      return {
        victimContent: readFileSync(victimPath, 'utf8'),
        victimMode: statSync(victimPath).mode & 0o777,
      };
    },
  });
  ok(result.code === 1, 'pre-created symlink at the secure log path fails closed');
  ok(result.logIsSymlink, 'unsafe secure-log symlink is not replaced or followed');
  ok(result.victimContent === 'must remain untouched\n' && result.victimMode === 0o644, 'secure-log symlink target is not modified');
  ok(!result.commands.some(line => line.startsWith('launchctl ')), 'unsafe log pre-creation aborts before stopping or bootstrapping launchd');
}

{
  let victimPath;
  const result = await runSetup(['--update'], existingPlist, {}, {
    prepare(harness) {
      victimPath = join(harness.home, 'plist-victim');
      writeFileSync(victimPath, existingPlist, { mode: 0o644 });
      chmodSync(victimPath, 0o644);
      rmSync(harness.plistPath);
      symlinkSync(victimPath, harness.plistPath);
    },
    capture() {
      return {
        victimContent: readFileSync(victimPath, 'utf8'),
        victimMode: statSync(victimPath).mode & 0o777,
      };
    },
  });
  ok(result.code === 1, 'pre-created launchd plist symlink fails closed');
  ok(result.victimContent === existingPlist && result.victimMode === 0o644, `launchd plist symlink target remains untouched (mode ${result.victimMode}, content ${JSON.stringify(result.victimContent.slice(-40))})`);
  ok(!result.commands.some(line => line.startsWith('launchctl ')), 'plist symlink rejection aborts before stopping or bootstrapping launchd');
}

{
  const result = await runSetup(['--update'], existingPlist, {}, {
    timeoutMs: 1500,
    prepare(harness) {
      mkdirSync(harness.logDir, { recursive: true, mode: 0o700 });
      const fifo = spawnSync('mkfifo', [harness.logPath], { stdio: 'ignore' });
      if (fifo.status !== 0) throw new Error('mkfifo is required for the FIFO regression test');
    },
  });
  ok(result.timedOut === false, 'pre-created FIFO log inspection never blocks');
  ok(result.code === 1, 'pre-created FIFO at the secure log path fails closed');
  ok(result.logIsFifo, 'the FIFO remains a FIFO and is not replaced or opened for writing');
  ok(result.stdout.includes('not a regular file'), 'special-file rejection is explicit');
  ok(!result.commands.some(line => line.startsWith('launchctl ')), 'FIFO rejection aborts before stopping or bootstrapping launchd');
}

{
  const result = await runSetup(['--update'], existingPlist, {}, {
    prepare(harness) {
      writeFileSync(harness.legacyLogPath, 'legacy private output\n', { mode: 0o644 });
      chmodSync(harness.legacyLogPath, 0o644);
    },
  });
  ok(result.code === 0, 'owner-owned legacy /tmp-style log migrates safely');
  ok(!result.legacyExists, 'migrated legacy log is removed from the shared path');
  ok(result.legacyArchiveMode === 0o600, 'migrated legacy log archive is owner-only');
  ok(result.legacyArchiveContent === 'legacy private output\n', 'legacy log migration preserves existing diagnostics');
}

{
  let victimPath;
  const result = await runSetup(['--update'], existingPlist, {}, {
    prepare(harness) {
      victimPath = join(harness.home, 'legacy-victim.log');
      writeFileSync(victimPath, 'legacy victim\n', { mode: 0o644 });
      chmodSync(victimPath, 0o644);
      symlinkSync(victimPath, harness.legacyLogPath);
    },
    capture() {
      return {
        victimContent: readFileSync(victimPath, 'utf8'),
        victimMode: statSync(victimPath).mode & 0o777,
      };
    },
  });
  ok(result.code === 0, 'legacy shared-path symlink does not block migration to the secure log');
  ok(result.legacyExists && result.legacyIsSymlink, 'legacy shared-path symlink is left untouched instead of followed');
  ok(result.victimContent === 'legacy victim\n' && result.victimMode === 0o644, 'legacy symlink target remains untouched and world-readable mode is not changed');
  ok(result.logMode === 0o600, 'secure owner-only log is used despite hostile legacy pre-creation');
}

{
  const result = await runSetup(['--update'], existingPlist, {
    FLOWBOARD_SETUP_TEST_HEALTH_ATTEMPTS: '1',
  }, {
    healthStatus: 503,
  });
  ok(result.code === 1, 'macOS health-check failure is surfaced');
  ok(result.stdout.includes('Library/Logs/FlowBoard/flowboard-dashboard.log'), 'macOS failure points to the secure launchd log');
  ok(result.stdout.includes(`launchctl print gui/`) && result.stdout.includes(LABEL), 'macOS failure identifies the launchd job');
  ok(!result.stdout.includes('journalctl --user') && !result.stdout.includes('/tmp/flowboard-dashboard.log'), 'macOS failure does not mention systemd or the obsolete shared log');
}

{
  const plutil = spawnSync('plutil', ['-lint', '-'], { input: generatedLaunchdPlist, encoding: 'utf8' });
  if (plutil.error?.code === 'ENOENT') console.log('  # plutil unavailable; launchd plist lint skipped');
  else ok(plutil.status === 0, 'generated launchd plist passes plutil -lint');
}

console.log(`\n# results: ${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log('# failures:');
  failures.forEach(f => console.log(`#   - ${f}`));
  process.exitCode = 1;
}
