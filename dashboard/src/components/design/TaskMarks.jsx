import { countSentence, MARKED_ONE_BY_ONE } from '../../utils/designTasks.mjs';

const KINDS = ['done', 'review', 'active', 'open'];

export const Mark = ({ progress }) => <i className={`design-mark is-${progress}`} aria-hidden="true" />;

/** What the marks mean, beside a list of topics that has some. */
export function MarkLegend() {
  return (
    <ul className="design-legend" aria-label="Marks of tasks">
      <li><Mark progress="done" /> done</li>
      <li><Mark progress="review" /> in review</li>
      <li><Mark progress="active" /> in progress</li>
      <li><Mark progress="open" /> open</li>
    </ul>
  );
}

/** How many tasks of a topic are done, in review, in progress and open: a mark for each, or a bar for many. */
export default function TaskMarks({ counts }) {
  const { text, spoken } = countSentence(counts);
  return (
    <span className="design-marks">
      {counts.total <= MARKED_ONE_BY_ONE
        ? <span className="design-marks-row" aria-hidden="true">{KINDS.flatMap(kind => Array.from({ length: counts[kind] }, (_, i) => <Mark key={`${kind}${i}`} progress={kind} />))}</span>
        : <span className="design-marks-bar" aria-hidden="true">{KINDS.map(kind => counts[kind] > 0 && <i key={kind} className={`is-${kind}`} style={{ flexGrow: counts[kind] }} />)}</span>}
      <span>{text}{spoken && <span className="sr-only">{spoken}</span>}</span>
    </span>
  );
}
