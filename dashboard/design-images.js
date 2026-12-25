'use strict';

/**
 * T-543-6: the images of design topics. What an image is (its content says so,
 * not its name), uploading and delivering one, and the checksum every version
 * keeps of the images it refers to, so that one that was replaced or removed
 * outside FlowBoard is noticed.
 *
 * A file name stands for one image: a new state gets a new name. The checksum
 * of a name is therefore the first one its topic ever saw, and every later
 * version that refers to the name keeps that one.
 *
 * Image files are read asynchronously and a piece at a time, and a checksum is
 * kept while the file stays as it is, so that looking at many large images
 * neither blocks the server nor is repeated.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { leavesContext, refusal } = require('./design-files.js');
const { moveToNewName, syncDirectory, writeNewFileSynced } = require('./spec-links.js');

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const SIZE_WORDS = `${IMAGE_MAX_BYTES / 1024 / 1024} MB`;
const ALLOWED = 'PNG, JPEG or WebP';
/** Longest part of a stored file name before its ending. */
const STEM_MAX = 80;

const EXTENSIONS = Object.freeze({ 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'] });
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEADER_BYTES = 12;
const CHUNK_BYTES = 1024 * 1024;
const READING_AT_ONCE = 2;
const LOOKING_AT_ONCE = 16;
const REMEMBERED_FILES = 10000;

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
// path:     relative to context/.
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

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stampOf = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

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
 * What a file is: `{ size, mime, sha }`, `sha` only for an image that is shown.
 * Null if it is no regular file, cannot be read, or changes while it is read.
 */
async function readImage(file) {
  let handle;
  try {
    handle = await openFile(file);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) return null;
    const size = Number(before.size);
    const mime = imageType(await headerOf(handle));
    if (!mime || size > IMAGE_MAX_BYTES) return { size, mime, sha: null };
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.alloc(Math.min(size, CHUNK_BYTES));
    let position = 0;
    while (position < size) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position);
      if (!bytesRead) return null;
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    // A file that is being written would give the checksum of half an image.
    return stampOf(await handle.stat({ bigint: true })) === stampOf(before) ? { size, mime, sha: hash.digest('hex') } : null;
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
  const given = /\.(?:png|jpe?g|webp)$/i.exec(filename)?.[0] || '';
  const stem = filename.slice(0, filename.length - given.length)
    .replace(/ß/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[._-]+/, '').slice(0, STEM_MAX).replace(/[._-]+$/, '') || 'image';
  return { stem, extension: EXTENSIONS[mime].includes(given.toLowerCase()) ? given : EXTENSIONS[mime][0] };
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value) throw refusal(400, 'ASSET_CONTENT_INVALID', 'contentBase64 (the image, encoded as base64) is required');
  const text = value.replace(/\s+/g, '');
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw refusal(400, 'ASSET_CONTENT_INVALID', 'contentBase64 is not valid base64');
  return Buffer.from(text, 'base64');
}

const tooLarge = () => refusal(413, 'ASSET_TOO_LARGE', `The image is larger than ${SIZE_WORDS}; images up to ${SIZE_WORDS} are accepted`);

/**
 * @param {object} options
 * @param {Function} options.resolveFile the path guard of the file API
 * @param {object} options.versions from createDesignVersions
 */
