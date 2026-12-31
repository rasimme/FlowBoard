import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, MoreVertical } from 'lucide-react';
import Alert from '../Alert.jsx';
import Popover from '../Popover.jsx';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { useDesignData, useDesignStamp } from '../../hooks/useDesignData.js';
import { LIMITS } from '../../../design-format.mjs';
import { pointsOf } from '../../utils/designPoints.mjs';
import { checkSentence, comparedFrom, currentVersion, designNotice, isEarlier, versionSentence } from '../../utils/designTasks.mjs';
import { showToast } from '../../utils/toast.js';
import ChangesDialog from './ChangesDialog.jsx';
import { PointDialog, useReread, useSettled } from './Points.jsx';
import TopicPicker from './TopicPicker.jsx';
import '../../../styles/design.css';

const MENU_WIDTH = 280;
const NONE = [];

/**
 * What the menu at the end of the line says: where the topic comes from, the versions and
 * what was reported, all of what the panel said before in lines of its own (T-543-29).
 */
function detailsOf({ task, parentDesign, topic, current, unknown, error, uncheckedPart, lostPart }) {
  const { design, parentId } = task;
  const gone = error?.code === 'TOPIC_NOT_FOUND';
  const check = checkSentence(task.designCheck, current);
  // Whoever takes a task over holds its version with a reference of its own. It does not tell any
  // more whether somebody chose the topic or it came from the parent.
  const same = parentDesign?.topic === design.topic;
  const untold = same && design.pinned;
  return [
    design.inheritedFrom && `This topic comes from the parent task ${design.inheritedFrom}.`,
    !design.inheritedFrom && parentDesign && `${untold ? 'The' : 'Chosen for this task itself. Its'} parent ${untold ? 'task ' : ''}${parentId} has ${same ? 'the same topic' : parentDesign.topic}.`,
    `${versionSentence(design, current).text}${gone && error.version ? `, last known version ${error.version}` : ''}.`,
    unknown && 'The current version is not known at the moment.',
    check && `${check.text}.${check.by ? ` ${check.by}.` : ''}`,
    lostPart && `The part “${lostPart}” is not in ${current ? `version ${current}, the current one` : 'the current text'}. Its heading may have been changed or removed.`,
    uncheckedPart && `Whether the part “${uncheckedPart}” is in this text cannot be checked: not all of the topic is interpreted.`,
    gone && (error.version ? 'The file of this topic was deleted or renamed. FlowBoard kept the text of its versions.' : 'There is no file for this topic in design/.'),
    error && !gone && `${topic ? 'This may be out of date' : 'The topic cannot be shown'}: ${error.message}`,
  ].filter(Boolean);
}

/**
 * The menu of the line. Its first action has the focus when it opens, and what the menu says is
 * read with it. Popover closes it on Escape; Tab leaves it as well.
 */
function DesignMenu({ anchorRect, details, actions, onClose }) {
  const ref = useRef(null);
  const saysId = useId();
  useEffect(() => { (ref.current.querySelector('button') || ref.current).focus({ preventScroll: true }); }, []);
  const leave = (event) => {
    const buttons = [...ref.current.querySelectorAll('button')];
    if (event.key !== 'Tab' || buttons.includes(buttons[buttons.indexOf(document.activeElement) + (event.shiftKey ? -1 : 1)])) return;
    event.preventDefault();
    onClose();
  };
  return (
    <Popover open anchorRect={anchorRect} width={MENU_WIDTH} onClose={onClose}>
      <div ref={ref} className="design-menu" role="group" aria-label="Design of this task" aria-describedby={saysId} tabIndex={-1} onKeyDown={leave}>
        {actions.map(({ label, onClick }) => <button key={label} type="button" aria-describedby={saysId} onClick={onClick}>{label}</button>)}
        <div id={saysId}>{details.map(text => <p key={text}>{text}</p>)}</div>
      </div>
    </Popover>
  );
}

/**
 * The design topic of a task in its panel, as one line (T-543-13, T-543-29): its name, the part
 * the task is about, and below at most one thing to know. Everything else is on the page of the
 * topic or in the menu. Rendered with a `key` for each opening of the panel, so nothing of one
 * task is left for the next.
 *
 * `onSave(design)` resolves to `{ ok, error, task, warnings }`. `dialogOpen` is a
 * ref with the name of the dialog of this section that Escape belongs to, or null.
 */
