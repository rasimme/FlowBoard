'use strict';

// flowboard-metadata.js — FlowBoard-owned project metadata tables in HZL SQLite DB
// T-131-1: replaces _index.md as live source of truth for project metadata
// T-131-3: adds flowboard_agents for DB-backed per-agent active project state

const fs = require('fs');

const { writeLocked } = require('./sqlite-write.js');

let _db = null;

// For every write of a row, see sqlite-write.js. Not for CREATE TABLE IF NOT EXISTS: with the table
// there it needs no lock, and FlowBoard starts also while the database is locked.
const _write = sql => ({ run: (...values) => writeLocked(_db, () => _db.prepare(sql).run(...values)) });

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_projects (
    name            TEXT PRIMARY KEY,
    display_name    TEXT,
    status          TEXT DEFAULT 'active',
    assigned_agents TEXT DEFAULT '[]',
    config          TEXT DEFAULT '{}',
    created_at      TEXT,
    updated_at      TEXT
  )
`;

const CREATE_AGENTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_agents (
    agent_id        TEXT PRIMARY KEY,
    active_project  TEXT,
    activated_at    TEXT,
    last_seen       TEXT
  )
`;

// T-487-2 (ADR-0039): session-scoped project binding. One OpenClaw agent can
// run several concurrent sessions (`agent:<id>:main`, `agent:<id>:telegram:<chat>`,
// …) against the same `flowboard_agents` row, so a per-agent binding alone lets
// two sessions overwrite each other's context. This table adds an optional,
// more specific binding keyed by (agent_id, session_key); `flowboard_agents`
// stays exactly as it is and remains the fallback.
//
// `session_key` is CONTEXT, never authorization. Anyone who can reach the
// dashboard port can assert any session key, exactly as they can assert any
// agent id (ADR-0003, ADR-0029). It only selects which row answers a status
// read — it grants nothing and protects nothing.
const CREATE_SESSION_PROJECTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_session_projects (
    agent_id       TEXT NOT NULL,
    session_key    TEXT NOT NULL,
    active_project TEXT,
    activated_at   TEXT NOT NULL,
    last_seen      TEXT NOT NULL,
    PRIMARY KEY (agent_id, session_key)
  )
`;

// T-487-2: bounded so a session key cannot be used as a payload channel. Long
// enough for OpenClaw's `agent:<agentId>:telegram:<chat>` shape with headroom.
const SESSION_KEY_MAX_LENGTH = 256;

// T-231: default idle threshold before an agent's active_project is auto-cleared
// (generous on purpose — a live session heartbeats via GET /api/status on every
// bootstrap, and a held task claim protects regardless of idle time).
// T-487-2: session bindings expire on the same TTL — one knob, not two.
const AGENT_IDLE_TTL_HOURS = Number(process.env.FLOWBOARD_AGENT_IDLE_TTL_HOURS) || 48;

const CREATE_MIGRATIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_migrations (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    applied_at  TEXT NOT NULL
  )
`;

// T-136: tombstones for hard-deleted projects. HZL's projections table retains
// project rows (no native delete), so we filter by name here to make delete
// effectively permanent from a UI perspective while keeping event history.
const CREATE_DELETED_PROJECTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_deleted_projects (
    name        TEXT PRIMARY KEY,
    deleted_at  TEXT NOT NULL
  )
`;

// T-320: small server-side key-value settings (e.g. the GitHub token).
// Values are write-only through the API layer — never echoed back.
const CREATE_SETTINGS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

// T-468-5: durable, FlowBoard-owned import journal.  This table deliberately
// lives in the cache/metadata database rather than the HZL event stream: an
// import is an operational recovery workflow, not project work.  The journal
// contains only a digest and bounded progress counters; bundle content and
// runtime ownership never cross this boundary.
const CREATE_PROJECT_IMPORTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_project_imports (
    import_id      TEXT PRIMARY KEY,
    target_name    TEXT NOT NULL,
    bundle_digest  TEXT NOT NULL,
    state          TEXT NOT NULL,
    progress       TEXT NOT NULL DEFAULT '{}',
    error_code     TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_flowboard_project_imports_target
    ON flowboard_project_imports(target_name, updated_at);
`;

