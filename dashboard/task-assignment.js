'use strict';

/**
 * The assignment an agent receives for a task: title, description and spec,
 * plus the same three of the parent task when it is a subtask (T-542-1), and
 * the design topic the task refers to (T-543-5), which design-assignment.js
 * reads and puts in place of the pointer given here.
 *
 * Claim, workflows/start and the handoff package all deliver this one shape, so
 * what an agent knows does not depend on the route it came in by. The only
 * shortening is a long spec; it says so in place and names a URL that returns
 * the whole file. Of a spec that is an HTML file only name and size are given
 * (T-543-24). A spec that may be another task's says that in place, too.
 */

const { defuseMarker, delimitBlock } = require('./delimited-block.js');
const { isEditorVisible } = require('./file-visibility.js');
const { topicPointer } = require('./design-assignment.js');
const { SPEC_FILE_MAX_BYTES } = require('./spec-links.js');

const SPEC_MAX_CHARS = 10000;

// The file read route answers for this URL; specs outside its default
// visibility need includeHidden.
function specUrl(apiBase, project, specFile) {
  const filePath = specFile.split('/').map(encodeURIComponent).join('/');
  const url = `${apiBase}/api/projects/${encodeURIComponent(project)}/files/${filePath}`;
  return isEditorVisible(specFile) ? url : `${url}?includeHidden=true`;
}

// Never end on a lone high surrogate.
function cutAt(text, maxChars) {
  const cut = text.slice(0, maxChars);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

// A fence may open behind list markers; only indentation precedes the closing one.
const FENCE_OPEN = /^( {0,3}(?:(?:[-+*]|\d{1,9}[.)]) {1,4})*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^([ \t]*)(`{3,}|~{3,})\s*$/;
const indentWidth = line => /^[ \t]*/.exec(line)[0].replace(/\t/g, '    ').length;

// A cut inside a fenced code block would swallow the truncation note and all
// that follows it, so an open fence is closed with its own indent and marker.
function closeOpenFence(text) {
  let open = null;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (open) {
      // A list item ends at the first text left of its content, and the block
      // inside it ends with it.
      if (line.trim() && indentWidth(line) < open.column) open = null;
      else {
        const close = FENCE_CLOSE.exec(line);
        if (close && indentWidth(line) <= open.column + 3
          && close[2][0] === open.fence[0] && close[2].length >= open.fence.length) open = null;
        continue;
      }
    }
    const match = FENCE_OPEN.exec(line);
    if (!match) continue;
    const [, prefix, fence, rest] = match;
    // Backticks after a backtick fence make it inline code, not a block.
    if (fence[0] === '`' && rest.includes('`')) continue;
    // Behind a list marker the block belongs to the item and starts at its column.
    const column = prefix.trim() ? prefix.length : 0;
    open = { fence, column, indent: column ? ' '.repeat(column) : prefix };
  }
  return open ? `${text}\n${open.indent}${open.fence}` : text;
}

const delimitParentBlock = (parentId, lines) => delimitBlock('PARENT_TASK', parentId, lines);

// Stands where the text of a spec too large to read would be (T-511).
function oversizedSpecNote(file, bytes) {
  const limit = SPEC_FILE_MAX_BYTES / 1024 / 1024;
  return `[FlowBoard: this spec is not included. The file is ${(bytes / 1024 / 1024).toFixed(1)} MB, above the ${limit} MB that FlowBoard reads. Read ${file} in the project directory, or split it.]`;
}

// The same for one that is an HTML file (T-543-24, ADR-0052).
function htmlSpecNote(file, bytes) {
  const size = bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `[FlowBoard: this spec is an HTML file of ${size} and is not included. Search ${file} in the project directory for single places if you need them, and do not read all of it.]`;
}

const leftOutSpecNote = (file, { bytes, html }) => (html ? htmlSpecNote : oversizedSpecNote)(file, bytes);

// Stands above a spec whose link is in doubt because the id was shared (T-545).
function doubtfulSpecNote(taskId) {
  return `[FlowBoard: this spec may belong to another task, because ${taskId} shares or shared its id with one. Check that it fits this task's title and description before you follow or change it.]`;
}

function describeSpec(task, { project, readSpec, apiBase, maxSpecChars }) {
  const file = task.specFile;
  if (!file) return null;
  const content = readSpec(project, file);
  if (content === null) return { file, content: null, truncated: false, missing: true };
  // Of a file that is not handed out the reader answers with its size alone.
  if (typeof content !== 'string') return { file, content: leftOutSpecNote(file, content), truncated: false, size: content.bytes, ...(content.html ? { html: true } : { tooLarge: true }) };
  if (!(maxSpecChars > 0) || content.length <= maxSpecChars) return { file, content, truncated: false };
  const head = cutAt(content, maxSpecChars);
  const fullTextUrl = specUrl(apiBase, project, file);
  return {
    file,
    content: `${closeOpenFence(head)}\n\n[FlowBoard: spec truncated after ${head.length} of ${content.length} characters. Full text: GET ${fullTextUrl} (JSON field "content")]`,
    truncated: true,
    totalChars: content.length,
    fullTextUrl,
  };
}

function describeTask(task, options) {
  let spec = describeSpec(task, options);
  if (spec && options.specInDoubt?.(task.id)) {
    const content = spec.content === null ? null : `${doubtfulSpecNote(task.id)}\n\n${spec.content}`;
    spec = { ...spec, content, mayBelongToAnotherTask: true };
  }
  return {
    id: task.id,
    title: task.title,
    description: task.description || '',
    spec,
  };
}

/**
 * @param {object} input
 * @param {string} input.project
 * @param {object} input.task              public task projection
 * @param {object|null} [input.parent]     the parent task of a subtask
 * @param {(project: string, specFile: string) => string|null} input.readSpec
 * @param {string} input.apiBase           base of the full-text URL
 * @param {number} [input.maxSpecChars]    per spec; 0 = never truncate
 * @param {(taskId: string) => boolean} [input.specInDoubt]
 */
function buildAssignment({ project, task, parent = null, readSpec, apiBase, maxSpecChars = SPEC_MAX_CHARS, specInDoubt }) {
  const options = { project, readSpec, apiBase, maxSpecChars, specInDoubt };
  return {
    ...describeTask(task, options),
    design: task.design ? topicPointer(task.design, { project, apiBase }) : null,
    parent: parent ? describeTask(parent, options) : null,
  };
}

module.exports = { SPEC_MAX_CHARS, buildAssignment, closeOpenFence, cutAt, defuseMarker, delimitBlock, delimitParentBlock, doubtfulSpecNote, leftOutSpecNote };
