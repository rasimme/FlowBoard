import { useEffect, useMemo, useRef } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import ScrollArea from '../ScrollArea.jsx';
import { useScrollMemory } from '../../hooks/useScrollMemory.js';
import { countOf, sortTopics, stateLabel } from '../../utils/designTopics.mjs';
import KeepPlace from './KeepPlace.jsx';
import StateMark from './StateMark.jsx';

// A card shows a few lines; the rest of a long goal is on the page.
const GOAL_ON_CARD = 600;

function TopicCard({ topic, onOpen }) {
  const { id, title, goal, state, interpreted, openQuestions } = topic;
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
        {!interpreted && 'Not interpreted; open it to see why'}
        {interpreted && (questions ? countOf(questions, 'open question') : 'No open questions')}
      </div>
    </li>
  );
}

function NoTopics({ onOpenFiles }) {
  return (
    <div className="design-empty">
      <h2>No topics yet</h2>
      <p>
        A topic says what one part of this project should be in the end: why it is there, how it behaves, how it looks
        and what was decided. Agents read it with their task.
      </p>
      <p>
        To start one, ask your agent for a design topic. Or write a Markdown file yourself, name it
        {' '}<code>D-001-name.md</code>, and upload it to <code>context/</code> under Files.
      </p>
      <Button className="design-outline" variant="secondary" onClick={onOpenFiles}>Open Files</Button>
    </div>
  );
}

export default function TopicList({ project, list, returnTo, onOpenTopic, onOpenFiles }) {
  const { data, error, loading, reload } = list;
  const scrollRef = useRef(null);
  const topics = useMemo(() => sortTopics(data?.topics || []), [data]);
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
      {topics.length ? (
        <ul className={`design-cards${topics.length < 5 ? ' is-few' : ''}`} aria-label="Topics">
          {topics.map(topic => <TopicCard key={topic.id} topic={topic} onOpen={onOpenTopic} />)}
        </ul>
      ) : <NoTopics onOpenFiles={onOpenFiles} />}
    </ScrollArea>
  );
}
