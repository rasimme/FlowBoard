'use strict';

/**
 * Untrusted text between two markers it cannot imitate. Used wherever such text
 * stands beside instructions for an agent: the handoff package, design topics
 * and the prompts of agent-call.js.
 */

const { contentNonce, foldForMatch } = require('./project-knowledge.cjs');

// Imitations of the block markers, also with look-alike or invisible characters.
function defuseMarker(line) {
  const folded = foldForMatch(line);
  if (!/(?:parent[\s_-]*task|design[\s_-]*topic|data[\s_-]*block)/i.test(folded) || !/<<<|>>>/.test(folded)) return line;
  return folded.replace(/<<</g, '< < <').replace(/>>>/g, '> > >');
}

/**
 * Delimit texts in a markdown package. Both markers carry a hash of the enclosed
 * text, which that text cannot contain, so it cannot close the block itself
 * (same scheme as project-knowledge.cjs).
 */
function delimitBlock(name, id, lines) {
  const body = lines.join('\n');
  const marker = `${name} ${id} nonce=${contentNonce(body)}`;
  return [`<<<${marker}>>>`, ...body.split('\n').map(defuseMarker), `<<<END_${marker}>>>`];
}

module.exports = { defuseMarker, delimitBlock };
