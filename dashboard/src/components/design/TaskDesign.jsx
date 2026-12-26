import { useEffect, useRef, useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { useDesignData, useDesignStamp } from '../../hooks/useDesignData.js';
import { LIMITS } from '../../../design-format.mjs';
import { checkSentence, currentVersion, isBehind, isEarlier, versionSentence } from '../../utils/designTasks.mjs';
import { showToast } from '../../utils/toast.js';
import ChangesDialog from './ChangesDialog.jsx';
import TopicPicker from './TopicPicker.jsx';
import '../../../styles/design.css';

// The panel shows a few lines; the rest of a long goal is on the page.
const GOAL_SHOWN = 600;

/** The part of the topic the task is about, and whether the topic still has it. */
function Part({ id, topic, current, settled, onOpen }) {
  if (!topic) return null;
  const element = topic.elements.find(entry => entry.id === id);
  if (element) return <p>Part: <button type="button" className="design-link" onClick={() => onOpen(id)}>{element.title || 'Untitled'}</button></p>;
  if (!settled) return null;
  if (!topic.interpreted || topic.elements.length >= LIMITS.elements) {
    return <p className="design-hint">Whether the part “{id}” is in this text cannot be checked: not all of the topic is interpreted.</p>;
  }
  return (
    <p className="is-warn" data-part-missing={id}>
      The part “{id}” is not in {current ? `version ${current}` : 'the current text'}. Its heading may have been changed or removed.
      {' '}<button type="button" className="design-link" onClick={() => onOpen(null)}>Open the whole topic</button>
    </p>
  );
}

/**
 * The design topic of a task in its panel (T-543-13): goal, the version the task
 * has and the one the topic has now, and what was reported on it. Rendered with a
 * `key` for each opening of the panel, so nothing of one task is left for the next.
 *
 * `onSave(design)` resolves to `{ ok, error, task, warnings }`. `dialogOpen` is a
 * ref with the name of the dialog of this section that Escape belongs to, or null.
 */
export default function TaskDesign({ project, task, tasks, parentDesign, dialogOpen, onOpenTopic, onOpenTask, onSave }) {
  const { watchDesign } = useDashboard();
  const stamp = useDesignStamp(project);
  const { design } = task;
  const { data: topic, error, loading, reload } = useDesignData(design ? `/api/projects/${project}/design/${encodeURIComponent(design.topic)}` : null, { stamp });
  const [dialog, setDialog] = useState(null);
  const [saving, setSaving] = useState(null); // the topic on its way, 'none' for removing
  const [outcome, setOutcome] = useState(null); // { done, message } if there is something to say
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; dialogOpen.current = null; };
  }, [dialogOpen]);
  const topicId = design?.topic;
  useEffect(() => (topicId ? watchDesign() : undefined), [topicId, watchDesign]);

  const latest = currentVersion(topic?.version, design?.version, task.designCheck?.version);
  const comparable = isEarlier(design || {}, latest);

  const open = (name) => { dialogOpen.current = name; setDialog(name); };
  const close = () => { dialogOpen.current = null; setDialog(null); };

  // Nothing to compare any more, or another topic: the dialog is over, and does not
  // come back by itself when there is something again.
  useEffect(() => {
    if (dialogOpen.current === 'changes') close();
  }, [topicId, comparable]);

  async function choose(wanted) {
    if (saving) return;
    setSaving(wanted || 'none');
    setOutcome(null);
    const result = await onSave(wanted ? { topic: wanted } : null);
    const { ok, warnings = [] } = result;
    const now = result.task?.design;
    const done = ok && (wanted ? now?.topic === wanted && !now.inheritedFrom : !now || Boolean(now.inheritedFrom));
    const message = ok ? warnings.join(' ') : result.error;
    if (!mounted.current) {
      // The panel is closed or shows another task: say which one this is about.
      if (!done) showToast(`${task.id} in ${project}: the topic was not changed. ${message}`, 'error');
      else if (message) showToast(`${task.id} in ${project}: ${message}`, 'warn');
      return;
    }
    setSaving(null);
    setOutcome(message || !done ? { done, message } : null);
    // Another dialog can be open by now; only the choice is over.
    if (done && dialogOpen.current === 'pick') close();
  }

  const editable = !task.trashedAt;
  const picker = dialog === 'pick' && (
    <TopicPicker project={project} task={task} tasks={tasks} parentDesign={parentDesign} stamp={stamp} saving={saving} refused={outcome && !outcome.done ? outcome.message : null} onChoose={choose} onClose={() => { setOutcome(null); close(); }} />
  );
  const head = (
    <div className="design-task-head">
      <h3>Design</h3>
      {editable && <button type="button" className="design-link is-quiet" onClick={() => open('pick')}>{design ? 'Change topic' : 'Choose a topic'}</button>}
    </div>
  );
  const said = outcome && !picker && (
    <Alert variant="warn" title={outcome.done ? 'Saved, with a notice' : 'The topic was not changed'} onDismiss={() => setOutcome(null)}>{outcome.message}</Alert>
  );
  if (!design) {
    return (
      <section className="design-task is-empty" aria-label="Design" data-task-design="none">
        {head}
        {said || <p className="design-hint">No topic.</p>}
        {picker}
      </section>
    );
  }

  const gone = error?.code === 'TOPIC_NOT_FOUND';
  // What is known from before is shown meanwhile, but not called the current version.
  const settled = !loading && !error && Boolean(latest || !topic?.version);
  const current = settled ? latest : null;
  const version = versionSentence(design, current);
  const check = checkSentence(task.designCheck, current);
  const show = element => onOpenTopic(design.topic, element);
  return (
    <section className="design-task" aria-label="Design" data-task-design={design.topic}>
      {head}
      {said}
      <div className="design-task-card">
        <button type="button" className="design-task-open" onClick={() => show(topic?.elements.some(({ id }) => id === design.element) ? design.element : null)}>
          {topic?.title || design.topic}
        </button>
        {topic?.goal && (
          <div className="design-task-goal"><MarkdownPreview content={topic.goal.slice(0, GOAL_SHOWN)} links={false} showHtml /></div>
        )}
        {!topic && !error && <p className="design-hint" role="status">Loading the topic…</p>}
        {gone && <p>{error.version ? 'The file of this topic was deleted or renamed. FlowBoard kept the text of its versions.' : 'There is no file for this topic in context/.'}</p>}
      </div>
      {error && !gone && (
        <p className="is-warn" role="status">
          {topic ? 'This may be out of date' : 'The topic cannot be shown'}: {error.message}
          {' '}<button type="button" className="design-link" onClick={reload} disabled={loading}>Try again</button>
        </p>
      )}
      <div className={`design-task-version${isBehind(task, current) ? ' is-warn' : ''}`}>
        <span>{version.text}{gone && error.version ? `, last known version ${error.version}` : ''}</span>
        {current && comparable && <button type="button" className="design-link" onClick={() => open('changes')}>Show changes</button>}
      </div>
      {!loading && !error && topic && !latest && <p className="design-hint">The current version is not known at the moment.</p>}
      {design.element && <Part id={design.element} topic={topic} current={current} settled={settled} onOpen={show} />}
      {design.inheritedFrom && (
        <p className="design-hint" data-inherited-from={design.inheritedFrom}>
          Taken over from the parent task <button type="button" className="design-link" onClick={() => onOpenTask(design.inheritedFrom)}>{design.inheritedFrom}</button>
        </p>
      )}
      {!design.inheritedFrom && parentDesign && (
        <p className="design-hint">Chosen for this task itself. Its parent {task.parentId} has {parentDesign.topic === design.topic ? 'the same topic' : parentDesign.topic}.</p>
      )}
      {check && (
        <p className="design-task-check" data-check={check.tone}>
          <span className={`design-state is-check-${check.tone}`}>{check.text}</span>
          {check.by && <span className="design-hint">{check.by}</span>}
        </p>
      )}
      {picker}
      {dialog === 'changes' && comparable && (
        <ChangesDialog project={project} topic={design.topic} title={topic.title} from={design.version} to={latest} current={current} stamp={stamp} onClose={close} />
      )}
    </section>
  );
}
