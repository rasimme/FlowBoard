// T-515-6, T-577: which tasks the native session panel shows.
import assert from 'node:assert/strict';
import { mergeTaskFeed, pickSessionTasks } from '../openclaw/native-ui/session-tasks.js';

// T-577: FlowBoard picks the tasks (test-task-sessions.js); the panel lists this conversation's first.
const view = { tasks: [{ id: 'T-3' }, { id: 'T-1' }], unassigned: [{ id: 'T-2' }] };
assert.deepEqual(pickSessionTasks(view).map((t) => t.id), ['T-3', 'T-1', 'T-2']);
assert.deepEqual(pickSessionTasks({ tasks: [], unassigned: [{ id: 'T-2' }] }).map((t) => t.id), ['T-2']);
assert.deepEqual(pickSessionTasks(undefined), []);

const feed = mergeTaskFeed(
  [{ author: 'human', message: 'c1', timestamp: '2026-01-02' }, { message: '' }],
  [{ agent: 'a', message: 'k1', timestamp: '2026-01-03' }],
);
assert.deepEqual(feed.map((r) => [r.kind, r.author, r.text]), [['checkpoint', 'a', 'k1'], ['comment', 'human', 'c1']]);
assert.equal(mergeTaskFeed(Array.from({ length: 20 }, (_, i) => ({ message: `m${i}`, timestamp: String(i).padStart(2, '0') })), [], 5).length, 5);
console.log('✅ native session tasks: all checks passed');