// T-526-3: checkpoint/complete calls refused with NOT_CLAIMED. A compliance
// signal, not task history: bounded by age and row count, never part of the
// HZL event stream. `resolved_at` is set once the same agent claims the task.
const CREATE_REJECTED_WRITES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS flowboard_rejected_writes (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at   TEXT NOT NULL,
    project      TEXT NOT NULL,
    task_id      TEXT NOT NULL,
    agent_id     TEXT NOT NULL,
    session_key  TEXT,
    action       TEXT NOT NULL,
    message      TEXT,
    resolved_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_flowboard_rejected_writes_task
    ON flowboard_rejected_writes(project, task_id, agent_id, resolved_at);
  CREATE INDEX IF NOT EXISTS idx_flowboard_rejected_writes_created
    ON flowboard_rejected_writes(created_at);
`;
const REJECTED_WRITES_RETENTION_DAYS = 7;
const REJECTED_WRITES_MAX_ROWS = 1000;
const REJECTED_WRITE_MESSAGE_MAX = 200;

/**
 * Initialize with a better-sqlite3 db handle (from hzl-service cacheDb).
 * Creates the flowboard_projects table if it does not exist.
 */
function init(db) {
  _db = db;
  _db.prepare(CREATE_TABLE_SQL).run();
  _db.prepare(CREATE_AGENTS_TABLE_SQL).run();
  _db.prepare(CREATE_MIGRATIONS_TABLE_SQL).run();
  _db.prepare(CREATE_DELETED_PROJECTS_TABLE_SQL).run();
  _db.prepare(CREATE_SETTINGS_TABLE_SQL).run();
  _db.exec(CREATE_PROJECT_IMPORTS_TABLE_SQL);
  _db.exec(CREATE_REJECTED_WRITES_TABLE_SQL);
  ensureSessionProjectsSchema();
  console.log('[flowboard-meta] Tables ready: flowboard_projects, flowboard_agents, flowboard_session_projects, flowboard_migrations, flowboard_deleted_projects, flowboard_settings, flowboard_rejected_writes');
}

/**
 * T-487-2: idempotent DDL for `flowboard_session_projects`. Called from init()
 * for fresh installs and from migration m012 for databases created before the
 * session layer existed.
 */
function ensureSessionProjectsSchema() {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  _db.prepare(CREATE_SESSION_PROJECTS_TABLE_SQL).run();
}

function getSetting(key) {
  const row = _db.prepare('SELECT value FROM flowboard_settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  if (value === null || value === undefined || value === '') {
    _write('DELETE FROM flowboard_settings WHERE key = ?').run(key);
    return;
  }
  _write(`
    INSERT INTO flowboard_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value), new Date().toISOString());
}

function countProjects() {
  if (!_db) return 0;
  const row = _db.prepare('SELECT COUNT(*) AS count FROM flowboard_projects').get();
  return row?.count || 0;
}

function shouldRunIndexMigration() {
  return countProjects() === 0;
}

// The row of a deleted project waits for its restore (T-558); until then it is none.
const NOT_DELETED = 'name NOT IN (SELECT name FROM flowboard_deleted_projects)';

function getProject(name) {
  if (!_db) return null;
  return _db.prepare(`SELECT * FROM flowboard_projects WHERE name = ? AND ${NOT_DELETED}`).get(name) || null;
}

function listMetaProjects() {
  if (!_db) return [];
  return _db.prepare(`SELECT * FROM flowboard_projects WHERE ${NOT_DELETED}`).all();
}

/**
 * Upsert a project metadata row.
 * Does NOT overwrite if already present — pass force=true to overwrite.
 */
function upsertProject(name, { displayName, status, assignedAgents, config, createdAt } = {}, force = false) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const now = new Date().toISOString();
  const existing = getProject(name);
  if (existing && !force) return; // already migrated, skip
  _write(`
    INSERT INTO flowboard_projects (name, display_name, status, assigned_agents, config, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      display_name    = excluded.display_name,
      status          = excluded.status,
      assigned_agents = excluded.assigned_agents,
      config          = excluded.config,
      updated_at      = excluded.updated_at
  `).run(
    name,
    displayName || name,
    status || 'active',
    JSON.stringify(assignedAgents || []),
    JSON.stringify(config || {}),
    createdAt || (existing ? existing.created_at : now),
    now
  );
}

/**
 * Migrate metadata from _index.md into flowboard_projects.
 * Skips rows already in DB (idempotent). Skips malformed rows.
 * getDisplayNameFn(name) → string (optional, used to pull display name from PROJECT.md)
 * Returns { migrated, skipped, errors } summary.
 */
function migrateFromIndexMd(indexFilePath, getDisplayNameFn) {
  const result = { migrated: 0, skipped: 0, errors: [] };

  let text;
  try {
    text = fs.readFileSync(indexFilePath, 'utf8');
  } catch {
    console.log('[flowboard-meta] No _index.md found — skipping migration');
    return result;
  }

  const lines = text.split('\n');
  for (const line of lines) {
    // Matches: | project-name | status | description |
    const match = line.match(/^\|\s*(\w[\w-]*)\s*\|\s*(\w+)\s*\|\s*(.+?)\s*\|$/);
    if (!match || match[1] === 'Project') continue;

    const name = match[1].trim();
    const rawStatus = match[2].trim().toLowerCase();
    const status = ['active', 'closed', 'archived'].includes(rawStatus) ? rawStatus : 'active';

    // Skip if already in DB
    if (getProject(name)) {
      result.skipped++;
      continue;
    }

    try {
      const displayName = getDisplayNameFn ? getDisplayNameFn(name) : name;
      upsertProject(name, { displayName, status }, true);
      result.migrated++;
    } catch (e) {
      result.errors.push({ name, error: e.message });
      console.warn(`[flowboard-meta] Migration error for ${name}:`, e.message);
    }
  }

  console.log(`[flowboard-meta] Migration: ${result.migrated} migrated, ${result.skipped} skipped, ${result.errors.length} errors`);
  return result;
}

