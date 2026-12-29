'use strict';

// In-memory session state for active Specify sessions.
// Schema: id, project, origin, transport, agentId, sourceNoteIds, sourceDescription,
//         status, clarifications, ambiguityScan, draftProposal, createdArtifacts,
//         failureState, createdAt, lastActivity

const _sessions = new Map(); // id → session object
let _sessionSeq = 0;
const { proposalIdentityOf } = require('./governance');

// T-541: sessions are kept in memory, also finished ones, because their result can be read
// again and a failed one be repeated. Far more than people and agents have at the same time.
const MAX_SESSIONS = 200;

/** Makes room for one more: finished sessions go first, the one that rests longest before the others. */
function makeRoom() {
  if (_sessions.size < MAX_SESSIONS) return;
  const finished = [..._sessions.values()].filter(s => isTerminal(s.status)).sort((a, b) => a.lastActivity - b.lastActivity);
  for (const { id } of finished.slice(0, _sessions.size - MAX_SESSIONS + 1)) _sessions.delete(id);
  if (_sessions.size >= MAX_SESSIONS) {
    throw Object.assign(new Error(`There are ${MAX_SESSIONS} unfinished Specify sessions already. Finish or abort some, or wait: one that rests for two hours is aborted.`), {
      code: 'SPECIFY_TOO_MANY_SESSIONS', status: 429,
    });
  }
}

function freezeProposalIdentity(identity) {
  if (!identity) return null;
  return Object.freeze({
    ...identity,
    titles: Object.freeze([...(identity.titles || [])]),
  });
}

function freezeBinding(binding) {
  return Object.freeze({
    ...binding,
    proposalIdentity: freezeProposalIdentity(binding.proposalIdentity),
  });
}

// Valid state transitions (directed graph)
const TRANSITIONS = {
  created: ['analyzing', 'error', 'aborted'],
  analyzing: ['clarifying', 'proposal-ready', 'error', 'aborted'],
  clarifying: ['proposal-ready', 'clarifying', 'error', 'aborted'],
  // proposal-ready → analyzing: user requested changes (revise loop)
  'proposal-ready': ['confirmed', 'analyzing', 'error', 'aborted'],
  confirmed: ['persisting', 'error', 'aborted'],
  persisting: ['done', 'error', 'aborted'],
  done: [],
  error: [],
  aborted: [],
};

/**
 * Create a new Specify session.
 * Throws if:
 *   - another active session has overlapping sourceNoteIds for same project
 *   - the agent already has an active session
 */
function createSession({ project, origin, sourceNoteIds = [], agentId, sourceDescription = '', transport = 'api', principalBinding = null, specifyRequest = null, structuredDecisions = null }) {
  if (!project) throw new Error('project is required');
  if (!agentId) throw new Error('agentId is required');

  // Check agent concurrency
  for (const s of _sessions.values()) {
    if (s.agentId === agentId && !isTerminal(s.status)) {
      throw new Error(`Agent "${agentId}" already has an active Specify session (${s.id})`);
    }
  }

  // Check duplicate sourceNoteIds per project
  if (sourceNoteIds.length > 0) {
    for (const s of _sessions.values()) {
      if (s.project === project && !isTerminal(s.status)) {
        const overlap = sourceNoteIds.filter(id => s.sourceNoteIds.includes(id));
        if (overlap.length > 0) {
          throw new Error(`Note(s) already in active Specify session ${s.id}: ${overlap.join(', ')}`);
        }
      }
    }
  }

  makeRoom();
  const now = Date.now();
  const id = `specify-${now}-${++_sessionSeq}`;
  let binding = principalBinding && typeof principalBinding === 'object'
    ? { ...principalBinding }
    : {
      kind: 'agent',
      actor: `agent:${agentId}`,
      humanId: null,
    };
  // Every session has an immutable session binding. A Dashboard-human
  // binding is supplied by the server's verified principal resolver; an
  // unverified/API session still gets a non-null binding for auditability.
  binding.sessionId = id;
  binding.createdAt = Number(binding.createdAt || now);
  binding.proposalVersion = 0;
  binding.proposalIdentity = null;
  binding.proposalBoundAt = null;
  binding = freezeBinding(binding);
  const session = {
    id,
    project,
    origin: origin || 'canvas',
    transport: transport || 'api',
    sourceNoteIds: [...sourceNoteIds],
    sourceDescription: sourceDescription || '',
    // T-447-4: a server-produced enforce rejection can be handed to this
    // endpoint unchanged. Keep the raw request and its structured decisions
    // on the session so the worker receives the same resolved context later.
    specifyRequest: specifyRequest && typeof specifyRequest === 'object'
      ? JSON.parse(JSON.stringify(specifyRequest)) : null,
    structuredDecisions: structuredDecisions && typeof structuredDecisions === 'object'
      ? JSON.parse(JSON.stringify(structuredDecisions))
      : (specifyRequest?.structuredDecisions && typeof specifyRequest.structuredDecisions === 'object'
        ? JSON.parse(JSON.stringify(specifyRequest.structuredDecisions)) : {}),
    agentId,
    principalBinding: binding,
    status: 'created',
    clarifications: [],
    ambiguityScan: null,
    revisionNotes: [],
    draftProposal: null,
    createdArtifacts: {
      specFiles: [],
      taskIds: [],
      cleanedNoteIds: [],
    },
    failureState: null,
    createdAt: now,
    lastActivity: now,
  };

  _sessions.set(session.id, session);
  return { ...session };
}

