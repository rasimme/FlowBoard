import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, ChevronRight, Images, Maximize2 } from 'lucide-react';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import { lacksScreenshot, NO_SCREENSHOT } from '../design/Comparison.jsx';
import { ImageDialog, useNear } from '../design/TopicImage.jsx';
import { ApprovalDialog, OffDialog, useApprovalState } from '../design/Approval.jsx';
import { ASSUMED, ASSUMED_THEN, PointDialog, problemTitle, useAnswer, useLeftAnswers, useReread, useSettled } from '../design/Points.jsx';
import { PrototypeDialog, REPLACED } from '../design/TopicPrototype.jsx';
import { useWaiting } from '../design/Waiting.jsx';
import { StageCompare, useCompared } from './StageCompare.jsx';
import { useAppState } from '../../context/AppStateContext.jsx';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { someUnread, useDesignData, useDesignStamp } from '../../hooks/useDesignData.js';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { useImageSize } from '../../hooks/useImageSize.js';
import { useLastVisit } from '../../hooks/useLastVisit.js';
import { answerId, answerOf, closeAnswer, isOutdated, onAnswers, openAnswer, sendAnswer, showAnswer, typeAnswer } from '../../utils/designAnswers.mjs';
import { limitOf, reportedBy } from '../../utils/designPoints.mjs';
import { aboutSeen, acceptOf, allSeen, alsoSeen, answerText, designListUrl, inPlain, leftSaid, newsSaid, placeAmong, savedSaid, shapeOf, stageOf, statementOf, tapOf, textSeen } from '../../utils/designStage.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { approveTopic } from '../../utils/approvalRequests.mjs';
import { approvalInShort, approvalOf, approvedSaid, IS_OFF, LOOKS_GOOD } from '../../utils/topicApproval.mjs';
import '../../../styles/design.css';
import '../../../styles/design-stage.css';

/**
 * T-557 (D-004): the stage shows the one thing of the design that matters most now, see
 * designStage.mjs. What is answered goes the same way as under Design: one tap through
 * designAnswers.mjs, and everything that needs words or a second look through its dialog.
 */

const KINDS = { question: 'Question', deviation: 'Built differently', assumption: 'Agents assumed' };
const STEADY_MS = 500;
const KEPT_MS = 100; // what was in sight as long as this was painted
const UNKNOWN_MS = 1000; // so long the card waits for the shape of its image
const FADED = 14; // pixels at the end of a part that goes on below, see `is-cut`
const LONG = 300; // characters: such a text may have to scroll, also with the keyboard
const LONG_TITLE = 60; // characters: smaller, so that more of the rest is in sight
const ON_NOTE = 160; // characters that can be read on the note of an assumption

const openTask = id => window.openTaskDetail?.(id, { focus: true });

/**
 * False for a moment after something else came to this place. A second tap was meant for what
 * stood there before.
 */
