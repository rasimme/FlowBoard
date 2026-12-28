import { useEffect, useRef, useState } from 'react';
import { MousePointerClick } from 'lucide-react';
import Button from '../Button.jsx';
import Modal from '../Modal.jsx';
import { REPLACED as IMAGE_REPLACED } from '../DesignImagePreview.jsx';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { usePrototype } from '../../hooks/usePrototype.js';
import { browserName } from '../../utils/browserName.mjs';
import { fit, prototypeFrame } from '../../utils/prototype.mjs';
import { useNear } from './TopicImage.jsx';

export const REPLACED = 'Replaced outside FlowBoard: this is not the prototype first seen under this name. A new state needs a new file name.';
const NO_PREVIEW = 'This prototype has no preview image yet.';
const WHERE = 'It works in a current Microsoft Edge, Chrome or Opera on a computer, not in Firefox or Safari and not on an iPhone.';

const Badge = () => <span className="design-prototype-badge"><MousePointerClick size={12} aria-hidden="true" />Prototype</span>;

/**
 * An HTML prototype in the page (T-543-24): its preview image, which opens it. Nothing of
 * the HTML is loaded here. `prototype` as in picturesOf of utils/prototype.mjs.
 */
export function TopicPrototype({ project, topic, prototype, name, onOpen, onShowImage }) {
  const [ref, near] = useNear();
  const { preview, problem, replaced } = prototype;
  const image = useDesignImage(project, { topic, path: preview?.path }, near && Boolean(preview));
  const showImage = () => onShowImage({ path: preview.path, name });
  const open = problem ? null : () => onOpen({ ...prototype, title: name });

  let content = <span className="design-image-note">{NO_PREVIEW}</span>;
  if (image.problem) content = <span className="design-image-note" role="status"><strong>Preview image</strong>{image.problem}</span>;
  else if (image.src) {
    content = (
      <button type="button" className="design-image-open" onClick={open || showImage} aria-label={open ? `Open the prototype of ${name}` : `Show ${name} large`}>
        <img src={image.src} alt={name} onError={image.onDamaged} />
      </button>
    );
  } else if (preview) content = <span className="design-image-note" role="status">Loading image…</span>;
  return (
    <div className="design-image is-prototype" ref={ref}>
      <div className="design-image-frame">{content}</div>
      <div className="design-prototype-line">
        <Badge />
        {open && <button type="button" className="design-link" onClick={open}>Open prototype</button>}
        {image.src && <button type="button" className="design-link is-quiet" onClick={showImage}>Show image</button>}
      </div>
      {problem && <p className="design-image-hint is-warn">{problem}</p>}
      {replaced && <p className="design-image-hint is-warn">{REPLACED}</p>}
      {image.replaced && <p className="design-image-hint is-warn">Preview image: {IMAGE_REPLACED}</p>}
    </div>
  );
}

function useSize() {
  const ref = useRef(null);
  const [size, setSize] = useState(null);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setSize({ width, height }));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** Instead of the prototype: its preview image, and why it does not run here. */
function Preview({ project, topic, preview, name, children }) {
  const image = useDesignImage(project, { topic, path: preview?.path }, Boolean(preview));
  return (
    <>
      <p className="design-prototype-notice" role="status">{children}</p>
      <div className="design-image-large has-notice" tabIndex={0}>
        {image.src
          ? <img src={image.src} alt={`Preview image of ${name}`} onError={image.onDamaged} />
          : <span className="design-image-note">{preview ? image.problem || 'Loading image…' : NO_PREVIEW}</span>}
      </div>
    </>
  );
}

const WAITING = { checking: 'Checking that this browser can run it safely…', loading: 'Loading the prototype…', starting: 'Starting the prototype…' };
const INSTEAD = {
  blocked: `This browser cannot run prototypes safely, so you see the preview image. ${WHERE}`,
  silent: `The prototype could not be started, so you see the preview image. Reload the page and open it again. ${WHERE}`,
};

const VIEWS = [['phone', 'Phone'], ['desktop', 'Desktop']];

/**
 * As long as the prototype in `frame` can be seen, nothing can be dropped beside it. It
 * chooses what is dragged out of it, such as an address with what was typed into it, and
 * the browser would open that in a new tab, which nothing keeps from connecting. Inside
 * OpenClaw the window is that of the Control UI: once the prototype is closed, or the page
 * is off the screen, dropping works there as before.
 */
function useNoDrops(frame) {
  useEffect(() => {
    const refuse = (event) => {
      if (!frame.current?.checkVisibility()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const types = ['dragover', 'drop'];
    for (const type of types) window.addEventListener(type, refuse, { capture: true });
    return () => { for (const type of types) window.removeEventListener(type, refuse, { capture: true }); };
  }, [frame]);
}

/** One run of a prototype. What is around it stays usable whatever the prototype does. */
function Run({ project, topic, prototype }) {
  const { title: name, preview, path } = prototype;
  const frame = useRef(null);
  const { phase, error, reason } = usePrototype(frame, { project, topic, path });
  useNoDrops(frame);
  const [stage, space] = useSize();
  const [view, setView] = useState(() => (window.matchMedia('(max-width: 900px)').matches ? 'phone' : 'desktop'));
  if (INSTEAD[phase] || phase === 'failed') {
    // What to pass on when it should have worked: which check failed, and in which browser.
    const details = INSTEAD[phase] ? ` (${reason || (phase === 'silent' ? 'no-answer' : 'no-proof')}, ${browserName()})` : '';
    return <Preview project={project} topic={topic} preview={preview} name={name}>{INSTEAD[phase] ? INSTEAD[phase] + details : `The prototype cannot be loaded: ${error}`}</Preview>;
  }
  const size = space && fit(view, space);
  return (
    <>
      <div className="design-prototype-bar">
        <Badge />
        <span className="design-hint">Only a draft, not FlowBoard itself. Click normally, without holding a key, and enter nothing confidential, such as a password: it could get out.</span>
        <div className="design-switch design-sides" role="group" aria-label="Width of the prototype">
          {VIEWS.map(([id, label]) => <button key={id} type="button" className={`design-switch-option${view === id ? ' is-active' : ''}`} aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
        </div>
      </div>
      <div className="design-prototype-stage" ref={stage}>
        {size && (
          <div className="design-prototype-paper" style={{ width: size.width * size.scale, height: size.height * size.scale }}>
            {/* Never more rights than these: allow-same-origin would give it everything FlowBoard can do. */}
            <iframe
              ref={frame}
              src={prototypeFrame()}
              title={`Prototype: ${name}`}
              sandbox="allow-scripts"
              allow=""
              referrerPolicy="no-referrer"
              className={WAITING[phase] ? 'is-waiting' : undefined}
              style={{ width: size.width, height: size.height, transform: `scale(${size.scale})` }}
            />
          </div>
        )}
        {WAITING[phase] && <span className="design-prototype-wait" role="status">{WAITING[phase]}</span>}
      </div>
      <p className="design-image-hint">
        {phase === 'stuck' ? <strong role="status">The prototype does not answer. Reload the page and open it again. </strong> : 'If it stops responding, reload the page. '}
        Links to other pages are switched off, and it remembers nothing.
      </p>
    </>
  );
}

/** A prototype as large as the window allows, in the width of a phone or of a computer. */
export function PrototypeDialog({ project, topic, prototype, onClose }) {
  return (
    <Modal open size="full" title={prototype.title} showClose onClose={onClose} actions={<Button className="design-outline" variant="secondary" onClick={onClose}>Close</Button>}>
      <Run key={prototype.path} project={project} topic={topic} prototype={prototype} />
    </Modal>
  );
}
