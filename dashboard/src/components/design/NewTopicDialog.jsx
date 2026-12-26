import { useEffect, useRef, useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import FormGroup from '../FormGroup.jsx';
import Input from '../Input.jsx';
import Modal from '../Modal.jsx';
import Textarea from '../Textarea.jsx';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { changeForm, forgetForm, formOf, submitTopic } from '../../utils/newTopic.mjs';
import { showToast } from '../../utils/toast.js';

/** The answer came after the dialog was left: say it, and go nowhere. */
function tellLater(project, title) {
  return ({ created, refused }) => {
    if (created) showToast(`The topic “${title}” was created in ${project}.`, 'success');
    else if (refused) showToast(`The topic “${title}” was not created: ${refused}. New topic still has your text.`, 'warn');
    else showToast(`FlowBoard did not say whether the topic “${title}” was created. New topic still has your text.`, 'warn');
  };
}

/**
 * A new topic from a title and a goal (T-543-14). `known` are the ids of the topics
 * there are. What was typed stays until the topic is created or somebody cancels.
 */
export default function NewTopicDialog({ project, known, onCreated, onClose }) {
  const { staysIn } = useDashboard();
  const [form] = useState(() => formOf(project));
  const [title, setTitle] = useState(form.title);
  const [goal, setGoal] = useState(form.goal);
  const [waiting, setWaiting] = useState(form.waiting);
  const [answer, setAnswer] = useState(null);
  const titleRef = useRef(null);

  useEffect(() => { titleRef.current.focus(); }, []);

  const arrived = useRef(null);
  arrived.current = (next) => {
    if (!next.created) {
      setWaiting(false);
      setAnswer(next);
      return;
    }
    const stays = staysIn(project);
    if (!stays) tellLater(project, next.created.title)(next);
    onClose();
    onCreated(stays ? next.created.id : null);
  };
  useEffect(() => {
    const listener = next => arrived.current(next);
    form.onAnswer = listener;
    return () => { if (form.onAnswer === listener) form.onAnswer = null; };
  }, [form]);

  const type = (field, set) => (event) => {
    changeForm(project, { [field]: event.target.value });
    set(event.target.value);
  };
  const submit = (event) => {
    event.preventDefault();
    if (form.waiting || !title.trim()) return;
    setAnswer(null);
    setWaiting(true);
    submitTopic(project, known, tellLater(project, title.trim()));
  };
  const cancel = () => {
    if (form.lost) changeForm(project, { title: '', goal: '' }); // it is looked for before the next one is sent
    else forgetForm(project);
    onClose();
  };

  const { refused, unknown, asked, unread, earlier, own } = answer || {};
  return (
    <Modal
      open
      title="New topic"
      onClose={onClose}
      dismissible={!waiting}
      actions={(
        <>
          <Button className="design-outline" variant="secondary" onClick={cancel} disabled={waiting}>Cancel</Button>
          <Button type="submit" form="design-new-topic" disabled={waiting || !title.trim()}>{waiting ? 'Creating…' : 'Create topic'}</Button>
        </>
      )}
    >
      <form id="design-new-topic" className="design-new" onSubmit={submit}>
        {refused && <Alert variant="error" title="The topic was not created">{refused}.</Alert>}
        {unknown && (
          <Alert variant="warn" title="Nobody knows yet whether the topic was created">
            {asked ? 'The connection was lost, and FlowBoard does not have the topic so far.' : 'FlowBoard cannot be reached.'}
            {' '}Your text is still here. Try again: FlowBoard looks for the topic before it creates one.
          </Alert>
        )}
        {unread && (
          <Alert
            variant="warn"
            title={`${unread.id} can be the topic you wanted to create`}
            action={<Button className="design-outline" variant="secondary" size="sm" onClick={() => { onClose(); onCreated(unread.id); }}>Open it</Button>}
          >
            It appeared after the connection was lost, and FlowBoard cannot read it so far. Look at it first: if that stays so, Create topic makes another one.
          </Alert>
        )}
        {earlier && (
          <Alert
            variant="warn"
            title={`“${earlier.title}” is already there`}
            action={<Button className="design-outline" variant="secondary" size="sm" onClick={() => { onClose(); onCreated(earlier.id); }}>Open it</Button>}
          >
            {own
              ? 'Your first attempt created it before the connection was lost.'
              : 'A topic with this title appeared meanwhile, but with another goal. It is probably not yours.'}
            {' '}Create topic now makes another one from this text, which stays here until then.
          </Alert>
        )}
        <FormGroup label="Title" htmlFor="design-new-title">
          <Input ref={titleRef} id="design-new-title" value={title} onChange={type('title', setTitle)} disabled={waiting} required autoComplete="off" placeholder="What this part of the project is called" />
        </FormGroup>
        <FormGroup label="Goal" htmlFor="design-new-goal">
          <Textarea id="design-new-goal" rows={4} value={goal} onChange={type('goal', setGoal)} disabled={waiting} placeholder="One or two sentences: what should be true in the end" />
        </FormGroup>
        <p className="design-hint" role="status">{waiting ? 'Creating the topic…' : `It starts as a draft in ${project}. The rest can come later.`}</p>
      </form>
    </Modal>
  );
}
