'use strict';

/**
 * T-543-2: the design topics of a project, read from context/. The format
 * itself is in design-format.mjs; this module finds the files, reads them
 * safely, keeps expensive texts away from the main thread and checks links and
 * references against the project. It never writes.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createParserHost } = require('./design-parse-host.js');

const LIMITS = Object.freeze({
  readBytes: 5 * 1024 * 1024,    // larger files are not read
  parseBytes: 512 * 1024,        // larger texts are delivered, not interpreted
  parseMs: 3000,                 // the same for a text that takes this long
  startMs: 30 * 1000,            // for the parser process to come up
  listBudgetMs: 8000,            // a list answers by then, the rest later
  parseRssMb: 450,               // the parser ends itself above this
  parseHeapMb: 512,              // hard stop, should the above be too late
  retryMs: 5 * 60 * 1000,        // a failed text is tried again after this
  idleMs: 60 * 1000,             // the parser process ends after this
  cacheBytes: 16 * 1024 * 1024,
  cacheEntries: 500,
});

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const byNumber = (a, b) => a.id.length - b.id.length || byCodePoint(a.id, b.id);

// No file has a longer path, and normalizing one takes quadratic time.
const MAX_PATH = 4096;

// Why a text was not interpreted, by the code of the parser host.
const REASONS = Object.freeze({
  PARSE_TIMEOUT: 'it takes too long to interpret',
  PARSE_MEMORY: 'it needs too much memory to interpret',
  PARSE_START: 'the parser did not start',
});

// What `promise` gives by `deadline`, or null. Without a deadline: all of it.
function within(promise, deadline) {
  if (!deadline) return promise;
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), null); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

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

function statOrNull(target) {
  try { return fs.statSync(target); } catch { return null; }
}

/**
 * @param {object} options
 * @param {string} options.projectsDir
 * @param {Function} options.resolveFile the path guard of the file API, used
 *   for reading (server.js resolveEditableProjectFile)
 * @param {object} [options.limits] overrides for tests
 */
