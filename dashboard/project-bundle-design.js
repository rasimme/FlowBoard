'use strict';

/**
 * T-543-8: design topics in project bundles. The text of a topic travels like
 * any other Markdown file and the reference of a task with the task. This module
 * adds what is missing then: the number the version of each topic has, and the
 * images. Whatever does not travel is named, on both sides.
 *
 * Export: `topicVersions` takes the numbers in the same step as the texts are
 * read, `addImages` adds the images after that, with the Markdown files in design/ that
 * a topic links to. Prototypes (T-543-24) travel among the images, and give way to
 * them where there is not room for all. Import: `inspect` looks at a
 * bundle nobody has to trust, for the preview and once more for the import;
 * `stage` and `publish` write its images. Images are handled one at a time, and
 * other requests are answered in between.
 *
 * The results of design checks, the approvals of topics and the texts of earlier versions do not
 * travel: they are about this project and its tasks. The export and the preview say so. So an
 * open deviation stays behind; its screenshots lie in design/assets/ and come along as
 * images of the topic, which the export says (T-543-23).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  DESIGN_DIR, TOPIC_FILE, byCodePoint, designProblem, fromTopic, isInDesign, leavesArea, scanTopics, stateOf, topicPath,
} = require('./design-files.js');
const { ASSETS, acceptFile } = require('./design-images.js');
const { isPrototypePath } = require('./design-prototypes.js');
const { filesOf } = require('./design-reader.js');
const { readOptionalFile } = require('./project-bundle-export.js');
const { RAW_BODY_LIMIT } = require('./project-bundle-import-preview.js');
const {
  LIMITS, NEEDS_TOPIC_SUPPORT, canonicalPieces, countContent, fileChecksums, normalizeRelativePath, payloadForChecksum, sha256,
} = require('./project-bundle-schema.js');
const { scanSensitiveContent } = require('./project-bundle-secrets.js');
const { validateBundle } = require('./project-bundle-validator.js');
const { moveToNewName } = require('./spec-links.js');

/** Together, for interpreting the topics of one bundle. */
const INTERPRET_MS = 8000;
const ASSETS_DIR = `${DESIGN_DIR}/${ASSETS}`;
const IMAGE_NAME = /\.(?:png|jpe?g|webp)$/i;
const MARKDOWN_NAME = /\.md$/i;
/** Files of design/ that stay out: so many are named, and so many entries looked at. */
const NAMED_LEFT_OUT = 20;
const LOOKED_AT = 5000;
/** Of a path that is only named. */
const SHOWN_PATH = 1000;

/** Why something a topic needs is not in a bundle. The dashboard has the words. */
const REASONS = Object.freeze({
  MISSING: 'MISSING',                 // not there, or it cannot be read
  OUTSIDE: 'OUTSIDE',                 // the reference leads out of design/
  NOT_AN_IMAGE: 'NOT_AN_IMAGE',
  NOT_HTML: 'NOT_HTML',
  TOO_LARGE: 'TOO_LARGE',
  PROTOTYPE_TOO_LARGE: 'PROTOTYPE_TOO_LARGE',
  NAME: 'NAME',                       // a name or folder that bundles do not carry
  SENSITIVE: 'SENSITIVE',             // it contains something like a credential
  NO_ROOM: 'NO_ROOM',                 // the bundle would be too large to import
  FILE_TYPE: 'FILE_TYPE',             // neither an image, a prototype nor Markdown
  NO_TOPIC: 'NO_TOPIC',               // no topic of the bundle refers to it
  NOT_INTERPRETED: 'NOT_INTERPRETED', // the topic itself: its references are not known
  NOT_IN_BUNDLE: 'NOT_IN_BUNDLE',     // Markdown that does not come along; import: the bundle does not say why
});
const READ_FAILURES = {
  ASSET_NOT_IMAGE: REASONS.NOT_AN_IMAGE, ASSET_TOO_LARGE: REASONS.TOO_LARGE,
  PROTOTYPE_NOT_HTML: REASONS.NOT_HTML, PROTOTYPE_TOO_LARGE: REASONS.PROTOTYPE_TOO_LARGE,
};
/** Of a path as bundles write it, "design/…". */
const isPrototype = name => name.startsWith(`${DESIGN_DIR}/`) && isPrototypePath(name.slice(DESIGN_DIR.length + 1));

