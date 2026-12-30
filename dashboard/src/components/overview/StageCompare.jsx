import { useEffect, useRef, useState } from 'react';
import { ChevronsLeftRight, Maximize2 } from 'lucide-react';
import { goneSaid, lacksScreenshot, NO_SCREENSHOT, NOT_KNOWN, noPlaceSaid, REPLACED, sentBySaid, useImages } from '../design/Comparison.jsx';
import { ImageDialog, useNear } from '../design/TopicImage.jsx';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { useImageSize } from '../../hooks/useImageSize.js';
import { answerId, openImages, roundOf, sawImage } from '../../utils/designAnswers.mjs';
import { limitOf, reportedBy } from '../../utils/designPoints.mjs';
import { shapeOf } from '../../utils/designStage.mjs';

/**
 * T-557 (D-004): the design and what was built on top of each other, with a handle between
 * them. What was seen here counts as in the comparison under Design, see designAnswers.mjs.
 */

const NARROWEST = 0.56; // of the place, for images that are higher than wide
const NEARLY = 0.9; // of the place beside the text, which is as wide as they need: narrower only if that shows all of them
const LOWEST = 110; // pixels: a flat image leaves room for the names below it
const LOWEST_BESIDE = 84; // where the image is small, there is less of that
const STEPS = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -20, PageUp: 20, Home: -100, End: 100 };
const UNCOVERED = 10; // percent of what was built that the design may still cover once somebody has looked at it
const within = value => Math.min(100, Math.max(0, value));

/**
 * The screenshot of a deviation the stage shows, and its image of the design. The first pair
 * that can be used and shown; without one what there is of the first screenshot. `mode` is
 * `pair`, `design` or `built` if only that one can be shown, `loading`, or `none`. `hints` say
 * why there is no pair, or why the screenshot cannot be taken as it is. `shape` is that of what
 * is shown, see shapeOf. `images` is that of imagesOf. While a dialog is open (`away`), nothing here counts as seen.
 */
export function useCompared(project, point, away) {
  const seenBy = useNear();
  const [, near] = seenBy;
  const id = answerId(project, point);
  const openedFor = useRef(null);
  if (openedFor.current !== id) { // once, before anything of it is shown
    openedFor.current = id;
    if (point.deviation) openImages(project, point);
  }
  const images = useImages(project, point);
  const { screenshots: shots = [], version = null } = point.deviation || {};
  const [failed, setFailed] = useState({});
  const keyOf = shot => JSON.stringify([id, shot.of, shot.path, shot.usable, roundOf(project, point, shot.path)]);
  const pairs = shots.filter(({ of }) => of !== null);
  const left = [...pairs.filter(({ usable }) => usable), ...pairs.filter(({ usable }) => !usable)].filter(shot => !failed[keyOf(shot)]);
  const shot = left[0] || shots[0] || null;
  const read = { topic: point.topic, size: null };
  const named = (image, path) => ({ ...image, file: `${path} ${image.sha256}` });
  const design = named(useDesignImage(project, { ...read, path: shot?.of, replaced: null, round: shot?.of ? roundOf(project, point, shot.of) : 0 }, near && Boolean(shot?.of)), shot?.of);
  const built = named(useDesignImage(project, { ...read, path: shot?.path, replaced: shot?.usable, round: shot ? roundOf(project, point, shot.path) : 0 }, near && Boolean(shot)), shot?.path);
  const [drawn, setDrawn] = useState({}); // the images that are on screen, by file: height for each pixel of width
  const [whole, setWhole] = useState(null);
  const [uncovered, setUncovered] = useState(false); // the handle was far enough to the left to see what was built

  let noDesign = null;
  if (shot && !shot.of) noDesign = NOT_KNOWN;
  else if (design.problem) noDesign = `The image of the design cannot be shown: ${design.problem}`;
  else if (design.src && design.replaced) noDesign = goneSaid(version);
  let noBuilt = null;
  if (built.problem) noBuilt = `The screenshot cannot be shown: ${built.problem}`;
  else if (built.src && built.replaced) noBuilt = REPLACED;
  const another = Boolean(noDesign || noBuilt) && left.length > 1;
  let mode = 'none';
  if (shot) {
    const [hasDesign, hasBuilt] = [design.src && !noDesign, built.src && !noBuilt];
    if (another || !(hasDesign || noDesign) || !(hasBuilt || noBuilt)) mode = 'loading';
    else if (hasDesign && hasBuilt) mode = 'pair';
    else if (hasDesign || hasBuilt) mode = hasDesign ? 'design' : 'built';
  }
  useEffect(() => { if (another) setFailed(before => ({ ...before, [keyOf(shot)]: true })); }, [another]);

  const sizes = { design: useImageSize(design.src), built: useImageSize(built.src) };
  const shape = shapeOf({ pair: [sizes.design, sizes.built], design: [sizes.design], built: [sizes.built] }[mode] || []);

  // After each time it was loaded, also if it is the same image or problem again.
  useEffect(() => {
    if (!shot || away) return;
    let now = null;
    if (built.problem) now = { wrong: 'failed' };
    else if (built.src && built.replaced) now = { wrong: 'replaced' };
    else if (built.src && drawn[built.file]) now = built.sha256 ? { sha256: built.sha256 } : { wrong: 'failed' };
    if (now) sawImage(project, point, shot.path, now);
  }, [id, shot?.path, built.loaded, Boolean(drawn[built.file]), away]);

  const onDrawn = ({ file }, { naturalWidth, naturalHeight }) => setDrawn(before => (before[file] ? before : { ...before, [file]: naturalHeight / naturalWidth }));
  const hints = shot && mode !== 'loading' ? [noDesign, noBuilt, noPlaceSaid(shot), sentBySaid(shot, point.deviation)].filter(Boolean) : [];
  return { seenBy, id, mode, shape, shot, design, built, drawn, onDrawn, whole, setWhole, uncovered, setUncovered, hints, images, more: shots.length - 1, version };
}

