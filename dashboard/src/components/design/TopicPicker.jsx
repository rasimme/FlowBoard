import { useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Input from '../Input.jsx';
import Modal from '../Modal.jsx';
import ScrollArea from '../ScrollArea.jsx';
import { useDesignData } from '../../hooks/useDesignData.js';
import { inheritorsOf, isOnlyCheck } from '../../utils/designTasks.mjs';
import { countOf, stateLabel } from '../../utils/designTopics.mjs';
import StateMark from './StateMark.jsx';

// With fewer topics nobody needs to search.
const SEARCH_FROM = 9;

/**
 * Choose the topic of a task, or take it away: `onChoose(topic)`, with null to
 * remove it (T-543-13). `saving` is the topic on its way to the server, `refused`
 * what the server said if it did not do it; the dialog stays open then. `tasks` are
 * all of the project: some can lose something with it.
 */
export default function TopicPicker({ project, task, tasks, parentDesign, stamp, saving, refused, onChoose, onClose }) {
  const { data, error, loading, reload } = useDesignData(`/api/projects/${project}/design`, { stamp });
  const [search, setSearch] = useState('');
  const { design, designCheck } = task;
  const own = design && !design.inheritedFrom;
  const inheritors = own ? inheritorsOf(tasks, task.id) : [];
  const topics = data?.topics || [];
  const words = search.trim().toLowerCase();
  const found = words ? topics.filter(({ id, title, goal }) => `${id} ${title} ${goal}`.toLowerCase().includes(words)) : topics;

  return (
    <Modal
      open
      size="lg"
      title={`Topic of ${task.id}`}
      onClose={onClose}
      actions={(
        <>
          {own && (
            <Button className="design-outline mr-auto" variant="secondary" onClick={() => onChoose(null)} disabled={Boolean(saving)}>
              {saving === 'none' ? 'Saving…' : parentDesign ? `Use the topic of ${task.parentId}` : 'Remove topic'}
            </Button>
          )}
          <Button className="design-outline" variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      )}
    >
      <ScrollArea innerClassName="design-picker">
        {refused && <Alert variant="warn" title="The topic was not changed">{refused}</Alert>}
        {design?.inheritedFrom && <p className="design-hint">Now it is {design.topic}, from the parent task {design.inheritedFrom}. A topic you choose here counts for this task instead.</p>}
        {own && design.pinned && <p className="design-hint" data-loses="version">This task is held at version {design.version} of {design.topic}. That ends with another topic or none, also if you choose {design.topic} again later.</p>}
        {design?.element && <p className="design-hint" data-loses="element">The task is about the part “{design.element}”. That is lost with it.</p>}
        {own && designCheck?.agent && <p className="design-hint">What was reported on {design.topic} is removed with it.</p>}
        {own && isOnlyCheck(task, tasks) && <p className="design-hint" data-loses="check">This task has the only check of the whole topic: without it {design.topic} does not count as checked any more.</p>}
        {inheritors.length > 0 && <p className="design-hint" data-loses="subtasks">Subtasks that have the topic from this task get another one too, or lose it: {inheritors.length > 3 ? countOf(inheritors.length, 'subtask') : inheritors.map(({ id }) => id).join(', ')}.</p>}
        {design && task.agent && task.status === 'in-progress' && <p className="design-hint">{task.agent} is working on this task and is not told about another topic.</p>}
        {topics.length >= SEARCH_FROM && (
          <Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a topic" aria-label="Find a topic" />
        )}
        {!data && !error && <p className="design-status" role="status">Loading topics…</p>}
        {error && (
          <Alert
            variant={data ? 'warn' : 'error'}
            title={data ? 'This list may be out of date' : 'The topics cannot be shown'}
            action={<Button className="design-outline" variant="secondary" size="sm" onClick={reload} disabled={loading}>Try again</Button>}
          >
            {error.message}
          </Alert>
        )}
        {data && !topics.length && <p>This project has no topics.</p>}
        {topics.length > 0 && !found.length && <p role="status">No topic has these words.</p>}
        {found.length > 0 && (
          <ul className="design-choices" aria-label="Topics">
            {found.map(({ id, title, goal, state }) => {
              const current = own && design.topic === id;
              return (
                <li key={id}>
                  <button type="button" data-choice={id} aria-current={current || undefined} disabled={Boolean(saving) || current} onClick={() => onChoose(id)}>
                    <span className="design-choice-head">
                      <strong>{title}</strong>
                      <code>{id}</code>
                      {saving === id ? <span role="status">Saving…</span> : current ? <span>Chosen now</span> : <StateMark state={state}>{stateLabel(state)}</StateMark>}
                    </span>
                    {goal && <span className="design-choice-goal">{goal.slice(0, 300)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </ScrollArea>
    </Modal>
  );
}