const breathe = () => new Promise(resolve => setImmediate(resolve));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = value => (Array.isArray(value) ? value.filter(isObject) : []);
const sensitive = text => scanSensitiveContent(text).length > 0;
// The end of the two code tables most JPEGs have in common (ITU T.81, K.3.3.2),
// which reads like a number, a colon and a token. Only between the bytes that
// stand around it there, and replaced by a space, so that what is beside it is
// still found and never grows together.
const JPEG_TABLE = /(?<=&'\(\)\*)4?56789:CDEFGHIJSTUVWXYZcdefghijstuvwxyz(?=[\x82\x83])/g;
// Lengths and checksums stand right beside the texts in an image and can look
// like a letter, which would hide a key that begins or ends there. A space goes
// between them.
function jpegText(bytes) {
  const text = bytes.toString('latin1');
  return text
    // Comments and application data. Where the length is none, it may be a key.
    .replace(/\xff[\xe0-\xef\xfe][\s\S]{2}/g, (head, at) => (text[at + 2 + bytes.readUInt16BE(at + 2)] === '\xff' ? `${head} ` : head))
    // The fields of IPTC, such as a caption, in the application data of Photoshop.
    .replace(/\x1c\x02[\s\S]{3}/g, '$& ')
    .replace(JPEG_TABLE, ' ');
}
function chunkText(bytes, mime) {
  const isPng = mime === 'image/png';
  const texts = [];
  let at = isPng ? 8 : 12;
  while (at + 8 <= bytes.length) {
    const size = isPng ? bytes.readUInt32BE(at) : bytes.readUInt32LE(at + 4);
    const end = at + 8 + size;
    if (end > bytes.length) break;
    texts.push(bytes.toString('latin1', at + 8, end));
    at = isPng ? end + 4 : end + (size % 2);   // a checksum, or padding
  }
  return [...texts, bytes.toString('latin1', at)].join(' ');
}
/**
 * What looks like a credential in an image, such as in a comment; each code once.
 * Also in the plain bytes: lengths can be wrong, and would then cut a key apart.
 */
function scanImage(bytes, mime) {
  const plain = bytes.toString('latin1');
  const readings = mime === 'image/jpeg' ? [plain.replace(JPEG_TABLE, ' '), jpegText(bytes)] : [plain, chunkText(bytes, mime)];
  return [...new Map(readings.flatMap(scanSensitiveContent).map(finding => [finding.code, finding])).values()];
}
/**
 * The same in a prototype. As base64 an embedded image or font shows nothing, and by
 * chance looks like a key.
 */
const scanPrototype = bytes => scanSensitiveContent(bytes.toString('utf8').replace(/;base64,[A-Za-z0-9+/=%]+/gi, ' '));
const scanFile = (name, bytes, mime) => (isPrototype(name) ? scanPrototype(bytes) : scanImage(bytes, mime));

/** Something from a project or bundle, as it may be shown: never a credential. */
function shown(text) {
  if (sensitive(text)) return '[redacted]';
  const flat = text.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu, ' ');
  return flat.length > SHOWN_PATH ? `${flat.slice(0, SHOWN_PATH)}…` : flat;
}

/** What did not come along, each once and in a fixed order. */
function omissions() {
  const entries = new Map();
  return {
    add(name, topic, reason) {
      const entry = { path: shown(name), ...(topic ? { topic } : {}), reason };
      entries.set(JSON.stringify(entry), entry);
    },
    list: () => [...entries.values()].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.topic || '', b.topic || '') || byCodePoint(a.reason, b.reason)),
  };
}

/**
 * The tasks of a bundle as they are imported. A version higher than the topic
 * has does not exist; it would also raise the number of the next one.
 */
function settledTasks({ tasks, designTopics }) {
  const versions = new Map(listOf(designTopics).map(({ id, version }) => [id, version]));
  return tasks.map(task => (task.design?.version > versions.get(task.design?.topic)
    ? { ...task, design: { ...task.design, version: null, pinned: false } } : task));
}

/**
 * @param {object} options
 * @param {string} options.projectsDir
 * @param {object} options.reader from createDesignReader
 * @param {object} options.images from createDesignImages
 * @param {(project: string) => object[]} [options.deviations] see design-deviations.js
 * @param {(project: string) => Map} [options.standingsOf] see design-state.js
 * @param {object} [options.limits] overrides for tests: interpretMs, bundleBytes
 */
