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
 *
 * Two renderers share that framing:
 *   - `renderUntrustedProjectMd` cuts after a fixed number of characters
 *     (`GET /api/projects/:name/bootstrap`),
 *   - `renderUntrustedProjectMdSections` fits a given size by leaving out whole
 *     sections and naming them (project-context hook, T-510).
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

// One line in, one line out: callers may address the result by line number.
function neutralizeLines(lines) {
  return lines.map((line, i) => neutralizeLine(line, lines[i + 1]));
}

const openingMarker = nonce => `<<<${DELIMITER_PREFIX} nonce=${nonce}>>>`;
const closingMarker = nonce => `<<<END_${DELIMITER_PREFIX} nonce=${nonce}>>>`;

// ---------------------------------------------------------------------------
// Whole-section selection (T-510)
//
// A section runs from one Markdown heading to the next, whatever its level; the
// text before the first heading is a section too. A section is injected
// completely or not at all.
// ---------------------------------------------------------------------------

// Heading texts that mark development, Git or security rules. Those sections,
// and their subsections, are left out last. A heuristic over English and German
// wording: a heading it does not recognise is simply treated like any other.
const RULE_HEADING_PATTERNS = Object.freeze([
  /\bgit\b/, /\bcommit(s|ting)?\b/, /\bbranch(es|ing)?\b/,
  /\bsecurity\b/, /\bprivacy\b/, /\bsecrets?\b/, /\bcredentials?\b/,
  /\brules?\b/, /\bguidelines?\b/, /\bconventions?\b/, /\bcontributing\b/,
  /\b(development|developer|coding|dev) (workflow|process|standards?)\b/,
  /regeln?\b/, /richtlinien?\b/, /\bsicherheit/, /\bdatenschutz/,
]);

