import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../utils/apiFetch.js';

// The last answers, so that going back to a list or a topic shows it at once.
const answers = new Map();
const KEPT = 30;
const AGAIN_AFTER_MS = 3000;
const AGAIN_AT_MOST = 5;

function keep(url, data) {
  answers.delete(url);
  answers.set(url, data);
  if (answers.size > KEPT) answers.delete(answers.keys().next().value);
}

async function read(url, signal) {
  let res;
  try {
    res = await apiFetch(url, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    return { error: { message: 'FlowBoard cannot be reached.' } };
  }
  const body = await res.json().catch(() => null);
  if (res.ok && body) return { data: body };
  return { error: { status: res.status, code: body?.code, version: body?.version, message: body?.error || `FlowBoard answered with an error (${res.status}).` } };
}

/**
 * One answer of the design API (T-543-10): `{ data, error, loading, reload }`.
 * What was known before is shown while it is read again, and stays if that
 * fails; only a 404 replaces it. `unfinished(data)` says that the server was
 * not done with everything: it is asked again, a few times.
 */
export function useDesignData(url, unfinished) {
  const [state, setState] = useState({ url: null });
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!url) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let timer = null;
    const load = async (left) => {
      let answer;
      try { answer = await read(url, signal); } catch { return; }
      if (signal.aborted) return;
      if (answer.data) keep(url, answer.data);
      else if (answer.error.status === 404) answers.delete(url);
      setState({ url, data: answers.get(url) || null, error: answer.error || null, loading: false });
      if (left > 0 && answer.data && unfinished?.(answer.data)) timer = setTimeout(load, AGAIN_AFTER_MS, left - 1);
    };
    setState(before => (before.url === url ? { ...before, loading: true } : before));
    load(AGAIN_AT_MOST);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url, round, unfinished]);

  const reload = useCallback(() => setRound(n => n + 1), []);
  const current = state.url === url ? state : { data: answers.get(url) || null, error: null, loading: Boolean(url) };
  return { data: current.data, error: current.error, loading: current.loading, reload };
}
