'use strict';

/**
 * Read-only preflight for portable project review bundles (T-468-4).
 *
 * This module intentionally has no database, filesystem write, HZL or
 * archive dependency. It accepts the application-level JSON document and
 * produces a safe preview that an importer can use as its admission gate.
 */

const {
  CONTENT_SECTIONS,
  IMPORTER_VERSION,
  LIMITS,
  NEEDS_TOPIC_SUPPORT,
  OPTIONAL_CONTENT_SECTIONS,
  sha256Canonical,
  normalizeRelativePath,
} = require('./project-bundle-schema.js');
const { validateBundle } = require('./project-bundle-validator.js');
const { scanSensitiveContent } = require('./project-bundle-secrets.js');

// 64 MiB is the contract's aggregate file-content ceiling. The transport
// budget leaves room for JSON object keys, manifest and task metadata while
// remaining bounded before JSON.parse allocates the object graph.
const RAW_BODY_LIMIT = 72 * 1024 * 1024;
const SUPPORTED_MEDIA_TYPES = Object.freeze([
  'application/vnd.flowboard.project+json',
  'application/octet-stream',
]);
const TARGET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

// Import content boundary (T-468-5, tightened in T-540). Shared by the
// read-only preview and the importer so the preview reports every path the
// importer would refuse.
const IMPORT_CONTENT_ROOTS = Object.freeze(['context/', 'design/', 'specs/']);
const IMPORT_ROOT_FILES = Object.freeze(['PROJECT.md', 'DECISIONS.md']);
const IMPORT_FORBIDDEN_FILES = new Set([
  'sessions.md', 'agents.md', 'project-rules.md', 'canvas.json',
  'overview.json', 'tasks.json', '_index.md', '_index.json', 'flowboard.db',
]);
// PROJECT.md is injected into agent bootstraps by the project-context hook.
// A bundle's PROJECT.md is therefore only published at the project root when
// the import request opts in explicitly; otherwise it is kept as context.
const PROJECT_MD = 'PROJECT.md';
const IMPORTED_PROJECT_MD_BASE = 'context/imported-PROJECT';
// Basenames that agents or agent tooling commonly treat as instructions.
const INSTRUCTION_LIKE_BASENAMES = new Set([
  'agents.md', 'claude.md', 'gemini.md', 'copilot-instructions.md',
  'project-rules.md', 'rules.md', '.cursorrules', 'soul.md', 'memory.md',
]);
const MAX_BUNDLE_DEPTH = 64;
// Values of any kind in one bundle (T-541). The largest one FlowBoard would accept has some
// hundred thousand; a file of the allowed size can have tens of millions, and every check
// goes over all of them while the server answers nobody else.
const MAX_BUNDLE_VALUES = 2_000_000;

/**
 * Normalize a bundle content path and return it when it is inside the import
 * boundary, else null. Files must be Markdown; the spec index is runtime
 * state and never importable from either section.
 */
function portableContentPath(relativePath, section) {
  let normalized;
  try { normalized = normalizeRelativePath(relativePath); } catch { return null; }
  // T-541: `Context/` is context/. Taken as it is, it would be a folder of its own on some
  // volumes, which FlowBoard shows nowhere. In design/ the name is part of the format.
  const [top, ...below] = normalized.split('/');
  if (below.length && top !== top.toLowerCase()) {
    if (!['context', 'specs'].includes(top.toLowerCase())) return null;
    normalized = [top.toLowerCase(), ...below].join('/');
  }
  const lower = normalized.toLowerCase();
  // Compared as a volume may do: without invisible characters, and wide letters as plain ones.
  const base = lower.normalize('NFKC').replace(/\p{Cf}/gu, '').split('/').pop();
  if (IMPORT_FORBIDDEN_FILES.has(base) || base.startsWith('flowboard.db')) return null;
  if (section === 'specs') {
    if (!lower.startsWith('specs/') && !lower.startsWith('context/')) return null;
    return normalized;
  }
  if (!lower.endsWith('.md')) return null;
  if (IMPORT_ROOT_FILES.includes(normalized)) return normalized;
  if (IMPORT_CONTENT_ROOTS.some(prefix => lower.startsWith(prefix))) return normalized;
  return null;
}

function bundleContentPaths(bundle) {
  const paths = [];
  for (const section of ['files', 'specs']) {
    if (!Array.isArray(bundle?.[section])) continue;
    for (const entry of bundle[section]) {
      if (typeof entry?.path !== 'string') continue;
      try { paths.push(normalizeRelativePath(entry.path)); } catch { /* reported elsewhere */ }
    }
  }
  return paths;
}

