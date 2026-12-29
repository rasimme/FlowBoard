'use strict';

/**
 * Values of a request that end up in the events of a task (T-552). Checked before anything is
 * written. Each function returns what is wrong, naming the field, or null.
 */

const NESTING_MAX = 100; // SQLite reads JSON up to 1000 levels, and the event adds some

function isCalendarDate(value) {
  if (Number.isNaN(Date.parse(value))) return false;
  const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value.slice(0, 10));
}

/** `completed`: a day as FlowBoard stores it, or with a time as in older data. */
function completedError(value) {
  if (value === null) return null;
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value) && isCalendarDate(value)
    ? null : 'completed must be a date (YYYY-MM-DD) or null';
}

/** A name such as `author` or `actor`. The database takes text only, a boolean ended the server. */
function nameError(field, value) {
  return value === undefined || value === null || typeof value === 'string' ? null : `${field} must be a string or null`;
}

function nestingError(field, value) {
  const open = [[value, 1]];
  while (open.length) {
    const [item, depth] = open.pop();
    if (item === null || typeof item !== 'object') continue;
    if (depth > NESTING_MAX) return `${field} must not be nested more than ${NESTING_MAX} levels deep`;
    for (const child of Object.values(item)) open.push([child, depth + 1]);
  }
  return null;
}

/** `expected` of a task update (T-566): the texts the caller read, by field. */
function expectedError(value) {
  const valid = value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([field, text]) => (field === 'title' || field === 'description') && typeof text === 'string');
  return valid ? null : 'expected must be an object with the text of title and/or description';
}

module.exports = { completedError, expectedError, nameError, nestingError };
