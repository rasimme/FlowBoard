import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import Modal from '../Modal.jsx';
import ScrollArea from '../ScrollArea.jsx';
import Textarea from '../Textarea.jsx';
import { answerId, answerNewText, answerOf, askAgain, closeAnswer, dropAnswer, isOutdated, leftAnswers, onAnswers, onReread, onSettled, openAnswer, openImages, sendAgain, sendAnswer, showAnswer, startOver, typeAnswer } from '../../utils/designAnswers.mjs';
import { earlierAnswers, imagesProblem, imagesSaid, isNewText, limitOf, reportedBy, topicsOf } from '../../utils/designPoints.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { copyText } from '../../utils/clipboard.js';
import { showToast } from '../../utils/toast.js';
import Comparisons, { NoScreenshot, useImages } from './Comparison.jsx';
import PointImages from './PointImages.jsx';

/** Which topic some points are about, said wherever one is shown outside its topic. */
export function OfTopic({ points, onOpen, children }) {
  const titles = topicsOf(points);
  const names = titles.join(', ');
  return (
    <span className="design-of-topic">
      {titles.length > 1 ? 'Topics' : 'Topic'}: {onOpen ? <button type="button" className="design-link" onClick={onOpen}>{names}</button> : <strong>{names}</strong>}{children}
    </span>
  );
}

export const useAnswer = id => useSyncExternalStore(onAnswers, () => answerOf(id));

/** Calls `done(topic, key)` when a point of `project` was settled or is another one now. */
export function useSettled(project, done) {
  const latest = useRef(done);
  latest.current = done;
  useEffect(() => onSettled((where, topic, key) => { if (where === project) latest.current(topic, key); }), [project]);
}

/** Calls `done(topic)` when a topic of `project` has to be read again, though nothing was settled. */
export function useReread(project, done) {
  const latest = useRef(done);
  latest.current = done;
  useEffect(() => onReread((where, topic) => { if (where === project) latest.current(topic); }), [project]);
}

// Whatever is typed becomes a decision, also a question back (T-543-22).
const AS_DECISION = 'Your text is entered as a decision as it is. To ask something back, use the chat with your agent.';
export const FIELDS = {
  answer: { label: 'Your answer', send: 'Save answer', about: 'Agents need this decision. They read it in the topic the next time they work with it.', hint: AS_DECISION },
  decide: { label: 'What is decided', send: 'Save decision', hint: `It takes the place of the assumption. ${AS_DECISION}` },
  reopen: { label: 'Reason', hint: 'Whoever works on the task next reads this.' },
  rework: { label: 'What is off', send: 'Send back to work', hint: 'Whoever works on the task next reads this. It changes nothing in the topic.' },
};

const PROBLEMS = {
  changed: ['The topic has changed meanwhile', 'Nothing was saved. This is how it is now: look at it, then choose again.'],
  gone: ['This is settled or gone already', 'Nothing was saved.'],
  outdated: ['The topic has changed meanwhile', 'The question has a new text. Read it, then go on with your answer or change it.'],
  otherImages: ['The topic has changed meanwhile', 'Other images belong to this now. Look at them, then go on with your answer or change it.'],
  unknown: ['Nobody knows yet whether this was saved', ''],
  first: ['This was not saved, and nobody knows whether your earlier answer was', 'The decisions of the topic show it.'],
  unfinished: ['Not finished yet', ''],
  refused: ['Nothing was saved', ''],
};

/** What is said of an answer that did not go through, in a few words; null if there is nothing. */
export const problemTitle = type => PROBLEMS[type]?.[0] || null;

/**
 * How it stands with the answer to a point, for a place without room for its form: `begun` is
 * whether something is written, `elsewhere` whether only the dialog can say all of it, and what
 * can be done, `trouble` what is to be said about it, or null.
 */