/**
 * Merge HZL native project list with flowboard_projects metadata.
 * hzlProjects: [{ name, description, created_at, is_protected }]
 * Returns: [{ name, displayName, status, archived, group, order, assignedAgents, description, createdAt }]
 * Hard-deleted projects (flowboard_deleted_projects) are filtered out.
 */
function listProjects(hzlProjects) {
  const deleted = _db
    ? new Set(_db.prepare('SELECT name FROM flowboard_deleted_projects').all().map(r => r.name))
    : new Set();
  // An imported project is not part of the ordinary project read model until
  // its journal reaches COMMITTED.  This keeps partially-created HZL rows and
  // scaffolds private to the importer and makes projectExists-backed routes
  // return the same not-found response while recovery is in progress.
  const pendingImports = _db
    ? new Set(_db.prepare(`
        SELECT target_name
          FROM flowboard_project_imports i
         WHERE i.state NOT IN ('committed', 'cleaned')
           AND NOT EXISTS (
             SELECT 1
               FROM flowboard_project_imports i2
              WHERE i2.target_name = i.target_name
                AND (i2.updated_at > i.updated_at
                  OR (i2.updated_at = i.updated_at AND i2.import_id > i.import_id))
           )
      `).all().map(r => r.target_name))
    : new Set();
  return hzlProjects
    .filter(p => !deleted.has(p.name) && !pendingImports.has(p.name))
    .map(p => {
      const meta = _db ? getProject(p.name) : null;
      const config = meta ? _parseJson(meta.config, {}) : {};
      const status = meta ? (meta.status || 'active') : 'active';
      return {
        name: p.name,
        displayName: meta ? (meta.display_name || p.name) : p.name,
        status,
        archived: status === 'archived',
        group: typeof config.group === 'string' ? config.group : null,
        github: config.github || null,
        order: typeof config.order === 'number' ? config.order : null,
        assignedAgents: meta ? _parseJson(meta.assigned_agents, []) : [],
        description: p.description || '',
        createdAt: meta ? meta.created_at : (p.created_at || null),
        taskDiscipline: meta ? (_parseJson(meta.config, {}).taskDiscipline || 'list') : 'list',
      };
    });
}

/**
 * T-136: Patch metadata fields on a project row.
 * Accepts any subset of { displayName, status, group, order, archived }.
 * `archived` is a convenience boolean that maps to status ∈ {'active','archived'}.
 * group/order are merged into the config JSON; explicit null clears them.
 * Returns the patched row (raw DB shape), or null if project is not in metadata.
 */
function updateProjectMeta(name, patch) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const existing = getProject(name);
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextDisplayName = patch.displayName !== undefined
    ? String(patch.displayName || name)
    : existing.display_name;

  let nextStatus = existing.status || 'active';
  if (patch.status !== undefined) nextStatus = patch.status;
  else if (patch.archived !== undefined) nextStatus = patch.archived ? 'archived' : 'active';

  const config = _parseJson(existing.config, {});
  if (patch.taskDiscipline !== undefined) config.taskDiscipline = patch.taskDiscipline;
  if (patch.group !== undefined) {
    if (patch.group === null || patch.group === '') delete config.group;
    else config.group = String(patch.group);
  }
  if (patch.order !== undefined) {
    if (patch.order === null) delete config.order;
    else {
      const n = Number(patch.order);
      if (Number.isFinite(n)) config.order = n;
    }
  }
  // T-328: project-level GitHub binding — one repo/branch all gh-* widgets share
  if (patch.github !== undefined) {
    if (patch.github === null) delete config.github;
    else config.github = { repo: String(patch.github.repo || ''), ...(patch.github.branch ? { branch: String(patch.github.branch) } : {}) };
  }

  _write(`
    UPDATE flowboard_projects
       SET display_name = ?, status = ?, config = ?, updated_at = ?
     WHERE name = ?
  `).run(nextDisplayName, nextStatus, JSON.stringify(config), now, name);

  return getProject(name);
}

