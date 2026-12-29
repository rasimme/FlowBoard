/**
 * The writes to tasks this page has sent, in their order (T-562). An answer has the whole
 * task as it was when the server wrote it. Once another write to that task was sent it is
 * outdated, and only what was changed by its own write counts, unless that was changed
 * again too. It would take the newer change away otherwise.
 */
let writes = []; // { key, fields, open }, the oldest first; without those nobody can overtake any more
const lastAnswer = new Map(); // key -> when the last write was confirmed
const parentFrom = new Map(); // key of a parent -> number of the latest sent write that changed it (T-561)
let ended = 0;
let sent = 0;

/** Another number once a write has ended. What is shown can be older than the server since then. */
export const endedWrites = () => ended;

const keyOf = (project, id) => `${project}/${id}`;

/** Whether a write to this task has no answer yet. */
export const isWriting = (project, id) => writes.some(write => write.open && write.key === keyOf(project, id));

// What the server changes on a parent because of a subtask.
const OF_PARENT = ['status', 'completed', 'enteredStatusAt', 'progress'];

/** What of `task` is still so, or null for all of it. */
function current(task, key, own, fields) {
  const at = writes.indexOf(own);
  const of = list => new Set(list.filter(write => write.key === key).flatMap(write => write.fields));
  const later = of(writes.slice(at + 1));
  const waiting = of(writes.slice(0, at).filter(write => write.open)); // what is shown of them is newer than this
  if (!later.size && !waiting.size) return null;
  const counts = field => field === 'id' || (fields.includes(field) ? !later.has(field) : !later.size && !waiting.has(field));
  return Object.fromEntries(Object.entries(task).filter(([field]) => counts(field)));
}

/**
 * `fields` are those this write changes. When its answer is there, `answered(answer)` returns
 * what counts of it, for `applyTaskResponse`; `failed()` if there is none.
 */
export function startWrite(project, id, fields) {
  const own = { key: keyOf(project, id), fields, open: true, number: ++sent };
  writes.push(own);
  const settle = () => {
    own.open = false;
    ended += 1;
    const first = writes.findIndex(write => write.open);
    writes = first < 0 ? [] : writes.slice(first);
  };
  return {
    answered(answer) {
      lastAnswer.set(own.key, Date.now());
      const { task, parentUpdated: parent, ...rest } = answer || {};
      const counts = { ...rest };
      if (task) {
        const part = current(task, own.key, own, fields);
        Object.assign(counts, part ? { task: part, partly: true } : { task });
      }
      const overtaken = writes.slice(writes.indexOf(own) + 1).some(write => write.key === own.key && write.fields.includes('status'));
      if (parent) {
        // T-561: a write sent later that changed the parent too knows it better, also one of another subtask.
        const of = keyOf(project, parent.id);
        const older = parentFrom.get(of) > own.number;
        if (!older) parentFrom.set(of, own.number);
        if (!older && !overtaken) counts.parentUpdated = current(parent, of, own, OF_PARENT) || parent;
      }
      settle();
      return counts;
    },
    failed() {
      writes = writes.filter(write => write !== own);
      settle();
    },
  };
}

/**
 * Tasks that were read from `startedAt` on. Where a write was confirmed since, the read can
 * be older than that, and what is known here counts.
 */
export function withoutOlder(tasks, project, startedAt, known) {
  if (!Array.isArray(tasks) || typeof startedAt !== 'number') return tasks;
  let changed = false;
  const next = tasks.map((task) => {
    if (!task?.id || (lastAnswer.get(keyOf(project, task.id)) || 0) <= startedAt) return task;
    const newer = known.find(entry => entry?.id === task.id);
    if (!newer || newer === task) return task;
    changed = true;
    return newer;
  });
  return changed ? next : tasks;
}
