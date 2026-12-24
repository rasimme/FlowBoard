// Test-only fault injection, loaded into an isolated dashboard with
// `NODE_OPTIONS=--import`. While FLOWBOARD_TEST_FAULT_FILE names one of the
// methods below, the next call of it completes and then throws: a failure in the
// middle of an operation, after the database already changed. One shot.
import fs from 'node:fs';
import { TaskService } from 'hzl-core/services/task-service.js';

const flag = process.env.FLOWBOARD_TEST_FAULT_FILE;

for (const method of ['moveWithSubtasks', 'setParent']) {
  const original = TaskService.prototype[method];
  TaskService.prototype[method] = function faultable(...args) {
    const result = original.apply(this, args);
    let armed = null;
    try { armed = fs.readFileSync(flag, 'utf8'); } catch { /* not armed */ }
    if (armed === method) {
      fs.rmSync(flag);
      throw new Error(`injected fault after ${method}`);
    }
    return result;
  };
}