/**
 * Deterministic, collision-free destination for a bundle PROJECT.md that is
 * not opted in: context/imported-PROJECT.md, -2, -3 ...
 */
function importedProjectMdPath(bundle) {
  const taken = new Set(bundleContentPaths(bundle).map(p => p.toLowerCase()));
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? `${IMPORTED_PROJECT_MD_BASE}.md` : `${IMPORTED_PROJECT_MD_BASE}-${i}.md`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return null;
}

/** Map a bundle content path to the project-relative path it is written to. */
function importDestinationPath(relative, section, { importProjectMd = false, projectMdTarget = null } = {}) {
  if (section === 'files' && relative === PROJECT_MD && importProjectMd !== true) {
    return projectMdTarget;
  }
  return relative;
}

function classifyContentPath(relative, section) {
  const lower = String(relative).toLowerCase();
  const base = lower.split('/').pop();
  return {
    agentLoaded: section === 'files' && relative === PROJECT_MD,
    instructionLike: INSTRUCTION_LIKE_BASENAMES.has(base) || /(?:^|[-_.])rules?\.md$/.test(base),
  };
}

function scanContentBoundary(bundle, errors) {
  for (const section of ['files', 'specs']) {
    if (!Array.isArray(bundle?.[section])) continue;
    bundle[section].forEach((entry, index) => {
      if (typeof entry?.path !== 'string') return;
      try { normalizeRelativePath(entry.path); } catch { return; }
      if (!portableContentPath(entry.path, section)) {
        addIssue(errors, 'IMPORT_PATH_FORBIDDEN', `${section}[${index}].path`, 'path is outside the import content boundary');
      }
    });
  }
}

function buildFileListPreview(bundle, options) {
  const files = [];
  for (const section of ['files', 'specs']) {
    for (const entry of bundle?.[section] || []) {
      const relative = portableContentPath(entry.path, section);
      if (!relative) continue;
      const shown = safeLocationPath(relative);
      const destination = importDestinationPath(relative, section, options);
      const flags = classifyContentPath(relative, section);
      files.push({
        section,
        path: shown || '[redacted path]',
        importAs: destination === relative ? (shown || '[redacted path]') : destination,
        sizeBytes: Buffer.byteLength(String(entry.content ?? ''), 'utf8'),
        agentLoaded: flags.agentLoaded && destination === PROJECT_MD,
        agentLoadedInSource: flags.agentLoaded,
        instructionLike: flags.instructionLike,
      });
    }
  }
  return files;
}

/**
 * Iterative check of nesting and size, so recursive scanners can never overflow and
 * the others end in time. The code of what is wrong, or null.
 */
function shapeProblem(value, limit = MAX_BUNDLE_DEPTH) {
  const stack = [[value, 0]];
  let values = 0;
  while (stack.length > 0) {
    const [current, depth] = stack.pop();
    if (current === null || typeof current !== 'object') continue;
    if (depth >= limit) return 'BUNDLE_TOO_DEEP';
    const children = Array.isArray(current) ? current : Object.values(current);
    values += children.length;
    if (values > MAX_BUNDLE_VALUES) return 'BUNDLE_TOO_MANY_VALUES';
    for (const child of children) {
      if (child !== null && typeof child === 'object') stack.push([child, depth + 1]);
    }
  }
  return null;
}

const ARCHIVE_METADATA_KEYS = Object.freeze([
  'symlink', 'isSymlink', 'symbolicLink', 'isSymbolicLink',
  'hardlink', 'isHardlink', 'hardLink', 'isHardLink', 'hard_link', 'is_hardlink',
  'linkTarget', 'target', 'type', 'mode', 'executable',
]);
const archiveMetadataToken = (key) => String(key).toLowerCase().replaceAll('_', '').replaceAll('-', '');
const ARCHIVE_METADATA_KEY_SET = new Set(ARCHIVE_METADATA_KEYS.map(archiveMetadataToken));
const REDACTED_VALUE = '[redacted]';
const SAFE_REDACTION_MARKER = (code) => `[REDACTED: ${code}]`;

