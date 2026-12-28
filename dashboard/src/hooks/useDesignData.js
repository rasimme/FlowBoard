import { useCallback, useEffect, useRef, useState } from 'react';
import { useDashboard } from '../context/DashboardContext.jsx';
import { apiFetch } from '../utils/apiFetch.js';

// The last answers, so that going back to a list or a topic shows it at once.
const answers = new Map(); // url -> { text, data }
const KEPT = 30;
const AGAIN_AFTER_MS = 3000;
const AGAIN_AT_MOST = 5;

// The same answer is the same object: nothing is drawn again for it.
function keep(url, text) {
  const before = answers.get(url);
  answers.delete(url);
  answers.set(url, before?.text === text ? before : { text, data: JSON.parse(text) });
  if (answers.size > KEPT) answers.delete(answers.keys().next().value);
}
/** Topics that were not read within the time of one list come with the next one: for `unfinished`. */
export const someUnread = ({ topics }) => topics.some(topic => !topic.interpreted);

const known = url => answers.get(url)?.data || null;

/** One answer of the design API as it is now: `{ data }` or `{ error }`. */
export async function readDesign(url, { signal, timeoutMs } = {}) {
  let res;
  let text;
  try {
    res = await apiFetch(url, { signal, timeoutMs });
    text = await res.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    return { error: { message: 'FlowBoard cannot be reached.' } };
  }
  let body = null;
  try { body = JSON.parse(text); } catch { /* said below */ }
  if (res.ok && body) return { text, data: body };
  return { error: { status: res.status, code: body?.code, version: body?.version, deviations: body?.deviations, message: body?.error || `FlowBoard answered with an error (${res.status}).` } };
}

/**
 * T-543-11: changes when the design topics of a project do; undefined while that
 * is not known. `watchDesign` of the dashboard context has it looked at often.
 */
export function useDesignStamp(project) {
  const { designStamp } = useDashboard().state;
  return project && designStamp?.project === project ? designStamp.value : undefined;
}

/**
 * One answer of the design API (T-543-10): `{ data, error, loading, reload }`.
 * What was known before is shown while it is read again, and stays if that
 * fails; only a 404 replaces it. `unfinished(data)` says that the server was
 * not done with everything: it is asked again, a few times. With another
 * `stamp` it is read again beside what is shown (T-543-11), one request after
 * the other, however often that comes. `readWith` is the stamp of the request that brought
 * what is shown.
 */
export function useDesignData(url, { unfinished, stamp } = {}) {
  const [state, setState] = useState({ url: null });
  const [round, setRound] = useState(0);
  const readFor = useRef(stamp); // the stamp of the last request
  const latest = useRef(stamp);
  latest.current = stamp;
  const readAgain = useRef(null);

  useEffect(() => {
    if (!url) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let timer = null;
    let busy = false;
    let again = false;
    const load = async (left, live) => {
      busy = true;
      again = false;
      const readWith = latest.current;
      readFor.current = readWith;
      let answer;
      try { answer = await readDesign(url, { signal }); } catch { return; }
      if (signal.aborted) return;
      busy = false;
      if (answer.data) keep(url, answer.text);
      else if (answer.error.status === 404) answers.delete(url);
      const data = known(url);
      setState({ url, data, error: answer.error || null, loading: false, readWith });
      if (again) load(AGAIN_AT_MOST, true);
      else if (left > 0 && (answer.data ? unfinished?.(data) : live && data)) timer = setTimeout(load, AGAIN_AFTER_MS, left - 1, live);
    };
    readAgain.current = () => {
      if (busy) again = true;
      else {
        clearTimeout(timer);
        load(AGAIN_AT_MOST, true);
      }
    };
    setState(before => (before.url === url ? { ...before, loading: true } : before));
    load(AGAIN_AT_MOST, false);
    return () => {
      controller.abort();
      clearTimeout(timer);
      readAgain.current = null;
    };
  }, [url, round, unfinished]);

  // Reading changes no stamp, so this never leads to itself.
  useEffect(() => {
    if (stamp !== undefined && stamp !== readFor.current) readAgain.current?.();
  }, [stamp]);

  const reload = useCallback(() => setRound(n => n + 1), []);
  const current = state.url === url ? state : { data: known(url), error: null, loading: Boolean(url) };
  return { data: current.data, error: current.error, loading: current.loading, readWith: current.readWith, reload };
}