export function standOf(form, point) {
  const { sending, open, problem } = form;
  const begun = Boolean(form.text.trim());
  const elsewhere = !sending && (open.length > 0 || begun);
  let trouble = null;
  if (!sending && problem) trouble = [problemTitle(problem.type), problem.message?.replace(/\.$/, '')].filter(Boolean).join('. ');
  else if (!sending && isOutdated(form, point)) trouble = problemTitle('outdated');
  else if (elsewhere) trouble = `You have begun ${point.type === 'assumption' ? 'a decision' : 'an answer'}. It is not saved yet`;
  return { begun, elsewhere, trouble };
}

/** `earlier` names the answers nobody knows the outcome of, and says what the button does with them. */
function Problem({ problem, earlier = [], typed, action }) {
  const [title, text] = PROBLEMS[problem.type];
  const first = problem.type === 'first'; // it is about the later one, so the earlier one comes last
  return (
    <Alert
      variant={problem.type === 'refused' ? 'error' : 'warn'}
      title={title}
      action={action}
    >
      {[problem.type === 'unknown' && !problem.message && 'FlowBoard did not answer.', problem.message && `${problem.message.replace(/\.$/, '')}.`, ...(first ? [] : earlier), text, typed && 'Your text is still here.', ...(first ? earlier : [])].filter(Boolean).join(' ')}
    </Alert>
  );
}

/**
 * Where an element is in the part of a dialog that scrolls: `[ref, place]`, `place` is `above`,
 * `below` or `in`. `covered` is how much of the bottom lies under something. On a page it is `in`.
 */
function usePlace(covered = 0) {
  const [node, setNode] = useState(null);
  const [place, setPlace] = useState('in');
  useEffect(() => {
    const root = node?.closest('.design-points-inner');
    if (!root) {
      setPlace('in');
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      const { isIntersecting, boundingClientRect, rootBounds } = entries.at(-1);
      const below = rootBounds && boundingClientRect.top >= rootBounds.bottom - 1;
      setPlace(isIntersecting ? 'in' : (below && 'below') || 'above');
    }, { root, rootMargin: `0px 0px -${covered}px 0px` });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, covered]);
  return [setNode, place, node];
}

/**
 * The buttons of a point. In a dialog they stay at its lower edge as long as their own place is
 * further down, so that nobody has to look for them (T-543-28, see design.css). With them stays
 * why one cannot be pressed, if that is out of sight: `why` is `{ text, action, onClick }`, a few
 * words and what leads there.
 */
function Foot({ why, children }) {
  const [end, place] = usePlace();
  const footRef = useRef(null);
  // It can get higher by what somebody presses above it, and must not cover that.
  useEffect(() => {
    const foot = footRef.current;
    const area = foot.closest('.design-points-inner');
    if (!area) return undefined;
    let height = foot.offsetHeight;
    let pressed = null;
    const press = ({ target }) => { pressed = { target: target.closest('label') || target, at: performance.now() }; }; // the box itself is hidden in its label
    const observer = new ResizeObserver(() => {
      const before = height;
      height = foot.offsetHeight;
      area.style.scrollPaddingBottom = `${height + 8}px`;
      if (height > before && pressed && performance.now() - pressed.at < 1000 && !foot.contains(pressed.target)) pressed.target.scrollIntoView({ block: 'nearest' });
    });
    observer.observe(foot);
    area.addEventListener('click', press, true);
    return () => {
      observer.disconnect();
      area.removeEventListener('click', press, true);
    };
  }, []);
  return (
    <>
      <div ref={footRef} className={`design-foot${place === 'below' ? ' is-stuck' : ''}`}>
        {why && <p className="design-foot-why">{why.text}. <button type="button" className="design-link" onClick={why.onClick}>{why.action}</button></p>}
        {children}
      </div>
      <span ref={end} className="design-foot-end" aria-hidden="true" />
    </>
  );
}

