import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, ListTodo, StickyNote, Folder, BookOpen } from 'lucide-react';
import Input from './Input.jsx';
import Badge from './Badge.jsx';
import Spinner from './Spinner.jsx';
import { formatDisplayName } from '../utils/formatting.js';
import { useDashboard } from '../context/DashboardContext.jsx';
import { useNavigation } from '../context/NavigationContext.jsx';
import { apiFetch } from '../utils/apiFetch.js';
import { getPortalRoot } from '../utils/portalRoot.js';
import { getState } from '../state/appStore.mjs';

// T-543-11: topics that changed are read beside the search. Until all are, the
// same question is asked again, a few times.
const TOPICS_AGAIN_MS = 1000;
const TOPICS_AT_MOST = 10;

const keyOf = r => `${r.kind}:${r.project || ''}:${r.id || r.name}`;

/**
 * SearchPalette — global unified search (T-301, T-349).
 * Opens via the header button or Cmd/Ctrl+K, queries GET /api/search
 * (debounced) across tasks, design topics, canvas notes and projects;
 * keyboard-navigable. Selecting routes to the right surface: a task
 * scrolls/highlights its card, a topic opens at the element that was found, a
 * note opens its project's Ideas canvas, a project is activated.
 */
export default function SearchPalette({ open, onClose, projects = [] }) {
  const { viewProject, switchTab, openDesign, showTopic } = useDashboard();
  const { goToTask, goToNote } = useNavigation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [incomplete, setIncomplete] = useState(false); // not all topics were read yet
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const overlayRef = useRef(null);
  const debounceRef = useRef(null);
  const seqRef = useRef(0);
  const activeRef = useRef(null);
  const movedByKey = useRef(false);
  const chosenRef = useRef(null); // the active result, also when others come before it

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setResults([]);
    setActive(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    setIncomplete(false);
    if (!query.trim()) {
      setResults([]);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    clearTimeout(debounceRef.current);
    const seq = ++seqRef.current;
    const ask = async (left) => {
      let again = false;
      try {
        const res = await apiFetch(`/api/search?q=${encodeURIComponent(query.trim())}&limit=15`);
        const data = await res.json().catch(() => ({}));
        if (seq !== seqRef.current) return; // stale response
        // flatten the kinds into one keyboard-navigable list
        const flat = res.ok ? [
          ...(data.tasks || []).map(t => ({ kind: 'task', ...t })),
          ...(data.topics || []).map(t => ({ kind: 'topic', ...t })),
          ...(data.notes || []).map(n => ({ kind: 'note', ...n })),
          ...(data.projects || []).map(p => ({ kind: 'project', ...p })),
        ] : [];
        setResults(flat);
        setActive(left === TOPICS_AT_MOST ? 0 : Math.max(flat.findIndex(r => keyOf(r) === chosenRef.current), 0));
        setIncomplete(Boolean(data.topicsPending));
        again = Boolean(data.topicsPending) && left > 0;
        if (again) debounceRef.current = setTimeout(ask, TOPICS_AGAIN_MS, left - 1);
      } finally {
        if (seq === seqRef.current && !again) setLoading(false);
      }
    };
    debounceRef.current = setTimeout(ask, 200, TOPICS_AT_MOST);
    return () => {
      seqRef.current += 1; // an answer that is on its way asks no further
      clearTimeout(debounceRef.current);
    };
  }, [query, open]);

  // The keyboard can go further than the list shows.
  useEffect(() => {
    chosenRef.current = results[active] ? keyOf(results[active]) : null;
    if (movedByKey.current) activeRef.current?.scrollIntoView({ block: 'nearest' });
    movedByKey.current = false;
  }, [active, results]);

  const pick = useCallback(async (r) => {
    onClose?.();
    if (r.kind === 'task') {
      viewProject(r.project);
      // Switch to the Tasks tab so ScrollToTask actually mounts and consumes the
      // flag — without this, picking a task from Overview/Files/Ideas left
      // _scrollToTaskId set on a tab that never rendered (T-355). Mirrors the
      // note branch below.
      switchTab('tasks');
      goToTask(r.id);
    } else if (r.kind === 'topic') {
      showTopic(r.project, r.id, r.element?.id);
    } else if (r.kind === 'note') {
      // Only then: notes of two projects can have the same id, and the canvas of
      // the project before would take the request for its own.
      await viewProject(r.project);
      if (getState().viewedProject !== r.project) return;
      openDesign({ view: 'ideas' });
      goToNote(r.id); // canvas consumes if it supports it
    } else if (r.kind === 'project') {
      viewProject(r.name);
    }
  }, [onClose, viewProject, switchTab, openDesign, showTopic, goToTask, goToNote]);

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') { onClose?.(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); movedByKey.current = true; setActive(a => Math.min(a + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); movedByKey.current = true; setActive(a => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && results[active]) { e.preventDefault(); pick(results[active]); }
  };

  if (!open) return null;

  return createPortal(
    <div
      ref={overlayRef}
      onClick={(e) => { if (e.target === overlayRef.current) onClose?.(); }}
      className="fixed inset-0 z-[1000] flex justify-center bg-black/60 pt-[12vh]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Task search"
        className="bg-card border border-border rounded-lg shadow-lg w-full max-w-xl mx-4 h-fit overflow-hidden animate-scale-in"
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <Search size={16} className="text-muted shrink-0" />
          <Input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tasks, topics, notes & projects across all projects…"
            className="border-0 bg-transparent focus:border-0 px-0 py-0"
            aria-label="Search query"
          />
          {loading && <Spinner size="sm" />}
        </div>
        {results.length > 0 && (
          <ul className="max-h-[50vh] overflow-y-auto list-none m-0 p-1" role="listbox">
            {results.map((r, i) => (
              <li key={keyOf(r)} role="option" aria-selected={i === active} ref={i === active ? activeRef : undefined}>
                <button
                  type="button"
                  onClick={() => pick(r)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex items-center gap-2 w-full px-3 py-2 text-left rounded-md border-0 cursor-pointer ${
                    i === active ? 'bg-bg-hover' : 'bg-transparent'
                  }`}
                >
                  {r.kind === 'task' && (
                    <>
                      <ListTodo size={14} className={`shrink-0 ${r.exact ? 'text-accent' : 'text-muted'}`} />
                      <span className={`mono text-[11px] shrink-0 ${r.exact ? 'text-accent font-semibold' : 'text-muted'}`}>{r.id}</span>
                      {r.exact && <span className="text-[10px] uppercase tracking-wide text-accent shrink-0">exact</span>}
                      <span className="text-sm text-text truncate flex-1">{r.title}</span>
                      <Badge>{formatDisplayName(r.project, projects)}</Badge>
                      <span className="text-[11px] text-muted shrink-0">{r.status}</span>
                    </>
                  )}
                  {r.kind === 'topic' && (
                    <>
                      <BookOpen size={14} className={`shrink-0 ${r.exact ? 'text-accent' : 'text-muted'}`} />
                      <span className={`mono text-[11px] shrink-0 ${r.exact ? 'text-accent font-semibold' : 'text-muted'}`}>{r.id}</span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm text-text truncate">{r.title}{r.element && ` › ${r.element.title}`}</span>
                        {r.goal && <span className="block text-[11px] text-muted truncate">{r.goal}</span>}
                      </span>
                      <Badge>{formatDisplayName(r.project, projects)}</Badge>
                      <span className="text-[11px] text-muted shrink-0">topic</span>
                    </>
                  )}
                  {r.kind === 'note' && (
                    <>
                      <StickyNote size={14} className="text-muted shrink-0" />
                      <span className="text-sm text-text truncate flex-1">{r.text || '(empty note)'}</span>
                      <Badge>{formatDisplayName(r.project, projects)}</Badge>
                      <span className="text-[11px] text-muted shrink-0">note</span>
                    </>
                  )}
                  {r.kind === 'project' && (
                    <>
                      <Folder size={14} className="text-muted shrink-0" />
                      <span className="text-sm text-text truncate flex-1">{r.displayName}</span>
                      <span className="text-[11px] text-muted shrink-0">project</span>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {/* Always there, so that a screen reader hears of the words in it. */}
        <div role="status" className={incomplete ? 'px-4 py-3 border-t border-border text-[11px] text-muted leading-relaxed' : ''}>
          {incomplete && 'FlowBoard is still reading design topics. Some may be missing here.'}
        </div>
        {!loading && !incomplete && query.trim() && results.length === 0 && (
          <div className="px-4 py-6 text-sm text-muted text-center">No tasks, topics, notes or projects found</div>
        )}
        {!query.trim() && (
          <div className="px-4 py-3 border-t border-border text-[11px] text-muted leading-relaxed">
            Search by task number (e.g. <span className="mono">369</span>), or filter with{' '}
            <span className="mono">status:</span> <span className="mono">project:</span>{' '}
            <span className="mono">agent:</span> <span className="mono">is:blocked</span>{' '}
            <span className="mono">has:spec</span> — combine with free text.
          </div>
        )}
      </div>
    </div>,
    getPortalRoot()
  );
}
