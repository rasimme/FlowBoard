import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Checkbox from '../Checkbox.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import Modal from '../Modal.jsx';
import ScrollArea from '../ScrollArea.jsx';
import Spinner from '../Spinner.jsx';
import Textarea from '../Textarea.jsx';
import { startAdaptivePoll } from '../../utils/adaptivePoll.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { arrangeRows, chosenRows, confirmLabel, madeSentence, partSentence, rowSentences } from '../../utils/planRows.mjs';
import { planningText } from '../../utils/topicDiscussion.mjs';
import { AFTER_CHANGES, chooseRow, confirmPlan, conflictsOf, leavePlan, lookAtPlan, onPlans, onPlanSettled, phaseOf, planOf, revisePlan, showPlan, startPlan, typeNote } from '../../utils/topicPlans.mjs';
import AgentText, { useAgentText } from './AgentText.jsx';
import TextChange from './TextChange.jsx';

const LOOK_EVERY_MS = 2000;
const LOOK_AT_LEAST_EVERY_MS = 5000;
const NOTE_AT_MOST = 4000;
const NOTICES_AT_FIRST = 3;
const SHORT_TEXT = 400; // characters of a description that is shown without asking
const MOST_PARTS = 20; // the API names no more parts of a topic

const FAILED = {
  AGENT_NOT_TOOLLESS: 'This OpenClaw cannot run an agent without tools',
  AGENT_NOT_CONFIGURED: 'No agent can be asked',
  AGENT_DISABLED: 'No agent can be asked',
  AGENT_TIMED_OUT: 'The agent did not answer in time',
  AGENT_REPLY_UNUSABLE: 'The answer of the agent cannot be used',
  REQUEST_TOO_LARGE: 'The topic and its tasks are too long for one request',
};

/** What went wrong with a request: its title, and a text where the server gave none. */
function problemWords({ type, code, message, asked }, typed, isOutdated) {
  const text = message ? `${message.replace(/\.$/, '')}.` : '';
  const kept = typed ? ' Your text is still here.' : '';
  switch (type) {
    case 'not-started': return [code === 'PLANS_BUSY' ? 'Other plans are being made' : 'No agent was asked', `${text}${kept}`];
    case 'no-name': return ['FlowBoard did not answer', `An agent may be at work all the same, but its proposal cannot be shown here. Try again. Tasks are only created when you confirm.${kept}`];
    case 'not-revised': return ['Your request did not reach the agent', `${text || 'FlowBoard did not take it so far.'}${isOutdated ? '' : ' The proposal below still counts.'}${kept}`];
    case 'not-known': return ['Nobody knows whether the agent has your request', `FlowBoard did not answer. Try again.${kept}`];
    case 'other': return ['This is not the proposal you had before', `A new one was asked for meanwhile, by you before the connection was lost or in another window. Nothing was created from the one before.${typed ? ' Look whether this one follows your text, which is still here.' : ''}`];
    case 'refused': return ['Nothing was created or changed', text];
    case 'unsaved': return ['FlowBoard could not finish this', text];
    case 'unfinished': return ['The plan is saved, but its tasks cannot be used yet', text];
    case 'unknown': return ['Nobody knows yet whether the tasks were created', `${[text || (asked ? 'The connection was lost.' : 'FlowBoard did not answer.'), asked && 'FlowBoard still has the plan as not confirmed.'].filter(Boolean).join(' ')} Try again: nothing is created twice.`];
    case 'lost': return ['The proposal is gone', `${text}${kept && ' Your text is still here and can go to the next proposal.'}`];
    default: return ['', ''];
  }
}

/** Every place that is not as it was when the proposal was made. */
function Outdated({ conflicts }) {
  return (
    <Alert variant="warn" title="Something has changed since the proposal was made">
      <p>Nothing was created or changed.</p>
      <ul className="design-plan-conflicts">
        {conflicts.map(({ message, parts = [] }, i) => (
          <li key={i}>
            {message}
            {parts.length > 0 && <ul>{parts.map((part, at) => <li key={at}>{partSentence(part)}</li>)}</ul>}
            {parts.length >= MOST_PARTS && <p>More parts may have changed; only the first {MOST_PARTS} are listed.</p>}
          </li>
        ))}
      </ul>
      <p>A new proposal is made from how topic and tasks are now.</p>
    </Alert>
  );
}

