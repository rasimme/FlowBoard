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
const { fork } = require('node:child_process');

const LIMITS = Object.freeze({
  readBytes: 5 * 1024 * 1024,    // larger files are not read
  parseBytes: 512 * 1024,        // larger texts are delivered, not interpreted
  parseMs: 3000,                 // the same for a text that takes this long
  parseHeapMb: 256,
  retryMs: 5 * 60 * 1000,        // a failed text is tried again after this
  idleMs: 60 * 1000,             // the parser process ends after this
  cacheBytes: 16 * 1024 * 1024,
  cacheEntries: 500,
});

// ---------------------------------------------------------------------------
// The parser host: one child process, one text at a time.
// ---------------------------------------------------------------------------

function createParserHost({ parseMs, parseHeapMb, idleMs }) {
  const queue = [];
  let child = null;
  let ready = false;
  let current = null;
  let idle = null;
  let jobs = 0;

  function finish(error, parsed) {
    const job = current;
    current = null;
    if (!job) return;
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve(parsed);
    pump();
  }

  function stop() {
    const old = child;
    child = null;
    ready = false;
    clearTimeout(idle);
    old?.kill('SIGKILL');
  }

  function discard(error) {
    stop();
    finish(error);
  }

  function start() {
    const next = fork(path.join(__dirname, 'design-parse-process.mjs'), [], {
      execArgv: [`--max-old-space-size=${parseHeapMb}`],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const failed = (code, signal) => {
      if (child !== next) return;
      // V8 aborts the process when its heap limit is reached.
      const memory = signal === 'SIGABRT' || code === 134;
      if (!memory) console.error('[design] parser process stopped:', signal || code);
      discard(Object.assign(new Error('parser process stopped'), { code: memory ? 'PARSE_MEMORY' : 'PARSE_FAILED' }));
    };
    next.on('message', message => {
      if (child !== next) return;
      if (message.ready) { ready = true; send(); return; }
      if (!current || message.job !== current.job) return;
      if (message.failed) finish(new Error(message.failed));
      else finish(null, message.parsed);
    });
    next.on('exit', failed);
    next.on('error', error => failed(error.code || error.message, null));
    child = next;
    ready = false;
  }

  // The time budget starts when the process has the text, not while it boots.
  function send() {
    if (!current || !ready || current.timer) return;
    current.timer = setTimeout(() => discard(Object.assign(new Error('parser timed out'), { code: 'PARSE_TIMEOUT' })), parseMs);
    child.send({ job: current.job, text: current.text }, error => { if (error) discard(error); });
  }

  // An idle parser must not keep this process alive, and gives its memory back.
  function rest() {
    if (!child) return;
    child.unref();
    child.channel?.unref();
    idle = setTimeout(stop, idleMs);
    idle.unref();
  }

  function pump() {
    if (current) return;
    current = queue.shift() || null;
    if (!current) return rest();
    try {
      clearTimeout(idle);
      if (!child) start();
      child.ref();
      child.channel?.ref();
      send();
    } catch (error) {
      discard(error);
    }
  }

  return {
    parse(text) {
      return new Promise((resolve, reject) => {
        queue.push({ job: ++jobs, text, resolve, reject, timer: null });
        pump();
      });
    },
    close: stop,
  };
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const byNumber = (a, b) => a.id.length - b.id.length || byCodePoint(a.id, b.id);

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
  function parse(revision, text, bytes) {
    const hit = cache.get(revision);
    if (hit && !(hit.failedAt && Date.now() - hit.failedAt > limit.retryMs)) {
      cache.delete(revision);
      cache.set(revision, hit);
      return hit.result;
    }
    forget(revision);
    const entry = { bytes, failedAt: 0 };
    entry.result = host.parse(text).then(
      parsed => ({ parsed }),
      error => {
        entry.failedAt = Date.now();
        const reason = { PARSE_TIMEOUT: 'it takes too long to interpret', PARSE_MEMORY: 'it needs too much memory to interpret' };
        return { reason: reason[error.code] || 'it cannot be interpreted' };
      },
    );
    cache.set(revision, entry);
    cachedBytes += bytes;
    for (const key of cache.keys()) {
      if (cache.size <= limit.cacheEntries && cachedBytes <= limit.cacheBytes) break;
      if (key !== revision) forget(key);
    }
    return entry.result;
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

  /** Bytes, text and parse result of one topic file; never throws. */
  async function load(projectDir, topic, notices) {
    const { quote } = await format();
    const empty = { content: '', revision: null, parsed: null };
    const unreadable = why => {
      notices.add(0, why);
      return empty;
    };
    let bytes;
    try {
      const safe = resolveFile(projectDir, topic.file, { forWrite: false });
      if (!safe.ok) {
        return unreadable(safe.code === 404 ? 'The file cannot be read.' : 'The file does not lie in context/ and is not read.');
      }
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
    const { parsed, reason } = await parse(revision, content, bytes.length);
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
      const relative = path.posix.normalize(path.posix.join('context', reference));
      const inside = !path.posix.isAbsolute(reference) && relative.startsWith('context/');
      found = { state: 'outside', path: reference };
      if (inside) {
        let state = 'outside';
        try {
          const safe = resolveFile(projectDir, relative, { forWrite: false });
          if (safe.ok) state = statOrNull(safe.resolved)?.isFile() ? 'ok' : 'missing';
          else if (safe.code === 404) state = 'missing';
        } catch {
          state = 'missing';
        }
        found = { state, path: relative.slice('context/'.length) };
      }
      seen.set(reference, found);
      return found;
    };
  }

  /** Everything known about one topic. `shared` spans the topics of one request. */
  async function describe(scanned, topic, shared) {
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

    const loaded = await load(projectDir, topic, notices);
    const result = {
      id: topic.id,
      title: loaded.parsed?.title || topic.name,
      goal: loaded.parsed?.goal || '',
      file: topic.file,
      content: loaded.content,
      revision: loaded.revision,
      elements: [],
      openQuestions: loaded.parsed?.openQuestions || [],
      assumptions: loaded.parsed?.assumptions || [],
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
          const parsed = (await load(projectDir, other, noticeList())).parsed;
          shared.set(id, parsed ? new Set(parsed.elements.map(element => element.id)) : null);
        }
        linked.set(id, shared.get(id));
      }
      const topicFiles = new Map([...topics.values()].flatMap(t => [t.fileName, ...t.duplicates]
        .map(fileName => [`context/${fileName}`, t.id])));
      const resolved = resolveTopic(loaded.parsed, {
        id: topic.id,
        elementIdsOf: id => linked.get(id),
        file: fileLookup(projectDir),
        topicAt: target => topicFiles.get(path.posix.normalize(path.posix.join('context', target))) || null,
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
      const list = [];
      for (const topic of [...scanned.topics.values()].sort(byNumber)) {
        const { id, title, goal, file, openQuestions, assumptions, warnings } = await describe(scanned, topic, shared);
        list.push({ id, title, goal, file, openQuestions, assumptions, warnings });
      }
      return list;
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
