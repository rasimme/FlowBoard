import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, lazy, Suspense, useSyncExternalStore } from 'react';
import { useAppState } from '../context/AppStateContext.jsx';
import { useDashboard } from '../context/DashboardContext.jsx';
import { useNavigation } from '../context/NavigationContext.jsx';
import { Button, Input, Modal } from '../components/index.js';
import { useHaptic } from '../hooks/useHaptic.js';
import { useCustomScroll } from '../hooks/useCustomScroll.js';
import { FolderOpen, Folder, FileText, FileJson, FileCode, File, Image as ImageIcon, Pencil, Save, X, Trash2, Upload, Download, FilePlus } from 'lucide-react';
import { apiFetch } from '../utils/apiFetch.js';
import { copyText } from '../utils/clipboard.js';
import { isAuthHalted, subscribeAuthState } from '../state/authState.mjs';
import { fileText, fileTextSaved, fileTextsVersion, filesWithText, keepFileText, onFileTexts } from '../state/fileTexts.mjs';
import {
  fileExists,
  getDefaultFileSelectionAction,
  getFileReconciliationAction,
  getFileVersion,
  withFiles,
} from '../utils/fileRuntime.mjs';
import { createFileTargetRuntime } from '../utils/fileTargetRuntime.mjs';
import NoProject from '../components/NoProject.jsx';
import { notKnown, ownTextIn, saveWording, topicOfFile } from '../utils/topicWording.mjs';
import { hasTopics, imagesOfTopics, imageVersion, isImageName, linkedImage, withImageTotals, withTopicImages } from '../utils/designImages.mjs';

const MarkdownEditor = lazy(() => import('../components/MarkdownEditor.jsx'));
const MarkdownPreview = lazy(() => import('../components/MarkdownPreview.jsx'));
const DesignImagePreview = lazy(() => import('../components/DesignImagePreview.jsx'));
const NO_IMAGES = new Map();

function isEditablePath(filePath) {
  if (!filePath) return false;
  return /^(?:context|design|specs)\//.test(filePath);
}

const CATEGORY_LABELS = { always: 'always loaded', lazy: 'lazy loaded', optional: 'context' };
const labelOf = (filePath, category) => {
  if (topicOfFile(filePath)) return 'design topic';
  return filePath.startsWith('design/') ? 'design' : CATEGORY_LABELS[category];
};
const LAST_OPENED_STORAGE_KEY = 'flowboard.files.lastOpenedByProject';
const FILE_POLL_INTERVAL_MS = 15000;

function retryAfterMs(response) {
  const raw = response.headers?.get?.('Retry-After');
  const seconds = raw && /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : 60;
  return Math.max(1000, seconds * 1000);
}

function fileTreeTargetKey(project, includeHidden) {
  return `${project}\u0000${includeHidden ? 'hidden' : 'visible'}`;
}

function formatSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function getFileIcon(name) {
  const ext = name.split('.').pop();
  if (/^(png|jpe?g|webp)$/i.test(ext)) return <ImageIcon size={14} />;
  if (ext === 'json') return <FileJson size={14} />;
  if (ext === 'md') return <FileText size={14} />;
  if (['js', 'jsx', 'ts', 'tsx', 'css', 'html'].includes(ext)) return <FileCode size={14} />;
  return <File size={14} />;
}

function expandParentsOf(path, dirs) {
  const parts = path.split('/');
  const next = new Set(dirs);
  for (let i = 1; i < parts.length; i++) {
    next.add(parts.slice(0, i).join('/'));
  }
  return next;
}