/**
 * The answers to one point, and the field for those that need words. `open` is the
 * answer whose field is there from the start. `gone` says that the point is not in
 * the topic any more; what was typed can still be read then. `children` are what the point is
 * about, in a dialog: the buttons can be reached from all of it. `inField`: somebody comes to
 * write, so the field that is open gets the focus.
 */
export function PointForm({ project, point, open = null, gone = false, inField = false, children = null }) {
  const id = answerId(project, point);
  const form = useAnswer(id);
  const { kind: chosen, text, open: unknown, sending, problem, images } = form;
  const waiting = Boolean(sending);
  const { chosen: screenshots, opened } = useImages(project, point);
  const said = imagesSaid(point, images, opened);
  const waits = imagesProblem(screenshots);
  const earlier = earlierAnswers(unknown, { kind: FIELDS[chosen] ? chosen : null, text, chosen: screenshots, choice: images }, point, opened);
  const outdated = !gone && !waiting && isOutdated(form, point);
  const outdatedBy = outdated && !isNewText(form.basis, point.basis) ? 'otherImages' : 'outdated';
  const [noticeRef, noticePlace, noticeNode] = usePlace(70);
  const [formRef, formPlace] = usePlace(70);
  const kind = FIELDS[chosen] ? chosen : open;
  const fieldId = useId();
  const formId = `${fieldId}-form`;
  const fieldRef = useRef(null);
  const actionsRef = useRef(null);
  const rootRef = useRef(null);
  const [wasOpened, setWasOpened] = useState(inField);
  useEffect(() => showAnswer(id), [id]);
  useEffect(() => { if (wasOpened) fieldRef.current?.focus(); }, [wasOpened, kind]);
  // A field that is there from the start gets the focus only if nothing above it goes out of
  // sight by that: neither by scrolling to it nor by the keyboard of a phone.
  useEffect(() => {
    const field = fieldRef.current;
    if (!open || !field || window.matchMedia?.('(pointer: coarse)').matches) return;
    const area = field.closest('.design-points-inner');
    const end = area && Math.min(area.getBoundingClientRect().bottom, area.querySelector('.design-foot')?.getBoundingClientRect().top ?? Infinity);
    if (!area || field.getBoundingClientRect().bottom <= end) field.focus({ preventScroll: true });
  }, [open]);

  const choose = (next) => {
    openAnswer(project, point, next);
    setWasOpened(true);
  };
  const cancel = () => {
    closeAnswer(id);
    setWasOpened(false);
    requestAnimationFrame(() => actionsRef.current?.querySelector('button')?.focus());
  };
  // Exactly what the button said when it was pressed.
  const direct = next => sendAnswer(project, point, next, next === 'accept' ? screenshots : []);
  const again = () => {
    rootRef.current.focus({ preventScroll: true }); // the notice with this button goes
    sendAgain(project, point);
  };
  const type = (words) => {
    if (kind !== chosen) openAnswer(project, point, kind);
    typeAnswer(project, point, words);
  };
  // Only into an empty field, and nothing is saved by it.
  const takeRecommendation = () => {
    type(point.recommended);
    fieldRef.current.focus();
  };
  const goOn = () => {
    answerNewText(project, point);
    fieldRef.current?.focus();
  };
  const submit = (event) => {
    event.preventDefault();
    direct(kind);
  };

  const outline = { className: 'design-outline', variant: 'secondary', size: 'sm', disabled: waiting || gone };
  const { type: what, accept, reopen, working, deviation } = point;
  const { label, send, about, hint } = FIELDS[kind] || {};
  const sendLabel = send || (working ? 'Send reason' : 'Reopen task');
  let problemType = problem && !(outdated && problem.type === 'changed') ? problem.type : null;
  if (outdated) problemType ||= outdatedBy;
  if (gone) problemType = unknown.length ? 'unknown' : 'gone';
  let hidden = null; // why a button cannot be pressed, or what became of it, where nobody sees it
  if (problemType && noticePlace !== 'in') hidden = { text: PROBLEMS[problemType][0], action: 'Read more', onClick: () => noticeNode.scrollIntoView({ block: 'center' }) };
  else if (kind && !problemType && !text.trim() && formPlace === 'below') hidden = { text: 'Nothing is written yet', action: kind === 'answer' ? 'Write an answer' : 'Write it', onClick: () => fieldRef.current.focus() };
  const footed = content => <Foot why={hidden}>{content}</Foot>;
  const why = what === 'deviation' && accept && !gone && waits.length > 0 && <p className={waits.length > 1 ? 'design-image-hint is-warn' : 'design-hint'} role="status" data-waits>{waits.join(' ')}</p>;
  const kept = what === 'deviation' && !gone && said.kept && <p className="design-hint" data-kept>{said.kept}</p>;
  const buttons = (!kind || what === 'deviation' || what === 'assumption') && !(open && kind === open) && (
    <div className="design-actions" ref={actionsRef}>
      {what === 'deviation' && accept && <Button {...outline} disabled={outline.disabled || waits.length > 0} title="Enter what was built as a decision of this topic" onClick={() => direct('accept')}>{sending === 'accept' ? 'Saving…' : said.button}</Button>}
      {what === 'deviation' && reopen && <Button {...outline} aria-expanded={kind === 'reopen'} onClick={() => choose('reopen')}>{working ? 'Keep design' : 'Keep design, reopen task'}</Button>}
      {what === 'assumption' && <Button {...outline} onClick={() => direct('confirm')}>{sending === 'confirm' ? 'Saving…' : 'Confirm'}</Button>}
      {what === 'assumption' && <Button {...outline} aria-expanded={kind === 'decide'} onClick={() => choose('decide')}>Decide differently</Button>}
      {what === 'question' && <Button {...outline} onClick={() => choose('answer')}>Answer</Button>}
    </div>
  );
  const fieldFoot = kind && footed(
    <div className="design-actions">
      <Button type="submit" form={formId} size="sm" disabled={waiting || gone || outdated || !text.trim()}>{sending === kind ? 'Saving…' : sendLabel}</Button>
      {kind === 'answer' && point.recommended && !text.trim() && <Button {...outline} title="Put it in the field. Nothing is saved yet" onClick={takeRecommendation}>Use recommendation</Button>}
      {(!open || text) && <Button {...outline} disabled={waiting} onClick={cancel}>{open ? 'Clear' : 'Cancel'}</Button>}
    </div>,
  );
  return (
    <div ref={rootRef} tabIndex={-1} className="design-point-form" data-point={point.key}>
      {children && <div className={`design-point-about is-${what}`}>{children}</div>}
      {/* While a field is open its buttons are the ones that stay in sight. */}
      {children && buttons && !kind ? footed(<>{buttons}{why}{kept}</>) : <>{buttons}{why}{kept}</>}
      {what === 'deviation' && !gone && (
        <ul className="design-answers">
          {accept && <li><strong>Update design</strong>: what the task built becomes a decision in the topic, the rest of its text stays as it is for now.{said.taken && ` ${said.taken}`}</li>}
          {reopen && <li><strong>Keep design</strong>: {working ? 'whoever works on the task gets your reason.' : 'the task goes back to work with your reason.'}</li>}
        </ul>
      )}
      {what === 'deviation' && limitOf(point) && <p className="design-hint">{limitOf(point)}</p>}
      {what === 'deviation' && reopen && working && <p className="design-hint">{deviation.task.sharesId ? 'The task' : deviation.task.id} is open again already.</p>}
      {problemType && (
        <div className="design-notice" ref={noticeRef}>
          {problem && !gone && !(outdated && problem.type === 'changed') && (
            <Problem
              problem={problem}
              earlier={problem.type === 'first' ? [earlier.said] : [earlier.said, earlier.does]}
              typed={Boolean(kind && text)}
              action={unknown.length > 0 && (
                <div className="design-actions">
                  {problem.type !== 'first' && <Button {...outline} onClick={again}>{earlier.other ? 'Send the earlier answer again' : 'Try again'}</Button>}
                  <Button {...outline} title="Forget the earlier answer. Look at the decisions of the topic first" onClick={() => startOver(id)}>Start over</Button>
                </div>
              )}
            />
          )}
          {outdated && <Problem problem={{ type: outdatedBy }} typed action={<Button {...outline} onClick={goOn}>{outdatedBy === 'outdated' ? 'Answer the new text' : 'Go on with my answer'}</Button>} />}
          {gone && (
            <Problem
              problem={{ type: unknown.length ? 'unknown' : 'gone' }}
              earlier={unknown.length ? [earlier.said, 'Ask again only finds out: nothing is entered by it.'] : []}
              typed={Boolean(kind && text)}
              action={unknown.length > 0 && <Button {...outline} disabled={waiting} onClick={() => askAgain(project, point)}>Ask again</Button>}
            />
          )}
        </div>
      )}
      {kind && (
        <form id={formId} ref={formRef} className="design-point-field" onSubmit={submit}>
          {about && <p id={`${fieldId}-about`}>{about}</p>}
          <label htmlFor={fieldId}>{label}</label>
          <Textarea
            ref={fieldRef}
            id={fieldId}
            rows={3}
            maxLength={10000}
            value={text}
            readOnly={waiting}
            aria-describedby={`${about ? `${fieldId}-about ` : ''}${fieldId}-hint`}
            onChange={event => type(event.target.value)}
          />
          <p className="design-hint" id={`${fieldId}-hint`}>{hint}</p>
          {!children && fieldFoot}
        </form>
      )}
      {children && fieldFoot}
    </div>
  );
}

