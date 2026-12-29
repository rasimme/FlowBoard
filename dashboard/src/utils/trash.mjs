/** The subtasks a board shows for a task: not the archived ones, nor those in the trash (T-572). */
export const subtasksOnBoard = (tasks, id) => tasks.filter(task => task.parentId === id && task.status !== 'archived' && !task.trashedAt);

/**
 * What the Trash panel lists, the latest first: `{ task, together }`. A subtask has a row of its
 * own unless its main task is in the trash, too. `together` are the subtasks that were deleted
 * with the task, so not before it, and that come back with it (T-572).
 */
export function trashRows(tasks) {
  const trashed = tasks.filter(task => task.trashedAt);
  const ids = new Set(trashed.map(task => task.id));
  const at = task => new Date(task.trashedAt).getTime();
  return trashed.filter(task => !ids.has(task.parentId))
    .sort((a, b) => at(b) - at(a))
    .map(task => ({ task, together: trashed.filter(sub => sub.parentId === task.id && at(sub) >= at(task)).map(sub => sub.id) }));
}
