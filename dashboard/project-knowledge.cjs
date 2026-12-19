'use strict';

/**
 * Render PROJECT.md as bounded, clearly delimited untrusted reference data
 * for agent context (T-540).
 *
 * PROJECT.md is editable by any local process and can arrive through a
 * project bundle import, so its content must never be able to:
 *   - grow the injected bootstrap without bound,
 *   - impersonate the control headers the project-context hook emits
 *     (`# Active Project:`, `# No Active Project`, `## Identity`, ...),
 *   - close the untrusted block early.
 *
 * The block delimiter carries a nonce derived from the content hash. It is
 * deterministic, so FLOWBOARD.md stays byte-stable for an unchanged
 * PROJECT.md (prompt-cache invariant, T-512), and it cannot be forged from
 * inside the content because the content would have to contain its own hash.
 */

const crypto = require('node:crypto');

const PROJECT_MD_MAX_CHARS = 12000;

// Heading texts the hook or the bootstrap document use as control structure.
const CONTROL_HEADINGS = Object.freeze([
  'active project',
  'no active project',
  'identity',
  'project rules',
  'task state',
  'operational task state',
  'project knowledge',
]);

const HEADING_RE = /^[\s>*+\-]*(#{1,6})[ \t]*(.*)$/;
const SETEXT_UNDERLINE_RE = /^[ \t>]*(?:=+|-+)[ \t]*$/;
const DELIMITER_PREFIX = 'FLOWBOARD_UNTRUSTED_PROJECT_MD';

// Defense in depth: match on an NFKC-normalized form without invisible
// format characters (zero-width, bidi, soft hyphen), so NBSP, fullwidth "＃"
// and similar look-alikes are caught. Deterministic for identical input.
function foldForMatch(line) {
  return String(line).normalize('NFKC').replace(/\p{Cf}/gu, '');
}

function matchesControlText(rawText) {
  const text = rawText.trim().toLowerCase();
  return CONTROL_HEADINGS.some(heading => text === heading
    || text.startsWith(`${heading}:`)
    || text.startsWith(`${heading} `)
    || text.startsWith(`${heading}(`));
}

function isControlHeading(line) {
  const match = HEADING_RE.exec(foldForMatch(line));
  if (!match) return false;
  return matchesControlText(match[2]);
}

// A setext heading is a text line followed by an `===` / `---` underline.
function isSetextControlHeading(line, nextLine) {
  if (nextLine === undefined || !SETEXT_UNDERLINE_RE.test(foldForMatch(nextLine))) return false;
  const text = foldForMatch(line).replace(/^[\s>*+\-]+/, '');
  return text.length > 0 && matchesControlText(text);
}

function escapeSequences(text) {
  return text
    .replace(/<!--/g, '< !--')
    .replace(/\[\[(?=\s*OPENCLAW)/gi, '[ [');
}

function neutralizeLine(line, nextLine) {
  const folded = foldForMatch(line);
  const heading = HEADING_RE.exec(folded);
  if (heading && matchesControlText(heading[2])) {
    return escapeSequences(`[PROJECT.md heading, not a FlowBoard header] ${heading[2].trim()}`);
  }
  if (isSetextControlHeading(line, nextLine)) {
    return escapeSequences(`[PROJECT.md heading, not a FlowBoard header] ${folded.replace(/^[\s>*+\-]+/, '').trim()}`);
  }
  let out = line;
  if (folded.includes(DELIMITER_PREFIX)) {
    // Delimiters are unforgeable (content-hash nonce); still defuse look-alikes.
    out = folded.replace(/<<</g, '< < <').replace(/>>>/g, '> > >');
  } else if (folded !== line.normalize('NFC') && /<!--|\[\[\s*openclaw/i.test(folded)) {
    out = folded;
  }
  return escapeSequences(out);
}

function truncate(text, maxChars) {
  if (text.length <= maxChars) return { text, truncated: false };
  let cut = text.slice(0, maxChars);
  // Never end on a lone high surrogate.
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return { text: cut, truncated: true };
}

function contentNonce(raw) {
  return crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex').slice(0, 16);
}

/**
 * @param {string} raw  PROJECT.md content as read from disk
 * @param {object} [options]
 * @param {string} [options.projectName]  used for the truncation pointer
 * @param {number} [options.maxChars]
 * @returns {{ block: string, truncated: boolean, originalLength: number, nonce: string }}
 */
function renderUntrustedProjectMd(raw, { projectName = null, maxChars = PROJECT_MD_MAX_CHARS } = {}) {
  const source = String(raw ?? '');
  const nonce = contentNonce(source);
  const normalized = source.replace(/\r\n?/g, '\n');
  const { text, truncated } = truncate(normalized, maxChars);
  const body = (lines => lines.map((line, i) => neutralizeLine(line, lines[i + 1])))(text.split('\n')).join('\n').replace(/\n+$/, '');
  const lines = [
    `<<<${DELIMITER_PREFIX} nonce=${nonce}>>>`,
    body,
  ];
  if (truncated) {
    const pointer = projectName
      ? ` Read the full file via \`GET /api/projects/${encodeURIComponent(projectName)}/files/PROJECT.md\` when needed.`
      : '';
    lines.push('', `[FlowBoard: PROJECT.md truncated to ${maxChars} of ${normalized.length} characters.${pointer}]`);
  }
  lines.push(`<<<END_${DELIMITER_PREFIX} nonce=${nonce}>>>`);
  return { block: lines.join('\n'), truncated, originalLength: normalized.length, nonce };
}

module.exports = {
  CONTROL_HEADINGS,
  DELIMITER_PREFIX,
  PROJECT_MD_MAX_CHARS,
  contentNonce,
  isControlHeading,
  renderUntrustedProjectMd,
};