/** What an agent reported about its deviation: what can be seen first, then its text, line by line as it was sent. */
export function Deviation({ project, point, gone, inField = false, titled = true }) {
  const { deviation, about } = point;
  useState(() => openImages(project, point)); // once, before anything of it is shown
  const seen = (
    <>
      <Comparisons project={project} point={point} gone={gone} />
      {deviation.note
        ? <p className="design-note" tabIndex={deviation.note.length > 600 ? 0 : undefined}>{deviation.note}</p>
        : <p>The agent did not say what is different. The comments of the task may.</p>}
      <p className="design-hint">{reportedBy(deviation)}</p>
      <NoScreenshot point={point} />
    </>
  );
  if (!titled) return <PointForm project={project} point={point} gone={gone} inField={inField}>{seen}</PointForm>;
  return (
    <>
      <h2>{about}</h2>
      {!deviation.task.sharesId && <p className="design-hint">{deviation.task.title}</p>}
      {seen}
      <PointForm project={project} point={point} gone={gone} />
    </>
  );
}

/** What agents assumed, and what the answers to it do. */
export const ASSUMED = 'Agents assumed this to keep going. Nobody has decided it yet.';
export const ASSUMED_THEN = 'What you confirm or decide is saved in the topic as a decision.';

/** What a question is about, to be read before it is answered: untrusted text of the file. */
function QuestionText({ point: { details, cut }, onOpenTopic }) {
  const toTopic = words => <button type="button" className="design-link" onClick={onOpenTopic}>{words}</button>;
  return (
    <>
      {/* Long texts can be scrolled with the keyboard. */}
      {details && <div className="design-question" tabIndex={details.length > 600 ? 0 : undefined}><MarkdownPreview content={details} links={false} loadImages={false} showHtml /></div>}
      {cut && <p className="design-hint">The text is longer than what is shown here. {toTopic('Read all of it in the topic')}</p>}
      {details === '' && !cut && <p className="design-question">This question has no explanation. {toTopic('Look at the topic')} before you answer.</p>}
    </>
  );
}

