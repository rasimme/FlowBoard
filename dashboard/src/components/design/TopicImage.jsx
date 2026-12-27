import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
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
    }, { root: ref.current.closest('.design-scroll-inner, .design-points-inner'), rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

/**
 * An image in the page. `image` is its entry in the topic, if it has one. A `preview` is
 * small: it has its name below, and of an image that is very long it shows the top.
 */
export function TopicImage({ project, topic, path, name, image, onShow, preview = false }) {
  const [ref, near] = useNear();
  const [long, setLong] = useState(false);
  const { size = null, replaced = null } = image || {};
  const shown = useDesignImage(project, { topic, path, size, replaced }, near);
  let content = <span className="design-image-note" role="status">Loading image…</span>;
  if (shown.problem) content = <span className="design-image-note" role="status"><strong>{path.split('/').pop()}</strong>{shown.problem}</span>;
  else if (shown.src) {
    content = (
      <button type="button" className={`design-image-open${preview && long ? ' is-long' : ''}`} onClick={() => onShow({ path, name })} aria-label={`Show ${name} large`}>
        <img src={shown.src} alt={name} onLoad={({ currentTarget }) => setLong(isLong(currentTarget))} onError={shown.onDamaged} />
        {preview && <span className="design-compare-open"><Maximize2 size={14} aria-hidden="true" /></span>}
      </button>
    );
  }
  return (
    <div className="design-image" ref={ref}>
      <div className="design-image-frame">{content}</div>
      {preview && <p className="design-shown-name">{name}{long && !shown.problem && <span className="design-hint"> · only the top</span>}</p>}
      {shown.replaced && <p className="design-image-hint is-warn">{REPLACED}</p>}
      {image && isPending(image) && !shown.problem && <p className="design-image-hint">FlowBoard is still checking this image.</p>}
    </div>
  );
}

/** Which of the two images of a comparison is on screen: “Design” or “Built” (T-543-23). */
export function SideSwitch({ sides, side, onSide, label }) {
  return (
    <div className="design-switch design-sides" role="group" aria-label={label}>
      {sides.map(({ label: name }, index) => (
        <button key={name} type="button" className={`design-switch-option${side === index ? ' is-active' : ''}`} aria-pressed={side === index} onClick={() => onSide(index)}>{name}</button>
      ))}
    </div>
  );
}

// Much higher than wide: fitted into a window or a frame, nothing in it could be read.
export const isLong = ({ naturalWidth, naturalHeight }) => naturalWidth > 0 && naturalHeight / naturalWidth > 2.6;

function LargeImage({ shown, name, gone, hidden, long, onLong }) {
  if (shown.src && !(gone && shown.replaced)) return <img src={shown.src} alt={name} hidden={hidden} className={long ? 'is-long' : undefined} onLoad={({ currentTarget }) => onLong(isLong(currentTarget))} onError={shown.onDamaged} />;
  return hidden ? null : <span className="design-image-note" role="status">{shown.problem || (shown.src ? gone : 'Loading image…')}</span>;
}

/**
 * The same image as large as the window allows, or in its own size. With `other`, a
 * second one, both can be looked at in turn, at the same place: `image` and `other` have a
 * `label` then, and `gone` is said instead of an image that is not that one any more.
 */
export function ImageDialog({ project, topic, image, other = null, start = 0, onClose }) {
  const [actual, setActual] = useState(false);
  const [side, setSide] = useState(start);
  const [long, setLong] = useState([false, false]);
  const sides = other ? [image, other] : [image];
  const { name } = image;
  const read = ({ path, size = null, replaced = null }) => ({ topic, path, size, replaced });
  const first = useDesignImage(project, read(image));
  const second = useDesignImage(project, read(other || image), Boolean(other));
  const both = [first, second];
  const shown = both[side];
  const now = sides[side];
  return (
    <Modal
      open
      size="full"
      title={name}
      onClose={onClose}
      actions={(
        <>
          {shown.src && !(now.gone && shown.replaced) && (
            <Button className="design-outline" variant="secondary" aria-pressed={actual} onClick={() => setActual(!actual)}>{actual ? 'Fit to window' : 'Actual size'}</Button>
          )}
          <Button className="design-outline" variant="secondary" onClick={onClose}>Close</Button>
        </>
      )}
    >
      {shown.replaced && !now.gone && <p className="design-image-hint is-warn">{REPLACED}</p>}
      {other && <SideSwitch sides={sides} side={side} onSide={setSide} label="Shown image" />}
      <div className={`design-image-large${actual ? ' is-actual' : ''}${other ? ' has-sides' : ''}`} tabIndex={actual || long[side] ? 0 : undefined}>
        {/* Both stay in place, so that the same spot can be compared. */}
        {sides.map((entry, index) => (
          <LargeImage
            key={entry.path}
            shown={both[index]}
            name={other ? `${name}, ${entry.label}` : name}
            gone={entry.gone}
            hidden={index !== side}
            long={long[index]}
            onLong={is => setLong(before => before.map((was, i) => (i === index ? is : was)))}
          />
        ))}
      </div>
    </Modal>
  );
}
