import { useDashboard } from '../../context/DashboardContext.jsx';
import { countOf } from '../../utils/designTopics.mjs';

/** Says that the board shows only open tasks without a design topic (T-543-13), and leads back. */
export default function WithoutTopicBar({ count }) {
  const { openDesign, switchTab } = useDashboard();
  return (
    <div className="flex flex-wrap items-center gap-3 mr-auto text-xs text-text" data-task-filter="no-topic">
      <button type="button" className="file-back-btn" onClick={() => openDesign()}>← Back to Design</button>
      <span role="status">{countOf(count, 'open task')} without a topic</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => switchTab('tasks')}>Show all tasks</button>
    </div>
  );
}
