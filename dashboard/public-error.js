'use strict';

/**
 * T-541: what a caller may be told of an error. Messages FlowBoard has written itself say
 * what to do. Those of Node, the file system and the database name paths, statements and
 * code; they go to the log, and the caller gets a sentence that says so.
 */

const OF_THE_ENGINE = new Set(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError']);
// "database is locked" is no secret, and says that it can be tried again.
const HARMLESS = /^SQLITE_(BUSY|LOCKED)/;

function isInternal(error) {
  if (!error || typeof error.message !== 'string' || !error.message) return true;
  if (error.syscall) return true;
  const code = String(error.code ?? '');
  if (/^(ERR_|SQLITE_)/.test(code) || error.name === 'SqliteError') return !HARMLESS.test(code);
  return OF_THE_ENGINE.has(error.name) && !code;
}

/** The message for the answer. An internal one is written to the log here. */
function publicMessage(error, where = 'api') {
  if (!isInternal(error)) return error.message;
  console.error(`[${where}] internal error:`, error);
  // As in spec-links.js: what failed, without the path.
  if (error?.syscall && error.code) return `${error.code} during ${error.syscall}`;
  return 'FlowBoard could not process the request, see the log of the dashboard';
}

module.exports = { isInternal, publicMessage };
