/**
 * A title or description somebody changed in the panel of a task and has not saved (T-562).
 * It stays with its task until it is saved or given up, see keptTexts.mjs: `{ text, base }`
 * with `base`, the text it was made from. An unchanged text is none.
 */
import { keptTexts } from './keptTexts.mjs';

const texts = keptTexts('flowboard:task-text:', kept => typeof kept?.text === 'string' && typeof kept.base === 'string');
const idOf = (field, project, id) => `${field} ${project}/${id}`;

export const taskText = (field, project, id) => texts.get(idOf(field, project, id));

export function keepTaskText(field, project, id, edit) {
  texts.keep(idOf(field, project, id), edit && edit.text !== edit.base ? { text: edit.text, base: edit.base } : null);
}

/**
 * A save has ended, `edit` is what is being typed by now. If that was made from a text that
 * counted only until then, it is made from the other one.
 */
export const madeFrom = (edit, before, now) => (edit?.base === before ? { ...edit, base: now } : edit);

/** T-564: the ids of this project that have a text. */
export const tasksWithTexts = project => [...new Set(texts.ids().map(id => id.slice(id.indexOf(' ') + 1))
  .filter(of => of.startsWith(`${project}/`)).map(of => of.slice(project.length + 1)))];

/**
 * T-564: a task has another id now, `from` and `to` are `{ project, id }`. Its texts go with
 * it. One that is there already for the new id stays, and so does the other one.
 */
export function moveTaskTexts(from, to) {
  for (const field of ['title', 'description']) {
    const old = idOf(field, from.project, from.id);
    const kept = texts.get(old);
    if (!kept || texts.get(idOf(field, to.project, to.id))) continue;
    texts.keep(idOf(field, to.project, to.id), kept);
    texts.keep(old, null);
  }
}
