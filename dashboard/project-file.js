'use strict';

/**
 * T-541: files the server reads and writes on its own in a project, such as SESSIONS.md or
 * overview.json. A link inside the project is followed as ever; one that leads out of it is
 * not, because it would show or overwrite a file that has nothing to do with the project.
 * The directory of the project, and the one of all projects, may be links themselves.
 */

const fs = require('node:fs');
const path = require('node:path');

/** Path of `relative` in the project, or an error with `status` 403 if a link leads out of it. */
function projectFile(projectDir, relative, fsModule = fs) {
  const file = path.join(projectDir, relative);
  let root;
  try { root = fsModule.realpathSync(projectDir); } catch { return file; } // no directory, no link
  let real;
  try {
    real = fsModule.realpathSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    // Not there yet, or a link to something that is not: writing would create that.
    if (fsModule.lstatSync(file, { throwIfNoEntry: false })) throw leadsOut(relative);
    try { real = path.join(fsModule.realpathSync(path.dirname(file)), path.basename(file)); } catch { return file; }
  }
  if (!real.startsWith(root + path.sep)) throw leadsOut(relative);
  return file;
}

function leadsOut(relative) {
  return Object.assign(new Error(`${relative} is a link that leads out of the project. FlowBoard neither reads nor writes there`), {
    code: 'LINK_LEAVES_PROJECT', status: 403,
  });
}

module.exports = { projectFile };
