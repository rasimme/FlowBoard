import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, RotateCcw, Trash2 } from 'lucide-react';
import { apiFetch } from '../utils/apiFetch.js';
import Button from './Button.jsx';
import { getOverlayRoot } from '../utils/portalRoot.js';

/**
 * TrashPanel — slide-in panel from the right (same pattern as
 * DetailPanel) showing every task in the viewed project whose
 * `flowboard.trashedAt` is set. Per-row Restore; footer Empty Trash
 * with confirmation dialog (two-step delete is the safety; no minimum
 * age gate, per design doc §2.2).
 *
 * Props:
 *   open            — whether the panel is shown
 *   project         — current project name
 *   rows            — `{ task, together, earlier }`, see trashRows in utils/trash.mjs
 *   count           — all tasks in the trash, which is what Empty Trash deletes
 *   onClose         — called when user closes the panel
 *   onRestore       — (row) → bring the task back, and what was deleted with it
 *   onEmptied       — called after successful Empty Trash
 */
export default function TrashPanel({ open, project, rows, count, onClose, onRestore, onEmptied }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open, onClose]);

  if (!open) return null;

  async function handleEmpty() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/projects/${project}/tasks/trash`, { method: 'DELETE', body: { confirmation: 'empty-trash' } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to empty trash');
      if (window.showToast) {
        const n = (data.removed || []).length;
        window.showToast(`Trash emptied — ${n} task${n === 1 ? '' : 's'} permanently deleted`, 'success');
      }
      setConfirming(false);
      onEmptied?.();
    } catch (err) {
      if (window.showToast) window.showToast('Empty Trash failed: ' + err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function formatWhen(iso) {
    if (!iso) return '';
    const diffMs = Date.now() - new Date(iso).getTime();
    const m = Math.round(diffMs / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    return `${d}d ago`;
  }

  return createPortal(
    <>
      <div
        onClick={onClose}
        className="fixed inset-0 z-[1500] bg-black/50 backdrop-blur-[2px] transition-opacity duration-300"
      />
      <div className="fixed top-0 right-0 z-[1600] h-full w-full max-w-[480px] bg-card border-l border-border shadow-[-4px_0_24px_rgba(0,0,0,0.3)] flex flex-col animate-slide-in-right">
        {/* Header */}
        <div className="px-5 pt-5 pb-3 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trash2 size={16} className="text-muted" />
            <h2 className="m-0 text-base font-semibold text-text-strong">Trash</h2>
            <span className="text-xs text-muted">{count} item{count === 1 ? '' : 's'}</span>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-lg text-muted hover:text-text hover:bg-bg-hover border-0 bg-transparent cursor-pointer"
            aria-label="Close trash panel"
          >
            <X size={16} />
          </button>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {count === 0 && (
            <div className="p-8 text-center text-sm text-muted">
              Trash is empty.
            </div>
          )}
          {rows.map(({ task: t, together, earlier }) => (
            <div key={t.id} className="flex items-start gap-3 px-4 py-3 border-b border-border hover:bg-bg-hover transition-colors">
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted font-mono mb-0.5">
                  <span>{t.id}</span>
                  <span>·</span>
                  <span>deleted {formatWhen(t.trashedAt)}</span>
                  {together.length > 0 && <><span>·</span><span>with {together.length} subtask{together.length === 1 ? '' : 's'}</span></>}
                  {earlier > 0 && <><span>·</span><span>{earlier} deleted earlier</span></>}
                </div>
                <div className="text-sm text-text break-words">{t.title}</div>
              </div>
              <button
                type="button"
                onClick={() => onRestore?.({ task: t, together })}
                title={`Restore ${t.id}`}
                aria-label={`Restore ${t.id}`}
                className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-muted hover:text-text-strong hover:bg-bg-hover bg-transparent cursor-pointer appearance-none outline-none focus-visible:shadow-focus-accent border border-solid border-transparent"
              >
                <RotateCcw size={14} />
              </button>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-border bg-card">
          {!confirming ? (
            <Button
              variant="danger-outline"
              size="md"
              className="w-full"
              onClick={() => setConfirming(true)}
              disabled={count === 0 || busy}
            >
              Empty Trash
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted flex-1">
                {count} task{count === 1 ? '' : 's'} will be permanently deleted. No undo.
              </span>
              <Button variant="ghost" size="xs" onClick={() => setConfirming(false)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="danger" size="xs" onClick={handleEmpty} disabled={busy}>
                {busy ? '…' : 'Delete forever'}
              </Button>
            </div>
          )}
        </div>
      </div>
    </>,
    getOverlayRoot()
  );
}
