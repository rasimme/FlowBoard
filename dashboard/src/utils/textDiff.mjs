// T-543-13: the difference of two texts for reading: which lines are the same,
// and which words of the others changed. Pure. The server says which part of a
// topic changed and gives both texts (design-changes.mjs); this only finds the
// places in them.

// So many steps from one text to the other are looked for. Beyond that the texts
// have little in common, and one is shown in place of the other.
const MAX_STEPS = 1000;
const MAX_WORDS = 20000;
// Words are only marked if this share of them is in both texts.
const ALIKE = 0.4;

/**
 * Myers' algorithm: the longest common part of two lists, as runs
 * `[startInA, startInB, length]` in order.
 */
function commonRuns(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const [n, m] = [endA - start, endB - start];
  const runs = [];
  const add = (i, j, length) => {
    if (!length) return;
    const last = runs.at(-1);
    if (last && last[0] + last[2] === i && last[1] + last[2] === j) last[2] += length;
    else runs.push([i, j, length]);
  };
  add(0, 0, start);
  for (const [i, j, length] of n && m ? middle(a, b, start, n, m) : []) add(start + i, start + j, length);
  add(endA, endB, a.length - endA);
  return runs;
}

function middle(a, b, start, n, m) {
  const max = Math.min(n + m, MAX_STEPS);
  const far = new Int32Array(2 * max + 3); // diagonal + max + 1 -> how far in `a`
  const at = max + 1;
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(far.slice(at - d - 1, at + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && far[at + k - 1] < far[at + k + 1]) ? far[at + k + 1] : far[at + k - 1] + 1;
      while (x < n && x - k < m && a[start + x] === b[start + x - k]) x += 1;
      far[at + k] = x;
      if (x >= n && x - k >= m) return wayBack(trace, n, m);
    }
  }
  return [];
}

function wayBack(trace, n, m) {
  const runs = [];
  let [x, y] = [n, m];
  for (let d = trace.length - 1; d >= 0; d--) {
    const far = trace[d];
    const at = d + 1;
    const k = x - y;
    const before = k === -d || (k !== d && far[at + k - 1] < far[at + k + 1]) ? k + 1 : k - 1;
    const fromX = d ? far[at + before] : 0;
    const fromY = d ? fromX - before : 0;
    const same = Math.min(x - fromX, y - fromY);
    if (same > 0) runs.unshift([x - same, y - same, same]);
    [x, y] = [fromX, fromY];
  }
  return runs;
}

const isBlank = line => !line.trim();

// White space at the end of a line says nothing.
const linesOf = text => (text ? text.split(/\r?\n/).map(line => line.trimEnd()) : []);

/**
 * The parts of a text in order: `{ type: 'same', lines }` or
 * `{ type: 'changed', before, after }` with the lines that were there and those
 * that are there now. Blank lines around a change are left out of it.
 */
export function diffLines(before, after) {
  const [a, b] = [linesOf(before), linesOf(after)];
  const parts = [];
  const change = (from, to) => {
    const trimmed = (lines) => {
      const first = lines.findIndex(line => !isBlank(line));
      return first < 0 ? [] : lines.slice(first, lines.findLastIndex(line => !isBlank(line)) + 1);
    };
    const part = { type: 'changed', before: trimmed(from), after: trimmed(to) };
    if (part.before.length || part.after.length) parts.push(part);
  };
  let [i, j] = [0, 0];
  for (const [startA, startB, length] of [...commonRuns(a, b), [a.length, b.length, 0]]) {
    if (startA > i || startB > j) change(a.slice(i, startA), b.slice(j, startB));
    if (length) parts.push({ type: 'same', lines: b.slice(startB, startB + length) });
    [i, j] = [startA + length, startB + length];
  }
  return parts;
}

const wordsOf = text => text.match(/\s+|[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu) || [];

/**
 * The words that differ between two short texts: `{ before, after }`, each
 * `[{ text, changed }]`, which joined give the text again. Null if the texts have
 * too little in common for that to help, or are too long.
 */
export function diffWords(before, after) {
  const [a, b] = [wordsOf(before), wordsOf(after)];
  if (!a.length || !b.length || a.length + b.length > MAX_WORDS) return null;
  const keys = words => words.map(word => (word.trim() ? word : ' '));
  const runs = commonRuns(keys(a), keys(b));
  const solid = words => words.reduce((sum, word) => sum + (word.trim() ? word.length : 0), 0);
  const shared = runs.reduce((sum, [start, , length]) => sum + solid(a.slice(start, start + length)), 0);
  if (2 * shared < ALIKE * (solid(a) + solid(b))) return null;
  const pieces = (words, side) => {
    const same = new Array(words.length).fill(false);
    for (const run of runs) same.fill(true, run[side], run[side] + run[2]);
    const out = [];
    words.forEach((word, index) => {
      // Space between two changed words belongs to the change.
      const blank = !word.trim();
      const changed = blank ? Boolean(index && !same[index - 1] && index + 1 < words.length && !same[index + 1]) : !same[index];
      if (out.at(-1)?.changed === changed) out.at(-1).text += word;
      else out.push({ text: word, changed });
    });
    return out;
  };
  return { before: pieces(a, 0), after: pieces(b, 1) };
}

/**
 * Long runs of unchanged lines fold up: `{ type: 'fold', lines }` between the
 * `around` lines that stay in sight beside a change.
 */
export function foldSame(parts, around = 2) {
  return parts.flatMap((part, index) => {
    if (part.type !== 'same') return [part];
    const head = index ? around : 0;
    const tail = index < parts.length - 1 ? around : 0;
    if (part.lines.length <= head + tail + 1) return [part];
    const cut = part.lines.length - tail;
    return [
      { type: 'same', lines: part.lines.slice(0, head) },
      { type: 'fold', lines: part.lines.slice(head, cut) },
      { type: 'same', lines: part.lines.slice(cut) },
    ].filter(({ lines }) => lines.length);
  });
}
