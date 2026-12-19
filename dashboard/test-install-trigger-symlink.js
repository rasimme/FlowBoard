#!/usr/bin/env node
/**
 * T-540 (A1): install-trigger.mjs must never follow symlinked or hard-linked
 * instruction files from an untrusted repo, neither for reads, backups nor
 * writes. Only its own CLAUDE.md -> AGENTS.md link is accepted.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

let failed = 0;
let passed = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.error(`  ✗ ${msg}`); }
}

const tmpBase = fs.realpathSync(os.tmpdir());
const SCRIPT = path.join(__dirname, 'install-trigger.mjs');
const cleanup = [];

function mk(prefix) {
  const dir = fs.mkdtempSync(path.join(tmpBase, prefix));
  cleanup.push(dir);
  return dir;
}

function run(repo, extra = []) {
  return spawnSync(process.execPath, [SCRIPT, '--repo', repo, '--api-base', 'http://127.0.0.1:18700', ...extra], {
    cwd: __dirname,
    encoding: 'utf8',
  });
}

function listBackups(dir) {
  return fs.readdirSync(dir).filter((n) => n.includes('.bak-'));
}

try {
  // A secret outside the repo that a malicious clone points at.
  const outside = mk('fb-it-outside-');
  const secretPath = path.join(outside, 'id_test');
  const SECRET = 'PRIVATE KEY MATERIAL (fixture)\n';
  fs.writeFileSync(secretPath, SECRET);
  const rcPath = path.join(outside, 'shellrc');
  const RC = 'export PATH=/usr/bin\n';
  fs.writeFileSync(rcPath, RC);

  console.log('\n— AGENTS.md symlinked outside the repo');
  {
    const repo = mk('fb-it-repo-');
    fs.symlinkSync(secretPath, path.join(repo, 'AGENTS.md'));
    const r = run(repo);
    ok(r.status === 3, `installer refuses with exit 3 (got ${r.status})`);
    ok(/Refusing to modify/.test(r.stderr) && /symbolic link/.test(r.stderr), 'refusal message names the symlink');
    ok(listBackups(repo).length === 0, 'no backup copy of the link target is created in the repo');
    ok(fs.readFileSync(secretPath, 'utf8') === SECRET, 'link target is untouched');
    ok(fs.lstatSync(path.join(repo, 'AGENTS.md')).isSymbolicLink(), 'symlink itself is left in place');
  }

  console.log('\n— AGENTS.md symlink, --uninstall');
  {
    const repo = mk('fb-it-repo-');
    fs.writeFileSync(secretPath, `${SECRET}<!-- BEGIN FlowBoard external trigger -->\nx\n<!-- END FlowBoard external trigger -->\n`);
    fs.symlinkSync(secretPath, path.join(repo, 'AGENTS.md'));
    const r = run(repo, ['--uninstall']);
    ok(r.status === 3, `uninstall refuses with exit 3 (got ${r.status})`);
    ok(listBackups(repo).length === 0, 'uninstall makes no backup of the link target');
    ok(fs.readFileSync(secretPath, 'utf8').includes('BEGIN FlowBoard'), 'uninstall does not rewrite the link target');
    fs.writeFileSync(secretPath, SECRET);
  }

  console.log('\n— CLAUDE.md symlinked outside the repo with --no-symlink');
  {
    const repo = mk('fb-it-repo-');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Repo\n');
    fs.symlinkSync(rcPath, path.join(repo, 'CLAUDE.md'));
    const before = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    const r = run(repo, ['--no-symlink']);
    ok(r.status === 3, `installer refuses with exit 3 (got ${r.status})`);
    ok(fs.readFileSync(rcPath, 'utf8') === RC, 'link target (shell rc) is not overwritten');
    ok(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8') === before, 'AGENTS.md is untouched because validation runs first');
  }

  console.log('\n— CLAUDE.md foreign symlink in default (symlink) mode');
  {
    const repo = mk('fb-it-repo-');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Repo\n');
    fs.symlinkSync(rcPath, path.join(repo, 'CLAUDE.md'));
    const r = run(repo);
    ok(r.status === 3, `installer refuses a foreign CLAUDE.md link (got ${r.status})`);
    ok(fs.readlinkSync(path.join(repo, 'CLAUDE.md')) === rcPath, 'foreign link is not replaced silently');
  }

  console.log('\n— Hard-linked AGENTS.md');
  {
    const repo = mk('fb-it-repo-');
    let linked = true;
    try { fs.linkSync(secretPath, path.join(repo, 'AGENTS.md')); } catch { linked = false; }
    if (linked) {
      const r = run(repo);
      ok(r.status === 3, `installer refuses a hard-linked AGENTS.md (got ${r.status})`);
      ok(fs.readFileSync(secretPath, 'utf8') === SECRET, 'hard-link target content unchanged');
      ok(listBackups(repo).length === 0, 'no backup of the hard-linked file');
    } else {
      ok(true, 'hard links unsupported here — skipped');
    }
  }

  console.log('\n— Own CLAUDE.md -> AGENTS.md link stays supported');
  {
    const repo = mk('fb-it-repo-');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Repo\n\nKeep.\n');
    const r1 = run(repo);
    ok(r1.status === 0, `first install exits 0 (got ${r1.status}) ${r1.stderr}`);
    ok(fs.readlinkSync(path.join(repo, 'CLAUDE.md')) === 'AGENTS.md', 'CLAUDE.md is our relative link');
    const r2 = run(repo);
    ok(r2.status === 0, `re-run with our own link exits 0 (got ${r2.status})`);
    const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    ok((agents.match(/BEGIN FlowBoard external trigger/g) || []).length === 1, 'exactly one block after re-run');
    ok(agents.startsWith('# Repo\n\nKeep.'), 'existing content kept');
    const baks = listBackups(repo);
    ok(baks.length === 1 && fs.readFileSync(path.join(repo, baks[0]), 'utf8') === '# Repo\n\nKeep.\n', 'one backup with the original content');

    // Switching to copy mode replaces our link with a regular file (never writes through it).
    const r3 = run(repo, ['--no-symlink']);
    ok(r3.status === 0, `--no-symlink over our own link exits 0 (got ${r3.status}) ${r3.stderr}`);
    const st = fs.lstatSync(path.join(repo, 'CLAUDE.md'));
    ok(st.isFile() && !st.isSymbolicLink(), 'CLAUDE.md became a regular file');
    ok(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8') === agents, 'AGENTS.md was not written through the link');
    ok(!fs.readdirSync(repo).some((n) => n.includes('.flowboard-tmp-')), 'no temp files left behind');

    const r4 = run(repo, ['--uninstall']);
    ok(r4.status === 0, `uninstall exits 0 (got ${r4.status})`);
    ok(!fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes('BEGIN FlowBoard'), 'uninstall removed the block');
  }

  console.log('\n— Pre-planted backup path is never followed');
  {
    const repo = mk('fb-it-repo-');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Repo\n');
    // Plant links for a range of plausible timestamps; the exclusive create must fail rather than follow.
    const now = Date.now();
    for (let t = now; t < now + 4000; t++) {
      try { fs.symlinkSync(rcPath, path.join(repo, `AGENTS.md.bak-${t}`)); } catch {}
    }
    const r = run(repo, ['--no-symlink']);
    ok(r.status === 0, `installer still succeeds with a fresh backup name (got ${r.status}) ${r.stderr}`);
    ok(fs.readFileSync(rcPath, 'utf8') === RC, 'planted backup link target untouched');
  }
} finally {
  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