function readLastOpenedFiles() {
  try {
    return JSON.parse(sessionStorage.getItem(LAST_OPENED_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function writeLastOpenedFile(project, filePath) {
  try {
    sessionStorage.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify({
      ...readLastOpenedFiles(),
      [project]: filePath,
    }));
  } catch {
    // Session persistence is a convenience only; runtime state still works.
  }
}

// T-543-21: where an uploaded file goes. Its name says whether it is a design topic.
const uploadFolder = filename => (topicOfFile(`design/${filename}`) ? 'design' : 'context');

function filenameFromTitle(title) {
  const base = String(title || '')
    .trim()
    .replace(/\u00df/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'untitled'}.md`;
}

// --- Tree node (uses legacy CSS classes) ---
function TreeNode({ entry, depth, expandedDirs, onToggleDir, selectedFile, onSelectFile, unsaved }) {
  const indent = 14 + depth * 16;

  if (entry.type === 'directory') {
    const expanded = expandedDirs.has(entry.path);
    return (
      <>
        <div
          className="tree-item directory"
          style={{ paddingLeft: `${indent}px` }}
          onClick={() => onToggleDir(entry.path)}
        >
          <span className="tree-icon">
            {expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
          </span>
          <span className="tree-name">{entry.name}</span>
          <span className="tree-meta">{entry.children?.length}</span>
        </div>
        {expanded && entry.children?.map(child => (
          <TreeNode
            key={child.path}
            entry={child}
            depth={depth + 1}
            expandedDirs={expandedDirs}
            onToggleDir={onToggleDir}
            selectedFile={selectedFile}
            onSelectFile={onSelectFile}
            unsaved={unsaved}
          />
        ))}
      </>
    );
  }

  const isSelected = selectedFile === entry.path;
  return (
    <div
      className={`tree-item${isSelected ? ' selected' : ''}${entry.hidden ? ' is-hidden' : ''}`}
      style={{ paddingLeft: `${indent}px` }}
      title={entry.hidden ? 'Operational file — hidden by default' : undefined}
      onClick={() => onSelectFile(entry.path)}
    >
      {entry.category && <span className={`tree-badge ${entry.category}`} />}
      <span className="tree-icon">{getFileIcon(entry.name)}</span>
      <span className="tree-name">{entry.name}</span>
      {unsaved.includes(entry.path) && <span className="unsaved-dot" role="img" aria-label="Not saved" title="Your text in this file is not saved" />}
      <span className="tree-meta">{formatSize(entry.size)}</span>
    </div>
  );
}

// --- File preview (uses legacy CSS classes) ---
function FilePreview({
  fileData,
  filePath,
  projectName,
  onDeleted,
  onSaved,
  onSaveFile,
  onDeleteFile,
  isCurrentFileTarget,
  previewScrollRef,
  fromTaskId,
  fromBackTab,
  onBackToTask,
  onBackToOverview,
  onBackToDesign,
  onBackToList,
  conflict,
  onReloadFromDisk,
  onKeepLocalChanges,
  onConflict,
  onCancelled,
  onDirtyChange,
  images,
  onOpenFile,
}) {
  const haptic = useHaptic();
  // T-543-10: the text in the editor and the file it was made from, always set
  // together. `fileData` can be a newer file by the time somebody types.
  // `wording`: it only corrects the language of a design topic (T-543-16).
  // `unknown`: what to say while nobody knows whether it was saved, `sent`: the texts
  // that is about. Found in the file, one of them is as good as `base` (T-543-20).
  // T-553: a changed text is kept for its file until it is saved or given up. This editor
  // belongs to one file of one project (its `key`), and is there anew each time that is opened.
  const [draft, showDraft] = useState(() => { // { text, base, wording, unknown, sent }
    const kept = fileText(projectName, filePath);
    return kept && kept.text !== fileData?.content ? kept : null;
  });
  const editing = draft !== null;
  const draftRef = useRef(draft); // what counts at once, before the next render
  const goneRef = useRef(false);
  const setDraft = (change) => {
    if (goneRef.current) return; // another editor can have this file by now
    const next = typeof change === 'function' ? change(draftRef.current) : change;
    if (next === draftRef.current) return;
    draftRef.current = next;
    keepFileText(projectName, filePath, next && next.text !== next.base.content ? next : null);
    showDraft(next);
  };
  const [saving, setSaving] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showDiscardModal, setShowDiscardModal] = useState(false);

  const fileVersion = getFileVersion(fileData);
  useEffect(() => {
    goneRef.current = false;
    if (!draftRef.current) keepFileText(projectName, filePath, null); // it is what the file says by now
    else if (fileData && getFileVersion(draftRef.current.base) !== fileVersion) onConflict?.({ path: filePath, version: fileVersion });
    return () => { goneRef.current = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A project/visibility switch invalidates an in-flight save. Clear the
  // child-local busy flag for the new target without allowing the old
  // continuation to mutate the new preview.
  useEffect(() => {
    setSaving(false);
  }, [isCurrentFileTarget]);

  // A newer file takes the place of a text nobody has touched, or of the same one, and of no other.
  useEffect(() => {
    if (conflict || !fileData) return;
    setDraft(before => (before && before.base !== fileData && (before.text === before.base.content || before.text === fileData.content)
      ? { text: fileData.content, base: fileData } : before));
  }, [conflict, fileData, fileVersion]);

  const dirty = editing && draft.text !== draft.base.content;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!editing) return;
    const handler = (e) => {
      if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Escape' && !e.defaultPrevented) {
        // One in the search or in a dialog is not about the text behind it (T-553).
        const from = e.composedPath()[0];
        if (from.closest && from !== document.body && !from.closest('.file-preview')) return;
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  const handleEdit = () => {
    haptic.light();
    setDraft({ text: fileData.content, base: fileData });
  };

  const discardDraft = () => {
    onDirtyChange?.(false);
    setDraft(null);
  };

  const cancelEditing = () => {
    setShowDiscardModal(false);
    discardDraft();
    onCancelled?.();
  };

  const handleCancel = () => {
    if (saving || !draftRef.current) return;
    // Once this key press is over, or the dialog would take the same Escape for its own.
    if (draftRef.current.text !== draftRef.current.base.content) setTimeout(() => setShowDiscardModal(true), 0);
    else cancelEditing();
  };

  const handleReloadFromDisk = () => {
    discardDraft();
    onReloadFromDisk?.();
  };

  // T-543-10: a text is saved only over the version it was made from. If the
  // file is another one by now, nothing is written, the text stays in the editor
  // and the banner says what can be done. `over` is the version to replace then.
  // Without a text in the editor there is nothing to save, whoever asks.
  const handleSave = async ({ over } = {}) => {
    if (saving || !draftRef.current) return;
    const operationTarget = { project: projectName, path: filePath };
    if (isCurrentFileTarget && !isCurrentFileTarget(operationTarget)) return;
    setSaving(true);
    // Whoever leaves before the answer finds the text again, and that it was sent (T-553).
    const sentBefore = draft.sent;
    setDraft(before => before && { ...before, unknown: null, sent: [...(before.sent || []), draft.text] });
    const notSent = () => setDraft(before => before && { ...before, sent: sentBefore });
    try {
      // To replace the text of somebody else is more than wording.
      const wordingOf = draft.wording && over === undefined ? draft.base.content : undefined;
      const saved = await onSaveFile?.(operationTarget, draft.text, over === undefined ? draft.base.version : over, { wordingOf, sent: over === undefined ? sentBefore : undefined });
      if (!saved || (isCurrentFileTarget && !isCurrentFileTarget(operationTarget))) return;
      if (saved.refused) {
        haptic.error();
        setDraft(before => before && { ...before, wording: false, sent: sentBefore });
        onConflict?.(saved.refused);
        return;
      }
      haptic.medium();
      if (window.showToast) window.showToast('File saved', 'success');
      const file = { ...fileData, ...saved, content: draft.text, category: fileData.category };
      onSaved?.(file);
      // A key pressed just before the editor was locked is not in the file yet.
      setDraft(before => (before && before.text !== draft.text ? { text: before.text, base: file } : null));
    } catch (err) {
      if (isCurrentFileTarget && !isCurrentFileTarget(operationTarget)) return;
      console.warn('[file-save]', err);
      haptic.error();
      // It has to be read, so it stays, also if the next attempt fails, until FlowBoard
      // has said what became of the text.
      const unknown = err.unknown ? err.message : !err.certain && draft.unknown;
      if (unknown) setDraft(before => before && { ...before, unknown });
      else {
        if (err.certain) notSent();
        if (window.showToast) window.showToast(err.message || 'Save failed', 'error');
      }
    } finally {
      if (!isCurrentFileTarget || isCurrentFileTarget(operationTarget)) setSaving(false);
    }
  };

  const handleCopyText = async () => {
    if (!draftRef.current) return;
    const copied = await copyText(draft.text);
    window.showToast?.(copied ? 'Your text is copied' : 'Not copied: the browser refused. Select the text to copy it.', copied ? 'success' : 'warn');
  };

  const handleDelete = async () => {
    const operationTarget = { project: projectName, path: filePath };
    if (isCurrentFileTarget && !isCurrentFileTarget(operationTarget)) return;
    try {
      const deleted = await onDeleteFile?.(operationTarget);
      if (!deleted || (isCurrentFileTarget && !isCurrentFileTarget(operationTarget))) return;
      haptic.medium();
      if (window.showToast) window.showToast('File deleted', 'success');
      setShowDeleteModal(false);
      onDeleted?.();
    } catch (err) {
      if (isCurrentFileTarget && !isCurrentFileTarget(operationTarget)) return;
      console.warn('[file-delete]', err);
      haptic.error();
      if (window.showToast) window.showToast('Delete failed', 'error');
      setShowDeleteModal(false);
    }
  };

  // Guard on filePath too: when the selection is cleared (e.g. mobile "← Files")
  // fileData may briefly linger a render before it's reset — without this the
  // filePath.split() below would throw (T-367-3).
  if (!fileData || !filePath) {
    return <div className="file-preview-empty">Select a file to preview</div>;
  }

  const ext = filePath.split('.').pop();
  // An image of a topic is shown, not edited: a new state gets a new file name.
  const { image } = fileData;
  const editable = isEditablePath(filePath) && !image;
  const unsaved = dirty;
  const fileName = filePath.split('/').pop();

  return (
    <>
      <div className="file-preview-header">
        {/* T-367-3 / T-368-4: mobile master-detail back button. Hidden on wide
            screens (CSS) AND suppressed when opened from a task — then the
            single "← Back to Task" is the one obvious back action, instead of
            two competing left-arrow buttons. */}
        {!fromTaskId && !fromBackTab && (
          <button className="file-back-to-list" onClick={onBackToList} aria-label="Back to file list">← Files</button>
        )}
        {fromTaskId && (
          <button className="file-back-btn" onClick={onBackToTask}>← Back to Task</button>
        )}
        {!fromTaskId && fromBackTab === 'overview' && (
          <button className="file-back-btn" onClick={onBackToOverview}>← Back to Overview</button>
        )}
        {!fromTaskId && fromBackTab === 'ideas' && (
          <button className="file-back-btn" onClick={onBackToDesign}>← Back to Design</button>
        )}
        <div className="file-preview-info">
          <span className="file-preview-name">
            {filePath}
            {unsaved && <span className="unsaved-dot" />}
          </span>
          <span className="file-preview-size">{formatSize(fileData.size)}</span>
          {fileData.category && (
            <span className={`file-preview-badge ${fileData.category}`}>
              {labelOf(filePath, fileData.category)}
            </span>
          )}
        </div>
        <div className="file-preview-actions">
          {editable && !editing && (
            <button className="btn btn-ghost btn-sm" onClick={handleEdit} title="Edit">
              <Pencil size={14} />
            </button>
          )}
          {editing && (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => handleSave()} disabled={saving} title="Save (Ctrl+S)" style={{ color: 'var(--accent)' }}>
                <Save size={14} />
              </button>
              <button className="btn btn-ghost btn-sm" onClick={handleCancel} disabled={saving} title="Cancel (Esc)">
                <X size={14} />
              </button>
            </>
          )}
          {!editing && !image && (
            <button className="btn btn-ghost btn-sm" onClick={() => {
              const blob = new Blob([fileData.content], { type: 'text/markdown' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = fileName;
              a.click();
              URL.revokeObjectURL(url);
            }} title="Download">
              <Download size={14} />
            </button>
          )}
          {editable && !editing && (
            <button className="delete-btn" onClick={() => { haptic.light(); setShowDeleteModal(true); }} title="Delete" style={{ opacity: 0.6 }}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>
      {editing && draft.unknown && <div className="file-conflict-banner" role="alert"><span>{draft.unknown}</span></div>}
      {conflict && editing && !draft.unknown && (
        <div className="file-conflict-banner" role="alert">
          <span>
            {conflict.refused && <strong>Not saved. </strong>}
            {conflict.deleted ? 'This file was deleted' : 'This file was changed'} while you were editing. Your text is still here.
          </span>
          <button className="btn btn-sm" onClick={handleCopyText}>Copy my text</button>
          <button className="btn btn-sm" onClick={handleReloadFromDisk}>{conflict.deleted ? 'Discard my text' : 'Discard my text, load the file'}</button>
          {conflict.refused
            ? <button className="btn btn-sm" disabled={saving} onClick={() => handleSave({ over: conflict.version })}>{conflict.deleted ? 'Save as a new file' : 'Overwrite with my text'}</button>
            : <button className="btn btn-sm" onClick={onKeepLocalChanges}>Keep editing</button>}
        </div>
      )}
      {editing && topicOfFile(filePath) && (
        <label className="file-wording">
          <input type="checkbox" checked={Boolean(draft.wording)} disabled={saving} onChange={event => setDraft(before => before && { ...before, wording: event.target.checked })} />
          <span><strong>Only wording</strong> The meaning stays, so this is no new version, and no task or check is told of a change.</span>
        </label>
      )}
      <div className={`file-preview-body${editing ? '' : ''}`} ref={editing ? undefined : previewScrollRef}>
        {image ? (
          <Suspense fallback={<div className="file-preview-loading">Loading image...</div>}>
            <DesignImagePreview projectName={projectName} image={image} name={fileName} />
          </Suspense>
        ) : editing ? (
          <Suspense fallback={<div className="file-preview-loading">Loading editor...</div>}>
            <MarkdownEditor
              // One editor for one base: a text typed into the older file, or
              // held back by the editor while typing, never gets the newer one.
              key={getFileVersion(draft.base)}
              value={draft.text}
              readOnly={saving}
              autoFocus={!document.activeElement?.matches('input, textarea')}
              onChange={text => setDraft(before => before && { ...before, text, base: draft.base })}
              onSave={() => handleSave()}
              onCancel={handleCancel}
            />
          </Suspense>
        ) : ext === 'json' ? (
          <JsonPreview content={fileData.content} />
        ) : ext === 'md' ? (
          <Suspense fallback={<div className="file-preview-loading">Loading preview...</div>}>
            <MarkdownPreview
              content={fileData.content}
              resolveLink={(href) => {
                const target = linkedImage(filePath, href, images);
                return target ? () => onOpenFile(target) : null;
              }}
            />
          </Suspense>
        ) : (
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12px', lineHeight: 1.5 }}>
            {fileData.content}
          </pre>
        )}
      </div>

      {showDiscardModal && editing && (
        <Modal
          open
          onClose={() => setShowDiscardModal(false)}
          title="Discard your changes?"
          actions={<>
            <Modal.Button variant="secondary" onClick={() => setShowDiscardModal(false)}>Keep editing</Modal.Button>
            <Modal.Button variant="danger" onClick={cancelEditing}>Discard</Modal.Button>
          </>}
        >
          <p className="text-sm text-muted">What you changed in {fileName} is not saved.</p>
        </Modal>
      )}

      {showDeleteModal && (
        <Modal
          open
          onClose={() => setShowDeleteModal(false)}
          title={`Delete ${fileName}?`}
          actions={<>
            <Modal.Button variant="secondary" onClick={() => setShowDeleteModal(false)}>Cancel</Modal.Button>
            <Modal.Button variant="danger" onClick={handleDelete}>Delete</Modal.Button>
          </>}
        >
          <p className="text-sm text-muted">This action cannot be undone.</p>
        </Modal>
      )}
    </>
  );
}

// --- JSON syntax highlighting ---
const JSON_TOKEN_RE = /("(?:[^"\\]|\\.)*")\s*(:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}\[\],])/g;

function tokenizeJson(jsonStr) {
  const tokens = [];
  let lastIndex = 0;
  let match;
  JSON_TOKEN_RE.lastIndex = 0;
  while ((match = JSON_TOKEN_RE.exec(jsonStr)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'ws', value: jsonStr.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      if (match[2] !== undefined) {
        tokens.push({ type: 'key', value: match[1] });
        tokens.push({ type: 'ws', value: match[0].slice(match[1].length, -1) });
        tokens.push({ type: 'punctuation', value: ':' });
      } else {
        tokens.push({ type: 'string', value: match[1] });
      }
    } else if (match[3] !== undefined) {
      tokens.push({ type: 'number', value: match[3] });
    } else if (match[4] !== undefined) {
      // CSS uses .json-bool and .json-null (not .json-boolean)
      tokens.push({ type: match[4] === 'null' ? 'null' : 'bool', value: match[4] });
    } else if (match[5] !== undefined) {
      tokens.push({ type: 'punctuation', value: match[5] });
    }
    lastIndex = JSON_TOKEN_RE.lastIndex;
  }
  if (lastIndex < jsonStr.length) {
    tokens.push({ type: 'ws', value: jsonStr.slice(lastIndex) });
  }
  return tokens;
}

function JsonPreview({ content }) {
  const highlighted = useMemo(() => {
    let formatted;
    try {
      formatted = JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return null;
    }
    return tokenizeJson(formatted);
  }, [content]);

  if (!highlighted) {
    return <pre className="json-content">{content}</pre>;
  }

  return (
    <pre className="json-content">
      {highlighted.map((tok, i) =>
        tok.type === 'ws' ? tok.value : (
          <span key={i} className={`json-${tok.type}`}>{tok.value}</span>
        )
      )}
    </pre>
  );
}

// --- Main view ---
export default function FilesView() {
  const { state } = useAppState();
  const { switchTab } = useDashboard();
  const { intent: navIntent, clearPendingNewFile, goToTask } = useNavigation();
  const viewedProject = state?.viewedProject;

  const [fileTree, setFileTree] = useState(null);
  const [expandedDirs, setExpandedDirs] = useState(new Set(['context', 'design']));
  const [selectedFile, setSelectedFile] = useState(null);
  const [fileData, setFileData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState(null);
  // T-375-1: the tree shows Markdown only by default; reveal operational files on demand.
  const [showHidden, setShowHidden] = useState(false);
  const [fileConflict, setFileConflict] = useState(null);
  const uploadInputRef = useRef(null);
  // T-221: when FilesView is opened from a task's "Open spec" action, we
  // remember the originating task ID so the spec preview can render a
  // "← Back to Task" button. Cleared as soon as the user picks a different
  // file from the tree (manual navigation = no implicit "back" target).
  const [fromTaskId, setFromTaskId] = useState(null);
  // T-399: when a file is opened from an overview widget (no task), remember the
  // tab to return to so the preview can show a "← Back to Overview" button.
  const [fromBackTab, setFromBackTab] = useState(null);
  // T-222: file upload state
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  // overview quick action "New File" — consume the navigation intent (T-356)
  useEffect(() => {
    if (navIntent.pendingNewFile) {
      clearPendingNewFile();
      setCreateOpen(true);
    }
  }, [navIntent.pendingNewFile]); // eslint-disable-line react-hooks/exhaustive-deps
  const [newFileTitle, setNewFileTitle] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);
  const abortRef = useRef(null);
  const lastOpenedRef = useRef(readLastOpenedFiles());
  const selectedFileRef = useRef(null);
  const fileDataRef = useRef(null);
  const dirtyRef = useRef(false);
  const ignoredConflictRef = useRef(null);
  const fileTreeRef = useRef(null);
  // T-543-6: the images the topics of one project refer to.
  const [topicImages, setTopicImages] = useState({ project: null, images: NO_IMAGES });
  const topicImagesRef = useRef(topicImages);
  const imagesOf = useCallback((project) => (
    topicImagesRef.current.project === project ? topicImagesRef.current.images : NO_IMAGES
  ), []);
  const fileTreeCacheRef = useRef(new Map());
  const treeRequestRef = useRef(null);
  const treeCooldownsRef = useRef(new Map());
  const treeTargetRef = useRef({ key: null, generation: 0 });
  const fileTargetRuntimeRef = useRef(null);
  if (!fileTargetRuntimeRef.current) fileTargetRuntimeRef.current = createFileTargetRuntime();
  const fileTargetRuntime = fileTargetRuntimeRef.current;
  const authHalted = useSyncExternalStore(subscribeAuthState, isAuthHalted, isAuthHalted);

  const treeScrollRef = useCustomScroll();
  const previewScrollRef = useCustomScroll();

  useEffect(() => { selectedFileRef.current = selectedFile; }, [selectedFile]);
  useEffect(() => { fileDataRef.current = fileData; }, [fileData]);

  const targetKey = viewedProject ? fileTreeTargetKey(viewedProject, showHidden) : null;

  // Invalidate before normal effects run when either the project or visibility
  // target changes. This aborts old tree/read/write operations during the
  // commit, so a late response cannot publish in the small window before the
  // target's fetch effect runs.
  useLayoutEffect(() => {
    const previousTarget = fileTargetRuntime.getTarget();
    const changed = previousTarget.key !== targetKey;
    const target = fileTargetRuntime.setTarget(targetKey);
    treeTargetRef.current = target;
    const staleTree = treeRequestRef.current;
    if (staleTree && !fileTargetRuntime.isCurrent(staleTree)) {
      treeRequestRef.current = null;
    }
    const cached = targetKey ? fileTreeCacheRef.current.get(targetKey) || null : null;
    fileTreeRef.current = cached;
    setFileTree(cached);
    if (changed) {
      if (abortRef.current?.signal.aborted) abortRef.current = null;
      setLoading(false);
      setUploading(false);
      setCreatingFile(false);
    }
  }, [fileTargetRuntime, targetKey]);

  const captureTarget = useCallback((requestedKey) => {
    const current = fileTargetRuntime.getTarget();
    // A callback retained by an older render must never move the runtime back
    // to its former project/visibility target.
    if (current.key !== null && current.key !== requestedKey) return null;
    const target = current.key === requestedKey ? current : fileTargetRuntime.setTarget(requestedKey);
    treeTargetRef.current = target;
    return target;
  }, [fileTargetRuntime]);

  const isCurrentFileTarget = useCallback((operationTarget) => {
    const current = fileTargetRuntime.getTarget();
    return current.key === fileTreeTargetKey(operationTarget?.project, showHidden)
      && current.key === targetKey
      && selectedFileRef.current === operationTarget?.path;
  }, [fileTargetRuntime, showHidden, targetKey]);

  const setLastOpenedFile = useCallback((filePath) => {
    if (!viewedProject) return;
    lastOpenedRef.current = {
      ...lastOpenedRef.current,
      [viewedProject]: filePath,
    };
    writeLastOpenedFile(viewedProject, filePath);
  }, [viewedProject]);

  const clearLastOpenedFile = useCallback((filePath) => {
    if (!viewedProject || lastOpenedRef.current[viewedProject] !== filePath) return;
    lastOpenedRef.current = { ...lastOpenedRef.current };
    delete lastOpenedRef.current[viewedProject];
    try {
      sessionStorage.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify(lastOpenedRef.current));
    } catch {
      // Ignore storage errors; the tree refresh will pick a default.
    }
  }, [viewedProject]);

  // Asked for beside the tree, which does not wait for it. A failed request
  // keeps what is known.
  const fetchTopicImages = useCallback(async (project, entries, isCurrent) => {
    let images = NO_IMAGES;
    try {
      if (hasTopics(entries)) {
        const res = await apiFetch(`/api/projects/${project}/design`);
        if (!res.ok) throw new Error(`topics not listed (${res.status})`);
        images = imagesOfTopics((await res.json()).topics);
      }
    } catch (err) {
      console.warn('[file-images]', err);
      // What is known stays; with nothing known there are no images for now.
      if (topicImagesRef.current.project === project) return;
    }
    if (!isCurrent()) return;
    topicImagesRef.current = { project, images };
    setTopicImages(topicImagesRef.current);
  }, []);

  // Load file tree
  const fetchTree = useCallback(async (opts = {}) => {
    if (!viewedProject) return null;
    const targetKey = fileTreeTargetKey(viewedProject, showHidden);
    const target = captureTarget(targetKey);
    if (!target) return null;
    const generation = target.generation;
    const isCurrent = (request = null) => (!request || fileTargetRuntime.isCurrent(request))
      && fileTargetRuntime.getTarget().key === targetKey
      && fileTargetRuntime.getTarget().generation === generation
      && treeTargetRef.current.key === targetKey
      && treeTargetRef.current.generation === generation
      && (!request || treeRequestRef.current === request);
    if (authHalted) return isCurrent() ? fileTreeRef.current : null;
    const cooldownUntil = treeCooldownsRef.current.get(targetKey) || 0;
    if (cooldownUntil > Date.now()) return isCurrent() ? fileTreeRef.current : null;
    const running = treeRequestRef.current;
    if (running?.key === targetKey && running.generation === generation
      && fileTargetRuntime.isCurrent(running)) return running.promise;
    if (running?.controller.signal.aborted && treeRequestRef.current === running) {
      treeRequestRef.current = null;
    }
    if (!opts.background) setTreeLoading(true);
    const active = fileTargetRuntime.begin(targetKey);
    const request = (async () => {
      try {
        const qs = showHidden ? '?includeHidden=true' : '';
        const res = await apiFetch(`/api/projects/${viewedProject}/files${qs}`, {
          signal: active.controller.signal,
        });
        if (res.status === 429) {
          const cooldown = retryAfterMs(res);
          if (isCurrent(active)) {
            treeCooldownsRef.current.set(targetKey, Date.now() + cooldown);
            setTreeError(`Files refresh paused for ${Math.ceil(cooldown / 1000)}s after a rate limit.`);
          }
          return isCurrent(active) ? fileTreeRef.current : null;
        }
        if (!res.ok) throw new Error('File tree failed');
        const data = await res.json();
        // A response is publishable only for the project + includeHidden
        // target that requested it. The generation check also rejects a late
        // response after a same-key request was invalidated.
        if (!isCurrent(active) || active.controller.signal.aborted) return null;
        fileTreeCacheRef.current.set(targetKey, data);
        fileTreeRef.current = data;
        setFileTree(data);
        setTreeError(null);
        fetchTopicImages(viewedProject, data.tree || [], () => fileTargetRuntime.getTarget().key === targetKey);
        return data;
      } catch (err) {
        if (err.name !== 'AbortError' && isCurrent(active)) {
          console.warn('[file-tree]', err);
          setTreeError('Files refresh failed; showing the last available file tree.');
        }
        return isCurrent(active) ? fileTreeRef.current : null;
      } finally {
        if (!opts.background && isCurrent(active)) setTreeLoading(false);
      }
    })();
    active.promise = request.finally(() => {
      if (treeRequestRef.current === active) treeRequestRef.current = null;
      fileTargetRuntime.finish(active);
    });
    treeRequestRef.current = active;
    return active.promise;
  }, [authHalted, captureTarget, fetchTopicImages, fileTargetRuntime, showHidden, viewedProject]);

  const shownKeyRef = useRef(null); // the target whose file is on screen
  // Right after a change of the project the file of the former one is still here. An editor
  // that took it for a file of this project would compare, and maybe drop, its text (T-553).
  const ofOtherProject = Boolean(fileData && shownKeyRef.current && !shownKeyRef.current.startsWith(`${viewedProject}\u0000`));
  useEffect(() => {
    if (!viewedProject) {
      shownKeyRef.current = null;
      const active = treeRequestRef.current;
      if (active) active.controller.abort(new DOMException('Files project cleared', 'AbortError'));
      treeRequestRef.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
      setFileTree(null);
      fileTreeRef.current = null;
      setTreeError(null);
      treeTargetRef.current = fileTargetRuntime.getTarget();
      treeCooldownsRef.current.clear();
      setSelectedFile(null);
      setFileData(null);
      setFileConflict(null);
      return;
    }
    const before = shownKeyRef.current;
    shownKeyRef.current = targetKey;
    if (before === targetKey) { // signed out, or in again: nothing goes away for that (T-553)
      fetchTree();
      return;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    fetchTree();
    setTreeError(null);
    // Other files in the tree of the same project: the text in the editor stays where it is.
    if (dirtyRef.current && before?.startsWith(`${viewedProject}\u0000`)) return;
    setSelectedFile(null);
    setFileData(null);
    setFileConflict(null);
  }, [viewedProject, fetchTree, targetKey]);

  // Consume pending spec file from _openSpec bridge (T-221).
  // useRef guard prevents double-consumption within the same spec-open
  // cycle (avoids a race where setFromTaskId triggers re-render before
  // the bridge values are gone). Resets when a NEW pending spec arrives
  // (different value than last consumed) so sequential opens work.
  const lastSpecRef = useRef(null);
  const [triggerFromPanel, setTriggerFromPanel] = useState(false);
  useEffect(() => {
    const pending = window.appState?.pendingSpecFile;
    if (!pending || pending === lastSpecRef.current) return;
    lastSpecRef.current = pending;
    const pendingTaskId = window.appState?.pendingSpecTaskId || null;
    const pendingFromPanel = window.appState?.pendingSpecFromPanel || false;
    const pendingBackTab = window.appState?.pendingSpecBackTab || null;
    delete window.appState.pendingSpecFile;
    delete window.appState.pendingSpecTaskId;
    delete window.appState.pendingSpecFromPanel;
    delete window.appState.pendingSpecBackTab;
    // fromTaskId is set whenever a task context opened the spec.
    // triggerFromPanel remembers how onBackToTask should route.
    // fromBackTab (T-399) is set when an overview widget opened the file.
    setFromTaskId(pendingTaskId);
    setTriggerFromPanel(pendingFromPanel);
    setFromBackTab(pendingBackTab);
    selectFile(pending, { keepFromTaskId: true, asked: true });
  });

  // Scroll selected tree item into view
  useEffect(() => {
    if (!selectedFile) return;
    requestAnimationFrame(() => {
      const item = document.querySelector('.tree-item.selected');
      if (item) item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, [selectedFile]);

  // Somebody followed a link to a file: say why another one or none is open. The
  // file itself or the tree can be the first to tell.
  const askedRef = useRef(null);
  const sayMissing = useCallback((filePath) => {
    if (!filePath || askedRef.current !== filePath) return;
    askedRef.current = null;
    window.showToast?.(`${filePath} is not there any more`, 'warn');
  }, []);

  // T-222: handle file upload to context/, of a design topic to design/
  const loadFile = useCallback(async (filePath, opts = {}) => {
    if (!viewedProject || !filePath) return null;
    const targetKey = fileTreeTargetKey(viewedProject, showHidden);
    const target = captureTarget(targetKey);
    if (!target) return null;
    if (abortRef.current) abortRef.current.abort();
    const active = fileTargetRuntime.begin(targetKey);
    const controller = active.controller;
    abortRef.current = controller;
    const isCurrentRead = () => fileTargetRuntime.isCurrent(active)
      && abortRef.current === controller
      && treeTargetRef.current.key === targetKey
      && treeTargetRef.current.generation === target.generation;

    setSelectedFile(filePath);
    if (!opts.background) askedRef.current = opts.asked ? filePath : null;
    if (!opts.background) setLoading(true);
    if (!opts.keepPreview) setFileData(null);
    if (!opts.keepFromTaskId) { setFromTaskId(null); setFromBackTab(null); }

    setExpandedDirs(prev => expandParentsOf(filePath, prev));
    setLastOpenedFile(filePath);

    // T-553: a text that is not saved is shown also if its file is gone or cannot be read.
    const showOwnText = () => {
      const own = fileText(viewedProject, filePath);
      if (own) setFileData(before => before || own.base);
      return Boolean(own);
    };

    try {
      const image = imagesOf(viewedProject).get(filePath);
      if (image) {
        // The preview fetches it; the file routes are for text.
        const data = { path: filePath, image, size: image.size, category: 'optional', version: imageVersion(image) };
        setFileData(data);
        setFileConflict(null);
        ignoredConflictRef.current = null;
        return data;
      }
      // The read route now enforces the knowledge-layer allow-list (T-417-14);
      // hidden files are readable only with ?includeHidden=true, so mirror the
      // tree's showHidden toggle here or opening a hidden file would 403.
      const readQs = showHidden ? '?includeHidden=true' : '';
      const res = await apiFetch(`/api/projects/${viewedProject}/files/${filePath}${readQs}`, { signal: controller.signal });
      if (!isCurrentRead()) return null;
      if (res.status === 404) {
        if (showOwnText()) {
          askedRef.current = null;
          setFileConflict(before => (before?.refused ? before : { path: filePath, deleted: true }));
          return null;
        }
        clearLastOpenedFile(filePath);
        setSelectedFile(null);
        setFileData(null);
        setFileConflict(null);
        sayMissing(filePath);
        return null;
      }
      if (!res.ok) throw new Error('File load failed');
      const data = await res.json();
      if (!isCurrentRead()) return null;
      if (data?.error) {
        console.warn('[file-load]', data.error);
        if (!showOwnText()) setFileData(null);
        return null;
      }
      setFileData(data);
      // A save can be refused while the file is read beside the editor.
      setFileConflict(before => (opts.background && before?.refused && dirtyRef.current ? before : null));
      ignoredConflictRef.current = null;
      return data;
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn('[file-load]', err);
        if (isCurrentRead()) showOwnText();
      }
      return null;
    } finally {
      if (!opts.background && isCurrentRead()) setLoading(false);
      if (abortRef.current === controller) abortRef.current = null;
      fileTargetRuntime.finish(active);
    }
  }, [captureTarget, clearLastOpenedFile, fileTargetRuntime, imagesOf, sayMissing, setLastOpenedFile, viewedProject, showHidden]);

  const runFileMutation = useCallback(async ({ operationTarget, method, content, expectedVersion, wordingOf, sent, parseJson = false }) => {
    if (!operationTarget?.project || !operationTarget.path
      || operationTarget.project !== viewedProject
      || selectedFileRef.current !== operationTarget.path) return null;
    const targetKey = fileTreeTargetKey(operationTarget.project, showHidden);
    const target = captureTarget(targetKey);
    if (!target) return null;
    const active = fileTargetRuntime.begin(targetKey);
    const isCurrentMutation = () => fileTargetRuntime.isCurrent(active)
      && treeTargetRef.current.key === targetKey
      && treeTargetRef.current.generation === target.generation
      && selectedFileRef.current === operationTarget.path;
    try {
      if (wordingOf !== undefined) {
        const saved = await saveWording({ ...operationTarget, content, base: wordingOf, sent, signal: active.controller.signal });
        if (!saved.refused) fileTextSaved(operationTarget.project, operationTarget.path, content);
        return isCurrentMutation() ? saved : null;
      }
      if (sent) {
        const own = await ownTextIn({ ...operationTarget, sent, signal: active.controller.signal });
        if (!isCurrentMutation()) return null;
        if (own) expectedVersion = own.version;
      }
      const res = await apiFetch(`/api/projects/${operationTarget.project}/files/${operationTarget.path}`, {
        method,
        headers: content === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: content === undefined ? undefined : JSON.stringify({ content, expectedVersion }),
        signal: active.controller.signal,
      }).catch((error) => {
        if (method !== 'PUT' || active.controller.signal.aborted) throw error;
        throw notKnown();
      });
      // Also if another file is on screen by now: this one has its text (T-553).
      if (res.ok && method === 'PUT') fileTextSaved(operationTarget.project, operationTarget.path, content);
      if (!isCurrentMutation()) return null;
      if (!res.ok && method === 'PUT') {
        const answer = await res.json().catch(() => null);
        if (!isCurrentMutation()) return null;
        if (answer?.code === 'FILE_VERSION_CONFLICT') {
          return { refused: { path: operationTarget.path, version: answer.version, deleted: answer.version === null, refused: true } };
        }
        // Something in between has answered, such as a proxy, perhaps after it was saved.
        if (!answer?.error && res.status >= 500) throw notKnown();
        throw Object.assign(new Error(answer?.error ? `Not saved: ${answer.error}` : 'Save failed'), { certain: Boolean(answer?.error) && res.status < 500 });
      }
      if (!res.ok) throw new Error('Delete failed');
      if (!parseJson) return true;
      const data = await res.json();
      return isCurrentMutation() ? data : null;
    } finally {
      fileTargetRuntime.finish(active);
    }
  }, [captureTarget, fileTargetRuntime, showHidden, viewedProject]);

  const saveFile = useCallback((operationTarget, content, expectedVersion, { wordingOf, sent } = {}) => (
    runFileMutation({ operationTarget, method: 'PUT', content, expectedVersion, wordingOf, sent, parseJson: true })
  ), [runFileMutation]);

  const deleteFile = useCallback((operationTarget) => (
    runFileMutation({ operationTarget, method: 'DELETE' })
  ), [runFileMutation]);

  const handleUpload = useCallback(async (file) => {
    if (!viewedProject) return;
    if (!file.name.toLowerCase().endsWith('.md')) {
      window.showToast?.('Only .md files are allowed', 'warn');
      return;
    }
    const targetKey = fileTreeTargetKey(viewedProject, showHidden);
    const target = captureTarget(targetKey);
    if (!target) return;
    const active = fileTargetRuntime.begin(targetKey);
    const isCurrentUpload = () => fileTargetRuntime.isCurrent(active)
      && treeTargetRef.current.key === targetKey
      && treeTargetRef.current.generation === target.generation;
    const folder = uploadFolder(file.name);
    setUploading(true);
    try {
      const content = await file.text();
      if (!isCurrentUpload()) return;
      const res = await apiFetch(`/api/projects/${viewedProject}/files/${folder}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, content }),
        signal: active.controller.signal,
      });
      if (!isCurrentUpload()) return;
      if (!res.ok) {
        const reason = (await res.json().catch(() => null))?.error;
        throw Object.assign(new Error(reason || `HTTP ${res.status}`), { reason });
      }
      const uploaded = await res.json();
      if (!isCurrentUpload()) return;
      window.showToast?.(`${file.name} uploaded to ${folder}/`, 'success');
      const nextTree = await fetchTree({ background: true });
      if (!isCurrentUpload() || !nextTree) return;
      setExpandedDirs(prev => new Set(prev).add(folder));
      if (uploaded?.path) loadFile(uploaded.path, { keepFromTaskId: true });
    } catch (err) {
      if (!isCurrentUpload()) return;
      console.warn('[upload]', err);
      window.showToast?.(err.reason ? `${file.name} was not uploaded: ${err.reason}` : 'Upload failed', 'error');
    } finally {
      if (isCurrentUpload()) setUploading(false);
      fileTargetRuntime.finish(active);
    }
  }, [captureTarget, fetchTree, fileTargetRuntime, loadFile, showHidden, viewedProject]);

  const handleUploadClick = useCallback(() => {
    uploadInputRef.current?.click();
  }, []);

  const handleUploadFile = useCallback((e) => {
    const file = e.target.files?.[0];
    if (file) handleUpload(file);
    e.target.value = '';
  }, [handleUpload]);

  const handleCreateFile = useCallback(async (e) => {
    e?.preventDefault?.();
    if (!viewedProject || creatingFile) return;
    const title = newFileTitle.trim();
    const filename = filenameFromTitle(title);
    const path = `context/${filename}`;
    if (fileExists(fileTree?.tree || [], path)) {
      window.dispatchEvent(new CustomEvent('toast', { detail: { text: `${filename} already exists`, type: 'warn' } }));
      return;
    }
    const targetKey = fileTreeTargetKey(viewedProject, showHidden);
    const target = captureTarget(targetKey);
    if (!target) return;
    const active = fileTargetRuntime.begin(targetKey);
    const isCurrentCreate = () => fileTargetRuntime.isCurrent(active)
      && treeTargetRef.current.key === targetKey
      && treeTargetRef.current.generation === target.generation;
    setCreatingFile(true);
    try {
      const content = title ? `# ${title}\n\n` : '';
      const res = await apiFetch(`/api/projects/${viewedProject}/files/context`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, content }),
        signal: active.controller.signal,
      });
      if (!isCurrentCreate()) return;
      if (!res.ok) {
        const err = await res.text();
        throw new Error(err);
      }
      const created = await res.json();
      if (!isCurrentCreate()) return;
      window.dispatchEvent(new CustomEvent('toast', { detail: { text: `${filename} created`, type: 'success' } }));
      setCreateOpen(false);
      setNewFileTitle('');
      const nextTree = await fetchTree({ background: true });
      if (!isCurrentCreate() || !nextTree) return;
      setExpandedDirs(prev => new Set(prev).add('context'));
      if (created?.path) loadFile(created.path, { keepFromTaskId: true });
    } catch (err) {
      if (!isCurrentCreate()) return;
      console.warn('[create-file]', err);
      window.dispatchEvent(new CustomEvent('toast', { detail: { text: 'File could not be created', type: 'error' } }));
    } finally {
      if (isCurrentCreate()) setCreatingFile(false);
      fileTargetRuntime.finish(active);
    }
  }, [captureTarget, creatingFile, fetchTree, fileTargetRuntime, fileTree?.tree, loadFile, newFileTitle, showHidden, viewedProject]);

  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) handleUpload(file);
  }, [handleUpload]);

  const handleFileDeleted = useCallback(() => {
    const deletedPath = selectedFileRef.current;
    if (!isCurrentFileTarget({ project: viewedProject, path: deletedPath })) return;
    setSelectedFile(null);
    setFileData(null);
    setFileConflict(null);
    clearLastOpenedFile(deletedPath);
    fetchTree();
  }, [clearLastOpenedFile, fetchTree, isCurrentFileTarget, viewedProject]);

  const toggleDir = useCallback((dirPath) => {
    setExpandedDirs(prev => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  const selectFile = useCallback((filePath, opts = {}) => {
    // T-221: a manual click on a different file means the user is no longer
    // viewing the spec that was opened from a task — clear the back-target.
    loadFile(filePath, opts);
  }, [loadFile]);

  const reloadSelectedFromDisk = useCallback(() => {
    const current = selectedFileRef.current;
    if (!current) return;
    dirtyRef.current = false;
    setFileConflict(null);
    ignoredConflictRef.current = null;
    loadFile(current, { keepPreview: true, keepFromTaskId: true });
  }, [loadFile]);

  const handleSaved = useCallback(async (nextFileData) => {
    const operationTarget = { project: viewedProject, path: nextFileData?.path };
    if (!isCurrentFileTarget(operationTarget)) return null;
    setFileData(nextFileData);
    setFileConflict(null);
    ignoredConflictRef.current = null;
    const nextTree = await fetchTree({ background: true });
    return isCurrentFileTarget(operationTarget) ? nextTree : null;
  }, [fetchTree, isCurrentFileTarget, viewedProject]);

  const handleDirtyChange = useCallback((dirty) => {
    dirtyRef.current = dirty;
  }, []);

  const reconcileSelectedFile = useCallback((nextTree) => {
    const currentPath = selectedFileRef.current;
    const action = getFileReconciliationAction({
      entries: withTopicImages(nextTree?.tree || [], imagesOf(viewedProject)),
      currentPath,
      loadedFile: fileDataRef.current,
      dirty: dirtyRef.current,
      ignoredConflict: ignoredConflictRef.current,
    });

    if (action.type === 'missing') {
      clearLastOpenedFile(currentPath);
      setSelectedFile(null);
      setFileData(null);
      setFileConflict(null);
      return;
    }

    if (action.type === 'conflict') {
      // What a refused save says stays until it is dealt with.
      setFileConflict(before => (before?.refused && before.path === action.conflict.path ? before : action.conflict));
      return;
    }

    if (action.type === 'reload') {
      loadFile(action.path, { background: true, keepPreview: true, keepFromTaskId: true });
    }
  }, [clearLastOpenedFile, imagesOf, loadFile, viewedProject]);

  useEffect(() => {
    if (!viewedProject || state?.currentTab !== 'files') return;
    let stopped = false;
    const tick = async () => {
      const nextTree = await fetchTree({ background: true });
      if (stopped || !nextTree) return;
      reconcileSelectedFile(nextTree);
    };
    const id = setInterval(tick, FILE_POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [fetchTree, reconcileSelectedFile, state?.currentTab, viewedProject]);

  // T-372: track the master-detail breakpoint reactively, so rotating/resizing
  // across 600px re-evaluates the auto-select suppression below (previously it
  // only re-checked when another dep changed → stale after a rotate).
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 600px)').matches) || false);
  useEffect(() => {
    const mql = window.matchMedia?.('(max-width: 600px)');
    if (!mql) return undefined;
    const onChange = () => setIsNarrow(mql.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);

  const images = topicImages.project === viewedProject ? topicImages.images : NO_IMAGES;
  // T-553: files with a text that is not saved are in the tree also if they are gone or hidden.
  const textsVersion = useSyncExternalStore(onFileTexts, fileTextsVersion, fileTextsVersion);
  const unsaved = useMemo(() => (viewedProject ? filesWithText(viewedProject) : []), [viewedProject, textsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const listed = useMemo(() => withTopicImages(fileTree?.tree || [], images), [fileTree, images]);
  const tree = useMemo(() => withFiles(listed, unsaved), [listed, unsaved]);

  useEffect(() => {
    if (!viewedProject || treeLoading || !fileTree?.tree?.length) return;
    const preferredPath = lastOpenedRef.current[viewedProject];
    // T-543-6: an image that was open is listed only once the topics are read.
    if (!selectedFile && isImageName(preferredPath) && topicImages.project !== viewedProject) return;
    const action = getDefaultFileSelectionAction({
      entries: tree,
      selectedPath: selectedFile,
      preferredPath,
      dirty: dirtyRef.current,
      conflict: fileConflict,
      pendingSpecFile: window.appState?.pendingSpecFile,
    });
    // T-367-3: on phones (master-detail) don't auto-open a default file when
    // nothing is selected — the user should land on the file LIST and tap to
    // open. Reconciliation selects (e.g. a renamed/deleted current file) still
    // run; only the "pick a default for an empty selection" case is suppressed.
    if (action.type === 'select' && !(isNarrow && !selectedFile)) {
      sayMissing(selectedFile);
      selectFile(action.path);
    }
  }, [fileConflict, fileTree, tree, topicImages, selectedFile, sayMissing, selectFile, treeLoading, viewedProject, isNarrow]);

  const totals = fileTree ? withImageTotals(fileTree, listed) : null;

  if (!viewedProject) {
    return (
      <NoProject className="file-preview-empty" data-react-files>Select a project to view files</NoProject>
    );
  }

  return (
    <div
      className="file-explorer"
      data-react-files
      data-view={selectedFile ? 'preview' : 'list'}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* File tree */}
      <div className="file-tree">
        {/* T-228: Upload area is part of the left file navigator, not a separate screen. */}
        {!treeLoading && tree.some(e => e.path === 'context') && (
          <div className={`file-upload-area${dragOver ? ' drag-over' : ''}`}>
            <input
              ref={uploadInputRef}
              type="file"
              accept=".md"
              style={{ display: 'none' }}
              onChange={handleUploadFile}
            />
            <button className="file-upload-btn" onClick={handleUploadClick} disabled={uploading} title="A design topic, D-<number>-<name>.md, goes to design/">
              <Upload size={14} />
              {uploading ? 'Uploading…' : 'Upload .md to context/'}
            </button>
            <button className="file-upload-btn" onClick={() => setCreateOpen(true)} disabled={uploading || creatingFile}>
              <FilePlus size={14} />
              New .md file
            </button>
            <span className="file-upload-hint">or drop here</span>
          </div>
        )}
        {treeError && (
          <div className="file-tree-error" role="status" aria-live="polite">
            {treeError}
          </div>
        )}
        <div className="file-tree-items" ref={treeScrollRef} style={{ overflowY: 'auto' }}>
          {treeLoading ? (
            <div className="text-muted text-xs text-center py-8">Loading…</div>
          ) : tree.length === 0 ? (
            <div className="text-muted text-xs text-center py-8">No files</div>
          ) : (
            tree.map(entry => (
              <TreeNode
                key={entry.path}
                entry={entry}
                depth={0}
                expandedDirs={expandedDirs}
                onToggleDir={toggleDir}
                selectedFile={selectedFile}
                onSelectFile={selectFile}
                unsaved={unsaved}
              />
            ))
          )}
        </div>
        <div className="file-tree-footer">
          {totals && (
            <span>
              {totals.fileCount} files · {formatSize(totals.totalSize)}
              {' · '}
              <button
                type="button"
                onClick={() => setShowHidden(v => !v)}
                title="Operational files (JSON, backups) are hidden by default"
                style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit', textDecoration: 'underline', font: 'inherit' }}
              >
                {showHidden ? 'Hide operational' : 'Show hidden'}
              </button>
            </span>
          )}
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={() => {
          if (creatingFile) return;
          setCreateOpen(false);
        }}
        title="Create Markdown file"
        actions={(
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={creatingFile}>Cancel</Button>
            <Button onClick={handleCreateFile} disabled={creatingFile}>Create</Button>
          </>
        )}
      >
        <form onSubmit={handleCreateFile} className="space-y-3">
          <Input
            autoFocus
            value={newFileTitle}
            onChange={(e) => setNewFileTitle(e.target.value)}
            placeholder="Title"
            disabled={creatingFile}
          />
          <div className="text-xs text-muted">
            {`context/${filenameFromTitle(newFileTitle)}`}
          </div>
        </form>
      </Modal>

      {/* File preview */}
      <div className="file-preview">
        {loading || ofOtherProject ? (
          <div className="file-preview-empty">Loading…</div>
        ) : (
          <FilePreview
            key={`${viewedProject}/${selectedFile}`}
            fileData={fileData}
            filePath={selectedFile}
            projectName={viewedProject}
            onDeleted={handleFileDeleted}
            onSaved={handleSaved}
            onSaveFile={saveFile}
            onDeleteFile={deleteFile}
            isCurrentFileTarget={isCurrentFileTarget}
            previewScrollRef={previewScrollRef}
            fromTaskId={fromTaskId}
            fromBackTab={fromBackTab}
            onBackToOverview={() => { setFromBackTab(null); switchTab('overview'); }}
            onBackToDesign={() => { setFromBackTab(null); switchTab('ideas'); }}
            onBackToList={() => { setSelectedFile(null); setFileData(null); }}
            conflict={fileConflict}
            onReloadFromDisk={reloadSelectedFromDisk}
            onKeepLocalChanges={() => {
              if (fileConflict) ignoredConflictRef.current = fileConflict;
              setFileConflict(null);
            }}
            onConflict={setFileConflict}
            // Without the own text there is no conflict: show the file as it is.
            onCancelled={() => { if (fileConflict || ignoredConflictRef.current) reloadSelectedFromDisk(); }}
            onDirtyChange={handleDirtyChange}
            images={images}
            onOpenFile={selectFile}
            onBackToTask={() => {
              const taskId = fromTaskId;
              setFromTaskId(null);
              setTriggerFromPanel(false);
              switchTab('tasks');
              if (taskId) {
                if (triggerFromPanel && window.openTaskDetail) {
                  window.openTaskDetail(taskId);
                } else {
                  goToTask(taskId);
                }
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