const PANELS_AT_FIRST = 3;

/** The deviations from a topic beside its text. */
export function DeviationPanels({ project, points }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? points : points.slice(0, PANELS_AT_FIRST)).map(point => (
        <section key={point.key} className="design-panel is-deviation" aria-label={point.about}>
          <Deviation project={project} point={point} />
        </section>
      ))}
      {points.length > PANELS_AT_FIRST && (
        <button type="button" className="design-link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer deviations' : `Show all ${points.length} deviations`}
        </button>
      )}
    </>
  );
}

/** Answers that were typed for something that is not there any more, see `isThere` of leftAnswers. */
export function useLeftAnswers(project, isThere) {
  const text = useSyncExternalStore(onAnswers, () => JSON.stringify(leftAnswers(project, isThere)));
  return useMemo(() => JSON.parse(text), [text]);
}

/** Shows them, each with what can still be done. `only`: those for this type of point. */
export function LeftAnswers({ project, isThere, heading = 'h2', only = '' }) {
  const left = useLeftAnswers(project, isThere).filter(({ key }) => key.startsWith(only));
  if (!left.length) return null;
  const Heading = heading;
  return left.map(({ id, topic, key, about, text: typed, open, savedBefore }) => {
    const changed = typed.trim() && !open.some(({ text: sent }) => sent === typed.trim());
    const point = { topic, key, about: about?.point || '', topicTitle: about?.topic || topic };
    return (
      <section key={id} className="design-panel is-notices design-left" role="alert" aria-label="An answer that is not settled">
        <Heading>
          {open.length > 0 && (changed ? 'This was not saved, and nobody knows whether your earlier answer was' : 'Nobody knows whether this was saved')}
          {!open.length && (savedBefore ? 'Your earlier answer was saved, this text was not' : 'Your answer was not saved')}
        </Heading>
        <p>
          “{about?.point}” is not in “{about?.topic}” any more.{' '}
          {open.length > 0 && 'FlowBoard did not confirm your answer. Ask again: nothing is entered twice.'}
          {!open.length && !savedBefore && 'It was settled, changed or removed while you were typing.'}
        </p>
        {typed && <p className="design-note">{typed}</p>}
        <div className="design-actions">
          {open.length > 0 && <Button className="design-outline" variant="secondary" size="sm" onClick={() => askAgain(project, point)}>Ask again</Button>}
          {typed && (
            <Button
              className="design-outline"
              variant="secondary"
              size="sm"
              onClick={async () => showToast(await copyText(typed) ? 'Text copied' : 'Not copied: the browser refused', 'info')}
            >
              Copy text
            </Button>
          )}
          <Button className="design-outline" variant="secondary" size="sm" onClick={() => dropAnswer(id)}>Discard</Button>
        </div>
      </section>
    );
  });
}

