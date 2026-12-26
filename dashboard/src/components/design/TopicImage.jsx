import { useEffect, useRef, useState } from 'react';
import Button from '../Button.jsx';
import Modal from '../Modal.jsx';
import { REPLACED } from '../DesignImagePreview.jsx';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { isPending } from '../../utils/designTopics.mjs';

// Images can have several megabytes: one is fetched when it comes near.
export function useNear() {
  const ref = useRef(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return undefined;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: ref.current.closest('.design-scroll-inner'), rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

/** An image in the page. `image` is its entry in the topic, if it has one. */
export function TopicImage({ project, topic, path, name, image, onShow }) {
  const [ref, near] = useNear();
  const { size = null, replaced = null } = image || {};
  const shown = useDesignImage(project, { topic, path, size, replaced }, near);
  let content = <span className="design-image-note" role="status">Loading image…</span>;
  if (shown.problem) content = <span className="design-image-note" role="status"><strong>{path.split('/').pop()}</strong>{shown.problem}</span>;
  else if (shown.src) {
    content = (
      <button type="button" className="design-image-open" onClick={() => onShow({ path, name })} aria-label={`Show ${name} large`}>
        <img src={shown.src} alt={name} onError={shown.onDamaged} />
      </button>
    );
  }
  return (
    <div className="design-image" ref={ref}>
      <div className="design-image-frame">{content}</div>
      {shown.replaced && <p className="design-image-hint is-warn">{REPLACED}</p>}
      {image && isPending(image) && !shown.problem && <p className="design-image-hint">FlowBoard is still checking this image.</p>}
    </div>
  );
}

/** The same image as large as the window allows, or in its own size. */
export function ImageDialog({ project, topic, image, onClose }) {
  const [actual, setActual] = useState(false);
  const { path, name, size = null, replaced = null } = image;
  const shown = useDesignImage(project, { topic, path, size, replaced });
  return (
    <Modal
      open
      size="full"
      title={name}
      onClose={onClose}
      actions={(
        <>
          {shown.src && (
            <Button className="design-outline" variant="secondary" aria-pressed={actual} onClick={() => setActual(!actual)}>{actual ? 'Fit to window' : 'Actual size'}</Button>
          )}
          <Button className="design-outline" variant="secondary" onClick={onClose}>Close</Button>
        </>
      )}
    >
      {shown.replaced && <p className="design-image-hint is-warn">{REPLACED}</p>}
      <div className={`design-image-large${actual ? ' is-actual' : ''}`} tabIndex={actual ? 0 : undefined}>
        {shown.src
          ? <img src={shown.src} alt={name} onError={shown.onDamaged} />
          : <span className="design-image-note" role="status">{shown.problem || 'Loading image…'}</span>}
      </div>
    </Modal>
  );
}
