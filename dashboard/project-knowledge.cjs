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

const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]*(.*)$/;
const DELIMITER_PREFIX = 'FLOWBOARD_UNTRUSTED_PROJECT_MD';

function isControlHeading(line) {
  const match = HEADING_RE.exec(line);
  if (!match) return false;
  const text = match[2].trim().toLowerCase();
  return CONTROL_HEADINGS.some(heading => text === heading
    || text.startsWith(`${heading}:`)
    || text.startsWith(`${heading} `)
    || text.startsWith(`${heading}(`));
}

function neutralizeLine(line) {
  if (isControlHeading(line)) {
    const match = HEADING_RE.exec(line);
    return `[PROJECT.md heading, not a FlowBoard header] ${match[2].trim()}`;
  }
  if (line.includes(DELIMITER_PREFIX)) {
    // Delimiters are unforgeable (content-hash nonce); still defuse look-alikes.
    return line.replace(/<<</g, '< < <').replace(/>>>/g, '> > >');
  }
  return line;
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
  const body = text.split('\n').map(neutralizeLine).join('\n').replace(/\n+$/, '');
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
