import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import ScrollArea from '../ScrollArea.jsx';
import { useAppState } from '../../context/AppStateContext.jsx';
import { useDesignData } from '../../hooks/useDesignData.js';
import { leaveScroll, useScrollMemory } from '../../hooks/useScrollMemory.js';
import { copyText } from '../../utils/clipboard.js';
import { copyablePath, dateOf, fileAction, isApprovalLast, isPending, pageSections, projectPath, readNotice, slug, stateSentence, withExplanations } from '../../utils/designTopics.mjs';
import { pointsOf, pointsWithoutFile } from '../../utils/designPoints.mjs';
import { lastChecked, tasksOfTopic } from '../../utils/designTasks.mjs';
import { showToast } from '../../utils/toast.js';
import { approvalOf, OFF_KEY } from '../../utils/topicApproval.mjs';
import { ApprovalPanel } from './Approval.jsx';
import ChangesDialog from './ChangesDialog.jsx';
import DiscussTopic from './DiscussTopic.jsx';
import KeepPlace from './KeepPlace.jsx';
import PlanTasks from './PlanTasks.jsx';
import { DeviationPanels, LeftAnswers, useReread, useSettled } from './Points.jsx';
import StateMark from './StateMark.jsx';
import { ImageDialog } from './TopicImage.jsx';
import { PrototypeDialog } from './TopicPrototype.jsx';
import TopicTasks from './TopicTasks.jsx';
import TopicSection, { NotWritten, TopicContext, TopicText } from './TopicSection.jsx';

const NOTICES_AT_FIRST = 3;
// A goal is one or two sentences. A longer one is set as text, not as a headline.
const GOAL_AS_HEADLINE = 240;
const PLAIN_TEXT_SHOWN = 200 * 1000;

const imagesPending = ({ images, prototypes = [] }) => images.some(isPending) || prototypes.some(prototype => isPending(prototype) && !prototype.problem);

function Notices({ warnings }) {
  const [all, setAll] = useState(false);
  if (!warnings.length) return null;
  const shown = all ? warnings : warnings.slice(0, NOTICES_AT_FIRST);
  return (
    <section className="design-panel is-notices" aria-label="Notices">
      <h2>Notices about this file</h2>
      <p className="design-hint">They block nothing. The topic is shown as far as it can be read.</p>
      <ul>
        {shown.map((warning, index) => {
          const { line, message } = readNotice(warning);
          return <li key={index}>{line && <span className="design-hint">Line {line} </span>}{message}</li>;
        })}
      </ul>
      {warnings.length > NOTICES_AT_FIRST && (
        <button type="button" className="design-link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${warnings.length}`}
        </button>
      )}
    </section>
  );
}

/** What was found when a version was checked, or approved, for the comparison with it. */
function checkedNote(topic) {
  if (isApprovalLast(topic)) {
    const { version, at } = topic.approval;
    return `Version ${version} was approved${dateOf(at) && ` on ${dateOf(at)}`}. What is listed here came after that.`;
  }
  const { version, result, task, agent, at } = topic.lastCheck;
  const by = [agent && `by ${agent}`, dateOf(at) && `on ${dateOf(at)}`, task && `with ${task}`].filter(Boolean).join(' ');
  return `Version ${version} was checked last${by && `, ${by}`}. The result ${result === 'matches' ? 'matched it' : 'deviated from it'}. What is listed here was not checked yet.`;
}

const openTask = id => window.openTaskDetail?.(id, { focus: true });

function PlainText({ content }) {
  if (!content.trim()) return null;
  return (
    <>
      <p className="design-hint">
        {content.length > PLAIN_TEXT_SHOWN ? 'The beginning of the text as it is written; all of it is in the file.' : 'The text as it is written.'}
      </p>
      <pre className="design-plain">{content.slice(0, PLAIN_TEXT_SHOWN)}</pre>
    </>
  );
}

/**
 * One topic to read. `element` is where to start, if it was asked for;
 * `onElementShown` hears of every place in the topic somebody goes to, and
 * `onElementMissing` if there is none. Another `stamp`: read the topic again.
 * `opened` is another object each time somebody opens the topic, also this one. `kept`: they
 * asked for the last version of one whose file is gone.
 */
