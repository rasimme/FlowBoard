'use strict';

/**
 * T-417-16 — Append-only destructive-action audit log (ClawHub: Excessive
 * Agency / no traceability).
 *
 * Every destructive or privileged API action appends one JSON line to
 * <PROJECTS_DIR>/.audit/destructive.log so that "who did what, when" is
 * answerable after the fact. The `.audit` directory is a dot-dir: it sits
 * under PROJECTS_DIR (outside any single project dir), is skipped by the file
 * tree and drift detection, and is unreachable via the file read route (path
 * containment + the T-417-14 knowledge-layer allow-list).
 *
 * Under the local-first trust model this is attribution, not access control: every
 * local process without a login is `local:operator`. SECURITY.md says so.
 *
 * The logger is FAIL-SOFT by contract: a logging failure must NEVER propagate
 * into the request it is auditing. It catches everything and returns a boolean.
 */

const fs = require('fs');
const path = require('path');
const { resolvePrincipal } = require('./governance.js');

const CLAIM_MAX = 128;

/**
 * Who acts, from what the server has checked for this request (T-541), see
 * governance.resolvePrincipal(): `session:<user>`, `gateway:<profile>`, `local:operator`
 * or `agent:unverified`. The bot a session came from is `agentId`. A name the caller only
 * gives, `actor` in the body, is kept beside it as `claimedActor` and proves nothing.
 */
function auditCaller(req) {
  const claimed = req?.body?.actor;
  return {
    actor: resolvePrincipal(req).actor,
    ...(req?.user?.agentId ? { agentId: String(req.user.agentId) } : {}),
    ...(typeof claimed === 'string' && claimed ? { claimedActor: claimed.slice(0, CLAIM_MAX) } : {}),
  };
}

/**
 * Append one audit entry. Never throws.
 * @param {{action:string, project?:string, target?:string, actor?:string, agentId?:string, claimedActor?:string}} entry
 * @param {{dir:string}} opts  directory to hold destructive.log (the .audit dir)
 * @returns {boolean} true if written, false if the write failed (logged + swallowed)
 */
function auditDestructive(entry, opts = {}) {
  try {
    const dir = opts.dir;
    if (!dir) throw new Error('audit dir not configured');
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      action: entry.action,
      project: entry.project ?? null,
      target: entry.target ?? null,
      actor: entry.actor || 'agent:unverified',
      ...(entry.agentId ? { agentId: entry.agentId } : {}),
      ...(entry.claimedActor ? { claimedActor: entry.claimedActor } : {}),
    }) + '\n';
    fs.appendFileSync(path.join(dir, 'destructive.log'), line);
    return true;
  } catch (err) {
    console.warn('[audit-log] failed to record destructive action:', err.message);
    return false;
  }
}

module.exports = { auditCaller, auditDestructive };
