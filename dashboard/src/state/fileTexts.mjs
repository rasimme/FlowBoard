/**
 * What somebody typed in the editor of the Files page and has not saved (T-553), for each
 * file of each project by itself, see keptTexts.mjs.
 *
 * A text is `{ text, base, … }` with `base`, the file it was made from, see FilePreview.
 */
import { keptTexts } from './keptTexts.mjs';

const texts = keptTexts('flowboard:file-text:', kept => typeof kept?.text === 'string' && Boolean(kept.base));
const listeners = new Set();
let version = 0;

const idOf = (project, path) => `${project}/${path}`;

/** The text of this file that is not saved, or null. */
export const fileText = (project, path) => (project && path ? texts.get(idOf(project, path)) : null);

/** Keep `value` for this file, or nothing any more. */
export function keepFileText(project, path, value) {
  if (!project || !path || !texts.keep(idOf(project, path), value)) return;
  version += 1;
  listeners.forEach(listener => listener());
}

/** `text` is in the file now. What was typed since then stays. */
export function fileTextSaved(project, path, text) {
  if (fileText(project, path)?.text === text) keepFileText(project, path, null);
}

/** The files of a project with a text that is not saved. */
export function filesWithText(project) {
  const start = `${project}/`;
  return texts.ids().filter(id => id.startsWith(start)).map(id => id.slice(start.length)).sort();
}

/** For useSyncExternalStore: another number once other files have such a text. */
export const fileTextsVersion = () => version;
export function onFileTexts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
