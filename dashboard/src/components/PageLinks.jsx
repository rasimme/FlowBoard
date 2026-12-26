import { useEffect, useRef } from 'react';
import { useDashboard } from '../context/DashboardContext.jsx';
import { restoreScroll, scrollKept, scrollToKeep } from '../hooks/useScrollMemory.js';
import { dispatch, getState } from '../state/appStore.mjs';
import { addressOf, createPageHistory, placeOf, taskOnScreen, topicKey, topicOnScreen } from '../state/pageHistory.mjs';
import { getPageAddress } from '../utils/pageAddress.js';
import { readPageParams, TASK_PARAM } from '../utils/pageLink.mjs';
import { showToast } from '../utils/toast.js';

// Outside the component: a host page mounts the dashboard anew each time
// somebody comes back to it.
const steps = createPageHistory();

const scrollKey = ({ project, topic }) => `${project}/${topic}`;
const knows = name => (getState().projects || []).some(project => project?.name === name);

/** What is on screen is about to go: keep the reading position with its step. */
function leave() {
  const place = steps.current?.place;
  if (place?.design?.topic && topicKey(steps.current.params)) steps.note({ ...place, scroll: scrollToKeep(scrollKey(place.design)) });
}

/** The address follows the screen. `step`: with a step to come back to. */
function write(step) {
  const shown = getState();
  const params = addressOf(shown);
  const before = steps.current?.params || {};
  const otherTopic = topicKey(params) !== topicKey(before);
  // An address with a project names the one on screen, and a task only in it, while
  // it is open: every project has a T-001, and going back must not open one that
  // was closed.
  const otherTask = before[TASK_PARAM] && before[TASK_PARAM] !== taskOnScreen(shown);
  if (otherTopic || otherTask || (before.project && before.project !== params.project)) {
    leave();
    // An address that named a part the topic does not have is put right.
    const corrected = topicOnScreen(shown)?.corrected && before.topic === params.topic && before.project === params.project;
    const how = otherTopic && step && !corrected ? 'push' : 'replace';
    steps[how](params);
    getPageAddress()[how](params, steps.current.id);
  }
  steps.note(placeOf(shown));
  scrollKept();
}

/**
 * Keeps the address and the screen together (T-515-6, T-543-11): goes where the
 * address says, at the start, after a click on a link and with the back button,
 * and writes the topic on screen into the address. Sits after DetailPanel so
 * that the task opener is installed.
 */
export default function PageLinks() {
  const { state, showIn, showTopic, switchTab, refreshProjectsOnly } = useDashboard();
  const { currentTab, viewedProject, design, openTask, taskFilter } = state;
  const going = useRef({}); // set while the screen follows the address

  useEffect(() => {
    if (!going.current) write(true);
  }, [currentTab, viewedProject, design, openTask, taskFilter]);

  /**
   * Opens this task, or none, in the panel. One with text that is not saved stays
   * open instead, as long as its project is on screen (T-543-13).
   */
  function showTask(id) {
    const { openTask: open, viewedProject: project } = getState();
    if (open?.unsaved && open.project === project) {
      if (id && id !== open.id) showToast(`${open.id} stays open: it has text that is not saved.`, 'warn');
    } else if (id) window.openTaskDetail?.(id);
    else if (open) dispatch({ openTask: null });
  }

  async function show(link, place, start, wanted) {
    if (link.invalid) showToast(`This link leads nowhere: its ${link.invalid} is missing or not valid.`, 'warn');
    const project = link.project || place?.project;
    if (!project) {
      // Back at the start of a visit of which only the address is known.
      if (!start && topicOnScreen(getState())) switchTab('overview');
      return;
    }
    // A project can be newer than the list this page has.
    if (!knows(project)) await refreshProjectsOnly();
    if (!wanted()) return;
    if (!knows(project)) {
      showToast(`There is no project “${project}” here. It may have been renamed, archived or deleted.`, 'warn');
      return;
    }
    if (place && (!link.project || place.project === link.project)) {
      if (place.design?.topic && place.scroll !== null) restoreScroll(scrollKey(place.design), place.scroll);
      await showIn(place.project, { currentTab: place.tab, design: place.design, taskFilter: place.filter });
      if (place.task || !link.task) {
        if (wanted() && getState().viewedProject === place.project) showTask(place.task);
        return;
      }
    } else if (link.topic) {
      await showTopic(project, link.topic, link.element);
    } else {
      const leaves = !start && !link.task && topicOnScreen(getState());
      await showIn(project, leaves ? { currentTab: 'overview' } : {});
    }
    if (link.task && wanted() && getState().viewedProject === link.project) {
      switchTab('tasks');
      showTask(link.task);
    }
  }

  const follow = useRef(null);
  follow.current = async (start) => {
    const address = getPageAddress();
    const params = address.read();
    const id = address.step?.();
    let moved = true;
    if (start && !Object.keys(params).length) steps.push(params, id); // opened anew: what was on screen stays
    else {
      if (!start) leave();
      moved = steps.arrive(params, id);
    }
    if (id !== steps.current.id) address.mark?.(steps.current.id);
    if (!moved && !start) return;
    const mine = {};
    going.current = mine;
    const wanted = () => going.current === mine;
    try {
      if (Object.keys(params).length || !start) await show(readPageParams(params), steps.current.place, start, wanted);
    } finally {
      if (wanted()) {
        going.current = null;
        write(false);
      }
    }
  };

  useEffect(() => {
    follow.current(true);
    const stop = getPageAddress().subscribe(() => follow.current(false));
    return () => {
      stop();
      going.current = {};
    };
  }, []);

  return null;
}
