import assert from 'node:assert/strict';

import {
  fileExists,
  flattenFiles,
  getDefaultFileSelectionAction,
  getFileReconciliationAction,
  pickDefaultFile,
  withFiles,
} from './src/utils/fileRuntime.mjs';
import { createFileTargetRuntime } from './src/utils/fileTargetRuntime.mjs';

const tree = [
  { type: 'file', name: 'PROJECT.md', path: 'PROJECT.md', version: '1:10', size: 10 },
  {
    type: 'directory',
    name: 'context',
    path: 'context',
    children: [
      { type: 'file', name: 'notes.md', path: 'context/notes.md', version: '2:20', size: 20 },
    ],
  },
];

assert.equal(fileExists(tree, 'context/notes.md'), true, 'nested file is found');
assert.equal(fileExists(tree, 'context/missing.md'), false, 'missing file is not found');

assert.equal(
  pickDefaultFile(tree, 'context/notes.md'),
  'context/notes.md',
  'preferred existing file wins'
);
assert.equal(
  pickDefaultFile(tree, 'context/missing.md'),
  'PROJECT.md',
  'PROJECT.md is the fallback default'
);

assert.deepEqual(
  getFileReconciliationAction({
    entries: tree,
    currentPath: 'context/notes.md',
    loadedFile: { path: 'context/notes.md', version: '1:20' },
    dirty: false,
  }),
  { type: 'reload', path: 'context/notes.md' },
  'clean selected file reloads when tree version changes'
);

assert.deepEqual(
  getFileReconciliationAction({
    entries: tree,
    currentPath: 'context/notes.md',
    loadedFile: { path: 'context/notes.md', version: '1:20' },
    dirty: true,
  }),
  { type: 'conflict', conflict: { path: 'context/notes.md', version: '2:20' } },
  'dirty selected file raises a conflict when tree version changes'
);

assert.deepEqual(
  getFileReconciliationAction({
    entries: tree,
    currentPath: 'context/notes.md',
    loadedFile: { path: 'context/notes.md', version: '1:20' },
    dirty: true,
    ignoredConflict: { path: 'context/notes.md', version: '2:20' },
  }),
  { type: 'none' },
  'ignored dirty conflict is not re-raised for the same version'
);

assert.deepEqual(
  getFileReconciliationAction({
    entries: tree,
    currentPath: 'context/missing.md',
    loadedFile: { path: 'context/missing.md', version: '1:20' },
    dirty: false,
  }),
  { type: 'missing', path: 'context/missing.md' },
  'clean deleted selected file can be cleared and replaced by fallback'
);

assert.deepEqual(
  getFileReconciliationAction({
    entries: tree,
    currentPath: 'context/missing.md',
    loadedFile: { path: 'context/missing.md', version: '1:20' },
    dirty: true,
  }),
  { type: 'conflict', conflict: { path: 'context/missing.md', deleted: true } },
  'dirty deleted selected file keeps local edits behind a conflict'
);

assert.deepEqual(
  getFileReconciliationAction({
    entries: tree,
    currentPath: 'context/missing.md',
    loadedFile: { path: 'context/missing.md', version: '1:20' },
    dirty: true,
    ignoredConflict: { path: 'context/missing.md', deleted: true },
  }),
  { type: 'none' },
  'ignored deleted-file conflict is not re-raised while the user keeps editing'
);

assert.deepEqual(
  getDefaultFileSelectionAction({
    entries: tree,
    selectedPath: 'context/missing.md',
    preferredPath: 'context/missing.md',
    dirty: true,
    conflict: { path: 'context/missing.md', deleted: true },
  }),
  { type: 'none' },
  'dirty deleted-file conflict blocks automatic fallback selection'
);

assert.deepEqual(
  getDefaultFileSelectionAction({
    entries: tree,
    selectedPath: 'context/missing.md',
    preferredPath: 'context/missing.md',
    dirty: false,
  }),
  { type: 'select', path: 'PROJECT.md' },
  'clean missing selected file falls back to PROJECT.md without preserving task context'
);

assert.deepEqual(
  getDefaultFileSelectionAction({
    entries: tree,
    selectedPath: 'context/missing.md',
    preferredPath: 'context/notes.md',
    dirty: false,
    pendingSpecFile: 'context/spec.md',
  }),
  { type: 'none' },
  'pending spec open blocks automatic fallback selection'
);