// Secret warning paths are a user-facing API surface. Only fields from the
// portable contract may be reflected; an arbitrary object key must collapse
// to the nearest known container so a bundle cannot smuggle data through a
// warning path.
const SAFE_CHILD_KEYS = Object.freeze({
  root: new Set(['manifest', 'project', 'tasks', 'specs', 'canvas', 'overview', 'files', 'history', 'designTopics', 'designImages']),
  manifest: new Set(['identity', 'formatVersion', 'producer', 'bundleId', 'createdAt', 'source', 'counts', 'checksums', 'options', 'redactions', 'compatibility', 'warnings']),
  'manifest.source': new Set(['slug', 'displayName', 'group', 'description', 'taskDiscipline', 'github']),
  'source.github': new Set(['repo', 'branch']),
  project: new Set(['slug', 'displayName', 'description', 'group', 'taskDiscipline', 'github', 'createdAt', 'updatedAt']),
  task: new Set(['id', 'title', 'status', 'priority', 'description', 'tags', 'links', 'dependsOn', 'parentId', 'specFile', 'workState', 'updatedAt', 'dueAt', 'completedAt', 'createdAt', 'enteredStatusAt', 'order', 'workStateDetails', 'design']),
  'task.design': new Set(['topic', 'version', 'element', 'pinned']),
  'task.workStateDetails': new Set(['reason', 'waitingFor', 'responsible', 'checkAgainAt', 'setAt']),
  spec: new Set(['path', 'taskId', 'content']),
  file: new Set(['path', 'content', 'encoding', 'sizeBytes', 'sha256']),
  canvas: new Set(['version', 'notes', 'connections']),
  canvasNote: new Set(['id', 'text', 'x', 'y', 'color', 'size', 'created']),
  canvasConnection: new Set(['from', 'to', 'fromPort', 'toPort']),
  overview: new Set(['version', 'layout', 'preset', 'widgets']),
  overviewWidget: new Set(['id', 'type', 'title', 'props', 'grid']),
  overviewGrid: new Set(['x', 'y', 'w', 'h']),
  designImages: new Set(['images', 'omitted']),
  designImage: new Set(['path', 'encoding', 'content']),
  designOmitted: new Set(['path', 'topic', 'reason']),
  history: new Set(['comments', 'checkpoints']),
  historyComment: new Set(['id', 'taskId', 'body', 'kind', 'createdAt', 'authorLabel', 'questionId', 'sequence']),
  historyCheckpoint: new Set(['id', 'taskId', 'message', 'progress', 'createdAt', 'authorLabel', 'sequence']),
});

const KEY_TRANSITIONS = Object.freeze({
  root: { manifest: 'manifest', project: 'project', tasks: 'tasksArray', specs: 'specsArray', canvas: 'canvas', overview: 'overview', files: 'filesArray', history: 'history', designTopics: 'designTopicsArray', designImages: 'designImages' },
  manifest: { source: 'manifest.source' },
  'manifest.source': { github: 'source.github' },
  project: { github: 'source.github' },
  task: { workStateDetails: 'task.workStateDetails', design: 'task.design', tags: 'scalarArray', links: 'scalarArray', dependsOn: 'scalarArray' },
  canvas: { notes: 'canvasNotesArray', connections: 'canvasConnectionsArray' },
  overview: { widgets: 'overviewWidgetsArray' },
  overviewWidget: { grid: 'overviewGrid' },
  designImages: { images: 'designImagesArray', omitted: 'designOmittedArray' },
  history: { comments: 'historyCommentsArray', checkpoints: 'historyCheckpointsArray' },
});

const ARRAY_TRANSITIONS = Object.freeze({
  tasksArray: 'task', specsArray: 'spec', filesArray: 'file',
  canvasNotesArray: 'canvasNote', canvasConnectionsArray: 'canvasConnection',
  overviewWidgetsArray: 'overviewWidget', historyCommentsArray: 'historyComment',
  historyCheckpointsArray: 'historyCheckpoint', scalarArray: 'scalarArrayItem',
  designTopicsArray: 'designTopic', designImagesArray: 'designImage', designOmittedArray: 'designOmitted',
});
const COUNT_FIELDS = Object.freeze([
  'tasks', 'specs', 'canvasNotes', 'canvasConnections',
  'overviewWidgets', 'files', 'historyComments', 'historyCheckpoints',
]);

const OPTIONAL_COUNT_FIELDS = Object.freeze(['designTopics', 'designImages']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function addIssue(list, code, path, message) {
  list.push({ code, path, message });
}

function safeLocationPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.path) return undefined;
  // Never return a filename that itself looks like credential material. The
  // caller still gets the machine-readable warning code and container path.
  if (scanSensitiveContent(value).length > 0) return undefined;
  try {
    return normalizeRelativePath(value);
  } catch {
    return undefined;
  }
}