/**
 * Get session by ID.
 * Returns null if not found.
 */
function getSession(id) {
  const s = _sessions.get(id);
  return s ? { ...s } : null;
}

/**
 * Get the active (non-terminal) session for an agent.
 * Returns null if the agent has no active session.
 */
function getActiveSessionForAgent(agentId) {
  for (const s of _sessions.values()) {
    if (s.agentId === agentId && !isTerminal(s.status)) {
      return { ...s };
    }
  }
  return null;
}

/**
 * Check if a state transition is valid.
 */
function canTransition(fromStatus, toStatus) {
  if (!TRANSITIONS[fromStatus]) return false;
  return TRANSITIONS[fromStatus].includes(toStatus);
}

/**
 * Check if a status is terminal (no further transitions).
 */
function isTerminal(status) {
  return status === 'done' || status === 'error' || status === 'aborted';
}

/**
 * Update session fields and bump lastActivity.
 * Validates state transition if status is being changed.
 * Returns updated session or null if not found.
 * Throws if transition is invalid.
 */
function updateSession(id, patch) {
  const s = _sessions.get(id);
  if (!s) return null;

  if (Object.prototype.hasOwnProperty.call(patch, 'principalBinding')) {
    throw new Error('principalBinding is server-managed and cannot be updated directly');
  }

  // If status is changing, validate transition
  if (patch.status && patch.status !== s.status) {
    if (!canTransition(s.status, patch.status)) {
      throw new Error(`Invalid state transition: ${s.status} → ${patch.status}`);
    }
  }

  const now = Math.max(Date.now(), s.lastActivity + 1);
  const proposalBoundAt = Date.now();
  Object.assign(s, patch, { lastActivity: now });
  if (Object.prototype.hasOwnProperty.call(patch, 'draftProposal')) {
    const identity = proposalIdentityOf(patch.draftProposal);
    s.principalBinding = freezeBinding({
      ...s.principalBinding,
      proposalVersion: (s.principalBinding?.proposalVersion || 0) + 1,
      proposalIdentity: identity,
      proposalBoundAt,
    });
  }
  return { ...s };
}

/**
 * Transition to 'error' state with failure details.
 * Returns updated session or null if not found.
 */
function recordFailure(id, action, error) {
  return updateSession(id, {
    status: 'error',
    failureState: {
      action,
      error: error.message || String(error),
      timestamp: Date.now(),
    },
  });
}

/**
 * Abort a session (sets status to 'aborted').
 * Returns updated session or null if not found.
 */
function abortSession(id) {
  return updateSession(id, { status: 'aborted' });
}

/**
 * Recover a session from 'error' back to 'analyzing' so a retry can run.
 * 'error' is terminal in the transition graph, so this is the one sanctioned
 * bypass (T-262-11 retry semantics): only error → analyzing, nothing else.
 * Returns updated session, or null if not found / not in error state.
 */
function recoverFromError(id) {
  const s = _sessions.get(id);
  if (!s || s.status !== 'error') return null;
  s.status = 'analyzing';
  s.failureState = null;
  s.lastActivity = Math.max(Date.now(), s.lastActivity + 1);
  return { ...s };
}

/**
 * Mark session as done (sets status to 'done').
 * Returns updated session or null if not found.
 */
function completeSession(id) {
  return updateSession(id, { status: 'done' });
}

/**
 * Abort all sessions older than maxAgeMs (default 2h).
 * Returns count of sessions that were aborted.
 */
function cleanupExpired(maxAgeMs = 2 * 60 * 60 * 1000) {
  const cutoff = Date.now() - maxAgeMs;
  let count = 0;
  for (const s of _sessions.values()) {
    if (!isTerminal(s.status) && s.lastActivity < cutoff) {
      s.status = 'aborted';
      count++;
    }
  }
  return count;
}

/**
 * List sessions with optional filters.
 * opts: { project?, status?, agentId? }
 */
function listSessions({ project, status, agentId } = {}) {
  const results = [];
  for (const s of _sessions.values()) {
    if (project && s.project !== project) continue;
    if (status && s.status !== status) continue;
    if (agentId && s.agentId !== agentId) continue;
    results.push({ ...s });
  }
  return results;
}

module.exports = {
  MAX_SESSIONS,
  createSession,
  getSession,
  getActiveSessionForAgent,
  updateSession,
  recordFailure,
  abortSession,
  recoverFromError,
  completeSession,
  cleanupExpired,
  listSessions,
  canTransition,
  isTerminal,
};