function createDesignReader({ projectsDir, resolveFile, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  const host = createParserHost(limit);
  const cache = new Map();
  const slow = new Set();      // files whose text could not be interpreted
  let cachedBytes = 0;
  let formatModule = null;
  const format = () => (formatModule ||= import('./design-format.mjs'));

  function forget(key) {
    const entry = cache.get(key);
    if (!entry) return;
    cache.delete(key);
    cachedBytes -= entry.bytes;
  }

  // Parsed texts by checksum; also shares one run between concurrent requests.
  function cached(revision) {
    const hit = cache.get(revision);
    if (!hit || (hit.failedAt && Date.now() - hit.failedAt > limit.retryMs)) return null;
    cache.delete(revision);
    cache.set(revision, hit);
    return hit;
  }

  function parse(revision, text, bytes) {
    forget(revision);
    const entry = { bytes, failedAt: 0, value: null };
    entry.result = host.parse(text).then(
      parsed => ({ parsed }),
      error => {
        // A parser that did not start says nothing about this text.
        if (error.code !== 'PARSE_START') entry.failedAt = Date.now();
        else if (cache.get(revision) === entry) forget(revision);
        return { reason: REASONS[error.code] || 'it cannot be interpreted', failed: error.code !== 'PARSE_START' };
      },
    ).then(value => (entry.value = value));
    cache.set(revision, entry);
    cachedBytes += bytes;
    for (const key of cache.keys()) {
      if (cache.size <= limit.cacheEntries && cachedBytes <= limit.cacheBytes) break;
      if (key !== revision) forget(key);
    }
    return entry;
  }

  /** The topic files of a project: one per number, the first name counts. */
  async function scan(projectName) {
    const { readTopicFileName } = await format();
    const projectDir = path.join(projectsDir, projectName);
    const contextDir = path.join(projectDir, 'context');
    const topics = new Map();
    let entries;
    try {
      // A context/ that is a link to somewhere else holds no topics.
      if (fs.realpathSync(contextDir) !== path.join(fs.realpathSync(projectDir), 'context')) return { projectDir, topics };
      entries = await fs.promises.readdir(contextDir, { withFileTypes: true });
    } catch {
      return { projectDir, topics };
    }
    const names = entries
      .filter(entry => entry.isFile() || (entry.isSymbolicLink() && !statOrNull(path.join(contextDir, entry.name))?.isDirectory()))
      .map(entry => entry.name)
      .sort(byCodePoint);
    for (const fileName of names) {
      const read = readTopicFileName(fileName);
      if (!read) continue;
      const first = topics.get(read.id);
      if (first) first.duplicates.push(fileName);
      else topics.set(read.id, { ...read, fileName, file: `context/${fileName}`, duplicates: [] });
    }
    return { projectDir, topics };
  }

  /**
   * Bytes, text and parse result of one topic file; never throws. `late` says
   * that the text was not interpreted by `deadline`.
   */
  async function load(projectDir, topic, notices, deadline) {
    const { quote } = await format();
    const empty = { content: '', revision: null, parsed: null };
    const unreadable = why => {
      notices.add(0, why);
      return empty;
    };
    let bytes;
    try {
      const outside = 'The file does not lie in context/ and is not read.';
      if (leavesContext(projectDir, topic.file)) return unreadable(outside);
      const safe = resolveFile(projectDir, topic.file, { forWrite: false });
      if (!safe.ok) return unreadable(safe.code === 404 ? 'The file cannot be read.' : outside);
      const stat = await fs.promises.stat(safe.resolved);
      // A pipe or device would block the read.
      if (!stat.isFile()) return unreadable('This is not a regular file and is not read.');
      if (stat.size > limit.readBytes) return unreadable(`The file is larger than ${limit.readBytes / 1024 / 1024} MB and is not read.`);
      bytes = await fs.promises.readFile(safe.resolved);
    } catch {
      return unreadable('The file cannot be read.');
    }

    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      content = new TextDecoder('utf-8').decode(bytes);
      notices.add(0, 'The file is not valid UTF-8; unreadable bytes are shown as replacement characters.');
    }
    if (content.includes('\0')) notices.add(0, 'The file contains NUL bytes and may not be a text file.');
    if (!content.trim()) notices.add(0, 'The file is empty.');
    const revision = crypto.createHash('sha256').update(bytes).digest('hex');

    if (bytes.length > limit.parseBytes) {
      notices.add(0, `The file is larger than ${limit.parseBytes / 1024} KB: the text is delivered but not interpreted.`);
      return { content, revision, parsed: null };
    }
    let entry = cached(revision);
    if (!entry && deadline && Date.now() >= deadline) return { content, revision, parsed: null, late: true };
    entry ||= parse(revision, content, bytes.length);
    // Noted when the run ends, also if this request no longer waits for it.
    const file = path.join(projectDir, topic.file);
    entry.result.then(done => {
      if (done.failed) slow.add(file);
      else if (done.parsed) slow.delete(file);
    });
    const value = entry.value || await within(entry.result, deadline);
    if (!value) return { content, revision, parsed: null, late: true };
    const { parsed, reason } = value;
    if (!parsed) {
      notices.add(0, `The text of ${quote(topic.fileName)} is delivered but not interpreted: ${reason}.`);
      return { content, revision, parsed: null };
    }
    return { content, revision, parsed };
  }

  function fileLookup(projectDir) {
    const seen = new Map();
    return reference => {
      let found = seen.get(reference);
      if (found) return found;
      if (reference.length > MAX_PATH) return { state: 'missing', path: reference };
      const relative = path.posix.normalize(path.posix.join('context', reference));
      const inside = !path.posix.isAbsolute(reference) && relative.startsWith('context/');
      found = { state: 'outside', path: reference };
      if (inside) {
        let state = 'outside';
        if (!leavesContext(projectDir, relative)) {
          try {
            const safe = resolveFile(projectDir, relative, { forWrite: false });
            if (safe.ok) state = statOrNull(safe.resolved)?.isFile() ? 'ok' : 'missing';
            else if (safe.code === 404) state = 'missing';
          } catch {
            state = 'missing';
          }
        }
        found = { state, path: relative.slice('context/'.length) };
      }
      seen.set(reference, found);
      return found;
    };
  }

  /**
   * Everything known about one topic. `shared` spans the topics of one request.
   * Past `deadline` only number, file and a notice are given.
   */
  async function describe(scanned, topic, shared, deadline) {
    const { noticeList, resolveTopic, quote } = await format();
    const { projectDir, topics } = scanned;
    const notices = noticeList();
    if (!topic.spelled) {
      notices.add(0, `The number in the file name ${quote(topic.fileName)} is not written with three digits; it is read as ${topic.id}.`);
    }
    for (const other of topic.duplicates.slice(0, 5)) {
      notices.add(0, `${topic.id} is also used by ${quote(`context/${other}`)}; only ${quote(topic.file)} is read as this topic.`);
    }
    if (topic.duplicates.length > 5) notices.add(0, `${topic.duplicates.length - 5} more files use ${topic.id}.`);

    const loaded = await load(projectDir, topic, notices, deadline);
    const late = () => {
      notices.add(0, 'This topic was not interpreted within the time of this list; ask for the list again, or for the topic itself.');
      return { id: topic.id, title: topic.name, goal: '', file: topic.file, openQuestions: [], assumptions: [], warnings: notices.strings() };
    };
    if (loaded.late) return late();
    // Copies: the parsed text is shared by every request for the same content.
    const copies = list => (list || []).map(item => ({ ...item }));
    const result = {
      id: topic.id,
      title: loaded.parsed?.title || topic.name,
      goal: loaded.parsed?.goal || '',
      file: topic.file,
      content: loaded.content,
      revision: loaded.revision,
      elements: [],
      sections: (loaded.parsed?.sections || []).map(({ id, title, text }) => ({ id, title, text })),
      openQuestions: copies(loaded.parsed?.openQuestions),
      assumptions: copies(loaded.parsed?.assumptions),
      warnings: [],
    };

    if (loaded.parsed) {
      // Element ids of the topics that are linked, read before resolving.
      const linked = new Map();
      const wanted = new Set(loaded.parsed.elements.flatMap(element => element.relations.map(r => r.topic)));
      for (const id of wanted) {
        const other = id && id !== topic.id ? topics.get(id) : null;
        if (!other) continue;
        if (!shared.has(id)) {
          const found = await load(projectDir, other, noticeList(), deadline);
          if (found.late) return late();
          shared.set(id, found.parsed ? new Set(found.parsed.elements.map(element => element.id)) : null);
        }
        linked.set(id, shared.get(id));
      }
      const topicFiles = new Map([...topics.values()].flatMap(t => [t.fileName, ...t.duplicates]
        .map(fileName => [`context/${fileName}`, t.id])));
      // Thousands of references take long together: other requests are answered
      // in between. resolveTopic then finds every one already looked up.
      const file = fileLookup(projectDir);
      let since = Date.now();
      for (const element of loaded.parsed.elements) {
        for (const reference of element.references) {
          if (reference.kind === 'code') continue;
          file(reference.path);
          if (Date.now() - since < 20) continue;
          await new Promise(setImmediate);
          since = Date.now();
        }
      }
      const resolved = resolveTopic(loaded.parsed, {
        id: topic.id,
        elementIdsOf: id => linked.get(id),
        file,
        topicAt: target => (target.length <= MAX_PATH && topicFiles.get(path.posix.normalize(path.posix.join('context', target)))) || null,
      });
      result.elements = resolved.elements;
      notices.merge(resolved.notices.export());
    }
    result.warnings = notices.strings();
    return result;
  }

  return {
    async listTopics(projectName) {
      const scanned = await scan(projectName);
      const shared = new Map();
      const deadline = Date.now() + limit.listBudgetMs;
      // Small texts first and those that failed before last, so that slow ones
      // cannot use up the time of every list before the others are reached.
      const order = [...scanned.topics.values()].map(topic => ({
        topic,
        failed: slow.has(path.join(scanned.projectDir, topic.file)) ? 1 : 0,
        size: statOrNull(path.join(scanned.projectDir, topic.file))?.size || 0,
      })).sort((a, b) => a.failed - b.failed || a.size - b.size || byNumber(a.topic, b.topic));
      const list = [];
      for (const { topic } of order) {
        const { id, title, goal, file, openQuestions, assumptions, warnings } = await describe(scanned, topic, shared, deadline);
        list.push({ id, title, goal, file, openQuestions, assumptions, warnings });
      }
      return list.sort(byNumber);
    },

    /** null when the project has no such topic. */
    async getTopic(projectName, topicIdAsWritten) {
      const { normalizeTopicId } = await format();
      const id = normalizeTopicId(topicIdAsWritten);
      if (!id) return null;
      const scanned = await scan(projectName);
      const topic = scanned.topics.get(id);
      return topic ? describe(scanned, topic, new Map()) : null;
    },

    close: () => host.close(),
  };
}

module.exports = { LIMITS, createDesignReader };
