/**
 * FlowBoard HTTP adapter for the OpenClaw Gateway facade (T-487-7, ADR-0040).
 *
 * It serves three callers: the "needs me" query, the change poll (project
 * list and board digest) and the API passthrough the native dashboard uses
 * for everything else (ADR-0042).
 *
 * The Gateway process talks to the FlowBoard dashboard over loopback HTTP. It
 * authenticates with a shared service credential (`serviceToken` plugin config
 * / `FLOWBOARD_SERVICE_TOKEN` on the server) and forwards the *Gateway-verified*
 * principal in `X-FlowBoard-Gateway-*` headers. FlowBoard ignores those headers
 * completely unless the bearer token matched, so they carry no authority of
 * their own — the token is what makes them trustworthy.
 *
 * Nothing here logs or echoes the token, and FlowBoard's own 4xx message is
 * surfaced verbatim while stacks and response bodies stay inside this module.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORWARDED_RESPONSE_HEADERS,
  MAX_RESPONSE_BODY,
  PASSTHROUGH_READ_TIMEOUT_MS,
  PASSTHROUGH_WRITE_TIMEOUT_MS,
  checkApiRequest,
  refusalResponse,
} from './api-passthrough.js';

const require = createRequire(import.meta.url);
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { joinApiPath, resolveDashboardBaseUrl } = require(join(PACKAGE_ROOT, 'dashboard', 'flowboard-url.cjs'));
const { isLoopbackHost } = require(join(PACKAGE_ROOT, 'dashboard', 'host-utils.js'));

/** Read timeout for a single dashboard call. Loopback: fast, never unbounded. */
export const DEFAULT_TIMEOUT_MS = 3000;

const MAX_ERROR_MESSAGE = 300;
const HEADER_MAX = 256;
const NOTE_MAX = 120;

/**
 * Bounds for one `tasks.needingMe` answer.
 *
 * The blocked/stalled lane is one cross-project call (`GET /api/tasks/stuck`,
 * served from the dashboard's in-memory projection). The review lane has no
 * cross-project endpoint, so it is fetched per project — but only for projects
 * whose `taskCounts.review` is already non-zero in the project list, and never
 * for more than MAX_REVIEW_PROJECTS of them. Worst case is therefore
 * 2 + MAX_REVIEW_PROJECTS loopback calls, independent of board size.
 */
export const MAX_REVIEW_PROJECTS = 8;
export const MAX_NEEDS_ME_ITEMS = 100;
export const DEFAULT_NEEDS_ME_LIMIT = 40;

/** Board bounds — the mirror of openclaw/contract.js, enforced before the wire. */
export const MAX_TASK_LIST_LIMIT = 500;
export const DEFAULT_TASK_LIST_LIMIT = 300;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;
export const MAX_DETAIL_LENGTH = 200;

/** Errors the host turns into a feature-operation failure, message only. */
export class FlowBoardAdapterError extends Error {
  constructor(message, code = 'flowboard_unavailable') {
    super(message);
    this.name = 'FlowBoardAdapterError';
    this.code = code;
  }
}

/**
 * The error a feature handler rethrows for an adapter failure.
 *
 * It carries FlowBoard's message and its `code` unchanged — so a client can
 * branch on `SPECIFY_REQUIRED`, `NOT_OWNER` or `NOT_IN_REVIEW` exactly as the
 * dashboard does — and nothing else: no stack from this module, no cause
 * chain, no response body.
 *
 * It is a class of its own, not a plain Error, because the feature SDK does
 * not forward a thrown error's message: `defineFeaturePlugin` turns only its
 * private validation error into a `{ ok: false, code }` result. 2026.9.x
 * rethrows everything else, which the Gateway reports as "plugin session
 * action failed" (verified on 2026.9.6); 2026.12.x reports it as
 * OPERATION_FAILED. The session-action wrapper installed by
 * `withRefusalEnvelopes` recognises exactly this class and answers with the
 * refusal envelope the Gateway does forward. Nothing else may be an instance
 * of it.
 */
export class FlowBoardFeatureRefusal extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'FlowBoardFeatureRefusal';
    this.code = code;
  }
}

/** Longest refusal text the envelope carries (the Control UI shows 300). */
export const MAX_REFUSAL_MESSAGE = 300;

