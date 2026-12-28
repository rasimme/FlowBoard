import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Maximize2 } from 'lucide-react';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import { lacksScreenshot, NO_SCREENSHOT } from '../design/Comparison.jsx';
import { ImageDialog, useNear } from '../design/TopicImage.jsx';
import { ASSUMED, ASSUMED_THEN, PointDialog, problemTitle, useAnswer, useReread, useSettled } from '../design/Points.jsx';
import { PrototypeDialog, REPLACED } from '../design/TopicPrototype.jsx';
import { useWaiting } from '../design/Waiting.jsx';
import { StageCompare, useCompared } from './StageCompare.jsx';
import { useAppState } from '../../context/AppStateContext.jsx';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { someUnread, useDesignData, useDesignStamp } from '../../hooks/useDesignData.js';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { useLastVisit } from '../../hooks/useLastVisit.js';
import { answerId, answerOf, closeAnswer, isOutdated, openAnswer, sendAnswer, showAnswer, typeAnswer } from '../../utils/designAnswers.mjs';
import { limitOf, reportedBy } from '../../utils/designPoints.mjs';
import { acceptOf, answerText, designListUrl, inPlain, newsSaid, placeAmong, savedSaid, stageOf, statementOf, tapOf, textSeen } from '../../utils/designStage.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import '../../../styles/design.css';
import '../../../styles/design-stage.css';

/**
 * T-557 (D-004): the stage shows the one thing of the design that matters most now, see
 * designStage.mjs. What is answered goes the same way as under Design: one tap through
 * designAnswers.mjs, and everything that needs words or a second look through its dialog.
 */

const KINDS = { question: 'Question', deviation: 'Built differently', assumption: 'Agents assumed' };
const STEADY_MS = 500;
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

/**
 * A part of the card that may have to scroll: `[ref, measured]`. `measured` is null until it was
 * measured, then `{ high, full, read, below }`: how high its place is, how high all of it,
 * whether somebody scrolled to its end, and whether there is more below. It begins anew with
 * another text, and with another `id`.
 */