function useSteady(key) {
  const [steady, setSteady] = useState(null);
  useEffect(() => {
    const timer = setTimeout(() => setSteady(key), STEADY_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return steady === key;
}

const Main = ({ className = '', ...props }) => <Button className={`ds-button is-main ${className}`} {...props} />;
const Other = props => <Button className="ds-button design-outline" variant="secondary" {...props} />;

// What has to be read of the text of the card before one tap saves, see aboutSeen.
const asked = { 'data-asked': '' };
const isAsked = part => part.hasAttribute('data-asked') && Boolean(part.textContent.trim());
const toTop = node => [node, ...node.children].forEach((part) => { part.scrollTop = 0; });
/** The words that make it another text. What else stands there, such as a hint, comes and goes. */
const wordsOf = (node) => {
  const parts = [...node.children].filter(isAsked);
  return (parts.length ? parts : [node]).map(({ textContent }) => textContent).join('\n');
};

/**
 * A part of the card that may have to scroll: `[ref, measured, measure]`. `measured` is null until it was
 * measured, then `{ high, full, read, below, above }`: how high its place is, how high all of it,
 * whether somebody scrolled to its end, and whether there is more below, or above. `parts` says the same of
 * each of its entries, for thenSeen and aboutSeen: one that is folded stays as it was. With `past`, what
 * somebody scrolls past counts as well, however large the steps are. While a dialog lies over it (`away`),
 * nothing is kept for later.
 * `measure('step')` forgets what was read: it was laid out in another way, maybe one nobody saw. What
 * was on screen before stays read. `measure('layout')` forgets that too. Whoever was in the middle of
 * what has to be read begins at its top then: at its end nothing would say what is missing. It begins anew with
 * another text, and with another `id`.
 */
function useScrolls(id, { past = false, away = false } = {}) {
  const [node, ref] = useState(null);
  const [measured, setMeasured] = useState(null);
  const about = useRef(null);
  about.current ??= { said: null, read: false, parts: new Map(), kept: new WeakMap() };
  const keeping = useRef(null);
  const jumped = useRef(false); // the focus went to something further down, and nobody scrolled there
  useEffect(() => () => clearTimeout(keeping.current), []);
  const measure = useCallback((why) => {
    if (!node) return setMeasured(null);
    if (why === 'step' || why === 'layout') about.current = { ...about.current, read: false, parts: new Map() };
    if (why === 'layout') about.current.kept = new WeakMap();
    const { parts: before, kept } = about.current;
    const { clientHeight: high, scrollTop } = node;
    // On a phone nothing is cut, though a place for a finger may be larger than its line.
    const full = getComputedStyle(node).overflowY === 'visible' ? high : node.scrollHeight;
    const below = full - high - scrollTop > 1;
    const above = scrollTop > 1;
    if (scrollTop > 0 && !below && !jumped.current) about.current.read = true;
    const { top } = node.getBoundingClientRect();
    const end = below ? high - FADED : high;
    const look = (part) => {
      const had = before.get(part);
      const box = part.getBoundingClientRect();
      if (!box.height) return had || (isAsked(part) ? { asked: true, high: 0, full: 0, seen: [], read: false } : null);
      // A long text on a phone scrolls in a place of its own.
      const own = part.scrollHeight > part.clientHeight + 1 && getComputedStyle(part).overflowY !== 'visible';
      const all = own ? part.scrollHeight : box.height;
      const at = own ? [part.scrollTop, part.scrollTop + part.clientHeight] : [top - box.top, top + end - box.top];
      const same = had?.full === all; // laid out as before
      // Not only when a scroll is heard: the card can be drawn anew before that.
      const [from, to] = past && same && !jumped.current ? [Math.min(had.at[0], at[0]), Math.max(had.at[1], at[1])] : at;
      const seen = alsoSeen(same ? had.seen : [], all, from, to);
      const read = Boolean(had?.read) || kept.get(part) === part.textContent || allSeen(seen, all);
      // Nobody scrolls in what was not painted.
      if (past && same && read && !had.read && at[0] !== had.at[0]) kept.set(part, part.textContent);
      return { asked: isAsked(part), high: own ? part.clientHeight : high, full: all, seen, read, at, lost: past && !same && !read && at[0] > 1 };
    };
    const parts = new Map([...node.children].map(part => [part, look(part)]));
    if ([...parts.values()].some(part => part?.asked && part.lost)) {
      toTop(node);
      return measure('step');
    }
    about.current.parts = parts;
    clearTimeout(keeping.current);
    if (!away) keeping.current = setTimeout(() => parts.forEach((found, part) => { if (found?.read) kept.set(part, part.textContent); }), KEPT_MS);
    const now = { high, full, read: about.current.read, below, above, parts: [...parts.values()].map(part => part && { ...part, at: undefined, lost: undefined }) };
    return setMeasured(old => (JSON.stringify(old) === JSON.stringify(now) ? old : now));
  }, [node, past, away]);
  // Before it is painted, so that nobody sees or presses what counts for the text before.
  useLayoutEffect(() => {
    const said = node && `${id} ${wordsOf(node)}`;
    if (said === about.current.said) return;
    about.current = { said, read: false, parts: new Map(), kept: new WeakMap() };
    if (node) toTop(node);
    measure();
  });
  useEffect(() => {
    if (!node) return undefined;
    const observer = new ResizeObserver(measure);
    // Its entries as well: they can get higher while their place stays as it is.
    const observe = () => [node, ...node.children].forEach(part => observer.observe(part));
    const parts = new MutationObserver(observe);
    observe();
    parts.observe(node, { childList: true });
    const listen = { passive: true, capture: true }; // also to an entry that scrolls itself
    node.addEventListener('scroll', measure, listen);
    let frame = 0;
    const jump = ({ target }) => {
      if (target === node || isAsked(target)) return;
      jumped.current = true;
      cancelAnimationFrame(frame);
      // The scroll it causes is heard before the second frame.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { jumped.current = false; }); });
    };
    node.addEventListener('focusin', jump);
    return () => {
      cancelAnimationFrame(frame);
      jumped.current = false;
      node.removeEventListener('focusin', jump);
      observer.disconnect();
      parts.disconnect();
      node.removeEventListener('scroll', measure, listen);
    };
  }, [node, measure]);
  return [ref, measured, measure];
}
const scrolling = ([ref, measured], className) => ({ ref, className: `${className}${measured?.below ? ' is-cut' : ''}${measured?.above ? ' is-under' : ''}`, tabIndex: measured && measured.full > measured.high + 1 ? 0 : undefined });

/** Says that there is more, and leads there. With the keyboard the part itself scrolls. */
const Below = ({ measured, of }) => measured?.below && (
  <span className="ds-below"><button type="button" tabIndex={-1} aria-hidden="true" title="Show more" onClick={event => event.currentTarget.closest('.ds-main').querySelector(of).scrollBy({ top: Math.max(24, measured.high - 24) })}><ChevronDown size={14} /></button></span>
);

const STEPS = 5;
const SMALL = 400; // pixels: in such a card the image is not worth it that what follows is cut
/**
 * How much has to give way so that the buttons are in the card: 1 the space around the words, 2 what
 * the image has beyond half of the card, 3 the image, 4 the buttons of the single answers, 5 the
 * title, which gets smaller and then scrolls. `[ref, step]`, the ref is for the part that holds them.
 * It is tried anew in another size, and with another `id`. While that is null nothing is known yet.
 * The first steps, `forThen`, are also taken so that all that follows can be read.
 */
function useRoom(id, forThen) {
  const ref = useRef(null);
  const [size, setSize] = useState('');
  const key = `${size} ${id}`;
  const [found, setFound] = useState({ key, step: 0 });
  const step = found.key === key ? found.step : 0;
  const check = useRef(null);
  check.current = () => {
    const main = ref.current;
    if (!main || id === null) return; // just gone, or not there yet
    const end = main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
    const list = main.querySelector('.ds-then');
    // What follows is worth more than the space around it, and than a very large or a very small image.
    const cut = step < forThen && (step < 2 || main.parentElement.offsetWidth < SMALL) && !main.classList.contains('is-open') && list && list.scrollHeight > list.clientHeight + 1;
    if (cut || (step < STEPS && main.lastElementChild.getBoundingClientRect().bottom > end + 1)) setFound({ key, step: step + 1 });
  };
  useLayoutEffect(() => check.current());
  // Also when a font comes, or an answer is being saved.
  useEffect(() => {
    const card = ref.current.parentElement;
    const observer = new ResizeObserver(() => {
      setSize(`${card.offsetWidth} ${card.offsetHeight}`);
      check.current();
    });
    [card, ...ref.current.children].forEach(part => observer.observe(part));
    return () => observer.disconnect();
  }, [step, id]);
  return [ref, step];
}

const shapes = new Map(); // what is known already, so that whoever comes back sees it at once
/**
 * The shape of the image or the comparison `key`, see shapeOf, and whether the card is `ready`: it
 * waits for the shape, so that nothing in it moves afterwards. But not for long: what is asked
 * is worth more than its image. Without a `key` there is no image. `pending` names what has to
 * come before that is known; the time for both is one.
 */
function useShape(key, found, pending = null) {
  if (key && found) shapes.set(key, found);
  const [late, setLate] = useState(null);
  const known = (key && shapes.get(key)) || null;
  const waits = pending ? !pending.there || (Boolean(key) && !known) : Boolean(key) && !known;
  const about = pending ? pending.of : key;
  useEffect(() => {
    if (!waits) return undefined;
    const timer = setTimeout(() => setLate(about), UNKNOWN_MS);
    return () => clearTimeout(timer);
  }, [about, waits]);
  return { shape: known, ready: !waits || late === about };
}

/**
 * What every state looks like. `image` is `{ topic, path, title, size, replaced }`, or null: then,
 * and if it cannot be shown, the text has the whole width. `note` stands in its place, and so does
 * `compare`, whose shape is `compareShape`; `seenBy` is the useNear of whoever loads that. Where there is no room for it, a link
 * leads there: `without`, `{ words, onClick }`. `then` says what the `actions` do, and stays in
 * sight with them; `thenAt` is its useScrolls, `fold` the button that unfolds the rest of it. `fewer` are the actions where there is no room for all.
 * `pending`, `{ of, there }`, says whether it is known yet if there is an image, see useShape.
 * They are only there while nobody edits the layout. `state` changes with the actions of the same thing, and
 * `away` says that a dialog is open. `actions` can be a function of the useScrolls of the text.
 */
function Card({ project, id = '', state = '', away = false, tone = 'quiet', kind, of = null, pager = null, title, titleRef, onTitle = null, image = null, onImage = null, imageLabel = '', without = { words: 'Show image', onClick: onImage }, note = null, compare = null, compareShape = null, pending = null, seenBy = null, notices = [], then = null, thenAt = [], fold = null, trouble = null, actions = null, fewer = null, editing, children }) {
  const own = useNear();
  const [ref, near] = seenBy || own;
  const shown = useDesignImage(project, { topic: image?.topic, path: image?.path, size: image?.size, replaced: image?.replaced }, near && Boolean(image));
  const about = `${kind} ${title} ${id}`;
  const picture = image && !shown.problem;
  const size = useImageSize(shown.src);
  const pictured = picture ? `${project} ${image.topic} ${image.path}` : compare && `${project} ${id}`;
  const { shape, ready } = useShape(pictured, picture ? size && shapeOf([size]) : compareShape, pending);
  // What moves in the card takes no tap at once either.
  const place = `${about} ${ready}`;
  const layout = `${place} ${shape?.shape} ${state}`; // an image that comes late takes nothing back that was read
  const steady = useSteady(layout);
  const [mainRef, step] = useRoom(ready ? layout : null, compare ? 1 : 3);
  const text = useScrolls(about, { past: true, away });
  // The observers do not hear of a place that got another size and back before it was painted.
  const laid = useRef(null);
  useLayoutEffect(() => {
    let why = laid.current?.layout === layout && laid.current.step === step ? null : 'step';
    if (laid.current?.place !== place) why = 'layout';
    for (const [, , measure] of [text, thenAt]) measure?.(why);
    laid.current = { place, layout, step };
  });
  const bare = step > 2;
  const beside = { className: `ds-picture${shape?.high ? ' is-high' : ''}${step > 1 ? ' is-half' : ''}`, style: shape ? { '--shape': shape.shape } : undefined };
  // A card that waits cannot be seen yet, but the keyboard reaches its buttons.
  const hold = (event) => {
    if (ready && steady) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const said = [image && shown.problem && `The image cannot be shown: ${shown.problem}`, ...notices].filter(Boolean);
  const content = shown.src
    ? <img src={shown.src} alt={image?.title || ''} className={`ds-image${shape?.shape < 1 ? ' is-tall' : ''}`} onError={shown.onDamaged} />
    : <span className="design-image-note" role="status">Loading image…</span>;
  return (
    <div className={`ds-card${ready ? '' : ' is-waiting'}${!picture && note && !bare ? ' has-note' : ''}`} ref={ref} data-ready={ready && steady ? '' : undefined}>
      {picture && !bare && (
        <div {...beside}>
          {onImage && shown.src && !editing
            ? <button type="button" className="ds-picture-open" aria-label={imageLabel} onClick={onImage}>{content}<span className="design-compare-open"><Maximize2 size={14} aria-hidden="true" /></span></button>
            : content}
        </div>
      )}
      {compare && !bare && <div {...beside} className={`${beside.className} is-compare`}>{compare}</div>}
      {!picture && note && !bare && <div className="ds-picture is-note"><div className="ds-note">{note}</div></div>}
      <div className={`ds-main${step ? ' is-tight' : ''}${step === STEPS ? ' is-cramped' : ''}${fold?.open ? ' is-open' : ''}`} ref={mainRef}>
        <div className="ov-whead ds-head">
          <span className={`ds-dot is-${tone}`} aria-hidden="true" />
          <span className="ds-kind">{kind}{of && ` · ${of}`}</span>
          {bare && (picture || compare) && without.onClick && !editing && <button type="button" className="design-link ds-without" title={without.words} onClick={without.onClick}><span>{without.words}</span><Images size={16} aria-hidden="true" /></button>}
          {pager}
        </div>
        <h3 ref={titleRef} tabIndex={-1} className={title.length > LONG_TITLE ? 'is-long' : undefined}>
          {onTitle && !editing ? <button type="button" className="ds-title" title="Open the topic" onClick={onTitle}>{title}</button> : title}
        </h3>
        <div {...scrolling(text, 'ds-text')}>
          {bare && !picture && note && <div className="ds-statement">{note}</div>}
          {children}
          {said.map(words => <p key={words} className="ds-notice">{words}</p>)}
        </div>
        <Below measured={text[1]} of=".ds-text" />
        {then && !editing && <ul {...scrolling(thenAt, 'ds-then')} aria-label="What follows">{then}</ul>}
        {then && !editing && <Below measured={thenAt[1]} of=".ds-then" />}
        {fold && !editing && <button type="button" className="design-link is-quiet ds-fold" aria-expanded={fold.open} onClick={fold.onToggle}>{fold.words}<ChevronDown size={14} aria-hidden="true" /></button>}
        {trouble}
        {actions && !editing && <div className="ds-actions" onClickCapture={hold}>{(step > 3 && fewer) || (typeof actions === 'function' ? actions(text[1]) : actions)}</div>}
      </div>
    </div>
  );
}

/** Long texts can be scrolled with the keyboard. */
const Text = ({ children, length = 0 }) => <div className="ds-about" {...asked} tabIndex={length > LONG ? 0 : undefined}>{children}</div>;
const Markdown = ({ children }) => <Text length={children.length}><MarkdownPreview content={children} links={false} loadImages={false} showHtml /></Text>;

/** What follows from an answer, to be read before it is chosen. Also `folded` it is heard with its button. */
const Then = ({ id, name, recommended = false, folded = false, children }) => <li id={id} hidden={folded} className={recommended ? 'is-recommended' : undefined}><strong>{name}</strong>{recommended && ' (recommended)'}: {children}</li>;

/**
 * Confirms an assumption. As long as a part of it, or of what follows, was not in sight, the button
 * leads there instead. A second tap of that is not meant for what the button says then.
 */
function Confirm({ measured, saving, onConfirm, ...rest }) {
  const readAt = useRef(-STEADY_MS);
  const seen = textSeen(measured);
  const press = (event) => {
    if (seen) {
      if (performance.now() - readAt.current >= STEADY_MS) onConfirm();
      return;
    }
    readAt.current = performance.now();
    const text = event.currentTarget.closest('.ds-main').querySelector('.ds-text');
    // At its end without having been read: the focus led there.
    if (!measured?.below) text.scrollTop = 0;
    else text.scrollBy({ top: Math.max(text.clientHeight / 2, text.clientHeight - 24) });
  };
  let label = seen ? 'Confirm' : 'Read on';
  if (saving) label = 'Saving…';
  return <Main {...rest} onClick={press}>{label}</Main>;
}

/**
 * One thing that waits. `onSent` hears what is on its way, to say later what was saved.
 * `onOpen` opens the dialog of the point, with `true` to write in the field that is open, or with
 * the text that was put there for them, and `away` says that one is open.
 */
function Point({ project, point, steady, onSent, onOpen, onShowImage, away, editing, ...card }) {
  const id = answerId(project, point);
  const compared = useCompared(project, point, away);
  const thenId = useId();
  const thenAt = useScrolls(id, { away });
  const measuredOf = index => thenAt[1]?.parts[index];
  const [unfolded, setUnfolded] = useState(null); // the point for which all that follows is shown
  const all = unfolded === id;
  const toggle = (event) => {
    const list = event.currentTarget.closest('.ds-main').querySelector('.ds-then');
    const first = [...list.children].find(({ hidden }) => hidden);
    // It is measured as it is laid out, and what would lie in sight at the old place never was there.
    if (first && !all) list.scrollTop = 0;
    flushSync(() => setUnfolded(all ? null : id));
    // Where not all of it has room, what is new comes first, without a rest of the line above it.
    if (first && !all) list.scrollTop += first.getBoundingClientRect().top - list.getBoundingClientRect().top - 3;
  };
  const form = useAnswer(id);
  const { type, revision, images = [], moreImages = 0 } = point;
  const { sending, open, problem } = form;
  const unsure = useRef([]); // the requests nobody knew the outcome of before this one
  const problemRef = useRef(null);
  useEffect(() => showAnswer(id), [id]);
  useEffect(() => { unsure.current = []; }, [id]);
  useEffect(() => {
    const request = open.at(-1);
    if (sending) onSent({ id, ...request, again: unsure.current.includes(request) });
    else unsure.current = open;
  }, [form]);

  const begun = Boolean(form.text.trim());
  const outdated = isOutdated(form, point);
  // Only the dialog can say all of it, and what can be done.
  const elsewhere = !sending && (open.length > 0 || begun);
  const own = type === 'assumption' ? 'a decision' : 'an answer';
  let trouble = null;
  if (!sending && problem) trouble = [problemTitle(problem.type), problem.message?.replace(/\.$/, '')].filter(Boolean).join('. ');
  else if (!sending && outdated) trouble = problemTitle('outdated');
  else if (elsewhere) trouble = `You have begun ${own}. It is not saved yet`;
  // The button that was pressed is gone, and the focus with it.
  useEffect(() => {
    if (problem && document.activeElement === document.body) problemRef.current?.focus({ preventScroll: true });
  }, [problem]);

  // Not `disabled`: that would take the focus away while something is saved.
  const waits = { 'aria-disabled': sending ? true : undefined };
  const press = fn => () => { if (steady && !answerOf(id).sending) fn(); };
  // `text` is the useScrolls of the text of the card, see `actions` there.
  const answer = (offered, index, text) => press(() => {
    const { direct, fill } = tapOf(offered, { text, then: measuredOf(index) }, answerOf(id).text);
    const words = answerText(offered);
    if (fill) typeAnswer(project, point, words);
    if (direct) sendAnswer(project, point, 'answer');
    else onOpen(false, fill ? words : null);
  });
  const sent = sending && open.at(-1);
  const image = images[0] || null;
  const more = images.length - 1 + moreImages;
  const goOn = <Main {...waits} onClick={press(() => onOpen(type === 'deviation' && begun))}>{open.length ? 'Look at it' : `Go on with your ${type === 'assumption' ? 'decision' : 'answer'}`}</Main>;
  let title = point.about;
  let note = null;
  let compare = null;
  let then = null;
  let fold = null;
  let content;
  let actions;
  let fewer = null;
  let without; // see Card
  if (type === 'question') {
    const { answers, recommended, lead } = point;
    content = (
      <>
        {lead && <Markdown key={id}>{lead}</Markdown>}
        {recommended && !answers.some(offered => offered.recommended) && <p className="ds-recommended" {...asked}><strong>Recommended:</strong> {recommended}</p>}
        {point.cut && <p className="ds-notice">The text is longer than this. All of it is in the topic.</p>}
      </>
    );
    // As it is saved: the text of an answer is no Markdown any more.
    if (answers.length) then = answers.map(({ name, text, recommended: best }, index) => <Then key={name} id={`${thenId}-${index}`} name={name} recommended={best} folded={!best && !all}>{text}</Then>);
    if (answers.some(offered => !offered.recommended)) fold = answers.some(offered => offered.recommended) ? 'The other answers' : 'What each answer means';
    if (answers.length && !elsewhere) fewer = <Main {...waits} onClick={press(onOpen)}>{sent ? 'Saving…' : 'Answer…'}</Main>;
    actions = elsewhere ? goOn : text => (
      <>
        {answers.map((offered, index) => {
          const Kind = offered.recommended ? Main : Other;
          return (
            <Kind key={offered.name} {...waits} aria-describedby={`${thenId}-${index}`} onClick={answer(offered, index, text)}>
              {sent?.text === answerText(offered) ? 'Saving…' : tapOf(offered, { text, then: measuredOf(index) }).label}{offered.recommended && <span className="sr-only"> (recommended)</span>}
            </Kind>
          );
        })}
        {answers.length ? <Other {...waits} title="Answer in your own words" onClick={press(onOpen)}>Other…</Other> : <Main {...waits} onClick={press(onOpen)}>Answer</Main>}
      </>
    );
  } else if (type === 'assumption') {
    title = 'Is that right?';
    const { text, by } = statementOf(point.said);
    const statement = <MarkdownPreview content={text} links={false} loadImages={false} showHtml />;
    if (!image && text.length <= ON_NOTE) note = statement;
    content = (
      <>
        {!note && <div className="ds-statement" key={id} tabIndex={text.length > LONG ? 0 : undefined}>{statement}</div>}
        <p>{by || ASSUMED} {ASSUMED_THEN}</p>
      </>
    );
    actions = elsewhere ? goOn : measured => (
      <>
        <Confirm key={id} {...waits} measured={measured} saving={sending === 'confirm'} onConfirm={press(() => sendAnswer(project, point, 'confirm'))} />
        <Other {...waits} onClick={press(onOpen)}>Decide differently</Other>
      </>
    );
  } else {
    const { accept, reopen, working, deviation: { note: report, task } } = point;
    const { mode, shot, hints, images: { chosen, opened }, whole, uncovered, more: others } = compared;
    const updateOf = text => acceptOf(point, form.images, { chosen, opened }, { whole, covered: Boolean(shot) && !uncovered, hints: hints.length > 0, text, measured: measuredOf(0) });
    // Never with the field for the other answer, as long as nothing is written in it.
    const look = () => {
      if (form.kind && !begun) closeAnswer(id);
      onOpen();
    };
    const keep = () => {
      openAnswer(project, point, 'reopen');
      onOpen(true);
    };
    const said = [
      // Not where the images have no room, see useRoom.
      mode === 'pair' && whole && !uncovered && !editing && 'Drag the handle all the way to the left to see all of what was built.',
      mode === 'pair' && whole === false && 'You see only the top of the images. Show them large to see the rest.',
      ...hints,
      lacksScreenshot(point) && NO_SCREENSHOT,
      limitOf(point),
      reopen && working && `${task.sharesId ? 'The task' : task.id} is open again already.`,
      reportedBy(point.deviation),
    ].filter(Boolean);
    without = { words: 'Compare images', onClick: press(look) };
    if (mode !== 'none') compare = <StageCompare project={project} point={point} compared={compared} editing={editing} />;
    content = (
      <>
        <Text key={id} length={report?.length}><p className="ds-report">{report || 'The agent did not say what is different.'}</p></Text>
        {shot?.note && mode !== 'none' && <p className="ds-report" {...asked}>{shot.note}</p>}
        {others > 0 && !editing && <button type="button" className="design-link ds-more" onClick={press(look)}>{countOf(others, 'more screenshot')}</button>}
        {said.map(words => <p key={words} className="ds-notice">{words}</p>)}
      </>
    );
    if (elsewhere) actions = goOn;
    else if (!accept && !reopen) actions = <Other {...waits} onClick={press(look)}>Look at it</Other>;
    else {
      const Keep = accept ? Other : Main;
      then = (
        <>
          {accept && <Then id={`${thenId}-accept`} name="Update design">{updateOf().then}</Then>}
          {reopen && <Then id={`${thenId}-reopen`} name="Keep design" folded={accept && !all}>{working ? 'whoever works on the task gets your reason.' : 'the task goes back to work with your reason.'}</Then>}
        </>
      );
      if (accept && reopen) fold = 'If you keep it';
      actions = (text) => {
        const update = accept && updateOf(text);
        return (
          <>
            {accept && <Main {...waits} aria-describedby={`${thenId}-accept`} onClick={press(update.direct ? () => sendAnswer(project, point, 'accept', chosen) : look)}>{sending === 'accept' ? 'Saving…' : update.label}</Main>}
            {reopen && <Keep {...waits} aria-describedby={`${thenId}-reopen`} onClick={press(keep)}>{working ? 'Keep design' : 'Keep design, reopen task'}</Keep>}
          </>
        );
      };
    }
  }
  return (
    <Card
      {...card}
      id={id}
      state={elsewhere}
      away={away}
      project={project}
      editing={editing}
      tone="waits"
      kind={KINDS[type]}
      of={point.topicTitle || point.topic}
      title={title}
      onTitle={revision ? card.onTitle : null}
      image={type === 'deviation' ? null : image}
      onImage={() => onShowImage(image)}
      imageLabel={`Show ${image?.title} large`}
      note={note}
      compare={compare}
      compareShape={compared.shape}
      seenBy={compared.seenBy}
      without={without}
      then={then}
      thenAt={thenAt}
      fold={fold && { words: fold, open: all, onToggle: toggle }}
      trouble={trouble && <p className="ds-trouble" role={problem ? 'alert' : undefined} ref={problemRef} tabIndex={-1}>{trouble}.</p>}
      actions={actions}
      fewer={fewer}
    >
      {content}
      {more > 0 && type !== 'deviation' && image && !editing && <button type="button" className="design-link ds-more" onClick={press(onOpen)}>{countOf(more, 'more image')}</button>}
    </Card>
  );
}

/**
 * T-576: a topic that was compared as a whole and waits for its approval. One tap approves it
 * once everything was in sight that goes with it; until then the button leads to a dialog that
 * has room for that. `onLook` opens it, `onOff` the one for what is wrong.
 */
function Approve({ project, topic, steady, onApproved, onLook, onOff, editing, ...card }) {
  const said = approvalOf(topic);
  const { sending, problem } = useApprovalState(project, topic.id);
  const problemRef = useRef(null);
  useEffect(() => {
    if (problem && document.activeElement === document.body) problemRef.current?.focus({ preventScroll: true });
  }, [problem]);
  const waits = { 'aria-disabled': sending ? true : undefined };
  const press = fn => () => { if (steady && !sending) fn(); };
  const approve = async () => {
    const answer = await approveTopic(project, topic);
    if (answer) onApproved(answer);
  };
  const sentences = approvalInShort(said);
  return (
    <Card
      {...card}
      project={project}
      editing={editing}
      tone="waits"
      kind={said.head}
      of={topic.title}
      title="Does the result look good?"
      trouble={problem && <p className="ds-trouble" role="alert" ref={problemRef} tabIndex={-1}>{problem.title}. {problem.text}</p>}
      actions={(text) => {
        const seen = aboutSeen(text);
        return (
          <>
            <Main {...waits} onClick={press(seen ? approve : onLook)}>{sending === 'approve' ? 'Saving…' : `${LOOKS_GOOD}${seen ? '' : '…'}`}</Main>
            {said.sendBack.length > 0 && <Other {...waits} onClick={press(onOff)}>{IS_OFF}</Other>}
          </>
        );
      }}
    >
      {sentences.map(sentence => <p key={sentence} {...asked}>{sentence}</p>)}
      {said.note && <p className="ds-report" {...asked}>{said.note}</p>}
    </Card>
  );
}

/** A topic with news. Which parts changed says the comparison of its versions. */
function News({ project, news, topic, onOpen, onShowImage, ...card }) {
  const { topic: id, from, to, isNew, goal } = news;
  const url = isNew ? null : `/api/projects/${project}/design/${encodeURIComponent(id)}/changes?from=${from}&to=${to}`;
  const { data, error } = useDesignData(url);
  const { label, text, image } = newsSaid(news, data, topic);
  return (
    <Card
      {...card}
      project={project}
      tone="new"
      kind="New since your last visit"
      of={label}
      title={news.topicTitle}
      onTitle={onOpen}
      image={image}
      pending={url && { of: url, there: Boolean(data || error) }}
      onImage={() => onShowImage(image)}
      imageLabel={`Show ${image?.title} large`}
      actions={<Main onClick={onOpen}>Take a look</Main>}
    >
      {isNew ? goal && <Markdown>{goal}</Markdown> : <p>{text || (error ? 'What changed cannot be shown here.' : '')}</p>}
    </Card>
  );
}

function Stage({ project, editing, name }) {
  const { openDesign, showTopic, watchDesign } = useDashboard();
  const visit = useLastVisit(project);
  const { data, error, reload } = useDesignData(visit && designListUrl(project, visit.since), { unfinished: someUnread, stamp: useDesignStamp(project) });
  useEffect(() => watchDesign(), [watchDesign]);
  const waiting = useWaiting(project, data);
  const left = useLeftAnswers(project, waiting.isThere);
  const stage = useMemo(() => stageOf(data), [data]);

  // What was settled is in the list until that is read again.
  const [settled, setSettled] = useState({ data: null, ids: [] });
  const items = settled.data === data ? stage.items.filter(({ id }) => !settled.ids.includes(id)) : stage.items;
  const [chosen, setChosen] = useState(null);
  const { item, place, next } = placeAmong(items, chosen);
  // It stays while somebody looks at it, also if something comes before it.
  useEffect(() => { if (item) setChosen(item.id); }, [item?.id]);

  const [saved, setSaved] = useState(null); // what was just settled here: { point, text }
  const [dialog, setDialog] = useState(null); // the point whose dialog is open
  const [inField, setInField] = useState(false); // it was opened to write in its field
  const opener = useRef(null);
  // An answer that was only put in the field, and that nobody has changed or sent, was not begun:
  // it goes with the dialog, however that is left.
  const filled = useRef(null);
  useEffect(() => onAnswers(() => {
    // Whoever changed it has written, also if it says the same again later.
    if (filled.current && answerOf(filled.current.id).text !== filled.current.text) filled.current = null;
  }), []);
  useEffect(() => (dialog ? () => {
    if (!filled.current) return;
    const { id, text } = filled.current;
    filled.current = null;
    const form = answerOf(id);
    if (form.text === text && !form.sending && !form.open.length && !form.problem) closeAnswer(id);
  } : undefined), [dialog]);
  const openDialog = (write = false, text = null) => {
    opener.current = document.activeElement;
    filled.current = text === null ? null : { id: answerId(project, item), text };
    setDialog(item);
    setInField(write);
  };
  // A dialog that begins in its field does not know where somebody came from.
  const closeDialog = useCallback(() => {
    setDialog(null);
    setApproving(null);
    setTimeout(() => {
      if (document.activeElement === document.body) (opener.current?.closest('.ds button') ? opener.current : titleRef.current)?.focus({ preventScroll: true });
    }, 0);
  }, []);
  const [large, setLarge] = useState(null); // the image that is shown large
  const [running, setRunning] = useState(null); // the prototype that is open
  const [approving, setApproving] = useState(null); // `{ id, dialog }`, a topic: `look` or `off`
  const [paged, setPaged] = useState(false);
  const sent = useRef(null);
  const root = useRef(null);
  const titleRef = useRef(null);
  const savedRef = useRef(null);
  const toTitle = useRef(false);
  const steady = useSteady(saved ? `${saved.point.id} saved` : item && `${item.id} ${item.basis}`); // another text of the same point is something else

  useSettled(project, (topic, key) => {
    const id = `${topic} ${key}`;
    if (!answerOf(answerId(project, { topic, key })).problem) {
      setSettled(before => ({ data, ids: before.data === data ? [...before.ids, id] : [id] }));
      const point = [item, dialog].find(shown => shown && `${shown.topic} ${shown.key}` === id);
      const request = sent.current?.id === answerId(project, { topic, key }) ? sent.current : null;
      if (point) setSaved({ point, text: savedSaid(point, request) });
    }
    reload();
  });
  useReread(project, reload);

  // The buttons are gone after an answer, and the focus with them. Whoever is elsewhere by now stays there.
  useEffect(() => {
    const here = document.activeElement === document.body || root.current.contains(document.activeElement);
    if (saved && here) savedRef.current?.focus({ preventScroll: true });
    else if (!saved && toTitle.current) titleRef.current?.focus({ preventScroll: true });
    toTitle.current = false;
  }, [saved]);
  const goOn = () => {
    if (!steady) return;
    toTitle.current = true;
    setSaved(null);
  };
  const page = () => {
    setChosen(next);
    setPaged(true);
  };
  const onSent = useCallback((request) => { sent.current = request; }, []);
  const toTopic = (...where) => showTopic(project, ...where);
  // As it is now, while its dialog is open.
  const approved = approving && data?.topics.find(({ id }) => id === approving.id);
  const openApproval = (dialogOf) => {
    opener.current = document.activeElement;
    setApproving({ id: item.topic, dialog: dialogOf });
  };
  const onApproved = (topic, answer) => {
    const id = `${topic.id} approval`;
    setApproving(null);
    setSettled(before => ({ data, ids: before.data === data ? [...before.ids, id] : [id] }));
    setSaved({ point: { id, topic: topic.id, topicTitle: topic.title, about: topic.title, revision: topic.revision }, text: approvedSaid(topic.title, answer) });
  };
  const topics = () => openDesign();

  const known = !stage.unread.length && !stage.problem && !left.length;
  const notices = [
    stage.unread.length > 0 && `${countOf(stage.unread.length, 'topic')} could not be read: ${stage.unread.map(({ title }) => title).join(', ')}. Something may wait there.`,
    stage.problem && `${stage.problem}.`,
    leftSaid(left),
    data && error && `This may be out of date: ${error.message}`,
  ].filter(Boolean);
  const pager = place && !editing
    ? <button type="button" className="ds-pager" aria-label={`${place}, show the next one`} onClick={page}>{place}<ChevronRight size={14} aria-hidden="true" /></button>
    : place && <span className="ds-pager">{place}</span>;
  const card = { project, editing, titleRef, notices };

  let content;
  if (saved) {
    const { point, text } = saved;
    content = (
      <Card {...card} tone="new" kind="Saved" of={point.topicTitle || point.topic} title={inPlain(statementOf(point.about).text)} onTitle={point.revision ? () => toTopic(point.topic) : null} actions={<Main onClick={goOn}>{stage.kind === 'waiting' && items.length ? 'Next' : 'Done'}</Main>}>
        <p ref={savedRef} tabIndex={-1} role="status" className="ds-saved">{text}</p>
      </Card>
    );
  } else if (!data) {
    content = error
      ? <Card {...card} kind={name} title="The design cannot be shown" actions={<Other onClick={reload}>Try again</Other>}><p>{error.message}</p></Card>
      : <Card {...card} kind={name} title="Loading…" />;
  } else if (stage.kind && !item) {
    // Everything known was settled here. What comes after it says the next answer.
    content = <Card {...card} kind={name} title={error ? 'What comes next cannot be loaded' : 'Loading…'} actions={error && <Other onClick={reload}>Try again</Other>} />;
  } else if (item?.type === 'approval') {
    content = <Approve {...card} key={item.id} id={`${item.id} ${item.basis}`} pager={pager} topic={item.entry} steady={steady} onApproved={answer => onApproved(item.entry, answer)} onLook={() => openApproval('look')} onOff={() => openApproval('off')} away={Boolean(approving)} onTitle={() => toTopic(item.topic)} />;
  } else if (stage.kind === 'waiting') {
    const element = { question: item.target, assumption: 'assumptions', deviation: item.deviation?.element || null }[item.type];
    content = <Point {...card} pager={pager} point={item} steady={steady} onSent={onSent} onOpen={openDialog} away={Boolean(dialog)} onShowImage={setLarge} onTitle={() => toTopic(item.topic, element)} />;
  } else if (stage.kind === 'news') {
    content = <News {...card} pager={pager} news={item} topic={data.topics.find(({ id }) => id === item.topic)} onOpen={() => toTopic(item.topic)} onShowImage={setLarge} />;
  } else if (stage.kind === 'prototype') {
    const run = () => setRunning(item);
    content = (
      <Card {...card} kind={known ? 'Nothing waits for you' : 'Latest prototype'} title={item.title} onTitle={() => toTopic(item.topic)} image={item.preview} onImage={run} without={{}} imageLabel={`Open the prototype of ${item.title}`} notices={[...notices, item.replaced && REPLACED].filter(Boolean)} actions={<Main onClick={run}>Try it</Main>}>
        <p>The latest prototype, in “{item.topicTitle}”.</p>
      </Card>
    );
  } else {
    const none = !data.topics.length && known;
    let title = known ? 'Nothing waits for you' : 'Nothing known is waiting';
    if (none) title = 'No design topics yet';
    content = (
      <Card {...card} kind={name} title={title} actions={!known && <Other onClick={topics}>Open Design</Other>}>
        {known && <p>{none ? 'A topic says what an area of the project should be in the end. Questions about it show up here.' : 'Questions, assumptions and news about your design topics show up here.'}</p>}
      </Card>
    );
  }
  return (
    <div ref={root} className="ds" data-stage={saved ? 'saved' : (data && (item?.type || (stage.kind ? 'loading' : 'quiet'))) || (error ? 'error' : 'loading')} data-steady={steady ? '' : undefined}>
      {content}
      {/* The pager keeps the focus, so somebody has to hear what came. */}
      <p className="sr-only" role="status">{paged && item && !saved ? [place, inPlain(statementOf(item.about || item.title || item.topicTitle).text)].filter(Boolean).join(': ') : ''}</p>
      {dialog && (
        <PointDialog
          key={dialog.id}
          project={project}
          chosen={dialog}
          points={stage.kind === 'waiting' ? stage.items : []}
          isThere={waiting.isThere}
          inField={inField}
          onOpenTopic={toTopic}
          onOpenTask={openTask}
          onClose={closeDialog}
        />
      )}
      {approved && approving.dialog === 'look' && (
        <ApprovalDialog
          project={project}
          topic={approved}
          onOff={() => setApproving({ ...approving, dialog: 'off' })}
          onApproved={answer => onApproved(approved, answer)}
          onOpenTopic={() => { setApproving(null); toTopic(approved.id); }}
          onClose={closeDialog}
        />
      )}
      {approved && approving.dialog === 'off' && <OffDialog project={project} topic={approved} onClose={closeDialog} />}
      {large && <ImageDialog project={project} topic={large.topic} image={{ ...large, name: large.title }} onClose={() => setLarge(null)} />}
      {running && <PrototypeDialog project={project} topic={running.topic} prototype={running} onClose={() => setRunning(null)} />}
    </div>
  );
}

export function DesignStageWidget({ widget, editing }) {
  const { state } = useAppState();
  const project = state?.viewedProject;
  const name = widget?.title || 'Design';
  return (
    <section className="ov-widget is-stage" aria-label={name}>
      {project && <Stage key={project} project={project} editing={Boolean(editing)} name={name} />}
    </section>
  );
}