// T-445: a late read/write continuation from the former project or visibility
// target must be aborted and fail its generation check before it can publish.
const targetRuntime = createFileTargetRuntime();
targetRuntime.setTarget('old-project\u0000visible');
const staleRead = targetRuntime.begin('old-project\u0000visible');
let stalePublished = false;
const lateRead = new Promise((resolve) => setTimeout(() => {
  if (targetRuntime.isCurrent(staleRead)) stalePublished = true;
  resolve();
}, 0));
targetRuntime.setTarget('new-project\u0000hidden');
await lateRead;
assert.equal(staleRead.controller.signal.aborted, true, 'target switch aborts the stale Files read');
assert.equal(stalePublished, false, 'late Files read cannot publish after project/includeHidden switch');

const currentWrite = targetRuntime.begin('new-project\u0000hidden');
let writePublished = false;
const lateWrite = new Promise((resolve) => setTimeout(() => {
  if (targetRuntime.isCurrent(currentWrite)) writePublished = true;
  resolve();
}, 0));
targetRuntime.setTarget('new-project\u0000visible');
await lateWrite;
assert.equal(currentWrite.controller.signal.aborted, true, 'visibility switch aborts the stale Files write');
assert.equal(writePublished, false, 'late Files write cannot publish after includeHidden switch');

// T-553: files with a text that is not saved are in the tree also if it does not list them.
{
  const listed = [{ type: 'directory', path: 'context', name: 'context', children: [{ type: 'file', path: 'context/a.md', name: 'a.md' }] }]
  assert.equal(withFiles(listed, ['context/a.md']), listed)
  const more = withFiles(listed, ['context/b.md', 'context/old/c.md', 'specs/d.md'])
  assert.deepEqual(flattenFiles(more).map(({ path, name }) => [path, name]), [
    ['context/a.md', 'a.md'], ['context/b.md', 'b.md'], ['context/old/c.md', 'old/c.md'], ['specs/d.md', 'd.md'],
  ])
  assert.equal(listed[0].children.length, 1, 'the tree that was given is left alone')
}

// T-553: the texts themselves, with a storage, with a full one and without any.
{
  const inStorage = new Map()
  let full = false
  const storage = {
    get length() { return inStorage.size },
    key: i => [...inStorage.keys()][i],
    getItem: key => inStorage.get(key) ?? null,
    setItem: (key, value) => { if (full) throw new Error('QuotaExceededError'); inStorage.set(key, value) },
    removeItem: key => { inStorage.delete(key) },
  }
  let leave
  const before = { window: globalThis.window, storage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage') }
  globalThis.window = { addEventListener: (type, listener) => { if (type === 'beforeunload') leave = listener } }
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: () => { if (!storage.there) throw new Error('SecurityError'); return storage } })
  const { fileText, fileTextSaved, fileTextsVersion, filesWithText, keepFileText } = await import('./src/state/fileTexts.mjs')
  const asks = () => { let asked = false; leave({ preventDefault: () => { asked = true } }); return asked }
  const own = text => ({ text, base: { path: 'context/a.md', content: 'A', version: '1' } })
  for (const there of [true, false]) {
    storage.there = there
    for (const isFull of [false, true]) {
      full = isFull
      assert.equal(asks(), false)
      keepFileText('one', 'context/a.md', own('mine'))
      keepFileText('one-more', 'context/a.md', own('yours'))
      assert.deepEqual([fileText('one', 'context/a.md').text, fileText('one-more', 'context/a.md').text], ['mine', 'yours'])
      assert.deepEqual([filesWithText('one'), fileText('one', 'context/b.md')], [['context/a.md'], null])
      const version = fileTextsVersion()
      keepFileText('one', 'context/a.md', own('mine, longer'))
      assert.equal(fileTextsVersion(), version, 'the same files have a text')
      assert.equal(asks(), true)
      fileTextSaved('one', 'context/a.md', 'mine')
      assert.equal(fileText('one', 'context/a.md').text, 'mine, longer', 'what was typed since then stays')
      fileTextSaved('one', 'context/a.md', 'mine, longer')
      keepFileText('one-more', 'context/a.md', null)
      assert.deepEqual([filesWithText('one'), filesWithText('one-more'), inStorage.size, asks()], [[], [], 0, false])
    }
  }
  globalThis.window = before.window
  if (before.storage) Object.defineProperty(globalThis, 'sessionStorage', before.storage)
  else delete globalThis.sessionStorage
}

console.log('✅ file runtime tests passed');
