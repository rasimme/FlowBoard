import { useEffect, useState } from 'react';
import { apiFetch } from '../utils/apiFetch.js';

// T-543-6: one image of a design topic. It comes through the API as data, so
// that it is the same in the dashboard and inside the Gateway page. Whatever
// keeps it from being shown is said, instead of leaving the area empty.
export default function DesignImagePreview({ projectName, image, name }) {
  const [shown, setShown] = useState({});
  const { topic, path, size, replaced } = image;

  useEffect(() => {
    const controller = new AbortController();
    setShown({});
    (async () => {
      try {
        const res = await apiFetch(`/api/projects/${projectName}/design/${topic}/assets?path=${encodeURIComponent(path)}`, { signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        setShown(res.ok && body?.contentBase64
          ? { src: `data:${body.mime};base64,${body.contentBase64}`, replaced: body.replaced }
          : { problem: body?.error || `The image cannot be loaded (${res.status}).` });
      } catch (error) {
        if (!controller.signal.aborted) setShown({ problem: 'The image cannot be loaded.' });
      }
    })();
    return () => controller.abort();
  }, [projectName, topic, path, size, replaced]);

  if (shown.problem) return <div className="file-preview-empty" role="status">{shown.problem}</div>;
  if (!shown.src) return <div className="file-preview-loading">Loading image...</div>;
  return (
    <>
      {shown.replaced && (
        <div className="file-conflict-banner file-image-replaced" role="note">
          <span>Replaced outside FlowBoard: this is not the image first seen under this name. A new state needs a new file name.</span>
        </div>
      )}
      <img
        className="file-preview-image"
        src={shown.src}
        alt={name}
        onError={() => setShown({ problem: 'This image cannot be displayed: the file may be damaged.' })}
      />
    </>
  );
}