function sanitizeIssuePath(value) {
  const raw = typeof value === 'string' ? value : '$';
  // Validator paths normally use array indexes. Collapse content-bearing
  // identifiers (task IDs and filenames) to their containing field so an
  // untrusted bundle cannot reflect arbitrary values in an API error.
  if (/^(?:files|specs)\[\d+\]/.test(raw)) return raw.replace(/^(files|specs)\[(\d+)\].*$/, '$1[$2]');
  if (/^canvas\.(?:notes|connections)\[\d+\]/.test(raw)) return raw.replace(/^(canvas\.(?:notes|connections))\[\d+\].*$/, '$1');
  if (/^overview\.widgets\[\d+\]/.test(raw)) return raw.replace(/^overview\.widgets\[\d+\].*$/, 'overview.widgets');
  if (/^history\.(?:comments|checkpoints)\[\d+\]/.test(raw)) return raw.replace(/^(history\.(?:comments|checkpoints))\[\d+\].*$/, '$1');
  if (/^tasks\[\d+\]/.test(raw)) return raw.replace(/^tasks\[\d+\].*$/, 'tasks');
  if (raw.startsWith('tasks.')) return 'tasks';
  if (raw.startsWith('manifest.checksums.files')) return 'manifest.checksums.files';
  return /^[A-Za-z0-9_$.[\]-]+$/.test(raw) && raw.length <= 160 ? raw : '$';
}

function safeIssue(issue) {
  return {
    code: String(issue?.code || 'BUNDLE_INVALID'),
    path: sanitizeIssuePath(issue?.path),
  };
}

function parsePathTokens(location) {
  if (location === '$' || location === '') return [];
  const raw = String(location).startsWith('$.') ? String(location).slice(2) : String(location);
  const tokens = [];
  let cursor = 0;
  while (cursor < raw.length) {
    if (cursor > 0 && raw[cursor] === '.') cursor += 1;
    if (raw[cursor] === '[') {
      const match = raw.slice(cursor).match(/^\[(\d+)\]/);
      if (!match) return null;
      tokens.push({ type: 'index', value: Number(match[1]) });
      cursor += match[0].length;
    } else {
      const match = raw.slice(cursor).match(/^[A-Za-z][A-Za-z0-9_]*/);
      if (!match) return null;
      tokens.push({ type: 'key', value: match[0] });
      cursor += match[0].length;
    }
    if (cursor < raw.length && raw[cursor] !== '.' && raw[cursor] !== '[') return null;
  }
  return tokens;
}

function safeFindingPath(location) {
  const tokens = parsePathTokens(location);
  if (!tokens) return '$';
  let state = 'root';
  let output = '$';
  for (const token of tokens) {
    if (token.type === 'index') {
      if (!Object.prototype.hasOwnProperty.call(ARRAY_TRANSITIONS, state)) return output;
      output += `[${token.value}]`;
      state = ARRAY_TRANSITIONS[state];
      continue;
    }
    const allowed = SAFE_CHILD_KEYS[state];
    if (!allowed || !allowed.has(token.value)) return output;
    output = output === '$' ? token.value : `${output}.${token.value}`;
    state = KEY_TRANSITIONS[state]?.[token.value] || 'scalar';
  }
  return output;
}

function safeManifestWarning(warning) {
  const candidateCode = String(warning?.code || '');
  const output = {
    code: /^[A-Z][A-Z0-9_:-]{0,63}$/.test(candidateCode) && scanSensitiveContent(candidateCode).length === 0
      ? candidateCode
      : 'MANIFEST_WARNING',
  };
  const path = safeLocationPath(warning?.path);
  if (path) output.path = path;
  return output;
}

function safeSourceValue(value) {
  if (typeof value !== 'string') return value;
  return scanSensitiveContent(value).length > 0 ? REDACTED_VALUE : value;
}

