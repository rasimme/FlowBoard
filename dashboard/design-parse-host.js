'use strict';

/**
 * T-543-2: runs the topic parser in a child process, one text at a time. The
 * only process started here is our own design-parse-process.mjs, without a
 * shell; topic text reaches it as a message, never as an argument.
 *
 * The process is reused and keeps memory from earlier texts, and it can die
 * while idle. A text that fails in a used process is therefore tried once more
 * in a fresh one, so that it never fails because of what was read before. A
 * timeout is the exception: it is not tried again.
 */

const path = require('node:path');
const { fork } = require('node:child_process');

const PARSER = path.join(__dirname, 'design-parse-process.mjs');

const failure = code => Object.assign(new Error(code), { code });

/**
 * `parse` rejects with a `code`: PARSE_TIMEOUT, PARSE_MEMORY, PARSE_FAILED, or
 * PARSE_START when the process never got to the text, or PARSE_UNWANTED if
 * nobody waited for it any more when its turn came. `script` is for tests.
 */
function createParserHost({ startMs, parseMs, parseRssMb, parseHeapMb, idleMs, script = PARSER }) {
  const queue = [];
  let child = null;
  let ready = false;
  let used = false;     // the process has read a text before this one
  let current = null;
  let clock = null;     // limits the start, then the work on the current text
  let idle = null;

  function stop() {
    const old = child;
    child = null;
    ready = false;
    used = false;
    clearTimeout(clock);
    clearTimeout(idle);
    old?.kill('SIGKILL');
  }

  function finish(error, parsed) {
    const job = current;
    current = null;
    clearTimeout(clock);
    if (error) job.reject(error);
    else job.resolve(parsed);
    pump();
  }

  // The process is gone or no longer to be trusted.
  function fail(code) {
    const job = current;
    const again = used && !job?.retried && code !== 'PARSE_TIMEOUT' && code !== 'PARSE_START';
    stop();
    if (!job) return;
    if (again) {
      job.retried = true;
      job.sent = false;
      run();
      return;
    }
    // Every waiting text would wait just as long for a process that does not start.
    if (code === 'PARSE_START') for (const waiting of queue.splice(0)) waiting.reject(failure(code));
    finish(failure(code));
  }

  function start() {
    const next = fork(script, [String(parseRssMb)], {
      execArgv: [`--max-old-space-size=${parseHeapMb}`],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const gone = (code, signal) => {
      if (child !== next) return;
      // Its own watchdog (or the system) kills it for memory; V8 aborts at the heap limit.
      const memory = signal === 'SIGKILL' || signal === 'SIGABRT' || code === 134;
      if (!ready || !memory) console.error('[design] parser process stopped:', signal || code);
      fail(!ready ? 'PARSE_START' : memory ? 'PARSE_MEMORY' : 'PARSE_FAILED');
    };
    next.on('message', message => {
      if (child !== next) return;
      if (message.ready) {
        ready = true;
        clearTimeout(clock);
        send();
      } else if (current && message.job === current.id) {
        if (message.failed) return fail('PARSE_FAILED');
        used = true;
        finish(null, message.parsed);
      }
    });
    next.on('exit', gone);
    next.on('error', error => gone(error.code || error.message, null));
    child = next;
    clock = setTimeout(() => {
      console.error(`[design] parser process did not start within ${startMs} ms`);
      fail('PARSE_START');
    }, startMs);
  }

  // The time budget of a text starts when the process has it, not while it boots.
  function send() {
    const job = current;
    if (!job || !ready || job.sent) return;
    job.sent = true;
    clock = setTimeout(() => fail('PARSE_TIMEOUT'), parseMs);
    const to = child;
    to.send({ job: job.id, text: job.text }, error => {
      if (error && child === to && current === job) fail('PARSE_FAILED');
    });
  }

  // An idle parser must not keep this process alive, and gives its memory back.
  function rest() {
    if (!child) return;
    child.unref();
    child.channel?.unref();
    clearTimeout(idle); // it may be resting already; run() ends only the last one
    idle = setTimeout(stop, idleMs);
    idle.unref();
  }

  function run() {
    try {
      clearTimeout(idle);
      if (!child) start();
      child.ref();
      child.channel?.ref();
      send();
    } catch (error) {
      console.error('[design] parser process could not be used:', error.code || error.message);
      fail(ready ? 'PARSE_FAILED' : 'PARSE_START');
    }
  }

  function pump() {
    if (current) return;
    current = queue.shift() || null;
    while (current && !current.wanted()) {
      current.reject(failure('PARSE_UNWANTED'));
      current = queue.shift() || null;
    }
    if (current) run();
    else rest();
  }

  let jobs = 0;
  return {
    parse(text, wanted = () => true) {
      return new Promise((resolve, reject) => {
        queue.push({ id: ++jobs, text, wanted, resolve, reject, sent: false, retried: false });
        pump();
      });
    },
    /** Whoever still waits is answered; stop() alone would leave them waiting. */
    close() {
      const open = [current, ...queue.splice(0)].filter(Boolean);
      current = null;
      stop();
      for (const job of open) job.reject(failure('PARSE_FAILED'));
    },
  };
}

module.exports = { createParserHost };
