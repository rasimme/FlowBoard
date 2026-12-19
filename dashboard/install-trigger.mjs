#!/usr/bin/env node
/**
 * install-trigger.mjs — install the FlowBoard external-agent trigger
 * snippet into a project repo.
 *
 * Adds (or refreshes) the snippet from `snippets/external-trigger.md`
 * inside `<repo>/AGENTS.md`, wrapped in idempotent markers so re-running
 * replaces the block instead of duplicating it. Then makes the same
 * content visible to Claude Code by setting up `<repo>/CLAUDE.md` as a
 * symlink to `AGENTS.md` — falls back to a plain copy if the filesystem
 * does not support symlinks (Windows, sync mounts, etc.). T-179-3.
 *
 * Usage:
 *   node install-trigger.mjs --repo /path/to/repo
 *   node install-trigger.mjs --repo /path/to/repo --no-symlink
 *   node install-trigger.mjs --repo /path/to/repo --uninstall
 *
 * Idempotent. Backups every file it modifies as <file>.bak-<timestamp>.
 * Refuses (exit 3) to read, back up or write symlinked, hard-linked or
 * out-of-repo instruction files; only its own CLAUDE.md -> AGENTS.md link is
 * accepted (T-540).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { joinApiPath, renderSnippetBaseUrl, resolveDashboardBaseUrl } = require('./flowboard-url.cjs');
const SNIPPET_PATH = path.resolve(__dirname, '..', 'snippets', 'external-trigger.md');
const MARKER_START = '<!-- BEGIN FlowBoard external trigger -->';
const MARKER_END = '<!-- END FlowBoard external trigger -->';

function parseArgs(argv) {
  const args = { repo: null, noSymlink: false, uninstall: false, apiBase: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') { args.repo = argv[++i]; }
    else if (a === '--api-base') { args.apiBase = argv[++i]; }
    else if (a === '--no-symlink') { args.noSymlink = true; }
    else if (a === '--uninstall') { args.uninstall = true; }
    else if (a === '-h' || a === '--help') { args.help = true; }
  }
  return args;
}

function printHelp() {
  console.log(`Usage: node install-trigger.mjs --repo <path> [--no-symlink] [--uninstall]

Installs the FlowBoard external-agent trigger snippet into <repo>/AGENTS.md
and (by default) symlinks <repo>/CLAUDE.md -> AGENTS.md so Claude Code reads
it too. Idempotent: safe to re-run after the snippet evolves.

  --repo <path>    target repository directory (required)
  --api-base <url> dashboard API base URL to write into the snippet
                   (default: FLOWBOARD_BASE_URL, FLOWBOARD_API, or FLOWBOARD_PORT)
  --no-symlink     do not create or update CLAUDE.md; copy AGENTS.md content
                   into CLAUDE.md instead (use on filesystems without symlinks)
  --uninstall      remove the FlowBoard block from AGENTS.md (and CLAUDE.md
                   if it is a symlink to AGENTS.md). Other content is kept.
  -h, --help       show this help`);
}

// ---------------------------------------------------------------------------
// Safe file access (T-540). The target repo is untrusted input: a cloned repo
// can ship AGENTS.md / CLAUDE.md as symlinks (or hard links) pointing outside
// the repo. Every read, backup and write therefore checks the entry with
// lstat first, only accepts regular files that live directly inside the repo
// (realpath containment), opens with O_NOFOLLOW where the platform has it,
// and writes through an exclusive temp file + rename so an existing link is
// replaced instead of followed. The only symlink we accept is our own
// CLAUDE.md -> AGENTS.md link.
// ---------------------------------------------------------------------------

const O_NOFOLLOW = fs.constants.O_NOFOLLOW || 0;
const OWN_LINK_TARGET = 'AGENTS.md';

class UnsafeFileError extends Error {
  constructor(file, reason) {
    super(`${file}: ${reason}`);
    this.name = 'UnsafeFileError';
    this.file = file;
    this.reason = reason;
  }
}

let REPO_REAL = null;

function setRepoRoot(repo) {
  REPO_REAL = fs.realpathSync(repo);
}

/**
 * Classify a repo-level instruction file without following links.
 * Returns { kind: 'missing' | 'file' | 'own-link', stat }.
 * Throws UnsafeFileError for anything else (foreign symlinks, hard links,
 * directories, devices, entries resolving outside the repo).
 */
