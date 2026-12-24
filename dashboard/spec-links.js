'use strict';

// Spec files behind the task -> spec link (T-542-2): what a project move takes
// along, which file a task delete may remove, and which name a new spec may
// use. The path authorization is injected by the caller (`resolve`, the
// server's editable-area check), so nothing here widens what a path may reach.

const fs = require('fs');
const path = require('path');

const SPEC_PREFIX = 'specs/';

/** lstat that tells "not there" apart from "cannot tell" (which throws). */
function lstatIfPresent(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

function fileIdentity(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

/**
 * Ids of tasks outside `excluded` whose link names `filePath`, by spelling or
 * by file identity (case-insensitive volumes, symlinks).
 */
function otherLinkers(projectDir, index, filePath, excluded) {
  const wanted = path.resolve(filePath);
  const identity = fileIdentity(filePath);
  return Object.entries(index).filter(([taskId, link]) => {
    if (excluded.has(taskId) || typeof link !== 'string') return false;
    const linked = path.resolve(projectDir, link);
    return linked === wanted || (identity !== null && fileIdentity(linked) === identity);
  }).map(([taskId]) => taskId);
}

function withSuffix(relPath, n) {
  if (n === 1) return relPath;
  const { dir, name, ext } = path.posix.parse(relPath);
  return path.posix.join(dir, `${name}-${n}${ext}`);
}

/**
 * The file that deleting `taskId` may remove: a regular file below specs/ that
 * no other task links. Returns its absolute path, else null — context
 * documents, control files, symlinks and shared specs stay where they are.
 */
function soleSpecFile({ projectDir, index, taskId, resolve }) {
  const link = index[taskId];
  if (!link) return null;
  const safe = resolve(projectDir, link, { forWrite: true });
  if (!safe.ok || !safe.relative.startsWith(SPEC_PREFIX)) return null;
  if (!lstatIfPresent(safe.resolved)?.isFile()) return null;
  return otherLinkers(projectDir, index, safe.resolved, new Set([taskId])).length ? null : safe.resolved;
}

/**
 * `relPath`, suffixed until no file is there and no other task links it. A new
 * spec never replaces a file: not a leftover without a link (emptied trash,
 * cleared link), and not the file of a task that has since changed its id.
 */
function freeSpecPath({ projectDir, index, taskId, relPath }) {
  for (let n = 1; ; n++) {
    const candidate = withSuffix(relPath, n);
    const absolute = path.join(projectDir, candidate);
    if (!lstatIfPresent(absolute) && !otherLinkers(projectDir, index, absolute, new Set([taskId])).length) return candidate;
  }
}

/** Give a written file its name without ever replacing one. */
function moveToNewName(fromPath, toPath) {
  try {
    fs.linkSync(fromPath, toPath);
  } catch (err) {
    // Volumes without hard links: rename, after making sure the name is free.
    if (err.code === 'EEXIST' || lstatIfPresent(toPath)) throw err;
    fs.renameSync(fromPath, toPath);
    return;
  }
  try { fs.unlinkSync(fromPath); } catch (e) { console.warn('[spec] draft left behind:', e.message); }
}

/**
 * fsync a directory so that new or renamed entries survive a power loss.
 * False when that failed; platforms that cannot sync directories count as done,
 * there is nothing more to do on them.
 */
function syncDirectory(dir) {
  let fd = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
    return true;
  } catch (err) {
    if (['EISDIR', 'EPERM', 'EINVAL', 'ENOTSUP', 'EBADF'].includes(err.code)) return true;
    console.warn('[spec] directory not synced:', err.message);
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** Write a file that must not exist yet and have its content on disk. */
function writeNewFileSynced(filePath, content, onCreated) {
  const fd = fs.openSync(filePath, 'wx');
  try {
    onCreated?.();
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Replace the content of an existing file in one step: a failed write leaves
 * the old content. The new modification time is later than the old one even on
 * a coarse file system clock, so a `mtime:size` version never names two
 * contents. Returns the new stat.
 */
function replaceFileSynced(filePath, content) {
  const before = fs.statSync(filePath);
  const tmpPath = path.join(path.dirname(filePath), `._spec.${process.pid}.tmp`);
  try {
    fs.rmSync(tmpPath, { force: true });
    writeNewFileSynced(tmpPath, content);
    fs.chmodSync(tmpPath, before.mode & 0o777);
    if (fs.statSync(tmpPath).mtimeMs <= before.mtimeMs) {
      const later = new Date(before.mtimeMs + 1);
      fs.utimesSync(tmpPath, later, later);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* nothing to clean up */ }
    throw err;
  }
  syncDirectory(path.dirname(filePath));
  return fs.statSync(filePath);
}

// `specs/T-001-foo.md` of a task that becomes T-007 is named after T-007.
function renameForTask(relPath, oldId, newId) {
  if (!relPath.startsWith(SPEC_PREFIX)) return relPath;
  const { dir, base } = path.posix.parse(relPath);
  if (base !== `${oldId}.md` && !base.startsWith(`${oldId}-`)) return relPath;
  return path.posix.join(dir, newId + base.slice(oldId.length));
}

/**
 * Copy the specs of moving tasks into the target project. The source project is
 * not changed here and nothing in the target is overwritten; on any error the
 * copies made so far are removed and the error is thrown.
 *
 * @param {{oldId: string, newId: string}[]} tasks
 * @returns {{ links: object, carried: string[], retire: string[], skipped: object[], durable: boolean, discard: Function }}
 *   links   — newId -> link for the target index
 *   carried — old ids whose link is now in `links`
 *   retire  — source files to remove once the move and both indexes are written
 *   skipped — links that name nothing that can be copied
 *   discard — removes the copies again when the move does not happen
 */
function stageSpecTransfer({ fromDir, toDir, fromIndex, toIndex, tasks, resolve }) {
  const links = {};
  const carried = [];
  const retire = new Set();
  const skipped = [];
  const created = [];
  let durable = true; // every copy's directory entry is on disk
  const copies = new Map(); // source file identity -> target link
  const movingIds = new Set(tasks.map(t => t.oldId));
  const newIds = new Set(tasks.map(t => t.newId));
  // Names another target task already links, even without a file behind them.
  const claimed = new Set(Object.entries(toIndex).filter(([id]) => !newIds.has(id)).map(([, link]) => link));

  const discard = () => {
    for (const filePath of created.splice(0)) {
      try { fs.unlinkSync(filePath); } catch (err) { console.warn('[spec-move] could not remove a copy:', err.message); }
    }
  };

  // First free name in the target. A context document is shared knowledge, so
  // an identical one already there is reused instead of duplicated.
  const targetFor = (relPath, content) => {
    for (let n = 1; n <= 1000; n++) {
      const candidate = withSuffix(relPath, n);
      const present = lstatIfPresent(path.join(toDir, candidate));
      if (!present) {
        if (!claimed.has(candidate)) return { link: candidate, reuse: false };
      } else if (content && !candidate.startsWith(SPEC_PREFIX) && present.isFile()
          && resolve(toDir, candidate, { forWrite: false }).ok
          && fs.readFileSync(path.join(toDir, candidate)).equals(content)) {
        return { link: candidate, reuse: true };
      }
    }
    throw new Error(`No free file name for ${relPath}`);
  };

  const copyInto = (link, content) => {
    let safe = resolve(toDir, link, { forWrite: true });
    if (!safe.ok) throw new Error(safe.error);
    fs.mkdirSync(path.dirname(safe.resolved), { recursive: true });
    safe = resolve(toDir, link, { forWrite: true }); // re-authorize after mkdir
    if (!safe.ok) throw new Error(safe.error);
    writeNewFileSynced(safe.resolved, content, () => created.push(safe.resolved));
    // Up to the project: mkdir may just have created the directories.
    for (let dir = path.dirname(safe.resolved); ; dir = path.dirname(dir)) {
      if (!syncDirectory(dir)) durable = false;
      if (dir === path.resolve(toDir) || dir === path.dirname(dir)) break;
    }
  };

  for (const { oldId, newId } of tasks) {
    const link = fromIndex[oldId];
    if (!link) continue;
    try {
      const source = resolve(fromDir, link, { forWrite: false });
      if (source.ok && fs.statSync(source.resolved).isFile()) {
        const identity = fileIdentity(source.resolved);
        if (!copies.has(identity)) {
          const content = fs.readFileSync(source.resolved);
          const target = targetFor(renameForTask(source.relative, oldId, newId), content);
          if (!target.reuse) copyInto(target.link, content);
          copies.set(identity, target.link);
          claimed.add(target.link);
        }
        links[newId] = copies.get(identity);
        carried.push(oldId);
        // Take the original away only when it is a spec nothing else links.
        const own = resolve(fromDir, link, { forWrite: true });
        if (own.ok && own.relative.startsWith(SPEC_PREFIX) && lstatIfPresent(own.resolved)?.isFile()
            && !otherLinkers(fromDir, fromIndex, own.resolved, movingIds).length) {
          retire.add(own.resolved);
        }
        continue;
      }
      // Nothing readable behind the link. A missing file stays a dangling link
      // under a name that is free in the target; anything else is not followed.
      const inArea = resolve(fromDir, link, { forWrite: true });
      if (inArea.ok && !lstatIfPresent(inArea.resolved)) {
        const target = targetFor(renameForTask(inArea.relative, oldId, newId), null);
        claimed.add(target.link);
        links[newId] = target.link;
        carried.push(oldId);
        continue;
      }
      skipped.push({ oldId, link, reason: source.error || 'Not a file' });
    } catch (err) {
      discard();
      // fs messages carry absolute paths; the code is enough for the caller.
      throw Object.assign(new Error(`Could not copy the spec "${link}" (${err.code || err.message}); nothing was moved`), {
        code: 'SPEC_TRANSFER_FAILED',
      });
    }
  }

  return { links, carried, retire: [...retire], skipped, durable, discard };
}

module.exports = {
  freeSpecPath,
  otherLinkers,
  replaceFileSynced,
  soleSpecFile,
  stageSpecTransfer,
  syncDirectory,
  writeNewFileSynced,
  moveToNewName,
};
