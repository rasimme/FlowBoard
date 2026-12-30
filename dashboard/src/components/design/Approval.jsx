import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Modal from '../Modal.jsx';
import ScrollArea from '../ScrollArea.jsx';
import { approvalState, approveTopic, onApprovals, withdrawApproval } from '../../utils/approvalRequests.mjs';
import { answerId, answerOf } from '../../utils/designAnswers.mjs';
import { approvalOf, IS_OFF, ITS_NOTE, LOOKS_GOOD, OFF_KEY, offPoint, staySaid, taskSaid } from '../../utils/topicApproval.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { PointForm, useSettled } from './Points.jsx';

/**
 * T-576: the end of a design topic: what an approval says and takes along, to be read before
 * it is given. What is said comes from topicApproval.mjs, what is sent from
 * approvalRequests.mjs; here it is only drawn.
 */

const LISTED_AT_FIRST = 5;

export const useApprovalState = (project, topicId) => useSyncExternalStore(onApprovals, () => approvalState(project, topicId));

function TaskList({ said, tasks, status = false }) {
  const [all, setAll] = useState(false);
  if (!said) return null;
  const more = tasks.length - LISTED_AT_FIRST;
  return (
    <div>
      <p>{said}{tasks.length ? ':' : '.'}</p>
      {tasks.length > 0 && (
        <ul>
          {(all ? tasks : tasks.slice(0, LISTED_AT_FIRST)).map(task => <li key={task.id}>{taskSaid(task)}{status && <span className="design-hint">, {staySaid(task)}</span>}</li>)}
        </ul>
      )}
      {more > 0 && <button type="button" className="design-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${countOf(more, 'more task')}`}</button>}
    </div>
  );
}

const Problem = ({ problem }) => problem && <Alert variant="warn" title={problem.title}>{problem.text}</Alert>;

/** Everything there is to know, and the buttons. `onOff` leads to the words for what is wrong. */
function ApprovalForm({ project, topic, said, onOff, onApproved = () => {} }) {
  const { sending, problem } = useApprovalState(project, topic.id);
  const { canApprove, canWithdraw, note, approves, approvesSaid, stays, staysSaid, droppedSaid, open, sendBack } = said;
  const outline = { className: 'design-outline', variant: 'secondary', size: 'sm', disabled: Boolean(sending) };
  const approve = async () => {
    const answer = await approveTopic(project, topic);
    if (answer) onApproved(answer);
  };
  return (
    <div className="design-approval-form">
      {said.said.map(sentence => <p key={sentence}>{sentence}</p>)}
      {note && <p className="design-note" tabIndex={note.length > 600 ? 0 : undefined}>{ITS_NOTE} {note}</p>}
      <TaskList said={approvesSaid} tasks={approves} />
      <TaskList said={staysSaid} tasks={stays} status />
      {droppedSaid && <p>{droppedSaid}</p>}
      {open && <p>{open}</p>}
      <Problem problem={problem} />
      <div className="design-actions">
        {canApprove && <Button size="sm" className="design-main" disabled={Boolean(sending)} onClick={approve}>{sending === 'approve' ? 'Saving…' : LOOKS_GOOD}</Button>}
        {(canApprove || canWithdraw) && sendBack.length > 0 && <Button {...outline} aria-haspopup="dialog" onClick={onOff}>{IS_OFF}</Button>}
        {canWithdraw && <Button {...outline} title="The tasks that were approved with it stay as they are" onClick={() => withdrawApproval(project, topic)}>{sending === 'withdraw' ? 'Saving…' : 'Take approval back'}</Button>}
      </div>
      {canApprove && !sendBack.length && <p className="design-hint">No finished task of this topic can go back to work. If something is off, tell your agent, or create a task for it.</p>}
    </div>
  );
}

/** What is wrong with the result, in the words of the user. A task goes back to work with them. */
export function OffDialog({ project, topic, onClose }) {
  const tasks = topic.work?.sendBack || [];
  const [chosen, setChosen] = useState(null);
  const selectId = useId();
  const target = tasks.find(({ id }) => id === chosen)?.id || tasks[0]?.id || null;
  const point = offPoint(topic, target);
  useSettled(project, useCallback((topicId, key) => {
    if (topicId === topic.id && key === OFF_KEY && !answerOf(answerId(project, { topic: topicId, key })).problem) onClose();
  }, [project, topic.id, onClose]));
  return (
    <Modal open size="lg" title={IS_OFF} onClose={onClose} showClose fitted>
      <ScrollArea className="design-points" innerClassName="design-points-inner">
        <PointForm project={project} point={point} open="rework" gone={!target}>
          <p>Say what is wrong with the result. The topic “{topic.title}” stays as it is.</p>
          {tasks.length === 1 && <p>{taskSaid(tasks[0])} goes back to work with your description.</p>}
          {tasks.length > 1 && (
            <div className="design-pick">
              <label htmlFor={selectId}>This task goes back to work with your description</label>
              <select id={selectId} value={target} onChange={event => setChosen(event.target.value)}>
                {tasks.map(task => <option key={task.id} value={task.id}>{taskSaid(task)}</option>)}
              </select>
              <p className="design-hint">The one that was finished last is chosen. Any will do: the agent reads what you wrote.</p>
            </div>
          )}
        </PointForm>
      </ScrollArea>
    </Modal>
  );
}

/** On the page of a topic, below its head. Nothing while there is nothing to say. */
export function ApprovalPanel({ project, topic }) {
  const said = approvalOf(topic);
  const { problem } = useApprovalState(project, topic.id);
  const [off, setOff] = useState(false);
  const close = useCallback(() => setOff(false), []);
  const ref = useRef(null);
  const acted = useRef(false);
  // The button that was pressed is gone once the topic is another one: the keyboard goes on here.
  useEffect(() => {
    if (!acted.current || document.activeElement !== document.body) return;
    acted.current = false;
    ref.current?.focus({ preventScroll: true });
  }, [topic]);
  if (!said) {
    // Somebody went on with the topic while this was approved: that has to be said all the same.
    return problem && <section ref={ref} tabIndex={-1} className="design-approval" aria-label="Approval" data-approval="refused"><Problem problem={problem} /></section>;
  }
  return (
    <section ref={ref} tabIndex={-1} className={`design-approval is-${said.state}`} aria-label="Approval" data-approval={said.state} onClick={() => { acted.current = true; }}>
      <h2>{said.title}</h2>
      <ApprovalForm project={project} topic={topic} said={said} onOff={() => setOff(true)} />
      {off && <OffDialog project={project} topic={topic} onClose={close} />}
    </section>
  );
}

/** The same as a dialog, where there is no room for all of it, such as on the stage. */
export function ApprovalDialog({ project, topic, onOff, onApproved, onOpenTopic, onClose }) {
  const said = approvalOf(topic);
  const { problem } = useApprovalState(project, topic.id);
  return (
    <Modal
      open
      size="lg"
      title={`“${topic.title}”: does it look good?`}
      onClose={onClose}
      showClose
      fitted
      actions={<Button className="design-outline" variant="secondary" size="sm" onClick={onOpenTopic}>Open topic</Button>}
    >
      <ScrollArea className="design-points" innerClassName="design-points-inner">
        {said?.canApprove
          ? <ApprovalForm project={project} topic={topic} said={said} onOff={onOff} onApproved={onApproved} />
          : <><p role="status">There is nothing to approve here any more.</p><Problem problem={problem} /></>}
      </ScrollArea>
    </Modal>
  );
}