export default function TopicPage({ project, topicId, element: wantedElement, stamp, kept, opened, onElementShown, onElementMissing, onAllTopics, onOpenTopic, onOpenFile }) {
  const [version, setVersion] = useState(null);
  const { data: topic, error, loading, reload } = useDesignData(
    `/api/projects/${project}/design/${encodeURIComponent(topicId)}${version ? `?version=${version}` : ''}`, { unfinished: imagesPending, stamp });
  const [image, setImage] = useState(null);
  const [prototype, setPrototype] = useState(null);
  const [comparing, setComparing] = useState(false);
  const allTasks = useAppState().state.tasks;
  const tasks = useMemo(() => tasksOfTopic(allTasks || [], topicId), [allTasks, topicId]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [jump, setJump] = useState(null); // { id, asked }: the element to go to next, `asked` by a link
  const [missing, setMissing] = useState(null); // the element a link asked for in vain
  const onTheWay = useRef(null); // the place the page is scrolling to
  const scrollRef = useRef(null);
  const titleRef = useRef(null);
  const goneRef = useRef(null);
  const ready = Boolean(topic);
  useScrollMemory(scrollRef, `${project}/${topicId}`, ready);

  const sections = useMemo(() => (topic ? pageSections(topic) : []), [topic]);

  const sectionWith = useCallback(id => sections.find(section => section.id === id || section.elements.some(element => element.id === id)), [sections]);
  const goTo = useCallback((id, asked = false) => {
    const section = sectionWith(id);
    if (section) setExpanded(before => (before.has(section.id) ? before : new Set(before).add(section.id)));
    setJump({ id, asked });
  }, [sectionWith]);

  // After the render that made sure the element is there.
  useEffect(() => {
    if (!jump) return undefined;
    // By comparison, not by selector or DOM id: the id comes from the file.
    // Headings inside a text have no id in the data, only their words.
    const node = [...scrollRef.current.querySelectorAll('[data-design-element], [data-design-section], h1, .md-content :is(h4, h5, h6)')]
      .find(({ dataset, textContent }) => (dataset.designElement ?? dataset.designSection ?? slug(textContent)) === jump.id);
    setMissing(!node && jump.asked ? jump.id : null);
    if (!node) {
      if (jump.asked) onElementMissing();
      else showToast('This page has no such place.', 'warn');
      return undefined;
    }
    leaveScroll(`${project}/${topicId}`);
    node.tabIndex = -1;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
    node.classList.add('is-target');
    onTheWay.current = node;
    const arrived = () => { onTheWay.current = null; };
    const page = scrollRef.current;
    const inputs = ['scrollend', 'wheel', 'touchstart', 'keydown'];
    for (const input of inputs) page.addEventListener(input, arrived, { passive: true });
    const timer = setTimeout(() => { arrived(); node.classList.remove('is-target'); }, 2500);
    onElementShown(jump.id);
    return () => {
      arrived();
      for (const input of inputs) page.removeEventListener(input, arrived);
      clearTimeout(timer);
      node.classList.remove('is-target');
    };
  }, [jump, project, topicId, onElementShown, onElementMissing]);

  // An element that was asked for is asked for once: coming back from a file,
  // the reading position counts. What an older answer does not have may be in the
  // one that is on its way.
  useEffect(() => {
    if (!ready || !wantedElement) return;
    if (loading && !sectionWith(wantedElement)) return;
    goTo(wantedElement, true);
  }, [ready, loading, sectionWith, wantedElement, goTo]);

  const last = error?.code === 'TOPIC_NOT_FOUND' ? error.version : null;
  useEffect(() => {
    if (kept && last) setVersion(last);
  }, [kept, last, opened]);

  // The file is there again: its text counts, not the stored one shown meanwhile.
  useEffect(() => {
    if (version && topic?.file) setVersion(null);
  }, [version, topic]);

  // The card or search result that was chosen is gone: the keyboard goes on at the title.
  useEffect(() => {
    if (ready && document.activeElement === document.body) titleRef.current.focus({ preventScroll: true });
  }, [ready, opened]);

  // T-543-17: what waits for an answer. An earlier text has nothing to settle.
  const points = useMemo(() => (topic?.file && topic.currentVersion === undefined ? pointsOf(topic) : null), [topic]);
  const byKey = useMemo(() => new Map(points ? [...points.questions, ...points.assumptions, ...points.deviations].map(point => [point.key, point]) : []), [points]);
  const isThere = useCallback((id, key) => (id === topicId && points && topic.interpreted ? key === OFF_KEY || byKey.has(key) : null), [topicId, points, topic, byKey]);
  const settledIn = useRef(null);
  useSettled(project, (id, key) => {
    if (id !== topicId) return;
    settledIn.current = { question: 'Open questions', assumption: 'Assumptions' }[key.split(':')[0]] || 'none';
    reload();
  });
  useReread(project, (id) => { if (id === topicId) reload(); });
  // Its buttons are gone with the next answer: the keyboard goes on in their section.
  useEffect(() => {
    if (!settledIn.current || document.activeElement !== document.body) return;
    if (!topic) {
      goneRef.current?.focus(); // what is left without a file
      settledIn.current = null;
      return;
    }
    const section = [...scrollRef.current.querySelectorAll('[data-section]')].find(({ dataset }) => dataset.section === settledIn.current);
    settledIn.current = null;
    (section || titleRef.current).focus({ preventScroll: true });
  }, [topic, error]);

  const actions = useMemo(() => ({
    project,
    topic,
    points: byKey,
    openFile: onOpenFile,
    showImage: setImage,
    showPrototype: setPrototype,
    async follow(link) {
      if (link.type === 'element') {
        if (link.topic !== topicId) onOpenTopic(link.topic, link.element);
        else if (link.element) goTo(link.element);
        else scrollRef.current.scrollTo({ top: 0 });
        return;
      }
      if (link.type !== 'file') {
        showToast('This link leads nowhere FlowBoard can go.', 'warn');
        return;
      }
      const action = fileAction(link.path, topic.images);
      if (action === 'open') onOpenFile(projectPath(link.path).path);
      else if (action === 'show') setImage({ path: link.path, name: link.path.split('/').pop() });
      else {
        const { path: found, outside } = projectPath(link.path);
        const path = copyablePath(found);
        const where = outside ? ', outside the project' : '';
        if (await copyText(path)) showToast(`Path copied: ${path}${where}`, 'success');
        else showToast(`Not copied. The path is ${path}${where}`, 'warn');
      }
    },
  }), [project, topic, topicId, byKey, goTo, onOpenFile, onOpenTopic]);

  // The comparison is over once there is nothing to compare, and does not come back by itself.
  const checked = topic && lastChecked(topic);
  useEffect(() => {
    if (!checked) setComparing(false);
  }, [checked]);

  const crumbs = (
    <nav className="design-crumbs" aria-label="Topic">
      <button type="button" onClick={onAllTopics}><ArrowLeft size={14} aria-hidden="true" />All topics</button>
      {topic?.file && <><span aria-hidden="true">/</span><button type="button" onClick={() => onOpenFile(topic.file)}>Open file</button></>}
    </nav>
  );
  const retry = <Button className="design-outline" variant="secondary" size="sm" onClick={reload} disabled={loading}>Try again</Button>;

  if (!topic) {
    const gone = error?.code === 'TOPIC_NOT_FOUND';
    const waiting = gone ? pointsWithoutFile(error.deviations || []) : [];
    return (
      <>
        {crumbs}
        {!error && <div className="design-status" role="status">Loading {topicId}…</div>}
        {gone && (
          <div ref={goneRef} tabIndex={-1} className="design-gone"><Alert
            variant="warn"
            title={`${topicId} is not there`}
            action={error.version && <Button className="design-outline" variant="secondary" size="sm" onClick={() => setVersion(error.version)}>Show version {error.version}</Button>}
          >
            {error.version ? 'Its file was deleted or renamed. FlowBoard kept the text of its versions.' : 'There is no file for this topic in design/.'}
          </Alert></div>
        )}
        {waiting.length > 0 && <ScrollArea className="design-scroll mt-3" innerClassName="design-scroll-inner"><div className="design-side"><DeviationPanels project={project} points={waiting} /></div></ScrollArea>}
        {error && !gone && <Alert variant="error" title={`${topicId} cannot be shown`} action={retry}>{error.message}</Alert>}
      </>
    );
  }

  const headline = topic.goal && topic.goal.length <= GOAL_AS_HEADLINE && !topic.goal.includes('\n\n');
  const date = dateOf(topic.versionAt);
  const latest = topic.currentVersion ?? topic.version;
  return (
    <TopicContext.Provider value={actions}>
      {crumbs}
      <ScrollArea className="design-scroll" innerClassName="design-scroll-inner" ref={scrollRef} tabIndex={0} role="region" aria-label={topic.title}>
        <div className="design-topic">
          <KeepPlace page={scrollRef} content={[topic, error, missing, tasks]} target={onTheWay} />
          {missing && !sectionWith(missing) && (
            <Alert variant="warn" title={`“${missing}” is not in this topic`} className="mb-3">
              The link names a part this topic does not have. Its heading may have been changed or removed. This is the whole topic.
            </Alert>
          )}
          {error && <Alert variant="warn" title="This page may be out of date" action={retry} className="mb-3">{error.message}</Alert>}
          <header className="design-topic-head">
            <div>
              <h1 ref={titleRef} tabIndex={-1} className={topic.goal ? '' : 'is-goal'}>{topic.title}</h1>
              {topic.goal && <div className={`design-goal${headline ? ' is-headline' : ''}`}><TopicText text={topic.goal} /></div>}
              <p className="design-meta">
                <StateMark state={topic.state}>{stateSentence(topic)}</StateMark>
                <span>{topic.version ? `Version ${topic.version}${date && `, ${date}`}` : 'Version not known at the moment'}</span>
                <span>{topic.id}</span>
                {checked && <button type="button" className="design-link is-quiet" onClick={() => setComparing(true)}>Compare with version {checked}</button>}
              </p>
            </div>
            {topic.file && (
              <div className="design-actions">
                <DiscussTopic project={project} topicId={topicId} stamp={stamp} />
                <PlanTasks project={project} topicId={topicId} title={topic.title} stamp={stamp} quiet={approvalOf(topic)?.canApprove} onSettled={reload} />
              </div>
            )}
          </header>
          <ApprovalPanel project={project} topic={topic} />
          <div className="design-columns">
            <div className="design-sheet">
              {!topic.interpreted && <PlainText content={topic.content} />}
              {topic.interpreted && !sections.length && <p className="design-hint">Nothing but the title{topic.goal && ' and the goal'} is written yet.</p>}
              {withExplanations(sections, topic).map(section => (section.explanation
                ? <NotWritten key={`explained ${section.title}`} {...section} />
                : (
                  <TopicSection
                    key={section.id ?? ''}
                    section={section}
                    all={expanded.has(section.id)}
                    onShowAll={() => setExpanded(before => new Set(before).add(section.id))}
                  />
                )))}
            </div>
            <aside className="design-side">
              {points && <DeviationPanels project={project} points={points.deviations} />}
              <LeftAnswers project={project} isThere={isThere} />
              <TopicTasks tasks={tasks} version={latest} onOpenTask={openTask} />
              <Notices warnings={topic.warnings} />
            </aside>
          </div>
        </div>
      </ScrollArea>
      {comparing && checked && (
        <ChangesDialog
          project={project}
          topic={topic.id}
          title={topic.title}
          from={checked}
          to={latest}
          current={loading || error ? null : latest}
          about={checkedNote(topic)}
          stamp={stamp}
          onClose={() => setComparing(false)}
        />
      )}
      {image && <ImageDialog project={project} topic={topic.id} image={image} onClose={() => setImage(null)} />}
      {prototype && <PrototypeDialog project={project} topic={topic.id} prototype={prototype} onClose={() => setPrototype(null)} />}
    </TopicContext.Provider>
  );
}
