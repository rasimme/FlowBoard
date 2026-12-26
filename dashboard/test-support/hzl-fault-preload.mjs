// Test-only instrumentation, loaded into an isolated dashboard with
// `NODE_OPTIONS=--import`.
//
// Faults: FLOWBOARD_TEST_FAULT_FILE names where the next failure happens, a
// failure in the middle of an operation after the database already changed.
// One shot.
//   moveWithSubtasks | setParent | createTask — the call completes, then throws
//   commit:<n>                   — the n-th COMMIT from now does not happen
//   metadata:<n>                 — the n-th task metadata write from now fails
//   question                     — the next question to the user is not saved
//   answer                       — the next answer to a question is not saved
//   write:<needle>               — the next file write whose text contains
//                                  <needle> happens, then throws, so the file
//                                  is already there when the failure hits
// With a `crash:` prefix the process is killed at that point instead, so
// nothing gets to clean up.
//
// Write order: FLOWBOARD_TEST_FS_TRACE names a file that receives one line per
// fsync and unlink of the dashboard process.
//
// Queries: FLOWBOARD_TEST_SCAN_TRACE names a file that receives one line per
// query that reads through the tasks table instead of looking tasks up.
import fs from 'node:fs';
import Database from 'libsql';
import { EventStore } from 'hzl-core/events/store.js';
import { EventType } from 'hzl-core/events/types.js';
import { TaskService } from 'hzl-core/services/task-service.js';

const scanTrace = process.env.FLOWBOARD_TEST_SCAN_TRACE;
if (scanTrace) {
  const prepare = Database.prototype.prepare;
  Database.prototype.prepare = function tracedPrepare(sql) {
    const statement = prepare.call(this, sql);
    if (/^\s*SELECT\b[\s\S]*\btasks_current\b/i.test(sql) && !/\b(task_id|parent_id)\s*(=|IN\b)/i.test(sql)) {
      for (const name of ['all', 'get', 'iterate']) {
        const run = statement[name];
        statement[name] = function traced(...args) {
          fs.appendFileSync(scanTrace, `${sql.replace(/\s+/g, ' ')}\n`);
          return run.apply(this, args);
        };
      }
    }
    return statement;
  };
}

const flag = process.env.FLOWBOARD_TEST_FAULT_FILE;
const armed = () => {
  try { return fs.readFileSync(flag, 'utf8'); } catch { return ''; }
};
const crash = () => {
  fs.rmSync(flag);
  process.kill(process.pid, 'SIGKILL');
};

for (const method of ['moveWithSubtasks', 'setParent', 'createTask']) {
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

if (flag) {
  let commits = 0;
  const { exec } = Database.prototype;
  Database.prototype.exec = function faultableExec(sql) {
    const [, crashing, count] = (sql === 'COMMIT' && /^(crash:)?commit:(\d+)$/.exec(armed())) || [];
    if (count && ++commits === Number(count)) {
      commits = 0;
      if (crashing) crash();
      fs.rmSync(flag);
      throw Object.assign(new Error('injected fault in a commit'), { code: 'SQLITE_IOERR' });
    }
    return exec.call(this, sql);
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
  for (const kind of ['question', 'answer']) {
    if (input.data?.kind !== kind || ![kind, `crash:${kind}`].includes(armed())) continue;
    if (armed().startsWith('crash:')) crash();
    fs.rmSync(flag);
    throw new Error(`injected fault in ${kind === 'answer' ? 'an answer' : 'a question'}`);
  }
  return append.call(this, input);
};

if (flag) {
  const { writeFileSync } = fs;
  fs.writeFileSync = (target, data, ...rest) => {
    writeFileSync(target, data, ...rest);
    const needle = /^write:(.+)$/.exec(armed())?.[1];
    if (needle && typeof data === 'string' && data.includes(needle)) {
      fs.rmSync(flag);
      throw Object.assign(new Error('injected fault in a file write'), { code: 'ENOSPC' });
    }
  };
}

const trace = process.env.FLOWBOARD_TEST_FS_TRACE;

// While FLOWBOARD_TEST_PURGE_FAULT names an existing file, removing task
// records fails, as it does on a full disk.
const purgeFault = process.env.FLOWBOARD_TEST_PURGE_FAULT;
if (purgeFault) {
  const remove = TaskService.prototype.deleteTasksFromEvents;
  TaskService.prototype.deleteTasksFromEvents = function faultableRemove(...args) {
    if (fs.existsSync(purgeFault)) throw Object.assign(new Error('injected fault: disk full'), { code: 'SQLITE_FULL' });
    return remove.apply(this, args);
  };
}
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

// Fault `intrude:<needle>|<path>`: right after a write whose text contains
// <needle>, another writer changes <path>.
if (flag) {
  const { writeFileSync } = fs;
  fs.writeFileSync = (target, data, ...rest) => {
    writeFileSync(target, data, ...rest);
    const other = /^intrude:([^|]+)\|(.+)$/.exec(armed());
    if (other && typeof data === 'string' && data.includes(other[1])) {
      fs.rmSync(flag);
      writeFileSync(other[2], 'edited meanwhile');
    }
  };
}

// Fault `draft-name`, while armed: a spec draft cannot be given its name, with
// the message Node has for it, absolute paths included.
if (flag) {
  for (const name of ['linkSync', 'renameSync']) {
    const original = fs[name];
    fs[name] = (from, to) => {
      if (armed() === 'draft-name' && String(from).includes('._draft.')) {
        const syscall = name.slice(0, -4);
        throw Object.assign(new Error(`EIO: i/o error, ${syscall} '${from}' -> '${to}'`), { code: 'EIO', syscall, path: from, dest: to });
      }
      return original(from, to);
    };
  }
}

// FLOWBOARD_TEST_MTIME_STEP_MS: file times as a coarse volume reports them,
// modification and change time rounded down to that step.
const step = Number(process.env.FLOWBOARD_TEST_MTIME_STEP_MS);
if (step) {
  for (const name of ['statSync', 'lstatSync', 'fstatSync']) {
    const original = fs[name];
    fs[name] = (...args) => {
      const stat = original(...args);
      if (stat) {
        stat.mtimeMs = Math.floor(stat.mtimeMs / step) * step;
        stat.ctimeMs = Math.floor(stat.ctimeMs / step) * step;
        Object.defineProperty(stat, 'mtime', { value: new Date(stat.mtimeMs) });
      }
      return stat;
    };
  }
}