function useScrolls(id) {
  const [node, ref] = useState(null);
  const [measured, setMeasured] = useState(null);
  const about = useRef({ said: null, read: false });
  const measure = useCallback(() => {
    if (!node) return setMeasured(null);
    const { clientHeight: high, scrollTop } = node;
    // On a phone nothing is cut, though a place for a finger may be larger than its line.
    const full = getComputedStyle(node).overflowY === 'visible' ? high : node.scrollHeight;
    const below = full - high - scrollTop > 1;
    if (scrollTop > 0 && !below) about.current.read = true;
    const now = { high, full, read: about.current.read, below };
    return setMeasured(before => (before && Object.keys(now).every(key => before[key] === now[key]) ? before : now));
  }, [node]);
  // Before it is painted, so that nobody sees or presses what counts for the text before.
  useLayoutEffect(() => {
    const said = node && `${id} ${node.textContent}`;
    if (said === about.current.said) return;
    about.current = { said, read: false };
    if (node) node.scrollTop = 0;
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
    node.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      parts.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, [node, measure]);
  return [ref, measured];
}
const scrolling = ([ref, measured], className) => ({ ref, className: `${className}${measured?.below ? ' is-cut' : ''}`, tabIndex: measured && measured.full > measured.high + 1 ? 0 : undefined });

/** Says that there is more, and leads there. With the keyboard the part itself scrolls. */
const Below = ({ measured, of }) => measured?.below && (
  <span className="ds-below"><button type="button" tabIndex={-1} aria-hidden="true" title="Show more" onClick={event => event.currentTarget.closest('.ds-main').querySelector(of).scrollBy({ top: Math.max(24, measured.high - 24) })}><ChevronDown size={14} /></button></span>
);

const STEPS = 3;
/**
 * How much has to give way so that the buttons are in the card: 1 the image, 2 the buttons of the
 * single answers, 3 the title, which gets smaller and then scrolls. `[ref, step]`, the ref is for the part that holds them.
 * It is tried anew in another size, and with another `id`.
 */
function useRoom(id) {
  const ref = useRef(null);
  const [size, setSize] = useState('');
  const key = `${size} ${id}`;
  const [found, setFound] = useState({ key, step: 0 });
  const step = found.key === key ? found.step : 0;
  const check = useRef(null);
  check.current = () => {
    const main = ref.current;
    if (!main) return; // just gone
    const end = main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
    if (step < STEPS && main.lastElementChild.getBoundingClientRect().bottom > end + 1) setFound({ key, step: step + 1 });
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

/**
 * What every state looks like. `image` is `{ topic, path, title, size, replaced }`, or null: then,
 * and if it cannot be shown, the text has the whole width. `note` stands in its place, and so does
 * `compare`; `seenBy` is the useNear of whoever loads that. Where there is no room for it, a link
 * leads there: `without`, `{ words, onClick }`. `then` says what the `actions` do, and stays in
 * sight with them; `thenAt` is its useScrolls. `fewer` are the actions where there is no room for all.
 * They are only there while nobody edits the layout. `actions` can be a function of the useScrolls of the text.
 */
function Card({ project, id = '', tone = 'quiet', kind, of = null, pager = null, title, titleRef, onTitle = null, image = null, onImage = null, imageLabel = '', without = { words: 'Show image', onClick: onImage }, note = null, compare = null, seenBy = null, notices = [], then = null, thenAt = [], trouble = null, actions = null, fewer = null, editing, children }) {
  const own = useNear();
  const [ref, near] = seenBy || own;
  const shown = useDesignImage(project, { topic: image?.topic, path: image?.path, size: image?.size, replaced: image?.replaced }, near && Boolean(image));
  const [shape, setShape] = useState('');
  const about = `${kind} ${title} ${id}`;
  const [mainRef, step] = useRoom(about);
  const text = useScrolls(about);
  const picture = image && !shown.problem;
  const bare = step > 0;
  const measure = ({ currentTarget: { naturalWidth, naturalHeight } }) => setShape(naturalHeight > naturalWidth ? ' is-tall' : '');
  const said = [image && shown.problem && `The image cannot be shown: ${shown.problem}`, ...notices].filter(Boolean);
  const content = shown.src
    ? <img src={shown.src} alt={image?.title || ''} className={`ds-image${shape}`} onLoad={measure} onError={shown.onDamaged} />
    : <span className="design-image-note" role="status">Loading image…</span>;
  return (
    <div className="ds-card" ref={ref}>
      {picture && !bare && (
        <div className="ds-picture">
          {onImage && shown.src && !editing
            ? <button type="button" className="ds-picture-open" aria-label={imageLabel} onClick={onImage}>{content}<span className="design-compare-open"><Maximize2 size={14} aria-hidden="true" /></span></button>
            : content}
        </div>
      )}
      {compare && !bare && <div className="ds-picture is-compare">{compare}</div>}
      {!picture && note && !bare && <div className="ds-picture is-note"><div className="ds-note">{note}</div></div>}
      <div className={`ds-main${step === STEPS ? ' is-cramped' : ''}`} ref={mainRef}>
        <div className="ov-whead ds-head">
          <span className={`ds-dot is-${tone}`} aria-hidden="true" />
          <span className="ds-kind">{kind}{of && ` · ${of}`}</span>
          {bare && (picture || compare) && without.onClick && !editing && <button type="button" className="design-link ds-without" onClick={without.onClick}>{without.words}</button>}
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
        {trouble}
        {actions && !editing && <div className="ds-actions">{(step > 1 && fewer) || (typeof actions === 'function' ? actions(text[1]) : actions)}</div>}
      </div>
    </div>
  );
}

/** Long texts can be scrolled with the keyboard. */
const Text = ({ children, length = 0 }) => <div className="ds-about" tabIndex={length > LONG ? 0 : undefined}>{children}</div>;
const Markdown = ({ children }) => <Text length={children.length}><MarkdownPreview content={children} links={false} loadImages={false} showHtml /></Text>;

/** What follows from an answer, to be read before it is chosen. */
const Then = ({ id, name, recommended = false, children }) => <li id={id} className={recommended ? 'is-recommended' : undefined}><strong>{name}</strong>{recommended && ' (recommended)'}: {children}</li>;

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
    text.scrollBy({ top: Math.max(text.clientHeight / 2, text.clientHeight - 24) });
  };
  let label = seen ? 'Confirm' : 'Read on';
  if (saving) label = 'Saving…';
  return <Main {...rest} onClick={press}>{label}</Main>;
}

/**
 * One thing that waits. `onSent` hears what is on its way, to say later what was saved.
 * `onOpen` opens the dialog of the point, with `true` to write in the field that is open, and
 * `away` says that one is open.
 */
function Point({ project, point, steady, onSent, onOpen, onShowImage, away, editing, ...card }) {
  const id = answerId(project, point);
  const compared = useCompared(project, point, away);
  const thenId = useId();
  const thenAt = useScrolls(id);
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
  const answer = offered => press(() => {
    const { direct, fill } = tapOf(offered, thenAt[1], answerOf(id).text);
    if (fill) typeAnswer(project, point, answerText(offered));
    if (direct) sendAnswer(project, point, 'answer');
    else onOpen();
  });
  const sent = sending && open.at(-1);
  const image = images[0] || null;
  const more = images.length - 1 + moreImages;
  const goOn = <Main {...waits} onClick={press(() => onOpen(type === 'deviation' && begun))}>{open.length ? 'Look at it' : `Go on with your ${type === 'assumption' ? 'decision' : 'answer'}`}</Main>;
  let title = point.about;
  let note = null;
  let compare = null;
  let then = null;
  let content;
  let actions;
  let fewer = null;
  let without; // see Card
  if (type === 'question') {
    const { answers, recommended, lead } = point;
    content = (
      <>
        {lead && <Markdown key={id}>{lead}</Markdown>}
        {recommended && !answers.some(offered => offered.recommended) && <p className="ds-recommended"><strong>Recommended:</strong> {recommended}</p>}
        {point.cut && <p className="ds-notice">The text is longer than this. All of it is in the topic.</p>}
      </>
    );
    // As it is saved: the text of an answer is no Markdown any more.
    if (answers.length) then = answers.map(({ name, text, recommended: best }, index) => <Then key={name} id={`${thenId}-${index}`} name={name} recommended={best}>{text}</Then>);
    if (answers.length && !elsewhere) fewer = <Main {...waits} onClick={press(onOpen)}>{sent ? 'Saving…' : 'Answer…'}</Main>;
    actions = elsewhere ? goOn : (
      <>
        {answers.map((offered, index) => {
          const text = answerText(offered);
          const Kind = offered.recommended ? Main : Other;
          return (
            <Kind key={offered.name} {...waits} aria-describedby={`${thenId}-${index}`} onClick={answer(offered)}>
              {sent?.text === text ? 'Saving…' : tapOf(offered, thenAt[1]).label}{offered.recommended && <span className="sr-only"> (recommended)</span>}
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
    const update = accept && acceptOf(point, form.images, { chosen, opened }, { whole, covered: Boolean(shot) && !uncovered, hints: hints.length > 0, measured: thenAt[1] });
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
      mode === 'pair' && whole !== null && !uncovered && !editing && 'Drag to compare. To the left you see all of what was built.',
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
        {shot?.note && mode !== 'none' && <p className="ds-report">{shot.note}</p>}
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
          {accept && <Then id={`${thenId}-accept`} name="Update design">{update.then}</Then>}
          {reopen && <Then id={`${thenId}-reopen`} name="Keep design">{working ? 'whoever works on the task gets your reason.' : 'the task goes back to work with your reason.'}</Then>}
        </>
      );
      actions = (
        <>
          {accept && <Main {...waits} aria-describedby={`${thenId}-accept`} onClick={press(update.direct ? () => sendAnswer(project, point, 'accept', chosen) : look)}>{sending === 'accept' ? 'Saving…' : update.label}</Main>}
          {reopen && <Keep {...waits} aria-describedby={`${thenId}-reopen`} onClick={press(keep)}>{working ? 'Keep design' : 'Keep design, reopen task'}</Keep>}
        </>
      );
    }
  }
  return (
    <Card
      {...card}
      id={`${id} ${elsewhere}`}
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
      seenBy={compared.seenBy}
      without={without}
      then={then}
      thenAt={thenAt}
      trouble={trouble && <p className="ds-trouble" role={problem ? 'alert' : undefined} ref={problemRef} tabIndex={-1}>{trouble}.</p>}
      actions={actions}
      fewer={fewer}
    >
      {content}
      {more > 0 && type !== 'deviation' && image && !editing && <button type="button" className="design-link ds-more" onClick={press(onOpen)}>{countOf(more, 'more image')}</button>}
    </Card>
  );
}

/** A topic with news. Which parts changed says the comparison of its versions. */
function News({ project, news, topic, onOpen, onShowImage, ...card }) {
  const { topic: id, from, to, isNew, goal } = news;
  const { data, error } = useDesignData(isNew ? null : `/api/projects/${project}/design/${encodeURIComponent(id)}/changes?from=${from}&to=${to}`);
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
  const openDialog = (write = false) => {
    opener.current = document.activeElement;
    setDialog(item);
    setInField(write);
  };
  // A dialog that begins in its field does not know where somebody came from.
  const closeDialog = useCallback(() => {
    setDialog(null);
    setTimeout(() => {
      if (document.activeElement === document.body) (opener.current?.closest('.ds button') ? opener.current : titleRef.current)?.focus({ preventScroll: true });
    }, 0);
  }, []);
  const [large, setLarge] = useState(null); // the image that is shown large
  const [running, setRunning] = useState(null); // the prototype that is open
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
  const topics = () => openDesign();

  const known = !stage.unread.length && !stage.problem && !waiting.left;
  const notices = [
    stage.unread.length > 0 && `${countOf(stage.unread.length, 'topic')} could not be read: ${stage.unread.map(({ title }) => title).join(', ')}. Something may wait there.`,
    stage.problem && `${stage.problem}.`,
    waiting.left > 0 && `${countOf(waiting.left, 'answer')} of yours ${waiting.left > 1 ? 'are' : 'is'} not settled. You find ${waiting.left > 1 ? 'them' : 'it'} under Design.`,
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
