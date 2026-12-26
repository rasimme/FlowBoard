import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import Modal from '../Modal.jsx';
import ScrollArea from '../ScrollArea.jsx';
import Textarea from '../Textarea.jsx';
import { answerId, answerOf, askAgain, closeAnswer, dropAnswer, leftAnswers, onAnswers, onSettled, openAnswer, sendAnswer, showAnswer, startOver, typeAnswer } from '../../utils/designAnswers.mjs';
import { limitOf, reportedBy, topicsOf } from '../../utils/designPoints.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { copyText } from '../../utils/clipboard.js';
import { showToast } from '../../utils/toast.js';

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

const useAnswer = id => useSyncExternalStore(onAnswers, () => answerOf(id));

/** Calls `done(topic, key)` when a point of `project` was settled or is another one now. */
export function useSettled(project, done) {
  const latest = useRef(done);
  latest.current = done;
  useEffect(() => onSettled((where, topic, key) => { if (where === project) latest.current(topic, key); }), [project]);
}

const FIELDS = {
  answer: { label: 'Your answer', send: 'Save answer', hint: 'It becomes a decision, and the question is gone.' },
  decide: { label: 'What is decided', send: 'Save decision', hint: 'It takes the place of the assumption.' },
  reopen: { label: 'Reason', hint: 'Whoever works on the task next reads this.' },
};

const PROBLEMS = {
  changed: ['The topic has changed meanwhile', 'Nothing was saved. This is how it is now: look at it, then choose again.'],
  gone: ['This is settled or gone already', 'Nothing was saved.'],
  unknown: ['Nobody knows yet whether this was saved', 'Try again: nothing is entered twice.'],
  first: ['This was not saved, and nobody knows whether your earlier answer was', 'The decisions of the topic show it.'],
  unfinished: ['Not finished yet', ''],
  refused: ['Nothing was saved', ''],
};

function Problem({ problem, typed, action }) {
  const [title, text] = PROBLEMS[problem.type];
  return (
    <Alert
      variant={problem.type === 'refused' ? 'error' : 'warn'}
      title={title}
      action={action}
    >
      {[problem.type === 'unknown' && !problem.message && 'FlowBoard did not answer.', problem.message && `${problem.message.replace(/\.$/, '')}.`, text, typed && 'Your text is still here.'].filter(Boolean).join(' ')}
    </Alert>
  );
}

/**
 * The answers to one point, and the field for those that need words. `open` is the
 * answer whose field is there from the start. `gone` says that the point is not in
 * the topic any more; what was typed can still be read then. `explained`: say what the
 * answers to a deviation do.
 */
export function PointForm({ project, point, open = null, gone = false, explained = false }) {
  const id = answerId(project, point);
  const { kind: chosen, text, open: unknown, sending, problem } = useAnswer(id);
  const waiting = Boolean(sending);
  const kind = FIELDS[chosen] ? chosen : open;
  const fieldId = useId();
  const fieldRef = useRef(null);
  const actionsRef = useRef(null);
  const [wasOpened, setWasOpened] = useState(false);
  useEffect(() => showAnswer(id), [id]);
  useEffect(() => { if (wasOpened) fieldRef.current?.focus(); }, [wasOpened, kind]);

  const choose = (next) => {
    openAnswer(project, point, next);
    setWasOpened(true);
  };
  const cancel = () => {
    closeAnswer(id);
    setWasOpened(false);
    requestAnimationFrame(() => actionsRef.current?.querySelector('button')?.focus());
  };
  const direct = next => sendAnswer(project, point, next);
  const submit = (event) => {
    event.preventDefault();
    direct(kind);
  };

  const outline = { className: 'design-outline', variant: 'secondary', size: 'sm', disabled: waiting || gone };
  const { type, accept, reopen, working, deviation } = point;
  const { label, send, hint } = FIELDS[kind] || {};
  const sendLabel = send || (working ? 'Send reason' : 'Reopen task');
  return (
    <div className="design-point-form" data-point={point.key}>
      {(!kind || type === 'deviation' || type === 'assumption') && !(open && kind === open) && (
        <div className="design-actions" ref={actionsRef}>
          {type === 'deviation' && accept && <Button {...outline} title="Enter what was built as a decision of this topic" onClick={() => direct('accept')}>{sending === 'accept' ? 'Saving…' : 'Update design'}</Button>}
          {type === 'deviation' && reopen && <Button {...outline} aria-expanded={kind === 'reopen'} onClick={() => choose('reopen')}>{working ? 'Keep design' : 'Keep design, reopen task'}</Button>}
          {type === 'assumption' && <Button {...outline} onClick={() => direct('confirm')}>{sending === 'confirm' ? 'Saving…' : 'Confirm'}</Button>}
          {type === 'assumption' && <Button {...outline} aria-expanded={kind === 'decide'} onClick={() => choose('decide')}>Decide differently</Button>}
          {type === 'question' && <Button {...outline} onClick={() => choose('answer')}>Answer</Button>}
        </div>
      )}
      {type === 'deviation' && explained && !gone && (
        <ul className="design-answers">
          {accept && <li><strong>Update design</strong>: what the task built becomes a decision in the topic, the rest of its text stays as it is for now.</li>}
          {reopen && <li><strong>Keep design</strong>: {working ? 'whoever works on the task gets your reason.' : 'the task goes back to work with your reason.'}</li>}
        </ul>
      )}
      {type === 'deviation' && limitOf(point) && <p className="design-hint">{limitOf(point)}</p>}
      {type === 'deviation' && reopen && working && <p className="design-hint">{deviation.task.sharesId ? 'The task' : deviation.task.id} is open again already.</p>}
      {problem && !gone && (
        <Problem
          problem={problem}
          typed={Boolean(kind && text)}
          action={unknown.length > 0 && <Button {...outline} title="Forget the earlier answer. Look at the decisions of the topic first" onClick={() => startOver(id)}>Start over</Button>}
        />
      )}
      {gone && (
        <Problem
          problem={{ type: unknown.length ? 'unknown' : 'gone' }}
          typed={Boolean(kind && text)}
          action={unknown.length > 0 && <Button {...outline} disabled={waiting} onClick={() => askAgain(project, point)}>Ask again</Button>}
        />
      )}
      {kind && (
        <form className="design-point-field" onSubmit={submit}>
          <label htmlFor={fieldId}>{label}</label>
          <Textarea
            ref={fieldRef}
            id={fieldId}
            rows={3}
            maxLength={10000}
            value={text}
            readOnly={waiting}
            aria-describedby={`${fieldId}-hint`}
            autoFocus={Boolean(open)}
            onChange={(event) => {
              if (kind !== chosen) openAnswer(project, point, kind);
              typeAnswer(project, point, event.target.value);
            }}
          />
          <p className="design-hint" id={`${fieldId}-hint`}>{hint}</p>
          <div className="design-actions">
            <Button type="submit" size="sm" disabled={waiting || gone || !text.trim()}>{sending === kind ? 'Saving…' : sendLabel}</Button>
            {(!open || text) && <Button {...outline} disabled={waiting} onClick={cancel}>{open ? 'Clear' : 'Cancel'}</Button>}
          </div>
        </form>
      )}
    </div>
  );
}

