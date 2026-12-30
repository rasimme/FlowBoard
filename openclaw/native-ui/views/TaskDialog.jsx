/** All about a single task in review, where the view beside the chat has no room for it, and the words for what is off. */
import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import Alert from '../../../dashboard/src/components/Alert.jsx';
import DashboardButton from '../../../dashboard/src/components/Button.jsx';
import Modal from '../../../dashboard/src/components/Modal.jsx';
import ScrollArea from '../../../dashboard/src/components/ScrollArea.jsx';
import Textarea from '../../../dashboard/src/components/Textarea.jsx';
import { FIELDS } from '../../../dashboard/src/components/design/Points.jsx';
import { IS_OFF, LOOKS_GOOD } from '../../../dashboard/src/utils/topicApproval.mjs';
import { approveTask, offText, onTaskStates, sendTaskBack, taskState, typeOff } from '../task-approval.js';

/** What an approval of a single task does. */
export const TASK_THEN = `${LOOKS_GOOD} approves this task. It is done then.`;

export const useTaskState = (project, id) => useSyncExternalStore(onTaskStates, () => taskState(project, id));

export function TaskDialog({ project, task, off, onOff, onDone, onOpen, onClose }) {
  const { sending, problem } = useTaskState(project, task.id);
  const text = useSyncExternalStore(onTaskStates, () => offText(project, task.id));
  const field = useRef(null);
  const id = useId();
  useEffect(() => { if (off) field.current?.focus(); }, [off]);
  const { label, send } = FIELDS.rework;
  const run = async (act) => {
    const said = await act(project, task);
    if (said) onDone(said);
  };
  const outline = { className: 'design-outline', variant: 'secondary', size: 'sm', disabled: Boolean(sending) };
  return (
    <Modal open size="lg" title={off ? IS_OFF : `“${task.title}”: does it look good?`} onClose={onClose} showClose fitted actions={<DashboardButton {...outline} disabled={false} onClick={onOpen}>Open task</DashboardButton>}>
      <ScrollArea className="design-points" innerClassName="design-points-inner">
        <div className="design-approval-form">
          {off && <p>“{task.title}” ({task.id}) goes back to work with your description.</p>}
          {!off && task.lastReport && <p className="design-note" tabIndex={task.lastReport.text.length > 600 ? 0 : undefined}>{task.lastReport.text}</p>}
          {!off && <p>{TASK_THEN}</p>}
          {problem && <Alert variant="warn" title={problem.title}>{problem.text}</Alert>}
          {off && (
            <form className="design-point-field" onSubmit={(event) => { event.preventDefault(); run(sendTaskBack); }}>
              <label htmlFor={id}>{label}</label>
              <Textarea ref={field} id={id} rows={3} maxLength={10000} value={text} readOnly={Boolean(sending)} aria-describedby={`${id}-hint`} onChange={event => typeOff(project, task.id, event.target.value)} />
              <p className="design-hint" id={`${id}-hint`}>Whoever works on the task next reads this.</p>
              <div className="design-actions"><DashboardButton type="submit" size="sm" disabled={Boolean(sending) || !text.trim()}>{sending ? 'Saving…' : send}</DashboardButton></div>
            </form>
          )}
          {!off && (
            <div className="design-actions">
              <DashboardButton size="sm" className="design-main" disabled={Boolean(sending)} onClick={() => run(approveTask)}>{sending ? 'Saving…' : LOOKS_GOOD}</DashboardButton>
              <DashboardButton {...outline} aria-haspopup="dialog" onClick={onOff}>{IS_OFF}</DashboardButton>
            </div>
          )}
        </div>
      </ScrollArea>
    </Modal>
  );
}