/** What is to be said about a deviation beside its report, a sentence each. `still` while the layout is edited. */
export function comparedSaid(point, { mode, whole, uncovered, hints }, still = false) {
  const { deviation, reopen, working } = point;
  return [
    // Not where the images have no room, see useRoom of DesignStage.jsx.
    mode === 'pair' && whole && !uncovered && !still && 'Drag the handle all the way to the left to see all of what was built.',
    mode === 'pair' && whole === false && 'You see only the top of the images. Show them large to see the rest.',
    ...hints,
    lacksScreenshot(point) && NO_SCREENSHOT,
    limitOf(point),
    reopen && working && `${deviation.task.sharesId ? 'The task' : deviation.task.id} is open again already.`,
    reportedBy(deviation),
  ].filter(Boolean);
}

/** One image on the paper, as wide as it is. */
const Sheet = ({ side, name, image, onDrawn }) => (
  <div className={`ds-sheet is-${side}`}>
    <img src={image.src} alt={`${name}, ${side}`} draggable={false} onLoad={({ currentTarget }) => onDrawn(image, currentTarget)} onError={image.onDamaged} />
    <Tag side={side} />
  </div>
);
const Tag = ({ side }) => <span className={`ds-tag is-${side}`} aria-hidden="true">{side === 'design' ? 'Design' : 'Built'}</span>;

/**
 * Both images as wide as each other, from the top: a lower one ends where it ends. They get
 * narrower until all of the higher one can be seen, but not too narrow to compare them.
 * `still` while the layout is edited.
 */
