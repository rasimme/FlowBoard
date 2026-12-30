import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ChevronRight } from 'lucide-react';
import { useNow } from '../../hooks/useNow.js';
import { ageOf, waitingIn, waitingSentence } from '../../utils/designPoints.mjs';
import { countOf } from '../../utils/designTopics.mjs';
import { approvalsIn, OFF_KEY } from '../../utils/topicApproval.mjs';
import { LeftAnswers, OfTopic, PointDialog, useLeftAnswers, useReread, useSettled } from './Points.jsx';

const AT_FIRST = 5;
const MORE = 100;

/**
 * What waits in all topics of a project, for `Waiting` and `WaitingHint`. `data` is the
 * answer of the design list. `sentence` is empty if nothing waits, `nothing` says so then. A
 * topic that could not be read may have something, so `unread` names it in every case.
 */
export function useWaiting(project, data) {
  const { needs, assumed } = useMemo(() => waitingIn(data || {}), [data]);
  const now = useNow();
  const approvals = useMemo(() => approvalsIn(data || {}, now), [data, now]);
  const isThere = useCallback((topic, key) => {
    const found = (data?.topics || []).find(({ id }) => id === topic);
    if (!data || (found && !found.interpreted)) return null;
    if (found && key === OFF_KEY) return true;
    return [...needs, ...assumed].some(point => point.topic === topic && point.key === key);
  }, [data, needs, assumed]);
  const left = useLeftAnswers(project, isThere).length;
  const unreadCount = (data?.topics || []).filter(({ interpreted }) => !interpreted).length;
  const unread = unreadCount ? ` ${countOf(unreadCount, 'topic')} could not be read.` : '';
  const nothing = unread ? `Nothing known is waiting.${unread}` : 'Nothing is waiting for you.';
  return { needs, approvals, assumed, isThere, left, sentence: waitingSentence({ needs, approvals, assumed, left }), nothing, unread };
}

/** On a narrow window the topics come first: this says above them what waits, and leads there. */
export function WaitingHint({ waiting: { sentence, nothing, unread }, onGo }) {
  if (!sentence) return <p className="design-waits">{nothing}</p>;
  return (
    <button type="button" className="design-waits" onClick={onGo}>
      <span><strong>Waiting for you:</strong> {sentence}{unread && `.${unread}`}</span>
      <ArrowDown size={16} aria-hidden="true" />
    </button>
  );
}

function Row({ title, points, age, onOpen, ...rest }) {
  return (
    <li>
      <button type="button" className="design-waiting" aria-haspopup="dialog" onClick={onOpen} {...rest}>
        <span className="design-waiting-title">{title}</span>
        <OfTopic points={points}>{age && ` · ${age}`}</OfTopic>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    </li>
  );
}

/**
 * What waits for the user in all topics of a project (T-543-17), beside the list or, on a
 * narrow window, below it: "Needs you" and "Assumed by agents". `waiting` is from useWaiting.
 */
export default function Waiting({ project, waiting, onChanged, onOpenTopic, onOpenTask }) {
  const { needs, approvals, assumed, isThere, sentence, nothing, unread } = waiting;
  const [shown, setShown] = useState(AT_FIRST);
  const [chosen, setChosen] = useState(null);
  const headingRef = useRef(null);
  const close = useCallback(() => setChosen(null), []);
  const settledHere = useRef(false);
  useSettled(project, () => {
    settledHere.current = true;
    onChanged();
  });
  useReread(project, onChanged);
  // Is somebody here with the keyboard, before this change is on screen?
  const isHere = Boolean(document.activeElement?.closest('.design-aside-part'));
  // The row of what was settled, here or elsewhere, is gone with the next answer, and the
  // focus with it. A dialog that is open keeps the focus itself.
  useEffect(() => {
    if (chosen || !(settledHere.current || isHere) || document.activeElement !== document.body) return;
    settledHere.current = false;
    headingRef.current.focus({ preventScroll: true });
  }, [needs, approvals, assumed, sentence, chosen]);

  const left = needs.length - shown;
  return (
    <>
      {/* On a narrow window the hint says already that nothing waits. It stays while somebody is here. */}
      <section className={`design-aside-part${sentence || isHere || settledHere.current ? '' : ' is-said-above'}`} aria-label="Needs you">
        <h2 ref={headingRef} tabIndex={-1}>Needs you</h2>
        {needs.length > 0 && <p className="design-hint">Agents need your decision on these. Select one to see what an answer does.{unread}</p>}
        <LeftAnswers project={project} isThere={isThere} heading="h3" />
        {approvals.length > 0 && (
          <ul className="design-waiting-list is-approvals">
            {approvals.map(({ topic, topicTitle, about }) => (
              <Row key={topic} data-waiting="approval" aria-haspopup={undefined} title={about} points={[{ topic, topicTitle }]} onOpen={() => onOpenTopic(topic)} />
            ))}
          </ul>
        )}
        {!needs.length && !approvals.length && <p className="design-hint">{sentence ? `No deviations and no questions${unread ? ` known.${unread}` : '.'}` : nothing}</p>}
        {needs.length > 0 && (
          <ul className="design-waiting-list">
            {needs.slice(0, shown).map(point => (
              <Row
                key={`${point.topic} ${point.key}`}
                data-waiting={point.key}
                title={point.type === 'deviation' ? `${point.about} from the design` : point.about}
                points={[point]}
                age={point.deviation && ageOf(point.deviation.at)}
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
          <h2 tabIndex={-1}>Assumed by agents</h2>
          <p className="design-hint">Agents use these until you confirm or change them.</p>
          <ul className="design-waiting-list">
            <Row data-waiting="assumed" title={`${countOf(assumed.length, 'assumption')} to confirm`} points={assumed} onOpen={() => setChosen('assumed')} />
          </ul>
        </section>
      )}
      {chosen && (
        <PointDialog
          key={chosen === 'assumed' ? chosen : `${chosen.topic} ${chosen.key}`}
          project={project}
          chosen={chosen}
          points={chosen === 'assumed' ? assumed : needs}
          isThere={isThere}
          onOpenTopic={onOpenTopic}
          onOpenTask={onOpenTask}
          onClose={close}
        />
      )}
    </>
  );
}
