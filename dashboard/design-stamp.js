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
const { DESIGN_DIR, TOPIC_FILE, namesIn, statOrNull } = require('./design-files.js');

/** More entries than this are not looked at. */
const MAX_ENTRIES = 5000;

const IMAGE = /\.(?:png|jpe?g|webp|html)$/i; // and prototypes (T-543-24)

/** A file as it is now: replacing, editing or touching it gives another stamp. */
function stampOf(file) {
  const stat = statOrNull(file);
  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : 'missing';
}

// The title of a task is said only where an approval takes it along (T-576); others change
// nothing a topic shows.
const told = ([topic, { tasks = [], ...standing }]) => [topic, standing, tasks.map(({ title, ...task }) => (task.status === 'review' ? { title, ...task } : task))];

/**
 * @param {string} projectDir
 * @param {Map} standings what the tasks say, see `standings` of design-state.js
 * @param {object[]} [deviations] that wait for an answer, see design-deviations.js
 * @returns {string|null} null for a project without topics
 */
function designStamp(projectDir, standings, deviations = []) {
  const names = namesIn(projectDir, DESIGN_DIR);
  const isTopic = entry => TOPIC_FILE.test(entry.name);
  if (!names.some(isTopic)) return null;
  const parts = [];
  let looked = 0;
  // Breadth first. Links to folders are not followed.
  const walk = (area, entries, partOf) => {
    const open = [[area, entries]];
    while (open.length && looked < MAX_ENTRIES) {
      const [folder, inFolder] = open.shift();
      for (const entry of inFolder) {
        if (looked >= MAX_ENTRIES) break;
        looked += 1;
        const name = `${folder}/${entry.name}`;
        if (entry.isDirectory()) {
          try { open.push([name, fs.readdirSync(path.join(projectDir, name), { withFileTypes: true })]); } catch { /* gone again */ }
        }
        const part = partOf(name, entry, folder === area);
        if (part) parts.push(part);
      }
    }
  };
  // Topics first, so that many other files do not hide them. Other files count by
  // name: a topic says if one it refers to is missing. Outside design/ that can only
  // be Markdown.
  walk(DESIGN_DIR, [...names.filter(isTopic), ...names.filter(entry => !isTopic(entry))], (name, entry, isTop) => (
    (isTop && isTopic(entry)) || IMAGE.test(entry.name) ? `${name}\0${stampOf(path.join(projectDir, name))}` : name));
  for (const area of ['context', 'specs']) {
    walk(area, namesIn(projectDir, area), (name, entry) => (!entry.isDirectory() && /\.md$/i.test(entry.name) ? name : null));
  }
  return crypto.createHash('sha256').update(JSON.stringify([parts.sort(), [...standings].map(told), deviations])).digest('base64url').slice(0, 16);
}

module.exports = { MAX_ENTRIES, designStamp, stampOf };
