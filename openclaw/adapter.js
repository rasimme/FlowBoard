/**
 * FlowBoard HTTP adapter for the OpenClaw Gateway facade (T-487-7, ADR-0040).
 *
 * It serves three callers: the change poll (project list and board digest), the
 * hooks (task-discipline.js, subagent-parents.js), and the API passthrough the
 * native dashboard uses for everything else (ADR-0042).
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

/** Board bounds — the mirror of openclaw/contract.js, enforced before the wire. */
export const MAX_TASK_LIST_LIMIT = 500;
export const DEFAULT_TASK_LIST_LIMIT = 300;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;
export const MAX_DETAIL_LENGTH = 200;

/** What went wrong with a call, with FlowBoard's own message and code where it gave one. */
export class FlowBoardAdapterError extends Error {
  constructor(message, code = 'flowboard_unavailable') {
    super(message);
    this.name = 'FlowBoardAdapterError';
    this.code = code;
  }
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

function nonNegativeInt(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function optionalAgent(value) {
  return typeof value === 'string' && value ? value.slice(0, 64) : null;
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
    /** T-577-2: the conversation `parentSessionKey` started the one of a subagent. */
    async noteParent(sessionKey, parentSessionKey) {
      return call('PUT', '/api/session-context', { body: { sessionKey, parentSessionKey } });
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
