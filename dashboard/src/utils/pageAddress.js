/**
 * The address of what is on screen, as the parameters of utils/pageLink.mjs
 * (T-515-6, T-543-11). Standalone it is the address of the browser. A host page
 * has its own address and installs one here that goes through its navigation.
 *
 * `{ read(), push(params), replace(params), subscribe(listener) }`. The listener
 * is called when the address changed in another way: the back button, or a link
 * somebody followed. The browser's own address also keeps the id of a step
 * beside it, see state/pageHistory.mjs; `history.state` can hold more than that.
 */
import { ELEMENT_PARAM, FILE_PARAM, PROJECT_PARAM, TAB_PARAM, TASK_PARAM, TOPIC_PARAM } from './pageLink.mjs';

const NAMES = [PROJECT_PARAM, TASK_PARAM, TAB_PARAM, FILE_PARAM, TOPIC_PARAM, ELEMENT_PARAM];

function hrefWith(params) {
  const url = new URL(window.location.href);
  for (const name of NAMES) url.searchParams.delete(name);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return `${url.pathname}${url.search}${url.hash}`;
}

const STEP = 'flowboardStep';
const stateWith = (id) => {
  const { state } = window.history;
  return state === null || typeof state === 'object' ? { ...state, [STEP]: id } : state;
};

const browserAddress = {
  read() {
    const given = new URLSearchParams(window.location.search);
    return Object.fromEntries(NAMES.filter(name => given.has(name)).map(name => [name, given.get(name)]));
  },
  step: () => window.history.state?.[STEP],
  mark(id) { window.history.replaceState(stateWith(id), ''); },
  push(params, id) { window.history.pushState({ [STEP]: id }, '', hrefWith(params)); },
  replace(params, id) { window.history.replaceState(stateWith(id), '', hrefWith(params)); },
  subscribe(listener) {
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  },
};

let installed = null;

export function setPageAddress(address) {
  installed = address || null;
}

export function getPageAddress() {
  return installed || browserAddress;
}