/**
 * T-136: Tombstone-delete a project from flowboard metadata.
 * Inserts a tombstone row so listProjects() filters this name out even though HZL retains
 * the projection. The flowboard_projects row stays for a restore, with name, group, order
 * and settings (T-558), and says `active`, which a restored project is; earlier versions
 * leave the row alone. Returns its deleted_at.
 */
function deleteProjectMeta(name) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const now = new Date().toISOString();
  const tx = _db.transaction((n) => {
    _write("UPDATE flowboard_projects SET status = 'active' WHERE name = ?").run(n);
    _write(
      'INSERT OR REPLACE INTO flowboard_deleted_projects (name, deleted_at) VALUES (?, ?)'
    ).run(n, now);
  });
  tx.immediate(name);
  return now;
}

/**
 * T-358: Reverse a tombstone-delete. Removing the flowboard_deleted_projects
 * row makes listProjects() surface the project again — HZL retains the
 * projection (projects + tasks_current), so the project and its tasks reappear, and
 * the flowboard_projects row counts again.
 * The caller also moves the project directory back from .trash/. Returns true
 * if a tombstone row was actually removed.
 */
function restoreProjectMeta(name) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const info = _write('DELETE FROM flowboard_deleted_projects WHERE name = ?').run(name);
  return info.changes > 0;
}

/**
 * T-358: List tombstoned (hard-deleted) projects so the UI can offer restore.
 * Returns [{ name, deleted_at }] newest first.
 */
function listDeletedProjects() {
  if (!_db) return [];
  return _db.prepare('SELECT name, deleted_at FROM flowboard_deleted_projects ORDER BY deleted_at DESC').all();
}

/**
 * T-136: True/false whether a project is in the tombstone table.
 * Used by createProject to reject resurrection of a just-deleted name.
 */
function isProjectDeleted(name) {
  if (!_db) return false;
  const row = _db.prepare('SELECT 1 FROM flowboard_deleted_projects WHERE name = ?').get(name);
  return !!row;
}

// --- Portable project import journal (T-468-5) ----------------------------

const IMPORT_ACTIVE_STATES = Object.freeze([
  'validating', 'staging', 'creating-project', 'importing-tasks',
  'importing-files', 'importing-canvas', 'verifying',
]);

