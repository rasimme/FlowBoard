import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useAppState } from './AppStateContext.jsx';
import * as bridge from '../state/appStateBridge.mjs';
import { ApiError, apiJson } from '../utils/apiFetch.js';
import {
  fetchDashboardSnapshot as fetchDashboardSnapshotApi,
  fetchTasksForProject,
} from '../utils/dashboardApi.js';
import { installGlobalToast, showToast } from '../utils/toast.js';
import {
  INITIAL_CONNECTION_STATE,
  connectionFailure,
  connectionLoading,
  connectionRecovery,
  connectionScopeRecovery,
} from '../state/connectionState.mjs';
import {
  isAuthenticationFailure,
  isAuthHalted,
  getAuthHaltError,
  markAuthHalted,
  subscribeAuthState,
} from '../state/authState.mjs';
import { endedWrites, withoutOlder } from '../state/taskWrites.mjs';
import { sameTasks } from '../state/taskState.mjs';
import { closeListWhenWider, shellQuery, toggleProjectList } from '../utils/shell.js';
import { getLiveUpdates } from '../utils/liveUpdates.js';
import { leaveScroll, restoreScroll } from '../hooks/useScrollMemory.js';
import { topicOnScreen } from '../state/pageHistory.mjs';

const DashboardContext = createContext(null);

const POLL_INTERVAL_MS = 5000;
// T-450-4: stepwise backoff ceiling while consecutive polls come back
// unchanged (304 — see markPollUnchanged below). "Stufenweise auf 15-30s"
// per the spec; doubling from the 5s base lands on 5 -> 10 -> 20 -> 30,
// capped here.
const POLL_INTERVAL_MAX_MS = 30000;
// T-543-11: the ceiling while design topics are on screen, with or without a
// push source: files that somebody edits outside FlowBoard are announced by
// nobody, and a change has to show up within 15 seconds.
const DESIGN_POLL_MAX_MS = 10000;

function retryAfterMs(error) {
  const seconds = Number(error?.retryAfterSeconds);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.max(1000, seconds * 1000) : 60000;
}

