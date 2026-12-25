/**
 * Where somebody was, for the back button (T-543-11). Pure, without a browser.
 *
 * The address names a design topic while one is on screen, so opening, changing
 * or leaving a topic is a step in the history of the browser. Everything else,
 * such as the tab, is not in the address and makes no step, as before. What was
 * on screen at each step is kept here, beside the parameters of its address, so
 * that going back leads to the same tab and the same reading position. The
 * browser only says which address it is at now; the nearest step with that
 * address is the one. After a reload there are no steps, and the address alone
 * says where to go.
 */
import { buildPageParams, ELEMENT_PARAM, PROJECT_PARAM, TOPIC_PARAM } from '../utils/pageLink.mjs';

const KEPT = 200;

/** The part of an address that follows what is on screen: the topic, or ''. */
export const topicKey = params => (params[TOPIC_PARAM]
  ? JSON.stringify([params[PROJECT_PARAM], params[TOPIC_PARAM], params[ELEMENT_PARAM] || null])
  : '');

const addressKey = params => JSON.stringify(Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1)));

/** The topic on screen in an app state, or null. */
export function topicOnScreen({ currentTab, viewedProject, design }) {
  return currentTab === 'ideas' && design?.topic && design.view === 'topics' && design.project === viewedProject ? design : null;
}

/** The address of what an app state shows. */
export function addressOf(state) {
  const topic = topicOnScreen(state);
  return buildPageParams({ project: state.viewedProject, ...(topic ? { topic: topic.topic, element: topic.element } : {}) });
}

/** What going back has to bring onto the screen again. */
export function placeOf({ currentTab, viewedProject, design }, scroll = null) {
  const { project, view, topic, element } = design || {};
  return { project: viewedProject, tab: currentTab, design: design ? { project, view, topic, element } : null, scroll };
}

export function createPageHistory() {
  let steps = [];
  let at = -1;

  const step = params => ({ params, place: null });
  function add(params) {
    steps = [...steps.slice(0, at + 1), step(params)].slice(-KEPT);
    at = steps.length - 1;
  }

  return {
    get current() { return steps[at] || null; },
    /** What is on screen at the current step. */
    note(place) { if (steps[at]) steps[at].place = place; },
    push(params) { add(params); },
    replace(params) { if (steps[at]) steps[at].params = params; else add(params); },
    /**
     * The browser is at this address now. False if it is the one it was at;
     * otherwise `current` is the step it went to, without a place if it is new.
     */
    arrive(params) {
      const key = addressKey(params);
      if (steps[at] && addressKey(steps[at].params) === key) return false;
      for (let distance = 1; distance < steps.length; distance++) {
        for (const index of [at - distance, at + distance]) {
          if (steps[index] && addressKey(steps[index].params) === key) {
            at = index;
            return true;
          }
        }
      }
      add(params);
      return true;
    },
  };
}