function buildSourcePreview(manifest) {
  const source = manifest?.source || {};
  const output = {};
  for (const key of ['slug', 'displayName', 'description', 'group', 'taskDiscipline']) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    output[key] = key === 'slug' || key === 'taskDiscipline' ? source[key] : safeSourceValue(source[key]);
  }
  if (source.github === null) {
    output.github = null;
  } else if (isObject(source.github)) {
    const github = {};
    for (const key of ['repo', 'branch']) {
      if (Object.prototype.hasOwnProperty.call(source.github, key)) github[key] = safeSourceValue(source.github[key]);
    }
    output.github = github;
  }
  const producer = {};
  for (const key of ['name', 'version']) {
    if (Object.prototype.hasOwnProperty.call(manifest?.producer || {}, key)) {
      producer[key] = safeSourceValue(manifest.producer[key]);
    }
  }
  output.producer = producer;
  output.createdAt = manifest?.createdAt;
  return output;
}

function buildCompatibilityPreview(compatibility) {
  const output = { minImporterVersion: compatibility?.minImporterVersion };
  if (compatibility?.maxImporterVersion !== undefined) output.maxImporterVersion = compatibility.maxImporterVersion;
  return output;
}

function buildOptionsPreview(options) {
  return {
    includeHistory: options?.includeHistory === true,
    includeExecutable: options?.includeExecutable === true,
  };
}

function buildCountsPreview(counts) {
  return Object.fromEntries([...COUNT_FIELDS, ...OPTIONAL_COUNT_FIELDS.filter((key) => counts[key] !== undefined)]
    .map((key) => [key, counts[key]]));
}

function buildRedactionsPreview(redactions) {
  if (!Array.isArray(redactions)) return [];
  return redactions.filter((value) => typeof value === 'string'
    && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value)
    && scanSensitiveContent(value).length === 0);
}

function mediaType(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase();
}

function isSupportedMediaType(value) {
  return SUPPORTED_MEDIA_TYPES.includes(mediaType(value));
}

function strictDecodeUtf8(body) {
  if (!Buffer.isBuffer(body)) throw Object.assign(new Error('request body must be a raw buffer'), { code: 'BODY_NOT_RAW' });
  if (body.length > RAW_BODY_LIMIT) throw Object.assign(new Error('request body exceeds the JSON upload limit'), { code: 'RAW_SIZE_LIMIT' });
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw Object.assign(new Error('request body is not valid UTF-8'), { code: 'INVALID_UTF8' });
  }
}

function parseJsonBody(body) {
  const text = strictDecodeUtf8(body);
  let bundle;
  try {
    bundle = JSON.parse(text);
  } catch (error) {
    if (error instanceof RangeError) {
      throw Object.assign(new Error('request body is nested too deeply'), { code: 'BUNDLE_TOO_DEEP' });
    }
    throw Object.assign(new Error('request body is not valid JSON'), { code: 'MALFORMED_JSON' });
  }
  const problem = shapeProblem(bundle);
  if (problem) {
    throw Object.assign(new Error(problem === 'BUNDLE_TOO_DEEP' ? 'request body is nested too deeply' : `request body has more than ${MAX_BUNDLE_VALUES} values`), { code: problem });
  }
  return { bundle, decodedBytes: Buffer.byteLength(text, 'utf8') };
}

function scanArchiveMetadata(bundle, errors) {
  for (const section of ['files', 'specs']) {
    if (!Array.isArray(bundle?.[section])) continue;
    bundle[section].forEach((entry, index) => {
      if (!isObject(entry)) return;
      for (const key of Object.keys(entry)) {
        if (!ARCHIVE_METADATA_KEY_SET.has(archiveMetadataToken(key))) continue;
        addIssue(errors, 'ARCHIVE_METADATA_UNSUPPORTED', `${section}[${index}].${key}`, 'link and archive metadata are not supported in JSON v1');
      }
    });
  }
}

// What a file system allows for one name: macOS and Windows count characters,
// others bytes.
const nameLength = ['darwin', 'win32'].includes(process.platform) ? (name) => name.length : (name) => Buffer.byteLength(name);
const NAME_MAX = 255;

/** Names no file can have here, and files in the place of a folder. */
function scanPlaces(bundle, errors) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const fold = (name) => name.normalize('NFC').toLocaleLowerCase('en-US');
  const entries = [['files', bundle?.files], ['specs', bundle?.specs], ['designImages.images', bundle?.designImages?.images]]
    .flatMap(([section, values]) => list(values).map((entry, index) => ({ at: `${section}[${index}].path`, name: entry?.path })))
    .filter(({ name }) => typeof name === 'string');
  // These two are written by the import itself.
  const files = new Set([...entries.map(({ name }) => name), 'specs/_index.json', importedProjectMdPath(bundle) || ''].map(fold));
  for (const { at, name } of entries) {
    const parts = name.split('/');
    if (parts.some((part) => nameLength(part) > NAME_MAX)) addIssue(errors, 'PATH_TOO_LONG', at, `a name in the path is longer than ${NAME_MAX}`);
    let folder = '';
    for (const part of parts.slice(0, -1)) {
      folder += folder ? `/${part}` : part;
      if (files.has(fold(folder))) { addIssue(errors, 'PATH_CONFLICT', at, 'a folder of the path is a file in this bundle'); break; }
    }
  }
}