const LISTED_AT_FIRST = 20;

/** Assumptions of agents, each with its answers. A settled one goes, the others stay. */
function Assumptions({ project, points, onOpenTopic }) {
  const [shown, setShown] = useState(LISTED_AT_FIRST);
  const listRef = useRef(null);
  const settledAt = useRef(null); // the place in the list of the one settled last
  const isAt = (topic, key) => points.findIndex(point => point.topic === topic && point.key === key);
  useSettled(project, (topic, key) => { settledAt.current = { topic, key, index: isAt(topic, key) }; });
  // Its buttons go with the next answer: the keyboard goes on at the one after it.
  useEffect(() => {
    const { topic, key, index } = settledAt.current || {};
    if (!topic || isAt(topic, key) !== -1) return;
    settledAt.current = null;
    if (document.activeElement !== document.body) return;
    const next = listRef.current.children[Math.min(index, listRef.current.children.length - 1)];
    (next?.querySelector('.design-point-form button') || listRef.current).focus();
  }, [points]);
  if (!points.length) return <p ref={listRef} role="status" tabIndex={-1}>Nothing is left to confirm.</p>;
  return (
    <>
      <p className="design-hint">{ASSUMED} {ASSUMED_THEN}</p>
      <ul className="design-point-list" ref={listRef}>
        {points.slice(0, shown).map(point => (
          <li key={`${point.topic} ${point.key}`}>
            <OfTopic points={[point]} onOpen={() => onOpenTopic(point.topic, 'assumptions')} />
            <MarkdownPreview content={point.said} links={false} loadImages={false} showHtml />
            <PointImages project={project} point={point} />
            <PointForm project={project} point={point} />
          </li>
        ))}
      </ul>
      {points.length > shown && (
        <Button className="design-outline" variant="secondary" size="sm" onClick={() => setShown(shown + 100)}>
          Show {countOf(Math.min(100, points.length - shown), 'more assumption')}
        </Button>
      )}
    </>
  );
}