/**
 * Map an adapter failure to the refusal the feature layer reports. Anything
 * that is not an adapter error is returned as it is; the host already reports
 * those without their internals.
 */
export function toFeatureError(error) {
  if (error instanceof FlowBoardAdapterError) {
    return new FlowBoardFeatureRefusal(error.message, error.code);
  }
  return error;
}

/**
 * The session-action result for a refusal, or null for anything else.
 *
 * `{ ok: false, error, code }` is the failure shape the Gateway forwards to
 * the caller unchanged (PluginsSessionActionFailureResultSchema). The message
 * is bounded and the code is only passed on when it is a short string.
 */
export function refusalEnvelope(error) {
  if (!(error instanceof FlowBoardFeatureRefusal)) return null;
  const message = typeof error.message === 'string' && error.message ? error.message : 'FlowBoard refused the request';
  const envelope = { ok: false, error: message.slice(0, MAX_REFUSAL_MESSAGE) };
  if (typeof error.code === 'string' && error.code) envelope.code = error.code.slice(0, 64);
  return envelope;
}

/**
 * Refusals raised while a session action runs, keyed by the host's action
 * object. The feature SDK passes that same object to the operation handler as
 * `context.action`, so the handler can leave its refusal here even when the
 * SDK swallows the thrown error (see wrapSessionActionHandler).
 */
const pendingRefusals = new WeakMap();

/**
 * Remember a FlowBoard refusal for the session action in `context`. A no-op
 * for anything that is not a refusal or not a session-action call (tool and
 * command callers see the thrown error directly).
 */
export function noteRefusal(context, error) {
  if (!(error instanceof FlowBoardFeatureRefusal)) return;
  const action = context?.source === 'session-action' ? context.action : null;
  if (action && typeof action === 'object') pendingRefusals.set(action, error);
}

function takeRefusal(action) {
  if (!action || typeof action !== 'object') return null;
  const refusal = pendingRefusals.get(action) ?? null;
  pendingRefusals.delete(action);
  return refusal;
}

/**
 * Wrap one session-action handler so a FlowBoard refusal becomes the failure
 * envelope `{ ok: false, error, code }` on every feature-SDK generation:
 *
 *  - 2026.9.x `defineFeaturePlugin` rethrows anything but its own validation
 *    error, so the refusal arrives here as a thrown error.
 *  - 2026.12.x catches every error itself and answers
 *    `{ ok: false, code: 'OPERATION_FAILED' }`, which drops our code. The
 *    refusal noted for this action (noteRefusal) replaces that failure, but
 *    only when the failure carries the noted refusal's own message.
 *
 * Every other error and every other result passes through untouched; a
 * non-refusal error keeps the host's own, detail-free failure.
 *
 * A handler is never wrapped twice: on 2026.9.x `session.controls` delegates
 * to the host's older registrar on the real API object, not on the view
 * built by withRefusalEnvelopes, so the registration path passes through
 * exactly one wrapper.
 */
export function wrapSessionActionHandler(handler) {
  if (typeof handler !== 'function') return handler;
  return async function flowBoardSessionAction(...args) {
    const action = args[0];
    let result;
    try {
      result = await handler.apply(this, args);
    } catch (error) {
      // Only a refusal thrown by the handler itself is answered; the noted
      // one is merely cleaned up so it cannot leak into a later call.
      const envelope = refusalEnvelope(error);
      takeRefusal(action);
      if (envelope) return envelope;
      throw error;
    }
    const noted = takeRefusal(action);
    if (noted && result && typeof result === 'object' && result.ok === false && result.error === noted.message) {
      return refusalEnvelope(noted);
    }
    return result;
  };
}

/** A proxy may only answer `key` differently if the target allows it. */
function canShadow(target, key) {
  const own = Object.getOwnPropertyDescriptor(target, key);
  return !own || own.configurable !== false || own.writable !== false;
}