function createDesignImages({ resolveFile, versions }) {
  const { withDb, inTransaction, rows } = versions.database;
  const files = new Map();     // absolute path → { stamp, result }
  const reading = limiter(READING_AT_ONCE);
  const looking = limiter(LOOKING_AT_ONCE);

  async function look(file) {
    let stat;
    try { stat = await looking(() => fs.promises.stat(file, { bigint: true })); } catch { return null; }
    if (!stat.isFile()) return null;
    const stamp = stampOf(stat);
    const hit = files.get(file);
    if (hit?.stamp === stamp) return hit.result;
    const entry = { stamp, result: reading(() => readImage(file)) };
    files.delete(file);
    files.set(file, entry);
    if (files.size > REMEMBERED_FILES) files.delete(files.keys().next().value);
    entry.result.then(value => { if (!value && files.get(file) === entry) files.delete(file); });
    return entry.result;
  }

  // The checksum every image name of a topic stands for: that of its first version.
  function checksums(project, topic, { patient = false } = {}) {
    return withDb(patient, db => new Map(rows(db,
      'SELECT path, sha256 FROM design_images WHERE project = ? AND topic = ? ORDER BY version DESC', project, topic)
      .map(row => [row.path, row.sha256])));
  }

  function record({ projectName, topicId, version, revision }, found) {
    withDb(false, db => {
      const kept = new Map(rows(db, 'SELECT path, revision FROM design_images WHERE project = ? AND topic = ? AND version = ?',
        projectName, topicId, version).map(row => [row.path, row.revision]));
      // Reading writes nothing once everything is noted.
      const missing = found.filter(image => kept.get(image.path) !== revision);
      if (!missing.length) return;
      inTransaction(db, () => {
        db.exec(SCHEMA);
        const first = db.prepare('SELECT sha256 FROM design_images WHERE project = ? AND topic = ? AND path = ? ORDER BY version LIMIT 1');
        const insert = db.prepare(`INSERT INTO design_images (project, topic, version, path, sha256, revision) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (project, topic, version, path) DO UPDATE SET revision = excluded.revision`);
        for (const image of missing) {
          insert.run(projectName, topicId, version, image.path,
            first.all(projectName, topicId, image.path)[0]?.sha256 ?? image.sha, revision);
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
      file: reference.state === 'ok' ? await look(path.join(state.projectDir, 'context', reference.path)) : null,
    })));

    const shown = image => image.file?.mime && image.file.size <= IMAGE_MAX_BYTES;
    const notices = [];
    let before = new Map();
    try {
      before = checksums(state.projectName, state.topicId);
      const allowed = found.filter(shown).map(image => ({ path: image.path, sha: image.file.sha }));
      if (state.version && allowed.length) record(state, allowed);
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      if (found.some(shown)) notices.push('The images of this topic cannot be compared with earlier ones at the moment.');
    }

    const images = [];
    for (const image of found) {
      const known = before.get(image.path);
      const name = quote(image.path);
      if (image.state !== 'ok') {
        if (known) notices.push(`The image ${name} that this topic had is gone.`);
        continue;
      }
      const { file } = image;
      if (image.kind === 'image' || file?.mime) images.push({ path: image.path, size: file?.size ?? null });
      if (!file) continue;
      if (known && (!shown(image) || file.sha !== known)) {
        notices.push(`The image ${name} was replaced since FlowBoard first saw it; a new state needs a new file name.`);
      } else if (!file.mime) {
        if (image.kind === 'image') notices.push(`The file ${name} is not a ${ALLOWED} image and is not shown.`);
      } else if (file.size > IMAGE_MAX_BYTES) {
        notices.push(`The image ${name} is larger than ${SIZE_WORDS} and is not shown.`);
      }
    }
    return { images, notices };
  }

  /**
   * Look at the images one text refers to, and note their checksums with its
   * version. Waits `waitMs` at most; the work goes on after that and is done
   * when the topic is read next.
   *
   * @param {{ projectName, projectDir, topicId, version, revision }} state
   * @param {{ path: string, kind: string, state: string }[]} references files
   *   the text refers to, `path` relative to context/
   * @returns {Promise<{ images: { path: string, size: number|null }[], notices: string[] }>}
   */
  async function check(state, references, quote, waitMs) {
    if (!references.length) return { images: [], notices: [] };
    const done = inspect(state, references, quote).catch(error => {
      console.warn('[design] images not checked:', error.message);
      return null;
    });
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null); });
    const result = await Promise.race([done, late]).finally(() => clearTimeout(timer));
    if (result) return result;
    const images = new Map(references.filter(r => r.kind === 'image' && r.state === 'ok').map(r => [r.path, { path: r.path, size: null }]));
    return { images: [...images.values()], notices: ['The images of this topic are still being checked; read it again for their notices.'] };
  }

  /** Has a version of the topic, whose text is still the same, referred to `wanted`? */
  function recorded(project, topic, wanted) {
    return withDb(true, db => rows(db, `SELECT 1 FROM design_images AS i JOIN design_versions AS v
      ON v.project = i.project AND v.topic = i.topic AND v.version = i.version AND v.revision = i.revision
      WHERE i.project = ? AND i.topic = ? AND i.path = ? LIMIT 1`, project, topic, wanted).length > 0);
  }

  /** The stored texts of a topic, newest first. */
  function storedTexts(project, topic) {
    return withDb(true, db => rows(db, 'SELECT revision, content FROM design_versions WHERE project = ? AND topic = ? ORDER BY version DESC', project, topic)
      .map(row => ({ revision: row.revision, bytes: Buffer.from(row.content) })));
  }

  // The image at `relative` (to context/), read for delivery. Says the same for
  // what is missing and what leads outside, whatever lies there.
  async function read(projectDir, relative) {
    const missing = () => refusal(404, 'ASSET_MISSING', 'The referenced image is not there');
    const inContext = `context/${relative}`;
    if (leavesContext(projectDir, inContext)) throw missing();
    const safe = resolveFile(projectDir, inContext, { forWrite: false });
    if (!safe.ok) throw missing();
    let handle;
    try {
      handle = await openFile(safe.resolved);
      const stat = await handle.stat();
      if (!stat.isFile()) throw missing();
      const mime = imageType(await headerOf(handle));
      if (!mime) throw refusal(415, 'ASSET_NOT_IMAGE', `The file is not a ${ALLOWED} image`);
      if (stat.size > IMAGE_MAX_BYTES) throw refusal(413, 'ASSET_TOO_LARGE', `The image is larger than ${SIZE_WORDS} and is not delivered`);
      // Never more than the limit, also if the file grows meanwhile.
      const buffer = Buffer.alloc(stat.size);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      return { mime, size: length, contentBase64: buffer.toString('base64', 0, length) };
    } catch (error) {
      if (error.details) throw error;
      console.warn('[design] image not read:', error.message);
      throw missing();
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  /**
   * Store an uploaded image under context/design-assets/D-<number>/. An existing
   * name is never written, and neither is one that stood for another image.
   */
  function write(projectName, projectDir, topicId, body) {
    const { filename, contentBase64 } = body || {};
    const bytes = decodeBase64(contentBase64);
    if (bytes.length > IMAGE_MAX_BYTES) throw tooLarge();
    const mime = imageType(bytes);
    if (!mime) throw refusal(415, 'ASSET_NOT_IMAGE', `Only ${ALLOWED} images are accepted; the content is none of them`);
    const { stem, extension } = storedName(filename, mime);

    const folder = `design-assets/${topicId}`;
    const sha = sha256(bytes);
    const known = checksums(projectName, topicId, { patient: true });
    const target = name => {
      const relative = `context/${folder}/${name}`;
      const safe = leavesContext(projectDir, relative) ? null : resolveFile(projectDir, relative, { forWrite: true });
      if (!safe?.ok) throw refusal(403, 'ASSET_NOT_WRITABLE', `context/${folder}/ does not lie in context/ or cannot be written`);
      return safe.resolved;
    };
    const taken = name => (known.has(`${folder}/${name}`) && known.get(`${folder}/${name}`) !== sha)
      || fs.lstatSync(target(name), { throwIfNoEntry: false }) !== undefined;
    const exists = name => {
      let number = 2;
      while (taken(`${stem}-${number}${extension}`)) number += 1;
      const suggestion = `${stem}-${number}${extension}`;
      return refusal(409, 'ASSET_EXISTS', `The name ${name} is taken; an image is never overwritten. Upload it under a new name, such as ${suggestion}`, { suggestion });
    };

    const name = `${stem}${extension}`;
    try {
      if (taken(name)) throw exists(name);
      fs.mkdirSync(path.dirname(target(name)), { recursive: true });
      // Looked at again: the folders exist now.
      const file = target(name);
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
      console.error('[design] writing an image failed:', error.message);
      throw refusal(500, 'ASSET_WRITE_FAILED', `The image could not be written (${error.code || 'unknown error'})`);
    }

    const warnings = name === filename ? [] : [`The image is stored as ${name}.`];
    return { ok: true, path: `${folder}/${name}`, file: `context/${folder}/${name}`, mime, size: bytes.length, warnings };
  }

  return { check, read, recorded, storedTexts, write };
}

module.exports = { IMAGE_MAX_BYTES, createDesignImages, imageType };