function createBundleDesign({ projectsDir, reader, images, deviations = () => [], standingsOf = () => new Map(), limits = {} }) {
  const limit = { interpretMs: INTERPRET_MS, bundleBytes: RAW_BODY_LIMIT, ...limits };
  let rules = null;
  const ready = async () => {
    rules ||= await import('./design-format.mjs');
    await reader.ready();
  };

  /** The topics among files, one per number; the first name counts, as in a project. */
  function topicsIn(entries) {
    const topics = new Map();
    const files = entries.filter(entry => isObject(entry) && typeof entry.path === 'string' && typeof entry.content === 'string')
      .sort((a, b) => byCodePoint(a.path, b.path));
    for (const { path: file, content } of files) {
      if (path.posix.dirname(file) !== DESIGN_DIR) continue;
      const id = rules.readTopicFileName(path.posix.basename(file))?.id;
      if (!id) continue;
      if (topics.has(id)) topics.get(id).duplicates.push(file);
      else topics.set(id, { id, file, content, duplicates: [] });
    }
    return topics;
  }
  const topicsOf = bundle => topicsIn(listOf(bundle?.files));

  /** `parsed` for every topic, null where the text is not interpreted in time. */
  async function interpret(topics) {
    const deadline = Date.now() + limit.interpretMs;
    for (const topic of topics.values()) {
      const { parsed } = await reader.read(stateOf(Buffer.from(topic.content, 'utf8')), path.posix.basename(topic.file), deadline);
      topic.parsed = parsed;
    }
  }

  // The images and prototypes the topics refer to, path → id of the first topic that does.
  // What else they refer to is named unless it is one of `carried`.
  function referredImages(topics, carried, omitted) {
    const wanted = new Map();
    for (const { id, file, parsed } of topics.values()) {
      if (!parsed) { omitted.add(file, id, REASONS.NOT_INTERPRETED); continue; }
      for (const { path: written, kind } of filesOf(parsed)) {
        const relative = topicPath(written);
        const name = relative === null ? null : fromTopic(relative);
        if (name === null) omitted.add(written, id, REASONS.OUTSIDE);
        else if (kind === 'image' || isPrototype(name)) { if (!wanted.has(name)) wanted.set(name, id); }
        else if (!carried.has(name)) omitted.add(name, id, MARKDOWN_NAME.test(name) ? REASONS.NOT_IN_BUNDLE : REASONS.FILE_TYPE);
      }
    }
    return wanted;
  }

  // The topic whose folder in design/assets/ a path lies in, or null.
  const folderTopic = name => (name.startsWith(`${ASSETS_DIR}/`) && rules.normalizeTopicId(name.split('/')[2])) || null;

  // Everything in design/assets/, also what no text refers to at the moment.
  async function storedAssets(projectDir) {
    const found = [];
    const walk = async folder => {
      const entries = await fs.promises.readdir(path.join(projectDir, folder), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        // Hidden files are drafts and what file managers leave behind.
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory()) await walk(`${folder}/${entry.name}`);
        else found.push(`${folder}/${entry.name}`);
      }
    };
    if (!designProblem(projectDir) && !leavesArea(projectDir, ASSETS_DIR)) await walk(ASSETS_DIR);
    return found.sort(byCodePoint);
  }

  function carriesName(name) {
    try {
      return normalizeRelativePath(name) === name && !/\p{Cc}|(?:^|\/)\./u.test(name);
    } catch {
      return false;
    }
  }

  // Case and the form of accents make no other file on some volumes.
  const sameFile = name => name.normalize('NFC').toLocaleLowerCase('en-US');
  const inode = async file => fs.promises.stat(file).then(({ dev, ino }) => `${dev}:${ino}`, () => null);

  const size = value => canonicalPieces(value).reduce((sum, piece) => sum + Buffer.byteLength(piece), 0);

  // The Markdown files in design/ that topics link to, as a reference or in their text:
  // path → id of the first topic that does. Topics are there without that.
  function linkedInDesign(topics) {
    const linked = new Map();
    for (const { id, parsed } of topics.values()) {
      for (const { path: written } of parsed ? [...filesOf(parsed), ...parsed.links] : []) {
        const relative = topicPath(written);
        if (relative === null || !isInDesign(relative) || !MARKDOWN_NAME.test(relative) || TOPIC_FILE.test(relative)) continue;
        const name = fromTopic(relative);
        if (!linked.has(name)) linked.set(name, id);
      }
    }
    return linked;
  }

  // Adds them as far as there is room. One that is there and does not come along is named.
  async function addLinkedFiles(bundle, projectDir, linked, omitted) {
    const root = fs.realpathSync(projectDir);
    const taken = new Set([...bundle.files, ...bundle.specs].map(entry => sameFile(entry.path)));
    let room = Math.min(limit.bundleBytes - size(bundle) - 1024, LIMITS.totalFileBytes - bundle.files.reduce((sum, file) => sum + file.sizeBytes, 0));
    const warnings = [];
    const added = [];
    for (const [name, topic] of linked) {
      await breathe();
      const file = path.join(projectDir, name);
      let stat = null;
      try { stat = carriesName(name) ? fs.lstatSync(file) : null; } catch { /* not there: the topic says so */ }
      if (!stat) continue;
      // Also not through a folder that is a link.
      const read = stat.isFile() && !taken.has(sameFile(name)) && bundle.files.length + added.length < LIMITS.files && fs.realpathSync(file) === path.join(root, name)
        ? readOptionalFile({ projectDir, relativePath: name, fsModule: fs, warnings }) : null;
      const bytes = read ? Buffer.byteLength(JSON.stringify(read.content)) + 1024 : 0;
      if (!read || bytes > room) { omitted.add(name, topic, REASONS.NOT_IN_BUNDLE); continue; }
      room -= bytes;
      taken.add(sameFile(name));
      added.push({ ...read, sizeBytes: Buffer.byteLength(read.content), sha256: sha256(read.content, { canonical: false }) });
    }
    if (warnings.length) bundle.manifest.warnings = [...(bundle.manifest.warnings || []), ...warnings];
    if (!added.length) return;
    bundle.files = [...bundle.files, ...added].sort((a, b) => a.path.localeCompare(b.path));
    bundle.manifest.checksums.files = fileChecksums(bundle.files);
  }

  // The warning on Markdown files that stay out of the bundle because no topic of it
  // links to them, or null. Files shows them, so people would miss them.
  async function leftOutOfDesign(bundle, projectDir, linked) {
    const problem = designProblem(projectDir);
    const top = problem?.name || DESIGN_DIR;
    const stat = await fs.promises.lstat(path.join(projectDir, top)).catch(() => null);
    if (!stat?.isDirectory()) return null;
    // Of a link itself, not of what it leads to: that file stays out too.
    const itself = file => fs.promises.lstat(file).then(({ dev, ino }) => `${dev}:${ino}`, () => null);
    const known = new Set();
    for (const name of [...bundle.files.map(file => file.path), ...linked.keys()]) {
      if (name.startsWith(`${DESIGN_DIR}/`)) known.add(await itself(path.join(projectDir, name)));
    }
    const names = [];
    const open = [top];
    let looked = 0;
    while (open.length && looked < LOOKED_AT) {
      const folder = open.shift();
      const entries = await fs.promises.readdir(path.join(projectDir, folder), { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => byCodePoint(a.name, b.name))) {
        if (entry.name.startsWith('.')) continue;
        if (++looked > LOOKED_AT) break;
        const name = `${folder}/${entry.name}`;
        if (entry.isDirectory()) open.push(name);
        else if (MARKDOWN_NAME.test(entry.name)) {
          // The file of a topic is in the bundle, or a warning of its own says why not.
          const isTopic = !problem && folder === top && entry.isFile() && TOPIC_FILE.test(entry.name);
          if (!isTopic && !known.has(await itself(path.join(projectDir, name)))) names.push(name);
        }
      }
    }
    if (!names.length) return null;
    const count = looked > LOOKED_AT ? `More than ${names.length}` : names.length;
    const one = count === 1;
    const why = problem ? '' : `, because ${one ? 'it is' : 'they are'} no design topic and no topic in the bundle links to ${one ? 'it' : 'them'}`;
    let message = `${count} Markdown ${one ? 'file' : 'files'} in ${top}/ ${one ? 'is' : 'are'} not in this bundle${why}`;
    if (problem) message += `. ${problem.message}`;
    let named = 0;
    let list = '';
    for (const name of names.slice(0, NAMED_LEFT_OUT)) {
      const next = `${named ? ', ' : ': '}${shown(name).slice(0, 200)}`;
      if (message.length + list.length + next.length > LIMITS.warningMessage - 40) break;
      list += next;
      named += 1;
    }
    return { code: 'DESIGN_FILES_LEFT_OUT', message: `${message}${list}${named < names.length ? ` and ${names.length - named} more` : ''}` };
  }

  return {
    ready,

    /** The topics of a bundle: `{ id, file, content }`. Usable after `ready`. */
    topicTexts: bundle => [...topicsOf(bundle).values()],

    /**
     * The versions the topics among `entries` have. Synchronous, and called in
     * the same step in which `entries` was read, so that number and text belong
     * together.
     * @returns {{ topics: { id: string, version: number }[], unknown: string[] }}
     *   `unknown`: the files of topics whose number is not known at the moment
     */
    topicVersions(projectName, entries) {
      const wait = { patient: true };
      const topics = [];
      const unknown = [];
      for (const { id, file, content } of topicsIn(entries).values()) {
        const { topic, state, version } = reader.lookNow(projectName, id, wait);
        // Another file is the topic of this number, and is not among the entries.
        if (topic && topic.file !== file) continue;
        if (!state?.bytes || state.bytes.toString('utf8') !== content) {
          throw Object.assign(new Error('A design topic changed during the export'), { code: 'PROJECT_CHANGED' });
        }
        if (version && version <= LIMITS.designVersion) topics.push({ id, version });
        else unknown.push(file);
      }
      return { topics, unknown };
    },

    /**
     * Add the images of the topics in `bundle`, and the list of what is left out,
     * as far as the bundle stays small enough to be imported.
     */
    async addImages(projectName, bundle) {
      await ready();
      const projectDir = path.join(projectsDir, projectName);
      const topics = topicsOf(bundle);
      // A topic that is left out, for a credential for example, takes its images
      // along. They are named like those in the folder of a topic.
      const without = new Map();
      for (const { id, file } of scanTopics(rules.readTopicFileName, projectsDir, projectName).topics.values()) {
        const { state } = topics.has(id) ? {} : reader.lookNow(projectName, id, { patient: false });
        if (state?.bytes) without.set(id, { id, file, content: state.bytes.toString('utf8') });
      }
      const omitted = omissions();
      await interpret(new Map([...topics, ...without]));
      const linked = linkedInDesign(topics);
      await addLinkedFiles(bundle, projectDir, linked, omitted);
      const leftOut = await leftOutOfDesign(bundle, projectDir, linked);
      const carried = new Set([...bundle.files, ...bundle.specs].map(entry => entry.path));
      const wanted = referredImages(topics, carried, omitted);
      const wantedWithout = referredImages(without, carried, omitted);
      const names = new Map([...wanted.keys()].map(name => [sameFile(name), name]));

      const candidates = [...wanted];
      for (const name of await storedAssets(projectDir)) {
        if (wanted.has(name) || carried.has(name)) continue;
        const topic = folderTopic(name);
        // Without topics, the folder and what is in it belong to the project, not to FlowBoard.
        if (!topic && !topics.size && !without.size) continue;
        const other = names.get(sameFile(name));
        if (other && await inode(path.join(projectDir, other)) === await inode(path.join(projectDir, name))) continue;
        if (!topics.has(topic)) omitted.add(name, topic, REASONS.NO_TOPIC);
        else if (!IMAGE_NAME.test(name) && !isPrototype(name)) omitted.add(name, topic, REASONS.FILE_TYPE);
        else candidates.push([name, topic]);
      }
      // Not those that come along because of another topic.
      const coming = new Set(candidates.map(([name]) => name));
      for (const [name, topic] of wantedWithout) if (!coming.has(name)) omitted.add(name, topic, REASONS.NO_TOPIC);

      // Everything is written down as left out first, so that naming what does
      // not fit always fits.
      let room = limit.bundleBytes - size(bundle) - 1024
        - (leftOut ? 4 * LIMITS.warningMessage : 0) - 1024 - candidates.reduce((sum, [name]) => sum + Buffer.byteLength(JSON.stringify(name)) + 350, 0) - size(omitted.list());
      const taken = [];
      const used = new Set();
      candidates.sort(([a], [b]) => isPrototype(a) - isPrototype(b));
      for (const [name, topic] of candidates) {
        await breathe();
        const leave = reason => omitted.add(name, topic, reason);
        if (!carriesName(name) || used.has(sameFile(name))) { leave(REASONS.NAME); continue; }
        if (taken.length >= LIMITS.designImages) { leave(REASONS.NO_ROOM); continue; }
        let image;
        try {
          image = await images[isPrototype(name) ? 'readPrototype' : 'read'](projectName, topic, projectDir, name.slice(DESIGN_DIR.length + 1));
        } catch (error) {
          if (!error.details) throw error;
          leave(READ_FAILURES[error.code] || REASONS.MISSING);
          continue;
        }
        if (sensitive(name) || scanFile(name, Buffer.from(image.contentBase64, 'base64'), image.mime).length) { leave(REASONS.SENSITIVE); continue; }
        if (image.contentBase64.length > room) { leave(REASONS.NO_ROOM); continue; }
        room -= image.contentBase64.length;
        used.add(sameFile(name));
        taken.push({ content: image.contentBase64, encoding: 'base64', path: name });
      }

      // Nobody would look for them among the images of a topic.
      const shown = deviations(projectName).filter(({ topic, screenshots }) => topics.has(topic) && screenshots.length);
      if (shown.length) {
        const files = new Set(shown.flatMap(({ screenshots }) => screenshots.map(shot => `${DESIGN_DIR}/${shot.path}`)));
        const coming = taken.filter(({ path: name }) => files.has(name)).length;
        const [one, single] = [shown.length === 1, files.size === 1];
        bundle.manifest.warnings = [...(bundle.manifest.warnings || []), {
          code: 'DESIGN_DEVIATIONS_LEFT_OUT',
          message: `${shown.length} open ${one ? 'deviation' : 'deviations'} from the design with screenshots ${one ? 'stays' : 'stay'} in this project. ${coming === files.size
            ? `${single ? 'The screenshot comes' : `The ${files.size} screenshots come`} along as ${single ? 'an image' : 'images'} in ${ASSETS_DIR}/`
            : `Of ${files.size} screenshots ${coming} come along as images in ${ASSETS_DIR}/`}, without what the agent said about ${single ? 'it' : 'them'}.`,
        }];
      }

      // T-576: whoever imports this would look for them in vain.
      const looked = [...topics.keys()].filter((id) => { const { lastCheck, approval } = standingsOf(projectName).get(id) || {}; return lastCheck || approval; }).length;
      if (looked) {
        bundle.manifest.warnings = [...(bundle.manifest.warnings || []), {
          code: 'DESIGN_REVIEWS_LEFT_OUT',
          message: `The last comparison or approval of ${looked} design ${looked === 1 ? 'topic' : 'topics'} stays in this project. Where the bundle is imported, ${looked === 1 ? 'it starts' : 'they start'} without.`,
        }];
      }

      const left = omitted.list();
      if (taken.length || left.length) bundle.designImages = { images: taken.sort((a, b) => byCodePoint(a.path, b.path)), omitted: left };
      // First, so that the dialogs show it without being asked for more.
      if (leftOut) bundle.manifest.warnings = [leftOut, ...(bundle.manifest.warnings || [])];
      const hasDesign = bundle.files.some(entry => entry.path.startsWith(`${DESIGN_DIR}/`));
      if (hasDesign || bundle.tasks.some(task => task.design)) {
        bundle.manifest.warnings = [...(bundle.manifest.warnings || []), {
          code: NEEDS_TOPIC_SUPPORT,
          message: hasDesign
            ? `FlowBoard versions without design topics refuse this bundle, because they do not know the directory ${DESIGN_DIR}/.`
            : 'FlowBoard versions without design topics import this bundle without the references of tasks to topics.',
        }];
      }
      bundle.manifest.counts = countContent(bundle);
      const hash = crypto.createHash('sha256');
      for (const piece of canonicalPieces(payloadForChecksum(bundle))) {
        hash.update(piece, 'utf8');
        await breathe();
      }
      bundle.manifest.checksums.payload = hash.digest('hex');
      const { ok, errors } = validateBundle(bundle, { verifyPayloadChecksum: false });
      if (!ok) throw Object.assign(new Error('Generated project bundle failed schema validation'), { code: 'BUNDLE_INVALID', errors });
    },

    /**
     * Everything about design topics in a bundle from outside, whose form may
     * not have been checked yet. Writes nothing.
     * @returns {Promise<{
     *   errors: { code: string, path: string, message: string }[],
     *   findings: { code: string, path: string }[],
     *   imagesFor: (mode: 'redact'|'allow') => object[],
     *   summaryFor: (mode: 'redact'|'allow') => object|null,
     * }>} `findings`: credentials in images, beside those in texts. `imagesFor`:
     *   the images that are imported. `summaryFor`: for people, null if the
     *   bundle has nothing to do with topics.
     */
    async inspect(bundle) {
      await ready();
      const topics = topicsOf(bundle);
      const tasks = listOf(bundle?.tasks).filter(task => isObject(task.design));
      const section = isObject(bundle?.designImages) ? bundle.designImages : {};
      const omitted = omissions();
      const errors = [];
      const findings = [];
      await interpret(topics);

      // Imported without the file, the topic and what tasks say about it would be lost.
      listOf(bundle?.designTopics).forEach(({ id }, index) => {
        if (typeof id !== 'string' || topics.has(id)) return;
        errors.push({
          code: 'DESIGN_TOPIC_FILE_MISSING',
          path: `designTopics[${index}].id`,
          message: `the bundle names a version of ${shown(id)}, but has no file of this topic in ${DESIGN_DIR}/`,
        });
      });

      const carried = new Set([...listOf(bundle?.files), ...listOf(bundle?.specs)].map(entry => entry.path));
      const wanted = referredImages(topics, carried, omitted);
      const known = new Set();     // named by the bundle, whatever becomes of it
      const accepted = [];
      // Not more than the form allows, which is checked elsewhere.
      const given = Array.isArray(section.images) ? section.images.slice(0, LIMITS.designImages) : [];
      for (const [index, image] of given.entries()) {
        if (!isObject(image) || typeof image.path !== 'string' || typeof image.content !== 'string') continue;
        await breathe();
        known.add(image.path);
        const at = `designImages.images[${index}]`;
        let content;
        try {
          content = acceptFile(image.path.slice(DESIGN_DIR.length + 1), image.content);
        } catch (error) {
          errors.push({ code: error.code, path: `${at}.content`, message: error.message });
          continue;
        }
        // Images go where a topic looks for them, and nowhere else.
        if (!wanted.has(image.path) && !topics.has(folderTopic(image.path))) {
          omitted.add(image.path, null, REASONS.NO_TOPIC);
          continue;
        }
        const found = scanFile(image.path, content.bytes, content.mime);
        findings.push(...found.map(({ code }) => ({ code, path: at })));
        accepted.push({ image, sensitive: found.length > 0 || sensitive(image.path), size: content.bytes.length });
      }
      for (const { path: name, topic, reason } of listOf(section.omitted).slice(0, LIMITS.designOmitted)) {
        if (typeof name !== 'string' || typeof reason !== 'string' || known.has(name)) continue;
        omitted.add(name, rules.normalizeTopicId(String(topic)), REASONS[reason] || REASONS.NOT_IN_BUNDLE);
        known.add(name);
      }
      for (const [name, topic] of wanted) if (!known.has(name) && !known.has(shown(name))) omitted.add(name, topic, REASONS.NOT_IN_BUNDLE);

      const warnings = referenceWarnings(bundle, topics, tasks);
      const imagesFor = mode => accepted.filter(entry => mode === 'allow' || !entry.sensitive).map(({ image }) => image);
      return {
        errors,
        findings,
        imagesFor,
        summaryFor(mode) {
          const missing = omitted.list();
          if (!topics.size && !tasks.length && !given.length && !missing.length) return null;
          const all = omissions();
          for (const entry of missing) all.add(entry.path, entry.topic, entry.reason);
          const coming = new Set(imagesFor(mode));
          for (const { image: { path: name } } of accepted.filter(({ image }) => !coming.has(image))) {
            all.add(name, wanted.get(name) || folderTopic(name), REASONS.SENSITIVE);
          }
          const versions = new Map(listOf(bundle.designTopics).map(({ id, version }) => [id, version]));
          return {
            topics: [...topics.values()].map(({ id, file }) => ({ id, file: shown(file), version: versions.get(id) ?? null })),
            images: coming.size,
            imageBytes: accepted.reduce((sum, { image, size }) => (coming.has(image) ? sum + size : sum), 0),
            omitted: all.list(),
            warnings,
            notIncluded: ['earlier-versions', 'check-results', 'approvals'],
          };
        },
      };
    },

    /**
     * Write images, as `inspect` gave them, to the private directory of an
     * import; `publish` puts them in their place. An image that is there already
     * is accepted if it is the same, so that an import can be repeated.
     * @returns {Promise<{ path: string, sha: string }[]>}
     */
    async stage(accepted, stagingDir) {
      const staged = [];
      for (const { path: name, content } of accepted) {
        await breathe();
        const { bytes } = acceptFile(name.slice(DESIGN_DIR.length + 1), content);
        const file = path.join(stagingDir, ...name.split('/'));
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
        staged.push({ path: name, sha: stateOf(bytes).revision });
      }
      return staged;
    },

    /** @param {(file: string) => void} assertNoLink throws if a part of the way is a link */
    async publish(staged, stagingDir, targetDir, assertNoLink) {
      for (const { path: name, sha } of staged) {
        await breathe();
        const file = path.join(targetDir, ...name.split('/'));
        assertNoLink(file);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        assertNoLink(path.dirname(file));
        try {
          moveToNewName(path.join(stagingDir, ...name.split('/')), file);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
        if (stateOf(fs.readFileSync(file)).revision !== sha) {
          throw Object.assign(new Error('Another image has this name already'), { code: 'IMPORT_FILE_CONFLICT', status: 409 });
        }
      }
    },
  };

  // Which references do not lead where they say. None keeps a task from being
  // imported.
  function referenceWarnings(bundle, topics, tasks) {
    const warnings = [];
    const warn = (code, message) => warnings.push({ code, message });
    const versions = new Map(listOf(bundle?.designTopics).map(({ id, version }) => [id, version]));
    for (const { id, file, duplicates } of topics.values()) {
      if (duplicates.length) warn('DESIGN_TOPIC_NUMBER_TWICE', `${duplicates.length + 1} files use the number of ${id}; only ${shown(file)} is read as this topic.`);
      const referring = tasks.filter(({ design }) => design.topic === id && Number.isSafeInteger(design.version));
      const version = versions.get(id);
      if (!version) {
        if (referring.length) warn('DESIGN_VERSION_MISSING', `The bundle does not say which version ${id} has. Its tasks will show the topic as changed.`);
        continue;
      }
      const earlier = [...new Set(referring.map(({ design }) => design.version))].filter(number => number < version).sort((a, b) => a - b);
      if (earlier.length) warn('DESIGN_EARLIER_VERSION', `Tasks refer to earlier versions of ${id} (${earlier.slice(0, 10).join(', ')}${earlier.length > 10 ? ', …' : ''}). Their texts are not in the bundle: agents get the current text, with a notice.`);
    }
    const elements = new Map([...topics.values()].map(({ id, parsed }) => [id, parsed && new Set(parsed.elements.map(element => element.id))]));
    for (const { id: taskId, design } of tasks) {
      const name = shown(String(taskId));
      const topicName = shown(String(design.topic));
      const topic = topics.get(design.topic);
      if (!topic) { warn('DESIGN_TOPIC_MISSING', `Task ${name} refers to ${topicName}, which is not in the bundle.`); continue; }
      const version = versions.get(topic.id);
      if (design.version > version) {
        warn('DESIGN_VERSION_UNKNOWN', `Task ${name} refers to version ${Number(design.version)} of ${topicName}, which has version ${Number(version)} in the bundle. It is imported without a version.`);
      } else if (typeof design.element === 'string' && !(design.version < version) && elements.get(topic.id)?.has(design.element) === false) {
        warn('DESIGN_ELEMENT_MISSING', `Task ${name} refers to an element that ${topicName} does not have: ${sensitive(design.element) ? '[redacted]' : rules.quote(design.element)}.`);
      }
    }
    return warnings;
  }
}

module.exports = { REASONS, createBundleDesign, scanImage, settledTasks };
