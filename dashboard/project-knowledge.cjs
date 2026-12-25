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
 *     (`GET /api/projects/:name/bootstrap?rules=full`),
 *   - `renderUntrustedProjectMdSections` fits a given size by leaving out whole
 *     sections and naming them (project-context hook and `/bootstrap`, T-510).
 *
 * The file is outside input and the hook renders it synchronously before every
 * run, so every step here has to stay linear in its size: regular expressions
 * that cannot backtrack across a whole line, and normalization in pieces.
 */

const crypto = require('node:crypto');

const PROJECT_MD_MAX_CHARS = 12000;
// Above either limit the section renderer gives no content at all, only the
// caller's pointer to the file: that is no project description any more, and
// picking sections from it would be felt at every start.
const PROJECT_MD_SOURCE_MAX_CHARS = 200000;
const PROJECT_MD_MAX_SECTIONS = 5000;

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

// `s` on every `(.*)$`: without it `.` stops at U+2028, the match fails and
// backtracks across the line, and a heading carrying one goes unrecognised.
const HEADING_RE = /^[\s>*+\-]*(#{1,6})[ \t]*(.*)$/s;
const SETEXT_UNDERLINE_RE = /^[ \t>]*(?:=+|-+)[ \t]*$/;
const DELIMITER_PREFIX = 'FLOWBOARD_UNTRUSTED_PROJECT_MD';

// Unicode puts combining marks into canonical order in quadratic time, so a long
// line is normalized piece by piece.
const NORMALIZE_PIECE_CHARS = 256;
const ASCII_RE = /^[\x00-\x7f]*$/;
const CONTINUES_RE = /[\p{M}\udc00-\udfff]/u;

function normalizeInPieces(text, form) {
  if (ASCII_RE.test(text)) return text;
  if (text.length <= NORMALIZE_PIECE_CHARS) return text.normalize(form);
  let out = '';
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + NORMALIZE_PIECE_CHARS, text.length);
    // Cut before a character that starts something new, where one is near.
    let cut = end;
    while (cut > end - 64 && CONTINUES_RE.test(text.charAt(cut))) cut--;
    if (cut > end - 64) end = cut;
    else if (/[\udc00-\udfff]/u.test(text.charAt(end))) end--;
    out += text.slice(start, end).normalize(form);
    start = end;
  }
  return out;
}

