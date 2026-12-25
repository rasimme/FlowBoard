/**
 * The address of the FlowBoard page inside a host (T-543-11): the host has the
 * parameters in its own URL and hands them to the page, also when somebody goes
 * back. See dashboard/src/utils/pageAddress.js for what it is used as.
 *
 * The host updates a page for other reasons too, so only other parameters are
 * news, and an update can still have those from before a step the page has just
 * taken. A page that is not on screen never navigates.
 */
const same = (a, b) => {
  const flat = (params) => JSON.stringify(Object.entries(params || {}).sort(([x], [y]) => (x < y ? -1 : 1)));
  return flat(a) === flat(b);
};

/**
 * @param {(params: object, options?: { replace: boolean }) => void} openPage
 * @param {{ props?: object, presented?: boolean }} context the page is mounted with
 */
export function createHostAddress(openPage, context) {
  let params = { ...context?.props };
  let presented = context?.presented !== false;
  let outdated = []; // what the host may still hand over after a step
  const listeners = new Set();

  function open(next, options) {
    if (presented) {
      outdated.push(params);
      try {
        openPage({ ...next }, options);
      } catch {
        outdated = []; // the host is about to go; what is on screen stays
      }
    }
    params = { ...next };
  }

  return {
    read: () => params,
    push: (next) => open(next),
    replace: (next) => open(next, { replace: true }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** With every context the host hands over. */
    update(next) {
      presented = next?.presented !== false;
      if (same(next?.props, params)) {
        outdated = [];
        return;
      }
      if (outdated.some((old) => same(old, next?.props))) return;
      params = { ...next?.props };
      listeners.forEach((listener) => listener());
    },
  };
}
