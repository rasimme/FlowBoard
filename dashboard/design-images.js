'use strict';

/**
 * T-543-6: the images of design topics. What an image is (its content says so,
 * not its name), uploading and delivering one, and the checksum every version
 * keeps of the images it refers to, so that one that was replaced or removed
 * outside FlowBoard is noticed.
 *
 * A file name stands for one image: a new state gets a new name. The checksum
 * of a name is therefore the first one its topic ever saw, and every later
 * version that refers to the name keeps that one. Of a version that was superseded
 * before its image was noted nobody knows which one it showed, and so it stays.
 *
 * A file that was copied only halfway must not count as that image. A checksum
 * is therefore noted only once the image in the file is complete and the file
 * has been unchanged for a while; an upload is complete when it is written. The
 * checksum is that of the image, up to where it ends: what cameras put behind
 * it is no part of it.
 *
 * The prototypes of a topic (T-543-24) lie beside its images and are kept in the same
 * way: a name stands for one file, and no upload replaces one. They are never given as
 * an image, nor an image as one of them. See design-prototypes.js.
 *
 * Image files are read asynchronously and a piece at a time, and a checksum is
 * kept while the file stays as it is, so that looking at many large images
 * neither blocks the server nor is repeated.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DESIGN_DIR, leavesArea, refusal, requireDesignDir } = require('./design-files.js');
const {
  NOT_HTML, PROTOTYPE_MAX_BYTES, PROTOTYPE_TYPE, TOO_LARGE_ADVICE,
  acceptPrototype, inMb, isHtmlElsewhere, isPrototype, isPrototypePath, notHtml, tooLarge: prototypeTooLarge,
} = require('./design-prototypes.js');
const { moveToNewName, syncDirectory, writeNewFileSynced } = require('./spec-links.js');

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const SIZE_WORDS = `${IMAGE_MAX_BYTES / 1024 / 1024} MB`;
const ALLOWED = 'PNG, JPEG or WebP';
/** Longest part of a stored file name before its ending. */
const STEM_MAX = 80;

/** Where uploaded images lie, relative to design/: a folder per topic. */
const ASSETS = 'assets';

