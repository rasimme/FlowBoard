'use strict';

/**
 * High-confidence, value-blind credential scanner for review bundles.
 *
 * This module intentionally returns only stable finding codes and line
 * numbers. It never returns a match, source snippet or captured value, so a
 * caller can safely use a finding in an export warning or server log.
 */

/** Where `pattern`, a global or sticky one, matches from `from` on: { index, end } or null. */
function matchFrom(pattern, text, from) {
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  return match && { index: match.index, end: match.index + match[0].length };
}

// Every rule has to take linear time, because the texts come from outside. Two
// of them do not as one pattern and are searched in steps instead.

// -----BEGIN … PRIVATE KEY-----, at least 20 characters, -----END … PRIVATE KEY-----
// An end that follows any of the beginnings follows the first one too.
function findPrivateKey(text, from) {
  const begin = matchFrom(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, text, from);
  const end = begin && matchFrom(/-----END [A-Z0-9 ]*PRIVATE KEY-----/g, text, begin.end + 20);
  return end && { index: begin.index, end: end.end };
}

// \beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}\b
// The first part ends where its characters end, at a dot. So of all beginnings
// in one row of such characters the first has the best chance, and one try is
// enough for the whole row.
function findJwt(text, from) {
  for (let at = from; ;) {
    const start = matchFrom(/\beyJ/g, text, at);
    if (!start) return null;
    const first = matchFrom(/[A-Za-z0-9_-]*/y, text, start.end);
    const rest = first.end - start.end >= 10
      ? matchFrom(/\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/y, text, first.end) : null;
    if (rest) return { index: start.index, end: rest.end };
    at = first.end;
  }
}

const RULES = Object.freeze([
  {
    code: 'PEM_PRIVATE_KEY',
    find: findPrivateKey,
  },
  {
    code: 'BEARER_TOKEN',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
  },
  {
    code: 'JWT',
    find: findJwt,
  },
  {
    code: 'OPENAI_STYLE_TOKEN',
    // Modern OpenAI/Anthropic keys carry a provider marker and may use either
    // hyphens or underscores in the value. Keep the minimum long enough that
    // documentation prose such as "sk-proj-token format" remains harmless.
    pattern: /\bsk-(?:(?:proj|ant)[-_][A-Za-z0-9][A-Za-z0-9_-]{20,}|[A-Za-z0-9]{16,})\b/,
  },
  {
    code: 'GITHUB_TOKEN',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    code: 'TELEGRAM_BOT_TOKEN',
    pattern: /\b\d{5,12}:[A-Za-z0-9_-]{20,}\b/,
  },
  {
    code: 'COMMON_API_TOKEN',
    pattern: /\b(?:AIza)[A-Za-z0-9_-]{20,}\b|\bAKIA[0-9A-Z]{16}\b|\b(?:xoxb|xoxp)-[A-Za-z0-9-]{20,}\b|\bnpm_[A-Za-z0-9]{20,}\b|\bpypi-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    code: 'URL_CREDENTIALS',
    pattern: /https?:\/\/[^\s/@:]+:[^\s/@]+@/i,
  },
  {
    code: 'CREDENTIAL_ASSIGNMENT',
    // Deliberately require a long non-placeholder value. This keeps prose
    // such as "token handling" and examples like "token: <redacted>" safe.
    pattern: /\b(?:api[_-]?key|access[_-]?key|auth[_-]?token|client[_-]?secret|password|passwd|pwd|private[_-]?key|secret|token)\b\s*[:=]\s*["']?(?!redacted\b|replace(?:[-_ ]?me)?\b|example\b|changeme\b|placeholder\b)[A-Za-z0-9_./+=:-]{20,}/i,
  },
].map(rule => Object.freeze(rule.find ? rule : {
  code: rule.code,
  find: (text, from) => matchFrom(new RegExp(rule.pattern.source, `${rule.pattern.flags}g`), text, from),
})));

function lineNumber(value, index) {
  return String(value).slice(0, index).split('\n').length;
}

function scanSensitiveContent(value) {
  if (value === null || value === undefined) return [];
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof text !== 'string' || text.length === 0) return [];
  const findings = [];
  for (const rule of RULES) {
    const match = rule.find(text, 0);
    if (!match) continue;
    findings.push({ code: rule.code, line: lineNumber(text, match.index) });
  }
  return findings;
}

/** `text` with everything a rule finds replaced by `markerOf(code)`. */
function redactSensitiveContent(text, markerOf) {
  return RULES.reduce((current, rule) => {
    const pieces = [];
    let at = 0;
    for (let match = rule.find(current, 0); match; match = rule.find(current, at)) {
      pieces.push(current.slice(at, match.index), markerOf(rule.code));
      at = match.end;
    }
    return pieces.join('') + current.slice(at);
  }, text);
}

function containsSensitiveContent(value) {
  return scanSensitiveContent(value).length > 0;
}

module.exports = {
  containsSensitiveContent,
  redactSensitiveContent,
  scanSensitiveContent,
};
