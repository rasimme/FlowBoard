'use strict';

/**
 * T-543-2, T-543-3: the topic files of a project on disk: which there are, and
 * reading one safely. Synchronous, so that a caller can read a file and act on
 * it before anything else happens in this process.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** The directory of a project that topics and their images lie in (T-543-21). */
const DESIGN_DIR = 'design';

/** Larger files are not read. */
const READ_BYTES = 5 * 1024 * 1024;

// No file has a longer path, and normalizing one takes quadratic time.
const MAX_PATH = 4096;

// What else a topic can refer to: Markdown of the project, which people open under Files.
const LINKED_MARKDOWN = /^(?:context|specs)\/.+\.md$/i;

/** The name of a topic file, as in design-format.mjs, which reads it. */
const TOPIC_FILE = /^D-[0-9]+-.+\.md$/;

const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** An answer other than 200; `details` become fields of the answer. */
const refusal = (status, code, message, details = {}) => Object.assign(new Error(message), { status, code, details });

function statOrNull(target) {
  try { return fs.statSync(target); } catch { return null; }
}

/** The exact content of a topic, with the checksum the API calls `revision`. */
const stateOf = bytes => ({ bytes, revision: crypto.createHash('sha256').update(bytes).digest('hex') });

/** A path as topics write it, relative to design/, as a path in the project, without detours. */
const fromTopic = reference => path.posix.normalize(path.posix.join(DESIGN_DIR, reference));

/**
 * The path a topic refers to, relative to design/ and without detours; null if it
 * is nothing a topic can refer to. Outside design/ (`../context/…`) that is
 * Markdown only, and never an image.
 */
function topicPath(reference) {
  if (reference.length > MAX_PATH || path.posix.isAbsolute(reference)) return null;
  const file = fromTopic(reference);
  if (file.startsWith(`${DESIGN_DIR}/`)) return file.slice(DESIGN_DIR.length + 1);
  return LINKED_MARKDOWN.test(file) ? `../${file}` : null;
}

/** Whether a path that topicPath gave lies in design/ itself, where images have to be. */
const isInDesign = relative => !relative.startsWith('../');

/**
 * Does the way to `relative` ("design/…") end somewhere else than in the directory
 * of the project it begins with?
 * Followed link by link, so that the answer never depends on whether there is
 * something at the other end.
 */
function leavesArea(projectDir, relative) {
  const [name, ...names] = relative.split('/');
  let area;
  try { area = path.join(fs.realpathSync(projectDir), name); } catch { return false; }
  // This runs on the main thread for paths as long as a topic: every step has to
  // cost the same, however long the way already is.
  let current = area;       // the part of the way that is there
  const beyond = [];        // the names after it that are not
  const rest = names.reverse();   // the next one is last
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

/** The names in a directory of the project. In one that is a link to somewhere else there are none. */
function namesIn(projectDir, area) {
  const directory = path.join(projectDir, area);
  try {
    if (fs.realpathSync(directory) !== path.join(fs.realpathSync(projectDir), area)) return [];
    return fs.readdirSync(directory, { withFileTypes: true });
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
  const names = namesIn(projectDir, DESIGN_DIR)
    .filter(entry => entry.isFile() || (entry.isSymbolicLink() && !statOrNull(path.join(projectDir, DESIGN_DIR, entry.name))?.isDirectory()))
    .map(entry => entry.name)
    .sort(byCodePoint);
  for (const fileName of names) {
    const read = readTopicFileName(fileName);
    if (!read) continue;
    const first = topics.get(read.id);
    if (first) first.duplicates.push(fileName);
    else topics.set(read.id, { ...read, fileName, file: `${DESIGN_DIR}/${fileName}`, duplicates: [] });
  }
  return { projectName, projectDir, topics };
}

/**
 * The content of a topic file, or `why` it is not read.
 * @param {Function} resolveFile the path guard of the file API
 */
function readTopicFile(resolveFile, projectDir, topic) {
  const outside = 'The file does not lie in design/ and is not read.';
  try {
    if (leavesArea(projectDir, topic.file)) return { why: outside };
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

module.exports = {
  DESIGN_DIR, MAX_PATH, READ_BYTES, TOPIC_FILE, byCodePoint, fromTopic, isInDesign, leavesArea, namesIn, readTopicFile, refusal, scanTopics, stateOf, statOrNull, topicPath,
};
