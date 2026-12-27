'use strict';

/**
 * T-543-3: the design endpoints alone, in this process, over throwaway
 * projects and a database of their own. What tasks know about versions and the
 * time a version was made can be set, and `onResolve` sees every path that is
 * looked up, which the whole dashboard does not allow.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('libsql');
const { registerDesignRoutes } = require('../design-routes.js');

// The rule the design modules rely on: the real file lies in the directory
// of the project its path begins with.
function resolveFile(projectDir, filePath, { forWrite }) {
  const target = path.join(projectDir, filePath);
  const area = path.join(fs.realpathSync(projectDir), filePath.split('/')[0]);
  let real;
  try { real = fs.realpathSync(forWrite ? path.dirname(target) : target); } catch { return forWrite ? { ok: true, resolved: target } : { ok: false, code: 404 }; }
  if (forWrite && fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return { ok: false, code: 403, error: 'link' };
  return real === area || real.startsWith(area + path.sep) ? { ok: true, resolved: target } : { ok: false, code: 403, error: 'outside' };
}

// Image checksums are noted at once, unless a test asks for the waiting time.
async function withDesignApp(fn, { taskReferences, taskStandings, taskDeviations, answerTasks, planTasks, planOptions, onResolve, limits = { settleMs: 0 } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-design-app-'));
  const projectsDir = path.join(root, 'projects');
  const topicsDir = path.join(projectsDir, 'p', 'design');
  fs.mkdirSync(topicsDir, { recursive: true });
  const dbPath = path.join(root, 'flowboard.db');
  const db = new Database(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');

  const app = express();
  for (const route of ['answers', 'plans']) app.use(`/api/projects/:name/design/:topicId/${route}`, express.json()); // as the server does for most routes
  const { images, reader, search, versions, writer } = registerDesignRoutes(app, {
    projectsDir, isProjectVisible: () => true, getDb: () => db, taskReferences, taskStandings, taskDeviations, answerTasks, planTasks, planOptions, limits,
    resolveFile: (projectDir, filePath, options) => {
      onResolve?.(filePath);
      return resolveFile(projectDir, filePath, options);
    },
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/projects/p/design`;
  const api = async (method, url = '', body) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const sql = (text, ...values) => db.prepare(text).all(...values);
  try {
    await fn({
      api, base, topicsDir, db, dbPath, images, projectsDir, reader, search, versions, writer, sql,
      write: (file, content) => fs.writeFileSync(path.join(topicsDir, file), content),
      stored: topic => sql('SELECT version, content, source FROM design_versions WHERE topic = ? ORDER BY version', topic)
        .map(row => ({ version: row.version, source: row.source, text: Buffer.from(row.content).toString('utf8') })),
      // While `fn` runs, no change of a version can be committed: the statements
      // succeed and COMMIT fails, as with a full disk.
      withoutCommit: async fn => {
        db.exec(`CREATE TABLE IF NOT EXISTS commit_target (id INTEGER PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS commit_probe (id INTEGER REFERENCES commit_target(id) DEFERRABLE INITIALLY DEFERRED);`);
        for (const event of ['INSERT', 'UPDATE']) db.exec(`CREATE TRIGGER no_${event} AFTER ${event} ON design_versions BEGIN INSERT INTO commit_probe VALUES (1); END`);
        try { await fn(); } finally { db.exec('DROP TRIGGER no_INSERT; DROP TRIGGER no_UPDATE;'); }
      },
      // Make every version so far look `minutes` older.
      age: minutes => {
        for (const { rowid, created_at: at } of sql('SELECT rowid, created_at FROM design_versions')) {
          db.prepare('UPDATE design_versions SET created_at = ? WHERE rowid = ?').run(new Date(Date.parse(at) - minutes * 60000).toISOString(), rowid);
        }
      },
    });
  } finally {
    reader.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = { withDesignApp };
