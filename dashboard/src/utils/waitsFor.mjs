// T-543-29: which tasks a waiting one waits for. What it waits for is a text somebody
// wrote, so only what is a task number is taken for one, and nothing else gets lost.
import { countOf } from './designTopics.mjs';

const NUMBER = /^(?:([\w.-]+)[/:#])?(T-\d+(?:-\d+)?(?:\.dup_\w+)?)$/;
const LONGEST = 200; // of a word that can name a task; the marks at the end of a longer one take time
const JOINS = new Set(['and', 'und', 'task', 'tasks']);

/**
 * The tasks a text names: `{ named: [{ id, project }], only }`, each once. `project` is null
 * for the one the text belongs to. `only` says that there is nothing but tasks in it. If the
 * text speaks of another project, nobody can tell whose the numbers are: then none is named.
 * Projects are known by their names, however somebody writes them (T-543-26).
 */
export function tasksNamedIn(text, { project = null, projects = [] } = {}) {
  const isThis = name => name.toLowerCase() === project?.toLowerCase();
  const others = new Map(projects.filter(name => !isThis(name)).map(name => [name.toLowerCase(), name]));
  const otherOf = word => others.get(word.toLowerCase());
  const named = new Map();
  const rest = [];
  for (const word of String(text || '').split(/[\s,;&+()]+/)) {
    if (word.length > LONGEST) { rest.push(word); continue; }
    const bare = word.replace(/^["'“”„‘’]+|["'“”„‘’.:!?]+$/g, '');
    if (!bare || JOINS.has(bare.toLowerCase())) continue;
    const [, prefix, id] = NUMBER.exec(bare) || [];
    if (id && (!prefix || isThis(prefix) || otherOf(prefix))) {
      const where = (prefix && otherOf(prefix)) || null;
      named.set(`${where || ''}/${id}`, { id, project: where });
    } else rest.push(bare);
  }
  if (rest.some(otherOf)) return { named: [], only: false };
  return { named: [...named.values()], only: named.size > 0 && !rest.length };
}

/**
 * What a waiting task waits for, or null if its text names no task: `{ label, rows }`. A row
 * is `{ id, project, task }`, without `task` where this project has none with that number.
 */
export function waitsFor(text, tasks, where) {
  const { named, only } = tasksNamedIn(text, where);
  if (!named.length) return null;
  const rows = named.map(({ id, project }) => ({ id, project, task: (!project && tasks.find(task => task.id === id)) || null }));
  if (!only) return { label: `Waits for: ${text}`, rows };
  const done = rows.filter(({ task }) => task?.status === 'done' && !task.trashedAt).length;
  const finished = done === rows.length ? `, ${done > 1 ? 'all ' : ''}done` : `, ${done} done`;
  return { label: `Waits for ${countOf(rows.length, 'task')}${done ? finished : ''}`, rows };
}
