'use strict';

/**
 * T-543-3: the versions of design topics. The file stays the source (ADR-0049);
 * this table only keeps what a topic said earlier. It lies in flowboard.db
 * beside the canvas tables and for the same reason (ADR-0025): it cannot be
 * rebuilt from the task events, and it is not one of them.
 *
 * Everything here is synchronous, on the one connection the server writes
 * with. A caller that reads the file and calls observe() without yielding in
 * between therefore never records a text that is already outdated.
 *
 * The table is created when it is first needed, not by a migration: a table
 * that is missing or locked must never keep the server from starting.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS design_versions (
  project    TEXT NOT NULL,
  topic      TEXT NOT NULL,
  version    INTEGER NOT NULL,
  content    BLOB NOT NULL,
  revision   TEXT NOT NULL,
  source     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project, topic, version)
)`;
// content:  the bytes of the file. As TEXT the driver would cut them at a NUL.
// revision: SHA-256 of content.
// source:   'first' the text FlowBoard found, 'file' an edit of the file,
//           'api' written through the API, 'import' brought by a project bundle.
// created_at: stays when a version takes in another edit of the file. When it last did is
//           in `edited_at`, a column that is added with the first such edit (T-570).

const LIMITS = Object.freeze({
  mergeMs: 2 * 60 * 1000,  // direct edits within this time are one version
  readWaitMs: 100,         // how long reading waits for a locked database
  writeWaitMs: 1000,       // the same for a request that needs the versions
  restMs: 2000,            // reading does not ask again so soon after a failure
});

/**
 * The highest number a version can bring from another installation. Far above
 * any real one, and far enough below what a number can hold that no edit after
 * it ever runs out.
 */
const MAX_ADOPTED_VERSION = 1_000_000;

/**
 * What tasks and checks know about versions; these answers are for a store
 * without tasks. The dashboard passes the index of design-references.js
 * (T-543-4), checks (T-543-7) extend it. All three are synchronous, and tasks
 * in the trash count too.
 */
const NO_TASK_REFERENCES = Object.freeze({
  /** Ids (`D-002`) of all topics a task of the project refers to. */
  topicIds: _project => [],
  /** The highest version of the topic a task refers to, 0 if there is none. */
  highestVersion: (_project, _topicId) => 0,
  /** Does a task or a check hold on to exactly this version? */
  holdsVersion: (_project, _topicId, _version) => false,
});

const unavailable = () => Object.assign(
  new Error('The versions of design topics cannot be reached at the moment; try again'),
  { code: 'VERSIONS_UNAVAILABLE' },
);

/** Equal except for white space? Bytes that are no text are compared exactly. */
function sameText(a, b) {
  if (a.equals(b)) return true;
  const flat = bytes => bytes.toString('utf8').replace(/\s+/g, ' ').trim();
  const [x, y] = [flat(a), flat(b)];
  return x === y && !x.includes('\uFFFD');
}

/**
 * @param {object} options
 * @param {() => object} options.getDb the server's connection to flowboard.db
 * @param {typeof NO_TASK_REFERENCES} [options.taskReferences]
 * @param {() => number} [options.now] for tests
 * @param {object} [options.limits] overrides for tests
 */