/**
 * What the store would refuse, after the project was created already: then only
 * the same bundle could use the name, and it would fail again.
 */
function scanStoredSizes(bundle, errors) {
  const list = (value) => (Array.isArray(value) ? value.filter(isObject) : []);
  const tooLong = (value, max) => typeof value === 'string' && value.length > max;
  const blank = (value) => typeof value === 'string' && !value.trim();
  const issue = (path, message) => addIssue(errors, 'LIMIT_EXCEEDED', path, message);
  list(bundle?.tasks).forEach((task, index) => {
    const path = `tasks[${index}]`;
    if (tooLong(task.title, LIMITS.storedTitle)) issue(`${path}.title`, `must not exceed ${LIMITS.storedTitle} characters`);
    for (const [key, max] of [['tags', LIMITS.storedTag], ['links', LIMITS.storedLink]]) {
      const values = Array.isArray(task[key]) ? task[key].filter((value) => typeof value === 'string') : [];
      if (values.some((value) => tooLong(value, max))) issue(`${path}.${key}`, `must not exceed ${max} characters each`);
      // Stored without the space around them, they would not be those of the bundle.
      if (values.some((value) => blank(value) || value !== value.trim())) addIssue(errors, 'FORMAT_INVALID', `${path}.${key}`, 'must not be empty, or begin or end with white space');
    }
    const { id, parentId, workState, workStateDetails, createdAt, completedAt, enteredStatusAt, design } = task;
    const metadata = JSON.stringify({ id, parentId, workState, workStateDetails, createdAt, completedAt, enteredStatusAt, design });
    if (metadata.length > LIMITS.storedMetadata) issue(path, `design and workStateDetails must not exceed ${LIMITS.storedMetadata} characters`);
  });
  list(bundle?.history?.comments).forEach((comment, index) => {
    if (blank(comment.body)) addIssue(errors, 'LENGTH_INVALID', `history.comments[${index}].body`, 'must not be empty');
  });
  list(bundle?.history?.checkpoints).forEach((checkpoint, index) => {
    if (blank(checkpoint.message)) addIssue(errors, 'LENGTH_INVALID', `history.checkpoints[${index}].message`, 'must not be empty');
    if (tooLong(checkpoint.message, LIMITS.storedCheckpoint)) issue(`history.checkpoints[${index}].message`, `must not exceed ${LIMITS.storedCheckpoint} characters`);
  });
}

function scanPathCollisions(bundle, errors) {
  const seen = new Map();
  for (const section of ['specs', 'files']) {
    if (!Array.isArray(bundle?.[section])) continue;
    bundle[section].forEach((entry, index) => {
      if (typeof entry?.path !== 'string') return;
      let normalized;
      try { normalized = normalizeRelativePath(entry.path); } catch { return; }
      // macOS takes both ways to write an accent for the same name (T-541).
      const folded = normalized.normalize('NFC').toLocaleLowerCase('en-US');
      const previous = seen.get(folded);
      if (previous) {
        const exact = previous.path === normalized;
        addIssue(
          errors,
          exact ? 'DUPLICATE_CONTENT_PATH' : 'PATH_CASE_COLLISION',
          `${section}[${index}].path`,
          exact
            ? `path duplicates ${previous.section} content`
            : `path differs from ${previous.section} content only in case or in how accents are written`,
        );
      } else {
        seen.set(folded, { section, path: normalized });
      }
    });
  }
}

function isSuspiciousFilename(value) {
  const lower = String(value).toLowerCase();
  const base = lower.split('/').pop() || lower;
  return base.startsWith('.')
    || base.endsWith('~')
    || base.endsWith('.bak')
    || base.endsWith('.swp')
    || base.endsWith('.tmp')
    || base === 'flowboard.db'
    || base.startsWith('flowboard.db-')
    || /(?:^|[-_.])(secret|credential|password|token|private[-_]?key)(?:[-_.]|$)/i.test(base)
    || /(?:^|\/)(?:node_modules|\.git)(?:\/|$)/i.test(lower);
}