function Problem({ problem, typed, isOutdated }) {
  if (problem.type === 'confirmed') {
    return (
      <Alert variant="warn" title="This plan was confirmed before, with other rows">
        {madeSentence(problem.result)} at that time. Nothing was added now. Plan again for the rest.
      </Alert>
    );
  }
  const [title, text] = problemWords(problem, typed, isOutdated);
  return <Alert variant={['refused', 'not-started'].includes(problem.type) ? 'error' : 'warn'} title={title}>{text}</Alert>;
}

/** How long the agent is at work. It says nothing about how far it is, so neither does this. */
function Waiting({ since, unreachable }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - (since ?? now)) / 1000));
  const waited = seconds < 60 ? countOf(seconds, 'second') : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return (
    <>
      <p className="design-plan-waiting"><Spinner size="sm" />The agent reads the topic and its tasks and makes a proposal.</p>
      <p className="design-hint">Asked {waited} ago. It often takes less than a minute, and can take a few.</p>
      {unreachable && <Alert variant="warn" title="FlowBoard cannot be reached at the moment">It is asked again and again. The agent may be at work all the same.</Alert>}
    </>
  );
}

function Notices({ notices }) {
  const [all, setAll] = useState(false);
  if (!notices.length) return null;
  return (
    <section className="design-panel is-notices" aria-label="Notices about the proposal">
      <ul>
        {(all ? notices : notices.slice(0, NOTICES_AT_FIRST)).map(({ message }, i) => <li key={i}>{message}</li>)}
      </ul>
      {notices.length > NOTICES_AT_FIRST && (
        <button type="button" className="design-link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer notices' : `Show all ${notices.length} notices`}
        </button>
      )}
    </section>
  );
}