function createDesignVersions({ getDb, taskReferences = NO_TASK_REFERENCES, now = Date.now, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  let restUntil = 0;

  /**
   * Run `work` on the database, waiting only briefly for a lock: the whole
   * server waits with it. Every failure becomes VERSIONS_UNAVAILABLE.
   */
  function withDb(patient, work) {
    if (!patient && performance.now() < restUntil) throw unavailable();
    let db = null;
    let usual;
    try {
      db = getDb();
      usual = db.prepare('PRAGMA busy_timeout').all()[0].timeout;
      db.exec(`PRAGMA busy_timeout=${patient ? limit.writeWaitMs : limit.readWaitMs}`);
      const result = work(db);
      restUntil = 0;
      return result;
    } catch (error) {
      console.warn('[design] versions not available:', error.code ? error.message : error);
      restUntil = performance.now() + limit.restMs;
      throw unavailable();
    } finally {
      if (usual !== undefined) db.exec(`PRAGMA busy_timeout=${usual}`);
    }
  }

  // BEGIN IMMEDIATE: what is read inside is still true when it is written,
  // also if another process uses the database.
  function inTransaction(db, work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(SCHEMA);
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* SQLite has already done it */ }
      throw error;
    }
  }

  // The driver gives a BLOB as an ArrayBuffer here.
  function rows(db, sql, ...values) {
    try {
      return db.prepare(sql).all(...values);
    } catch (error) {
      if (/no such table/.test(error.message)) return [];
      throw error;
    }
  }

  const COLUMNS = 'version, revision, source, created_at';
  const lastRow = (db, project, topicId) => rows(db,
    `SELECT ${COLUMNS} FROM design_versions WHERE project = ? AND topic = ? ORDER BY version DESC LIMIT 1`, project, topicId)[0] || null;
  const contentOf = (db, project, topicId, version) => Buffer.from(rows(db,
    'SELECT content FROM design_versions WHERE project = ? AND topic = ? AND version = ?', project, topicId, version)[0].content);
  const answer = row => ({ version: row.version, versionAt: row.created_at });

  function add(db, project, topicId, state, source, last) {
    const row = {
      version: Math.max(last?.version || 0, taskReferences.highestVersion(project, topicId) || 0) + 1,
      source,
      created_at: new Date(now()).toISOString(),
    };
    db.prepare('INSERT INTO design_versions (project, topic, version, content, revision, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(project, topicId, row.version, state.bytes, state.revision, source, row.created_at);
    return row;
  }

  // The number and its date stay, only the text is a new one.
  function replace(db, project, topicId, state, last, source = last.source) {
    db.prepare('UPDATE design_versions SET content = ?, revision = ?, source = ? WHERE project = ? AND topic = ? AND version = ?')
      .run(state.bytes, state.revision, source, project, topicId, last.version);
    return last;
  }

  const hasEditedAt = db => rows(db, "SELECT 1 FROM pragma_table_info('design_versions') WHERE name = 'edited_at'").length > 0;

  function takeIn(db, project, topicId, state, last) {
    if (!hasEditedAt(db)) db.exec('ALTER TABLE design_versions ADD COLUMN edited_at TEXT');
    db.prepare('UPDATE design_versions SET edited_at = ? WHERE project = ? AND topic = ? AND version = ?')
      .run(new Date(now()).toISOString(), project, topicId, last.version);
    return replace(db, project, topicId, state, last);
  }

  const remove = (db, project, topicId, version) => db.prepare('DELETE FROM design_versions WHERE project = ? AND topic = ? AND version = ?')
    .run(project, topicId, version);

  // Only a version that itself came from an edit of the file takes in another
  // one: a text written through the API, or found when FlowBoard first looked,
  // may have been valid for long.
  function takesInEdit(project, topicId, last) {
    const age = now() - Date.parse(last.created_at);
    return last.source === 'file' && age >= 0 && age < limit.mergeMs && !taskReferences.holdsVersion(project, topicId, last.version);
  }

  /** Make `state`, the text of the file, the latest version. In a transaction. */
  function recordFile(db, project, topicId, state) {
    const last = lastRow(db, project, topicId);
    if (!last) return add(db, project, topicId, state, 'first', null);
    if (last.revision === state.revision) return last;
    if (sameText(contentOf(db, project, topicId, last.version), state.bytes)) return replace(db, project, topicId, state, last);
    if (takesInEdit(project, topicId, last)) return takeIn(db, project, topicId, state, last);
    return add(db, project, topicId, state, 'file', last);
  }

  /**
   * Commit the new text as a version first, then let `write` put it in the
   * file. If the version cannot be kept, the file is not touched; if the process
   * dies in between, the next read finds a file that differs from the latest
   * version and records it. So no text that was saved is ever missing, whatever
   * fails. `undo` takes the version back if the file cannot be written.
   */
  function keepThenWrite(record, write) {
    const { topicId, row, undo } = withDb(true, db => inTransaction(db, () => record(db)));
    try {
      write(topicId);
    } catch (error) {
      // Should this fail too, the refused text stays as one version too many.
      try { withDb(true, db => inTransaction(db, () => undo(db))); } catch { /* logged */ }
      throw error;
    }
    return { topicId, ...answer(row) };
  }

  return {
    // For what design-images.js keeps beside each version, with the same care
    // for a database that is locked or has no table.
    database: { withDb, inTransaction, rows },

    /**
     * Number, revision and times of all versions of a topic, the oldest first. `editedAt`:
     * when a later edit of the file went into the version, or null. In `withDb`.
     */
    history: (db, project, topicId) => rows(db, `SELECT version, revision, created_at AS at, ${hasEditedAt(db) ? 'edited_at' : 'NULL'} AS editedAt
      FROM design_versions WHERE project = ? AND topic = ? ORDER BY version`, project, topicId),

    /**
     * The version of the text a topic file has right now, recorded if it is new.
     * @param {{ bytes: Buffer, revision: string }} state
     * @param {{ patient?: boolean }} [options] for requests that need the answer
     * @returns {{ version: number, versionAt: string }}
     * @throws VERSIONS_UNAVAILABLE
     */
    observe(project, topicId, state, { patient = false } = {}) {
      return withDb(patient, db => {
        const last = lastRow(db, project, topicId);
        if (last?.revision === state.revision) return answer(last);
        return answer(inTransaction(db, () => recordFile(db, project, topicId, state)));
      });
    },

    /** Replace `before`, the text of the file, by `after`; `write` does it on disk. */
    save(project, topicId, { before, after, editorial, write }) {
      return keepThenWrite(db => {
        const last = recordFile(db, project, topicId, before);
        if (editorial || sameText(before.bytes, after.bytes)) {
          return { topicId, row: replace(db, project, topicId, after, last, 'api'), undo: again => replace(again, project, topicId, before, last) };
        }
        const row = add(db, project, topicId, after, 'api', last);
        return { topicId, row, undo: again => remove(again, project, topicId, row.version) };
      }, write);
    },

    /**
     * The first version of a new topic, under a number nothing has used: not a
     * file (`highestInFiles`), not a version, not a task.
     * @param {bigint} highestInFiles
     * @param {(number: bigint) => string} idOf
     */
    create(project, { highestInFiles, idOf, after, write }) {
      return keepThenWrite(db => {
        const used = [
          ...rows(db, 'SELECT DISTINCT topic FROM design_versions WHERE project = ?', project).map(row => row.topic),
          ...taskReferences.topicIds(project),
        ].filter(id => /^D-\d+$/.test(id));
        const highest = used.reduce((max, id) => {
          const number = BigInt(id.slice('D-'.length));
          return number > max ? number : max;
        }, highestInFiles);
        const topicId = idOf(highest + 1n);
        const row = add(db, project, topicId, after, 'api', null);
        return { topicId, row, undo: again => remove(again, project, topicId, row.version) };
      }, write);
    },

    /**
     * T-543-8: the texts of a project that is being imported, under the numbers
     * they had where they come from; the next change of a topic counts on from
     * there. All of them are recorded or none. A topic that has versions already
     * keeps them: only the very same one is accepted, so that an import can be
     * repeated.
     * @param {{ topicId: string, version: number, state: { bytes: Buffer, revision: string } }[]} topics
     * @throws VERSIONS_UNAVAILABLE, VERSION_NOT_ADOPTED
     */
    adopt(project, topics) {
      const refuse = message => Object.assign(new Error(message), { code: 'VERSION_NOT_ADOPTED' });
      if (new Set(topics.map(({ topicId }) => topicId)).size !== topics.length) throw refuse('A design topic is named twice');
      if (topics.some(({ version }) => !Number.isSafeInteger(version) || version < 1 || version > MAX_ADOPTED_VERSION)) {
        throw refuse(`The version of a design topic has to be a number from 1 to ${MAX_ADOPTED_VERSION}`);
      }
      if (!topics.length) return;
      const free = withDb(true, db => inTransaction(db, () => {
        const missing = topics.map(topic => ({ ...topic, last: lastRow(db, project, topic.topicId) }))
          .filter(({ last, version, state }) => last?.version !== version || last.revision !== state.revision);
        if (missing.some(({ last }) => last)) return false;
        const insert = db.prepare('INSERT INTO design_versions (project, topic, version, content, revision, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
        const at = new Date(now()).toISOString();
        for (const { topicId, version, state } of missing) insert.run(project, topicId, version, state.bytes, state.revision, 'import', at);
        return true;
      }));
      if (!free) throw refuse('A design topic has other versions already');
    },

    /** One stored version with its text, or null. */
    get(project, topicId, version) {
      return withDb(true, db => {
        const row = rows(db, `SELECT ${COLUMNS}, content FROM design_versions WHERE project = ? AND topic = ? AND version = ?`, project, topicId, version)[0];
        return row ? { ...answer(row), revision: row.revision, bytes: Buffer.from(row.content) } : null;
      });
    },

    /**
     * Do two stored versions have the same text? After a crash there can be one
     * version too many, and the one after it has the text of the one before.
     * With `accepted`, a version that only took in what was built counts as the one before
     * it: the user has looked at the difference and decided it (T-576).
     */
    sameText(project, topicId, a, b, { accepted = false } = {}) {
      return withDb(false, db => {
        const found = rows(db, 'SELECT version, revision FROM design_versions WHERE project = ? AND topic = ? AND version BETWEEN ? AND ? ORDER BY version', project, topicId, a, b);
        if (found[0]?.version !== a || found.at(-1).version !== b) return false;
        // Only an accepted deviation is noted under its question, see design-answers.js. The
        // version is missing if the process ended before it was noted.
        const taken = new Set(accepted ? rows(db, `SELECT v.version FROM design_answers a JOIN design_versions v ON v.project = a.project AND v.topic = a.topic
          AND (v.version = a.version OR (a.version IS NULL AND v.revision = a.after)) WHERE a.project = ? AND a.topic = ? AND a.request LIKE 'question:%'`, project, topicId).map(({ version }) => version) : []);
        const same = new Set([found[0].revision]);
        found.forEach(({ version, revision }, i) => { if (taken.has(version) && same.has(found[i - 1]?.revision)) same.add(revision); });
        return same.has(found.at(-1).revision);
      });
    },

    /** Number and date of the latest stored version, or null. */
    latest(project, topicId) {
      return withDb(true, db => {
        const row = lastRow(db, project, topicId);
        return row ? answer(row) : null;
      });
    },
  };
}

/**
 * A project that is being created inherits nothing: versions already kept under
 * its name belong to a directory that was never a project, or to one FlowBoard
 * no longer knows. They stay in the table, under a name no project can have.
 */
function setAsideVersions(db, project) {
  const aside = `${project}#${new Date().toISOString()}`;
  // design_images: the checksums of images belong to the versions (T-543-6), and
  // design_answers says which of them came from settling a point (T-543-17), and
  // design_plans what the confirmed plans made (T-543-15), and design_reviews what was
  // compared and approved (T-576).
  for (const table of ['design_versions', 'design_images', 'design_answers', 'design_plans', 'design_reviews']) {
    try {
      db.prepare(`UPDATE ${table} SET project = ? WHERE project = ?`).run(aside, project);
    } catch (error) {
      // A table that does not know projects holds nothing of this one, and nothing is ever read from it.
      if (!/no such (?:table|column: project\b)/.test(error.message)) throw error;
    }
  }
}

module.exports = { LIMITS, MAX_ADOPTED_VERSION, NO_TASK_REFERENCES, createDesignVersions, sameText, setAsideVersions };
