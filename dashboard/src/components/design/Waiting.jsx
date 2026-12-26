import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ageOf, topicsOf, waitingIn } from '../../utils/designPoints.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { LeftAnswers, PointDialog, useSettled } from './Points.jsx';

const AT_FIRST = 5;
const MORE = 100;

function Row({ title, about, onOpen, ...rest }) {
  return (
    <li>
      <button type="button" className="design-waiting" aria-haspopup="dialog" onClick={onOpen} {...rest}>
        <span className="design-waiting-title">{title}</span>
        <span className="design-hint">{about}</span>
      </button>
    </li>
  );
}

/**
 * What waits for the user in all topics of a project (T-543-17), beside the list:
 * "Needs you" and "Assumed by agents". `data` is the answer of the design list.
 */
export default function Waiting({ project, data, onChanged, onOpenTopic, onOpenTask }) {
  const { needs, assumed } = useMemo(() => waitingIn(data), [data]);
  const [shown, setShown] = useState(AT_FIRST);
  const [chosen, setChosen] = useState(null);
  const headingRef = useRef(null);
  const close = useCallback(() => setChosen(null), []);
  const settledHere = useRef(false);
  useSettled(project, () => {
    settledHere.current = true;
    onChanged();
  });
  // The row of what was settled is gone with the next answer, and the focus with it. A
  // dialog that is open keeps the focus itself.
  useEffect(() => {
    if (chosen || !settledHere.current || document.activeElement !== document.body) return;
    settledHere.current = false;
    headingRef.current.focus({ preventScroll: true });
  }, [data, chosen]);

  const isThere = useCallback((topic, key) => {
    const found = (data?.topics || []).find(({ id }) => id === topic);
    if (found && !found.interpreted) return null;
    return [...needs, ...assumed].some(point => point.topic === topic && point.key === key);
  }, [data, needs, assumed]);

  const left = needs.length - shown;
  return (
    <>
      <section className="design-aside-part" aria-label="Needs you">
        <h2 ref={headingRef} tabIndex={-1}>Needs you</h2>
        <LeftAnswers project={project} isThere={isThere} heading="h3" />
        {!needs.length && <p className="design-hint">Nothing is waiting for you.</p>}
        {needs.length > 0 && (
          <ul className="design-waiting-list">
            {needs.slice(0, shown).map(point => (
              <Row
                key={`${point.topic} ${point.key}`}
                data-waiting={point.key}
                title={point.type === 'deviation' ? `${point.about} from the design` : point.about}
                about={[point.topicTitle || `${point.topic}, its file is gone`, point.deviation && ageOf(point.deviation.at)].filter(Boolean).join(' · ')}
                onOpen={() => setChosen(point)}
              />
            ))}
          </ul>
        )}
        {left > 0 && (
          <button type="button" className="design-link is-quiet" onClick={() => setShown(shown + MORE)}>
            {left > MORE ? `Show ${MORE} more of ${needs.length}` : `Show all ${needs.length}`}
          </button>
        )}
        {left <= 0 && needs.length > AT_FIRST && <button type="button" className="design-link is-quiet" onClick={() => setShown(AT_FIRST)}>Show fewer</button>}
      </section>
      {assumed.length > 0 && (
        <section className="design-aside-part" aria-label="Assumed by agents">
          <h2>Assumed by agents</h2>
          <ul className="design-waiting-list">
            <Row data-waiting="assumed" title={`${countOf(assumed.length, 'assumption')} to confirm`} about={topicsOf(assumed).join(', ')} onOpen={() => setChosen('assumed')} />
          </ul>
        </section>
      )}
      {chosen && (
        <PointDialog
          key={chosen === 'assumed' ? chosen : `${chosen.topic} ${chosen.key}`}
          project={project}
          chosen={chosen}
          points={chosen === 'assumed' ? assumed : needs}
          onOpenTopic={onOpenTopic}
          onOpenTask={onOpenTask}
          onClose={close}
        />
      )}
    </>
  );
}
