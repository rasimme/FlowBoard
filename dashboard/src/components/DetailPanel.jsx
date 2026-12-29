import { lazy, Suspense, useState, useEffect, useLayoutEffect, useRef, useCallback, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { X, Send, MessageSquare, CheckCircle2, ArrowRight, Inbox, ChevronDown, FileText, FilePlus, Archive as ArchiveIcon, Trash2, UserPlus, RotateCcw, FolderInput } from 'lucide-react';
import { useAppState } from '../context/AppStateContext.jsx';
import { useDashboard } from '../context/DashboardContext.jsx';
import { useNavigation } from '../context/NavigationContext.jsx';
import Button from './Button.jsx';
import Input from './Input.jsx';
import Textarea from './Textarea.jsx';
import Popover from './Popover.jsx';
import PriorityPill from './PriorityPill.jsx';
import MoveTaskModal from './MoveTaskModal.jsx';
import ClaimStateLine from './ClaimStateLine.jsx';
import AgentChip from './AgentChip.jsx';
import LeaseIndicator from './LeaseIndicator.jsx';
import Tooltip from './Tooltip.jsx';
import WorkStateChip from './WorkStateChip.jsx';
import WorkStatePopover from './WorkStatePopover.jsx';
import WaitsFor from './WaitsFor.jsx';
import AttentionWarning from './AttentionWarning.jsx';
import useTaskActions from '../hooks/useTaskActions.jsx';
import { isActivelyClaimed, ownerLabel } from '../utils/formatting.js';
import { buildRoutableAgentRows } from '../utils/activeAgents.js';
import { boardOf, getTasks } from '../state/appStateBridge.mjs';
import { getState } from '../state/appStore.mjs';
import { draftOf, keepDraft, onOtherDrafts } from '../state/drafts.mjs';
import { staysOpen } from '../state/pageHistory.mjs';
import { applyTaskResponse, patchTask, rollbackOptimisticFields, snapshotTask } from '../state/taskState.mjs';
import { keepTaskText, madeFrom, moveTaskTexts, tasksWithTexts, taskText } from '../state/taskTexts.mjs';
import { startWrite, withoutOlder } from '../state/taskWrites.mjs';
import { currentAgent as claimingAgent } from '../state/taskMutations.mjs';
import { apiJson as apiFetch } from '../utils/apiFetch.js';
import { fetchTasksForProject } from '../utils/dashboardApi.js';
import { isAuthHalted, subscribeAuthState } from '../state/authState.mjs';
import { describeStructureReasons } from '../utils/exceptionReview.mjs';
import {
  buildStuckIndicatorActionRequest,
  normalizeTaskWorkState,
} from '../utils/workState.js';
import { waitsFor } from '../utils/waitsFor.mjs';
import { getOverlayRoot, getPortalRoot } from '../utils/portalRoot.js';
import { shellQuery } from '../utils/shell.js';

// What the server changes together with the status.
const OF_STATUS = ['completed', 'enteredStatusAt', 'agent', 'claimedAt', 'leaseUntil'];

const TaskDesign = lazy(() => import('./design/TaskDesign.jsx'));

// Shared Tailwind class strings for the Zone 1 / Zone 2 buttons. The
// critical parts are the resets (`border-0 outline-none`) — without
// them the browser adds its own focus outline on top of our border,
// which renders as a two-tone contour with a harsh shadow.
// Shared baseline: layout, focus ring, transitions. No border-color or
// background-color is set here — those belong to the state-specific
// classes per usage. Tailwind 3 sorts utilities alphabetically when
// generating CSS, so shipping a `border-transparent` default in the
// base meant it overrode `border-accent-subtle` appended per call (same
// for `bg-transparent` vs `bg-accent-subtle`). Keeping colour intent
// off the base removes that pitfall.
// `appearance-none` is critical: without it the browser still renders
// its native button chrome (inset border, button-face gradient, focus
// outline) UNDER our tailwind styles, which showed up as the "komische
// Kontur mit Schatten-Effekt" the user flagged repeatedly.
// `border-solid` is CRITICAL: Tailwind's `border` utility only sets
// border-width. Without preflight (which the project disables for
// legacy-CSS reasons), native <button> elements keep their UA-default
// `border-style: outset`, which renders as a 3D two-tone bevel —
// exactly the "komische Kontur mit Schatteneffekt" that kept coming
// back. Same trap bites <input> (UA default: `inset`).
const CHIP_BTN_BASE =
  'inline-flex items-center gap-1 h-[22px] px-2.5 rounded-full ' +
  'text-[11px] font-medium cursor-pointer appearance-none ' +
  'outline-none focus-visible:shadow-focus-accent ' +
  'transition-colors duration-fast border border-solid';
const ICON_BTN_BASE =
  'w-8 h-8 inline-flex items-center justify-center rounded-md cursor-pointer ' +
  'border border-solid appearance-none outline-none focus-visible:shadow-focus-accent ' +
  'transition-colors duration-fast';

// T-161-4: operational statuses shown in the Zone-1 Status-Picker.
// Archive is intentionally not in this list — it is a separate user
// intent (Zone 2 Kebab), not an operational status. See
// context/hzl-semantics-for-ui.md §3.
const STATUS_OPTIONS = ['backlog', 'open', 'in-progress', 'review', 'done'];
const STATUS_LABELS = {
  backlog: 'Backlog',
  open: 'Open',
  'in-progress': 'In Progress',
  review: 'Review',
  done: 'Done',
};

// Whether the ClaimStateLine (agent identity + action CTA) should render.
// Terminal or trashed tasks carry no active claim so the claim UI is hidden.
function showClaimLine(task) {
  if (!task) return false;
  if (task.trashedAt) return false;
  return task.status !== 'done' && task.status !== 'archived';
}

// Whether the Zone-1 Status Rail renders at all. Archived and done tasks
// still get the Status + Priority pickers so the user can restore them
// (archived → done, done → review, etc.) — only trashed tasks drop the
// rail entirely (they're only surfaced via the Trash panel).
function showStatusRail(task) {
  if (!task) return false;
  return !task.trashedAt;
}

function clampProgress(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function latestCheckpointProgress(items = []) {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item?.type !== 'checkpoint') continue;
    const progress = clampProgress(item.progress);
    if (progress !== null) return progress;
  }
  return null;
}

function taskProgressFor(task, items = []) {
  if (task?.status === 'review' || task?.status === 'done') return 100;
  return latestCheckpointProgress(items);
}

// T-564: a text field has `\n` only, so other line ends are no change.
const lines = text => String(text || '').replace(/\r\n?/g, '\n');

// The operational statuses plus `archived` as a deliberate restore target
// inside the panel. Archived surfaces only when the currently viewed task
// is itself archived, so the picker becomes the restore affordance.
function statusOptionsFor(task) {
  const base = ['backlog', 'open', 'in-progress', 'review', 'done'];
  if (task?.status === 'archived') return [...base, 'archived'];
  return base;
}