function _parseImportProgress(value) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function _publicImportJournal(row) {
  if (!row) return null;
  return {
    importId: row.import_id,
    targetName: row.target_name,
    bundleDigest: row.bundle_digest,
    state: row.state,
    progress: _parseImportProgress(row.progress),
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function createProjectImportJournal({ importId, targetName, bundleDigest, state = 'validating', progress = {} } = {}) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  if (!importId || !targetName || !bundleDigest) throw new Error('importId, targetName and bundleDigest are required');
  const now = new Date().toISOString();
  _write(`
    INSERT INTO flowboard_project_imports
      (import_id, target_name, bundle_digest, state, progress, error_code, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
  `).run(importId, targetName, bundleDigest, state, JSON.stringify(_parseImportProgress(progress)), now, now);
  return getProjectImportJournal(importId);
}

function getProjectImportJournal(importId) {
  if (!_db || !importId) return null;
  return _publicImportJournal(_db.prepare(
    'SELECT * FROM flowboard_project_imports WHERE import_id = ?'
  ).get(importId));
}

function listProjectImportJournals({ targetName, states } = {}) {
  if (!_db) return [];
  const where = [];
  const params = [];
  if (targetName) { where.push('target_name = ?'); params.push(targetName); }
  if (Array.isArray(states) && states.length > 0) {
    where.push(`state IN (${states.map(() => '?').join(',')})`);
    params.push(...states);
  }
  const rows = _db.prepare(`
    SELECT * FROM flowboard_project_imports
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY updated_at DESC, import_id DESC
  `).all(...params);
  return rows.map(_publicImportJournal);
}

function getLatestProjectImport(targetName) {
  return listProjectImportJournals({ targetName })[0] || null;
}

function updateProjectImportJournal(importId, { state, progress, errorCode, clearError = false } = {}) {
  if (!_db || !importId) throw new Error('[flowboard-meta] Import journal is unavailable');
  const current = _db.prepare('SELECT * FROM flowboard_project_imports WHERE import_id = ?').get(importId);
  if (!current) throw Object.assign(new Error(`Import journal not found: ${importId}`), { code: 'IMPORT_JOURNAL_NOT_FOUND' });
  const nextProgress = progress === undefined
    ? _parseImportProgress(current.progress)
    : _parseImportProgress(progress);
  const nextState = state === undefined ? current.state : state;
  const nextError = clearError ? null : (errorCode === undefined ? current.error_code : (errorCode || null));
  _write(`
    UPDATE flowboard_project_imports
       SET state = ?, progress = ?, error_code = ?, updated_at = ?
     WHERE import_id = ?
  `).run(nextState, JSON.stringify(nextProgress), nextError, new Date().toISOString(), importId);
  return getProjectImportJournal(importId);
}

function recoverInterruptedProjectImports() {
  if (!_db) return [];
  const placeholders = IMPORT_ACTIVE_STATES.map(() => '?').join(',');
  const rows = _db.prepare(`
    SELECT import_id, progress
      FROM flowboard_project_imports
     WHERE state IN (${placeholders})
  `).all(...IMPORT_ACTIVE_STATES);
  const recovered = [];
  for (const row of rows) {
    const progress = { ..._parseImportProgress(row.progress), recovered: true };
    recovered.push(updateProjectImportJournal(row.import_id, {
      state: 'failed',
      progress,
      errorCode: 'IMPORT_INTERRUPTED',
    }));
  }
  return recovered;
}

function projectImportIsVisible(name) {
  const journal = getLatestProjectImport(name);
  return !journal || journal.state === 'committed' || journal.state === 'cleaned';
}

function _parseJson(str, defaultVal) {
  try { return JSON.parse(str); } catch { return defaultVal; }
}

// --- Agent state (T-131-3) ---

/**
 * Return the active project name for the given agent, or null if none set.
 */
function getAgentRow(agentId) {
  if (!_db) return null;
  return _db.prepare('SELECT agent_id, active_project, activated_at, last_seen FROM flowboard_agents WHERE agent_id = ?').get(agentId) || null;
}

/**
 * T-231: pure idle-expiry decision. Returns true iff this agent's
 * `active_project` should be auto-cleared. An agent is NOT expired when it has
 * no active project, has no recorded heartbeat (defensive), holds an active
 * task claim (lease protection), or was seen within the TTL window.
 */
function isAgentIdleExpired(row, { nowMs, ttlHours, claimCount } = {}) {
  if (!row || !row.active_project) return false;
  if (!row.last_seen) return false;
  if (claimCount > 0) return false;
  const seenMs = Date.parse(row.last_seen);
  if (Number.isNaN(seenMs)) return false;
  return (nowMs - seenMs) > ttlHours * 3600 * 1000;
}

/**
 * T-231: count an agent's claims that are still *live* (lease not expired).
 * A claim with an expired `leaseUntil` is dead work the system would reclaim
 * (see hzl-service getStuckTasks / claimTask leaseExpired), so it must NOT
 * protect an idle agent from auto-deactivation — that is exactly the
 * "grabbed a task, died, never released" case this feature targets. A claim
 * with no lease is treated as live/protecting (conservative, consistent with
 * getStuckTasks only flagging leased claims).
 */
function countLiveClaims(claims, nowMs) {
  if (!Array.isArray(claims)) return 0;
  return claims.filter(c => !c.leaseUntil || Date.parse(c.leaseUntil) >= nowMs).length;
}

/**
 * T-231: refresh an agent's heartbeat. Upsert-safe — creates the row with
 * last_seen set if absent, without touching active_project.
 */
function touchAgentLastSeen(agentId) {
  if (!_db || !agentId) return;
  const now = new Date().toISOString();
  _write(`
    INSERT INTO flowboard_agents (agent_id, active_project, activated_at, last_seen)
    VALUES (?, NULL, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET last_seen = excluded.last_seen
  `).run(agentId, now, now);
}

/**
 * T-540: heartbeat for read paths. Refreshes last_seen of an agent that
 * already has a row and never creates one, so a GET cannot register an
 * arbitrary agent id. Returns true when a row was updated.
 */
function touchExistingAgentLastSeen(agentId) {
  if (!_db || !agentId) return false;
  const res = _write('UPDATE flowboard_agents SET last_seen = ? WHERE agent_id = ?')
    .run(new Date().toISOString(), agentId);
  return res.changes > 0;
}

/**
 * T-231: clear an agent's active_project (auto-deactivation). Keeps the row and
 * last_seen so the agent stays visible and re-establishes liveness on its next
 * heartbeat. Returns true if a row was actually changed.
 */
function clearAgentActiveProject(agentId) {
  if (!_db || !agentId) return false;
  const res = _write('UPDATE flowboard_agents SET active_project = NULL WHERE agent_id = ? AND active_project IS NOT NULL').run(agentId);
  return res.changes > 0;
}

function getAgentActiveProject(agentId) {
  const row = getAgentRow(agentId);
  return row ? (row.active_project || null) : null;
}

/**
 * Upsert the active project for an agent. Pass null/undefined to clear.
 * activated_at is always set to current UTC ISO-8601 timestamp.
 */
function setAgentActiveProject(agentId, projectName) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const now = new Date().toISOString();
  _write(`
    INSERT INTO flowboard_agents (agent_id, active_project, activated_at, last_seen)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET
      active_project = excluded.active_project,
      activated_at   = excluded.activated_at,
      last_seen      = excluded.last_seen
  `).run(agentId, projectName || null, now, now);
}