function Slider({ name, design, built, drawn, onDrawn, onWhole, onUncovered, still }) {
  const frame = useRef(null);
  const handle = useRef(null);
  const drag = useRef(null);
  const [space, setSpace] = useState(null);
  const [at, setAt] = useState(50);
  useEffect(() => {
    const observer = new ResizeObserver(([{ target, contentRect: { width, height } }]) => setSpace({ width, height, beside: Boolean(getComputedStyle(target).getPropertyValue('--beside')) }));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  const ratios = [drawn[design.file], drawn[built.file]];
  const ready = Boolean(space && ratios.every(Boolean));
  const highest = Math.max(...ratios);
  const least = space?.beside && space.height / highest < space.width * NEARLY ? 1 : NARROWEST;
  const width = ready ? Math.min(space.width, Math.max(space.width * least, space.height / highest)) : space?.width;
  const whole = ready ? width * highest <= space.height + 1 : null;
  useEffect(() => { onWhole(whole); }, [whole]);
  // Of images that are cut off only the top was uncovered.
  useEffect(() => { if (whole && at <= UNCOVERED) onUncovered(true); }, [whole, at]);
  useEffect(() => () => {
    onWhole(null);
    onUncovered(false);
  }, []);

  const moveTo = ({ clientX, currentTarget }) => {
    const { left, width: wide } = currentTarget.getBoundingClientRect();
    setAt(Math.round(within(((clientX - left) / wide) * 100)));
  };
  // A finger that goes up or down scrolls the page (`touch-action`), so nothing moves before it goes sideways.
  const down = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    drag.current = { x: event.clientX, from: at, moved: event.pointerType === 'mouse' };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (!drag.current.moved) return;
    event.preventDefault();
    handle.current.focus({ preventScroll: true });
    moveTo(event);
  };
  const move = (event) => {
    if (!drag.current) return;
    drag.current.moved ||= Math.abs(event.clientX - drag.current.x) > 4;
    if (drag.current.moved) moveTo(event);
  };
  const up = (event) => {
    if (drag.current && !drag.current.moved) moveTo(event); // a tap
    drag.current = null;
  };
  // The browser scrolls the page after all.
  const cancel = () => {
    if (drag.current) setAt(drag.current.from);
    drag.current = null;
  };
  const press = (event) => {
    if (!Object.hasOwn(STEPS, event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setAt(before => within(before + STEPS[event.key]));
  };
  const pointer = still ? {} : { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel };
  const sheet = { name, onDrawn };
  return (
    <div className="ds-compare" ref={frame}>
      <div className={`ds-paper${ready ? '' : ' is-loading'}${ready && width < space.width ? ' is-narrow' : ''}`} style={{ width, height: ready ? Math.min(space.height, Math.max(space.beside ? LOWEST_BESIDE : LOWEST, width * highest)) : undefined, '--at': `${at}%` }} {...pointer}>
        <Sheet side="design" image={design} {...sheet} />
        <Sheet side="built" image={built} {...sheet} />
        <span className="ds-line" aria-hidden="true" />
        <span
          ref={handle}
          className="ds-handle"
          role="slider"
          tabIndex={still ? undefined : 0}
          aria-label={`Compare design and built: ${name}`}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={at}
          aria-valuetext={`${at} percent design, ${100 - at} percent built`}
          aria-disabled={still || undefined}
          onKeyDown={still ? undefined : press}
        >
          <ChevronsLeftRight size={18} aria-hidden="true" />
        </span>
      </div>
      {!ready && <span className="design-image-note" role="status">Loading image…</span>}
    </div>
  );
}

/** What of useCompared can be seen, in the place of the image. */
export function StageCompare({ project, point, compared, editing }) {
  const [large, setLarge] = useState(null); // the side that is shown first
  const { id, mode, shot, design, built, drawn, onDrawn, whole, setWhole, uncovered, setUncovered, version } = compared;
  const name = shot.title || 'Result';
  const sides = [{ label: version ? `Design, version ${version}` : 'Design', path: shot.of, name }, { label: 'Built', path: shot.path, name }];
  const alone = mode === 'pair' ? null : { design, built }[mode];
  const open = label => (
    <button type="button" className="design-compare-open ds-large" aria-label={label} title="Show large" onClick={() => setLarge(mode === 'design' ? 0 : 1)}><Maximize2 size={14} aria-hidden="true" /></button>
  );
  return (
    <>
      {mode === 'loading' && <span className="design-image-note" role="status">Loading image…</span>}
      {mode === 'pair' && <Slider key={`${id} ${shot.path}`} name={name} design={design} built={built} drawn={drawn} onDrawn={onDrawn} onWhole={setWhole} onUncovered={setUncovered} still={editing} />}
      {/* Here it is in sight also where the text has little room. */}
      {mode === 'pair' && whole && !uncovered && !editing && <span className="ds-tag is-hint" aria-hidden="true">Drag to compare</span>}
      {alone && (
        <>
          <img src={alone.src} alt={`${name}, ${mode}`} className={`ds-image${drawn[alone.file] > 1 ? ' is-tall' : ''}`} onLoad={({ currentTarget }) => onDrawn(alone, currentTarget)} onError={alone.onDamaged} />
          <Tag side={mode} />
        </>
      )}
      {mode !== 'loading' && !editing && open(mode === 'pair' ? `Show both images of ${name} large` : `Show ${name}, ${mode}, large`)}
      {large !== null && (
        <ImageDialog
          project={project}
          topic={point.topic}
          image={mode === 'pair' ? sides[0] : sides[large]}
          other={mode === 'pair' ? sides[1] : null}
          start={mode === 'pair' ? large : 0}
          onClose={() => setLarge(null)}
        />
      )}
    </>
  );
}