function scanSuspiciousFilenames(bundle, errors) {
  for (const section of ['files', 'specs']) {
    if (!Array.isArray(bundle?.[section])) continue;
    bundle[section].forEach((entry, index) => {
      if (typeof entry?.path === 'string' && isSuspiciousFilename(entry.path)) {
        addIssue(errors, 'SUSPICIOUS_FILENAME', `${section}[${index}].path`, 'filename is outside the review content boundary');
      }
    });
  }
}

function collectSensitiveFindings(value, location = '$', findings = [], seen = new Set()) {
  if (value === null || value === undefined) return findings;
  if (typeof value === 'string') {
    for (const finding of scanSensitiveContent(value)) {
      findings.push({ code: finding.code, path: safeFindingPath(location) });
    }
    return findings;
  }
  if (typeof value !== 'object') return findings;
  if (seen.has(value)) return findings;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((child, index) => collectSensitiveFindings(child, `${location}[${index}]`, findings, seen));
  } else {
    Object.entries(value).forEach(([key, child]) => {
      // As base64 an image shows nothing, and by chance looks like a key. What
      // is in it is looked at by project-bundle-design.js.
      if (key === 'content' && /^designImages\.images\[\d+\]$/.test(location)) return;
      // Unknown keys are content too: scan them, but report only their safe
      // parent container if the key is not part of the portable grammar.
      for (const finding of scanSensitiveContent(key)) {
        findings.push({ code: finding.code, path: safeFindingPath(location) });
      }
      collectSensitiveFindings(child, location === '$' ? key : `${location}.${key}`, findings, seen);
    });
  }
  seen.delete(value);
  return findings;
}

