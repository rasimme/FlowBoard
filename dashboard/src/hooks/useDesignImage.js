import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../utils/apiFetch.js';

export const DAMAGED = 'This image cannot be displayed: the file may be damaged.';

/**
 * T-543-6: one image of a design topic, `{ src, replaced, sha256, problem }`. It comes
 * through the API as data, so that it is the same in the dashboard and inside
 * the Gateway page. Whatever keeps it from being shown is said in `problem`.
 * It is fetched once `wanted` is true, and again with another `round`. `loaded` is another
 * object after each time.
 */
export function useDesignImage(projectName, { topic, path, size, replaced, round = 0 }, wanted = true) {
  const [shown, setShown] = useState({});
  const showing = useRef(null);

  useEffect(() => {
    if (!wanted) return undefined;
    const controller = new AbortController();
    // The same path again: what is shown stays until the new image is there.
    const key = `${projectName}/${topic}/${path}`;
    if (showing.current !== key) setShown({});
    else setShown(before => (before.problem ? {} : before));
    showing.current = key;
    (async () => {
      try {
        const res = await apiFetch(`/api/projects/${projectName}/design/${topic}/assets?path=${encodeURIComponent(path)}`, { signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        setShown(res.ok && body?.contentBase64
          ? { src: `data:${body.mime};base64,${body.contentBase64}`, replaced: body.replaced, sha256: body.sha256, loaded: {} }
          : { problem: body?.error || `The image cannot be loaded (${res.status}).`, loaded: {} });
      } catch {
        if (!controller.signal.aborted) setShown({ problem: 'The image cannot be loaded.', loaded: {} });
      }
    })();
    return () => controller.abort();
  }, [projectName, topic, path, size, replaced, round, wanted]);

  return { ...shown, onDamaged: () => setShown({ problem: DAMAGED, loaded: {} }) };
}
