import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '../components/Button.jsx';
import { useAppState } from '../context/AppStateContext.jsx';
import { useDashboard } from '../context/DashboardContext.jsx';
import { useNavigation } from '../context/NavigationContext.jsx';
import { someUnread, useDesignData, useDesignStamp } from '../hooks/useDesignData.js';
import '../../styles/design.css';

const CanvasView = lazy(() => import('./CanvasView.jsx'));
const TopicList = lazy(() => import('../components/design/TopicList.jsx'));
const NewTopicDialog = lazy(() => import('../components/design/NewTopicDialog.jsx'));
const TopicPage = lazy(() => import('../components/design/TopicPage.jsx'));

const openTask = id => window.openTaskDetail?.(id, { focus: true });

const waiting = <div className="design-status">Loading…</div>;

/**
 * The design area (T-543-10): the topics of a project and its ideas. Its tab
 * keeps the id `ideas`. Without topics it opens the ideas, as before.
 *
 * What is shown is in `state.design` once somebody chose it. Until then it
 * follows from whether there are topics, and stays while the area is open, so
 * that nothing changes under the reader's hands.
 */
export default function DesignView() {
  const { state } = useAppState();
  const { openDesign, openSpec, openTasksWithoutTopic, showTopic, switchTab, watchDesign } = useDashboard();
  const { intent, clearPendingNewNote } = useNavigation();
  const project = state?.viewedProject || null;
  const chosen = project && state.design?.project === project ? state.design : null;
  const topicId = chosen?.view === 'topics' ? chosen.topic : null;

  // Behind a topic the list is not read again; it is when it comes back.
  const now = useDesignStamp(project);
  const listed = useRef(now);
  if (!topicId) listed.current = now;
  const list = useDesignData(project ? `/api/projects/${project}/design` : null, { unfinished: someUnread, stamp: listed.current });
  const topics = list.data?.topics;

  const [first, setFirst] = useState({ project: null, view: null });
  // An empty list from before may be out of date, a topic it has is there.
  // Deviations wait also if their topics have no file any more (T-543-17).
  // And topics in a folder FlowBoard cannot use: the list says what to do (T-543-21).
  const some = topics?.length || list.data?.deviations?.length || list.data?.problem?.topics;
  const known = some || !list.loading;
  const firstView = first.project === project ? first.view : (known ? (some ? 'topics' : 'ideas') : null);
  useEffect(() => {
    if (project && firstView && first.project !== project) setFirst({ project, view: firstView });
  }, [project, firstView, first.project]);
  const view = project ? chosen?.view || firstView : 'ideas';
  useEffect(() => (view === 'topics' ? watchDesign() : undefined), [view, watchDesign]);

  // A new note or a note that was searched for is shown by the canvas.
  const { pendingNewNote, scrollToNote } = intent;
  useLayoutEffect(() => {
    // Whoever goes to another project meanwhile gets no note there, and none later in the
    // first one (T-543-33). Here, because a project with topics does not show the canvas.
    if (pendingNewNote && project && pendingNewNote !== project) clearPendingNewNote();
    if ((pendingNewNote && pendingNewNote === project) || scrollToNote) openDesign({ view: 'ideas' });
  }, [pendingNewNote, scrollToNote, project, openDesign]); // eslint-disable-line react-hooks/exhaustive-deps

  const canvas = useDesignData(project && view === 'topics' && !topicId ? `/api/projects/${project}/canvas` : null);
  const ideas = canvas.data?.notes?.length;

  // The card to go back to, so that the keyboard goes on where it was.
  const lastTopic = useRef(null);
  useEffect(() => { if (topicId) lastTopic.current = topicId; }, [topicId]);

  const openTopic = useCallback((topic, element = null) => { showTopic(project, topic, element); }, [project, showTopic]);
  const elementShown = useCallback(element => openDesign({ topic: topicId, element }), [topicId, openDesign]);
  const elementMissing = useCallback(() => openDesign({ topic: topicId, corrected: true }), [topicId, openDesign]);
  // The project a new topic is for (T-543-14). Once something else is on screen the
  // dialog is gone, and does not come back by itself.
  const [newIn, setNewIn] = useState(null);
  const listShown = view === 'topics' && !topicId;
  useEffect(() => {
    if (newIn && (newIn !== project || !listShown)) setNewIn(null);
  }, [newIn, project, listShown]);
  const onNewTopic = () => setNewIn(project);
  const created = (id) => {
    list.reload(); // the next look for changes can take a while
    if (id) openDesign({ topic: id });
  };
  const openFile = useCallback(file => openSpec(file, null, { backTab: 'ideas' }), [openSpec]);

  if (view === 'topics' && topicId) {
    return (
      <div className="design-view" data-design-view="topic">
        <Suspense fallback={waiting}>
          <TopicPage
            key={`${project}/${topicId}`}
            project={project}
            topicId={topicId}
            element={chosen.jump ? chosen.element : null}
            stamp={now}
            kept={Boolean(chosen.kept)}
            opened={chosen}
            onAllTopics={() => openDesign({})}
            onOpenTopic={openTopic}
            onElementShown={elementShown}
            onElementMissing={elementMissing}
            onOpenFile={openFile}
          />
        </Suspense>
      </div>
    );
  }

  const tab = (id, label) => (
    <button
      type="button"
      className={`design-switch-option${view === id ? ' is-active' : ''}`}
      aria-pressed={view === id}
      onClick={() => openDesign({ view: id })}
    >
      {label}
    </button>
  );
  return (
    <div className="design-view" data-design-view={view || 'loading'}>
      {project && (
        <div className="design-bar">
          <div className="design-switch" role="group" aria-label="Design">
            {tab('topics', 'Topics')}
            {tab('ideas', view === 'topics' && ideas ? <>Ideas <span className="design-switch-count">{ideas}</span></> : 'Ideas')}
          </div>
          {view === 'topics' && topics?.length > 0 && (
            <Button className="design-outline design-bar-action" variant="secondary" onClick={onNewTopic}>New topic</Button>
          )}
        </div>
      )}
      <div className="design-body">
        <Suspense fallback={waiting}>
          {view === 'ideas' && <CanvasView />}
          {view === 'topics' && (
            <TopicList project={project} list={list} returnTo={lastTopic} onOpenTopic={openTopic} onNewTopic={onNewTopic} onOpenFiles={() => switchTab('files')} onOpenTask={openTask} onOpenWithoutTopic={openTasksWithoutTopic} />
          )}
          {!view && waiting}
        </Suspense>
      </div>
      {listShown && newIn && newIn === project && (
        <Suspense fallback={null}>
          <NewTopicDialog key={project} project={project} known={(topics || []).map(({ id }) => id)} onCreated={created} onClose={() => setNewIn(null)} />
        </Suspense>
      )}
    </div>
  );
}
