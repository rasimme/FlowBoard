import { useEffect, useMemo, useRef } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import ScrollArea from '../ScrollArea.jsx';
import { useAppState } from '../../context/AppStateContext.jsx';
import { useScrollMemory } from '../../hooks/useScrollMemory.js';
import { countsByTopic, openWithoutTopic } from '../../utils/designTasks.mjs';
import { countOf, sortTopics, stateLabel } from '../../utils/designTopics.mjs';
import KeepPlace from './KeepPlace.jsx';
import StateMark from './StateMark.jsx';
import TaskMarks from './TaskMarks.jsx';
import Waiting from './Waiting.jsx';

// A card shows a few lines; the rest of a long goal is on the page.
const GOAL_ON_CARD = 600;

function TopicCard({ topic, counts, onOpen }) {
  const { id, title, goal, state, interpreted, openQuestions, deviations = [] } = topic;
  const questions = openQuestions.length;
  return (
    <li className={`design-card is-${state}`} data-topic={id}>
      <div className="design-card-head">
        {/* The button covers the card, see .design-card-open::after. */}
        <button type="button" className={`design-card-open${goal ? '' : ' is-goal'}`} onClick={() => onOpen(id)}>{title}</button>
        <StateMark state={state}>{stateLabel(state)}</StateMark>
      </div>
      {goal && (
        <div className="design-card-goal">
          <MarkdownPreview content={goal.slice(0, GOAL_ON_CARD)} links={false} showHtml />
        </div>
      )}
      <div className="design-card-foot">
        {counts?.total > 0 ? <TaskMarks counts={counts} /> : <span>{counts ? 'Only archived tasks' : 'No tasks yet'}</span>}
        {deviations.length > 0 && <span>{countOf(deviations.length, 'deviation')}</span>}
        <span>
          {!interpreted && 'Not interpreted; open it to see why'}
          {interpreted && (questions ? countOf(questions, 'open question') : 'No open questions')}
        </span>
      </div>
    </li>
  );
}

function NoTopics({ onNewTopic, onOpenFiles }) {
  return (
    <div className="design-empty">
      <h2>No topics yet</h2>
      <p>
        A topic says what one part of this project should be in the end: why it is there, how it behaves, how it looks
        and what was decided. Agents read it with their task.
      </p>
      <p>
        To start one, a title is enough, best with a goal. You can also ask your agent, or write a Markdown file yourself,
        name it <code>D-001-name.md</code>, and upload it to <code>context/</code> under Files.
      </p>
      <div className="design-actions">
        <Button className="design-outline" variant="secondary" onClick={onNewTopic}>New topic</Button>
        <Button className="design-outline" variant="secondary" onClick={onOpenFiles}>Open Files</Button>
      </div>
    </div>
  );
}

/** Tasks without a topic are normal: a number to look at, nothing to do. */
function WithoutTopic({ count, onOpen }) {
  return (
    <section className="design-aside-part" aria-label="Without a topic">
      <h2>Without a topic</h2>
      {count > 0
        ? <button type="button" className="design-link is-quiet" onClick={onOpen}>{countOf(count, 'open task')}</button>
        : <p>No open tasks</p>}
      <p className="design-hint">Fine for small fixes. Nothing to do here.</p>
    </section>
  );
}

export default function TopicList({ project, list, returnTo, onOpenTopic, onNewTopic, onOpenFiles, onOpenTask, onOpenWithoutTopic }) {
  const { data, error, loading, reload } = list;
  const scrollRef = useRef(null);
  const topics = useMemo(() => sortTopics(data?.topics || []), [data]);
  const { tasks } = useAppState().state;
  const counts = useMemo(() => countsByTopic(tasks || []), [tasks]);
  const without = useMemo(() => openWithoutTopic(tasks || []).length, [tasks]);
  useScrollMemory(scrollRef, `${project}/`, topics.length > 0);

  // Back from a topic, the keyboard goes on at its card.
  useEffect(() => {
    const id = returnTo.current;
    if (!id || !topics.length) return;
    returnTo.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const card = [...scrollRef.current.querySelectorAll('[data-topic]')].find(node => node.dataset.topic === id);
    card?.querySelector('button').focus({ preventScroll: true });
  }, [topics, returnTo]);

  const retry = <Button className="design-outline" variant="secondary" size="sm" onClick={reload} disabled={loading}>Try again</Button>;
  if (!data) {
    return error
      ? <Alert variant="error" title="The topics cannot be shown" action={retry}>{error.message}</Alert>
      : <div className="design-status" role="status">Loading topics…</div>;
  }
  return (
    <ScrollArea className="design-scroll" innerClassName="design-scroll-inner" ref={scrollRef}>
      <KeepPlace page={scrollRef} content={[topics, error]} />
      {error && <Alert variant="warn" title="This list may be out of date" action={retry} className="mb-3">{error.message}</Alert>}
      {topics.length || data.deviations?.length ? (
        <div className="design-overview">
          {topics.length ? (
            <ul className={`design-cards${topics.length < 5 ? ' is-few' : ''}`} aria-label="Topics">
              {topics.map(topic => <TopicCard key={topic.id} topic={topic} counts={counts.get(topic.id)} onOpen={onOpenTopic} />)}
            </ul>
          ) : <NoTopics onNewTopic={onNewTopic} onOpenFiles={onOpenFiles} />}
          <aside className="design-aside">
            {/* The key: what is open here belongs to this project and to no other. */}
            <Waiting key={project} project={project} data={data} onChanged={reload} onOpenTopic={onOpenTopic} onOpenTask={onOpenTask} />
            <WithoutTopic count={without} onOpen={onOpenWithoutTopic} />
          </aside>
        </div>
      ) : <NoTopics onNewTopic={onNewTopic} onOpenFiles={onOpenFiles} />}
    </ScrollArea>
  );
}
