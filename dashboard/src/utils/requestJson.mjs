import { apiFetch } from './apiFetch.js';

/**
 * One request to FlowBoard and the JSON of its answer: `{ res, body }` (T-543-18). The
 * deadline of apiFetch ends with the head of an answer; this one also covers reading
 * the rest. It throws if there is no whole answer in time, and then nobody knows
 * whether FlowBoard has done what it was asked for.
 */
export async function requestJson(path, { timeoutMs, ...options }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('FlowBoard API request timed out', 'TimeoutError')), timeoutMs);
  try {
    const res = await apiFetch(path, { ...options, signal: controller.signal });
    return { res, body: await res.json() };
  } finally {
    clearTimeout(timer);
  }
}
