'use strict';

/**
 * T-557: what is new on the design topics of a project since somebody was there last, from
 * the versions FlowBoard keeps. Nothing about it is stored: whoever asks says the time.
 *
 * What the user settled in FlowBoard makes versions too, and is no news to them. The table
 * of design-answers.js says which ones. Who wrote any other version is not known: a decision
 * an agent entered after a conversation, and an edit the user made in the file, count as new.
 */

/**
 * Is `row` the version an answer made? One that was confirmed stays in the version there was,
 * so it is noted with a version that is older than the answer. The version is noted last: if
 * that is missing, the text tells it.
 */
const madeBy = (row, { version, after, at }) => Date.parse(row.at) >= Date.parse(at)
  && (version === null ? row.revision === after : row.version === version);

/**
 * What is new after `since`, or null:
 *   isNew     the topic itself is: FlowBoard has no version from before
 *   from, to  the versions to compare, `from` is null for a new topic. In between are no answers
 *             of the user: if there are, these are the changes after the last of them
 *   at        when `to` was recorded, or when the last edit of the file went into it
 *   earlier   there were more changes since, before an answer of the user
 *
 * @param {{ version: number, revision: string, at: string, editedAt?: string|null }[]} rows of one
 *   topic, the oldest first; see `history` of design-versions.js
 * @param {{ version: number|null, after: string, at: string }[]} answers of the user on it
 * @param {number} since in milliseconds
 */
function newsIn(rows, answers, since) {
  const changedAt = row => row.editedAt || row.at;
  const start = rows.findIndex(row => Date.parse(changedAt(row)) > since);
  if (start === -1) return null;
  const isOwn = rows.map(row => answers.some(answer => madeBy(row, answer)));
  let last = rows.length - 1;
  while (last >= start) {
    while (last >= start && isOwn[last]) last -= 1;
    if (last < start) return null;
    const { version: to } = rows[last];
    const at = changedAt(rows[last]);
    if (start === 0) return { isNew: true, from: null, to, at, earlier: false };
    let first = last;
    while (first > start && !isOwn[first - 1]) first -= 1;
    const before = rows[first - 1];
    // A text that was changed and changed back is the same one.
    if (before.revision !== rows[last].revision) {
      return { isNew: false, from: before.version, to, at, earlier: isOwn.slice(start, first).includes(false) };
    }
    last = first - 1;
  }
  return null;
}

/** @param {object} versions from createDesignVersions */
function createDesignNews({ versions }) {
  const { withDb, rows } = versions.database;
  return {
    /** See newsIn, by topic. Empty while the versions cannot be reached. */
    since(project, topicIds, since) {
      try {
        return withDb(false, db => new Map(topicIds.map(topic => [topic, newsIn(
          versions.history(db, project, topic),
          rows(db, 'SELECT version, after, created_at AS at FROM design_answers WHERE project = ? AND topic = ?', project, topic),
          since,
        )])));
      } catch (error) {
        if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
        return new Map();
      }
    },
  };
}

module.exports = { createDesignNews, newsIn };