/** What an agent reported about its deviation: text, line by line as it was sent. */
export function Deviation({ project, point, gone, titled = true }) {
  const { deviation, about } = point;
  return (
    <>
      {titled && <h2>{about}</h2>}
      {titled && !deviation.task.sharesId && <p className="design-hint">{deviation.task.title}</p>}
      {deviation.note
        ? <p className="design-note" tabIndex={deviation.note.length > 600 ? 0 : undefined}>{deviation.note}</p>
        : <p>The agent did not say what is different. The comments of the task may.</p>}
      <p className="design-hint">{reportedBy(deviation)}</p>
      <PointForm project={project} point={point} gone={gone} explained={!titled} />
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

/** Shows them, each with what can still be done. */
export function LeftAnswers({ project, isThere, heading = 'h2' }) {
  const left = useLeftAnswers(project, isThere);
  if (!left.length) return null;
  const Heading = heading;
  return left.map(({ id, topic, key, about, text: typed, open, savedBefore }) => {
    const changed = typed.trim() && !open.some(({ text: sent }) => sent === typed.trim());
    const point = { topic, key, about: about?.point || '', topicTitle: about?.topic || topic };
    return (
      <section key={id} className="design-panel is-notices design-left" aria-label="An answer that is not settled">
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
      <p className="design-hint">Agents assumed this to keep going. Nobody has decided it yet.</p>
      <ul className="design-point-list" ref={listRef}>
        {points.slice(0, shown).map(point => (
          <li key={`${point.topic} ${point.key}`}>
            <OfTopic points={[point]} onOpen={() => onOpenTopic(point.topic, 'assumptions')} />
            <MarkdownPreview content={point.text} links={false} loadImages={false} showHtml />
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
 * all assumptions; `points` are those there are now.
 */
export function PointDialog({ project, chosen, points, onOpenTopic, onOpenTask, onClose }) {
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
      size="lg"
      title={title}
      onClose={onClose}
      showClose
      actions={point && (
        <>
          {point.type === 'deviation' && <Button className="design-outline" variant="secondary" size="sm" onClick={() => { onClose(); onOpenTask(point.deviation.task.id); }}>Open task</Button>}
          {point.revision && <Button className="design-outline" variant="secondary" size="sm" onClick={() => go(point.topic, point.type === 'question' ? point.target : point.deviation?.element || null)}>Open topic</Button>}
        </>
      )}
    >
      <ScrollArea className="design-points" innerClassName="design-points-inner">
        {chosen === 'assumed' && <Assumptions project={project} points={points} onOpenTopic={go} />}
        {point && <p><OfTopic points={[point]}>{point.deviation && !point.deviation.task.sharesId && ` · Task: ${point.deviation.task.title}`}</OfTopic></p>}
        {point?.type === 'deviation' && <Deviation project={project} point={point} titled={false} gone={!now && !form.sending} />}
        {point?.type === 'question' && <PointForm project={project} point={point} open="answer" gone={!now && !form.sending} />}
      </ScrollArea>
    </Modal>
  );
}
