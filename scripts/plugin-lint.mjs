#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { builtPages } from './clean-native-ui.mjs';

const REQUIRED_PACKAGE_FILES = [
  'openclaw.plugin.json',
  'README.md',
  'LICENSE',
  'llms.txt',
  'openclaw/**',
  'hooks/**',
  'dashboard/**',
  'scripts/setup.mjs'
];

const FORBIDDEN_PACK_PATTERNS = [
  /^\.env$/,
  /^\.env\.(?!example$)/,
  /\/\.env/,
  /^dashboard\/\.env/,
  /^dashboard\/dashboard-data\.json$/,
  /^dashboard\/\.cloudflared\//,
  /(^|\/)node_modules\//,
  // T-487-7: `dist/` stays forbidden everywhere except the one artifact the
  // host itself generates and then loads by manifest path — the Control UI
  // bundle from `openclaw plugins build`. A published install has no build
  // step, so without these bytes the plugin's native UI cannot load at all.
  // Everything else under any dist/ (notably dashboard/dist/) is still a
  // build output that must never ship.
  /(^|\/)dist\/(?!control-ui\/)/,
  /^dashboard\/dist\//,
  /\.(db|sqlite|log)$/i
];

const FORBIDDEN_PACKED_FILES = [
  /^scripts\/(?:capture-|clean-|release-|privacy-scan|clawpack-gate|plugin-lint|v5-demo-)/,
  /^dashboard\/tools\//,
  /^docs\/dev\//,
  /^docs\/plans\//,
  /^docs\/reviews\//,
  /^docs\/project-mode\/legacy\//
];

const TEXT_PACK_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.jsx',
  '.md',
  '.mjs',
  '.plist',
  '.service',
  '.sh',
  '.txt',
  '.yml',
  '.yaml'
]);

