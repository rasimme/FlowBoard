'use strict';

/**
 * T-543-2: the design topics of a project, read from design/. The format
 * itself is in design-format.mjs and finding the files in design-files.js; this
 * module keeps expensive texts away from the main thread and checks links and
 * references against the project. It never writes a file. The version of what
 * it reads comes from design-versions.js, which records a new text (T-543-3).
 * The images of a topic are looked at by design-images.js (T-543-6).
 * What a task gets along when it is taken over is put together by
 * design-assignment.js (T-543-5).
 */

const path = require('node:path');
const {
  DESIGN_DIR, MAX_PATH, byCodePoint, designProblem, fromTopic, isInDesign, leavesArea, readTopicFile, refusal, scanTopics, statOrNull, topicPath,
} = require('./design-files.js');
const { createParserHost } = require('./design-parse-host.js');

const LIMITS = Object.freeze({
  parseBytes: 512 * 1024,        // larger texts are delivered, not interpreted
  parseMs: 3000,                 // the same for a text that takes this long
  startMs: 30 * 1000,            // for the parser process to come up
  listBudgetMs: 8000,            // a list answers by then, the rest later
  parseRssMb: 450,               // the parser ends itself above this
  parseHeapMb: 512,              // hard stop, should the above be too late
  retryMs: 5 * 60 * 1000,        // a failed text is tried again after this
  idleMs: 60 * 1000,             // the parser process ends after this
  imageMs: 2000,                 // one topic waits this long for its images
  listImageMs: 500,              // and a whole list this long
  noteMs: 5000,                  // a text waits this long for its images to be noted for a task
  referMs: 3000,                 // earlier versions are searched this long for a path
  cacheBytes: 16 * 1024 * 1024,
  cacheEntries: 500,
});

const byNumber = (a, b) => a.id.length - b.id.length || byCodePoint(a.id, b.id);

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

// Lets other requests in between, in work that takes long together.
const breathe = () => new Promise(resolve => setImmediate(resolve));

const filesOf = parsed => parsed.elements.flatMap(element => element.references).filter(reference => reference.kind !== 'code');

/**
 * The images in design/ a parsed text refers to: path → `{ title, kind, places }` (T-543-23).
 * `kind` is `file` where only the content can say it is an image. `places` are the titles of
 * the elements that do, without decisions; `title` is the first of them, or that of a decision.
 */
function imagesShownIn(parsed) {
  const shown = new Map();
  for (const { title, kind: elementKind, references } of parsed.elements) {
    const inElement = new Set();
    for (const { kind, path: written } of references) {
      const file = kind === 'code' ? null : topicPath(written);
      if (file === null || !isInDesign(file) || inElement.has(file) || (kind === 'file' && /\.md$/i.test(file))) continue;
      inElement.add(file);
      if (!shown.has(file)) shown.set(file, { title, kind, places: [] });
      if (elementKind === 'decision') continue;
      const image = shown.get(file);
      if (!image.places.length) image.title = title;
      image.places.push(title);
    }
  }
  return shown;
}

/**
 * The prototypes of a described topic with the element that shows each (T-557): its `title` and,
 * as on the page of the topic, its first image as `preview`, a path or null. A decision only
 * counts if nothing else shows it.
 */
function prototypesShownIn({ elements, images, prototypes }) {
  const known = new Set(images.map(image => image.path));
  const showing = new Map(prototypes.map(prototype => [prototype.path, null]));
  for (const element of prototypes.length ? elements : []) {
    for (const { kind, path: file } of element.references) {
      if (kind !== 'file' || !showing.has(file)) continue;
      const before = showing.get(file);
      if (!before || (before.kind === 'decision' && element.kind !== 'decision')) showing.set(file, element);
    }
  }
  const previews = new Map(); // of many prototypes in one element, looked for once
  const previewOf = (element) => {
    if (!previews.has(element)) previews.set(element, element?.references.find(({ kind, path: file }) => kind === 'image' || (kind === 'file' && known.has(file)))?.path ?? null);
    return previews.get(element);
  };
  return prototypes.map((prototype) => {
    const element = showing.get(prototype.path);
    return { ...prototype, title: element?.title || null, preview: previewOf(element) };
  });
}

