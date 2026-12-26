// T-543-18: a proposal for tasks in words and numbers: its rows, which of them are
// chosen, and what became of them. Pure, without a browser. All of it comes from
// GET …/design/:topicId/plans/:planId; the texts in it are those of an agent.
import { TASK_STATUS } from './designTasks.mjs';
import { countOf } from './designTopics.mjs';

/** The rows as they are shown: new subtasks below the new main task they belong to. */
export function arrangeRows(rows) {
  const below = new Map();
  for (const row of rows) if (row.parent?.row) below.set(row.parent.row, [...(below.get(row.parent.row) || []), row]);
  return rows.filter(row => !row.parent?.row).flatMap(row => [row, ...(below.get(row.id) || [])]);
}

/**
 * The ids of the rows to confirm. A new subtask can only be created with its new main
 * task, so it goes with it, and is there again once the main task is.
 */
export function chosenRows(rows, dropped) {
  const isDropped = id => dropped.includes(id);
  return rows.filter(({ id, parent }) => !isDropped(id) && !(parent?.row && isDropped(parent.row))).map(({ id }) => id);
}

/** What the button does, such as "Create 1, update 1". */
export function confirmLabel(rows, chosen) {
  const count = action => rows.filter(row => row.action === action && chosen.includes(row.id)).length;
  const [create, update] = [count('create'), count('update')];
  if (create && update) return `Create ${create}, update ${update}`;
  if (create) return `Create ${countOf(create, 'task')}`;
  return update ? `Update ${countOf(update, 'task')}` : 'Nothing selected';
}

const listed = words => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join());

/** Where a row belongs and what happens to it, in sentences. `version` is that of the proposal. */
export function rowSentences({ action, task, parent, place, changes }, version) {
  const from = `From “${place.title}”.`;
  if (action === 'create') {
    if (!parent) return [from];
    return [parent.row ? `Subtask of “${parent.title}”, which is new too.` : `Subtask of ${parent.task} “${parent.title}”.`, from];
  }
  const texts = changes.filter(change => change !== 'version');
  const has = task.version ? `planned for version ${task.version}` : 'planned without a version';
  return [
    `${TASK_STATUS[task.status] || task.status}, ${has}${changes.includes('version') ? `, moves to version ${version}` : ''}.`,
    texts.length ? `Its ${listed(texts)} ${texts.length > 1 ? 'change' : 'changes'}.` : 'Its text stays as it is.',
    from,
  ];
}

const PART = { title: 'Title', goal: 'Goal', outside: 'Text before the first section', topic: 'The whole topic' };
const CHANGE = { added: 'Added', changed: 'Changed', removed: 'Removed' };
/** One part of the topic that is different since, from a conflict. */
export const partSentence = ({ kind, change, title, section }) => `${CHANGE[change] || 'Changed'}: ${section ? `${section} › ` : ''}${PART[kind] || title || 'Untitled'}`;

/** What a confirmed plan made: `{ created, updated }` as the API lists them. */
export function madeSentence({ created, updated }) {
  const ids = list => listed(list.map(({ id }) => id));
  const short = list => (list.length > 3 ? countOf(list.length, 'task') : ids(list));
  return [created.length && `Created ${short(created)}`, updated.length && `${created.length ? 'updated' : 'Updated'} ${short(updated)}`].filter(Boolean).join(', ');
}