function dedupeFindings(findings) {
  const seen = new Set();
  return findings
    .filter((finding) => {
      const key = `${finding.code}\0${finding.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => `${a.code}\0${a.path}`.localeCompare(`${b.code}\0${b.path}`));
}

function targetName(value, fallback) {
  const requested = value === undefined || value === null || value === '' ? fallback : String(value);
  return {
    name: requested,
    valid: TARGET_NAME_RE.test(requested),
  };
}

function contentSummary(bundle) {
  const includedSections = [...CONTENT_SECTIONS, ...OPTIONAL_CONTENT_SECTIONS.filter((section) => section !== 'history')]
    .filter((section) => bundle?.[section] !== undefined);
  const excludedSections = [];
  if (bundle?.history === undefined) excludedSections.push('history');
  if (bundle?.manifest?.options?.includeExecutable !== true) excludedSections.push('executable-files');
  return {
    included: {
      sections: includedSections,
      history: bundle?.history !== undefined,
      files: Array.isArray(bundle?.files) ? bundle.files.length : 0,
    },
    excluded: {
      sections: excludedSections,
      redactedRuntime: true,
    },
  };
}

function buildTargetAvailability(name, { existingProjects = [], deletedProjects = [], directoryExists = false } = {}) {
  const existing = new Set(existingProjects.map((project) => typeof project === 'string' ? project : project?.name).filter(Boolean));
  const deleted = new Set(deletedProjects.map((project) => typeof project === 'string' ? project : project?.name).filter(Boolean));
  const conflicts = [];
  if (existing.has(name)) conflicts.push('existing-project');
  if (deleted.has(name)) conflicts.push('deleted-project');
  if (directoryExists) conflicts.push('existing-directory');
  return {
    name: TARGET_NAME_RE.test(name) ? name : '[invalid]',
    valid: TARGET_NAME_RE.test(name),
    availability: conflicts.length === 0 ? 'available' : 'conflict',
    conflicts,
  };
}

function makeDigest(bundle) {
  try { return sha256Canonical(bundle); } catch { return null; }
}

/**
 * Build a no-write preview. `state` is deliberately supplied by the caller
 * as read-only data so this function cannot reach persistence accidentally.
 * `design` is what project-bundle-design.js found out about its topics.
 */
function previewBundle(bundle, { targetName: requestedTarget, existingProjects, deletedProjects, directoryExists = false, importProjectMd = false, sensitiveMode = 'redact', design = null } = {}) {
  const problem = shapeProblem(bundle);
  if (problem) {
    return {
      ok: false,
      bundleDigest: null,
      errors: [{ code: problem, path: '$' }],
      warnings: [],
      securityWarnings: [],
      target: buildTargetAvailability(String(requestedTarget || ''), { existingProjects, deletedProjects, directoryExists }),
    };
  }
  const validation = validateBundle(bundle);
  const errors = [...validation.errors, ...(design?.errors || [])];
  scanArchiveMetadata(bundle, errors);
  scanPathCollisions(bundle, errors);
  scanPlaces(bundle, errors);
  scanStoredSizes(bundle, errors);
  scanSuspiciousFilenames(bundle, errors);
  scanContentBoundary(bundle, errors);

  const target = targetName(requestedTarget, bundle?.project?.slug);
  if (!target.valid) addIssue(errors, 'TARGET_INVALID', 'targetName', 'target name must be a lowercase project slug');

  const securityWarnings = dedupeFindings([...collectSensitiveFindings(bundle), ...(design?.findings || [])]).map(({ code, path }) => ({
    code,
    path,
    guidance: 'Remove or redact sensitive content before importing this bundle.',
  }));
  const availability = buildTargetAvailability(target.name, {
    existingProjects,
    deletedProjects,
    directoryExists,
  });
  if (errors.length > 0) {
    return {
      ok: false,
      bundleDigest: makeDigest(bundle),
      errors: errors.map(safeIssue),
      warnings: (validation.warnings || []).map(safeIssue),
      securityWarnings,
      target: availability,
    };
  }

  const normalized = validation.bundle;
  const manifest = normalized.manifest;
  const canImport = availability.valid && availability.conflicts.length === 0;
  const projectMdPresent = (normalized.files || []).some(file => portableContentPath(file.path, 'files') === PROJECT_MD);
  const importOptions = {
    importProjectMd: importProjectMd === true,
    projectMdTarget: importedProjectMdPath(normalized),
  };
  const fileList = buildFileListPreview(normalized, importOptions);
  return {
    ok: true,
    preview: {
      bundleDigest: makeDigest(normalized),
      source: buildSourcePreview(manifest),
      format: {
        identity: manifest.identity,
        version: manifest.formatVersion,
        importerVersion: IMPORTER_VERSION,
        compatibility: buildCompatibilityPreview(manifest.compatibility),
        status: 'compatible',
      },
      counts: buildCountsPreview(manifest.counts),
      options: buildOptionsPreview(manifest.options),
      redactions: buildRedactionsPreview(manifest.redactions),
      ...contentSummary(normalized),
      // This version has design topics, so nothing is left behind here.
      manifestWarnings: (manifest.warnings || []).filter((warning) => warning.code !== NEEDS_TOPIC_SUPPORT).map(safeManifestWarning),
      securityWarnings,
      sensitiveContent: securityWarnings.length > 0 ? { count: securityWarnings.length, modes: ['redact', 'allow'] } : null,
      target: availability,
      // Topics, images, everything that is missing by name, and references that
      // lead nowhere. As imported with the chosen mode, without a choice the recommended one.
      design: design ? design.summaryFor(sensitiveMode === 'allow' ? 'allow' : 'redact') : null,
      // Every content path the importer would write, with agent-context
      // flags. PROJECT.md is injected into agent bootstraps, so it is only
      // published at the root with the explicit importProjectMd opt-in.
      fileList,
      agentContext: {
        projectMdPresent,
        importProjectMd: importOptions.importProjectMd,
        projectMdImportAs: projectMdPresent
          ? (importOptions.importProjectMd ? PROJECT_MD : importOptions.projectMdTarget)
          : null,
        optInParameter: 'importProjectMd',
        instructionLikeFiles: fileList.filter(file => file.instructionLike).length,
      },
      canImport,
    },
  };
}

module.exports = {
  IMPORT_CONTENT_ROOTS,
  IMPORT_FORBIDDEN_FILES,
  IMPORT_ROOT_FILES,
  MAX_BUNDLE_DEPTH,
  PROJECT_MD,
  classifyContentPath,
  shapeProblem,
  importDestinationPath,
  importedProjectMdPath,
  portableContentPath,
  ARCHIVE_METADATA_KEYS,
  RAW_BODY_LIMIT,
  REDACTED_VALUE,
  SAFE_REDACTION_MARKER,
  SUPPORTED_MEDIA_TYPES,
  TARGET_NAME_RE,
  buildTargetAvailability,
  collectSensitiveFindings,
  isSupportedMediaType,
  mediaType,
  parseJsonBody,
  previewBundle,
  safeIssue,
  safeLocationPath,
  safeFindingPath,
  sanitizeIssuePath,
  strictDecodeUtf8,
};