function isUserInteracting() {
  if (shellQuery('#modalOverlay')) return true;
  const active = document.activeElement;
  return !!(active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
}

function applyTelegramThemeImpl() {
  const tg = window.Telegram?.WebApp;
  if (!tg?.themeParams) return;
  const { bg_color, text_color, hint_color, button_color, secondary_bg_color } = tg.themeParams;
  const r = document.documentElement;
  if (bg_color)           r.style.setProperty('--tg-bg', bg_color);
  if (text_color)         r.style.setProperty('--tg-text', text_color);
  if (hint_color)         r.style.setProperty('--tg-hint', hint_color);
  if (button_color)       r.style.setProperty('--tg-btn', button_color);
  if (secondary_bg_color) r.style.setProperty('--tg-secondary-bg', secondary_bg_color);
}

function haptic(type = 'light') {
  window.Telegram?.WebApp?.HapticFeedback?.impactOccurred(type);
}

function hapticNotification(type = 'success') {
  window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred(type);
}

function sameConnection(a, b) {
  return a?.status === b?.status
    && a?.hasData === b?.hasData
    && a?.retrying === b?.retrying
    && a?.error === b?.error
    && a?.httpStatus === b?.httpStatus
    && a?.errorScope === b?.errorScope;
}

export function DashboardProvider({ children }) {
  const { state, dispatch } = useAppState();
  const prevTasksRef = useRef('');
  const prevProjectsRef = useRef('');
  const prevAgentsRef = useRef('');
  const prevActiveRef = useRef(null);
  const connectionRef = useRef(state?.connection || INITIAL_CONNECTION_STATE);
  const snapshotRequestRef = useRef({ generation: 0, active: null });
  const taskRequestRef = useRef({ generation: 0, active: null });
  const projectSwitchRef = useRef(null);
  const queuedRetryRef = useRef(null);
  const coreCooldownUntilRef = useRef(0);
  const unmountedRef = useRef(false);
  // T-450-4: current delay used by the poll scheduler's self-rescheduling
  // setTimeout loop (see the "Background refresh poll" effect below). Starts
  // at, and is reset to, the 5s base by resetPollInterval(); step up happens
  // only when a poll confirms via ETag/304 (markPollUnchanged) that nothing
  // changed.
  const pollIntervalRef = useRef(POLL_INTERVAL_MS);
  // T-543-11: how many views show design topics, and the poll's way to set its
  // timer again when the first one comes.
  const designViewsRef = useRef(0);
  const reschedulePollRef = useRef(null);
  const pollNowRef = useRef(null);
  // T-450-4: the ETag from the last snapshot this tab received, sent back as
  // If-None-Match on the *next* poll only (never on 'initial'/'retry', which
  // must always get an unconditional full body). Warms up from the first
  // real poll tick; stays null under the legacy/rollback snapshot path since
  // that path never returns an etag, which correctly means the interval
  // never backs off there.
  const lastSnapshotEtagRef = useRef(null);
  // T-562: endedWrites() of the last poll whose answer was taken over. After another write the
  // board is one that no ETag stands for: the next poll asks for all of it.
  const seenWritesRef = useRef(0);
  // T-450-4: set by the poll's own commit path (commitPollSnapshot /
  // markPollUnchanged) for the *current* tick only; read once by pollOnce
  // right after startSnapshotRequest('poll') resolves, then irrelevant until
  // reset to null at the start of the next tick. Stays null (no adaptation)
  // for a superseded/aborted/cooldown-skipped poll — see pollOnce.
  const pollOutcomeRef = useRef(null);
  const authHalted = useSyncExternalStore(subscribeAuthState, isAuthHalted, isAuthHalted);

  // T-450-4: "Nutzerinteraktion" reset for the poll cadence. Kept separate
  // from isUserInteracting() (which only reflects modal-open/input-focus at
  // the moment a poll lands) because navigating, activating a project, or
  // mutating a task are real interactions that isUserInteracting() cannot
  // see. Called eagerly at those entry points below, not only from the poll
  // tick's own outcome.
  const resetPollInterval = useCallback(() => {
    pollIntervalRef.current = POLL_INTERVAL_MS;
  }, []);

  const publishConnection = useCallback((next) => {
    if (sameConnection(connectionRef.current, next)) return;
    connectionRef.current = next;
    dispatch({ connection: next });
  }, [dispatch]);

  const markConnectionFailure = useCallback((error, label, scope = 'core') => {
    console.error(`${label}:`, error);
    if (isAuthenticationFailure(error)) {
      // apiFetch normally opens the breaker before apiJson rejects. Keep this
      // safeguard for bootstrap/custom fetch implementations as well.
      markAuthHalted(error);
    }
    const next = connectionFailure(connectionRef.current, error, scope);
    if (error?.status === 429) {
      const cooldownUntil = Date.now() + retryAfterMs(error);
      if (scope === 'core') coreCooldownUntilRef.current = cooldownUntil;
      publishConnection({
        ...next,
        cooldownUntil,
        rateLimitScope: error.rateLimitScope || scope,
      });
      return;
    }
    publishConnection(next);
  }, [publishConnection]);

  const markConnectionSuccess = useCallback((projects, scope = 'core') => {
    if (scope === 'core') coreCooldownUntilRef.current = 0;
    publishConnection(connectionRecovery(connectionRef.current, projects, scope));
  }, [publishConnection]);

  // bootstrap.js can publish an auth failure before its promise resolves. Keep
  // the imperative request coordinator aligned with that central store value.
  useEffect(() => {
    connectionRef.current = state?.connection || INITIAL_CONNECTION_STATE;
  }, [state?.connection]);

  // A typed auth failure from Files or another view must put the shell in the
  // same auth state as a failed snapshot. This also gives the explicit Retry
  // button an auth-scoped request that can rerun /api/auth.
  useEffect(() => {
    if (!authHalted || connectionRef.current.errorScope === 'auth') return;
    const halted = getAuthHaltError();
    const error = new ApiError('Authentication required.', {
      status: halted?.status === 401 || halted?.status === 403 ? halted.status : 401,
      path: halted?.path || '/api',
    });
    publishConnection(connectionFailure(connectionRef.current, error, 'auth'));
  }, [authHalted, publishConnection]);

  // One task-request lane owns every list fetch that can ultimately publish to
  // appState.tasks: full snapshots, project navigation, mutation refreshes and
  // compatibility/override callers. Replacements are network-serial and abort
  // the old body parser before the next request starts.
  const fetchCoordinatedTasks = useCallback((project, kind, options = {}) => {
    const running = taskRequestRef.current.active;
    const generation = taskRequestRef.current.generation + 1;
    taskRequestRef.current.generation = generation;

    return (async () => {
      if (running) {
        running.superseded = true;
        running.controller.abort(new DOMException(`Superseded ${running.kind} task load`, 'AbortError'));
        await running.promise.catch(() => null);
        if (taskRequestRef.current.generation !== generation) return null;
        if (taskRequestRef.current.active === running) taskRequestRef.current.active = null;
      }

      const { signal: callerSignal, ...fetchOptions } = options;
      const controller = new AbortController();
      const forwardCallerAbort = () => controller.abort(callerSignal.reason);
      if (callerSignal?.aborted) forwardCallerAbort();
      else callerSignal?.addEventListener('abort', forwardCallerAbort, { once: true });

      let active;
      const request = (async () => {
        try {
          const tasks = await fetchTasksForProject(project, controller.signal, fetchOptions);
          if (controller.signal.aborted || taskRequestRef.current.generation !== generation) return null;
          return { tasks, generation };
        } catch (error) {
          if (active?.superseded || taskRequestRef.current.generation !== generation) return null;
          throw error;
        } finally {
          callerSignal?.removeEventListener('abort', forwardCallerAbort);
          if (taskRequestRef.current.active === active) taskRequestRef.current.active = null;
        }
      })();

      active = { generation, controller, promise: request, kind, project, superseded: false };
      taskRequestRef.current.active = active;
      return request;
    })();
  }, []);

  const fetchDashboardSnapshot = useCallback(async (signal, {
    retryAuth = false,
    onAuthRecovered = null,
    etag = null,
  } = {}) => {
    // Wait for src/bootstrap.js to finish Telegram auth + agentId resolution so the
    // very first core calls see a populated agentId. An explicit auth Retry uses
    // bootstrap's one auth owner again before loading the core snapshot.
    if (window.__flowboardBootstrap && !window.__flowboardBootstrapReady) {
      await window.__flowboardBootstrap;
    }
    connectionRef.current = window.appState?.connection || connectionRef.current;
    if (retryAuth && typeof window.__flowboardAuthenticate === 'function') {
      await window.__flowboardAuthenticate(signal);
      onAuthRecovered?.();
    }
    if (signal.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    // Capture the task-lane generation before the single request. A direct
    // navigation/mutation refresh that starts while this snapshot is in flight
    // invalidates the snapshot's task section before it can commit.
    const taskGeneration = taskRequestRef.current.generation;
    const snapshot = await fetchDashboardSnapshotApi(
      window.appState?.viewedProject || null,
      window.appState?.agentId || null,
      signal,
      etag ? { etag } : undefined,
    );
    return { ...snapshot, taskGeneration };
  }, []);

  const commitFullSnapshot = useCallback((snapshot, recoveredScope = 'core') => {
    const { projects, agents, activeProject, viewedProject, tasks } = snapshot;
    const designStamp = { project: viewedProject, value: snapshot.designStamp ?? null };
    prevProjectsRef.current = JSON.stringify(projects);
    prevAgentsRef.current = JSON.stringify(agents);
    prevActiveRef.current = activeProject;
    prevTasksRef.current = JSON.stringify(tasks);

    const connection = connectionRecovery(connectionRef.current, projects, recoveredScope);
    if (recoveredScope === 'core') coreCooldownUntilRef.current = 0;
    connectionRef.current = connection;
    dispatch({ projects, agents, activeProject, viewedProject, tasks, designStamp, connection });
  }, [dispatch]);

  // T-454-7: reconciles a poll response against tasks this tab has since
  // mutated. `requestStartedAt` is when THIS poll's request was issued
  // (captured in runSnapshotRequest, before the network call) — reproduced
  // and root-caused in test-work-state-poll-race-e2e.js. The failure mode
  // was never a missing publish: taskMutations.mjs's mutate() always
  // publishes the server's canonical response on success via
  // bridge.replaceTasks (work-state PUTs deliberately skip only the
  // OPTIMISTIC pre-response patch at taskMutations.mjs:200, for the reason
  // documented there — that decision is untouched by this fix). The bug was
  // a plain race: a poll request already in flight when a mutation's success
  // lands still carries the pre-mutation task, and if its response arrives
  // after, DashboardContext had nothing telling it that data was now stale,
  // so it overwrote the just-applied canonical task with the older one.
  //
  // The reconciliation below is read-side only: for each polled task, if a
  // CONFIRMED mutation (withoutOlder in taskWrites.mjs, which knows of answers
  // of the server only — never a client guess) landed after
  // this poll's request started, keep the task already in the local store
  // instead of the poll's now-stale copy. Every other task in the response —
  // the overwhelming majority on any real board — is unaffected and still
  // comes straight from the poll. This must not become a second optimistic
  // path: it never invents or predicts a value, it only prefers a
  // already-confirmed newer one the store already has over a response that
  // predates it.
  //
  // T-450-4: returns { changed, interacting } so the poll scheduler can adapt
  // pollIntervalRef. This is purely an additional return value — every
  // existing reconciliation/dispatch decision below (including the T-454-7
  // withoutOlder call and the isUserInteracting() dispatch guard) is
  // unchanged.
  //
  // T-562: `whole` compares with the board itself, not with the last answer. `taken` is false if
  // the board stays as it is although the answer has another one.
  const commitPollSnapshot = useCallback((snapshot, requestStartedAt, whole) => {
    const { projects, agents, activeProject, viewedProject } = snapshot;
    const tasks = withoutOlder(snapshot.tasks, viewedProject, requestStartedAt,
      viewedProject === window.appState?.viewedProject ? bridge.getTasks() : []);
    const projectsJson = JSON.stringify(projects);
    const agentsJson = JSON.stringify(agents);
    const tasksJson = JSON.stringify(tasks);
    const projectsChanged = projectsJson !== prevProjectsRef.current
      || activeProject !== prevActiveRef.current
      || viewedProject !== window.appState?.viewedProject;
    const agentsChanged = agentsJson !== prevAgentsRef.current;
    const tasksChanged = whole ? !sameTasks(tasks, bridge.getTasks()) : tasksJson !== prevTasksRef.current;

    // Only a complete successful core snapshot clears a core failure; bootstrap
    // auth failures outrank it until /api/auth itself succeeds.
    markConnectionSuccess(projects, 'core');

    // T-543-11: told also while somebody types. It moves nothing by itself, and
    // the next answer would be a 304 that does not say it again.
    const known = window.appState?.designStamp;
    const designStamp = snapshot.designStamp ?? null;
    if (known?.project !== viewedProject || known.value !== designStamp) {
      dispatch({ designStamp: { project: viewedProject, value: designStamp } });
    }

    const interacting = isUserInteracting();
    if (interacting && !projectsChanged) {
      const changed = tasksChanged || agentsChanged;
      if (!changed) prevTasksRef.current = tasksJson; // or a change back to what was there before is not seen
      return { changed, interacting: true, taken: !changed };
    }

    if (projectsChanged || tasksChanged || agentsChanged) {
      prevProjectsRef.current = projectsJson;
      prevAgentsRef.current = agentsJson;
      prevActiveRef.current = activeProject;
      prevTasksRef.current = tasksJson;
      dispatch({ projects, agents, activeProject, viewedProject, tasks });
      return { changed: true, interacting, taken: true };
    }
    prevTasksRef.current = tasksJson;
    return { changed: false, interacting, taken: true };
  }, [dispatch, markConnectionSuccess]);

  // T-450-4: the server (T-450-3) answered this poll's If-None-Match with a
  // bodyless 304 — the digest of the complete snapshot is byte-identical to
  // what this tab already has, so there is nothing to reconcile or dispatch.
  // Still clears the core cooldown/failure state exactly like any other
  // successful poll (a 304 is a success, not a degraded response).
  const markPollUnchanged = useCallback(() => {
    markConnectionSuccess(window.appState?.projects || [], 'core');
    return { changed: false, interacting: isUserInteracting(), taken: true };
  }, [markConnectionSuccess]);

  const runSnapshotRequest = useCallback((kind, { showRetrying = false } = {}) => {
    if (kind === 'poll') {
      // A lane-local cooldown prevents a 429 from turning the five-second
      // reconciliation loop into a retry storm. Auth failures stop polling
      // entirely until the shared auth state is cleared by /api/auth.
      if (isAuthHalted()) return Promise.resolve(false);
      if (coreCooldownUntilRef.current > Date.now()) return Promise.resolve(false);
    }
    const running = snapshotRequestRef.current.active;
    // React StrictMode deliberately replays mount effects in development. A
    // replayed initial load must replace the rehearsal request instead of
    // reusing it; otherwise an aborted/slow first request can hold the real
    // mount hostage until the response or poll interval arrives. Polls and
    // other non-retry callers still deduplicate against the active snapshot.
    if (running && kind !== 'retry' && kind !== 'initial') return running.promise;

    const generation = snapshotRequestRef.current.generation + 1;
    snapshotRequestRef.current.generation = generation;
    if (showRetrying) publishConnection(connectionLoading(connectionRef.current));

    return (async () => {
      // Replacement is network-serial, not only commit-serial: abort the old
      // request and wait until every sibling fetch has settled before launching.
      if (running) {
        running.controller.abort(new DOMException('Superseded by retry', 'AbortError'));
        await running.promise.catch(() => false);
        if (snapshotRequestRef.current.generation !== generation) return false;
        if (snapshotRequestRef.current.active === running) snapshotRequestRef.current.active = null;
      }

      const controller = new AbortController();
      const retryAuth = kind === 'retry'
        && (window.appState?.connection?.errorScope || connectionRef.current.errorScope) === 'auth';
      let authRecovered = false;
      let active;
      const request = (async () => {
        // T-454-7: captured before the network call — the moment this
        // specific poll started reading task state — so commitPollSnapshot
        // can tell whether a mutation's confirmed success landed while this
        // request was in flight (see commitPollSnapshot above).
        const requestStartedAt = Date.now();
        const writes = endedWrites();
        const whole = writes !== seenWritesRef.current;
        try {
          const snapshot = await fetchDashboardSnapshot(controller.signal, {
            retryAuth,
            onAuthRecovered: () => { authRecovered = true; },
            // T-450-4: only a poll sends the conditional header — 'initial'/
            // 'retry' must always get an unconditional full body, so they
            // never risk a notModified response with no projects/agents/
            // tasks for commitFullSnapshot to destructure.
            etag: kind === 'poll' && !whole ? lastSnapshotEtagRef.current : null,
          });
          if (controller.signal.aborted
            || snapshotRequestRef.current.generation !== generation
            || snapshot.taskGeneration !== taskRequestRef.current.generation) return false;
          if (kind === 'poll') {
            pollOutcomeRef.current = snapshot.notModified
              ? markPollUnchanged()
              : commitPollSnapshot(snapshot, requestStartedAt, whole);
            // With the ETag of what is not shown the server would say "unchanged" from now on.
            if (pollOutcomeRef.current.taken) {
              if (snapshot.etag) lastSnapshotEtagRef.current = snapshot.etag;
              seenWritesRef.current = writes;
            }
          } else {
            commitFullSnapshot(snapshot, retryAuth ? 'auth' : 'core');
          }
          return true;
        } catch (error) {
          const superseded = controller.signal.aborted
            || snapshotRequestRef.current.generation !== generation
            || error?.kind === 'aborted'
            || error?.name === 'AbortError';
          if (!superseded) {
            const scope = error?.path === '/api/auth' ? 'auth' : 'core';
            if (isAuthenticationFailure(error)) {
              // apiFetch opens the shared breaker; retain this explicit call
              // for protocol/auth errors raised by a custom fetcher.
              markAuthHalted(error);
            }
            if (authRecovered && scope !== 'auth') {
              connectionRef.current = connectionScopeRecovery(
                connectionRef.current,
                window.appState?.projects || [],
                'auth',
              );
            }
            markConnectionFailure(error, `${kind === 'poll' ? 'Refresh' : 'Dashboard load'} error`, scope);
          }
          return false;
        } finally {
          if (snapshotRequestRef.current.active === active) snapshotRequestRef.current.active = null;
        }
      })();

      active = { generation, controller, promise: request, kind };
      snapshotRequestRef.current.active = active;
      return request;
    })();
  }, [commitFullSnapshot, commitPollSnapshot, fetchDashboardSnapshot, markConnectionFailure, markPollUnchanged, publishConnection]);

  const startSnapshotRequest = useCallback((kind, { showRetrying = false } = {}) => {
    const projectSwitch = projectSwitchRef.current;
    if (!projectSwitch) return runSnapshotRequest(kind, { showRetrying });

    // A project switch owns the task lane, but it must not swallow a Retry.
    // Keep the visible retry state immediately and queue one complete core
    // snapshot behind the switch. The queued operation also follows a later
    // switch instead of starting a request against an obsolete project.
    if (kind === 'retry') {
      if (showRetrying) publishConnection(connectionLoading(connectionRef.current));
      if (queuedRetryRef.current) return queuedRetryRef.current;

      const queued = (async () => {
        let observedSwitch = projectSwitch;
        while (observedSwitch) {
          await observedSwitch.promise?.catch(() => false);
          if (unmountedRef.current) return false;
          observedSwitch = projectSwitchRef.current;
        }
        if (unmountedRef.current) return false;
        return runSnapshotRequest('retry');
      })().finally(() => {
        if (queuedRetryRef.current === queued) queuedRetryRef.current = null;
      });
      queuedRetryRef.current = queued;
      return queued;
    }

    // Polling and task-only refreshes are already represented by the switch;
    // reusing its promise avoids a second task request while navigation owns
    // the lane.
    return projectSwitch.promise || Promise.resolve(false);
  }, [publishConnection, runSnapshotRequest]);

  const invalidateSnapshotRequest = useCallback(async (reason) => {
    const running = snapshotRequestRef.current.active;
    snapshotRequestRef.current.generation += 1;
    if (!running) return;
    running.controller.abort(new DOMException(reason, 'AbortError'));
    await running.promise.catch(() => false);
    if (snapshotRequestRef.current.active === running) snapshotRequestRef.current.active = null;
  }, []);

  const loadDashboardSnapshot = useCallback(() => (
    startSnapshotRequest('initial')
  ), [startSnapshotRequest]);

  const retryConnection = useCallback(() => {
    // T-450-4: an explicit Retry click is a user interaction — resume the
    // fast 5s poll cadence rather than whatever the backoff had reached.
    resetPollInterval();
    return startSnapshotRequest('retry', { showRetrying: true });
  }, [resetPollInterval, startSnapshotRequest]);

  const refreshProjectsOnly = useCallback(() => (
    startSnapshotRequest('retry')
  ), [startSnapshotRequest]);

  const refreshTasks = useCallback(async (projectOverride = null, options = {}) => {
    // T-450-4: this is the bridge target for task mutations (claim/release/
    // complete/route/etc. via taskMutations.mjs -> appStateBridge's
    // installRefreshBridge) as well as direct callers — real user actions.
    // Reset unconditionally, even on an early return below.
    resetPollInterval();
    const project = projectOverride
      || window.appState?.viewedProject
      || window.appState?.activeProject;
    if (!project) return null;

    // viewProject owns publication while navigation is pending. Same-target
    // callers reuse it; stale callbacks captured by the former project vanish.
    const projectSwitch = projectSwitchRef.current;
    if (projectSwitch) {
      return projectSwitch.name === project
        ? (projectSwitch.promise || null)
        : null;
    }

    const currentProject = window.appState?.viewedProject || window.appState?.activeProject;
    if (currentProject !== project) return null;

    try {
      const startedAt = Date.now();
      const result = await fetchCoordinatedTasks(project, 'Board refresh', options);
      const latestProject = window.appState?.viewedProject || window.appState?.activeProject;
      if (result === null
        || result.generation !== taskRequestRef.current.generation
        || latestProject !== project
        || projectSwitchRef.current) return null;
      const tasks = withoutOlder(result.tasks, project, startedAt, bridge.getTasks());
      bridge.replaceTasks(tasks);
      prevTasksRef.current = JSON.stringify(tasks);
      markConnectionSuccess(window.appState?.projects || [], 'tasks');
      return tasks;
    } catch (error) {
      if (error?.kind !== 'aborted' && error?.name !== 'AbortError') {
        markConnectionFailure(error, 'Board refresh error', 'tasks');
      }
      return null;
    }
  }, [fetchCoordinatedTasks, markConnectionFailure, markConnectionSuccess, resetPollInterval]);

  // `patch` is what else changes together with the project, in one step.
  const viewProject = useCallback((name, patch = null) => {
    if (!name) return Promise.resolve(null);
    // T-450-4: navigating to a project is a user interaction.
    resetPollInterval();

    const pending = { name, promise: null };
    projectSwitchRef.current = pending;
    pending.promise = (async () => {
      await invalidateSnapshotRequest(`Project changed to ${name}`);
      if (projectSwitchRef.current !== pending) return null;

      try {
        const result = await fetchCoordinatedTasks(name, 'viewProject');
        if (result === null
          || result.generation !== taskRequestRef.current.generation
          || projectSwitchRef.current !== pending) return null;
        prevTasksRef.current = JSON.stringify(result.tasks);
        dispatch({ viewedProject: name, tasks: result.tasks, ...patch });
        markConnectionSuccess(window.appState?.projects || [], 'tasks');
        return result.tasks;
      } catch (error) {
        if (projectSwitchRef.current === pending
          && error?.kind !== 'aborted'
          && error?.name !== 'AbortError') {
          markConnectionFailure(error, 'viewProject error', 'tasks');
        }
        return null;
      }
    })().finally(() => {
      if (projectSwitchRef.current !== pending) return;
      projectSwitchRef.current = null;
      // T-543-13: whether the project has design topics is only in the snapshot.
      if (window.appState?.viewedProject === name) pollNowRef.current?.();
    });
    return pending.promise;
  }, [dispatch, fetchCoordinatedTasks, invalidateSnapshotRequest, markConnectionFailure, markConnectionSuccess, resetPollInterval]);

  const activateProject = useCallback(async () => {
    // T-450-4: explicit button action.
    resetPollInterval();
    const agentId = window.appState?.agentId;
    const viewed = window.appState?.viewedProject;
    if (!agentId) {
      showToast('No agent context for activation.', 'warn');
      return;
    }
    if (!viewed) return;
    await apiJson('/status', { method: 'PUT', body: { project: viewed, agentId } });
    dispatch({ activeProject: viewed });
    prevActiveRef.current = viewed;
    showToast(`Project "${viewed}" activated`, 'success');
  }, [dispatch, resetPollInterval]);

  const deactivateProject = useCallback(async () => {
    // T-450-4: explicit button action.
    resetPollInterval();
    const agentId = window.appState?.agentId;
    if (!agentId) {
      showToast('No agent context for deactivation.', 'warn');
      return;
    }
    await apiJson('/status', { method: 'PUT', body: { project: null, agentId } });
    dispatch({ activeProject: null });
    prevActiveRef.current = null;
    showToast('Project deactivated.', 'info');
  }, [dispatch, resetPollInterval]);

  const switchTab = useCallback((tab) => {
    if (!tab) return;
    dispatch({ currentTab: tab, taskFilter: null });
  }, [dispatch]);

  // T-543-13: the board with only the open tasks that refer to no design topic. It
  // shows all tasks again once somebody leaves it.
  const openTasksWithoutTopic = useCallback(() => {
    dispatch({ currentTab: 'tasks', taskFilter: { project: window.appState?.viewedProject || null, only: 'no-topic' } });
  }, [dispatch]);
  const { taskFilter, currentTab, viewedProject: filteredProject } = state || {};
  useEffect(() => {
    if (taskFilter && (currentTab !== 'tasks' || taskFilter.project !== filteredProject)) dispatch({ taskFilter: null });
  }, [taskFilter, currentTab, filteredProject, dispatch]);

  const toggleSidebar = useCallback(() => {
    toggleProjectList();
    haptic('light');
  }, []);

  // T-543-10: show the design area, one topic in it, or an element of that. It
  // belongs to the viewed project; another project starts with its own. `jump`
  // says that the page still has to go to the element, `corrected` that the topic
  // turned out not to have the one that was asked for.
  const openDesign = useCallback(({ view = 'topics', topic = null, element = null, jump = false, corrected = false } = {}) => {
    dispatch({
      design: { project: window.appState?.viewedProject || null, view, topic, element, jump, corrected },
      currentTab: 'ideas',
    });
  }, [dispatch]);

  /** T-543-14: is this project on screen, and no other one on its way? For answers that come late. */
  const staysIn = useCallback(project => window.appState?.viewedProject === project && !projectSwitchRef.current, []);

  // T-543-11: show something of a project, `patch` of the app state, in one step.
  // False if the project cannot be shown.
  const showIn = useCallback(async (project, patch) => {
    if (staysIn(project)) {
      dispatch(patch);
      return true;
    }
    return (await viewProject(project, patch)) !== null;
  }, [dispatch, staysIn, viewProject]);

  // Open a topic from anywhere: at an element, or at the top. `kept`: if its file is gone,
  // the last version at once (T-543-29).
  const showTopic = useCallback((project, topic, element = null, { kept = false } = {}) => {
    const shown = topicOnScreen(window.appState);
    if (shown) leaveScroll(`${shown.project}/${shown.topic}`);
    restoreScroll(`${project}/${topic}`, 0);
    return showIn(project, { design: { project, view: 'topics', topic, element, jump: Boolean(element), ...(kept && { kept }) }, currentTab: 'ideas' });
  }, [showIn]);

  /** A view of design topics is on screen, until the returned function is called. */
  const watchDesign = useCallback(() => {
    designViewsRef.current += 1;
    if (designViewsRef.current === 1) reschedulePollRef.current?.();
    return () => { designViewsRef.current -= 1; };
  }, []);

  const openSpec = useCallback((specPath, taskId, opts) => {
    if (!specPath) {
      showToast(`No spec linked${taskId ? ` for ${taskId}` : ''}`, 'warn');
      return;
    }
    dispatch({
      pendingSpecFile: specPath,
      pendingSpecTaskId: taskId || null,
      // T-399: files opened from an overview widget remember the tab to return
      // to, so the preview can show a "← Back to Overview" button.
      pendingSpecBackTab: (opts && opts.backTab) || null,
      currentTab: 'files',
    });
  }, [dispatch]);

  // Install the global toast, the sidebar-backdrop click handler, and the
  // appStateBridge refresh hook. T-356-2: the window._viewProject/_switchTab/…
  // command bridges were removed — components now call these actions directly
  // via useDashboard() instead of reaching through window.
  useEffect(() => {
    const uninstallToast = installGlobalToast();

    // Restore sidebar-backdrop click handler (was in legacy app.js, lost in migration)
    const backdrop = shellQuery('.sidebar-backdrop');
    const onBackdropClick = () => toggleSidebar();
    backdrop?.addEventListener('click', onBackdropClick);
    const stopWatching = closeListWhenWider();

    const installed = bridge.installRefreshBridge(refreshTasks);

    return () => {
      uninstallToast();
      backdrop?.removeEventListener('click', onBackdropClick);
      stopWatching();
      bridge.uninstallRefreshBridge(installed);
    };
  }, [toggleSidebar, refreshTasks]);

  // Initial fetch — runs once after window.appState bootstrap is in place.
  useEffect(() => {
    loadDashboardSnapshot();
  }, [loadDashboardSnapshot]);

  // T-450-4: one poll tick. Resets pollOutcomeRef first so a tick that never
  // reaches commitPollSnapshot/markPollUnchanged (superseded, aborted, still
  // inside the 429 cooldown, auth-halted, or absorbed by an in-flight project
  // switch — see runSnapshotRequest/startSnapshotRequest) leaves the interval
  // untouched instead of adapting off a stale prior outcome.
  const pollOnce = useCallback(async () => {
    pollOutcomeRef.current = null;
    const success = await startSnapshotRequest('poll');
    if (!success || !pollOutcomeRef.current) return;
    const { changed, interacting } = pollOutcomeRef.current;
    pollIntervalRef.current = (changed || interacting)
      ? POLL_INTERVAL_MS
      : Math.min(pollIntervalRef.current * 2, POLL_INTERVAL_MAX_MS);
  }, [startSnapshotRequest]);

  // Background refresh poll (T-450-1 + T-450-4). A self-rescheduling
  // setTimeout loop (not setInterval) so the delay between ticks can adapt:
  //
  // - T-450-1: paused entirely while document.hidden is true — the tab/
  //   mini-app going to the background stops issuing requests. Becoming
  //   visible again reloads immediately (so the first look is current) via
  //   the visibilitychange listener, which also resumes the loop.
  // - T-450-4: pollOnce() above steps pollIntervalRef from the 5s base
  //   toward the 30s ceiling while consecutive polls report unchanged
  //   (304), and snaps back to 5s on any change or interaction signal.
  useEffect(() => {
    let timeoutId = null;
    let cancelled = false;

    // T-515-8: with a push source the poll is only a safety net, so it stays
    // at the ceiling; change events trigger the refresh instead.
    const live = getLiveUpdates();
    let running = false;
    let rerun = false;
    let switched = false; // another project: its first look says nothing about the pace

    const scheduleNext = () => {
      if (cancelled || document.hidden) return;
      const interval = live ? POLL_INTERVAL_MAX_MS : pollIntervalRef.current;
      timeoutId = setTimeout(runTick, designViewsRef.current > 0 ? Math.min(interval, DESIGN_POLL_MAX_MS) : interval);
    };
    reschedulePollRef.current = () => {
      if (!timeoutId) return; // a poll that runs sets the timer when it is done
      clearTimeout(timeoutId);
      timeoutId = null;
      scheduleNext();
    };

    const runTick = async () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = null;
      if (cancelled || document.hidden) return;
      if (running) { rerun = true; return; }
      running = true;
      try {
        do {
          rerun = false;
          await pollOnce();
        } while (rerun && !cancelled && !document.hidden);
      } finally {
        running = false;
      }
      if (switched) resetPollInterval();
      switched = false;
      scheduleNext();
    };

    pollNowRef.current = () => {
      switched = true;
      runTick();
    };
    const unsubscribeLive = live?.subscribe(() => { runTick(); });

    const onVisibilityChange = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (document.hidden) return;
      // T-450-1: "bei visibilitychange zurück auf sichtbar sofort einmal
      // nachladen, damit der erste Blick aktuell ist." Also treat regaining
      // visibility like any other interaction (resetPollInterval) instead of
      // resuming wherever the backoff had drifted to while unseen.
      resetPollInterval();
      runTick();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      reschedulePollRef.current = null;
      pollNowRef.current = null;
      unsubscribeLive?.();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [pollOnce, resetPollInterval]);

  // T-515-8: tell a push source which board is on screen.
  const viewedProjectName = state?.viewedProject || null;
  useEffect(() => {
    const live = getLiveUpdates();
    if (!live?.focus) return undefined;
    live.focus(viewedProjectName);
    return () => live.focus(null);
  }, [viewedProjectName]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      projectSwitchRef.current = null;
      queuedRetryRef.current = null;
      snapshotRequestRef.current.generation += 1;
      snapshotRequestRef.current.active?.controller.abort(new DOMException('Dashboard unmounted', 'AbortError'));
      snapshotRequestRef.current.active = null;
      taskRequestRef.current.generation += 1;
      taskRequestRef.current.active?.controller.abort(new DOMException('Dashboard unmounted', 'AbortError'));
      taskRequestRef.current.active = null;
    };
  }, []);

  const value = useMemo(() => ({
    state,
    viewProject,
    activateProject,
    deactivateProject,
    switchTab,
    toggleSidebar,
    refreshProjectsOnly,
    refreshTasks,
    retryConnection,
    openDesign,
    openTasksWithoutTopic,
    showIn,
    showTopic,
    staysIn,
    watchDesign,
    openSpec,
    applyTelegramTheme: applyTelegramThemeImpl,
    haptic,
    hapticNotification,
  }), [state, viewProject, activateProject, deactivateProject, switchTab, toggleSidebar, refreshProjectsOnly, refreshTasks, retryConnection, openDesign, openTasksWithoutTopic, showIn, showTopic, staysIn, watchDesign, openSpec]);

  return (
    <DashboardContext.Provider value={value}>
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const ctx = useContext(DashboardContext);
  if (!ctx) throw new Error('useDashboard must be used within DashboardProvider');
  return ctx;
}

export default DashboardContext;
