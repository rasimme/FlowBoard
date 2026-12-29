'use strict';

/**
 * T-437: a checkpoint that is refused must not get lost without a trace. The answer says
 * which limit was missed by how much, and the server keeps, per task, a short note of the
 * last refused one, which the stuck reminder names. The text itself is never kept.
 */

const CHECKPOINT_MAX = 256; // characters, as in hzl-core

const invalid = (code, message, reason, more = {}) => Object.assign(new Error(message), { code, details: { ...more }, reason });

/** Why hzl-core would refuse this checkpoint, as an error with `code` and `details`, or null. */
function checkpointProblem({ message, progress }) {
  if (!message) return invalid('CHECKPOINT_INVALID', 'Checkpoint message is required', 'message missing', { field: 'message' });
  if (typeof message !== 'string') return invalid('CHECKPOINT_INVALID', 'Checkpoint message must be a string', 'message is no text', { field: 'message' });
  if (message.length > CHECKPOINT_MAX) {
    return invalid('CHECKPOINT_TOO_LONG',
      `Checkpoint message is too long: ${message.length} characters, at most ${CHECKPOINT_MAX} are allowed. Nothing was saved. Send a shorter one, and put the full text in a comment.`,
      `message too long, ${message.length} of at most ${CHECKPOINT_MAX} characters`,
      { field: 'message', limit: CHECKPOINT_MAX, length: message.length });
  }
  if (progress !== undefined && !(Number.isInteger(progress) && progress >= 0 && progress <= 100)) {
    return invalid('CHECKPOINT_INVALID', 'Checkpoint progress must be an integer from 0 to 100', 'invalid progress', { field: 'progress' });
  }
  return null;
}

/** What is kept of a refused checkpoint: when, why, and how long it was. */
function noteOf(error, now = new Date()) {
  return { at: now.toISOString(), code: error.code, reason: error.reason, ...error.details };
}

/** For a reminder: "last checkpoint attempt 12min ago was refused: …", or an empty text. */
function attemptText(note, now = Date.now()) {
  if (!note) return '';
  const minutes = Math.max(0, Math.floor((now - Date.parse(note.at)) / 60000));
  return `last checkpoint attempt ${minutes}min ago was refused: ${note.reason}`;
}

module.exports = { CHECKPOINT_MAX, attemptText, checkpointProblem, invalid, noteOf };
