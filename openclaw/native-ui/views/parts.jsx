/** The pieces of the view beside a chat (T-577-2). Measures and weight are those of D-005. */
import { useEffect, useState } from 'react';
import { useNear } from '../../../dashboard/src/components/design/TopicImage.jsx';
import { useDesignImage } from '../../../dashboard/src/hooks/useDesignImage.js';
import { useImageSize } from '../../../dashboard/src/hooks/useImageSize.js';
import { progressSaid, topicSaid } from '../conversation.js';

/** What `conversation` says, kept up to date while it can be seen. `what` as in its `watch`. */
export function useConversation(conversation, what, presented) {
  const [state, setState] = useState(conversation.get);
  useEffect(() => {
    if (!presented) return undefined;
    setState(conversation.get());
    return conversation.watch(() => setState(conversation.get()), what);
  }, [conversation, what, presented]);
  return state;
}

/** The time, for what says how long ago something was. Without any request. */
export function useNow(presented) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!presented) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [presented]);
  return now;
}

/** The first line: the project, and what the view is about, which opens it in FlowBoard. */
export function Crumbs({ project, id = null, name, onProject, onOpen }) {
  return (
    <div className="fbc-crumbs">
      <button type="button" className="fbc-mono fbc-link" title="Open the project in FlowBoard" onClick={onProject}>{project}</button>
      {id && <button type="button" className="fbc-mono fbc-link" title={`Open ${name} in FlowBoard`} aria-label={`${id}: open ${name} in FlowBoard`} onClick={onOpen}>{id}</button>}
    </div>
  );
}

/** How it stands, in the color of that: `waits`, `works`, `done` or `quiet`. */
export const Status = ({ tone, children, pager = null }) => (
  <div className={`fbc-status is-${tone}`}><i className="fbc-dot" aria-hidden="true" /><span>{children}</span>{pager}</div>
);

export function Progress({ family, built = false }) {
  const { said: [before, after], percent, all } = progressSaid(family, { built });
  return (
    <div className="fbc-progress">
      <div className={`fbc-bar${all ? ' is-done' : ''}`} aria-hidden="true"><i style={{ width: `${percent}%` }} /></div>
      <p className="fbc-quiet">{before}<strong>{family.title}</strong>{after}</p>
    </div>
  );
}

/** An image of a topic, from its top. Its place is there before it is, so that nothing moves. */
export function Picture({ project, image, onShow }) {
  const [ref, near] = useNear();
  const shown = useDesignImage(project, { topic: image.topic, path: image.path, size: image.size, replaced: image.replaced }, near);
  const size = useImageSize(shown.src);
  if (shown.problem) return <p className="fbc-quiet" role="status">The image cannot be shown: {shown.problem}</p>;
  return (
    <div className={`fbc-picture${size && size.height > size.width * 1.2 ? ' is-high' : ''}`} ref={ref}>
      {shown.src
        ? <button type="button" aria-label={`Show ${image.title || 'the image'} large`} onClick={onShow}><img src={shown.src} alt={image.title || ''} onError={shown.onDamaged} /></button>
        : <span role="status">Loading image…</span>}
    </div>
  );
}

/** The topic, small, below what is going on. */
export function TopicRow({ project, topic, onOpen }) {
  const [ref, near] = useNear();
  const [image] = topic.images || [];
  const shown = useDesignImage(project, { topic: topic.id, path: image?.path, size: image?.size, replaced: image?.replaced }, near && Boolean(image));
  return (
    <button type="button" className="fbc-topic" ref={ref} title={`Open ${topic.id} in FlowBoard`} onClick={onOpen}>
      {image && !shown.problem && <span className="fbc-thumb">{shown.src && <img src={shown.src} alt="" onError={shown.onDamaged} />}</span>}
      <span><strong>{topic.title}</strong><span className="fbc-quiet">{topicSaid(topic)}</span></span>
    </button>
  );
}

/** Tasks by number and title, each opens in FlowBoard. */
export function TaskList({ label, tasks, more = 0, onOpen }) {
  if (!tasks.length) return null;
  return (
    <div className="fbc-section">
      <h4>{label}</h4>
      <ul>
        {tasks.map(({ id, title }) => (
          <li key={id}><button type="button" className="fbc-task" title={`Open ${id} in FlowBoard`} onClick={() => onOpen(id)}><span className="fbc-mono">{id}</span><span>{title}</span></button></li>
        ))}
      </ul>
      {more > 0 && <p className="fbc-quiet">and {more} more</p>}
    </div>
  );
}

export const Button = ({ main = false, ...props }) => <button type="button" className={`fbc-button${main ? ' is-main' : ''}`} {...props} />;

const sentence = words => (typeof words === 'string' && words ? `${words[0].toUpperCase()}${words.slice(1)}` : words);

/** An answer with what follows from it, as one button. `data-part` lets useScrolls tell what of it was seen. */
export const Choice = ({ part, name, best = false, children, ...props }) => (
  <button type="button" className={`fbc-choice${best ? ' is-best' : ''}`} data-part={part} {...props}>
    <strong>{name}</strong>
    {(children || best) && <span className="fbc-quiet">{sentence(children)}{best && <>{children && ' '}<em>Recommended</em></>}</span>}
  </button>
);