/**
 * One-time migration: read active project from ACTIVE-PROJECT.md and insert into
 * flowboard_agents if no row exists yet for this agent.
 *
 * Canonicalizes the file's value via resolveProjectName() — historical files may
 * contain display_names ("FlowBoard") instead of canonical names ("flowboard").
 * If the value can't be resolved, store null and warn rather than blocking the
 * migration; one-shot pre-existing data shouldn't fail startup.
 *
 * Returns the imported (canonical) project name, or null if skipped/not found.
 */
function backfillAgentFromFile(agentId, activeProjectFilePath, hzlProjects) {
  if (!_db) return null;
  const existing = _db.prepare('SELECT active_project FROM flowboard_agents WHERE agent_id = ?').get(agentId);
  if (existing) return null; // already in DB — skip

  let rawName = null;
  try {
    const text = fs.readFileSync(activeProjectFilePath, 'utf8');
    const match = text.match(/^project:\s*(.+)$/m);
    const name = match ? match[1].trim() : null;
    rawName = (name && name !== 'none') ? name : null;
  } catch {
    return null; // file not found — nothing to migrate
  }

  let canonical = null;
  if (rawName) {
    canonical = resolveProjectName(rawName, hzlProjects);
    if (!canonical) {
      console.warn(`[flowboard-meta] Backfill: cannot resolve "${rawName}" for agent "${agentId}" — storing null`);
    }
  }

  setAgentActiveProject(agentId, canonical);
  console.log(`[flowboard-meta] Backfilled agent "${agentId}": active_project=${canonical || 'null'}`);
  return canonical;
}

/**
 * Resolve an arbitrary project identifier to its canonical `name`.
 * Order: exact name → case-insensitive name → display_name (exact then ci).
 *
 * Returns the canonical `name` if found, `null` otherwise.
 *   - input == null/'' → null
 *   - hzlProjects empty/missing → null
 * Caller decides whether `null` means "clear" (legitimate) or "unknown" (reject).
 *
 * hzlProjects is passed in (rather than imported) to keep this module decoupled
 * from hzl-service. Pass the result of hzlService.listHzlProjects().
 */
function resolveProjectName(input, hzlProjects) {
  if (!input) return null;
  if (!Array.isArray(hzlProjects) || hzlProjects.length === 0) return null;

  const exact = hzlProjects.find(p => p.name === input);
  if (exact) return exact.name;

  const lower = String(input).toLowerCase();
  const ci = hzlProjects.find(p => p.name.toLowerCase() === lower);
  if (ci) return ci.name;

  const byDisplay = hzlProjects.find(p => {
    const dn = getProject(p.name)?.display_name;
    return dn === input || (dn && dn.toLowerCase() === lower);
  });
  if (byDisplay) return byDisplay.name;

  return null;
}

// --- Session-scoped project binding (T-487-2, ADR-0039) ---

/**
 * T-487-2: validate an OpenClaw session key.
 *
 * A session key is CONTEXT, never authorization: it selects which binding row
 * answers, it does not grant access to anything. Validation therefore only
 * guards the storage shape — non-empty, bounded, no control characters — so a
 * caller cannot smuggle newlines or NUL bytes into logs, keys, or rendered
 * bootstrap text.
 *
 * Returns { ok: true, key } with the trimmed key, or { ok: false, error }.
 */
function validateSessionKey(value) {
  if (typeof value !== 'string') return { ok: false, error: 'sessionKey must be a string' };
  const key = value.trim();
  if (!key) return { ok: false, error: 'sessionKey must be a non-empty string' };
  if (key.length > SESSION_KEY_MAX_LENGTH) {
    return { ok: false, error: `sessionKey must be <= ${SESSION_KEY_MAX_LENGTH} characters` };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F-\u009F]/.test(key)) {
    return { ok: false, error: 'sessionKey must not contain control characters' };
  }
  return { ok: true, key };
}

/**
 * Return the session binding row for (agentId, sessionKey), or null.
 */
function getSessionProjectRow(agentId, sessionKey) {
  if (!_db || !agentId || !sessionKey) return null;
  return _db.prepare(
    'SELECT agent_id, session_key, active_project, activated_at, last_seen FROM flowboard_session_projects WHERE agent_id = ? AND session_key = ?'
  ).get(agentId, sessionKey) || null;
}

/**
 * Upsert the active project for one session of one agent. The agent-level
 * `flowboard_agents.active_project` is deliberately NOT touched — the session
 * row is a more specific binding layered on top of it.
 */