function fmtTime(ts) {
  if (!ts) return '--:--';
  const d = new Date(ts);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const HH = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}. ${HH}:${min}`;
}

const ACTIVITY_ICON = {
  comment: <MessageSquare size={14} />,
  checkpoint: <CheckCircle2 size={14} />,
  status: <ArrowRight size={14} />,
};

function currentAgent() {
  // T-161-4: the dashboard operator is always the reserved `@human` agent in
  // HZL terms, regardless of which Telegram user is logged in. Claims,
  // releases, comments triggered from the UI all carry this identity so the
  // Human ↔ Agent boundary stays visible in the shared Activity Feed.
  // `window.appState.authUser` is still set (for "logged in as" display) but
  // is intentionally not used as the HZL agent id. See
  // context/hzl-semantics-for-ui.md §1.
  return 'human';
}

function cleanActorName(value) {
  return String(value || '').trim().replace(/^@/, '');
}

function currentHumanAuthor() {
  const tgUser = window.Telegram?.WebApp?.initDataUnsafe?.user;
  const telegramName = [tgUser?.first_name, tgUser?.last_name].filter(Boolean).join(' ');
  return cleanActorName(telegramName || tgUser?.username || window.appState?.authUser) || currentAgent();
}

function displayActivityAuthor(author) {
  const name = cleanActorName(author);
  if (!name || name === 'system') return 'flowboard';
  if (name === 'human') return currentHumanAuthor();
  return name;
}

function showToast(msg, type = 'info') {
  // Reuse legacy toast system
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  const container = shellQuery('#toastContainer');
  if (container) {
    container.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }
}

/**
 * The title or description while it is edited: `{ text, base }`, see taskTexts.mjs, or null.
 * `restored` if it was typed earlier. `at` has what counts at once, before the next render.
 */
function useEditedText(field) {
  const [edit, setEdit] = useState(null);
  const at = useRef(null);
  const show = (next) => { at.current = next; setEdit(next); };
  return { field, edit, at, show };
}

const textSaves = new Map(); // "field project/id" -> the last save under way: { ended, text, base }
// T-566: texts that were sent and may be on the server or still get there, as no answer
// said no. They are the own ones, not those of somebody else. Until a save succeeds.
const unclear = new Map(); // "field project/id" -> [{ text, over: the text it was to replace }]
// `base` is what the text goes on from that is edited now. If that is somebody else's, an own
// text that is there again was put back by somebody.
const isOwn = (key, text, base) => {
  const sent = unclear.get(key) || [];
  return sent.some(own => own.text === text) && sent.some(own => own.over === base || own.text === base);
};

// T-564: where the task is that had this id before another parent or project gave it a new
// one, `{ project, id }`, or null.
async function whereNow(project, id) {
  try {
    await apiFetch(`/projects/${project}/tasks/${id}`);
    return null;
  } catch (err) {
    return err.movedTo || null;
  }
}

/** Takes the texts of that task along, and says so. */
function textsGoAlong(project, id, to) {
  moveTaskTexts({ project, id }, to);
  showToast(`${id} is ${to.id} now${to.project === project ? '' : ` in ${to.project}`}. Your text is kept there`, 'warn');
}

// --- Main Component ---

export default function DetailPanel() {
  const { state, version, dispatch } = useAppState();
  const { openSpec, viewProject, refreshTasks } = useDashboard();
  const { showTopic } = useDashboard();
  const { goToTask } = useNavigation();
  const taskActions = useTaskActions();
  const [taskId, setTaskId] = useState(null);
  const [task, setTask] = useState(null);
  const [feed, setFeed] = useState([]);
  const [loading, setLoading] = useState(false);
  const [, redraw] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [hzlAvailable, setHzlAvailable] = useState(true);
  const [syntheticItems, setSyntheticItems] = useState([]);
  const titleEditor = useEditedText('title');
  const isEditingTitle = titleEditor.edit !== null;
  const editTitle = titleEditor.edit?.text ?? '';
  // T-161-4: header popover (Status or Priority picker) — one shared state
  // so only one popover can be open at a time. T-454-5: `panelWidth` is the
  // panel's measured width at the moment the popover opened, forwarded only
  // to WorkStatePopover so its question step can size itself against the
  // real sidebar instead of a hard-coded guess (see panelRef below).
  const [headerPopover, setHeaderPopover] = useState({ type: null, rect: null, panelWidth: null });
  // T-161-4 Zone 2: Quick-Action state
  const [routePopover, setRoutePopover] = useState({ open: false, rect: null });
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [busyStuckAction, setBusyStuckAction] = useState(null);
  const [reviewingException, setReviewingException] = useState(false);
  const [reviewingStructure, setReviewingStructure] = useState(false);
  // T-161-4 Zone 3: description inline-edit
  const descriptionEditor = useEditedText('description');
  const isEditingDescription = descriptionEditor.edit !== null;
  const editDescription = descriptionEditor.edit?.text ?? '';
  const editors = [titleEditor, descriptionEditor];
  // T-311: tag editor
  const [isAddingTag, setIsAddingTag] = useState(false);
  const [newTag, setNewTag] = useState('');

  const scrollRef = useRef(null);
  const pollRef = useRef(null);
  const taskRef = useRef(null); // always-current task for action handlers
  // T-452-2: the DOM node that opened the current header popover (Status,
  // Priority, or WorkState), so closeHeaderPopover can return focus to it —
  // Popover.jsx closes on Escape/click-outside but does not itself manage
  // focus. Not part of React state: writing it must never trigger a render.
  const headerPopoverTriggerRef = useRef(null);
  const titleTextareaRef = useRef(null);
  // T-454-5: the panel's own DOM node, measured on popover-open so
  // WorkStatePopover's question step can size against the actual rendered
  // sidebar width (which is responsive — `w-full max-w-[480px]` — not a
  // fixed value we could hard-code).
  const panelRef = useRef(null);
  // T-543-11: one object each time the panel is opened, with the project the task
  // belongs to. An answer that comes late belongs to the opening it was asked in:
  // every project has a T-001, and the next task can be open by then.
  const [opened, setOpened] = useState(null);
  const openedRef = useRef(null);
  openedRef.current = taskId === null ? null : opened;
  // T-543-13: a dialog of the design section takes Escape for itself.
  const designDialogOpen = useRef(null);
  // Where the keyboard goes on after closing, if the panel took it along.
  const returnFocusRef = useRef(null);
  // T-161-4 Activity Feed: sticky-to-bottom flag. Starts true so the
  // feed anchors to the latest entry on first open, but flips to false
  // as soon as the user scrolls up, which stops the 12 s poll from
  // yanking the view back to the bottom every tick.
  const stickToBottomRef = useRef(true);

  const project = state?.viewedProject;
  const staleThresholdMinutes = state?.staleThresholdMinutes;
  const isOpen = taskId !== null;
  const authHalted = useSyncExternalStore(subscribeAuthState, isAuthHalted, isAuthHalted);

  // Keep taskRef in sync
  taskRef.current = task;

  // Reset all transient panel state: editing modes, inline confirms,
  // popovers. Called both on panel close and on task switch so a half-typed
  // description from task A doesn't bleed into task B. It is kept with task A.
  const resetPanelOverlays = useCallback(() => {
    editors.forEach(editor => editor.show(null));
    setArchiveConfirmOpen(false);
    setMoveModalOpen(false);
    setHeaderPopover({ type: null, rect: null, panelWidth: null });
    setRoutePopover({ open: false, rect: null });
    setBusyStuckAction(null);
    setReviewingException(false);
    headerPopoverTriggerRef.current = null;
    stickToBottomRef.current = true;
  }, []);

  // --- window.openTaskDetail: imperative "open the panel for task <id>" command
  // used by sibling React surfaces (task cards, ActiveAgentsBar, Files back-to-task).
  // `focus`: the keyboard goes on in the panel, and where it was after closing.
  useEffect(() => {
    let count = 0;
    const handler = (id, { focus = false } = {}) => {
      const openTask = { project: getState().viewedProject, id };
      if (focus) returnFocusRef.current = document.activeElement;
      else if (!getState().openTask) returnFocusRef.current = null; // from task to task it stays
      dispatch({ openTask });
      setOpened({ ...openTask, focus: Boolean(returnFocusRef.current), key: ++count });
      setTaskId(id);
      setTask(null);
      setFeed([]);
      setSyntheticItems([]);
      setHzlAvailable(true);
      setLoading(true);
      resetPanelOverlays();
    };
    window.openTaskDetail = handler;
    return () => {
      delete window.openTaskDetail;
      if (getState().openTask) dispatch({ openTask: null });
    };
  }, []);

  // T-543-13: a comment that is not sent stays with its task, also after the page was left (T-543-14).
  const draftKey = `${opened?.project}/${opened?.id}`;
  useEffect(() => onOtherDrafts(() => {
    const { project: of, id } = openedRef.current || {};
    if (id) for (const editor of editors) {
      const kept = taskText(editor.field, of, id);
      if (kept || editor.at.current?.text !== editor.at.current?.base) editor.show(kept && { ...kept, restored: true });
    }
    redraw(count => count + 1);
  }), []);
  const typedComment = () => String(draftOf('comment', draftKey) ?? '');
  const comment = typedComment();
  const setComment = (change) => {
    keepDraft('comment', draftKey, typeof change === 'function' ? change(typedComment()) : change);
    redraw(count => count + 1);
  };

  // T-543-13: whoever goes back does not lose what they typed here, see PageLinks.
  const shownText = (editor, t = task) => lines(t?.[editor.field]);
  const isUnsaved = editor => editor.edit && editor.edit.text !== editor.edit.base && editor.edit.text !== shownText(editor);
  const saveKey = editor => `${editor.field} ${project}/${taskId}`;
  // T-562: somebody else changed it since it was opened here.
  const isOutdated = editor => Boolean(isUnsaved(editor)) && editor.edit.base !== shownText(editor) && !isOwn(saveKey(editor), shownText(editor), editor.edit.base);
  const unsaved = Boolean(task) && editors.some(isUnsaved);
  useEffect(() => {
    const { openTask: shown } = getState();
    if (shown && Boolean(shown.unsaved) !== unsaved) dispatch({ openTask: { ...shown, unsaved } });
  }, [unsaved]);

  // T-543-13: the back button leads to where no task was open.
  const openTask = state?.openTask;
  useEffect(() => {
    if (taskId !== null && !openTask) close();
  }, [openTask, taskId]);

  useEffect(() => {
    if (opened?.focus) panelRef.current?.focus({ preventScroll: true });
  }, [opened]);

  // --- Fetch task when taskId changes ---
  useEffect(() => {
    if (!taskId || !project) return;
    // T-543-11: the back button or a link can change the project below the open
    // panel. The same number is another task there.
    if (opened?.project !== project) {
      close();
      return;
    }
    let cancelled = false;
    const controller = new AbortController();

    async function load() {
      try {
        const startedAt = Date.now();
        const read = await fetchTasksForProject(project, controller.signal);
        if (cancelled) return;
        const found = withoutOlder(read, project, startedAt, getTasks()).find((t) => t.id === taskId);
        if (!found) throw new Error('Task not found');
        // The topic is at the top; the latest activity must not scroll it away.
        if (found.design) stickToBottomRef.current = false;
        setTask(found);
        setLoading(false);
        for (const editor of editors) {
          const kept = taskText(editor.field, project, taskId);
          if (kept?.text === shownText(editor, found)) keepTaskText(editor.field, project, taskId, null); // saved by now
          else if (kept) editor.show({ ...kept, restored: true });
        }
      } catch (err) {
        if (cancelled || err?.kind === 'aborted') return;
        showToast('Failed to load: ' + err.message, 'danger');
        close();
      }
    }
    load();
    return () => {
      cancelled = true;
      controller.abort(new DOMException('Detail task changed', 'AbortError'));
    };
  }, [taskId, project, opened]);

  // T-295: keep the open panel in sync with live task state. The panel held
  // task as a one-shot snapshot, so an external/poll update (e.g. another
  // agent moving the task to review) moved the kanban card but left the panel
  // stale. Re-select from the live store by id on every appstate change.
  // `version` ticks on appstate:change; skip while an inline edit is in
  // progress so we never clobber what the user is typing.
  useEffect(() => {
    if (!taskId || isEditingTitle || isEditingDescription) return;
    const live = getTasks().find(t => t.id === taskId);
    if (!live) return;
    setTask(prev => {
      if (!prev) return prev; // initial load owns the first set
      // Cheap change check on the fields the panel renders.
      const same = prev.status === live.status && prev.priority === live.priority
        && prev.description === live.description && JSON.stringify(prev.tags || []) === JSON.stringify(live.tags || [])
        && prev.blocked === live.blocked && prev.workState === live.workState
        && JSON.stringify(prev.workStateDetails || null) === JSON.stringify(live.workStateDetails || null)
        && JSON.stringify(prev.stuckIndicator || null) === JSON.stringify(live.stuckIndicator || null)
        && JSON.stringify(prev.design || null) === JSON.stringify(live.design || null)
        && JSON.stringify(prev.designCheck || null) === JSON.stringify(live.designCheck || null)
        && prev.agent === live.agent
        && prev.routedAgent === live.routedAgent && prev.title === live.title
        && prev.specFile === live.specFile && prev.completed === live.completed
        && (prev.subtaskIds || []).join(',') === (live.subtaskIds || []).join(',');
      return same ? prev : { ...prev, ...live };
    });
  }, [version, taskId, isEditingTitle, isEditingDescription]);

  // T-564: texts of tasks that are not listed any more go with them. The one of the task
  // that is open here does when it is saved.
  const askedFor = useRef(new Set());
  useEffect(() => {
    if (!project) return;
    const listed = new Set(getTasks().map(t => t.id));
    for (const id of tasksWithTexts(project)) {
      const key = `${project}/${id}`;
      if (listed.has(id)) askedFor.current.delete(key);
      else if (!askedFor.current.has(key) && !(openedRef.current?.project === project && openedRef.current.id === id)) {
        askedFor.current.add(key);
        whereNow(project, id).then(to => to && textsGoAlong(project, id, to));
      }
    }
  }, [version, project, taskId]);

  // --- Load activity feed ---
  const loadActivity = useCallback(async () => {
    if (isAuthHalted() || !taskId || !project) return;
    try {
      // T-161-4: three parallel sources — comments (human utterances),
      // checkpoints (agent progress), and status events (claims / routes
      // / blocks / status transitions from the HZL event store). Each
      // stream is independent; if one 503s we still render the others.
      const [commentsResult, checkpointsResult, eventsResult] = await Promise.allSettled([
        apiFetch(`/projects/${project}/tasks/${taskId}/comments`),
        apiFetch(`/projects/${project}/tasks/${taskId}/checkpoints`),
        apiFetch(`/projects/${project}/tasks/${taskId}/events`),
      ]);
      if (isAuthHalted()) return;
      if (openedRef.current !== opened) return;

      if (
        commentsResult.status === 'rejected' ||
        checkpointsResult.status === 'rejected' ||
        eventsResult.status === 'rejected'
      ) {
        const err = commentsResult.reason || checkpointsResult.reason || eventsResult.reason;
        if (err?.message?.includes('503')) {
          setHzlAvailable(false);
        }
      }

      const comments = commentsResult.status === 'fulfilled'
        ? (Array.isArray(commentsResult.value?.comments) ? commentsResult.value.comments : [])
        : [];
      const checkpoints = checkpointsResult.status === 'fulfilled'
        ? (Array.isArray(checkpointsResult.value?.checkpoints) ? checkpointsResult.value.checkpoints : [])
        : [];
      const statusEvents = eventsResult.status === 'fulfilled'
        ? (Array.isArray(eventsResult.value?.events) ? eventsResult.value.events : [])
        : [];

      const merged = [
        ...comments.map((c) => ({ ...c, type: 'comment' })),
        ...checkpoints.map((c) => ({ ...c, type: 'checkpoint' })),
        ...statusEvents, // already carry { type: 'status', event, message, agent, timestamp }
      ].sort((a, b) => {
        const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
        const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
        return ta - tb;
      });
      setFeed(merged);
    } catch {
      // silently ignore poll errors
    }
  }, [authHalted, taskId, project, opened]);

  // Load activity once task is loaded, then poll every 12s
  useEffect(() => {
    if (!task || authHalted) {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      return undefined;
    }
    loadActivity();
    pollRef.current = setInterval(loadActivity, 12000);
    return () => { clearInterval(pollRef.current); };
  }, [authHalted, task, loadActivity]);

  // Scroll feed to bottom when new items arrive, but only if the user
  // was already near the bottom. Prevents the poll from hijacking a
  // deliberate scroll-up back to the latest entry.
  useEffect(() => {
    if (scrollRef.current && stickToBottomRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [feed, syntheticItems]);

  function handleScrollActivity(e) {
    const el = e.currentTarget;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickToBottomRef.current = atBottom;
  }

  // Close on Escape (but not while editing title). A header popover (Status/
  // Priority/WorkState) or the route popover takes precedence: this document
  // listener and Popover.jsx's own Escape listener both fire on the same
  // keydown, so without this guard the first Escape closed a popover AND the
  // whole panel at once (discovered while wiring T-452-2's WorkStatePopover —
  // it applied to Status/Priority already, just never had a keyboard-driven
  // test to surface it). First Escape closes only the popover; a second one
  // closes the panel.
  useEffect(() => {
    if (!isOpen) return;
    // T-543-13: the Escape that closes a dialog of the design section, or the one of
    // DiscussTopic, must not close the panel too, so who it belongs to is settled
    // before anybody acts on it.
    let forDialog = false;
    const settle = () => { forDialog = Boolean(designDialogOpen.current || getPortalRoot().querySelector('.design-discuss')); };
    const handler = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isEditingTitle || forDialog) return; // a field has taken it
      if (headerPopover.type || routePopover.open) {
        if (headerPopover.type) closeHeaderPopover();
        if (routePopover.open) closeRoutePopover();
        return;
      }
      if (hasUnsaved()) showToast(staysOpen(taskId), 'warn');
      else close();
    };
    document.addEventListener('keydown', settle, true);
    document.addEventListener('keydown', handler);
    return () => {
      document.removeEventListener('keydown', settle, true);
      document.removeEventListener('keydown', handler);
    };
  }, [isOpen, isEditingTitle, headerPopover.type, routePopover.open]);

  function close() {
    setTaskId(null);
    setTask(null);
    setFeed([]);
    setSyntheticItems([]);
    clearInterval(pollRef.current);
    resetPanelOverlays();
    if (getState().openTask) dispatch({ openTask: null });
    if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus({ preventScroll: true });
    returnFocusRef.current = null;
  }

  // For what runs after an answer: `opened` and `project` are those of the click.
  const isStillOpen = () => openedRef.current === opened;
  const showsSameTask = () => openedRef.current?.project === project && openedRef.current.id === taskId;
  const hasUnsaved = () => Boolean(getState().openTask?.unsaved); // as it is now, also after an answer
  function closeAfterAnswer() {
    if (isStillOpen() && !hasUnsaved()) close();
  }

  function addSyntheticItem(type, message) {
    if (!isStillOpen()) return;
    setSyntheticItems((prev) => [
      ...prev,
      { type, message, author: currentHumanAuthor(), timestamp: new Date().toISOString() },
    ]);
  }

  function syncPanelTask(nextTask) {
    if (!nextTask) return null;
    if (showsSameTask()) {
      setTask(nextTask);
      taskRef.current = nextTask;
    }
    boardOf(project).change(tasks => patchTask(tasks, nextTask.id, nextTask));
    return nextTask;
  }

  // T-554: some fields of the task, here and on the board. What changed otherwise since
  // the click stays, also when they are taken back.
  function changeTask(change) {
    if (showsSameTask() && taskRef.current) {
      const [next] = change([taskRef.current]);
      setTask(next);
      taskRef.current = next;
    }
    boardOf(project).change(change);
  }
  // T-562: what counts of an answer, see taskWrites.mjs, on top of what is shown by now.
  const takeAnswer = answer => changeTask(tasks => applyTaskResponse(tasks, answer));
  const withPatch = (t, patch) => tasks => patchTask(tasks, t.id, patch);
  const withoutPatch = (t, patch) => tasks => rollbackOptimisticFields(tasks, snapshotTask([t], t.id), patch);

  async function refreshSharedTasks() {
    const tasks = await refreshTasks(project);
    if (!showsSameTask()) return tasks;
    const current = taskRef.current;
    const fresh = current ? tasks?.find((x) => x.id === current.id) : null;
    if (fresh) {
      setTask(fresh);
      taskRef.current = fresh;
    }
    return tasks;
  }

  /** Changes these fields of the task on the server, and takes the answer over. */
  async function write(id, fields, path, options) {
    const sent = startWrite(project, id, fields);
    try {
      const res = await apiFetch(path, options);
      if (!res || res.error) throw new Error(res?.error || 'No answer');
      takeAnswer(sent.answered(res));
      return res;
    } catch (err) {
      sent.failed();
      throw err;
    }
  }
  const put = (id, body, more = []) => write(id, [...Object.keys(body), ...more], `/projects/${project}/tasks/${id}`, { method: 'PUT', body });

  async function syncActionResult(result) {
    if (!result?.ok) {
      const error = new Error(result?.error || 'Unknown error');
      if (result?.canonicalTask) error.canonicalTask = result.canonicalTask;
      throw error;
    }
    if (result.task) {
      const { task: { id, workState } } = result;
      takeAnswer(result.answer);
      if (workState) changeTask(tasks => tasks.map(entry => (entry.id === id ? normalizeTaskWorkState(entry) : entry)));
    } else await refreshSharedTasks();
  }

  // --- Action Handlers (optimistic updates) ---

  async function handleClaim() {
    const t = taskRef.current;
    if (!t) return;
    const agent = claimingAgent();
    try {
      await syncActionResult(await taskActions.claimTask(t.id));
      addSyntheticItem('status', `Task claimed by ${agent}`);
      showToast('Task claimed', 'success');
    } catch (err) {
      if (err.message?.includes('503') || err.message?.includes('HZL not enabled')) {
        setHzlAvailable(false);
      }
      showToast('Claim failed: ' + (err.message || 'Unknown error'), 'error');
    }
  }

  async function handleRelease() {
    const t = taskRef.current;
    if (!t) return;
    try {
      await syncActionResult(await taskActions.releaseTask(t.id));
      addSyntheticItem('status', 'Task released');
      showToast('Task released', 'success');
    } catch (err) {
      if (err.message?.includes('503') || err.message?.includes('HZL not enabled')) {
        setHzlAvailable(false);
      }
      showToast('Release failed: ' + (err.message || 'Unknown error'), 'error');
    }
  }

  // T-161-4: Steal. Same endpoint as claim; server allows re-claim only
  // when the previous lease has expired (see hzl-service.js#claimTask).
  async function handleSteal() {
    const t = taskRef.current;
    if (!t) return;
    const agent = claimingAgent();
    const oldAgent = t.agent;
    try {
      await syncActionResult(await taskActions.claimTask(t.id));
      addSyntheticItem('status', `Stolen by ${agent} (previous claim by ${oldAgent || 'unknown'})`);
      showToast('Task stolen', 'success');
    } catch (err) {
      showToast('Steal failed: ' + (err.message || 'Unknown error'), 'error');
    }
  }

  // T-543-13: what the server did with it is for the design section to say; also if
  // it was asked from a panel that is closed by now.
  async function saveDesign(design) {
    const t = taskRef.current;
    if (!t) return { ok: false, error: 'The task is not loaded.' };
    const result = await taskActions.updateDesign(t.id, design);
    if (result.ok) {
      await syncActionResult(result);
      // Its subtasks may show the topic of this task.
      if (t.subtaskIds?.length) refreshSharedTasks();
    }
    return result;
  }

  // The ways out of the panel (T-553). As with the back button, text that is not
  // saved keeps the panel open; nothing opens behind it, where nobody would see it.
  const unlessUnsaved = go => (...where) => {
    if (hasUnsaved()) showToast(staysOpen(taskId), 'warn');
    else go(...where);
  };

  // The topic opens where the panel was; the back button leads to both again.
  function openTopic(topic, element, options) {
    returnFocusRef.current = null;
    showTopic(opened.project, topic, element, options);
    close();
  }

  // T-161-4: status change via the Zone-1 picker. PUT /tasks/:id {status}.
  // Server auto-releases the claim when moving to review/done (Chunk 1),
  // so the old "Complete" button is retired — the picker does it now.
  async function handleStatusChange(newStatus) {
    const t = taskRef.current;
    if (!t || t.status === newStatus) return;
    const oldStatus = t.status;
    try {
      await syncActionResult(await taskActions.updateStatus(t.id, newStatus));
      addSyntheticItem('status', `Status: ${oldStatus} -> ${newStatus}`);
    } catch (err) {
      showToast('Status change failed: ' + (err.message || 'Unknown'), 'error');
    }
  }

  async function handlePriorityChange(newPriority) {
    const t = taskRef.current;
    if (!t || t.priority === newPriority) return;
    try {
      await syncActionResult(await taskActions.updatePriority(t.id, newPriority));
    } catch (err) {
      showToast('Priority change failed: ' + (err.message || 'Unknown'), 'error');
    }
  }

  async function handleWorkStateChange(nextWorkState, nextDetails) {
    const t = taskRef.current;
    if (!t) return false;
    try {
      const result = await taskActions.updateWorkState(t.id, nextWorkState, nextDetails);
      await syncActionResult(result);
      loadActivity();
      showToast(`Work state: ${nextWorkState}`, 'success');
      return result;
    } catch (err) {
      // Work-state mutations do not patch shared state optimistically. Re-select
      // the current shared value instead of restoring this handler's stale
      // snapshot; a newer external state may have arrived while the PUT was
      // pending.
      const current = getTasks().find((candidate) => candidate.id === t.id);
      const canonicalTask = current || err?.canonicalTask;
      if (current) syncPanelTask(current);
      if (canonicalTask) err.canonicalTask = normalizeTaskWorkState(canonicalTask);
      showToast('Work-state update failed: ' + (err.message || 'Unknown'), 'error');
      throw err;
    }
  }

  async function handleStuckIndicatorAction(action, indicator) {
    const t = taskRef.current;
    if (!t || busyStuckAction) return false;
    // Project-scoped task list responses do not repeat the project name. Add
    // the authoritative panel context for exact action-route validation; the
    // builder must derive its expected path from this passed task identity.
    const request = buildStuckIndicatorActionRequest({ ...t, project }, indicator, action);
    if (!request) return false;
    setBusyStuckAction(action);
    try {
      const result = await taskActions.runTransientIndicatorAction(t.id, request);
      await syncActionResult(result);
      loadActivity();
      return result;
    } catch (err) {
      const current = getTasks().find((candidate) => candidate.id === t.id);
      if (current) syncPanelTask(current);
      showToast(`${action === 'retry' ? 'Retry' : 'Clear'} failed: ${err.message || 'Unknown'}`, 'error');
      throw err;
    } finally {
      setBusyStuckAction(null);
    }
  }

  function openHeaderPopover(e, type) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    headerPopoverTriggerRef.current = e.currentTarget;
    // T-454-5: measured once per open, same as `rect` above — Status/Priority
    // ignore it (WorkStatePopover is the only consumer), so their popovers
    // still position exactly as before.
    const panelWidth = panelRef.current?.getBoundingClientRect().width || null;
    setHeaderPopover({ type, rect, panelWidth });
  }
  // T-452-2: restores focus to whichever chip/pill opened the popover
  // (Status, Priority, WorkState) — Escape-to-close and click-outside both
  // route through here via Popover.jsx's onClose. Matches the focus-return
  // pattern ActiveAgentsBar.jsx already established for its own popovers.
  function closeHeaderPopover() {
    setHeaderPopover({ type: null, rect: null, panelWidth: null });
    headerPopoverTriggerRef.current?.focus?.();
    headerPopoverTriggerRef.current = null;
  }

  // T-161-4 Zone 2 handlers

  function openRoutePopover(e) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setRoutePopover({ open: true, rect });
  }
  function closeRoutePopover() {
    setRoutePopover({ open: false, rect: null });
  }
  async function handleRoute(targetAgent) {
    const t = taskRef.current;
    if (!t) return;
    closeRoutePopover();
    try {
      await syncActionResult(await taskActions.routeTask(t.id, targetAgent));
      // The HZL event store emits a task_updated event with the new
      // routedAgent value; loadActivity picks it up on the next poll
      // so no local synthetic is needed. Trigger a refresh now for
      // immediate feedback instead of waiting 12s.
      loadActivity();
    } catch (err) {
      changeTask(withoutPatch(t, { routedAgent: targetAgent || null }));
      showToast('Route failed: ' + (err.message || 'Unknown'), 'error');
    }
  }

  async function handleReviewException() {
    const t = taskRef.current;
    if (!t || t.exceptionReview?.status !== 'pending' || reviewingException) return;
    setReviewingException(true);
    try {
      const result = await write(t.id, ['exceptionReview'], `/projects/${project}/tasks/${t.id}/exception-review`, { method: 'POST' });
      if (!result.task) throw new Error('Review response did not include a task');
      showToast(`Exception review recorded for ${t.id}`, 'success');
    } catch (err) {
      showToast('Exception review failed: ' + (err.message || 'Unknown'), 'error');
    } finally {
      setReviewingException(false);
    }
  }

  // T-449-5: structureReview's one-way pending -> reviewed action mirrors
  // handleReviewException exactly — same shape, different endpoint — with
  // no human-confirmation step, which is the entire point of the T-449
  // rollback: FlowBoard checks form, never who agreed to it.
  async function handleReviewStructure() {
    const t = taskRef.current;
    if (!t || t.structureReview?.status !== 'pending' || reviewingStructure) return;
    setReviewingStructure(true);
    try {
      const result = await write(t.id, ['structureReview'], `/projects/${project}/tasks/${t.id}/structure-review`, { method: 'POST' });
      if (!result.task) throw new Error('Review response did not include a task');
      showToast(`Structure review recorded for ${t.id}`, 'success');
    } catch (err) {
      showToast('Structure review failed: ' + (err.message || 'Unknown'), 'error');
    } finally {
      setReviewingStructure(false);
    }
  }

  // Spec actions — mirror the TaskCard behaviour: if spec exists, open it;
  // if not, POST to create one and then open. In both cases the panel
  // closes once the spec opens, because the user's focus is moving to
  // the Files view anyway.
  function handleOpenSpec() {
    const t = taskRef.current;
    if (t && t.specFile) {
      dispatch({ pendingSpecFromPanel: true });
      openSpec(t.specFile, t.id);
      close();
    }
  }
  async function handleCreateSpec() {
    const t = taskRef.current;
    if (!t) return;
    try {
      const res = await apiFetch(`/projects/${project}/specs/${t.id}`, { method: 'POST' });
      if (res?.ok && res.specFile) {
        changeTask(withPatch(t, { specFile: res.specFile, specExists: true }));
        showToast(`Spec created for ${t.id}`, 'success');
        if (!isStillOpen() || hasUnsaved()) return;
        dispatch({ pendingSpecFromPanel: true });
        openSpec(res.specFile, t.id);
        close();
      }
    } catch (err) {
      showToast('Failed to create spec: ' + (err.message || 'Unknown'), 'error');
    }
  }

  // Archive — available for any status in the Panel (the card only
  // shows Archive on done tasks). HZL's server-side rule is strict:
  // only tasks already in `done` can transition to `archived`. To keep
  // the UX promise "archive from any status", we chain — set done
  // first (auto-releases any active claim), then archive.
  async function confirmArchive() {
    const t = taskRef.current;
    if (!t) return;
    setArchiveConfirmOpen(false);
    try {
      // T-564: the panel can be behind, so the server says what the task is now. It refuses
      // to archive with a subtask that is not done, and only after the task was set to done.
      const tasks = await fetchTasksForProject(project);
      const now = tasks.find(task => task.id === t.id);
      if (!now) throw new Error('Task not found');
      const open = tasks.filter(task => now.subtaskIds?.includes(task.id) && !['done', 'archived'].includes(task.status));
      if (open.length) throw new Error(`Cannot archive: ${open.length} subtask(s) not done (${open.map(task => task.id).join(', ')})`);
      // `done` is only the way there: a task that was given up was not completed (T-560).
      const finished = ['done', 'review', 'archived'].includes(now.status);
      if (!['done', 'archived'].includes(now.status)) {
        // T-186: archive-from-review must approve first (review -> done is
        // sensitive). Other non-done sources still chain via PUT.
        if (now.status === 'review') {
          await write(t.id, ['status', ...OF_STATUS], `/projects/${project}/tasks/${t.id}/approve`, {
            method: 'POST',
            body: { actor: window.appState?.agentId || 'human' },
          });
        } else await put(t.id, { status: 'done' }, OF_STATUS);
      }
      try {
        await put(t.id, { status: 'archived', ...(finished ? {} : { completed: null }) }, OF_STATUS);
      } catch (err) {
        // Or it would count as completed. The message is about the archiving.
        if (!finished) await put(t.id, { status: now.status, adminOverride: true, reason: 'It could not be archived' }, OF_STATUS).catch(() => {});
        throw err;
      }
      showToast(`${t.id} archived`, 'success');
      closeAfterAnswer();
    } catch (err) {
      showToast('Archive failed: ' + (err.message || 'Unknown'), 'error');
    }
  }

  // Restore from archive — set status back to `done`. HZL auto-
  // restores child tasks. From `done` the user can move the task
  // anywhere via the Status-Picker.
  async function handleRestoreArchive() {
    const t = taskRef.current;
    if (!t) return;
    try {
      await put(t.id, { status: 'done' }, OF_STATUS);
      showToast(`${t.id} restored`, 'success');
      closeAfterAnswer();
    } catch (err) {
      showToast('Restore failed: ' + (err.message || 'Unknown'), 'error');
    }
  }

  // Delete — soft delete → Trash.
  async function handleTrashTask() {
    const t = taskRef.current;
    if (!t) return;
    try {
      await put(t.id, { trashedAt: new Date().toISOString() });
      showToast(`${t.id} moved to Trash`, 'success');
      closeAfterAnswer();
    } catch (err) {
      showToast('Delete failed: ' + (err.message || 'Unknown'), 'error');
    }
  }

  // --- Title and description, edited in place ---
  const savingOf = editor => textSaves.get(saveKey(editor)) || null;
  function type(editor, text) {
    const next = { ...editor.at.current, text };
    editor.show(next);
    keepTaskText(editor.field, project, taskId, next);
  }
  function startEditing(editor) {
    if (loading || !task) return;
    // T-562: a look for changes can have brought the text from before the save back.
    const text = savingOf(editor)?.text ?? shownText(editor);
    if (text !== shownText(editor)) changeTask(withPatch(task, { [editor.field]: text }));
    editor.show({ text, base: text });
  }
  function stopEditing(editor) {
    editor.show(null);
    keepTaskText(editor.field, project, taskId, savingOf(editor)); // that has no answer yet
  }

  /** `over`: also if somebody else changed it, over what is shown of that. */
  async function saveText(editor, { over = false } = {}) {
    const { field } = editor;
    const t = taskRef.current;
    const edit = editor.at.current;
    if (!t || !edit) return;
    const text = field === 'title' ? edit.text.trim() : edit.text;
    const shown = shownText(editor, t);
    if (text === edit.base || text === shown || (field === 'title' && !text)) {
      stopEditing(editor);
      return;
    }
    if (!over && isOutdated(editor)) return; // the notice beside it says why
    const base = shown;
    const patch = { [field]: text };
    // Until the server has it, it stays with the task: the panel can be closed by then.
    keepTaskText(field, project, t.id, { text, base });
    editor.show(null);
    changeTask(withPatch(t, patch));

    const key = saveKey(editor);
    const before = textSaves.get(key)?.ended;
    const sent = startWrite(project, t.id, [field]);
    let known = base; // what the server had last, without changes of others
    const save = (async () => {
      known = (await before) ?? base; // one after the other, or the older text could arrive last
      const path = `/projects/${project}/tasks/${t.id}`;
      const read = async () => (await apiFetch(path)).task;
      const now = await read();
      let found = now[field] || ''; // as it is written there, for `expected`
      if (lines(found) === text) return { task: now }; // an earlier attempt whose answer was lost
      for (;;) {
        const seen = lines(found);
        if (seen !== known && seen !== base && !isOwn(key, seen, base)) throw Object.assign(new Error('it was changed meanwhile'), { found });
        try {
          // T-566: refused if it is another text by then, also when this arrives much later.
          const res = await apiFetch(path, { method: 'PUT', body: { ...patch, expected: { [field]: found } } });
          if (!res || res.error) throw new Error(res?.error || 'No answer');
          return res;
        } catch (err) {
          const refused = err.status >= 400 && err.status < 500;
          if (!refused) unclear.set(key, [...unclear.get(key) || [], { text, over: seen }]);
          const after = await read().catch(() => null); // it can have been written all the same
          const there = after && (after[field] || '');
          if (after && lines(there) === text) return { task: after };
          if (err.code === 'TASK_TEXT_CHANGED') {
            // An own text that was late got there since it was read: over that one.
            if (after && there !== found && isOwn(key, lines(there), base)) { found = there; continue; }
            err.message = 'it was changed meanwhile';
          }
          throw after ? Object.assign(err, { found: there }) : err;
        }
      }
    })();
    const ended = save.then(() => text, () => known);
    textSaves.set(key, { ended, text, base });
    ended.then(() => { if (textSaves.get(key)?.ended === ended) textSaves.delete(key); });

    const name = field === 'title' ? 'Title' : 'Description';
    try {
      takeAnswer(sent.answered(await save));
      unclear.delete(key); // whatever is still on its way expects an older text
      // What was typed since then stays.
      const kept = taskText(field, project, t.id);
      const since = edit => madeFrom(madeFrom(edit, base, text), known, text);
      keepTaskText(field, project, t.id, kept?.text === text ? null : since(kept));
      const open = showsSameTask() && editor.at.current;
      if (open) editor.show(open.text === text && open.base !== text ? null : since(open));
      if (field === 'title') showToast('Task title updated', 'success');
      try { window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light'); } catch {}
    } catch (err) {
      sent.failed();
      const to = err.status === 404 && await whereNow(project, t.id);
      if (to) {
        textsGoAlong(project, t.id, to);
        if (!showsSameTask()) return;
        editors.forEach(editor => editor.show(null));
        // Its panel has the text in the field.
        if (to.project === getState().viewedProject) window.openTaskDetail(to.id);
        else close();
        return;
      }
      // The text that was not saved, or what was made from it since.
      const typed = taskText(field, project, t.id);
      const left = typed && typed.text !== text ? madeFrom(typed, text, known) : { text, base: known };
      keepTaskText(field, project, t.id, left);
      if ((textSaves.get(key)?.ended ?? ended) !== ended) { // a newer text is on its way and shown
        if (showsSameTask() && editor.at.current) editor.show(madeFrom(editor.at.current, text, known));
        return;
      }
      changeTask(withoutPatch({ ...t, [field]: known }, patch));
      if (err.found !== undefined) changeTask(withPatch(t, { [field]: err.found }));
      if (showsSameTask()) editor.show({ ...left, restored: true });
      showToast(`${name} ${field === 'title' ? 'update' : 'save'} failed: ${err.message || 'Unknown error'}${showsSameTask() ? '' : `. Your text is kept with ${t.id}`}`, 'error');
    }
  }

  function autoResizeTitleTextarea() {
    const ta = titleTextareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
  }
  useLayoutEffect(autoResizeTitleTextarea, [editTitle, loading]);

  function handleTitleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      saveText(titleEditor);
    }
  }

  // --- Comment submission ---
  async function handleSubmitComment() {
    const text = comment.trim();
    if (!text || !taskId) return;
    setSubmitting(true);
    try {
      const result = await apiFetch(`/projects/${project}/tasks/${taskId}/comment`, {
        method: 'POST',
        body: { message: text, author: currentHumanAuthor() },
      });
      if (!result?.error) {
        // Also after closing: the text must not wait at the next task. What was typed
        // since then stays.
        setComment(before => (before.trim() === text ? '' : before));
        showToast('Comment sent', 'success');
        loadActivity();
      } else {
        showToast('Failed to send comment', 'danger');
      }
    } catch {
      showToast('Network error', 'danger');
    } finally {
      setSubmitting(false);
    }
  }

  function handleCommentKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmitComment();
    }
  }

  // T-311: tag editor — same optimistic PUT pattern as the description.
  // milestone:<name> tags drive the overview milestones widget.
  async function saveTags(nextTags) {
    const t = taskRef.current;
    if (!t) return;
    const patch = { tags: nextTags };
    changeTask(withPatch(t, patch));
    try {
      await put(t.id, patch);
    } catch (err) {
      changeTask(withoutPatch(t, patch));
      showToast('Saving tags failed: ' + (err.message || 'Unknown'), 'error');
    }
  }
  function addTag() {
    const tag = newTag.trim();
    setNewTag('');
    setIsAddingTag(false);
    if (!tag) return;
    const current = taskRef.current?.tags || [];
    if (current.includes(tag)) return;
    saveTags([...current, tag]);
  }
  function removeTag(tag) {
    const current = taskRef.current?.tags || [];
    saveTags(current.filter(x => x !== tag));
  }

  // Navigate the panel to another task (used by Back-to-Parent and
  // the Subtasks list). Reuses the existing window.openTaskDetail bridge
  // so the panel transitions cleanly.
  function navigateToTask(id) {
    if (id && window.openTaskDetail) window.openTaskDetail(id);
  }

  // The row that was selected goes with the task: the keyboard goes on in the panel.
  function openWaitedFor(id) {
    navigateToTask(id);
    panelRef.current?.focus({ preventScroll: true });
  }

  // --- Render ---
  if (!isOpen) return null;

  const allFeedItems = [
    ...feed,
    ...syntheticItems,
  ].sort((a, b) => {
    const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
    const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
    return ta - tb;
  });
  const taskProgress = taskProgressFor(task, allFeedItems);
  // T-452-1: canonical work state backing the combo chip's state half and
  // the quiet detail line beneath the rail. `working` intentionally carries
  // no visible detail — see WorkStateChip.jsx.
  const normalizedWork = task ? normalizeTaskWorkState(task) : null;
  const workState = normalizedWork?.workState || 'working';
  const workStateDetailText = workState === 'waiting'
    ? normalizedWork?.workStateDetails?.waitingFor
    : workState === 'blocked' || workState === 'paused'
      ? normalizedWork?.workStateDetails?.reason
      : null;

  // T-543-29: tasks it waits for are one line to unfold. A text that names none stays as it is.
  const waits = workState === 'waiting'
    ? waitsFor(workStateDetailText, getTasks(), { project, projects: (state?.projects || []).map(({ name }) => name) })
    : null;

  return createPortal(
    <>
      {/* Overlay */}
      <div
        onClick={unlessUnsaved(close)}
        className="fixed inset-0 z-[1500] bg-black/50 backdrop-blur-[2px] transition-opacity duration-300"
      />

      {/* Panel */}
      <div ref={panelRef} data-detail-panel="true" tabIndex={-1} className="outline-none fixed top-0 right-0 z-[1600] h-full w-full max-w-[480px] bg-card border-l border-border shadow-[-4px_0_24px_rgba(0,0,0,0.3)] flex flex-col animate-slide-in-right">
        {/* Header */}
        <div className="px-5 pt-5 pb-3 border-b border-border">
          <div className="flex justify-between items-start mb-3">
            <span className="font-mono text-xs text-muted">{taskId}</span>
            <button
              onClick={unlessUnsaved(close)}
              aria-label="Close"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted hover:text-text hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
          {loading ? (
            <h2 className="m-0 text-lg leading-tight text-text-strong font-semibold">Loading...</h2>
          ) : isEditingTitle ? (
            // Leaving the field and its buttons saves, Escape gives the title up in all of them.
            <div
              onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) saveText(titleEditor); }}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); stopEditing(titleEditor); } }}
            >
              <textarea
                ref={titleTextareaRef}
                value={editTitle}
                onChange={(e) => type(titleEditor, e.target.value)}
                onKeyDown={handleTitleKeyDown}
                maxLength={128}
                rows={1}
                aria-label="Title"
                autoFocus={!titleEditor.edit.restored}
                onFocus={(e) => { if (!titleEditor.edit.restored) e.target.select(); }}
                className="w-full m-0 p-0 text-lg leading-tight text-text-strong font-semibold bg-transparent border-0 border-b-2 border-accent outline-none resize-none overflow-hidden"
              />
              <div className={`text-xs mt-1 ${editTitle.length >= 120 ? 'text-red-400' : 'text-muted'}`}>
                {editTitle.length}/128 characters
              </div>
              {isOutdated(titleEditor) && (
                <div role="alert" className="text-xs mt-1 text-warn">
                  Changed meanwhile, it is “{shownText(titleEditor)}” now. Your title is still here, and nothing was replaced.
                </div>
              )}
              {(isOutdated(titleEditor) || titleEditor.edit.restored) && (
                // The field keeps the focus: leaving it saves, and closes the keyboard of a phone below the finger.
                <div className="flex flex-wrap justify-end gap-2 mt-2" onMouseDown={e => e.preventDefault()}>
                  <Button size="xs" variant="ghost" className="min-h-[44px]" onClick={() => stopEditing(titleEditor)}>Cancel</Button>
                  {isOutdated(titleEditor) && <Button size="xs" variant="accent" className="min-h-[44px]" disabled={!editTitle.trim()} onClick={() => saveText(titleEditor, { over: true })}>Overwrite with my title</Button>}
                </div>
              )}
            </div>
          ) : (
            <h2
              className="m-0 text-lg leading-tight text-text-strong font-semibold cursor-pointer hover:opacity-80 transition-opacity"
              onClick={() => startEditing(titleEditor)}
              title="Click to edit title"
            >
              {task?.title || 'Task Title'}
            </h2>
          )}

          {/* T-161-4 Zone 1 — Status Rail. Status + Priority pickers are
              always visible for non-trashed tasks so the user can restore
              archived/done tasks by changing the status. The agent+workstate
              combo chip (T-452-1) only renders its agent half for active
              tasks; the state half follows showStatusRail like the old
              WorkStatePicker did, so archived/done tasks keep it too. */}
          {task && hzlAvailable && showStatusRail(task) && (
            <div className="flex items-center gap-2 mt-4 flex-wrap">
              <Tooltip content="Change status">
                <button
                  type="button"
                  className={`${CHIP_BTN_BASE} bg-secondary text-text border-border hover:bg-bg-hover`}
                  onClick={(e) => openHeaderPopover(e, 'status')}
                  aria-label="Change status"
                >
                  <span className={`inline-block w-2 h-2 rounded-full status-dot-${task.status}`} />
                  <span>{STATUS_LABELS[task.status] || task.status}</span>
                  <ChevronDown size={11} />
                </button>
              </Tooltip>
              {task.priority && (
                <PriorityPill
                  priority={task.priority}
                  onClick={(e) => openHeaderPopover(e, 'priority')}
                />
              )}
              {/* T-452-1 combo chip: Agent-Avatar + Agentname | divider |
                  state icon + word. Replaces the old always-visible
                  four-field WorkStatePicker box. Two click targets live in
                  here: the agent half keeps ClaimStateLine's existing
                  claim/release/steal actions untouched; the state half opens
                  the WorkState popover (T-452-2 — see openHeaderPopover /
                  closeHeaderPopover and the WorkStatePopover render below,
                  same headerPopover + Popover.jsx mechanism as Status/
                  Priority).

                  Rendered only when it carries information. showStatusRail is
                  true for every non-trashed task, but showClaimLine is false
                  for done/archived — without this guard those tasks (the bulk
                  of a mature board) would show an empty bordered pill holding
                  nothing but a bare chevron, because `working` is invisible by
                  spec. A terminal task in `working` has no execution state
                  worth stating; one that is still blocked/waiting/paused keeps
                  the chip, so the state never becomes unreachable. */}
              {(showClaimLine(task) || workState !== 'working') && (
              <div className="inline-flex items-stretch rounded-full border border-solid border-border bg-secondary overflow-hidden">
                {showClaimLine(task) && (
                  // Left padding always equals the vertical padding, so
                  // whatever starts this pill shares a centre with its left
                  // cap. That holds for both cases, which is why there is no
                  // longer a distinction: the AgentChip is a 24px circle
                  // (30px inner height, cap radius 15, avatar radius 12 → 3px),
                  // and the unclaimed "Claim" button is `h-[22px] rounded-full`
                  // (28px inner, cap radius 14, button radius 11 → 3px too).
                  // T-455 treated the button as a straight text edge wanting
                  // 8px; it is round like everything else here, and the extra
                  // five pixels read as the content sitting off-centre in an
                  // oblong. The right edge is not this div's problem — a
                  // divider and WorkStateChip always follow — so pr-2 stays.
                  <div className="flex items-center pl-[3px] pr-2 py-[3px]">
                    <ClaimStateLine
                      task={task}
                      currentAgent={claimingAgent()}
                      onClaim={handleClaim}
                      onRelease={handleRelease}
                      onSteal={handleSteal}
                      staleThresholdMinutes={staleThresholdMinutes}
                    />
                  </div>
                )}
                {showClaimLine(task) && (
                  <span className="w-px self-stretch bg-border" aria-hidden="true" />
                )}
                <WorkStateChip
                  workState={workState}
                  onClick={(e) => openHeaderPopover(e, 'workState')}
                />
              </div>
              )}
              {task.status === 'archived' && (
                <span className="text-[10px] uppercase tracking-wider text-muted ml-auto">
                  Archived — change status to restore
                </span>
              )}
            </div>
          )}
          {/* Quiet, read-only detail line beneath the rail — never inside
              the chip, never an input field (T-452-1). `waitingFor` for
              `waiting`, `reason` for `blocked`/`paused`; nothing for
              `working`. Editing happens via the WorkStatePopover opened from
              the chip's state half — one question for waiting/blocked, no
              question for paused/active (T-452-2/T-452-3). */}
          {waits && <WaitsFor key={opened?.key} waits={waits} text={workStateDetailText} labels={{ ...STATUS_LABELS, archived: 'Archived' }} onOpenTask={unlessUnsaved(openWaitedFor)} />}
          {workStateDetailText && !waits && (
            <div className="mt-1.5 text-[11px] text-muted truncate" title={workStateDetailText}>
              {workStateDetailText}
            </div>
          )}
          {taskProgress !== null && (
            <div className="mt-3 rounded-md border border-border bg-bg-accent px-3 py-2">
              <div className="flex items-center justify-between gap-3 mb-1.5">
                <span className="text-[10px] uppercase tracking-wider text-muted font-semibold">Progress</span>
                <span className="font-mono text-[11px] text-text-strong">{taskProgress}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-bg-hover overflow-hidden">
                <div className="h-full bg-danger" style={{ width: `${taskProgress}%` }} />
              </div>
            </div>
          )}
          {/* T-452-8: single merged attention banner — the former Zone-1
              AttentionWarning (T-452-4, client-computed via computeHealth)
              and the former Zone-4 StuckIndicator (backend-driven,
              deleted) said the same thing twice after a restart. This one
              is sourced exclusively from task.stuckIndicator (see
              AttentionWarning.jsx for why no computeHealth fallback), and
              its "x" calls the backend-supplied `clear` descriptor through
              the same handleStuckIndicatorAction/buildStuckIndicatorActionRequest
              path Zone 4 used to own. See AttentionWarning.jsx for the
              "no action buttons" / "never a client-only dismiss" rules. */}
          {task && (
            <AttentionWarning
              task={task}
              project={project}
              onDismiss={(indicator) => handleStuckIndicatorAction('clear', indicator)}
              busy={busyStuckAction === 'clear'}
            />
          )}
          {/* T-449-5: exceptionReview and structureReview are different
              facts (a validated creation-policy exception vs. a
              task-discipline form check) and keep their own row + action,
              each hitting its own one-way review endpoint — folding them
              into one row would lose which one a "Mark reviewed" click
              actually clears. But they share one wrapper instead of two
              independent top-level banners: T-452-8 already taught this
              project that two boxes about "something needs a look" stacked
              in Zone 1 read as one redundant signal. Severity still differs
              per row: exceptionReview keeps the amber/warn treatment (a
              human validated an exception, worth noticing); structureReview
              uses the same neutral border+bg-accent card already used for
              the Progress indicator above — it is explicitly never a
              rejection (see task-discipline.js/spec T-449), so it does not
              get the amber "human must act" color reserved for a genuine
              attention signal. */}
          {(task?.exceptionReview?.status === 'pending' || task?.structureReview?.status === 'pending') && (
            <div className="mt-3 flex flex-col gap-2">
              {task.exceptionReview?.status === 'pending' && (
                <div className="rounded-md border border-warn bg-warn-subtle px-3 py-2" data-exception-review="pending">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-warn font-semibold">Exception review pending</div>
                      <div className="text-xs text-muted mt-1">
                        {task.creationAudit?.exception || 'Validated exception'} · {task.creationAudit?.origin || 'server policy'}
                      </div>
                    </div>
                    <Button size="xs" variant="accent" onClick={handleReviewException} disabled={reviewingException}>
                      {reviewingException ? 'Reviewing…' : 'Mark reviewed'}
                    </Button>
                  </div>
                </div>
              )}
              {task.structureReview?.status === 'pending' && (
                <div className="rounded-md border border-border bg-bg-accent px-3 py-2" data-structure-review="pending">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted font-semibold">Structure flagged</div>
                      <div className="text-xs text-muted mt-1">
                        {describeStructureReasons(task.structureReview.reasons)}
                      </div>
                    </div>
                    <Button size="xs" variant="secondary" onClick={handleReviewStructure} disabled={reviewingStructure}>
                      {reviewingStructure ? 'Reviewing…' : 'Mark reviewed'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
          {/* Shared popover for Status and Priority pickers */}
          <Popover
            open={headerPopover.type === 'status'}
            onClose={closeHeaderPopover}
            anchorRect={headerPopover.rect}
          >
            {statusOptionsFor(task).map((s) => (
              <Popover.Option
                key={s}
                onClick={() => { handleStatusChange(s); closeHeaderPopover(); }}
              >
                <span className="flex items-center gap-2">
                  <span className={`inline-block w-2 h-2 rounded-full status-dot-${s}`} />
                  <span>{s === 'archived' ? 'Archived' : STATUS_LABELS[s]}</span>
                </span>
              </Popover.Option>
            ))}
          </Popover>
          <Popover
            open={headerPopover.type === 'priority'}
            onClose={closeHeaderPopover}
            anchorRect={headerPopover.rect}
          >
            {/* Horizontal 3-pill layout — identical to the card's
                priority popover (see TaskCard render). */}
            <div className="flex gap-1 p-1.5">
              {['low', 'medium', 'high'].map((p) => (
                <PriorityPill
                  key={p}
                  priority={p}
                  onClick={() => { handlePriorityChange(p); closeHeaderPopover(); }}
                  className={p !== task?.priority ? 'opacity-50 hover:opacity-100' : ''}
                />
              ))}
            </div>
          </Popover>
          {/* T-452-2/T-452-3: third instance of the headerPopover +
              Popover.jsx pattern, opened from the combo chip's state half.
              Owns its own two-step list/question flow — see
              WorkStatePopover.jsx. */}
          <WorkStatePopover
            open={headerPopover.type === 'workState'}
            anchorRect={headerPopover.rect}
            panelWidth={headerPopover.panelWidth}
            onClose={closeHeaderPopover}
            task={task}
            onChange={handleWorkStateChange}
          />
        </div>

        {/* T-161-4 Zone 2 — Quick Actions: Route / Spec on the
            left, Archive / Delete on the right. Only rendered for
            non-trashed tasks; trashed tasks (opened from the Trash panel
            or via direct link) shouldn't expose these admin actions. */}
        {task && hzlAvailable && !task.trashedAt && (
          <div className="flex items-center justify-between px-4 py-2 border-b border-border">
            <div className="flex items-center gap-1">
              {/* Route */}
              <Tooltip content={task.routedAgent ? `Routed to ${task.routedAgent}` : 'Route to agent'}>
                <button
                  type="button"
                  onClick={openRoutePopover}
                  className={[
                    ICON_BTN_BASE,
                    task.routedAgent
                      ? 'text-accent bg-accent-subtle border-accent-subtle hover:brightness-125'
                      : 'border-transparent bg-transparent text-muted hover:text-text hover:bg-bg-hover',
                  ].join(' ')}
                  aria-label="Route to agent"
                >
                  <UserPlus size={14} />
                </button>
              </Tooltip>
              {/* Spec — when a spec is linked, the button gets the same
                  accent-tinted treatment as the card's spec-badge so the
                  two surfaces stay visually consistent. */}
              <Tooltip content={task.specFile && task.specExists !== false ? 'Open spec' : 'Create spec'}>
                <button
                  type="button"
                  onClick={unlessUnsaved(task.specFile && task.specExists !== false ? handleOpenSpec : handleCreateSpec)}
                  className={[
                    ICON_BTN_BASE,
                    task.specFile && task.specExists !== false
                      ? 'text-accent bg-accent-subtle border-accent-subtle hover:brightness-125'
                      : 'border-transparent bg-transparent text-muted hover:text-text hover:bg-bg-hover',
                  ].join(' ')}
                  aria-label={task.specFile && task.specExists !== false ? 'Open spec' : 'Create spec'}
                >
                  {task.specFile && task.specExists !== false ? <FileText size={14} /> : <FilePlus size={14} />}
                </button>
              </Tooltip>
            </div>
            <div className="flex items-center gap-1">
              {/* Archive / Restore — the button flips to Restore when the
                  task is already archived, so the user has a clear way out. */}
              {task.status === 'archived' ? (
                <Tooltip content="Restore from archive">
                  <button
                    type="button"
                    onClick={unlessUnsaved(handleRestoreArchive)}
                    className={`${ICON_BTN_BASE} border-transparent bg-transparent text-muted hover:text-ok hover:bg-ok-subtle`}
                    aria-label="Restore from archive"
                  >
                    <RotateCcw size={14} />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip content="Archive task">
                  <button
                    type="button"
                    onClick={unlessUnsaved(() => setArchiveConfirmOpen(true))}
                    className={`${ICON_BTN_BASE} border-transparent bg-transparent text-muted hover:text-warn hover:bg-warn-subtle`}
                    aria-label="Archive task"
                  >
                    <ArchiveIcon size={14} />
                  </button>
                </Tooltip>
              )}
              {/* Move / re-parent (T-302) */}
              <Tooltip content="Move / change parent">
                <button
                  type="button"
                  onClick={unlessUnsaved(() => setMoveModalOpen(true))}
                  className={`${ICON_BTN_BASE} border-transparent bg-transparent text-muted hover:text-text hover:bg-bg-hover`}
                  aria-label="Move task or change parent"
                >
                  <FolderInput size={14} />
                </button>
              </Tooltip>
              {/* Delete — soft to Trash */}
              <Tooltip content="Move to Trash">
                <button
                  type="button"
                  onClick={unlessUnsaved(handleTrashTask)}
                  className={`${ICON_BTN_BASE} border-transparent bg-transparent text-muted hover:text-danger hover:bg-danger-subtle`}
                  aria-label="Delete task"
                >
                  <Trash2 size={14} />
                </button>
              </Tooltip>
            </div>
          </div>
        )}

        <MoveTaskModal
          open={moveModalOpen}
          onClose={() => setMoveModalOpen(false)}
          task={task}
          project={project}
          projects={state?.projects || []}
          onDone={({ type, task: result, toProject }) => {
            if (!isStillOpen()) {
              refreshTasks(project); // nobody is taken anywhere, but the board is right
              return;
            }
            close();
            if (type === 'move' && toProject) {
              viewProject(toProject); // project switch reloads the board
            } else if (type === 'reparent') {
              // Same-project reparent changes parent/child links on both the task
              // and its old/new parent — refetch so the board reflects it
              // immediately instead of waiting for the next poll (T-355).
              refreshTasks(project);
            }
            goToTask(result.id);
          }}
        />

        {/* Route popover — lives here (outside the header) so it anchors
            to the Route button in Zone 2.

            T-455-3: `state.agents` is every agent ever registered — 1091 on
            the live instance, nearly all of them idle registrations from
            months-old one-off subagents. buildRoutableAgentRows filters to
            the same "still live" test the backend's own idle-expiry already
            uses (see its doc comment in utils/activeAgents.js for why this
            doesn't duplicate AGENT_IDLE_TTL_HOURS), and sorts agents active
            on this project first. `getTasks()` is the currently loaded
            project's tasks — the same live-data source every other render
            in this component already reads claims from. */}
        <Popover open={routePopover.open} onClose={closeRoutePopover} anchorRect={routePopover.rect}>
          {(() => {
            const allAgents = state?.agents || [];
            const routableAgents = buildRoutableAgentRows({
              agents: allAgents,
              tasks: getTasks(),
              viewedProject: project,
            });
            return (
              <>
                {routableAgents.map((a) => (
                  <Popover.Option key={a.agent_id} onClick={() => handleRoute(a.agent_id)}>
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-xs">@{a.agent_id}</span>
                      {a.active_project && <span className="text-[10px] text-muted">on {a.active_project}</span>}
                    </span>
                  </Popover.Option>
                ))}
                {routableAgents.length === 0 && (
                  <Popover.Option onClick={closeRoutePopover}>
                    <span className="text-xs text-muted italic">
                      {allAgents.length === 0 ? 'No agents registered' : 'No recently active agents'}
                    </span>
                  </Popover.Option>
                )}
              </>
            );
          })()}
          {task?.routedAgent && (
            <Popover.Option onClick={() => handleRoute(null)}>
              <span className="text-xs text-danger">Clear route</span>
            </Popover.Option>
          )}
        </Popover>

        {/* Archive confirmation — lightweight inline confirm (reversible). */}
        {archiveConfirmOpen && (
          <div className="px-4 py-3 border-b border-border bg-bg-accent">
            <div className="text-xs text-muted mb-2">
              Archive {taskId}? It will be hidden from the board but kept in history.
            </div>
            <div className="flex gap-2 justify-end">
              <Button size="xs" variant="ghost" onClick={() => setArchiveConfirmOpen(false)}>Cancel</Button>
              <Button size="xs" variant="accent" onClick={unlessUnsaved(confirmArchive)}>Archive</Button>
            </div>
          </div>
        )}

        {/* T-161-4 Zone 3 — Content: parent-link (if subtask),
            description, subtasks list, dependencies. Linear sections,
            each only rendered when its data exists. */}
        <div ref={scrollRef} onScroll={handleScrollActivity} className="flex-1 overflow-y-auto">
          {task?.parentId && (
            <div className="px-4 pt-3">
              <button
                type="button"
                onClick={unlessUnsaved(() => navigateToTask(task.parentId))}
                className="inline-flex items-center gap-1 text-xs text-muted hover:text-text transition-colors bg-transparent border-0 cursor-pointer p-0"
                title={`Open parent ${task.parentId}`}
              >
                <span style={{ transform: 'scaleX(-1)', display: 'inline-block' }}>
                  <ArrowRight size={12} />
                </span>
                <span>Parent: {task.parentId}</span>
                <span className="text-muted">
                  {(() => {
                    const parent = getTasks().find(t => t.id === task.parentId);
                    return parent?.title ? ` - ${parent.title}` : '';
                  })()}
                </span>
              </button>
            </div>
          )}

          {/* T-543-13: the design topic. A project without topics has no such
              section; `designStamp` is null then. */}
          {task && opened?.project === project && (task.design || (state.designStamp?.project === project && state.designStamp.value)) && (
            <Suspense fallback={null}>
              <TaskDesign
                key={opened.key}
                project={project}
                task={task}
                tasks={getTasks()}
                parentDesign={(task.parentId && getTasks().find(t => t.id === task.parentId)?.design) || null}
                dialogOpen={designDialogOpen}
                onOpenTopic={unlessUnsaved(openTopic)}
                onSave={saveDesign}
              />
            </Suspense>
          )}

          {/* Description */}
          {task && (
            <div className="px-4 py-4 border-b border-border">
              <div className="text-[10px] uppercase tracking-wider text-muted font-semibold mb-2">Description</div>
              {isEditingDescription ? (
                <div>
                  <Textarea
                    value={editDescription}
                    onChange={(e) => type(descriptionEditor, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        if (hasUnsaved()) showToast(staysOpen(taskId), 'warn'); // Cancel gives it up
                        else stopEditing(descriptionEditor);
                      }
                      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveText(descriptionEditor); }
                    }}
                    autoFocus={!descriptionEditor.edit.restored}
                    rows={4}
                    placeholder="Describe what this task is about"
                  />
                  {isOutdated(descriptionEditor) && (
                    <div role="alert" className="mt-2 text-xs">
                      <div className="text-warn">The description was changed while you were editing. Your text is still here, and nothing was replaced. It says now:</div>
                      <div className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-text">{shownText(descriptionEditor) || 'Nothing'}</div>
                    </div>
                  )}
                  <div className="flex justify-end gap-2 mt-2">
                    <Button size="xs" variant="ghost" onClick={() => stopEditing(descriptionEditor)}>Cancel</Button>
                    {isOutdated(descriptionEditor)
                      ? <Button size="xs" variant="accent" onClick={() => saveText(descriptionEditor, { over: true })}>Overwrite with my text</Button>
                      : <Button size="xs" variant="accent" onClick={() => saveText(descriptionEditor)}>Save</Button>}
                  </div>
                </div>
              ) : (
                <div
                  onClick={() => startEditing(descriptionEditor)}
                  className="text-sm text-text whitespace-pre-wrap cursor-text hover:bg-bg-hover rounded px-1 py-0.5 -mx-1"
                  title="Click to edit"
                >
                  {task.description
                    ? task.description
                    : <span className="text-muted italic">Add description</span>}
                </div>
              )}
            </div>
          )}

          {/* T-311 Tags — chips with inline add/remove; milestone:<name>
              feeds the overview milestones widget */}
          {task && (
            <div className="px-4 py-4 border-b border-border">
              <div className="text-[10px] uppercase tracking-wider text-muted font-semibold mb-2">Tags</div>
              <div className="flex flex-wrap gap-1.5 items-center">
                {(task.tags || []).map(tag => (
                  <span
                    key={tag}
                    className={`inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full border text-[11px] font-mono ${
                      tag.startsWith('milestone:')
                        ? 'border-accent-2 text-accent-2'
                        : 'border-border text-text bg-bg-accent'
                    }`}
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => removeTag(tag)}
                      aria-label={`Remove tag ${tag}`}
                      className="inline-flex items-center justify-center w-4 h-4 rounded-full border-0 bg-transparent text-muted cursor-pointer hover:text-danger"
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
                {isAddingTag ? (
                  <input
                    autoFocus
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); addTag(); }
                      if (e.key === 'Escape') { setIsAddingTag(false); setNewTag(''); }
                    }}
                    onBlur={addTag}
                    placeholder="tag or milestone:<name>"
                    className="px-2 py-0.5 text-[11px] font-mono bg-bg border border-border rounded-full outline-none focus:border-accent w-40"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsAddingTag(true)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-dashed border-border bg-transparent text-[11px] text-muted cursor-pointer hover:text-text hover:border-border-strong"
                  >
                    + Add tag
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Subtasks list — only for parent tasks with subtasks */}
          {task && !task.parentId && task.subtaskIds && task.subtaskIds.length > 0 && (
            <div className="px-4 py-4 border-b border-border">
              <div className="text-[10px] uppercase tracking-wider text-muted font-semibold mb-2">
                Subtasks
                {(() => {
                  const subs = getTasks().filter(t => t.parentId === task.id && t.status !== 'archived' && !t.trashedAt);
                  const done = subs.filter(t => t.status === 'done').length;
                  return <span className="ml-2 normal-case tracking-normal text-muted font-normal">{done}/{subs.length} done</span>;
                })()}
              </div>
              <div className="space-y-1">
                {getTasks()
                  .filter(t => t.parentId === task.id && !t.trashedAt)
                  .sort((a, b) => {
                    const na = parseInt((a.id.split('-').pop() || '0'), 10);
                    const nb = parseInt((b.id.split('-').pop() || '0'), 10);
                    return na - nb;
                  })
                  .map((sub) => (
                    <div
                      key={sub.id}
                      onClick={unlessUnsaved(() => navigateToTask(sub.id))}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-bg-hover cursor-pointer"
                    >
                      <span className={`inline-block w-2 h-2 rounded-full status-dot-${sub.status}`} />
                      <span className="font-mono text-[11px] text-muted">{sub.id}</span>
                      <span className="text-sm text-text truncate flex-1">{sub.title}</span>
                      {sub.agent && <AgentChip name={sub.agent} size="xs" variant={isActivelyClaimed(sub) ? 'solid' : 'soft'} title={ownerLabel(sub)} pulse={isActivelyClaimed(sub)} />}
                      {!sub.agent && sub.routedAgent && <AgentChip name={sub.routedAgent} size="xs" variant="ring" title={`Routed to ${sub.routedAgent}`} />}
                      <LeaseIndicator task={sub} staleThresholdMinutes={staleThresholdMinutes} />
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* Dependencies placeholder (wiring lands with T-154) */}
          {task && ((Array.isArray(task.blockedBy) && task.blockedBy.length > 0) ||
                    (Array.isArray(task.blocking) && task.blocking.length > 0)) && (
            <div className="px-4 py-4 border-b border-border">
              <div className="text-[10px] uppercase tracking-wider text-muted font-semibold mb-2">Dependencies</div>
              {Array.isArray(task.blockedBy) && task.blockedBy.length > 0 && (
                <div className="text-xs text-text mb-1">
                  <span className="text-muted">Blocked by:</span>{' '}
                  {task.blockedBy.map((id) => (
                    <button key={id} type="button" onClick={unlessUnsaved(() => navigateToTask(id))} className="font-mono text-accent hover:underline bg-transparent border-0 p-0 mr-2 cursor-pointer">{id}</button>
                  ))}
                </div>
              )}
              {Array.isArray(task.blocking) && task.blocking.length > 0 && (
                <div className="text-xs text-text">
                  <span className="text-muted">Blocking:</span>{' '}
                  {task.blocking.map((id) => (
                    <button key={id} type="button" onClick={unlessUnsaved(() => navigateToTask(id))} className="font-mono text-accent hover:underline bg-transparent border-0 p-0 mr-2 cursor-pointer">{id}</button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Zone 4 - Activity Feed. The attention banner used to render
              here too (StuckIndicator.jsx, deleted in T-452-8) — it now
              lives once, in Zone 1 above (see the merged AttentionWarning
              render there). */}
          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-muted font-semibold mb-2">Activity</div>
            {loading && (
              <div className="text-sm text-muted py-4 text-center">Loading...</div>
            )}
            {!loading && allFeedItems.length === 0 && (
              <div className="text-sm text-muted py-4 text-center flex items-center justify-center gap-1.5">
                <Inbox size={16} /> No activity yet. Be the first to comment.
              </div>
            )}
            {allFeedItems.map((item, i) => (
              <ActivityItem key={`${item.timestamp}-${i}`} item={item} />
            ))}
          </div>
        </div>

        {/* Comment Footer — show the authenticated UI author while task-claim
            semantics keep using the reserved `human` agent internally. */}
        <div className="px-4 py-3 border-t border-border bg-card">
          <div className="flex gap-2 items-center">
            <AgentChip name={currentHumanAuthor()} size="sm" title={`Commenting as @${currentHumanAuthor()}`} />
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              onKeyDown={handleCommentKeyDown}
              placeholder="Write a comment..."
              rows={1}
              className="flex-1 resize-none"
            />
            <button
              onClick={handleSubmitComment}
              disabled={submitting || !comment.trim()}
              className="w-9 h-9 flex items-center justify-center rounded-lg bg-accent text-white border-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-110 transition-all shrink-0"
            >
              <Send size={16} />
            </button>
          </div>
        </div>
      </div>
    </>,
    getOverlayRoot()
  );
}

// --- Sub-components ---

// T-161-4 Zone 4: Activity entry — three visually differentiated types.
// - Comment / Checkpoint: AgentChip + handle + timestamp + optional type
//   label + body. Checkpoint progress is consolidated in the task header.
// - Status event: dim one-liner, no chip, no bubble (system-info tone).
function ActivityItem({ item }) {
  const author = displayActivityAuthor(item.author || item.agent);
  const time = relativeTime(item.timestamp);
  const handle = author.startsWith('@') ? author : `@${author}`;

  if (item.type === 'status') {
    // Synthetic status events — rendered as a dim single line.
    return (
      <div className="flex items-baseline gap-2 py-1.5 text-xs text-muted">
        <span className="font-mono">{handle}</span>
        <span className="truncate">{item.message || ''}</span>
        <span className="ml-auto shrink-0 text-[10px]">{time}</span>
      </div>
    );
  }

  const typeLabel = item.type === 'checkpoint' ? ' - checkpoint' : '';

  return (
    <div className="flex gap-3 py-2.5">
      <div className="shrink-0 pt-0.5">
        <AgentChip name={author} size="sm" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2 mb-1">
          <span className="font-mono text-xs text-text-strong font-medium">{handle}</span>
          <span className="text-xs text-muted">{time}{typeLabel}</span>
        </div>
        <div className="text-sm text-text break-words whitespace-pre-wrap">{item.message || ''}</div>
      </div>
    </div>
  );
}

// Relative timestamps for recent entries, absolute for older ones.
function relativeTime(ts) {
  if (!ts) return '';
  const diffMs = Date.now() - new Date(ts).getTime();
  if (diffMs < 60_000) return 'just now';
  const m = Math.round(diffMs / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  // Same day / older → fall back to the short absolute format.
  return fmtTime(ts);
}