const PACKED_SUSPICIOUS_PATTERNS = [
  {
    name: 'destructive shell removal',
    pattern: /\brm\s+-rf\b/,
    allow: new Set()
  },
  {
    name: 'CDP Runtime.evaluate helper',
    pattern: /Runtime\.evaluate/,
    allow: new Set()
  },
  {
    name: 'child_process runtime bridge',
    pattern: /(?:node:child_process|require\(['"]child_process['"]\)|from ['"]child_process['"])/,
    allow: new Set([
      'scripts/setup.mjs',
      'dashboard/server.js',
      'dashboard/snippets-doctor.js',
      // T-543-12: the OpenClaw CLI, without a shell. The first file starts only
      // the second one, which ends the CLI and all it started.
      'dashboard/agent-call.js',
      'dashboard/agent-call-process.js',
      // T-543-2: starts only our own parser script, no shell, no arguments from
      // outside. A hostile topic file can exhaust memory, and only a process of
      // its own contains that.
      'dashboard/design-parse-host.js'
    ])
  },
  {
    name: 'broad natural-language FlowBoard trigger',
    pattern: /(?:Recognize project commands.*any natural phrasing|New project:|Neues Projekt:|brainstorm-style\s+intents|"\s*Projekte\s*")/is,
    allow: new Set([
      // Vendored legacy snapshots are needed by snippets-doctor for byte-match
      // migration of older AGENTS.md blocks. Active snippets/docs/templates must
      // not teach these broad triggers.
      'snippets/legacy/AGENTS-trigger.v2.md'
    ])
  },
  {
    name: 'legacy canvas promote trigger',
    pattern: /(?:\[CANVAS_PROMOTE\]|When Agent Receives|agent session decides task structure|Agent does NOT ask follow-up questions|batch-delete endpoint)/i,
    allow: new Set()
  }
];

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function fail(message) {
  console.error(`plugin lint failed: ${message}`);
  process.exitCode = 1;
}

const pkg = readJson('package.json');
const manifest = readJson('openclaw.plugin.json');

if (!pkg.name) fail('package.json must define name');
if (!pkg.version) fail('package.json must define version');
if (!pkg.description) fail('package.json must define description');
if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
  fail('package.json must define a publish allowlist in files');
}

const packageScripts = Object.keys(pkg.scripts || {});
// `setup` is the one script an installed copy runs. T-487-7 adds the two
// plugin-authoring scripts the OpenClaw SDK expects by name
// (`openclaw plugins build` / `validate`): they touch nothing at install time
// and exist so contributors do not have to remember the CLI invocation.
// `postbuild:plugin` belongs to the first: npm runs it by itself, and `--check` still reaches the CLI.
const allowedPublishedScripts = new Set(['setup', 'build:plugin', 'postbuild:plugin', 'validate:plugin']);
for (const scriptName of packageScripts) {
  if (!allowedPublishedScripts.has(scriptName)) {
    fail(`package.json script ${scriptName} is dev/release-only; run scripts directly so package metadata stays install-focused`);
  }
}

for (const expected of REQUIRED_PACKAGE_FILES) {
  if (!pkg.files?.includes(expected)) fail(`package.json files must include ${expected}`);
}

// The ClawHub package is `flowboard-plugin` (T-537); the plugin id stays `flowboard`.
if (pkg.name !== manifest.id && pkg.name !== `${manifest.id}-plugin`) {
  fail('package.json name must be the openclaw.plugin.json id or `<id>-plugin`');
}
if (manifest.version !== pkg.version) fail('openclaw.plugin.json version must match package.json version');
if (!manifest.description) fail('openclaw.plugin.json must define description');
if (manifest.enabledByDefault !== false) fail('plugin must not be enabled by default before install consent');
if (manifest.configContracts?.secretInputs?.bundledDefaultEnabled !== false) {
  fail('plugin must declare bundled secret defaults disabled');
}
if (pkg.openclaw?.release?.publishToClawHub !== true) {
  fail('package.json openclaw.release.publishToClawHub must be true for ClawHub dry-run readiness');
}
if (pkg.openclaw?.release?.publishToNpm !== false) {
  fail('package.json openclaw.release.publishToNpm must be false unless intentionally changed');
}
if (!Array.isArray(pkg.openclaw?.extensions) || pkg.openclaw.extensions.length === 0) {
  fail('package.json openclaw.extensions must declare the native plugin entry used by ClawHub installs');
} else {
  for (const [index, entry] of pkg.openclaw.extensions.entries()) {
    if (typeof entry !== 'string' || !entry.trim()) {
      fail(`package.json openclaw.extensions[${index}] must be a non-empty string`);
      continue;
    }
    if (entry.includes('..')) fail(`package.json openclaw.extensions[${index}] must not contain '..'`);
  }
}

const pack = spawnSync('npm', ['pack', '--dry-run', '--json'], {
  cwd: process.cwd(),
  encoding: 'utf8',
  shell: false
});

if (pack.status !== 0) {
  console.error(pack.stdout);
  console.error(pack.stderr);
  fail('npm pack dry-run failed');
} else {
  let files = [];
  try {
    files = JSON.parse(pack.stdout)[0]?.files?.map((entry) => entry.path) || [];
  } catch (error) {
    fail(`could not parse npm pack dry-run output: ${error.message}`);
  }

  for (const required of ['openclaw.plugin.json', 'package.json', 'README.md', 'llms.txt']) {
    if (!files.includes(required)) fail(`package artifact missing ${required}`);
  }
  for (const entry of pkg.openclaw?.extensions || []) {
    const normalized = entry.replace(/^\.\//, '');
    if (!files.includes(normalized)) fail(`package artifact missing openclaw.extensions entry: ${entry}`);
  }
  for (const entry of pkg.openclaw?.hooks || []) {
    const normalized = entry.replace(/^\.\//, '').replace(/\/$/, '');
    if (!files.some(path => path === normalized || path.startsWith(`${normalized}/`))) {
      fail(`package artifact missing openclaw.hooks entry: ${entry}`);
    }
  }

  // Only the page the manifest names is loaded.
  const { current } = builtPages(process.cwd());
  const earlier = files.filter(path => current && path.startsWith('dist/control-ui/') && !path.startsWith(`dist/control-ui/${current}/`));
  if (earlier.length) fail(`package artifact includes earlier builds of the page: ${earlier.join(', ')}; run node scripts/clean-native-ui.mjs`);

  for (const path of files) {
    if (FORBIDDEN_PACK_PATTERNS.some((pattern) => pattern.test(path))) {
      fail(`package artifact includes forbidden path: ${path}`);
    }
    if (FORBIDDEN_PACKED_FILES.some((pattern) => pattern.test(path))) {
      fail(`package artifact includes dev/release-only path: ${path}`);
    }
  }

  for (const path of files) {
    const extension = path.match(/(\.[^./]+)$/)?.[1] || '';
    if (!TEXT_PACK_EXTENSIONS.has(extension)) continue;

    let content = '';
    try {
      content = readFileSync(path, 'utf8');
    } catch {
      continue;
    }

    for (const rule of PACKED_SUSPICIOUS_PATTERNS) {
      if (rule.pattern.test(content) && !rule.allow.has(path)) {
        fail(`package artifact suspicious pattern (${rule.name}) in ${path}`);
      }
      rule.pattern.lastIndex = 0;
    }
  }
}

if (process.exitCode) process.exit(process.exitCode);
console.log('plugin lint ok');