function setSessionActiveProject(agentId, sessionKey, projectName) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const now = new Date().toISOString();
  _write(`
    INSERT INTO flowboard_session_projects (agent_id, session_key, active_project, activated_at, last_seen)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(agent_id, session_key) DO UPDATE SET
      active_project = excluded.active_project,
      activated_at   = excluded.activated_at,
      last_seen      = excluded.last_seen
  `).run(agentId, sessionKey, projectName || null, now, now);
}

/**
 * Delete one session binding. Deleting (rather than nulling) is what makes the
 * agent-level binding visible again — a row with `active_project = NULL` would
 * shadow the fallback instead of releasing it.
 * Returns true if a row was removed.
 */
function deleteSessionProjectRow(agentId, sessionKey) {
  if (!_db || !agentId || !sessionKey) return false;
  const res = _write('DELETE FROM flowboard_session_projects WHERE agent_id = ? AND session_key = ?')
    .run(agentId, sessionKey);
  return res.changes > 0;
}

/**
 * Refresh a session binding's heartbeat. Update-only on purpose: a status read
 * must never lazily create a session row, otherwise every session that ever
 * called GET /api/status would pin an empty binding.
 * Returns true if an existing row was refreshed.
 */
function touchSessionLastSeen(agentId, sessionKey) {
  if (!_db || !agentId || !sessionKey) return false;
  const res = _write('UPDATE flowboard_session_projects SET last_seen = ? WHERE agent_id = ? AND session_key = ?')
    .run(new Date().toISOString(), agentId, sessionKey);
  return res.changes > 0;
}

/**
 * List one agent's session bindings, ordered by session key.
 */
function listSessionBindings(agentId) {
  if (!_db || !agentId) return [];
  return _db.prepare(
    'SELECT agent_id, session_key, active_project, activated_at, last_seen FROM flowboard_session_projects WHERE agent_id = ? ORDER BY session_key'
  ).all(agentId);
}

/**
 * List every session binding, ordered by agent then session key.
 */
function listAllSessionBindings() {
  if (!_db) return [];
  return _db.prepare(
    'SELECT agent_id, session_key, active_project, activated_at, last_seen FROM flowboard_session_projects ORDER BY agent_id, session_key'
  ).all();
}

/**
 * Remove every session binding pointing at a project (used when a project is
 * hard-deleted, mirroring the agent-row cleanup).
 * Returns the number of rows removed.
 */
function deleteSessionBindingsForProject(projectName) {
  if (!_db || !projectName) return 0;
  return _write('DELETE FROM flowboard_session_projects WHERE active_project = ?').run(projectName).changes;
}

/**
 * T-487-2: pure idle-expiry decision for a session binding — the session-level
 * twin of isAgentIdleExpired (ADR-0020), on the same TTL and with the same
 * lease protection. An expired session row is DELETED, so the agent-level
 * binding takes over again.
 */
function isSessionBindingExpired(row, { nowMs, ttlHours, claimCount } = {}) {
  if (!row || !row.last_seen) return false;
  if (claimCount > 0) return false;
  const seenMs = Date.parse(row.last_seen);
  if (Number.isNaN(seenMs)) return false;
  return (nowMs - seenMs) > ttlHours * 3600 * 1000;
}

/**
 * T-487-2: resolve the effective active project for a caller.
 *
 * Order: session row (agentId + sessionKey) → agent row → null.
 * Returns { activeProject, binding } where binding is 'session', 'agent', or
 * null. Without a sessionKey this is exactly the pre-T-487-2 lookup.
 */
function resolveActiveProject(agentId, sessionKey) {
  if (sessionKey) {
    const sessionRow = getSessionProjectRow(agentId, sessionKey);
    if (sessionRow) {
      return { activeProject: sessionRow.active_project || null, binding: 'session', row: sessionRow };
    }
  }
  const agentRow = getAgentRow(agentId);
  if (agentRow && agentRow.active_project) {
    return { activeProject: agentRow.active_project, binding: 'agent', row: agentRow };
  }
  return { activeProject: null, binding: null, row: agentRow || null };
}

/**
 * List all agent rows ordered by agent_id.
 */
function listAgents() {
  if (!_db) return [];
  return _db.prepare('SELECT agent_id, active_project, activated_at, last_seen FROM flowboard_agents ORDER BY agent_id').all();
}

/**
 * Delete an agent row from flowboard_agents. Idempotent — returns the
 * number of rows actually deleted (0 or 1). Historical task attribution
 * (`agent="<id>"` on tasks/comments/checkpoints) is unaffected: agentId
 * is a string field, not a foreign key. T-180.
 */
function deleteAgentRow(agentId) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  // T-487-2: the agent's session bindings are bookkeeping for the same agent
  // row — they must not outlive it as orphans.
  _write('DELETE FROM flowboard_session_projects WHERE agent_id = ?').run(agentId);
  const result = _write('DELETE FROM flowboard_agents WHERE agent_id = ?').run(agentId);
  return result.changes;
}

