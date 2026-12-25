'use strict';

/**
 * T-543-2, T-543-3: the topic files of a project on disk: which there are, and
 * reading one safely. Synchronous, so that a caller can read a file and act on
 * it before anything else happens in this process.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** Larger files are not read. */
const READ_BYTES = 5 * 1024 * 1024;

const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** An answer other than 200; `details` become fields of the answer. */
const refusal = (status, code, message, details = {}) => Object.assign(new Error(message), { status, code, details });

function statOrNull(target) {
  try { return fs.statSync(target); } catch { return null; }
}

/** The exact content of a topic, with the checksum the API calls `revision`. */
const stateOf = bytes => ({ bytes, revision: crypto.createHash('sha256').update(bytes).digest('hex') });

/**
 * Does the way to `relative` ("context/…") end somewhere else than in context/?
 * Followed link by link, so that the answer never depends on whether there is
 * something at the other end.
 */
function leavesContext(projectDir, relative) {
  let area;
  try { area = path.join(fs.realpathSync(projectDir), 'context'); } catch { return false; }
  // This runs on the main thread for paths as long as a topic: every step has to
  // cost the same, however long the way already is.
  let current = area;       // the part of the way that is there
  const beyond = [];        // the names after it that are not
  const rest = relative.split('/').slice(1).reverse();   // the next one is last
  for (let links = 0; rest.length;) {
    const part = rest.pop();
    if (part === '' || part === '.') continue;
    if (part === '..') { if (!beyond.pop()) current = path.dirname(current); continue; }
    // Nothing is below what is not there, so there is nothing to ask.
    if (beyond.length) { beyond.push(part); continue; }
    const next = path.join(current, part);
    let target;
    try {
      target = fs.readlinkSync(next);
    } catch (error) {
      if (error.code === 'EINVAL') current = next;   // there, and no link
      else beyond.push(part);
      continue;
    }
    if (++links > 40) return true;
    if (path.isAbsolute(target)) {
      current = path.parse(target).root;
      target = target.slice(current.length);
    }
    rest.push(...target.split(path.sep).reverse());
  }
  const end = path.join(current, beyond.join(path.sep));
  return end !== area && !end.startsWith(area + path.sep);
}

/** The names in context/. One that is a link to somewhere else holds no topics. */
function contextNames(projectDir) {
  const contextDir = path.join(projectDir, 'context');
  try {
    if (fs.realpathSync(contextDir) !== path.join(fs.realpathSync(projectDir), 'context')) return [];
    return fs.readdirSync(contextDir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * The topics of a project: one per number, the first name counts.
 * @param {Function} readTopicFileName from design-format.mjs
 */
function scanTopics(readTopicFileName, projectsDir, projectName) {
  const projectDir = path.join(projectsDir, projectName);
  const topics = new Map();
  const names = contextNames(projectDir)
    .filter(entry => entry.isFile() || (entry.isSymbolicLink() && !statOrNull(path.join(projectDir, 'context', entry.name))?.isDirectory()))
    .map(entry => entry.name)
    .sort(byCodePoint);
  for (const fileName of names) {
    const read = readTopicFileName(fileName);
    if (!read) continue;
    const first = topics.get(read.id);
    if (first) first.duplicates.push(fileName);
    else topics.set(read.id, { ...read, fileName, file: `context/${fileName}`, duplicates: [] });
  }
  return { projectName, projectDir, topics };
}

/**
 * The content of a topic file, or `why` it is not read.
 * @param {Function} resolveFile the path guard of the file API
 */
function readTopicFile(resolveFile, projectDir, topic) {
  const outside = 'The file does not lie in context/ and is not read.';
  try {
    if (leavesContext(projectDir, topic.file)) return { why: outside };
    const safe = resolveFile(projectDir, topic.file, { forWrite: false });
    if (!safe.ok) return { why: safe.code === 404 ? 'The file cannot be read.' : outside };
    const stat = fs.statSync(safe.resolved);
    // A pipe or device would block the read.
    if (!stat.isFile()) return { why: 'This is not a regular file and is not read.' };
    if (stat.size > READ_BYTES) return { why: `The file is larger than ${READ_BYTES / 1024 / 1024} MB and is not read.` };
    return stateOf(fs.readFileSync(safe.resolved));
  } catch {
    return { why: 'The file cannot be read.' };
  }
}

module.exports = { READ_BYTES, byCodePoint, contextNames, leavesContext, readTopicFile, refusal, scanTopics, stateOf, statOrNull };
