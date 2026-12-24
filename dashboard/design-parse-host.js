'use strict';

/**
 * T-543-2: runs the topic parser in a child process, one text at a time. The
 * only process started here is our own design-parse-process.mjs, without a
 * shell; topic text reaches it as a message, never as an argument.
 */

const path = require('node:path');
const { fork } = require('node:child_process');

function createParserHost({ parseMs, parseRssMb, parseHeapMb, idleMs }) {
  const queue = [];
  let child = null;
  let ready = false;
  let current = null;
  let idle = null;
  let jobs = 0;

  function finish(error, parsed) {
    const job = current;
    current = null;
    if (!job) return;
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve(parsed);
    pump();
  }

  function stop() {
    const old = child;
    child = null;
    ready = false;
    clearTimeout(idle);
    old?.kill('SIGKILL');
  }

  function discard(error) {
    stop();
    finish(error);
  }

  function start() {
    const next = fork(path.join(__dirname, 'design-parse-process.mjs'), [String(parseRssMb)], {
      execArgv: [`--max-old-space-size=${parseHeapMb}`],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const failed = (code, signal) => {
      if (child !== next) return;
      // Its own watchdog (or the system) kills it for memory; V8 aborts at the heap limit.
      const memory = signal === 'SIGKILL' || signal === 'SIGABRT' || code === 134;
      if (!memory) console.error('[design] parser process stopped:', signal || code);
      discard(Object.assign(new Error('parser process stopped'), { code: memory ? 'PARSE_MEMORY' : 'PARSE_FAILED' }));
    };
    next.on('message', message => {
      if (child !== next) return;
      if (message.ready) { ready = true; send(); return; }
      if (!current || message.job !== current.job) return;
      if (message.failed) finish(new Error(message.failed));
      else finish(null, message.parsed);
    });
    next.on('exit', failed);
    next.on('error', error => failed(error.code || error.message, null));
    child = next;
    ready = false;
  }

  // The time budget starts when the process has the text, not while it boots.
  function send() {
    if (!current || !ready || current.timer) return;
    current.timer = setTimeout(() => discard(Object.assign(new Error('parser timed out'), { code: 'PARSE_TIMEOUT' })), parseMs);
    child.send({ job: current.job, text: current.text }, error => { if (error) discard(error); });
  }

  // An idle parser must not keep this process alive, and gives its memory back.
  function rest() {
    if (!child) return;
    child.unref();
    child.channel?.unref();
    idle = setTimeout(stop, idleMs);
    idle.unref();
  }

  function pump() {
    if (current) return;
    current = queue.shift() || null;
    if (!current) return rest();
    try {
      clearTimeout(idle);
      if (!child) start();
      child.ref();
      child.channel?.ref();
      send();
    } catch (error) {
      discard(error);
    }
  }

  return {
    parse(text) {
      return new Promise((resolve, reject) => {
        queue.push({ job: ++jobs, text, resolve, reject, timer: null });
        pump();
      });
    },
    close: stop,
  };
}

module.exports = { createParserHost };