/**
 * What waits, settled without leaving the list. `chosen` is a point, or `assumed` for
 * all assumptions; one of them alone is opened to decide it differently (T-557). `points` are those there are now, `isThere` as for leftAnswers,
 * `inField` as in PointForm.
 */
export function PointDialog({ project, chosen, points, isThere, inField = false, onOpenTopic, onOpenTask, onClose }) {
  const id = chosen === 'assumed' ? null : answerId(project, chosen);
  const now = id ? points.find(point => answerId(project, point) === id) : null;
  const form = useSyncExternalStore(onAnswers, () => (id ? answerOf(id) : null));
  useSettled(project, useCallback((topic, key) => {
    // It is over once this very point was saved: then nothing is left of its form.
    if (id !== `${project}/${topic}/${key}` || answerOf(id).problem) return;
    onClose();
  }, [id, project, onClose]));
  const point = now || (chosen === 'assumed' ? null : chosen);
  const title = chosen === 'assumed' ? 'Assumed by agents' : point.about;
  const go = (...where) => { onClose(); onOpenTopic(...where); };
  return (
    <Modal
      open
      size={point?.deviation?.screenshots?.length ? 'xl' : 'lg'}
      title={title}
      onClose={onClose}
      showClose
      fitted
      actions={point && (
        <>
          {point.type === 'deviation' && <Button className="design-outline" variant="secondary" size="sm" onClick={() => { onClose(); onOpenTask(point.deviation.task.id); }}>Open task</Button>}
          {point.revision && <Button className="design-outline" variant="secondary" size="sm" onClick={() => go(point.topic, point.type === 'question' ? point.target : point.deviation?.element || null)}>Open topic</Button>}
        </>
      )}
    >
      <ScrollArea className="design-points" innerClassName="design-points-inner">
        {/* An assumption with a new text is another one: what was typed for the old one is said here. */}
        {chosen === 'assumed' && <LeftAnswers project={project} isThere={isThere} heading="h4" only="assumption:" />}
        {chosen === 'assumed' && <Assumptions project={project} points={points} onOpenTopic={go} />}
        {point && <p><OfTopic points={[point]}>{point.deviation && !point.deviation.task.sharesId && ` · Task: ${point.deviation.task.title}`}</OfTopic></p>}
        {point?.type === 'deviation' && <Deviation project={project} point={point} titled={false} inField={inField} gone={!now && !form.sending} />}
        {point?.type === 'question' && (
          <PointForm project={project} point={point} open="answer" gone={!now && !form.sending}>
            <PointImages project={project} point={point} />
            <QuestionText point={point} onOpenTopic={() => go(point.topic, point.target)} />
          </PointForm>
        )}
        {point?.type === 'assumption' && (
          <PointForm project={project} point={point} open="decide" gone={!now && !form.sending}>
            <MarkdownPreview content={point.said} links={false} loadImages={false} showHtml />
            <PointImages project={project} point={point} />
          </PointForm>
        )}
      </ScrollArea>
    </Modal>
  );
}
