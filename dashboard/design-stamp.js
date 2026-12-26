'use strict';

/**
 * T-543-11: a short text that changes when the design topics of a project look
 * different. The dashboard gets it with its snapshot and reads topics again
 * when it is another one, so a change shows up also if somebody edits a file
 * outside FlowBoard.
 *
 * It is made from what the disk says about the files, without reading one, and
 * from what the tasks say about the topics. Reading a topic changes neither, so
 * a view that reads because of a change never causes the next one.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { contextNames, statOrNull } = require('./design-files.js');

/** More entries below context/ than this are not looked at. */
const MAX_ENTRIES = 5000;

const TOPIC = /^D-[0-9]+-.+\.md$/;
const IMAGE = /\.(?:png|jpe?g|webp)$/i;

/** A file as it is now: replacing, editing or touching it gives another stamp. */
function stampOf(file) {
  const stat = statOrNull(file);
  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : 'missing';
}

/**
 * @param {string} projectDir
 * @param {Map} standings what the tasks say, see `standings` of design-feedback.js
 * @param {object[]} [deviations] that wait for an answer, see design-deviations.js
 * @returns {string|null} null for a project without topics
 */
function designStamp(projectDir, standings, deviations = []) {
  const names = contextNames(projectDir);
  const isTopic = entry => TOPIC.test(entry.name);
  if (!names.some(isTopic)) return null;
  const parts = [];
  // Topics first and breadth first, so that many other files do not hide them.
  // Links to folders are not followed. Other files count by name: a topic says if one it
  // refers to is missing.
  const open = [['', [...names.filter(isTopic), ...names.filter(entry => !isTopic(entry))]]];
  while (open.length && parts.length < MAX_ENTRIES) {
    const [folder, entries] = open.shift();
    for (const entry of entries) {
      if (parts.length >= MAX_ENTRIES) break;
      const name = folder + entry.name;
      if (entry.isDirectory()) {
        try { open.push([`${name}/`, fs.readdirSync(path.join(projectDir, 'context', name), { withFileTypes: true })]); } catch { /* gone again */ }
      }
      const looks = (!folder && isTopic(entry)) || IMAGE.test(entry.name);
      parts.push(looks ? `${name}\0${stampOf(path.join(projectDir, 'context', name))}` : name);
    }
  }
  return crypto.createHash('sha256').update(JSON.stringify([parts.sort(), [...standings], deviations])).digest('base64url').slice(0, 16);
}

module.exports = { MAX_ENTRIES, designStamp, stampOf };
