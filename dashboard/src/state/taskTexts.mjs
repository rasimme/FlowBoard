/**
 * A title or description somebody changed in the panel of a task and has not saved (T-562).
 * It is a draft like the comment, see drafts.mjs, and stays with its task until it is saved
 * or given up: `{ text, base }` with `base`, the text it was made from. An unchanged text is
 * none.
 */
import { draftOf, draftsOf, keepDraft } from './drafts.mjs';

const FIELDS = ['title', 'description'];

export const taskText = (field, project, id) => draftOf(`task-${field}`, `${project}/${id}`);

export function keepTaskText(field, project, id, edit) {
  keepDraft(`task-${field}`, `${project}/${id}`, edit && edit.text !== edit.base ? { text: edit.text, base: edit.base } : null);
}

/**
 * A save has ended, `edit` is what is being typed by now. If that was made from a text that
 * counted only until then, it is made from the other one.
 */
export const madeFrom = (edit, before, now) => (edit?.base === before ? { ...edit, base: now } : edit);

// The drafts end with the tab, and nobody knows whether it is closed or loaded anew.
globalThis.window?.addEventListener?.('beforeunload', (event) => {
  if (FIELDS.some(field => draftsOf(`task-${field}`).length)) event.preventDefault();
});