export default function TaskDesign({ project, task, tasks, parentDesign, dialogOpen, onOpenTopic, onSave }) {
  const { watchDesign } = useDashboard();
  const stamp = useDesignStamp(project);
  const { design } = task;
  const topicId = design?.topic;
  // A report changes what the topic says about this task, so it is read again with it (T-543-26).
  const report = task.designCheck?.at || '';
  const { data: topic, error, loading, readWith, reload } = useDesignData(design ? `/api/projects/${project}/design/${encodeURIComponent(design.topic)}` : null, { stamp: stamp && `${stamp} ${report}` });
  const knowsReport = !readWith || readWith.endsWith(` ${report}`);
  const [dialog, setDialog] = useState(null);
  const [menuAt, setMenuAt] = useState(null);
  const [saving, setSaving] = useState(null); // the topic on its way, 'none' for removing
  const [outcome, setOutcome] = useState(null); // { done, message } if there is something to say
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; dialogOpen.current = null; };
  }, [dialogOpen]);
  useEffect(() => (topicId ? watchDesign() : undefined), [topicId, watchDesign]);

  const gone = error?.code === 'TOPIC_NOT_FOUND';
  // Without its file only an earlier text still has the name.
  const { data: kept } = useDesignData(gone && error.version ? `/api/projects/${project}/design/${encodeURIComponent(design.topic)}?version=${error.version}` : null);
  const latest = currentVersion(topic?.version, design?.version, task.designCheck?.version);
  // What is known from before is shown meanwhile, but not called the current version.
  const settled = !loading && !error && Boolean(latest || !topic?.version);
  const current = settled ? latest : null;

  // T-543-17: a deviation is answered here as it is beside the list and on the page.
  const deviations = topic ? pointsOf(topic).deviations : NONE;
  const point = deviations.find(({ deviation }) => deviation.task.id === task.id) || null;
  const [compared, setCompared] = useState(null); // stays while its dialog says that it was settled
  const readAgain = useCallback((id) => { if (id === topicId) reload(); }, [topicId, reload]);
  const answered = useRef(false); // here, and the keyboard has to go on somewhere
  useSettled(project, (id, key) => {
    if (id === topicId && key === compared?.key) answered.current = true;
    readAgain(id);
  });
  useReread(project, readAgain);

  const element = topic?.elements.find(({ id }) => id === design?.element) || null;
  const partUnsure = Boolean(topic && (!topic.interpreted || topic.elements.length >= LIMITS.elements));
  const lost = settled && topic && design?.element && !element ? design.element : null;
  const notice = design && (!loading || error) ? designNotice(task, {
    current, waits: topic && (point || knowsReport) ? Boolean(point) : null, gone, kept: error?.version, failed: Boolean(error), read: Boolean(topic), lostPart: partUnsure ? null : lost,
  }) : null;
  const from = design ? comparedFrom(task) : null;
  const comparable = isEarlier({ version: from }, latest);

  const open = (name) => { dialogOpen.current = name; setDialog(name); };
  const close = () => { dialogOpen.current = null; setDialog(null); };

  // Nothing to compare any more, or another topic: the dialog is over, and does not
  // come back by itself when there is something again.
  useEffect(() => {
    if (dialogOpen.current === 'changes') close();
  }, [topicId, comparable]);

  // The same for menu and comparison once the task has no topic: Escape would still belong to them.
  useEffect(() => {
    if (topicId) return;
    if (['menu', 'compare'].includes(dialogOpen.current)) dialogOpen.current = null;
    setMenuAt(null);
    setDialog(shown => (shown === 'compare' ? null : shown));
  }, [topicId, dialogOpen]);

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

  const closeCompared = useCallback(() => { dialogOpen.current = null; setDialog(null); }, [dialogOpen]);

  // "Compare" goes with the answer, and the focus with it: it goes on at the line.
  const line = useRef(null);
  useEffect(() => {
    if (!answered.current || dialog) return;
    const at = document.activeElement;
    if (at?.closest('.design-task-notice')) return; // it is still there
    answered.current = false;
    if (at === document.body) line.current?.focus({ preventScroll: true });
  });

  const menuButton = useRef(null);
  const openMenu = () => { dialogOpen.current = 'menu'; setMenuAt(menuButton.current.getBoundingClientRect()); };
  const closeMenu = useCallback(() => {
    if (dialogOpen.current === 'menu') dialogOpen.current = null;
    setMenuAt(null);
    menuButton.current?.focus({ preventScroll: true });
  }, [dialogOpen]);

  const editable = !task.trashedAt;
  const picker = dialog === 'pick' && (
    <TopicPicker project={project} task={task} tasks={tasks} parentDesign={parentDesign} stamp={stamp} saving={saving} refused={outcome && !outcome.done ? outcome.message : null} onChoose={choose} onClose={() => { setOutcome(null); close(); }} />
  );
  const said = outcome && !picker && (
    <Alert variant="warn" title={outcome.done ? 'Saved, with a notice' : 'The topic was not changed'} onDismiss={() => setOutcome(null)}>{outcome.message}</Alert>
  );
  if (!design) {
    return (
      <section className="design-task is-empty" aria-label="Design" data-task-design="none">
        <div className="design-task-head">
          <h3>Design</h3>
          {editable && <button type="button" className="design-link is-quiet" onClick={() => open('pick')}>Choose a topic</button>}
        </div>
        {said || <p className="design-hint">No topic.</p>}
        {picker}
      </section>
    );
  }

  const act = {
    gone: () => onOpenTopic(design.topic, null, { kept: true }),
    failed: reload,
    // Where it is not known which one it is, the page says more.
    deviates: () => { if (point) { setCompared(point); open('compare'); } else onOpenTopic(design.topic, null); },
    changed: () => open('changes'),
  }[notice?.kind];
  const actions = [
    editable && { label: 'Change topic', onClick: () => { closeMenu(); open('pick'); } },
    // The line has it only while it says that there are changes.
    current && comparable && notice?.kind !== 'changed' && { label: 'See changes', onClick: () => { closeMenu(); open('changes'); } },
    error && !gone && { label: 'Try again', onClick: () => { closeMenu(); reload(); } },
  ].filter(Boolean);
  const name = topic?.title || kept?.title || design.topic;
  return (
    <section className="design-task" aria-label="Design" data-task-design={design.topic}>
      <div className="design-task-line">
        <button ref={line} type="button" className="design-task-open" onClick={() => onOpenTopic(design.topic, element?.id || null)}>
          <span className="design-task-label">Design</span>
          <span className="design-task-name">
            {name}
            {element && <><span className="design-task-slash"> / </span>{element.title || 'Untitled'}</>}
            <ChevronRight size={14} aria-hidden="true" />
          </span>
          {!topic && !error && <span className="design-hint" role="status">Loading…</span>}
        </button>
        <button ref={menuButton} type="button" className="design-task-more" aria-label="More about the design" aria-expanded={Boolean(menuAt)} onClick={openMenu}>
          <MoreVertical size={16} aria-hidden="true" />
        </button>
      </div>
      {notice && (
        <div className="design-task-notice" data-design-notice={notice.kind}>
          <span role="status" className={`design-state is-${notice.tone}`}>{notice.text}</span>
          {notice.action && <button type="button" onClick={act} disabled={notice.kind === 'failed' && loading}><span>{notice.action}</span></button>}
        </div>
      )}
      {said && <div className="design-task-said">{said}</div>}
      {menuAt && (
        <DesignMenu
          anchorRect={menuAt}
          details={detailsOf({ task, parentDesign, topic, current, unknown: Boolean(topic) && !loading && !error && !latest, error, uncheckedPart: partUnsure ? lost : null, lostPart: partUnsure || notice?.kind === 'part' ? null : lost })}
          actions={actions}
          onClose={closeMenu}
        />
      )}
      {picker}
      {dialog === 'changes' && comparable && (
        <ChangesDialog project={project} topic={design.topic} title={topic.title} from={from} to={latest} current={current} stamp={stamp} onClose={close} />
      )}
      {dialog === 'compare' && compared && (
        <PointDialog project={project} chosen={compared} points={deviations} isThere={() => null} onOpenTopic={onOpenTopic} onOpenTask={() => {}} onClose={closeCompared} />
      )}
    </section>
  );
}
