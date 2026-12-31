import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { isBehind, progressOf, TASK_STATUS } from '../../utils/designTasks.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { normalizeTaskWorkState } from '../../utils/workState.js';
import BlockedChip from '../BlockedChip.jsx';
import { Mark } from './TaskMarks.jsx';

const SHOWN_AT_FIRST = 8;

/**
 * The tasks of a topic beside its text (T-543-13). `tasks` are those of the
 * board, so title, status and version are what the tasks say, never the file.
 * `version` is the current one of the topic, null while that is not known.
 */
export default function TopicTasks({ tasks, version, onOpenTask }) {
  const [all, setAll] = useState(false);
  const counted = tasks.filter(task => progressOf(task) !== 'archived');
  const done = counted.filter(task => progressOf(task) === 'done').length;
  const earlier = tasks.filter(task => isBehind(task, version)).length;
  const shown = all ? tasks : tasks.slice(0, SHOWN_AT_FIRST);
  return (
    <section className="design-panel is-tasks" aria-label="Tasks">
      <h2>Tasks</h2>
      <p className="design-hint">
        {counted.length > 0 && `${done} of ${counted.length} done.`}
        {!counted.length && (tasks.length ? 'Only archived tasks.' : 'No task refers to this topic yet.')}
        {earlier > 0 && ` ${countOf(earlier, 'unfinished task refers', 'unfinished tasks refer')} to an earlier version.`}
      </p>
      {tasks.length > 0 && (
        <ul className="design-tasks">
          {shown.map(task => (
            <li key={task.id} data-topic-task={task.id}>
              <button type="button" onClick={() => onOpenTask(task.id)}>
                <Mark progress={progressOf(task)} />
                <span className="design-task-title">{task.title}</span>
                <code>{task.id}</code>
                <ChevronRight size={14} aria-hidden="true" />
                <span className="design-task-status">
                  {TASK_STATUS[task.status] || task.status}
                  {normalizeTaskWorkState(task).workState === 'blocked' && <> <BlockedChip /></>}
                  {isBehind(task, version) && <span className="is-warn"> · version {task.design.version}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {tasks.length > SHOWN_AT_FIRST && (
        <button type="button" className="design-link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${tasks.length}`}
        </button>
      )}
    </section>
  );
}