function inspectEntry(file, { allowOwnLink = false } = {}) {
  let st;
  try { st = fs.lstatSync(file); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { kind: 'missing', stat: null };
    throw new UnsafeFileError(file, `cannot inspect (${e && e.code ? e.code : 'error'})`);
  }
  if (st.isSymbolicLink()) {
    let target = null;
    try { target = fs.readlinkSync(file); } catch {}
    if (allowOwnLink && target === OWN_LINK_TARGET) return { kind: 'own-link', stat: st };
    throw new UnsafeFileError(file, 'is a symbolic link that FlowBoard did not create; refusing to follow it');
  }
  if (!st.isFile()) {
    throw new UnsafeFileError(file, 'is not a regular file');
  }
  if (st.nlink > 1) {
    throw new UnsafeFileError(file, 'has multiple hard links; refusing to modify a file that may live outside the repo');
  }
  if (REPO_REAL) {
    let real;
    try { real = fs.realpathSync(file); }
    catch { throw new UnsafeFileError(file, 'cannot resolve its real path'); }
    if (path.dirname(real) !== REPO_REAL) {
      throw new UnsafeFileError(file, 'resolves outside the target repository');
    }
  }
  return { kind: 'file', stat: st };
}

/** Read a regular in-repo file without following links; '' when missing. */
function readSafe(file) {
  const info = inspectEntry(file);
  if (info.kind === 'missing') return '';
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | O_NOFOLLOW);
  } catch (e) {
    throw new UnsafeFileError(file, `cannot open safely (${e && e.code ? e.code : 'error'})`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.ino !== info.stat.ino || st.dev !== info.stat.dev) {
      throw new UnsafeFileError(file, 'changed while it was being read');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** Create `file` exclusively (never follows or overwrites an existing entry). */
function writeExclusive(file, content, mode = 0o644) {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;
  const fd = fs.openSync(file, flags, mode);
  try {
    fs.writeFileSync(fd, content);
    try { fs.fsyncSync(fd); } catch {}
  } finally {
    fs.closeSync(fd);
  }
}

/** Atomically replace `file` via an exclusive temp file + rename. */
function writeSafe(file, content, { allowOwnLink = false } = {}) {
  const info = inspectEntry(file, { allowOwnLink });
  const mode = info.kind === 'file' ? (info.stat.mode & 0o777) : 0o644;
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.flowboard-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  writeExclusive(tmp, content, mode);
  try {
    // Re-check right before the rename; rename itself never follows links.
    inspectEntry(file, { allowOwnLink });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

/**
 * Back up a regular in-repo file as <file>.bak-<timestamp>. The content is
 * read through readSafe() and the backup is created exclusively, so neither a
 * symlinked source nor a pre-planted backup path is ever followed.
 */
function backup(file) {
  const info = inspectEntry(file, { allowOwnLink: true });
  if (info.kind !== 'file') return null;
  const content = readSafe(file);
  const stamp = Date.now();
  for (let i = 0; i < 100; i++) {
    const bak = i === 0 ? `${file}.bak-${stamp}` : `${file}.bak-${stamp}-${i}`;
    try {
      writeExclusive(bak, content, info.stat.mode & 0o777);
      return bak;
    } catch (e) {
      if (!e || (e.code !== 'EEXIST' && e.code !== 'ELOOP')) throw e;
    }
  }
  throw new UnsafeFileError(file, 'could not create a fresh backup file next to it');
}

/**
 * Wrap the source snippet with idempotency markers at install time.
 * The source file intentionally stays marker-free so /api/info exposes only
 * the minimal agent instructions, while installed AGENTS.md files remain
 * safely replaceable/uninstallable across repeated installer runs.
 */
function buildMarkedBlock(snippet) {
  return `${MARKER_START}\n${snippet.trimEnd()}\n${MARKER_END}`;
}

/**
 * Replace or append the snippet block in `existing`. If a marker block
 * already exists, replace it; otherwise append at the end.
 */
function upsertBlock(existing, snippet) {
  const block = buildMarkedBlock(snippet);
  const startIdx = existing.indexOf(MARKER_START);
  const endIdx = existing.indexOf(MARKER_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).replace(/\s+$/, '');
    const after = existing.slice(endIdx + MARKER_END.length).replace(/^\s+/, '');
    const sep1 = before ? '\n\n' : '';
    const sep2 = after ? '\n\n' : '\n';
    return before + sep1 + block + sep2 + after;
  }
  // Append
  if (existing.trim().length === 0) return block + '\n';
  return existing.replace(/\s+$/, '') + '\n\n' + block + '\n';
}

function removeBlock(existing) {
  const startIdx = existing.indexOf(MARKER_START);
  const endIdx = existing.indexOf(MARKER_END);
  if (startIdx < 0 || endIdx < startIdx) return existing;
  const before = existing.slice(0, startIdx).replace(/\s+$/, '');
  const after = existing.slice(endIdx + MARKER_END.length).replace(/^\s+/, '');
  const sep = before && after ? '\n\n' : (before || after) ? '\n' : '';
  return before + sep + after;
}

function setupClaudeMd(claudePath, agentsPath, agentsContent, useSymlink, snippet) {
  const info = inspectEntry(claudePath, { allowOwnLink: true });

  if (info.kind === 'file') {
    // A regular CLAUDE.md: only touch it when it already carries our block.
    const existing = readSafe(claudePath);
    if (!existing.includes(MARKER_START)) {
      console.warn(`! ${claudePath} exists, is not a symlink, and has no FlowBoard block.`);
      console.warn(`  Leaving it alone — your existing CLAUDE.md may not be visible to Claude Code with the FlowBoard snippet.`);
      console.warn(`  To install: either delete it, or pass --no-symlink to merge our block into it.`);
      return false;
    }
    // CLAUDE.md is a regular file we previously installed via --no-symlink.
    // Update it in place.
    const updated = upsertBlock(existing, snippet);
    if (updated === existing) {
      console.log(`= ${claudePath} already up to date`);
      return true;
    }
    backup(claudePath);
    writeSafe(claudePath, updated);
    console.log(`✓ Updated ${claudePath} (copy mode — already a regular file)`);
    return true;
  }

  if (useSymlink) {
    if (info.kind === 'own-link') {
      console.log(`= ${claudePath} → AGENTS.md (symlink already in place)`);
      return true;
    }
    try {
      fs.symlinkSync(OWN_LINK_TARGET, claudePath);
      console.log(`✓ ${claudePath} → AGENTS.md (symlink)`);
      return true;
    } catch (e) {
      console.warn(`! Symlink failed (${e.message}); falling back to copy.`);
      // fall through to copy
    }
  }

  // Copy mode: CLAUDE.md is missing or our own link. writeSafe() replaces the
  // link itself via rename; it never writes through it.
  writeSafe(claudePath, agentsContent, { allowOwnLink: true });
  console.log(`✓ ${claudePath} (copy of AGENTS.md)`);
  return true;
}

function refuse(err) {
  console.error(`! Refusing to modify ${err.file}`);
  console.error(`  Reason: ${err.reason}.`);
  console.error('  FlowBoard only edits regular AGENTS.md / CLAUDE.md files inside the repository');
  console.error('  (plus its own CLAUDE.md -> AGENTS.md symlink). Replace the entry with a regular');
  console.error('  file, or remove it, and re-run the installer.');
  process.exit(3);
}

function run(args) {
  const repo = path.resolve(args.repo);
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) {
    console.error(`! Not a directory: ${repo}`);
    process.exit(2);
  }
  setRepoRoot(repo);

  const agentsPath = path.join(repo, 'AGENTS.md');
  const claudePath = path.join(repo, 'CLAUDE.md');

  if (args.uninstall) {
    const existing = readSafe(agentsPath);
    if (!existing.includes(MARKER_START)) {
      console.log(`No FlowBoard block found in ${agentsPath} — nothing to remove.`);
    } else {
      backup(agentsPath);
      const updated = removeBlock(existing);
      if (updated.trim().length === 0) {
        fs.unlinkSync(agentsPath);
        console.log(`✓ ${agentsPath} removed (was empty after uninstall)`);
      } else {
        writeSafe(agentsPath, updated);
        console.log(`✓ Removed FlowBoard block from ${agentsPath}`);
      }
    }
    // Drop CLAUDE.md if it's our symlink to AGENTS.md (unlink never follows).
    let claudeInfo = { kind: 'missing' };
    try { claudeInfo = inspectEntry(claudePath, { allowOwnLink: true }); } catch {}
    if (claudeInfo.kind === 'own-link') {
      fs.unlinkSync(claudePath);
      console.log(`✓ Removed ${claudePath} symlink`);
    }
    return;
  }

  // Validate both entries before touching anything.
  inspectEntry(agentsPath);
  inspectEntry(claudePath, { allowOwnLink: true });

  let snippet;
  try { snippet = fs.readFileSync(SNIPPET_PATH, 'utf8'); }
  catch (e) {
    console.error(`! Could not read ${SNIPPET_PATH}: ${e.message}`);
    process.exit(2);
  }
  const apiBase = resolveDashboardBaseUrl({ dashboardBaseUrl: args.apiBase });
  snippet = renderSnippetBaseUrl(snippet, apiBase);

  // 1) AGENTS.md — install or refresh the block
  const existing = readSafe(agentsPath);
  const updated = upsertBlock(existing, snippet);
  if (updated === existing) {
    console.log(`= ${agentsPath} already up to date`);
  } else {
    backup(agentsPath);
    writeSafe(agentsPath, updated);
    console.log(`✓ ${agentsPath} updated`);
  }

  // 2) CLAUDE.md — symlink (default) or copy
  const finalAgents = readSafe(agentsPath);
  setupClaudeMd(claudePath, agentsPath, finalAgents, !args.noSymlink, snippet);

  console.log('');
  console.log('Done. Restart your agent (Claude Code / Codex / Cursor) so it picks up the new instructions.');
  console.log(`Discovery URL: ${joinApiPath(apiBase, '/api/info')}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.repo) {
    printHelp();
    process.exit(args.help ? 0 : 2);
  }
  try {
    run(args);
  } catch (e) {
    if (e instanceof UnsafeFileError) refuse(e);
    throw e;
  }
}

main();