/** What a new task is told to do. It is the text of an agent, so nothing in it is a link or loads. */
function Description({ text }) {
  const isShort = text.length <= SHORT_TEXT;
  const [open, setOpen] = useState(isShort);
  return (
    <>
      {!isShort && <button type="button" className="design-link is-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide description' : 'Show description'}</button>}
      {open && <MarkdownPreview content={text} links={false} loadImages={false} showHtml />}
    </>
  );
}

function Row({ row, version, isChosen, without, locked, onChoose }) {
  const hintId = useId();
  const { action, title, description, doneWhen, notices, before, after, changes, task } = row;
  const isNew = action === 'create';
  return (
    <li className={`design-plan-row${row.parent?.row ? ' is-below' : ''}`} data-plan-row={row.id} data-action={action}>
      <div className="design-plan-task">
        <Checkbox checked={isChosen} disabled={locked || Boolean(without)} onChange={event => onChoose(row.id, event.target.checked)} label={title} aria-describedby={hintId} />
        <div className="design-plan-about">
          <p id={hintId} className="design-hint">
            <span className={`design-change-word${isNew ? ' is-new' : ''}`}>{isNew ? 'New' : `Change of ${task.id}`}</span>{' '}
            {rowSentences(row, version).join(' ')}
            {without && <strong> Not without “{without}”, which is not selected.</strong>}
          </p>
          {notices.map((notice, i) => <p key={i} className="design-plan-notice">{notice}</p>)}
          {isNew && description && <Description text={description} />}
        </div>
      </div>
      <div className="design-plan-done">
        <h4>Done when</h4>
        <ul>{doneWhen.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </div>
      {!isNew && changes.some(change => change !== 'version') && (
        <div className="design-plan-changes">
          {changes.includes('title') && <><h4>Title</h4><TextChange before={before.title} after={after.title} /></>}
          {changes.includes('description') && <><h4>Description</h4><TextChange before={before.description} after={after.description} /></>}
        </div>
      )}
    </li>
  );
}

function Proposal({ proposal, dropped, locked, onChoose }) {
  const { version, summary, rows, running, notices } = proposal;
  const chosen = chosenRows(rows, dropped);
  const isLeftOut = notices.some(({ kind }) => kind === 'left-out');
  return (
    <>
      {summary && <p className="design-plan-summary">{summary}</p>}
      <Notices notices={notices} />
      {!rows.length && (
        <p>
          {isLeftOut
            ? 'Nothing of what the agent proposed can be used, so there is nothing to confirm. The notices say why.'
            : `The agent found nothing that is missing for version ${version}. There is nothing to confirm.`}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="design-plan-rows" aria-label="Proposed tasks">
          {arrangeRows(rows).map(row => (
            <Row
              key={row.id}
              row={row}
              version={version}
              isChosen={chosen.includes(row.id)}
              without={row.parent?.row && !chosen.includes(row.parent.row) ? row.parent.title : null}
              locked={locked}
              onChoose={onChoose}
            />
          ))}
        </ul>
      )}
      {running.length > 0 && (
        <section className="design-plan-running" aria-label="Tasks in progress">
          <h4>In progress, not changed</h4>
          <ul>{running.map(({ id, title, message }) => <li key={id}><strong>{title}</strong> <span className="design-hint">{message}</span></li>)}</ul>
        </section>
      )}
    </>
  );
}

/** What should be different. `onSend` is missing while there is no proposal it could be about. */
function NoteField({ note, busy, isAsked, onType, onSend, onClear }) {
  const fieldId = useId();
  const fieldRef = useRef(null);
  useEffect(() => {
    if (!isAsked) return;
    fieldRef.current.focus();
    fieldRef.current.closest('form').scrollIntoView({ block: 'nearest' });
  }, [isAsked]);
  return (
    <form className="design-point-field" onSubmit={(event) => { event.preventDefault(); onSend?.(); }}>
      <label htmlFor={fieldId}>What should be different?</label>
      <Textarea ref={fieldRef} id={fieldId} rows={3} maxLength={NOTE_AT_MOST} value={note} readOnly={busy} aria-describedby={`${fieldId}-hint`} onChange={event => onType(event.target.value)} />
      <p className="design-hint" id={`${fieldId}-hint`}>
        {onSend ? 'The agent makes a new proposal in place of this one, with every row selected.' : 'You can send this once there is a proposal.'}
        {onSend && note.trim() && ' Send or clear the text before you confirm.'}
      </p>
      <div className="design-actions">
        {onSend && <Button type="submit" size="sm" disabled={busy || !note.trim()}>Send request</Button>}
        <Button className="design-outline" variant="secondary" size="sm" disabled={busy} onClick={onClear}>{note ? 'Clear' : 'Back'}</Button>
      </div>
    </form>
  );
}

function PlanDialog({ subject, stamp, onClose }) {
  const form = useSyncExternalStore(onPlans, () => planOf(subject));
  const { plan, note, sent, dropped, open, busy, since, unreachable } = form;
  const phase = phaseOf(form);
  const problem = form.problem || (open && !busy ? { type: 'unknown', asked: false } : null);
  const proposal = phase === 'proposal' ? plan.proposal : null;
  const typed = Boolean(note.trim());
  const [asking, setAsking] = useState(false);
  const agentText = useAgentText({ ...subject, stamp, make: planningText, wanted: phase === 'failed' });

  useEffect(() => showPlan(subject), [subject]);
  useEffect(() => { if (phase === 'waiting') setAsking(false); }, [phase]);

  const contentRef = useRef(null);
  const askRef = useRef(null); // Request changes, if it is there
  // The button that had the focus is gone with the last state: the keyboard stays here.
  const wasShown = useRef(false);
  useEffect(() => {
    const dialog = contentRef.current.closest('[role="dialog"]');
    if (wasShown.current && (!dialog.contains(document.activeElement) || document.activeElement.disabled)) dialog.focus();
    wasShown.current = true;
  }, [phase, busy, form.problem, form.outdated]);
  // A new proposal is read from its beginning, and that is where a problem is said.
  useEffect(() => { contentRef.current.scrollTop = 0; }, [phase, form.problem, form.outdated, plan?.failure]);

  const rows = proposal?.rows || [];
  const chosen = chosenRows(rows, dropped);
  const unsettled = ['unknown', 'unsaved', 'unfinished'].includes(problem?.type);
  const conflicts = conflictsOf(form);
  const isOutdated = Boolean(conflicts);
  const isSending = busy === 'confirm' || busy === 'cancel';
  // Closing keeps what somebody could go on with; a message that was read is no such thing.
  const isOver = phase === 'failed' || phase === 'stopped' || (proposal && !rows.length && !typed && !problem);
  const close = () => {
    onClose();
    if (isOver && !unsettled) leavePlan(subject);
  };
  const cancel = () => {
    leavePlan(subject, { withNote: true });
    if (!open) onClose();
  };

  const lost = [plan?.proposal && 'the last proposal', typed && 'your text'].filter(Boolean); // by Cancel while the agent works

  const count = action => rows.filter(row => row.action === action).length;
  const said = {
    waiting: 'The agent is making a proposal.',
    loading: 'Loading the plan.',
    proposal: isSending ? 'Saving.' : rows.length ? `The proposal has ${countOf(count('create'), 'new task')} and ${countOf(count('update'), 'change')}. ${chosen.length} of ${rows.length} selected.` : 'The proposal has no tasks.',
  }[phase] || '';

  const outline = { className: 'design-outline', variant: 'secondary' };
  const closeButton = <Button {...outline} onClick={close}>Close</Button>;
  const cancelButton = <Button {...outline} onClick={cancel} disabled={isSending}>Cancel</Button>;
  let actions;
  if (phase === 'waiting' || (phase === 'loading' && !problem)) actions = <>{cancelButton}{closeButton}</>;
  else if (problem?.type === 'unfinished') actions = <>{closeButton}<Button onClick={() => (open ? confirmPlan(subject) : lookAtPlan(subject))} disabled={isSending}>Try again</Button></>;
  else if (unsettled) actions = <>{cancelButton}<Button onClick={() => confirmPlan(subject)} disabled={isSending}>Try again</Button></>;
  else if (phase === 'failed') actions = <>{closeButton}<Button {...outline} onClick={() => startPlan(subject)}>Try again</Button><Button onClick={agentText.copy} disabled={!agentText.text}>Copy text</Button></>;
  else if (phase === 'stopped') actions = <>{closeButton}<Button onClick={() => startPlan(subject)}>{['not-started', 'no-name'].includes(problem.type) ? 'Try again' : 'Plan again'}</Button></>;
  else {
    actions = (
      <>
        {cancelButton}
        <Button {...outline} ref={askRef} aria-expanded={asking || typed} onClick={() => setAsking(true)} disabled={isSending || asking || typed}>Request changes</Button>
        {isOutdated && <Button onClick={() => revisePlan(subject, AFTER_CHANGES)}>Make a new proposal</Button>}
        {!isOutdated && rows.length > 0 && <Button onClick={() => confirmPlan(subject)} disabled={isSending || typed || !chosen.length}>{busy === 'confirm' ? 'Saving…' : confirmLabel(rows, chosen)}</Button>}
      </>
    );
  }

  return (
    <Modal open size="xl" title={`Plan tasks for “${subject.title}”`} onClose={close} showClose actions={actions}>
      <p className="sr-only" role="status">{said}</p>
      <ScrollArea ref={contentRef} className="design-points" innerClassName="design-points-inner design-plan" tabIndex={0} role="region" aria-label="Plan">
        {problem && !isSending && <Problem problem={problem} typed={typed} isOutdated={isOutdated} />}
        {proposal && isOutdated && <Outdated conflicts={conflicts} />}
        {phase === 'waiting' && (
          <>
            <Waiting since={since} unreachable={unreachable} />
            {typed && (
              <div>
                <p className="design-hint">{sent || busy === 'revise' ? 'You asked for:' : 'Not sent yet, your text from before:'}</p>
                <p className="design-note">{note}</p>
              </div>
            )}
            <p className="design-hint">
              Close leaves the agent at work: “Planning…” on the page of the topic leads back here. Cancel ends it{lost.length > 0 && `, and ${lost.join(' and ')} ${lost.length > 1 ? 'go' : 'goes'} with it`}. No task is created before you confirm.
            </p>
          </>
        )}
        {phase === 'loading' && !problem && (unreachable
          ? <Alert variant="warn" title="The plan cannot be loaded">{unreachable === true ? 'FlowBoard cannot be reached. It is asked again and again.' : unreachable}</Alert>
          : <p className="design-status">Loading the plan…</p>)}
        {phase === 'failed' && (
          <>
            <Alert variant="error" title={FAILED[plan.failure.code] || 'There is no proposal'}>{plan.failure.message}</Alert>
            <AgentText {...agentText} rows={12}>
              You can also copy this text into a conversation with your agent. It shows you its proposal there first, and creates tasks only after you agree.
            </AgentText>
          </>
        )}
        {proposal && plan.failure && <Alert variant="warn" title={`${FAILED[plan.failure.code] || 'There is no new proposal'}${isOutdated ? '' : '. This is the one before'}`}>{plan.failure.message}{typed && ' Your text is still here.'}</Alert>}
        {proposal && <Proposal proposal={proposal} dropped={dropped} locked={isSending || unsettled || isOutdated} onChoose={(row, on) => chooseRow(subject, row, on)} />}
        {(typed || asking) && phase !== 'waiting' && !unsettled && (
          <NoteField
            note={note}
            busy={isSending}
            isAsked={asking}
            onType={(text) => { typeNote(subject, text); setAsking(true); }} // it stays, also once it is empty
            onSend={proposal ? () => revisePlan(subject) : null}
            onClear={() => {
              const dialog = contentRef.current.closest('[role="dialog"]');
              typeNote(subject, '');
              setAsking(false);
              requestAnimationFrame(() => (askRef.current || dialog).focus());
            }}
          />
        )}
        {proposal && rows.length > 0 && !problem && !isOutdated && !isSending && !open && <p className="design-hint">Nothing is created before you confirm. {typed ? 'Close keeps the proposal and your text, Cancel throws both away.' : 'Close keeps the proposal, Cancel throws it away.'}</p>}
      </ScrollArea>
    </Modal>
  );
}

const LABEL = { none: 'Plan tasks', waiting: 'Planning…', proposal: 'Show proposal' };

/**
 * Has an agent propose tasks for a topic, and creates those a person confirms
 * (T-543-18). The agent goes on while the dialog is closed; the button says so. It is the
 * main button of the page, unless `quiet`: then another one is (D-006).
 */
export default function PlanTasks({ project, topicId, title, stamp, quiet = false, onSettled }) {
  const subject = useMemo(() => ({ project, topicId, title }), [project, topicId, title]);
  const form = useSyncExternalStore(onPlans, () => planOf(subject));
  const [open, setOpen] = useState(false);
  const phase = phaseOf(form);
  const { planId, plan, busy, problem } = form;

  // Asked only while an answer is missing, this page is shown and the browser is in front.
  const isMissing = Boolean(planId && !busy && (plan ? plan.state === 'working' : problem?.type !== 'unfinished'));
  useEffect(() => {
    if (!isMissing) return undefined;
    if (!planOf(subject).plan) lookAtPlan(subject);
    const { stop } = startAdaptivePoll({
      poll: async () => { await lookAtPlan(subject); return false; }, baseMs: LOOK_EVERY_MS, maxMs: LOOK_AT_LEAST_EVERY_MS,
    });
    return stop;
  }, [isMissing, planId, subject]);

  const latest = useRef(onSettled);
  latest.current = onSettled;
  useEffect(() => onPlanSettled((where, topic) => {
    if (where !== project || topic !== topicId) return;
    setOpen(false);
    latest.current();
  }), [project, topicId]);

  const show = () => {
    setOpen(true);
    if (phase === 'none') startPlan(subject);
    else if (phase === 'proposal') lookAtPlan(subject); // it may be gone since
  };
  const isOpen = Boolean(form.open) && !busy;
  return (
    <>
      <Button {...(quiet && { className: 'design-outline', variant: 'secondary' })} onClick={show} aria-haspopup="dialog">{isOpen ? 'Continue planning' : LABEL[phase] || 'Continue planning'}</Button>
      {open && <PlanDialog subject={subject} stamp={stamp} onClose={() => setOpen(false)} />}
    </>
  );
}
