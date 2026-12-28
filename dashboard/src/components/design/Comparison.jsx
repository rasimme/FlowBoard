import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Maximize2 } from 'lucide-react';
import Button from '../Button.jsx';
import Checkbox from '../Checkbox.jsx';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { answerId, answerOf, answersChanged, chooseImage, imagesOf, onAnswers, roundOf, sawImage, tryImageAgain } from '../../utils/designAnswers.mjs';
import { ImageDialog, isLong, SideSwitch, useNear } from './TopicImage.jsx';

const DESIGN = 0;
const BUILT = 1;

// Said in the comparison and on the overview (T-557).
export const goneSaid = version => (version ? `The image of version ${version} is gone: another one was saved under its name outside FlowBoard.` : 'This image is gone: another one was saved under its name outside FlowBoard.');
export const REPLACED = 'The file was replaced since the agent sent it: this is not the screenshot that was reported.';
/** Why the screenshot `shot` has no place in the design any more, or null. */
export const noPlaceSaid = ({ of, changed, places }) => {
  if (of && changed) return 'The design has changed since: it does not show this image any more. So the screenshot cannot take its place.';
  return of && changed === false && places?.length === 0 ? 'Only decisions of the topic still show this image. They keep it, because they say what was agreed then. So the screenshot cannot take its place.' : null;
};
export const NOT_KNOWN = 'It is not known which image of the design this belongs to.';
export const sentBySaid = ({ agent }, deviation) => (agent && deviation.agent && agent !== deviation.agent ? `Last sent by ${agent}. The deviation was reported by ${deviation.agent}.` : null);
export const NO_SCREENSHOT = 'There is no screenshot of the result. If the difference is one you can see, ask the agent for one before you decide.';
/** Is a screenshot missing where there are images to compare with? */
export const lacksScreenshot = ({ deviation, hasImages }) => Boolean(hasImages && deviation.screenshots?.length === 0);

/** One of the two images. Only the server's words and the names of files say what is wrong with it. */
function Side({ project, point, side, usable = null, near, isShown, onOpen, onRatio, onSeen }) {
  const { label, path, name, gone } = side;
  const { src, replaced, sha256, problem, loaded, onDamaged } = useDesignImage(project, { topic: point.topic, path, size: null, replaced: usable, round: roundOf(project, point, path) }, near);
  const figure = useRef(null);
  const [trying, setTrying] = useState(false);
  const [drawn, setDrawn] = useState(null);
  const [long, setLong] = useState(false);
  const lost = Boolean(gone && src && replaced);
  const file = path.split('/').pop();
  // After each time it was loaded, also if it is the same image or problem again.
  useEffect(() => {
    if (problem) onSeen?.({ wrong: 'failed' });
    else if (src && replaced) onSeen?.({ wrong: 'replaced' });
    else if (src && drawn === src) onSeen?.(sha256 ? { sha256 } : { wrong: 'failed' });
  }, [loaded, drawn]);
  // The button stays while the image is loaded again. Where it goes, the keyboard goes on at
  // the image, or at the button that stands there now.
  useEffect(() => {
    if (!trying || !(problem || src)) return;
    setTrying(false);
    if (document.activeElement === document.body) figure.current.querySelector('[data-again], .design-image-open')?.focus();
  }, [loaded]);
  const tryAgain = () => {
    if (trying) return;
    setTrying(true);
    tryImageAgain(project, point, path);
  };
  const again = <Button className="design-outline" variant="secondary" size="sm" data-again aria-disabled={trying || undefined} onClick={tryAgain}>Try again</Button>;
  return (
    <figure ref={figure} className={`design-compare-side${isShown ? ' is-shown' : ''}`} data-side={gone ? 'design' : 'built'}>
      <figcaption>{label}</figcaption>
      <div className="design-image-frame">
        {src && !lost ? (
          <button type="button" className={`design-image-open${long ? ' is-long' : ''}`} onClick={onOpen} aria-label={`Show ${name}, ${label}, large`}>
            <img
              src={src}
              alt={`${name}, ${label}`}
              onLoad={({ currentTarget }) => { setLong(isLong(currentTarget)); onRatio(currentTarget.naturalWidth / currentTarget.naturalHeight); setDrawn(src); }}
              onError={onDamaged}
            />
            <span className="design-compare-open"><Maximize2 size={14} aria-hidden="true" /></span>
          </button>
        ) : <span className="design-image-note" role="status">{problem || lost ? <><strong>{file}</strong>{problem || gone}</> : 'Loading image…'}{(problem || (trying && !src)) && again}</span>}
      </div>
      {long && !lost && !problem && <p className="design-image-hint">This is only the top. Open it to see the rest.</p>}
      {src && replaced && !gone && <p className="design-image-hint is-warn">{REPLACED}</p>}
      {src && replaced && !gone && again}
    </figure>
  );
}

