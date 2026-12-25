'use strict';

/**
 * T-543-12: runs one OpenClaw CLI command for agent-call.js and makes sure that
 * nothing of it is left behind.
 *
 * It is a process of its own because the server may be killed at any time. The
 * command runs in a process group of its own; the whole group ends when the time
 * is up, the caller aborts, or the connection to the server is gone. Text for
 * the model comes in as a message and is passed on through stdin or, for older
 * hosts, as one argument. No shell is involved.
 */

const { spawn } = require('node:child_process');

const WINDOWS = process.platform === 'win32';
const KILL_AFTER_MS = 2000;
const STDERR_CHARS = 16 * 1024;

let child = null;
let ended = null;       // why it was stopped; null when the command ended by itself
let reported = false;
let clock = null;
let stdout = [];
let stdoutBytes = 0;
let stderr = '';

function killTree(signal) {
  if (!child?.pid) return;
  if (WINDOWS) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    return;
  }
  try { process.kill(-child.pid, signal); } catch { /* the group is gone */ }
}

function report(result) {
  if (reported) return;
  reported = true;
  clearTimeout(clock);
  if (!process.connected) process.exit(0);
  // The server disconnects once it has the message, and that ends this process.
  process.send(result, error => { if (error) process.exit(0); });
}

function stop(reason) {
  if (ended || reported) return;
  ended = reason;
  clearTimeout(clock);
  if (!child) return report({ ended });
  killTree('SIGTERM');
  clock = setTimeout(() => {
    killTree('SIGKILL');
    // Something that left the group may still hold the pipes open.
    child.stdout.destroy();
    child.stderr.destroy();
  }, KILL_AFTER_MS);
}

function run({ cli, args, input, timeoutMs, maxOutputBytes }) {
  if (reported) return; // told to end before there was anything to run
  try {
    child = spawn(cli, args, { detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    return report({ ended: 'not-started', error: error.code || error.message });
  }
  child.on('error', error => {
    if (!child.pid) report({ ended: 'not-started', error: error.code || error.message });
  });
  child.stdin.on('error', () => {}); // the command may end without reading it
  child.stdin.end(input || '');
  child.stdout.on('data', chunk => {
    stdoutBytes += chunk.length;
    if (stdoutBytes > maxOutputBytes) return stop('output-limit');
    stdout.push(chunk);
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => { stderr = (stderr + text).slice(-STDERR_CHARS); });
  // What the command started and did not wait for ends with it.
  child.on('exit', () => { if (!WINDOWS) killTree('SIGKILL'); });
  child.on('close', code => report({ ended: ended || 'exit', code, stdout: Buffer.concat(stdout).toString('utf8'), stderr }));
  clock = setTimeout(() => stop('timeout'), timeoutMs);
}

process.on('message', message => (message.abort ? stop('aborted') : run(message)));
process.on('disconnect', () => (reported ? process.exit(0) : stop('aborted')));
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stop('aborted'));
