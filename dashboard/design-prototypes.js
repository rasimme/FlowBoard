'use strict';

/**
 * T-543-24 (ADR-0052): what an HTML prototype of a design topic is. One HTML file
 * with everything in it, in `design/assets/D-<number>/`, that a topic refers to like
 * an image. Nothing here runs it: the browser does that in prototype-frame.mjs.
 *
 * It is content nobody has to trust, and it is large. So it has an address of its own
 * and is never part of what an agent gets with a task; see also `isHtml` below.
 */

const { refusal } = require('./design-files.js');

/** The largest prototype FlowBoard stores, delivers and takes along in a bundle. The only place for this number. */
const PROTOTYPE_MAX_BYTES = 5 * 1024 * 1024;
const PROTOTYPE_TYPE = 'text/html';

// Rounded up, so that nothing over the limit looks like it.
const inMb = bytes => `${Math.ceil(bytes / 1024 / 1024 * 10) / 10} MB`;
const TOO_LARGE_ADVICE = `Prototypes can have up to ${inMb(PROTOTYPE_MAX_BYTES)}. Link the original instead and add images of its most important screens`;
const NOT_HTML = 'is no HTML file in UTF-8';

/** Is a path relative to design/ the place of a prototype? */
const isPrototypePath = relative => /^assets\/D-[0-9]{3,}\/[^/\\]+\.html$/i.test(relative);
/** HTML that lies in another place or has another ending, so that it is not shown. */
const isHtmlElsewhere = relative => /\.html?$/i.test(relative) && !isPrototypePath(relative);

const tooLarge = () => refusal(413, 'PROTOTYPE_TOO_LARGE', `The prototype is too large. ${TOO_LARGE_ADVICE}`);
const notHtml = () => refusal(415, 'PROTOTYPE_NOT_HTML', `The content ${NOT_HTML}`);

/** Whether `bytes` can be shown: text in UTF-8 with at least one tag. */
function isPrototype(bytes) {
  if (bytes.includes(0)) return false;
  try {
    return /<[a-z!]/i.test(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return false;
  }
}

/** What every prototype from outside has to pass, uploaded or in a project bundle. */
function acceptPrototype(bytes) {
  if (bytes.length > PROTOTYPE_MAX_BYTES) throw tooLarge();
  if (!isPrototype(bytes)) throw notHtml();
  return { bytes, mime: PROTOTYPE_TYPE };
}

/** Where the first tag of a document can stand: after white space, a mark of the encoding, `<?xml …>` and comments. */
function firstTagAt(text) {
  const before = /[\s\uFFFD]+|<\?[^>]*>|<!--/y;
  const commentEnd = /--!?>/g;
  for (let at = 0; ; at = before.lastIndex) {
    before.lastIndex = at;
    const [found] = before.exec(text) || [];
    if (!found) return at;
    if (found !== '<!--') continue;
    commentEnd.lastIndex = before.lastIndex - 2; // `<!-->` is a whole comment
    if (!commentEnd.test(text)) return text.length;
    before.lastIndex = commentEnd.lastIndex;
  }
}

/**
 * Whether a file somebody linked as the spec of a task is an HTML document. By its
 * name, or by how it begins, because a name can say something else. Markdown may begin with
 * HTML too, such as a comment or `<details>`, or with a sentence about a tag. `text` was
 * read as UTF-8, so UTF-16 has a zero in every other place. Every step looks at each
 * character once, because the file can have 15 MB.
 *
 * What a sentence is stays a guess: words or a punctuation mark right after the tag, and no end
 * tag anywhere. In doubt it is HTML, and the agent gets its name instead of its text. That also
 * happens to a sentence with an end tag later on, such as in a code block, to one that goes on
 * in the next line, and to a text that begins with an indented example. The other way round, a
 * document that begins with a tag and words and has no end tag at all counts as a sentence.
 */
function isHtml(names, text) {
  if (names.some(name => /\.(?:[xs]?html?|mht(?:ml)?)(?:\.txt)?$/i.test(name))) return true;
  const plain = text.includes('\0') ? text.replaceAll('\0', '') : text;
  const at = firstTagAt(plain);
  const beginsWith = pattern => { pattern.lastIndex = at; return pattern.test(plain); };
  if (!beginsWith(/<(?:!doctype\s+html[\s>]|(?:html|head|body|style|script)[\s>/]|meta[\s/])/iy)) return false;
  const isSentence = beginsWith(/<[^>]*>(?:[ \t]+\p{L}|[,;:.!?](?:\s|$))/uy) && !plain.includes('</');
  return !isSentence;
}

module.exports = {
  NOT_HTML, PROTOTYPE_MAX_BYTES, PROTOTYPE_TYPE, TOO_LARGE_ADVICE,
  acceptPrototype, inMb, isHtml, isHtmlElsewhere, isPrototype, isPrototypePath, notHtml, tooLarge,
};
