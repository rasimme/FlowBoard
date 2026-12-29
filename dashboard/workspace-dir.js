'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/** The workspace of FlowBoard: the one place that knows its default (T-567). */
function workspaceDir() {
  return process.env.OPENCLAW_WORKSPACE || path.join(os.homedir(), '.openclaw', 'workspace');
}

const realPath = dir => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };

/**
 * Where earlier versions kept the spec links and the policy ledger if
 * OPENCLAW_WORKSPACE was not set: `projects/` in the program folder. Null if
 * the variable is set, or if that is where they belong.
 */
function formerProjectsDir() {
  if (process.env.OPENCLAW_WORKSPACE) return null;
  const former = path.resolve(__dirname, '..', 'projects');
  return realPath(former) === realPath(path.join(workspaceDir(), 'projects')) ? null : former;
}

module.exports = { formerProjectsDir, workspaceDir };