// Defense in depth: match on an NFKC-normalized form without invisible
// format characters (zero-width, bidi, soft hyphen), so NBSP, fullwidth "＃"
// and similar look-alikes are caught. Deterministic for identical input.
function foldForMatch(line) {
  return normalizeInPieces(String(line), 'NFKC').replace(/\p{Cf}/gu, '');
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
  } else if (folded !== normalizeInPieces(line, 'NFC') && /<!--|\[\[\s*openclaw/i.test(folded)) {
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

// Not `/\n+$/`: that rescans every run of empty lines from each of its positions.
function withoutTrailingNewlines(text) {
  let end = text.length;
  while (end > 0 && text[end - 1] === '\n') end--;
  return text.slice(0, end);
}

function contentNonce(raw) {
  return crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex').slice(0, 16);
}

// One line in, one line out: callers may address the result by line number.
function neutralizeLines(lines) {
  return lines.map((line, i) => neutralizeLine(line, lines[i + 1]));
}

// The omission notes are FlowBoard's words; the same form inside the file is not.
const NOTE_LOOKALIKE_RE = /^[\s>*+\-]*\[\s*flowboard\s*:/i;

function markNoteLookalike(line) {
  return NOTE_LOOKALIKE_RE.test(foldForMatch(line)) ? `[PROJECT.md text, not a FlowBoard note] ${line.trim()}` : line;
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

// Heading texts that mark rules: development, Git, security, release,
// deployment, approval and safety. Those sections, and their subsections, are
// left out last. A heuristic over English and German wording: a heading it does
// not recognise is simply treated like any other.
const RULE_HEADING_PATTERNS = Object.freeze([
  /\bgit\b/, /\bcommit(s|ting)?\b/, /\bbranch(es|ing)?\b/,
  /\bsecurity\b/, /\bprivacy\b/, /\bsecrets?\b/, /\bcredentials?\b/,
  /\brules?\b/, /\bguidelines?\b/, /\bconventions?\b/, /\bcontributing\b/,
  /\b(development|developer|coding|dev) (workflow|process|standards?)\b/,
  /\breleases?\b(?![- ](notes?|notizen|history|historie|log)\b)/,
  /\bdeploy(s|ed|ing|ments?)?\b/, /\bapprovals?\b/, /freigabe/, /\bsafety\b/,
  /regeln?\b/, /richtlinien?\b/, /\bsicherheit/, /\bdatenschutz/,
]);

const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/s;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/s;
// A code block opened on a list item's own line may close at any indentation.
const LISTED_FENCE_RE = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(`{3,}|~{3,})(.*)$/s;
const INDENTED_FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/s;
const UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const THEMATIC_BREAK_RE = /^ {0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
// Lines that open a list, quote or table; a following `---` is no heading.
const NOT_A_PARAGRAPH_RE = /^ {0,3}([-*+]([ \t]|$)|\d{1,9}[.)]([ \t]|$)|>|\|)/;
const SECTION_NAME_MAX_CHARS = 80;
// A longer heading of an omitted section is not repeated above its subsections.
const HEADING_REPEAT_MAX_CHARS = 300;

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
function splitSections(lines, safe, { headings, openFence }) {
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
    section.headingSize = section.heading.reduce((sum, line) => sum + line.length + 1, 0);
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
// are missing, a note naming them. Rule sections are named even when the general
// allowance for names is used up.
function assembleSections(sections, kept, { nameBudget, nameRules }) {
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
    // A missing subtree is named by its top section; rule sections inside it are
    // named as well. The suffix says that something below is not named itself.
    const inRun = new Set(run);
    const isTop = i => !inRun.has(sections[i].parent);
    const always = i => nameRules && sections[i].rule;
    const hides = new Set();
    let top = -1;
    for (const i of run) {
      if (isTop(i)) top = i;
      else if (!always(i)) hides.add(top);
    }
    const names = [];
    let unnamed = 0;
    for (const i of run) {
      if (!isTop(i) && !always(i)) continue;
      const name = `"${sections[i].label}"${hides.has(i) ? ' (with its subsections)' : ''}`;
      if (always(i)) names.push(name);
      else if (namesUsed + name.length <= nameBudget) {
        names.push(name);
        namesUsed += name.length;
      } else unnamed++;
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
      const repeat = section.headingSize <= HEADING_REPEAT_MAX_CHARS;
      if (repeat) {
        if (out.length && out[out.length - 1].trim()) out.push('');
        for (const line of section.heading) out.push(line);
        out.push('');
      }
      if (section.hasBody || !repeat) {
        omittedCount++;
        note(`omitted here: the text of "${section.label}"`);
      }
    } else {
      omittedCount++;
      run.push(i);
    }
  });
  flush();
  return { body: withoutTrailingNewlines(out.join('\n')), omittedCount };
}

// Which sections go into `room` characters; null when not even the notes fit.
function selectSections(sections, room, maxChars) {
  // Rule names are always given, unless they alone would take half the room.
  const ruleNameChars = sections.reduce((sum, section) => sum + (section.rule ? section.label.length + 4 : 0), 0);
  const naming = {
    nameBudget: Math.max(120, Math.min(3000, Math.floor(maxChars * 0.4))),
    nameRules: ruleNameChars <= room / 2,
  };
  const kept = new Array(sections.length).fill(false);
  let best = assembleSections(sections, kept, naming);
  if (best.body.length > room) return null;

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
        const next = assembleSections(sections, kept, naming);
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
  return best;
}

/**
 * PROJECT.md prepared for rendering at one or more sizes: an untrusted block of
 * limited length. A file that does not fit loses whole sections, never parts of
 * one: rule sections go last, otherwise earlier sections are preferred.
 *
 * `render({ maxChars })` limits the block including its markers,
 * `render({ maxBodyChars })` what stands between them. It returns
 * `{ block, omittedCount, sectionCount }`; `block` is null when not even the
 * omission notes fit, or when the file is too large to be processed at all
 * (`tooLarge`). `wholeLength` is the length of the block with the whole file.
 *
 * @param {string} raw  PROJECT.md content as read from disk
 */
function prepareUntrustedProjectMd(raw) {
  const source = String(raw ?? '');
  const tooLarge = { block: null, tooLarge: true, omittedCount: 1, sectionCount: 1 };
  if (source.length > PROJECT_MD_SOURCE_MAX_CHARS) return { wholeLength: Infinity, render: () => tooLarge };

  const nonce = contentNonce(source);
  // U+2028 and U+2029 count as line ends too: what stands behind one is checked
  // like any other line.
  const lines = source.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/^\uFEFF/, '').split('\n');
  const safe = neutralizeLines(lines).map(markNoteLookalike);
  const frame = body => `${openingMarker(nonce)}\n${body}\n${closingMarker(nonce)}`;
  const whole = frame(withoutTrailingNewlines(safe.join('\n')));
  let structure = null;
  let sections = null;

  function render({ maxChars, maxBodyChars }) {
    const limit = maxBodyChars === undefined ? maxChars : maxBodyChars + frame('').length;
    if (whole.length <= limit) return { block: whole, omittedCount: 0, sectionCount: 0 };
    structure ??= findHeadings(lines);
    if (structure.headings.length > PROJECT_MD_MAX_SECTIONS) return tooLarge;
    sections ??= splitSections(lines, safe, structure);
    const selected = selectSections(sections, limit - frame('').length, limit);
    return selected
      ? { block: frame(selected.body), omittedCount: selected.omittedCount, sectionCount: sections.length }
      : { block: null, omittedCount: sections.length, sectionCount: sections.length };
  }
  return { wholeLength: whole.length, render };
}

function renderUntrustedProjectMdSections(raw, limits) {
  return prepareUntrustedProjectMd(raw).render(limits);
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
  const body = withoutTrailingNewlines(neutralizeLines(text.split('\n')).join('\n'));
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
  PROJECT_MD_SOURCE_MAX_CHARS,
  contentNonce,
  foldForMatch,
  isControlHeading,
  prepareUntrustedProjectMd,
  renderUntrustedProjectMd,
  renderUntrustedProjectMdSections,
};