const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// A code block opened on a list item's own line may close at any indentation.
const LISTED_FENCE_RE = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(`{3,}|~{3,})(.*)$/;
const INDENTED_FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const THEMATIC_BREAK_RE = /^ {0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
// Lines that open a list, quote or table; a following `---` is no heading.
const NOT_A_PARAGRAPH_RE = /^ {0,3}([-*+]([ \t]|$)|\d{1,9}[.)]([ \t]|$)|>|\|)/;
const SECTION_NAME_MAX_CHARS = 80;

function closingSequenceRemoved(text) {
  return text.trim().replace(/(^|[ \t])#+$/, '').trim();
}

// Headings of a Markdown text, ignoring those inside code blocks, HTML comments
// and front matter. `openFence` is the marker of a code block left open.
function findHeadings(lines) {
  const headings = [];
  let start = 0;
  // A blank second line means a thematic break rather than front matter.
  if (lines[0] === '---' && lines[1]?.trim()) {
    const end = lines.findIndex((line, i) => i > 0 && (line === '---' || line === '...'));
    if (end > 0) start = end + 1;
  }
  let fence = null; // { marker, listed }
  let comment = false;
  let paragraph = -1; // first line of the open paragraph; -2: inside a list, quote or table
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    // An unindented line ends the list item, and with it the item's code block.
    if (fence?.listed && /^[^ \t]/.test(line)) fence = null;
    if (fence) {
      const close = (fence.listed ? INDENTED_FENCE_RE : FENCE_RE).exec(line);
      if (close && close[1].startsWith(fence.marker) && !close[2].trim()) fence = null;
      continue;
    }
    if (comment) {
      if (line.includes('-->')) comment = false;
      continue;
    }
    const listed = LISTED_FENCE_RE.exec(line);
    const open = listed || FENCE_RE.exec(line);
    if (open && !(open[1].startsWith('`') && open[2].includes('`'))) {
      fence = { marker: open[1], listed: Boolean(listed) };
      paragraph = -1;
      continue;
    }
    if (/^ {0,3}<!--/.test(line)) {
      comment = !line.slice(line.indexOf('<!--') + 4).includes('-->');
      paragraph = -1;
      continue;
    }
    const atx = ATX_HEADING_RE.exec(line);
    if (atx) {
      headings.push({ start: i, bodyStart: i + 1, level: atx[1].length, title: closingSequenceRemoved(atx[2] || '') });
      paragraph = -1;
      continue;
    }
    if (paragraph >= 0 && UNDERLINE_RE.test(line)) {
      const title = lines.slice(paragraph, i).map(text => text.trim()).join(' ');
      headings.push({ start: paragraph, bodyStart: i + 1, level: line.trim().startsWith('=') ? 1 : 2, title });
      paragraph = -1;
      continue;
    }
    if (!line.trim() || THEMATIC_BREAK_RE.test(line)) paragraph = -1;
    else if (NOT_A_PARAGRAPH_RE.test(line)) paragraph = -2;
    else if (paragraph === -1 && !/^( {4}|\t)/.test(line)) paragraph = i;
  }
  return { headings, openFence: fence && !fence.listed ? fence.marker : null };
}

function isRuleTitle(title) {
  const text = foldForMatch(title).toLowerCase();
  return RULE_HEADING_PATTERNS.some(pattern => pattern.test(text));
}

// A heading as it is quoted in an omission note.
function sectionName(title) {
  const clean = escapeSequences(foldForMatch(title))
    .replace(/\p{Cc}/gu, ' ')
    .replace(/<<</g, '< < <')
    .replace(/>>>/g, '> > >')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= SECTION_NAME_MAX_CHARS) return clean || 'untitled section';
  return `${truncate(clean, SECTION_NAME_MAX_CHARS - 1).text}…`;
}

/**
 * @param {string[]} lines  original lines, used to find the structure
 * @param {string[]} safe   the same lines neutralized, used as content
 */
function splitSections(lines, safe) {
  const { headings, openFence } = findHeadings(lines);
  const sections = headings.map((heading, i) => ({ ...heading, end: headings[i + 1]?.start ?? lines.length }));
  const preambleEnd = headings[0]?.start ?? lines.length;
  if (lines.slice(0, preambleEnd).some(line => line.trim())) {
    sections.unshift({ start: 0, bodyStart: 0, end: preambleEnd, level: 0, title: null });
  }

  // The first heading is the document title when every other one sits below it.
  // Its wording then says nothing about the sections underneath.
  const title = headings.length && headings.slice(1).every(h => h.level > headings[0].level) ? headings[0].start : -1;
  const open = []; // indices of the enclosing sections
  sections.forEach((section, index) => {
    while (open.length && (section.title === null || sections[open[open.length - 1]].level >= section.level)) open.pop();
    section.parent = open.length ? open[open.length - 1] : -1;
    const parent = sections[section.parent];
    section.rule = (section.title !== null && isRuleTitle(section.title))
      || Boolean(parent && parent.rule && parent.start !== title);
    if (section.title !== null) open.push(index);

    section.name = section.title !== null ? sectionName(section.title)
      : headings.length ? 'text before the first heading' : 'the whole file (it has no headings)';
    section.heading = safe.slice(section.start, section.bodyStart);
    section.lines = safe.slice(section.start, section.end);
    section.hasBody = safe.slice(section.bodyStart, section.end).some(line => line.trim());
    // Close a code block left open at the end, so that a note after it stays outside.
    if (openFence && index === sections.length - 1) section.lines.push(openFence);
    section.size = section.lines.reduce((sum, line) => sum + line.length + 1, 0);
  });

  const uses = new Map();
  for (const section of sections) uses.set(section.name, (uses.get(section.name) || 0) + 1);
  const labels = sections.map(section => (uses.get(section.name) > 1 && section.parent >= 0
    ? `${sections[section.parent].name} > ${section.name}`
    : section.name));
  sections.forEach((section, i) => { section.label = labels[i]; });
  return sections;
}

// The block body for one selection: kept sections verbatim and, where sections
// are missing, a note naming them.
function assembleSections(sections, kept, nameBudget) {
  const keptBelow = new Array(sections.length).fill(false);
  for (let i = sections.length - 1; i >= 0; i--) {
    const { parent } = sections[i];
    if (parent >= 0 && (kept[i] || keptBelow[i])) keptBelow[parent] = true;
  }

  const out = [];
  let namesUsed = 0;
  let run = []; // consecutive omitted sections with nothing kept below them
  const note = text => {
    if (out.length && out[out.length - 1].trim()) out.push('');
    out.push(`[FlowBoard: ${text}]`, '');
  };
  const flush = () => {
    if (!run.length) return;
    // A missing subtree is named once, by its top section.
    const inRun = new Set(run);
    const withChildren = new Set(run.map(i => sections[i].parent).filter(parent => inRun.has(parent)));
    const names = [];
    let unnamed = 0;
    for (const i of run) {
      if (inRun.has(sections[i].parent)) continue;
      const name = `"${sections[i].label}"${withChildren.has(i) ? ' (with its subsections)' : ''}`;
      if (namesUsed + name.length > nameBudget) unnamed++;
      else {
        names.push(name);
        namesUsed += name.length;
      }
    }
    if (!names.length) note(`${run.length} section(s) omitted here`);
    else note(`omitted here: ${names.join('; ')}${unnamed ? `; and ${unnamed} more` : ''}`);
    run = [];
  };

  let omittedCount = 0;
  sections.forEach((section, i) => {
    if (kept[i]) {
      flush();
      for (const line of section.lines) out.push(line);
    } else if (keptBelow[i]) {
      // The heading stays, so that kept subsections are not read as part of the
      // section before.
      flush();
      if (out.length && out[out.length - 1].trim()) out.push('');
      out.push(...section.heading, '');
      if (section.hasBody) {
        omittedCount++;
        note(`omitted here: the text of "${section.label}"`);
      }
    } else {
      omittedCount++;
      run.push(i);
    }
  });
  flush();
  return { body: out.join('\n').replace(/\n+$/, ''), omittedCount };
}

/**
 * PROJECT.md as an untrusted block of at most `maxChars` characters. A file
 * that does not fit loses whole sections, never parts of one: rule sections go
 * last, otherwise earlier sections are preferred over later ones.
 *
 * @param {string} raw  PROJECT.md content as read from disk
 * @param {object} options
 * @param {number} options.maxChars  size limit of the block including its markers
 * @returns {{ block: string|null, omittedCount: number, sectionCount: number }}
 *   `block` is null when not even the omission notes fit.
 */
function renderUntrustedProjectMdSections(raw, { maxChars }) {
  const source = String(raw ?? '');
  const nonce = contentNonce(source);
  const lines = source.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').split('\n');
  const safe = neutralizeLines(lines);
  const frame = body => `${openingMarker(nonce)}\n${body}\n${closingMarker(nonce)}`;
  const whole = frame(safe.join('\n').replace(/\n+$/, ''));
  const sections = splitSections(lines, safe);
  if (whole.length <= maxChars) return { block: whole, omittedCount: 0, sectionCount: sections.length };

  const room = maxChars - frame('').length;
  const nameBudget = Math.max(120, Math.min(3000, Math.floor(maxChars * 0.4)));
  const kept = new Array(sections.length).fill(false);
  let best = assembleSections(sections, kept, nameBudget);
  if (best.body.length > room) return { block: null, omittedCount: sections.length, sectionCount: sections.length };

  // First fit in order of importance. A second pass picks up what became small
  // enough once fewer names had to be listed.
  const order = [...sections.keys()].sort((a, b) => Number(sections[b].rule) - Number(sections[a].rule) || a - b);
  for (let pass = 0; pass < 2; pass++) {
    let tooBig = Infinity; // smallest section that did not fit
    let step = 1; // sections tried at once, so that thousands of small ones stay cheap
    for (let at = 0; at < order.length;) {
      // The second test is a cheap lower bound: adding a section removes at
      // most its own note.
      const batch = order.slice(at, at + step).filter(i => !kept[i] && sections[i].size < tooBig
        && best.body.length + sections[i].size - sections[i].label.length - 120 <= room);
      if (batch.length) {
        for (const i of batch) kept[i] = true;
        const next = assembleSections(sections, kept, nameBudget);
        if (next.body.length <= room) best = next;
        else {
          for (const i of batch) kept[i] = false;
          if (step > 1) {
            step >>= 1;
            continue;
          }
          tooBig = sections[batch[0]].size;
        }
      }
      at += step;
      step *= 2;
    }
  }
  return { block: frame(best.body), omittedCount: best.omittedCount, sectionCount: sections.length };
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
  const body = neutralizeLines(text.split('\n')).join('\n').replace(/\n+$/, '');
  const lines = [
    openingMarker(nonce),
    body,
  ];
  if (truncated) {
    const pointer = projectName
      ? ` Read the full file via \`GET /api/projects/${encodeURIComponent(projectName)}/files/PROJECT.md\` when needed.`
      : '';
    lines.push('', `[FlowBoard: PROJECT.md truncated to ${maxChars} of ${normalized.length} characters.${pointer}]`);
  }
  lines.push(closingMarker(nonce));
  return { block: lines.join('\n'), truncated, originalLength: normalized.length, nonce };
}

module.exports = {
  CONTROL_HEADINGS,
  DELIMITER_PREFIX,
  PROJECT_MD_MAX_CHARS,
  contentNonce,
  isControlHeading,
  renderUntrustedProjectMd,
  renderUntrustedProjectMdSections,
};