/**
 * One screenshot of what was built beside the image of the design it belongs to, and below
 * them what is different. Side by side where there is room, else one at a time in the same
 * place. `choice` is whether it was chosen, null if it cannot be: `{ chosen, moved }`, `moved`
 * is the title of the image it was chosen for before the agent assigned it to this one. It stays
 * whatever happens to the screenshot meanwhile, so that nobody accepts without it unawares. The
 * screenshots of a deviation are loaded together (`wanted`, `onNear`), because all of them
 * have to be on screen before they can be taken.
 */
function Compared({ project, point, deviation, shot, choice, disabled, wanted, onNear, onChoose }) {
  const [ref, near] = useNear();
  useEffect(() => { if (near) onNear(); }, [near]);
  const [side, setSide] = useState(BUILT);
  const [large, setLarge] = useState(null);
  const [ratios, setRatios] = useState({});
  const { path, of, title, note, changed } = shot;
  const sentBy = sentBySaid(shot, deviation);
  const noPlace = noPlaceSaid(shot);
  const { topic, version } = deviation;
  const name = title || 'Result';
  const sides = [
    of && {
      label: version ? `Design, version ${version}` : 'Design', path: of, name,
      gone: goneSaid(version),
    },
    { label: 'Built', path, name },
  ];
  // As high as the higher one of the two needs, within limits: see design.css.
  const known = Object.values(ratios);
  const frame = known.length ? { '--ratio': Math.min(2.4, Math.max(0.55, Math.min(...known))) } : undefined;
  const show = index => (
    <Side project={project} point={point} side={sides[index]} near={near || (index === BUILT && wanted)} usable={index === BUILT ? shot.usable : null} onSeen={index === BUILT ? now => sawImage(project, point, path, now) : undefined} isShown={!of || side === index} onOpen={() => setLarge(index)} onRatio={ratio => setRatios(before => ({ ...before, [index]: ratio }))} />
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
      {!of && <p className="design-hint">{NOT_KNOWN}</p>}
      {noPlace && <p className={changed ? 'design-image-hint is-warn' : 'design-hint'}>{noPlace}</p>}
      {sentBy && <p className="design-hint" data-sent-by>{sentBy}</p>}
      {choice !== null && (
        <Checkbox checked={choice.chosen} disabled={disabled} onChange={event => onChoose(event.target.checked)} label={choice.moved === null ? 'When you update the design, use this screenshot as its new image' : `Chosen for ${choice.moved ? `“${choice.moved}”` : 'another image'}, which it does not belong to any more`} />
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
export const NoScreenshot = ({ point }) => (lacksScreenshot(point) ? <p className="design-hint" data-no-screenshot>{NO_SCREENSHOT}</p> : null);

/** What imagesOf of designAnswers.mjs says, which changes when an image comes on screen or cannot. */
export function useImages(project, point) {
  useSyncExternalStore(onAnswers, answersChanged);
  return imagesOf(project, point);
}

/** What was built and what the design shows, for a deviation (T-543-23). `gone`: nothing can be chosen any more. */
export default function Comparisons({ project, point, gone }) {
  const [wanted, setWanted] = useState(false);
  const { sending } = useSyncExternalStore(onAnswers, () => answerOf(answerId(project, point)));
  const { chosen: images, opened } = useImages(project, point);
  const { deviation } = point;
  const shots = deviation.screenshots || [];
  const choiceOf = ({ path, of, usable }) => {
    const chosen = images.find(image => image.path === path);
    if (!point.accept || gone || !(chosen || (of && (usable || opened.offered.includes(path))))) return null;
    return { chosen: Boolean(chosen), moved: chosen?.moved ? chosen.title || '' : null };
  };
  return shots.map(shot => (
    <Compared
      key={shot.path}
      project={project}
      point={point}
      deviation={deviation}
      shot={shot}
      choice={choiceOf(shot)}
      disabled={Boolean(sending)}
      wanted={wanted}
      onNear={() => setWanted(true)}
      onChoose={wanted => chooseImage(project, point, shot, wanted)}
    />
  ));
}
