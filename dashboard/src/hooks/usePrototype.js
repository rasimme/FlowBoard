import { useEffect, useState } from 'react';
import { apiJson } from '../utils/apiFetch.js';
import { decodeHtml, messageWith, readMessage } from '../utils/prototype.mjs';

/** The page a prototype runs in answers within 2 seconds, whatever it finds. */
const ANSWER_MS = 8000;
/** Up to 5 MB, also over a slow connection. Every other request keeps its own limit. */
const LOAD_MS = 60000;
/** After this somebody is told what helps. The prototype may still come. */
const START_MS = 10000;

/**
 * T-543-24 (ADR-0052): runs the prototype at `path` in `frame`, a ref to an iframe with
 * the page of prototype-frame.mjs. The HTML is loaded only after that page has said that
 * the browser isolates it. `{ phase, error, reason }`:
 *
 *   checking → loading → starting → shown   (starting → stuck, if it takes long)
 *   blocked   the browser does not isolate it, `reason` says what was missing: nothing was loaded
 *   silent    the page did not answer: nothing was loaded
 *   failed    the HTML could not be loaded, `error` says why
 */
export function usePrototype(frame, { project, topic, path }) {
  const [state, setState] = useState({ phase: 'checking' });

  useEffect(() => {
    const controller = new AbortController();
    let phase = 'checking';
    let timer = null;
    const go = (next, more) => {
      phase = next;
      clearTimeout(timer);
      setState({ phase, ...more });
    };
    const after = (ms, next) => { timer = setTimeout(() => go(next), ms); };

    async function load() {
      go('loading');
      try {
        const { contentBase64 } = await apiJson(`/api/projects/${project}/design/${topic}/prototypes?path=${encodeURIComponent(path)}`, { signal: controller.signal, timeoutMs: LOAD_MS });
        const html = decodeHtml(contentBase64);
        if (controller.signal.aborted) return;
        go('starting');
        after(START_MS, 'stuck');
        // The page has no origin that could be named here. It is the window that answered.
        frame.current.contentWindow.postMessage(messageWith(html), '*');
      } catch (error) {
        if (!controller.signal.aborted) go('failed', { error: error.message });
      }
    }

    // Every message counts once, and only where it is expected.
    const listen = (event) => {
      const message = readMessage(event, frame.current);
      if (message?.state === 'ready' && phase === 'checking') {
        if (message.isolated) load();
        else go('blocked', { reason: message.reason });
      } else if (message?.state === 'shown' && (phase === 'starting' || phase === 'stuck')) go('shown');
    };
    setState({ phase });
    window.addEventListener('message', listen);
    after(ANSWER_MS, 'silent');
    return () => {
      window.removeEventListener('message', listen);
      clearTimeout(timer);
      controller.abort();
    };
  }, [frame, project, topic, path]);

  return state;
}
