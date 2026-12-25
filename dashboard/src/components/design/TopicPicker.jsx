import { useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Input from '../Input.jsx';
import Modal from '../Modal.jsx';
import { useDesignData } from '../../hooks/useDesignData.js';
import { stateLabel } from '../../utils/designTopics.mjs';
import StateMark from './StateMark.jsx';

// With fewer topics nobody needs to search.
const SEARCH_FROM = 9;

/**
 * Choose the topic of a task, or take it away (T-543-13). `onChoose(topic)`, with
 * null to remove it, resolves to `{ ok, message }`; the dialog stays open with the
 * message if the server did not do it.
 */
export default function TopicPicker({ project, task, parentDesign, stamp, onChoose, onClose }) {
  const { data, error, loading, reload } = useDesignData(`/api/projects/${project}/design`, { stamp });
  const [saving, setSaving] = useState(null); // the topic that is being saved, 'none' for removing
  const [refused, setRefused] = useState(null);
  const [search, setSearch] = useState('');
  const { design, designCheck } = task;
  const own = design && !design.inheritedFrom;
  const topics = data?.topics || [];
  const words = search.trim().toLowerCase();
  const found = words ? topics.filter(({ id, title, goal }) => `${id} ${title} ${goal}`.toLowerCase().includes(words)) : topics;

  async function choose(topic) {
    if (saving) return;
    setSaving(topic || 'none');
    setRefused(null);
    const { ok, message } = await onChoose(topic);
    setSaving(null);
    if (!ok) setRefused(message);
  }

  return (
    <Modal
      open
      size="lg"
      title={`Topic of ${task.id}`}
      onClose={onClose}
      actions={(
        <>
          {own && (
            <Button className="design-outline mr-auto" variant="secondary" onClick={() => choose(null)} disabled={Boolean(saving)}>
              {saving === 'none' ? 'Saving…' : parentDesign ? `Use the topic of ${task.parentId}` : 'Remove topic'}
            </Button>
          )}
          <Button className="design-outline" variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      )}
    >
      <div className="design-picker">
        {refused && <Alert variant="warn" title="The topic was not changed">{refused}</Alert>}
        {design?.inheritedFrom && <p className="design-hint">Now it is {design.topic}, from the parent task {design.inheritedFrom}. A topic you choose here counts for this task instead.</p>}
        {own && designCheck?.agent && <p className="design-hint">What was reported on {design.topic} is removed with it.</p>}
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
                  <button type="button" data-choice={id} aria-current={current || undefined} disabled={Boolean(saving) || current} onClick={() => choose(id)}>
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
      </div>
    </Modal>
  );
}
