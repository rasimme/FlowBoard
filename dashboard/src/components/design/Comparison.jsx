import { useState, useSyncExternalStore } from 'react';
import { Maximize2 } from 'lucide-react';
import Checkbox from '../Checkbox.jsx';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { answerId, answerOf, chooseImage, onAnswers } from '../../utils/designAnswers.mjs';
import { chosenImages } from '../../utils/designPoints.mjs';
import { ImageDialog, isLong, SideSwitch, useNear } from './TopicImage.jsx';

const DESIGN = 0;
const BUILT = 1;

/** One of the two images. Only the server's words and the names of files say what is wrong with it. */
function Side({ project, topic, side, near, isShown, onOpen, onRatio }) {
  const { label, path, name, gone } = side;
  const { src, replaced, problem, onDamaged } = useDesignImage(project, { topic, path, size: null, replaced: null }, near);
  const [long, setLong] = useState(false);
  const lost = Boolean(gone && src && replaced);
  const file = path.split('/').pop();
  return (
    <figure className={`design-compare-side${isShown ? ' is-shown' : ''}`} data-side={gone ? 'design' : 'built'}>
      <figcaption>{label}</figcaption>
      <div className="design-image-frame">
        {src && !lost ? (
          <button type="button" className={`design-image-open${long ? ' is-long' : ''}`} onClick={onOpen} aria-label={`Show ${name}, ${label}, large`}>
            <img
              src={src}
              alt={`${name}, ${label}`}
              onLoad={({ currentTarget }) => { setLong(isLong(currentTarget)); onRatio(currentTarget.naturalWidth / currentTarget.naturalHeight); }}
              onError={onDamaged}
            />
            <span className="design-compare-open"><Maximize2 size={14} aria-hidden="true" /></span>
          </button>
        ) : <span className="design-image-note" role="status">{problem || lost ? <><strong>{file}</strong>{problem || gone}</> : 'Loading image…'}</span>}
      </div>
      {long && !lost && !problem && <p className="design-image-hint">This is only the top. Open it to see the rest.</p>}
      {src && replaced && !gone && <p className="design-image-hint is-warn">The file was replaced since the agent sent it: this is not the screenshot that was reported.</p>}
    </figure>
  );
}

/**
 * One screenshot of what was built beside the image of the design it belongs to, and below
 * them what is different. Side by side where there is room, else one at a time in the same
 * place. `choice` is what was chosen for this image, null if nothing can be chosen.
 */
function Compared({ project, deviation, shot, choice, disabled, onChoose }) {
  const [ref, near] = useNear();
  const [side, setSide] = useState(BUILT);
  const [large, setLarge] = useState(null);
  const [ratios, setRatios] = useState({});
  const { path, of, title, note, changed } = shot;
  const { topic, version } = deviation;
  const name = title || 'Result';
  const sides = [
    of && {
      label: version ? `Design, version ${version}` : 'Design', path: of, name,
      gone: version ? `The image of version ${version} is gone: another one was saved under its name outside FlowBoard.` : 'This image is gone: another one was saved under its name outside FlowBoard.',
    },
    { label: 'Built', path, name },
  ];
  // As high as the higher one of the two needs, within limits: see design.css.
  const known = Object.values(ratios);
  const frame = known.length ? { '--ratio': Math.min(2.4, Math.max(0.55, Math.min(...known))) } : undefined;
  const show = index => (
    <Side project={project} topic={topic} side={sides[index]} near={near} isShown={!of || side === index} onOpen={() => setLarge(index)} onRatio={ratio => setRatios(before => ({ ...before, [index]: ratio }))} />
  );
  return (
    <section className="design-compare" ref={ref} aria-label={`Design and result: ${name}`} data-screenshot={path} style={frame}>
      {title && <h4>{title}</h4>}
      {of && <SideSwitch sides={sides} side={side} onSide={setSide} label={`Image of ${name}`} />}
      <div className={`design-compare-sides${of ? '' : ' is-alone'}`}>
        {of && show(DESIGN)}
        {show(BUILT)}
      </div>
      <p className={note ? 'design-compare-note' : 'design-hint'}>{note || 'The agent did not say what is different here.'}</p>
      {!of && <p className="design-hint">The agent did not say which image of the design this belongs to.</p>}
      {of && changed && <p className="design-image-hint is-warn">The design has changed since: it does not show this image any more. So the screenshot cannot take its place.</p>}
      {choice !== null && (
        <Checkbox checked={choice} disabled={disabled} onChange={event => onChoose(event.target.checked)} label="When you update the design, use this screenshot as its new image" />
      )}
      {large !== null && (
        <ImageDialog
          project={project}
          topic={topic}
          image={of ? sides[DESIGN] : { ...sides[BUILT], name: `${name}, built` }}
          other={of ? sides[BUILT] : null}
          start={of ? large : 0}
          onClose={() => setLarge(null)}
        />
      )}
    </section>
  );
}

/** Said where there are images to compare with. Nobody but the agent knows whether it is about the look. */
export function NoScreenshot({ point: { deviation, hasImages } }) {
  if (!hasImages || deviation.screenshots?.length !== 0) return null;
  return <p className="design-hint" data-no-screenshot>There is no screenshot of the result. If the difference is one you can see, ask the agent for one before you decide.</p>;
}

/** What was built and what the design shows, for a deviation (T-543-23). `gone`: nothing can be chosen any more. */
export default function Comparisons({ project, point, gone }) {
  const { deviation } = point;
  const { images, sending } = useSyncExternalStore(onAnswers, () => answerOf(answerId(project, point)));
  const shots = deviation.screenshots || [];
  const chosen = new Set(chosenImages(point, images).map(({ path }) => path));
  return shots.map(shot => (
    <Compared
      key={shot.path}
      project={project}
      deviation={deviation}
      shot={shot}
      choice={shot.usable && point.accept && !gone ? chosen.has(shot.path) : null}
      disabled={Boolean(sending)}
      onChoose={wanted => chooseImage(project, point, shot.of, wanted ? shot.path : null)}
    />
  ));
}
