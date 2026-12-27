import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';

const ROW = 'flex w-full min-h-[40px] items-center gap-2 px-2 py-1.5 text-left text-sm';

/** What is said of a task that is waited for, instead of a status it does not have here. */
function stateOf({ project, task }, labels) {
  if (project) return `In project ${project}`;
  if (!task) return 'Not found in this project';
  return task.trashedAt ? 'In the trash' : labels[task.status] || task.status;
}

/**
 * The tasks a waiting one waits for (T-543-29): one line, and on request each with its name
 * and status, to be opened. `waits` is from utils/waitsFor.mjs, `text` as somebody wrote it.
 */
export default function WaitsFor({ waits: { label, rows }, text, labels, onOpenTask }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    // The header does not scroll, so what is unfolded does: a long text as well as a long list. The room above
    // is for the focus ring.
    <div data-waits-for="true" className={open ? '-mx-2 px-2 pt-1 max-h-[min(320px,40dvh)] overflow-y-auto' : 'last:-mb-3'}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title={open ? undefined : text}
        onClick={() => setOpen(!open)}
        className="flex max-w-full min-h-[40px] items-center gap-1.5 p-0 text-left text-[11px] text-muted hover:text-text bg-transparent border-0 appearance-none cursor-pointer rounded outline-none focus-visible:shadow-focus-accent transition-colors duration-fast"
      >
        <span className={open ? 'min-w-0 break-words' : 'min-w-0 truncate'}>{label}</span>
        <ChevronDown size={12} aria-hidden="true" className={`shrink-0 transition-transform duration-fast ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul id={listId} aria-label="Waits for" className="m-0 -mx-2 p-0 list-none">
          {rows.map((row) => {
            const { id, project, task } = row;
            const content = (
              <>
                <span className={`inline-block w-2 h-2 shrink-0 rounded-full ${task && !task.trashedAt ? `status-dot-${task.status}` : 'border border-solid border-muted'}`} aria-hidden="true" />
                <span className="font-mono text-[11px] text-muted shrink-0">{id}</span>
                <span className="flex-1 min-w-0 break-words text-text">{task?.title}</span>
                <span className="shrink-0 text-xs text-muted">{stateOf(row, labels)}</span>
              </>
            );
            return (
              <li key={`${project || ''}/${id}`} data-waits-for-task={id}>
                {task
                  ? <button type="button" onClick={() => onOpenTask(id)} className={`${ROW} bg-transparent border-0 appearance-none rounded-md cursor-pointer hover:bg-bg-hover outline-none focus-visible:shadow-focus-accent`}>{content}</button>
                  : <div className={ROW}>{content}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
