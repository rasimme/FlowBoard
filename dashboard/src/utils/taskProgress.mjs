// How far a task is, in percent, or null if nobody has said (T-580). The one rule for the
// task panel and for the agents above the board, so that both say the same.
//
// `task.progress` counts the parts of a main task ({ done, inProgress, total }).
// `task.checkpointProgress` is the number of the last checkpoint that has one.
export function taskProgress(task) {
  if (!task) return null;
  if (task.status === 'review' || task.status === 'done') return 100;
  const { done, total } = task.progress || {};
  if (total > 0) return percent((done / total) * 100);
  return percent(task.checkpointProgress);
}

function percent(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
}