// ── T-526-3: rejected unclaimed writes ──────────────────────────────────────

/** Record one NOT_CLAIMED refusal and prune what falls out of retention. */
function recordRejectedWrite({ project, taskId, agentId, sessionKey = null, action, message = null, now = new Date() } = {}) {
  if (!_db) throw new Error('[flowboard-meta] Not initialized — call init() first');
  const at = now.toISOString();
  const text = typeof message === 'string' && message ? message.slice(0, REJECTED_WRITE_MESSAGE_MAX) : null;
  _write(`
    INSERT INTO flowboard_rejected_writes (created_at, project, task_id, agent_id, session_key, action, message)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(at, project, taskId, agentId, sessionKey || null, action, text);
  const cutoff = new Date(now.getTime() - REJECTED_WRITES_RETENTION_DAYS * 86400000).toISOString();
  _write('DELETE FROM flowboard_rejected_writes WHERE created_at < ?').run(cutoff);
  _write(`
    DELETE FROM flowboard_rejected_writes WHERE id <= (
      SELECT id FROM flowboard_rejected_writes ORDER BY id DESC LIMIT 1 OFFSET ?
    )
  `).run(REJECTED_WRITES_MAX_ROWS);
}

/** The same agent claimed the task: its earlier refusals are resolved. */
function resolveRejectedWrites(project, taskId, agentId, now = new Date()) {
  if (!_db) return 0;
  return _write(`
    UPDATE flowboard_rejected_writes SET resolved_at = ?
     WHERE project = ? AND task_id = ? AND agent_id = ? AND resolved_at IS NULL
  `).run(now.toISOString(), project, taskId, agentId).changes;
}

/**
 * Unresolved refusals since `sinceHours`, one entry per agent + task, newest
 * first: `{ project, taskId, agent, count, firstAt, lastAt, actions,
 * sessionKey, lastMessage }`.
 */
function listRejectedWrites({ sinceHours = 24, now = new Date() } = {}) {
  if (!_db) return [];
  const since = new Date(now.getTime() - sinceHours * 3600000).toISOString();
  const rows = _db.prepare(`
    SELECT created_at, project, task_id, agent_id, session_key, action, message
      FROM flowboard_rejected_writes
     WHERE resolved_at IS NULL AND created_at >= ?
     ORDER BY id
  `).all(since);
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.project}\u0000${row.task_id}\u0000${row.agent_id}`;
    let group = groups.get(key);
    if (!group) {
      group = { project: row.project, taskId: row.task_id, agent: row.agent_id, count: 0,
        firstAt: row.created_at, lastAt: row.created_at, actions: [], sessionKey: null, lastMessage: null };
      groups.set(key, group);
    }
    group.count += 1;
    group.lastAt = row.created_at;
    if (!group.actions.includes(row.action)) group.actions.push(row.action);
    if (row.session_key) group.sessionKey = row.session_key;
    if (row.message) group.lastMessage = row.message;
  }
  return [...groups.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

module.exports = {
  init,
  countProjects,
  shouldRunIndexMigration,
  getProject,
  listMetaProjects,
  upsertProject,
  updateProjectMeta,
  deleteProjectMeta,
  restoreProjectMeta,
  listDeletedProjects,
  isProjectDeleted,
  projectImportIsVisible,
  createProjectImportJournal,
  getProjectImportJournal,
  getLatestProjectImport,
  listProjectImportJournals,
  updateProjectImportJournal,
  recoverInterruptedProjectImports,
  migrateFromIndexMd,
  listProjects,
  getAgentRow,
  getAgentActiveProject,
  setAgentActiveProject,
  backfillAgentFromFile,
  deleteAgentRow,
  listAgents,
  resolveProjectName,
  isAgentIdleExpired,
  countLiveClaims,
  touchAgentLastSeen,
  touchExistingAgentLastSeen,
  clearAgentActiveProject,
  // Session-scoped project binding (T-487-2, ADR-0039)
  ensureSessionProjectsSchema,
  validateSessionKey,
  getSessionProjectRow,
  setSessionActiveProject,
  deleteSessionProjectRow,
  deleteSessionBindingsForProject,
  touchSessionLastSeen,
  listSessionBindings,
  listAllSessionBindings,
  isSessionBindingExpired,
  resolveActiveProject,
  getSetting,
  setSetting,
  recordRejectedWrite,
  resolveRejectedWrites,
  listRejectedWrites,
  REJECTED_WRITES_RETENTION_DAYS,
  REJECTED_WRITES_MAX_ROWS,
  AGENT_IDLE_TTL_HOURS,
  SESSION_KEY_MAX_LENGTH,
};
