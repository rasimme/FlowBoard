// Test-only instrumentation, loaded into an isolated dashboard with
// `NODE_OPTIONS=--import`.
//
// Faults: FLOWBOARD_TEST_FAULT_FILE names where the next failure happens, a
// failure in the middle of an operation after the database already changed.
// One shot.
//   moveWithSubtasks | setParent — the call completes, then throws
//   metadata:<n>                 — the n-th task metadata write from now fails
// With a `crash:` prefix the process is killed at that point instead, so
// nothing gets to clean up.
//
// Write order: FLOWBOARD_TEST_FS_TRACE names a file that receives one line per
// fsync and unlink of the dashboard process.
import fs from 'node:fs';
import { EventStore } from 'hzl-core/events/store.js';
import { EventType } from 'hzl-core/events/types.js';
import { TaskService } from 'hzl-core/services/task-service.js';

const flag = process.env.FLOWBOARD_TEST_FAULT_FILE;
const armed = () => {
  try { return fs.readFileSync(flag, 'utf8'); } catch { return ''; }
};
const crash = () => {
  fs.rmSync(flag);
  process.kill(process.pid, 'SIGKILL');
};

for (const method of ['moveWithSubtasks', 'setParent']) {
  const original = TaskService.prototype[method];
  TaskService.prototype[method] = function faultable(...args) {
    const result = original.apply(this, args);
    if (armed() === `crash:${method}`) crash();
    if (armed() === method) {
      fs.rmSync(flag);
      throw new Error(`injected fault after ${method}`);
    }
    return result;
  };
}

let metadataWrites = 0;
const append = EventStore.prototype.append;
EventStore.prototype.append = function faultableAppend(input) {
  if (input.type === EventType.TaskUpdated && input.data?.field === 'metadata') {
    const [, crashing, count] = /^(crash:)?metadata:(\d+)$/.exec(armed()) || [];
    const nth = Number(count);
    if (nth && ++metadataWrites === nth) {
      metadataWrites = 0;
      if (crashing) crash();
      fs.rmSync(flag);
      throw new Error('injected fault in a metadata write');
    }
  }
  return append.call(this, input);
};

const trace = process.env.FLOWBOARD_TEST_FS_TRACE;
if (trace) {
  const { openSync, fsyncSync, unlinkSync, appendFileSync } = fs;
  const opened = new Map();
  const log = line => appendFileSync(trace, `${line}\n`);
  fs.openSync = (target, ...rest) => {
    const fd = openSync(target, ...rest);
    opened.set(fd, String(target));
    return fd;
  };
  fs.fsyncSync = (fd) => {
    fsyncSync(fd);
    log(`fsync ${opened.get(fd)}`);
  };
  fs.unlinkSync = (target) => {
    log(`unlink ${target}`);
    return unlinkSync(target);
  };
}