/**
 * @param {object} options
 * @param {string} options.projectsDir
 * @param {Function} options.resolveFile the path guard of the file API, used
 *   for reading (server.js resolveEditableProjectFile)
 * @param {object} [options.versions] from createDesignVersions; without it no
 *   topic has a version
 * @param {object} [options.images] from createDesignImages; without it no topic
 *   lists its images
 * @param {object} [options.limits] overrides for tests
 */
function createDesignReader({ projectsDir, resolveFile, versions = null, images = null, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  const host = createParserHost(limit);
  const cache = new Map();
  const shownBy = new WeakMap(); // described topic -> the images its text shows, see imagesShownIn
  const slow = new Set();      // files whose text could not be interpreted
  let cachedBytes = 0;
  let noting = Promise.resolve();   // the images identify has noted, in a row
  let formatModule = null;
  let changesModule = null;
  let rules = null;                 // the format, once it is loaded
  const format = () => (formatModule ||= import('./design-format.mjs').then(loaded => (rules = loaded)));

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

  function parse(revision, text, bytes, until) {
    forget(revision);
    const entry = { bytes, failedAt: 0, value: null, until };
    const drop = () => { if (cache.get(revision) === entry) forget(revision); };
    let unwanted = false;
    const wanted = () => {
      if (Date.now() < entry.until) return true;
      unwanted = true;
      drop(); // at once, so nobody joins it
      return false;
    };
    entry.result = host.parse(text, wanted).then(
      parsed => ({ parsed }),
      error => {
        // A parser that did not start, or was not asked, says nothing about this text.
        if (error.code === 'PARSE_START' || error.code === 'PARSE_UNWANTED') drop();
        else entry.failedAt = Date.now();
        if (error.code === 'PARSE_UNWANTED') return null;
        return { reason: REASONS[error.code] || 'it cannot be interpreted', failed: error.code !== 'PARSE_START' };
      },
    ).then(value => (entry.value = value));
    if (unwanted) return entry; // its time was up on the way here
    cache.set(revision, entry);
    cachedBytes += bytes;
    for (const key of cache.keys()) {
      if (cache.size <= limit.cacheEntries && cachedBytes <= limit.cacheBytes) break;
      if (key !== revision) forget(key);
    }
    return entry;
  }

  const scanNow = projectName => scanTopics(rules.readTopicFileName, projectsDir, projectName);
  const scan = async projectName => { await format(); return scanNow(projectName); };

  /**
   * The text a topic file has now, with its version. Read and recorded without
   * yielding in between, so of several requests that find a new text only the
   * first records it, and none records one that has been replaced meanwhile.
   */
  function current({ projectName, projectDir }, topic, options) {
    const state = readTopicFile(resolveFile, projectDir, topic);
    if (state.why || !versions) return { version: null, versionAt: null, ...state };
    try {
      return { ...state, ...versions.observe(projectName, topic.id, state, options) };
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      return { ...state, version: null, versionAt: null, unversioned: true };
    }
  }

  /**
   * Text and parse result of a state; never throws. `late` says that the text
   * was not interpreted by `deadline`; `giveUp` also takes it off the queue then,
   * unless someone else waits for it. `file` is the file it was just read from.
   */
  async function interpret({ bytes, revision }, { notices, name, deadline, giveUp, file }) {
    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      content = new TextDecoder('utf-8').decode(bytes);
      notices.add(0, 'The file is not valid UTF-8; unreadable bytes are shown as replacement characters.');
    }
    if (content.includes('\0')) notices.add(0, 'The file contains NUL bytes and may not be a text file.');
    if (!content.trim()) notices.add(0, 'The file is empty.');

    if (bytes.length > limit.parseBytes) {
      notices.add(0, `The file is larger than ${limit.parseBytes / 1024} KB: the text is delivered but not interpreted.`);
      return { content, parsed: null };
    }
    let entry = cached(revision);
    if (!entry && deadline && Date.now() >= deadline) return { content, parsed: null, late: true };
    const until = giveUp ? deadline : Infinity;
    if (entry) entry.until = Math.max(entry.until, until);
    else entry = parse(revision, content, bytes.length, until);
    // Noted when the run ends, also if this request no longer waits for it.
    if (file) {
      entry.result.then(done => {
        if (done?.failed) slow.add(file);
        else if (done?.parsed) slow.delete(file);
      });
    }
    const value = entry.value || await within(entry.result, deadline);
    if (!value) return { content, parsed: null, late: true };
    const { parsed, reason } = value;
    if (!parsed) {
      const { quote } = await format();
      notices.add(0, `The text of ${quote(name)} is delivered but not interpreted: ${reason}.`);
    }
    return { content, parsed };
  }

  function fileLookup(projectDir) {
    const seen = new Map();
    return reference => {
      let found = seen.get(reference);
      if (found) return found;
      if (reference.length > MAX_PATH) return { state: 'missing', path: reference };
      const within = topicPath(reference);
      found = { state: 'outside', path: reference };
      if (within !== null) {
        const relative = fromTopic(within);
        let state = 'outside';
        if (!leavesArea(projectDir, relative)) {
          try {
            const safe = resolveFile(projectDir, relative, { forWrite: false });
            if (safe.ok) state = statOrNull(safe.resolved)?.isFile() ? 'ok' : 'missing';
            else if (safe.code === 404) state = 'missing';
          } catch {
            state = 'missing';
          }
        }
        found = { state, path: within };
      }
      seen.set(reference, found);
      return found;
    };
  }

  // Thousands of references take long together: other requests are answered in
  // between. `lookup` then finds every one already looked up.
  async function lookUpFiles(parsed, lookup) {
    let since = Date.now();
    for (const reference of filesOf(parsed)) {
      lookup(reference.path);
      if (Date.now() - since < 20) continue;
      await breathe();
      since = Date.now();
    }
  }

  // The images among the files a parsed text refers to, looked at. `budget` is
  // the time all topics of one request wait for this together.
  async function lookAtImages(scanned, topicId, state, parsed, lookup, budget) {
    if (!images || !parsed) return { images: [], prototypes: [], notices: [] };
    await lookUpFiles(parsed, lookup);
    const inDesign = filesOf(parsed).map(({ path: written, kind }) => ({ ...lookup(written), kind })).filter(file => isInDesign(file.path));
    return lookAt(scanned, topicId, state, inDesign, budget);
  }

  async function lookAt(scanned, topicId, state, references, budget) {
    const { quote } = await format();
    const started = Date.now();
    const checked = await images.check({
      projectName: scanned.projectName, projectDir: scanned.projectDir, topicId, version: state.version, revision: state.revision,
    }, references, quote, Math.max(budget.left, 25));
    budget.left -= Date.now() - started;
    return checked;
  }

  /**
   * Everything known about one topic. `shared` spans the topics of one request.
   * Past `deadline` only number, file, version and a notice are given. `given`
   * is a text to describe instead of the one the file has now.
   */
  async function describe(scanned, topic, shared, { deadline, given, imageBudget = { left: limit.imageMs } } = {}) {
    const { noticeList, resolveTopic, quote } = await format();
    const { projectDir, topics } = scanned;
    const notices = noticeList();
    if (!topic.spelled) {
      notices.add(0, `The number in the file name ${quote(topic.fileName)} is not written with three digits; it is read as ${topic.id}.`);
    }
    for (const other of topic.duplicates.slice(0, 5)) {
      notices.add(0, `${topic.id} is also used by ${quote(`${DESIGN_DIR}/${other}`)}; only ${quote(topic.file)} is read as this topic.`);
    }
    if (topic.duplicates.length > 5) notices.add(0, `${topic.duplicates.length - 5} more files use ${topic.id}.`);

    if (!given) await breathe();
    const state = given || current(scanned, topic);
    const { version, versionAt } = state;
    if (state.why) notices.add(0, state.why);
    if (state.unversioned) notices.add(0, 'The version of this topic is not known at the moment: the stored versions cannot be reached. The text is the current one.');
    const loaded = state.why ? { content: '', parsed: null } : await interpret(state, {
      notices, name: topic.fileName, deadline, file: given ? null : path.join(projectDir, topic.file),
    });
    const late = () => {
      notices.add(0, 'This topic was not interpreted within the time of this list; ask for the list again, or for the topic itself.');
      return { id: topic.id, title: topic.name, goal: '', file: topic.file, revision: state.revision || null, version, versionAt, interpreted: false, openQuestions: [], assumptions: [], warnings: notices.strings(), images: [], prototypes: [] };
    };
    if (loaded.late) return late();
    const result = {
      id: topic.id,
      title: loaded.parsed?.title || topic.name,
      goal: loaded.parsed?.goal || '',
      file: topic.file,
      content: loaded.content,
      revision: state.revision || null,
      version,
      versionAt,
      interpreted: Boolean(loaded.parsed),
      elements: [],
      sections: (loaded.parsed?.sections || []).map(({ id, title, text, listed }) => ({ id, title, text, listed })),
      openQuestions: [],
      assumptions: [],
      warnings: [],
      images: [],
      prototypes: [],
    };
    if (loaded.parsed) shownBy.set(result, imagesShownIn(loaded.parsed));

    if (loaded.parsed) {
      // Elements of the topics that are linked, read before resolving.
      const linked = new Map();
      const wanted = new Set([...loaded.parsed.elements, ...loaded.parsed.assumptions].flatMap(({ relations }) => relations.map(r => r.topic)));
      for (const id of wanted) {
        const other = id && id !== topic.id ? topics.get(id) : null;
        if (!other) continue;
        if (!shared.has(id)) {
          await breathe();
          const otherState = readTopicFile(resolveFile, projectDir, other);
          const found = otherState.why ? { parsed: null } : await interpret(otherState, {
            notices: noticeList(), name: other.fileName, deadline, file: path.join(projectDir, other.file),
          });
          if (found.late) return late();
          shared.set(id, found.parsed ? new Map(found.parsed.elements.map(element => [element.id, element])) : null);
        }
        linked.set(id, shared.get(id));
      }
      const topicFiles = new Map([...topics.values()].flatMap(t => [t.fileName, ...t.duplicates]
        .map(fileName => [`${DESIGN_DIR}/${fileName}`, t.id])));
      const file = fileLookup(projectDir);
      await lookUpFiles(loaded.parsed, file);
      const resolved = resolveTopic(loaded.parsed, {
        id: topic.id,
        elementsOf: id => linked.get(id),
        file,
        topicAt: target => (target.length <= MAX_PATH && topicFiles.get(fromTopic(target))) || null,
      });
      // Copies: the parsed text is shared by every request for the same content.
      for (const part of ['elements', 'openQuestions', 'assumptions']) result[part] = resolved[part];
      notices.merge(resolved.notices.export());
      const checked = await lookAtImages(scanned, topic.id, state, loaded.parsed, file, imageBudget);
      result.images = checked.images;
      result.prototypes = checked.prototypes;
      for (const notice of checked.notices) notices.add(0, notice);
    }
    result.warnings = notices.strings();
    return result;
  }

  function findNow(projectName, topicIdAsWritten) {
    const id = rules.normalizeTopicId(topicIdAsWritten);
    const scanned = scanNow(projectName);
    return { id, scanned, topic: scanned.topics.get(id) };
  }

  const find = async (...wanted) => { await format(); return findNow(...wanted); };

  const topicNotFound = last => (last
    ? refusal(404, 'TOPIC_NOT_FOUND', `The file of this topic is gone. Its versions are kept: ask for one with ?version=${last.version}`, { version: last.version })
    : refusal(404, 'TOPIC_NOT_FOUND', 'Topic not found'));

  async function locate(projectName, topicIdAsWritten) {
    const found = await find(projectName, topicIdAsWritten);
    if (found.topic) return found;
    let last = null;
    try { last = found.id && versions?.latest(projectName, found.id); } catch { /* the answer is right without it */ }
    const error = topicNotFound(last);
    const problem = designProblem(found.scanned.projectDir);
    if (problem) error.message = `${error.message}. ${problem.message}`;
    throw error;
  }

  // The latest version, after an edit of the file has been recorded. Synchronous,
  // so that what a caller reads next belongs to the same moment.
  function latestVersion(scanned, id, topic) {
    if (!versions) return { last: null };
    const state = topic ? current(scanned, topic, { patient: true }) : null;
    return { state, last: state?.version ?? versions.latest(scanned.projectName, id)?.version ?? null };
  }

  // The checksums of the images a text refers to that was recorded just now.
  // `options`: a deadline of the caller, see interpret.
  async function noteImages(scanned, id, topic, state, options) {
    if (!state?.version || !images) return;
    const { noticeList } = await format();
    const { parsed } = await interpret(state, { notices: noticeList(), name: topic.fileName, ...options });
    await lookAtImages(scanned, id, state, parsed, fileLookup(scanned.projectDir), { left: limit.imageMs });
  }

  /**
   * The text and the version a topic has at this moment, without interpreting
   * it. Synchronous, so that what a caller does with it next belongs to the same
   * moment. `version` is null if it is not known, `state` if there is no file.
   * `wait.patient` says whether to wait for the versions, and is unset once that
   * was in vain.
   *
   * This can be the first look at an edit, so its images are noted as for
   * every other one. Nobody waits for that; one topic after the other, so that
   * many of them do not hold up the parser.
   */
  function look(projectName, { id, scanned, topic }, wait) {
    const state = topic ? current(scanned, topic, wait) : null;
    if (images && state?.version) {
      const options = { deadline: Date.now() + limit.noteMs, giveUp: true };
      noting = noting.then(() => noteImages(scanned, id, topic, state, options))
        .catch(error => console.warn('[design] images not noted:', error.message));
    }
    let version = state?.version ?? null;
    if (state?.unversioned) wait.patient = false;
    // An unread edit has no number yet, and the one before it would be wrong.
    else if (!version && wait.patient) {
      try {
        version = (id && versions?.latest(projectName, id)?.version) || null;
      } catch (error) {
        if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
        wait.patient = false;
      }
    }
    return { id, scanned, topic, state, version };
  }

  function storedVersion(projectName, id, topic, version, last) {
    const row = version && versions ? versions.get(projectName, id, version) : null;
    if (!row) throw refusal(404, 'VERSION_NOT_FOUND', `${id} has no stored version ${version ?? ''}`.trim(), { version: last });
    return { row, name: topic?.fileName || id };
  }

  return {
    async listTopics(projectName) {
      const scanned = await scan(projectName);
      const shared = new Map();
      const deadline = Date.now() + limit.listBudgetMs;
      const imageBudget = { left: limit.listImageMs };
      // Small texts first and those that failed before last, so that slow ones
      // cannot use up the time of every list before the others are reached.
      const order = [...scanned.topics.values()].map(topic => ({
        topic,
        failed: slow.has(path.join(scanned.projectDir, topic.file)) ? 1 : 0,
        size: statOrNull(path.join(scanned.projectDir, topic.file))?.size || 0,
      })).sort((a, b) => a.failed - b.failed || a.size - b.size || byNumber(a.topic, b.topic));
      const list = [];
      for (const { topic } of order) {
        const described = await describe(scanned, topic, shared, { deadline, imageBudget });
        const { id, title, goal, file, revision, version, versionAt, interpreted, openQuestions, assumptions, warnings, images: shown } = described;
        const prototypes = prototypesShownIn({ elements: [], ...described });
        // T-557: since when the topic shows each. Until its checksum is noted, that is the version there is.
        const since = prototypes.length ? images.shownSince(projectName, id) : null;
        for (const prototype of prototypes) prototype.since = since.get(prototype.path) ?? versionAt;
        list.push({ id, title, goal, file, revision, version, versionAt, interpreted, openQuestions, assumptions, warnings, images: shown, prototypes });
        if (shownBy.has(described)) shownBy.set(list.at(-1), shownBy.get(described));
      }
      return list.sort(byNumber);
    },

    /** The topic files a project has now: `{ projectName, projectDir, topics }`. */
    scan,

    /** `D-2` → `D-002`; null for anything else. */
    topicId: async value => (await format()).normalizeTopicId(value),

    /**
     * What a search looks at (T-543-11): title, goal and the headings of the
     * elements of a topic that `scan` found. It records no version and leaves
     * nothing in the cache, where it would take the place of texts that are read.
     */
    async outline(scanned, topic) {
      const nameOnly = { title: topic.name, goal: '', elements: [], interpreted: false };
      const state = readTopicFile(resolveFile, scanned.projectDir, topic);
      if (state.why || state.bytes.length > limit.parseBytes) return nameOnly;
      const known = cache.get(state.revision)?.value?.parsed;
      try {
        const parsed = known || await host.parse(new TextDecoder('utf-8').decode(state.bytes));
        return {
          title: parsed.title || topic.name,
          goal: parsed.goal,
          elements: parsed.elements.map(({ id, title }) => ({ id, title })),
          interpreted: true,
        };
      } catch {
        return nameOnly;
      }
    },

    /** The topic as its file says now. */
    async getTopic(projectName, topicIdAsWritten) {
      const { scanned, topic } = await locate(projectName, topicIdAsWritten);
      return describe(scanned, topic, new Map());
    },

    /**
     * What a task has to know to refer to a topic (T-543-4): `{ id, version,
     * gone }`, or null if there is no such topic. `gone` says that the file is
     * not there or not read. See look for the rest.
     */
    async identify(projectName, topicIdAsWritten, wait) {
      const { id, topic, state, version } = look(projectName, await find(projectName, topicIdAsWritten), wait);
      return topic || version ? { id, version, gone: !topic || Boolean(state.why) } : null;
    },

    /** Resolves once lookNow can be used; the format is loaded only once. */
    ready: async () => { await format(); },

    /** See look. For a caller that has to act on it at once (T-543-5). */
    lookNow: (projectName, topicIdAsWritten, wait) => look(projectName, findNow(projectName, topicIdAsWritten), wait),

    /**
     * A text as far as it is interpreted by `deadline`, with notices on the text
     * as a whole: `{ content, parsed, notices }`.
     */
    async read(row, name, deadline) {
      const notices = (await format()).noticeList();
      const { content, parsed, late } = await interpret(row, { notices, name, deadline, giveUp: true });
      if (late) notices.add(0, 'The text is delivered but not interpreted: there was no time for it.');
      return { content, parsed, notices: notices.strings() };
    },

    /**
     * The images at `paths`, references of the text `row`, searched and looked at
     * for `waitMs` at most: `{ files, prototypes, notices }`. `files` has one entry per path,
     * see fileLookup, up to the one the time was up at. `prototypes` as in design-images.js. A single search cannot be
     * interrupted, but other requests are answered after each.
     */
    async imagesAt({ id, scanned }, row, paths, waitMs) {
      const deadline = Date.now() + waitMs;
      const lookup = fileLookup(scanned.projectDir);
      const files = [];
      for (const wanted of paths) {
        if (Date.now() >= deadline) break;
        files.push(lookup(wanted));
        await breathe();
      }
      const there = files.filter(file => file.state === 'ok').map(file => ({ ...file, kind: 'image' }));
      const { prototypes, notices } = images && there.length ? await lookAt(scanned, id, row, there, { left: deadline - Date.now() }) : { prototypes: [], notices: [] };
      return { files, prototypes, notices };
    },

    /** The same for a topic that listTopics or getTopic gave, null if it was not interpreted. */
    imagesShownBy: topic => shownBy.get(topic) || null,

    /** The images a text shows, see imagesShownIn; null if it is not interpreted by `deadline` (T-543-23). */
    async imagesShown(row, name, deadline) {
      const { parsed } = await interpret(row, { notices: (await format()).noticeList(), name, deadline, giveUp: true });
      return parsed ? imagesShownIn(parsed) : null;
    },

    /** The ids of the elements of a stored version, null if it is not interpreted by `deadline`. */
    async elementIds(row, name, deadline) {
      const { parsed } = await interpret(row, { notices: (await format()).noticeList(), name, deadline, giveUp: true });
      return parsed ? new Set(parsed.elements.map(element => element.id)) : null;
    },

    /** The file of a topic, for writing it. */
    async locate(projectName, topicIdAsWritten) {
      const { scanned, topic } = await locate(projectName, topicIdAsWritten);
      return { projectDir: scanned.projectDir, topic };
    },

    /**
     * Where the file `wantedPath` is, if the topic as its file says now, or a
     * version of it, refers to it; null if none does.
     */
    async referring(projectName, topicIdAsWritten, wantedPath) {
      const { noticeList, decodePercent } = await format();
      const { id, scanned, topic } = await find(projectName, topicIdAsWritten);
      if (!id) throw topicNotFound();
      const normalized = topicPath(wantedPath);
      const wanted = normalized !== null && isInDesign(normalized) ? normalized : null;   // only images and prototypes are asked for
      const refers = async (state, name) => {
        const { parsed } = await interpret(state, { notices: noticeList(), name });
        return !!parsed && filesOf(parsed).some(reference => topicPath(reference.path) === wanted);
      };
      const found = { id, projectDir: scanned.projectDir, path: wanted };
      const deadline = Date.now() + limit.referMs;
      // Giving up must not read as "there is no such image".
      const gaveUp = () => refusal(503, 'ASSET_SEARCH_INCOMPLETE',
        'Not every version of this topic could be searched in time, so it is not known whether one of them refers to that path');
      if (topic && wanted !== null) {
        const state = readTopicFile(resolveFile, scanned.projectDir, topic);
        if (!state.why && await refers(state, topic.fileName)) return found;
      }
      let stored = [];
      try {
        if (wanted !== null && images.recorded(projectName, id, wanted)) return found;
        stored = images.storedTexts(projectName, id);
      } catch (error) {
        // Without the stored versions only the current text says anything.
        if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      }
      // Versions whose images were never noted. Only those that name the file
      // are worth interpreting.
      const name = wanted === null ? null : path.posix.basename(wanted);
      for (const row of name === null ? [] : stored) {
        if (Date.now() >= deadline) throw gaveUp();
        await breathe();
        if (!decodePercent(row.bytes.toString('utf8').replace(/\\/g, '')).includes(name)) continue;
        const refersToIt = await within(refers(row, id), deadline);
        if (refersToIt === null) throw gaveUp();
        if (refersToIt) return found;
      }
      if (!topic && !stored.length) throw topicNotFound();
      return null;
    },

    /** An earlier (or the current) version, in the shape of getTopic. */
    async getVersion(projectName, topicIdAsWritten, version) {
      const { id, scanned, topic } = await find(projectName, topicIdAsWritten);
      const { state, last } = id ? latestVersion(scanned, id, topic) : {};
      if (!topic && !last) throw topicNotFound();
      const { row, name } = storedVersion(projectName, id, topic, version, last);
      await noteImages(scanned, id, topic, state);
      const described = await describe(scanned, topic || { id, name: id, fileName: id, file: null, spelled: true, duplicates: [] }, new Map(), { given: row });
      if (!topic) described.warnings.unshift(`The file of ${name} is gone; this is a stored version.`);
      return { ...described, currentVersion: last };
    },

    /** What changed between two versions; `to` is the current one if undefined. */
    async getChanges(projectName, topicIdAsWritten, from, to) {
      const { diffTopics } = await (changesModule ||= import('./design-changes.mjs'));
      const { noticeList } = await format();
      const { id, scanned, topic } = await find(projectName, topicIdAsWritten);
      const { state, last } = id ? latestVersion(scanned, id, topic) : {};
      if (!topic && !last) throw topicNotFound();
      // Both texts are read before anything else can write one.
      const sides = [from, to ?? last].map(version => storedVersion(projectName, id, topic, version, last));
      await noteImages(scanned, id, topic, state);
      const texts = [];
      for (const { row, name } of sides) {
        texts.push(await interpret(row, { notices: noticeList(), name }));
      }
      const { changes, notices } = diffTopics(texts[0], texts[1], { images: true });
      // As in `references` of an element: a path that leads out stays as it is written.
      for (const { images: shown } of changes) {
        for (const image of [...(shown?.before || []), ...(shown?.after || [])]) image.path = topicPath(image.path) ?? image.path;
      }
      const warnings = sides.filter((_, i) => !texts[i].parsed && changes.length)
        .map(({ row }) => `Version ${row.version} could not be interpreted, so the change is shown for the whole topic.`);
      return { topic: id, from: sides[0].row.version, to: sides[1].row.version, currentVersion: last, changes, warnings: [...warnings, ...notices] };
    },

    /** A text that was just written, described like any other. */
    async describeWritten(projectName, topicId, state) {
      const { scanned, topic } = await find(projectName, topicId);
      const { bytes, revision, version, versionAt } = state;
      return topic ? describe(scanned, topic, new Map(), { given: { bytes, revision, version, versionAt } }) : null;
    },

    close: () => host.close(),
  };
}

module.exports = { LIMITS, createDesignReader, filesOf };