/** `target` with some keys answered by `overrides`, everything else bound to it. */
function overlay(target, overrides) {
  return new Proxy(target, {
    get(object, key) {
      if (Object.prototype.hasOwnProperty.call(overrides, key)) return overrides[key];
      const value = Reflect.get(object, key, object);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

/**
 * `controls` with its session-action registrar swapped for `register`. The
 * registrar is recognised by identity (`original`), so the property name is
 * written out only where it is called.
 */
function controlsView(controls, original, register) {
  return new Proxy(controls, {
    get(object, key) {
      const value = Reflect.get(object, key, object);
      if (value === original) return register;
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

/** True unless some own property of `controls` holding `original` is frozen in place. */
function registrarIsShadowable(controls, original) {
  return Object.values(Object.getOwnPropertyDescriptors(controls)).every(
    (descriptor) => descriptor.value !== original || descriptor.configurable !== false || descriptor.writable !== false,
  );
}

/**
 * The plugin API as the feature SDK should see it: identical, except that
 * every session action it registers answers a FlowBoard refusal with
 * `{ ok: false, error, code }`.
 *
 * Session actions are registered through `api.session.controls`, the only
 * registrar OpenClaw 2026.12 offers. Hosts that have it (checked on the
 * 2026.9.6 build pin and on 2026.12) get a wrapped one; on 2026.9.x it
 * delegates to the host's older registrar on the real API object, not on this
 * view, so a handler is wrapped exactly once.
 *
 * The 2026.9.x feature SDK's `defineFeaturePlugin` reads `registerSessionAction`
 * at the API root (`feature-plugin.ts`). We answer that read with the
 * `session.controls` registrar, so 9.x keeps the refusal codes and FlowBoard
 * never reaches the host's root registrar itself; 2026.12.x calls
 * `session.controls` directly. The root override is the single place the
 * name appears off `controls` (a guard in test-plugin-entry-compat.js pins it)
 * and is only installed on a host whose API actually has that root key.
 *
 * A refusal is thrown before any output exists, so no output schema ever sees
 * the envelope; the Gateway validates it only against the generic failure
 * shape, which it matches.
 *
 * Everything else is the real API: other members are read from it and its
 * methods are bound to it, so `api.id`, `api.pluginConfig`, `api.logger` and
 * the host's own registration wrappers behave exactly as before. A host
 * without `session.controls`, or one whose API cannot be shadowed along that
 * path, gets its API unchanged — refusals then read as the host's generic
 * failure, nothing breaks.
 */
export function withRefusalEnvelopes(api) {
  const session = api && typeof api === 'object' ? api.session : null;
  const controls = session && typeof session === 'object' ? session.controls : null;
  if (!controls || typeof controls !== 'object') return api;
  if (typeof controls.registerSessionAction !== 'function') return api;
  const original = controls.registerSessionAction;
  if (!canShadow(api, 'session') || !canShadow(session, 'controls') || !registrarIsShadowable(controls, original)) {
    return api;
  }
  const register = (action, ...rest) =>
    controls.registerSessionAction(
      action && typeof action === 'object' ? { ...action, handler: wrapSessionActionHandler(action.handler) } : action,
      ...rest,
    );
  const rootOverrides = { session: overlay(session, { controls: controlsView(controls, original, register) }) };
  // 9.x SDK: defineFeaturePlugin reads the registrar at the API root; answer with the controls registrar.
  if (Reflect.has(api, 'registerSessionAction') && canShadow(api, 'registerSessionAction')) rootOverrides.registerSessionAction = register;
  return overlay(api, rootOverrides);
}

function boundedHeaderValue(value) {
  if (typeof value !== 'string') return null;
  // Header values must stay single-line ASCII-safe: a display name is free
  // text and could otherwise smuggle a CR/LF into the request.
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').trim();
  if (!cleaned) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1F\x7F]/.test(cleaned)) return null;
  return cleaned.slice(0, HEADER_MAX);
}

/**
 * Build the principal headers for one call.
 *
 * `principal` comes from the Gateway connection (see flowboard-plugin.js), not
 * from operation input — except `sessionKey`/`agentId`, which are descriptive
 * routing context. A caller without a Gateway profile (CLI, agent tool) sends
 * no profile headers at all; FlowBoard then resolves the trusted local
 * operator instead of a verified human.
 */
export function buildPrincipalHeaders(principal) {
  const headers = {};
  if (!principal || typeof principal !== 'object') return headers;
  const profileId = boundedHeaderValue(principal.profileId);
  if (profileId) {
    headers['X-FlowBoard-Gateway-Profile-Id'] = profileId;
    const displayName = boundedHeaderValue(principal.displayName);
    if (displayName) headers['X-FlowBoard-Gateway-Profile-Name'] = displayName;
  }
  const scopes = Array.isArray(principal.scopes)
    ? principal.scopes.map(boundedHeaderValue).filter(Boolean).slice(0, 16)
    : [];
  if (scopes.length) headers['X-FlowBoard-Gateway-Scopes'] = scopes.join(',');
  const agentId = boundedHeaderValue(principal.agentId);
  if (agentId) headers['X-FlowBoard-Gateway-Agent-Id'] = agentId;
  const sessionKey = boundedHeaderValue(principal.sessionKey);
  if (sessionKey) headers['X-FlowBoard-Gateway-Session-Key'] = sessionKey;
  return headers;
}

function shortMessage(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return (text || fallback).slice(0, MAX_ERROR_MESSAGE);
}

function boundedNote(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, NOTE_MAX) : null;
}

function nonNegativeInt(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function optionalAgent(value) {
  return typeof value === 'string' && value ? value.slice(0, 64) : null;
}

/**
 * Turn one `GET /api/tasks/stuck` entry into a "needing me" row.
 *
 * FlowBoard's stall detection is the authority on *why* something is stuck
 * (hzl-service `getStuckTasks`): `blocked`/`waiting` come from the canonical
 * work state, `stale`/`expired`/`routed-unclaimed`/`check-again` from lease
 * and checkpoint evidence. Only the blocked state is its own lane here; the
 * rest share the `stuck` reason with the evidence in `note`.
 */
export function stuckEntryToItem(entry) {
  const id = typeof entry?.taskId === 'string' && entry.taskId ? entry.taskId : entry?.id;
  const project = typeof entry?.project === 'string' ? entry.project : '';
  if (typeof id !== 'string' || !id || !project) return null;
  const reason = entry?.reason;
  const details = entry?.workStateDetails || {};
  let note = null;
  if (reason === 'blocked' || reason === 'waiting') {
    const who = boundedNote(details.waitingFor || details.responsible);
    note = boundedNote(details.reason) || (who ? `waiting for ${who}` : null);
    if (!note && reason === 'waiting') note = 'waiting';
  } else if (reason === 'stale') {
    note = `no checkpoint for ${nonNegativeInt(entry.staleMinutes)} min`;
  } else if (reason === 'expired') {
    note = `lease expired ${nonNegativeInt(entry.expiredMinutes)} min ago`;
  } else if (reason === 'routed-unclaimed') {
    const routed = optionalAgent(entry.routedAgent);
    note = routed ? `routed to ${routed}, never claimed` : 'routed but never claimed';
  } else if (reason === 'check-again') {
    note = 'scheduled re-check is due';
  }
  return {
    project: project.slice(0, 64),
    id: id.slice(0, 64),
    title: String(entry?.title ?? '').slice(0, 256),
    status: String(entry?.status ?? 'unknown').slice(0, 32),
    workState: String(entry?.workState ?? 'working').slice(0, 32),
    reason: reason === 'blocked' ? 'blocked' : 'stuck',
    agent: optionalAgent(entry?.agent),
    note: boundedNote(note),
  };
}

/** A task the human still has to approve. The review lane is the inbox. */
export function reviewTaskToItem(project, task) {
  const id = typeof task?.id === 'string' ? task.id : '';
  if (!id) return null;
  return {
    project: String(project).slice(0, 64),
    id: id.slice(0, 64),
    title: String(task?.title ?? '').slice(0, 256),
    status: 'review',
    workState: String(task?.workState ?? 'working').slice(0, 32),
    reason: 'review',
    agent: optionalAgent(task?.agent),
    note: null,
  };
}

/**
 * Order the answer the way the operator reads it: approvals first (they are a
 * decision only a human can make), then blocked, then stalled work, each
 * oldest-project-first by name so the list does not reshuffle between polls.
 */
export function sortNeedsMe(items) {
  const rank = { review: 0, blocked: 1, stuck: 2 };
  return [...items].sort((a, b) => {
    const byReason = (rank[a.reason] ?? 9) - (rank[b.reason] ?? 9);
    if (byReason !== 0) return byReason;
    const byProject = a.project.localeCompare(b.project);
    return byProject !== 0 ? byProject : a.id.localeCompare(b.id);
  });
}

/* ------------------------------------------------------------------ board */

function boundedText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function boundedOrNull(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function enumOr(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

const WORK_STATES = ['working', 'waiting', 'blocked', 'paused'];
const PRIORITIES = ['low', 'medium', 'high'];

/**
 * Bound the canonical work-state details without reinterpreting them.
 *
 * FlowBoard owns what these mean and always answers with all four fields
 * (null where unset), so this only truncates free text and drops anything the
 * contract does not declare. `setAt` is deliberately not forwarded: it is
 * server-owned bookkeeping, and `enteredStatusAt` already tells a card how
 * long the task has been where it is.
 */
export function projectWorkStateDetails(details) {
  const source = details && typeof details === 'object' && !Array.isArray(details) ? details : {};
  return {
    reason: boundedOrNull(source.reason, MAX_DETAIL_LENGTH),
    waitingFor: boundedOrNull(source.waitingFor, MAX_DETAIL_LENGTH),
    responsible: boundedOrNull(source.responsible, MAX_DETAIL_LENGTH),
    checkAgainAt: boundedOrNull(source.checkAgainAt, 64),
  };
}

/**
 * Five fields of FlowBoard's stall indicator, or null.
 *
 * The stored object also routes notifications (owner kind, delivery channel,
 * wake agent, available actions). None of that is a board's business, and
 * every field forwarded here is one more thing an unsandboxed bundle could
 * leak, so the chip gets what a chip draws and nothing else.
 */
export function projectStuckIndicator(indicator) {
  if (!indicator || typeof indicator !== 'object' || Array.isArray(indicator)) return null;
  if (indicator.active !== true) return null;
  return {
    active: true,
    reason: boundedOrNull(indicator.reason, 32),
    message: boundedOrNull(indicator.message, MAX_DETAIL_LENGTH),
    since: boundedOrNull(indicator.since, 64),
    detectedAt: boundedOrNull(indicator.detectedAt, 64),
  };
}

/**
 * One FlowBoard task as the contract's board card.
 *
 * Pure and total: it never throws on a partial task, because the same
 * function projects a list row, a single-task read, and the task a write
 * action answered with — and those three FlowBoard shapes differ slightly
 * (the write endpoints answer with less enrichment than the list does).
 */
export function projectTask(task) {
  const source = task && typeof task === 'object' ? task : {};
  const tags = Array.isArray(source.tags)
    ? source.tags.filter((tag) => typeof tag === 'string').slice(0, MAX_TAGS).map((tag) => tag.slice(0, MAX_TAG_LENGTH))
    : [];
  const subtaskCount = Array.isArray(source.subtaskIds)
    ? Math.min(source.subtaskIds.length, MAX_TASK_LIST_LIMIT)
    : 0;
  return {
    id: boundedText(source.id, 64),
    title: boundedText(source.title, 256),
    // Not defaulted: an unknown status is a real contract drift between
    // FlowBoard and the Gateway, and the host's output validation is the
    // only place that would ever notice it.
    status: boundedText(source.status, 32),
    workState: enumOr(source.workState, WORK_STATES, 'working'),
    workStateDetails: projectWorkStateDetails(source.workStateDetails),
    stuckIndicator: projectStuckIndicator(source.stuckIndicator),
    priority: enumOr(source.priority, PRIORITIES, 'medium'),
    agent: optionalAgent(source.agent),
    parentId: boundedOrNull(source.parentId, 64),
    subtaskCount,
    tags,
    order: Number.isFinite(source.order) ? source.order : null,
    enteredStatusAt: boundedOrNull(source.enteredStatusAt, 64),
    created: boundedOrNull(source.created, 64),
    leaseUntil: boundedOrNull(source.leaseUntil, 64),
    specExists: source.specExists === true,
  };
}

/**
 * Board order: FlowBoard's manual per-column rank first, then the task id.
 *
 * Unranked tasks sort after ranked ones rather than before: a column where
 * someone has dragged two cards to the top should show those two first, not
 * bury them under everything that was never touched. Ids compare
 * numeric-aware so T-9 precedes T-10.
 */
export function compareTasks(a, b) {
  const left = Number.isFinite(a?.order) ? a.order : null;
  const right = Number.isFinite(b?.order) ? b.order : null;
  if (left !== right) {
    if (left === null) return 1;
    if (right === null) return -1;
    return left - right;
  }
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''), 'en', { numeric: true });
}

/**
 * Read the service credential from the plugin config.
 *
 * The manifest declares `serviceToken` under `configContracts.secretInputs`,
 * so a host with SecretRef support hands the plugin the *resolved* string.
 * An object that still looks like a SecretRef means the host did not resolve
 * it (an older host, or a surface that loads plugins without the runtime
 * secrets snapshot). It is never sent: the facade falls back to the local
 * operator and the caller can say why, without echoing any part of it.
 */
export function readServiceToken(pluginConfig) {
  const raw = pluginConfig?.serviceToken;
  if (typeof raw === 'string') return { token: raw.trim(), unresolved: false };
  const unresolved = Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.source === 'string';
  return { token: '', unresolved };
}

/**
 * Whether the service credential may go to this address (T-541): on this machine, or
 * encrypted. Whoever reads it on the way can act as any Gateway profile.
 */
export function mayCarryServiceToken(baseUrl) {
  const { protocol, hostname } = new URL(baseUrl);
  return protocol === 'https:' || isLoopbackHost(hostname.replace(/^\[|\]$/g, ''));
}

/**
 * Create an adapter bound to one plugin configuration.
 *
 * `pluginConfig` is the same object the project-context hook reads, so one
 * `dashboardBaseUrl`/`dashboardPort` setting drives the hook, the UI, and this
 * facade.
 */
export function createFlowBoardAdapter(pluginConfig = {}, options = {}) {
  const baseUrl = () => resolveDashboardBaseUrl(pluginConfig || {});
  const { token: serviceToken, unresolved: serviceTokenUnresolved } = readServiceToken(pluginConfig);
  const mayCarryToken = () => Boolean(serviceToken) && mayCarryServiceToken(baseUrl());
  // With the credential, and then never on to where a redirect points.
  const credentials = () => (mayCarryToken() ? { headers: { Authorization: `Bearer ${serviceToken}` }, init: { redirect: 'manual' } } : { headers: {}, init: {} });
  const isRedirect = response => response.status >= 300 && response.status < 400 && response.status !== 304;
  const fetchImpl = options.fetch || globalThis.fetch;
  // The trash timestamp is made here, in the Gateway process, never taken
  // from the caller. Injectable only so a test can pin it.
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const taskPath = (project, id) => `/api/projects/${encodeURIComponent(project)}/tasks/${encodeURIComponent(id)}`;

  async function call(method, apiPath, { principal, body, timeoutMs } = {}) {
    const url = joinApiPath(baseUrl(), apiPath);
    const credential = credentials();
    const headers = { Accept: 'application/json', ...buildPrincipalHeaders(principal), ...credential.headers };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let response;
    try {
      response = await fetchImpl(url, {
        ...credential.init,
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs || DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      // Never surface the cause chain: it can contain the request headers.
      const reason = err?.name === 'TimeoutError' ? 'timed out' : 'is unreachable';
      throw new FlowBoardAdapterError(`FlowBoard dashboard ${reason} at ${baseUrl()}`);
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (isRedirect(response)) {
      throw new FlowBoardAdapterError(`FlowBoard dashboard at ${baseUrl()} redirects elsewhere. Set dashboardBaseUrl to its final address`);
    }
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) {
        throw new FlowBoardAdapterError(
          shortMessage(payload?.error, `FlowBoard rejected the request (HTTP ${response.status})`),
          typeof payload?.code === 'string'
            ? payload.code.slice(0, 64)
            : // A 404 without a code of its own is FlowBoard saying the task
              // (or its project) is gone; the native page closes on this code.
              response.status === 404
              ? 'flowboard_not_found'
              : 'flowboard_rejected',
        );
      }
      throw new FlowBoardAdapterError(`FlowBoard dashboard returned HTTP ${response.status}`);
    }
    return payload && typeof payload === 'object' ? payload : {};
  }

  /**
   * Replay one dashboard-client request (T-515-1, ADR-0042).
   *
   * Status, the few headers the React client reads, and the body go back
   * verbatim so the client keeps its own error handling. The request is
   * checked against the allow-list first; the principal headers and the
   * service credential are added here exactly as for every other call, never
   * taken from the caller.
   */
  async function passthrough(principal, request, { allowWrite = false } = {}) {
    const checked = checkApiRequest(request, { allowWrite });
    if (!checked.ok) return refusalResponse(checked);
    const credential = credentials();
    const headers = { Accept: 'application/json', 'X-FlowBoard-Client': 'dashboard', ...buildPrincipalHeaders(principal), ...credential.headers };
    if (request.body !== undefined) headers['Content-Type'] = request.contentType || 'application/json';
    const confirmation = boundedHeaderValue(request.sensitiveConfirmation);
    if (confirmation) headers['X-FlowBoard-Sensitive-Confirmation'] = confirmation;
    const ifNoneMatch = boundedHeaderValue(request.ifNoneMatch);
    if (ifNoneMatch && checked.method === 'GET') headers['If-None-Match'] = ifNoneMatch;

    let response;
    let body;
    try {
      response = await fetchImpl(joinApiPath(baseUrl(), checked.path), {
        ...credential.init,
        method: checked.method,
        headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: AbortSignal.timeout(checked.method === 'GET' ? PASSTHROUGH_READ_TIMEOUT_MS : PASSTHROUGH_WRITE_TIMEOUT_MS),
      });
      body = await response.text();
    } catch (err) {
      // Never surface the cause chain: it can contain the request headers.
      const reason = err?.name === 'TimeoutError' ? 'timed out' : 'is unreachable';
      return refusalResponse({ status: 502, code: 'GATEWAY_UPSTREAM_UNAVAILABLE', error: `FlowBoard dashboard ${reason} at ${baseUrl()}` });
    }
    if (isRedirect(response)) {
      return refusalResponse({ status: 502, code: 'GATEWAY_UPSTREAM_REDIRECT', error: `FlowBoard dashboard at ${baseUrl()} redirects elsewhere. Set dashboardBaseUrl to its final address` });
    }
    if (body.length > MAX_RESPONSE_BODY) {
      return refusalResponse({ status: 502, code: 'GATEWAY_RESPONSE_TOO_LARGE', error: 'The FlowBoard response is too large for the Gateway transport' });
    }
    const forwarded = {};
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = response.headers?.get?.(name);
      if (typeof value === 'string' && value) forwarded[name] = value.slice(0, 512);
    }
    return { status: response.status, headers: forwarded, body };
  }

  return {
    passthrough,
    dashboardUrl: baseUrl,
    hasServiceToken: () => Boolean(serviceToken),
    serviceTokenUnresolved: () => serviceTokenUnresolved,
    /** There is a token, but not for this address, see mayCarryServiceToken. */
    serviceTokenWithheld: () => Boolean(serviceToken) && !mayCarryToken(),

    // T-521: the reads and the one write the task-discipline hooks need. They
    // run without a Gateway connection, so FlowBoard sees the local operator.
    async getStatus(agentId, sessionKey) {
      const query = new URLSearchParams({ agentId });
      if (sessionKey) query.set('sessionKey', sessionKey);
      return call('GET', `/api/status?${query}`);
    },
    async getTask(project, id) {
      const payload = await call('GET', taskPath(project, id));
      return payload.task && typeof payload.task === 'object' ? payload.task : null;
    },
    async addCheckpoint(project, id, { agent, message, sessionKey } = {}) {
      return call('POST', `${taskPath(project, id)}/checkpoint`, {
        body: { agent, message, ...(sessionKey ? { sessionKey } : {}) },
      });
    },
    async listStuck() {
      const payload = await call('GET', '/api/tasks/stuck');
      return payload.stuck && typeof payload.stuck === 'object' ? payload.stuck : {};
    },

    async listProjects(principal) {
      const payload = await call('GET', '/api/projects', { principal });
      const rows = Array.isArray(payload.projects) ? payload.projects : [];
      return rows.map((project) => ({
        name: String(project?.name ?? ''),
        status: String(project?.status ?? 'unknown'),
        counts: {
          review: nonNegativeInt(project?.taskCounts?.review),
          blocked: nonNegativeInt(project?.taskCounts?.blocked),
        },
      }));
    },

    /**
     * Everything waiting on the human, in one bounded answer.
     *
     * Two sources, deliberately: the review lane is FlowBoard's approve gate
     * (a status), the blocked/stalled lane is its stall detection (a live
     * projection). Merging them here — instead of in the browser — keeps the
     * definition of "needs me" server-side and identical for every client.
     */
    async listNeedingMe(principal, { project, limit } = {}) {
      const max = Math.min(
        Math.max(Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_NEEDS_ME_LIMIT, 1),
        MAX_NEEDS_ME_ITEMS,
      );
      const projects = await this.listProjects(principal);
      const inScope = project ? projects.filter((entry) => entry.name === project) : projects;
      if (project && inScope.length === 0) {
        throw new FlowBoardAdapterError(`Unknown project: ${project}`, 'flowboard_unknown_project');
      }
      const names = new Set(inScope.map((entry) => entry.name));

      // Lane 1 — blocked and stalled, one call for the whole board.
      let attention = [];
      try {
        const stuck = await call('GET', '/api/tasks/stuck', { principal });
        const combined = Array.isArray(stuck?.stuck?.combined) ? stuck.stuck.combined : [];
        attention = combined
          .map(stuckEntryToItem)
          .filter((item) => item && names.has(item.project));
      } catch (error) {
        // Stall detection is best-effort: the approve gate must still render.
        if (!(error instanceof FlowBoardAdapterError)) throw error;
      }

      // Lane 2 — the review inbox, only where the project list already says
      // there is something to approve.
      const reviewProjects = inScope
        .filter((entry) => entry.counts.review > 0)
        .sort((a, b) => b.counts.review - a.counts.review || a.name.localeCompare(b.name));
      const scanned = reviewProjects.slice(0, MAX_REVIEW_PROJECTS);
      const reviewLists = await Promise.all(
        scanned.map(async (entry) => {
          // Deliberately not `listTasks`: that projection is the `tasks.list`
          // contract shape and drops `workState`, which this lane displays.
          const payload = await call('GET', `/api/projects/${encodeURIComponent(entry.name)}/tasks?status=review`, {
            principal,
          });
          // A trashed task keeps its status; it is still not waiting on anyone.
          const rows = Array.isArray(payload.tasks) ? payload.tasks.filter((task) => !task?.trashedAt) : [];
          return rows.map((task) => reviewTaskToItem(entry.name, task)).filter(Boolean);
        }),
      );

      const all = sortNeedsMe([...reviewLists.flat(), ...attention]);
      return {
        items: all.slice(0, max),
        truncated: all.length > max || reviewProjects.length > scanned.length,
        scannedProjects: scanned.length,
      };
    },

    /**
     * One project's board.
     *
     * Archived tasks are excluded by default because a board draws the work
     * that is still live. Asking for `status: "archived"` is the one case
     * where that default is wrong — the query would be empty by construction
     * — so it implies `includeArchived`, and the caller gets the column it
     * asked for instead of a silently empty one (the same failure mode T-463
     * fixed for the inert `status` filter).
     *
     * Trashed tasks are never cards (T-499). FlowBoard's task list still
     * returns them — its own board filters `trashedAt` client-side and shows
     * them only in the Trash view — so the filter has to live here, before
     * the limit, or a board of trashed work would also eat the page.
     */
    async listTasks(principal, { project, status, includeArchived, limit } = {}) {
      const max = Math.min(
        Math.max(Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_TASK_LIST_LIMIT, 1),
        MAX_TASK_LIST_LIMIT,
      );
      const query = new URLSearchParams();
      if (status) query.set('status', status);
      if (includeArchived === true || status === 'archived') query.set('includeArchived', 'true');
      const search = query.toString();
      const suffix = search ? `?${search}` : '';
      const payload = await call('GET', `/api/projects/${encodeURIComponent(project)}/tasks${suffix}`, { principal });
      const rows = Array.isArray(payload.tasks) ? payload.tasks.filter((task) => !task?.trashedAt) : [];
      const tasks = rows.map(projectTask).sort(compareTasks);
      return { tasks: tasks.slice(0, max), truncated: tasks.length > max };
    },
  };
}

export default createFlowBoardAdapter;
