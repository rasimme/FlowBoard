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

/**
 * Whether a file somebody linked as the spec of a task is an HTML document. By its
 * name, or by how it begins, because a name can say something else.
 */
const isHtml = (names, text) => names.some(name => /\.x?html?$/i.test(name))
  || /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)?<(?:!doctype\s+html|html[\s>])/i.test(text.slice(0, 4096));

module.exports = {
  NOT_HTML, PROTOTYPE_MAX_BYTES, PROTOTYPE_TYPE, TOO_LARGE_ADVICE,
  acceptPrototype, inMb, isHtml, isHtmlElsewhere, isPrototype, isPrototypePath, notHtml, tooLarge,
};
