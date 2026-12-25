'use strict';

/**
 * T-543-6: a fetch for the Gateway adapter in tests. Without the right setting
 * the adapter uses the default address, where a dashboard that is in use may be
 * listening; this one reaches the test dashboard at `base` and nothing else.
 */
function onlyFetch(base) {
  // Taken now: a test may put this one in the place of the global fetch.
  const send = globalThis.fetch;
  return async (url, options) => {
    if (!String(url).startsWith(`${base}/`)) throw new Error(`a test request would have left ${base}: ${url}`);
    return send(url, options);
  };
}

module.exports = { onlyFetch };