const EXTENSIONS = Object.freeze({ 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'], [PROTOTYPE_TYPE]: ['.html'] });
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEADER_BYTES = 12;
const CHUNK_BYTES = 1024 * 1024;
const READING_AT_ONCE = 2;
const LOOKING_AT_ONCE = 16;
const REMEMBERED_FILES = 10000;
/** How long a file has to be unchanged before its checksum is noted. */
const SETTLE_MS = 5000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS design_images (
  project  TEXT NOT NULL,
  topic    TEXT NOT NULL,
  version  INTEGER NOT NULL,
  path     TEXT NOT NULL,
  sha256   TEXT NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (project, topic, version, path)
)`;
// path:     relative to design/.
// sha256:   of the image the name stands for.
// revision: of the text of that version which refers to it. A text that was
//           replaced (white space, editorial, merged edits) no longer counts.

/** The media type of an image FlowBoard shows, or null, by its first bytes. */
function imageType(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= HEADER_BYTES && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Segment by segment, so that the end of a preview inside one does not count.
// Between them, and in the image data, only the next marker is looked for.
function jpegEnd(bytes) {
  let at = 2;
  while (at >= 0 && at + 1 < bytes.length) {
    const marker = bytes[at + 1];
    if (bytes[at] !== 0xff) at = bytes.indexOf(0xff, at);
    else if (marker === 0xd9) return at + 2;
    else if (marker === 0xff) at += 1;
    // Without a length: a 0xFF of the data, restarts and the like.
    else if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    else if (at + 4 <= bytes.length) at += 2 + Math.max(2, bytes.readUInt16BE(at + 2));
    else return null;
  }
  return null;
}

/** Where the image in `bytes` ends, or null while it is not all there. Nothing says that of HTML. */
function imageEnd(bytes, mime) {
  if (mime === PROTOTYPE_TYPE) return bytes.length;
  if (mime === 'image/jpeg') return jpegEnd(bytes);
  if (mime === 'image/webp') {
    // The header says how long it is.
    const end = 8 + bytes.readUInt32LE(4);
    return end >= 20 && end <= bytes.length ? end : null;
  }
  // PNG: chunk by chunk up to IEND.
  for (let at = 8; at + 12 <= bytes.length;) {
    const next = at + 12 + bytes.readUInt32BE(at);
    if (bytes.readUInt32BE(at + 4) === 0x49454e44) return next <= bytes.length ? next : null;
    at = next;
  }
  return null;
}

const digestOf = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
/** The checksum of an image; of the whole file while its end is not there. */
const checksumOf = (bytes, mime) => digestOf(bytes.subarray(0, imageEnd(bytes, mime) ?? bytes.length));
const stampOf = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

const maxBytes = mime => (mime === PROTOTYPE_TYPE ? PROTOTYPE_MAX_BYTES : IMAGE_MAX_BYTES);
const nounOf = mime => (mime === PROTOTYPE_TYPE ? 'prototype' : 'image');

// Runs at most `size` jobs at a time.
function limiter(size) {
  const waiting = [];
  let running = 0;
  const next = () => {
    while (running < size && waiting.length) {
      running += 1;
      const { job, resolve, reject } = waiting.shift();
      job().then(resolve, reject).finally(() => { running -= 1; next(); });
    }
  };
  return job => new Promise((resolve, reject) => { waiting.push({ job, resolve, reject }); next(); });
}

// A pipe or device would block an ordinary open.
const openFile = file => fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));

async function headerOf(handle) {
  const header = Buffer.alloc(HEADER_BYTES);
  const { bytesRead } = await handle.read(header, 0, HEADER_BYTES, 0);
  return header.subarray(0, bytesRead);
}

/**
 * What a file is: `{ size, mime, sha, whole }`, `sha` and `whole` (the image in
 * it is complete) only for an image or prototype that is shown. Null if it is no regular file, cannot be read, or is not
 * (or does not stay) the file of `stamp` while it is read. `html`: it lies where
 * prototypes do.
 */
async function readImage(file, stamp, html) {
  let handle;
  try {
    handle = await openFile(file);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) return null;
    const size = Number(before.size);
    const mime = imageType(await headerOf(handle)) || (html ? PROTOTYPE_TYPE : null);
    if (!mime || size > maxBytes(mime)) return { size, mime, sha: null };
    const bytes = Buffer.alloc(size);
    let position = 0;
    while (position < size) {
      const { bytesRead } = await handle.read(bytes, position, Math.min(CHUNK_BYTES, size - position), position);
      if (!bytesRead) return null;
      position += bytesRead;
    }
    // A file that is being written would give the checksum of half an image.
    if (stampOf(await handle.stat({ bigint: true })) !== stamp) return null;
    if (mime === PROTOTYPE_TYPE && !isPrototype(bytes)) return { size, mime: null, sha: null };
    const end = imageEnd(bytes, mime);
    return { size, mime, sha: digestOf(bytes.subarray(0, end ?? size)), whole: end !== null };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The name an uploaded file is stored under: plain ASCII, ending in its type. */
function storedName(filename, mime) {
  if (typeof filename !== 'string' || !filename || filename.length > 200
    || /[/\\\p{Cc}]/u.test(filename) || filename.startsWith('.')) {
    throw refusal(400, 'ASSET_NAME_INVALID', 'filename must be a plain file name of up to 200 characters, without a path and not starting with a dot');
  }
  const given = /\.(?:png|jpe?g|webp|html?)$/i.exec(filename)?.[0] || '';
  const stem = filename.slice(0, filename.length - given.length)
    .replace(/ß/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[._-]+/, '').slice(0, STEM_MAX).replace(/[._-]+$/, '') || nounOf(mime);
  return { stem, extension: EXTENSIONS[mime].includes(given.toLowerCase()) ? given : EXTENSIONS[mime][0] };
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value) throw refusal(400, 'ASSET_CONTENT_INVALID', 'contentBase64 (the file, encoded as base64) is required');
  const text = value.replace(/\s+/g, '');
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw refusal(400, 'ASSET_CONTENT_INVALID', 'contentBase64 is not valid base64');
  return Buffer.from(text, 'base64');
}

const tooLarge = () => refusal(413, 'ASSET_TOO_LARGE', `The image is larger than ${SIZE_WORDS}; images up to ${SIZE_WORDS} are accepted`);

/**
 * What every image from outside has to pass, uploaded or in a project bundle:
 * its bytes and its media type.
 */
function acceptImage(contentBase64) {
  const bytes = decodeBase64(contentBase64);
  if (bytes.length > IMAGE_MAX_BYTES) throw tooLarge();
  const mime = imageType(bytes);
  if (!mime) throw refusal(415, 'ASSET_NOT_IMAGE', `Only ${ALLOWED} images are accepted; the content is none of them`);
  return { bytes, mime };
}

/** The same for a file of a topic at `relative` (to design/): an image or a prototype. */
const acceptFile = (relative, contentBase64) => (isPrototypePath(relative) ? acceptPrototype(decodeBase64(contentBase64)) : acceptImage(contentBase64));

/**
 * @param {object} options
 * @param {Function} options.resolveFile the path guard of the file API
 * @param {object} options.versions from createDesignVersions
 * @param {(project: string, topic: string, path: string) => string|null} [options.screenshotChecksum]
 *   that of the image reported first as a screenshot under this name (T-543-23)
 * @param {number} [options.settleMs] for tests
 */
function createDesignImages({ resolveFile, versions, screenshotChecksum = () => null, settleMs = SETTLE_MS }) {
  const { withDb, inTransaction, rows } = versions.database;
  const files = new Map();     // absolute path → { stamp, result, since, trusted }
  const reading = limiter(READING_AT_ONCE);
  const looking = limiter(LOOKING_AT_ONCE);

  function remember(file, entry) {
    files.delete(file);
    files.set(file, entry);
    if (files.size > REMEMBERED_FILES) files.delete(files.keys().next().value);
  }

  // What readImage says of `relative` (to design/), and whether the file has been unchanged long enough.
  async function look(file, relative) {
    let stat;
    try { stat = await looking(() => fs.promises.stat(file, { bigint: true })); } catch { return null; }
    if (!stat.isFile()) return null;
    const stamp = stampOf(stat);
    let entry = files.get(file);
    if (entry?.stamp !== stamp) {
      entry = { stamp, since: performance.now(), trusted: false, result: reading(() => readImage(file, stamp, isPrototypePath(relative))) };
      remember(file, entry);
      const added = entry;
      added.result.then(value => { if (!value && files.get(file) === added) files.delete(file); });
    }
    // By the time of its last change, or by what this process has seen itself,
    // so that a time ahead of this clock does not count for ever.
    const settled = entry.trusted
      || Date.now() - Number(stat.ctimeMs) >= settleMs
      || performance.now() - entry.since >= settleMs;
    const value = await entry.result;
    return value && { ...value, settled, whole: entry.trusted || value.whole };
  }

  // The checksum every image name of a topic stands for: that of its first version, `{ sha, version }`.
  const firstOnes = (db, project, topic) => new Map(rows(db,
    'SELECT path, sha256, version FROM design_images WHERE project = ? AND topic = ? ORDER BY version DESC', project, topic)
    .map(row => [row.path, { sha: row.sha256, version: row.version }]));
  const checksums = (project, topic, { patient = false } = {}) => withDb(patient, db => firstOnes(db, project, topic));

  // An earlier version only gets the checksum its image had by then, if there is one.
  function record({ projectName, topicId, version, revision }, found) {
    withDb(false, db => {
      const kept = new Map(rows(db, 'SELECT path, revision FROM design_images WHERE project = ? AND topic = ? AND version = ?',
        projectName, topicId, version).map(row => [row.path, row.revision]));
      // Reading writes nothing once everything is noted.
      const missing = found.filter(image => kept.get(image.path) !== revision);
      if (!missing.length) return;
      inTransaction(db, () => {
        db.exec(SCHEMA);
        // All at once: one search per image would take the square of their number.
        const first = firstOnes(db, projectName, topicId);
        const isLatest = !rows(db, 'SELECT 1 FROM design_versions WHERE project = ? AND topic = ? AND version > ? LIMIT 1', projectName, topicId, version).length;
        const insert = db.prepare(`INSERT INTO design_images (project, topic, version, path, sha256, revision) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (project, topic, version, path) DO UPDATE SET revision = excluded.revision`);
        for (const image of missing) {
          const known = first.get(image.path);
          if (isLatest || known?.version <= version) insert.run(projectName, topicId, version, image.path, known?.sha ?? image.sha, revision);
        }
      });
    });
  }

  async function inspect(state, references, quote) {
    const byPath = new Map();
    for (const reference of references) {
      if (reference.kind === 'image' || !byPath.has(reference.path)) byPath.set(reference.path, reference);
    }
    const found = await Promise.all([...byPath.values()].map(async reference => ({
      ...reference,
      file: reference.state === 'ok' ? await look(path.join(state.projectDir, DESIGN_DIR, reference.path), reference.path) : null,
    })));

    const shown = image => image.file?.mime && image.file.size <= maxBytes(image.file.mime);
    const notices = [];
    let before = null;      // null: the stored checksums cannot be read
    try {
      before = checksums(state.projectName, state.topicId);
      const allowed = found.filter(image => shown(image) && image.file.whole && image.file.settled)
        .map(image => ({ path: image.path, sha: image.file.sha }));
      if (state.version && allowed.length) {
        record(state, allowed);
        before = checksums(state.projectName, state.topicId);
      }
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      if (found.some(shown)) notices.push('The images of this topic cannot be compared with earlier ones at the moment.');
    }

    const images = [];
    const prototypes = [];
    for (const image of found) {
      const known = before?.get(image.path);
      const name = quote(image.path);
      if (isHtmlElsewhere(image.path)) notices.push(`The HTML file ${name} is not shown: a prototype ends in .html and lies in ${DESIGN_DIR}/${ASSETS}/${state.topicId}/.`);
      if (image.state !== 'ok') {
        const what = isPrototypePath(image.path) ? 'prototype' : 'image';
        if (known) notices.push(`The ${what} ${name} that this topic had is gone.`);
        if (what === 'prototype') prototypes.push({ path: image.path, size: null, replaced: null, problem: 'The file is not there.' });
        continue;
      }
      const { file } = image;
      let replaced = null; // also as long as nothing was noted up to this version
      if (file && known && (!shown(image) || file.sha !== known.sha)) replaced = true;
      else if (file && known?.version <= (state.version ?? Infinity)) replaced = false;
      if (isPrototypePath(image.path) && (!file?.mime || file.mime === PROTOTYPE_TYPE)) {
        let problem = null;
        if (!file) problem = 'The file cannot be read at the moment.';
        else if (!file.mime) problem = `The file ${NOT_HTML}.`;
        else if (!shown(image)) problem = `The file has ${inMb(file.size)}. ${TOO_LARGE_ADVICE}.`;
        prototypes.push({ path: image.path, size: file?.size ?? null, replaced, problem });
        if (problem) notices.push(`The prototype ${name} is not shown. ${problem}`);
        if (replaced) notices.push(`The prototype ${name} was replaced since FlowBoard first saw it; a new state needs a new file name.`);
        continue;
      }
      if (image.kind === 'image' || file?.mime) images.push({ path: image.path, size: file?.size ?? null, replaced });
      if (!file) {
        if (image.kind === 'image') notices.push(`The image ${name} cannot be read at the moment.`);
        continue;
      }
      if (replaced) {
        notices.push(`The image ${name} was replaced since FlowBoard first saw it; a new state needs a new file name.`);
      } else if (!file.mime) {
        if (image.kind === 'image') notices.push(`The file ${name} is not a ${ALLOWED} image and is not shown.`);
      } else if (file.size > IMAGE_MAX_BYTES) {
        notices.push(`The image ${name} is larger than ${SIZE_WORDS} and is not shown.`);
      } else if (!known && !file.whole) {
        notices.push(`The image ${name} is not complete yet or is damaged; no checksum is kept of it until it is complete.`);
      }
    }
    return { images, prototypes, notices };
  }

  /**
   * Look at the images one text refers to, and note their checksums with its
   * version. Waits `waitMs` at most; the work goes on after that and is done
   * when the topic is read next.
   *
   * @param {{ projectName, projectDir, topicId, version, revision }} state
   * @param {{ path: string, kind: string, state: string }[]} references files
   *   the text refers to, `path` relative to design/ and in it
   * @returns {Promise<{ images: { path: string, size: number|null, replaced: boolean|null }[], prototypes: object[], notices: string[] }>}
   *   `size` and `replaced` are null while they are not known, `replaced` also if
   *   no checksum was noted up to this version. A prototype has `problem` in addition,
   *   why it cannot be shown, or null
   */
  async function check(state, references, quote, waitMs) {
    if (!references.length) return { images: [], prototypes: [], notices: [] };
    const done = inspect(state, references, quote).catch(error => {
      console.warn('[design] images not checked:', error.message);
      return null;
    });
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null); });
    const result = await Promise.race([done, late]).finally(() => clearTimeout(timer));
    if (result) return result;
    const images = new Map(references.filter(r => r.kind === 'image' && r.state === 'ok').map(r => [r.path, { path: r.path, size: null, replaced: null }]));
    const prototypes = new Set(references.filter(r => isPrototypePath(r.path) && r.state === 'ok').map(r => r.path));
    for (const file of prototypes) images.delete(file);
    return { images: [...images.values()], prototypes: [...prototypes].map(file => ({ path: file, size: null, replaced: null, problem: null })), notices: ['The images of this topic are still being checked; read it again for their notices.'] };
  }

  /** Has a version of the topic, whose text is still the same, referred to `wanted`? */
  function recorded(project, topic, wanted) {
    return withDb(true, db => rows(db, `SELECT 1 FROM design_images AS i JOIN design_versions AS v
      ON v.project = i.project AND v.topic = i.topic AND v.version = i.version AND v.revision = i.revision
      WHERE i.project = ? AND i.topic = ? AND i.path = ? LIMIT 1`, project, topic, wanted).length > 0);
  }

  /** When the first version that had each image or prototype of a topic was recorded, by path (T-557). */
  function shownSince(project, topic) {
    try {
      return withDb(false, db => new Map(rows(db, `SELECT i.path, v.created_at AS at FROM design_images AS i JOIN design_versions AS v
        ON v.project = i.project AND v.topic = i.topic AND v.version = i.version
        WHERE i.project = ? AND i.topic = ? ORDER BY i.version DESC`, project, topic).map(row => [row.path, row.at])));
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      return new Map();
    }
  }

  /** The stored texts of a topic, newest first. */
  function storedTexts(project, topic) {
    return withDb(true, db => rows(db, 'SELECT revision, content FROM design_versions WHERE project = ? AND topic = ? ORDER BY version DESC', project, topic)
      .map(row => ({ revision: row.revision, bytes: Buffer.from(row.content) })));
  }

  // Is `bytes` another image than the one the topic first saw under `relative`? Null if that is not known.
  function isReplaced(project, topic, relative, bytes, mime) {
    try {
      const known = checksums(project, topic).get(relative);
      return known ? checksumOf(bytes, mime) !== known.sha : null;
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      return null;
    }
  }

  /**
   * What lies at `relative` (to design/), for an image somebody names (T-543-23):
   * `{ problem, sha }`. `problem` is null if it is an image that can be shown, else what
   * is wrong with it, as the end of a sentence.
   */
  async function examine(projectDir, relative) {
    const file = `${DESIGN_DIR}/${relative}`;
    const safe = leavesArea(projectDir, file) ? null : resolveFile(projectDir, file, { forWrite: false });
    const found = safe?.ok ? await look(safe.resolved, relative) : null;
    if (!found) return { problem: 'there is no such file', sha: null };
    if (!found.mime || found.mime === PROTOTYPE_TYPE) return { problem: `it is no ${ALLOWED} image`, sha: null };
    if (found.size > IMAGE_MAX_BYTES) return { problem: `it is larger than ${SIZE_WORDS}`, sha: null };
    return { problem: found.whole ? null : 'it is not complete or is damaged', sha: found.sha };
  }

  // The image, or the prototype, at `relative` (to design/), read for delivery. Says the
  // same for what is missing and what leads outside, whatever lies there. `sha`: the
  // checksum it has to have, if that is known already.
  async function deliver(project, topic, projectDir, relative, wanted, sha = null) {
    const missing = (message = `The referenced ${wanted} is not there`) => refusal(404, 'ASSET_MISSING', message);
    const file = `${DESIGN_DIR}/${relative}`;
    if (leavesArea(projectDir, file)) throw missing();
    const safe = resolveFile(projectDir, file, { forWrite: false });
    if (!safe.ok) throw missing();
    let handle;
    try {
      handle = await openFile(safe.resolved);
      const stat = await handle.stat();
      if (!stat.isFile()) throw missing();
      const image = imageType(await headerOf(handle));
      if (wanted === 'prototype' && (image || !isPrototypePath(relative))) throw notHtml();
      if (wanted === 'image' && !image) throw refusal(415, 'ASSET_NOT_IMAGE', `The file is not a ${ALLOWED} image`);
      const mime = image || PROTOTYPE_TYPE;
      if (stat.size > maxBytes(mime)) throw image ? refusal(413, 'ASSET_TOO_LARGE', `The image is larger than ${SIZE_WORDS} and is not delivered`) : prototypeTooLarge();
      // Never more than the limit, also if the file grows meanwhile.
      const buffer = Buffer.alloc(stat.size);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const bytes = buffer.subarray(0, length);
      if (!image && !isPrototype(bytes)) throw notHtml();
      const sha256 = checksumOf(bytes, mime);
      return { mime, size: length, contentBase64: bytes.toString('base64'), sha256, replaced: sha ? sha256 !== sha : isReplaced(project, topic, relative, bytes, mime) };
    } catch (error) {
      if (error.details) throw error;
      console.warn(`[design] ${wanted} not read:`, error.message);
      throw ['EACCES', 'EPERM'].includes(error.code) ? missing(`The referenced ${wanted} cannot be read`) : missing();
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  /**
   * Store an accepted upload under design/assets/D-<number>/. An existing name
   * is never written, and neither is one that stood for another file.
   */
  function store(projectName, projectDir, topicId, filename, { bytes, mime }) {
    const noun = nounOf(mime);
    const { stem, extension } = storedName(filename, mime);

    requireDesignDir(projectDir);
    const folder = `${ASSETS}/${topicId}`;
    const sha = checksumOf(bytes, mime);
    const known = checksums(projectName, topicId, { patient: true });
    const target = name => {
      const relative = `${DESIGN_DIR}/${folder}/${name}`;
      const safe = leavesArea(projectDir, relative) ? null : resolveFile(projectDir, relative, { forWrite: true });
      if (!safe?.ok) throw refusal(403, 'ASSET_NOT_WRITABLE', `${DESIGN_DIR}/${folder}/ does not lie in ${DESIGN_DIR}/ or cannot be written`);
      return safe.resolved;
    };
    // The name of a screenshot stands for its image too, also when the file is gone.
    const reported = name => { try { return screenshotChecksum(projectName, topicId, `${folder}/${name}`); } catch { return null; } };
    const taken = name => (known.has(`${folder}/${name}`) && known.get(`${folder}/${name}`).sha !== sha)
      || (reported(name) ?? sha) !== sha
      || fs.lstatSync(target(name), { throwIfNoEntry: false }) !== undefined;
    const exists = name => {
      let number = 2;
      while (taken(`${stem}-${number}${extension}`)) number += 1;
      const suggestion = `${stem}-${number}${extension}`;
      return refusal(409, 'ASSET_EXISTS', `The name ${name} is taken; ${noun === 'image' ? 'an image' : 'a prototype'} is never overwritten. Upload it under a new name, such as ${suggestion}`, { suggestion });
    };

    const name = `${stem}${extension}`;
    let file;
    try {
      if (taken(name)) throw exists(name);
      fs.mkdirSync(path.dirname(target(name)), { recursive: true });
      // Looked at again: the folders exist now.
      file = target(name);
      const draft = path.join(path.dirname(file), `._asset.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      try {
        writeNewFileSynced(draft, bytes);
        moveToNewName(draft, file);
      } finally {
        fs.rmSync(draft, { force: true });
      }
      syncDirectory(path.dirname(file));
    } catch (error) {
      if (error.code === 'EEXIST' && error.syscall === 'link') throw exists(name);
      if (error.details || !error.syscall) throw error;
      // fs messages carry absolute paths of the server; they only go to the log.
      console.error(`[design] writing the ${noun} failed:`, error.message);
      throw refusal(500, 'ASSET_WRITE_FAILED', `The ${noun} could not be written (${error.code || 'unknown error'})`);
    }

    // Written by this process, so complete: its checksum need not wait.
    try {
      const stamp = stampOf(fs.statSync(file, { bigint: true }));
      remember(file, { stamp, since: performance.now(), trusted: true, result: Promise.resolve({ size: bytes.length, mime, sha, whole: true }) });
    } catch { /* it is read like any other file */ }

    const warnings = name === filename ? [] : [`The ${noun} is stored as ${name}.`];
    return { ok: true, path: `${folder}/${name}`, file: `${DESIGN_DIR}/${folder}/${name}`, mime, size: bytes.length, warnings };
  }

  return {
    check,
    examine,
    read: (project, topic, projectDir, relative, sha) => deliver(project, topic, projectDir, relative, 'image', sha),
    readPrototype: (project, topic, projectDir, relative) => deliver(project, topic, projectDir, relative, 'prototype'),
    recorded,
    shownSince,
    storedTexts,
    write: (projectName, projectDir, topicId, body) => store(projectName, projectDir, topicId, body?.filename, acceptImage(body?.contentBase64)),
    writePrototype: (projectName, projectDir, topicId, body) => store(projectName, projectDir, topicId, body?.filename, acceptPrototype(decodeBase64(body?.contentBase64))),
  };
}

module.exports = { ASSETS, IMAGE_MAX_BYTES, acceptFile, createDesignImages, imageType };
