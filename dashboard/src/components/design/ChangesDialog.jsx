import { useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Modal from '../Modal.jsx';
import ScrollArea from '../ScrollArea.jsx';
import { REPLACED } from '../DesignImagePreview.jsx';
import { useDesignData } from '../../hooks/useDesignData.js';
import { useDesignImage } from '../../hooks/useDesignImage.js';
import { countOf } from '../../utils/designTopics.mjs';
import TextChange from './TextChange.jsx';
import { useNear } from './TopicImage.jsx';
import '../../../styles/design.css';

const AT_FIRST = 30;
const WORDS = { changed: 'Changed', added: 'Added', removed: 'Removed' };
const NAMES = { title: 'Title', goal: 'Goal', outside: 'Text before the first section', topic: 'The whole topic' };

/**
 * One image of a change. FlowBoard has only the file as it is now: one that was
 * replaced is not the image an old version showed, so it is not shown as that.
 */
function ChangedImage({ project, topic, image, version, old, title }) {
  const [ref, near] = useNear();
  const { path, name } = image;
  const shown = useDesignImage(project, { topic, path, size: null, replaced: null }, near);
  const file = path.split('/').pop();
  const lost = old && shown.src && shown.replaced;
  let content = <span className="design-image-note" role="status">Loading image…</span>;
  if (shown.problem) content = <span className="design-image-note" role="status"><strong>{file}</strong>{shown.problem}</span>;
  else if (lost) content = <span className="design-image-note" role="status"><strong>{file}</strong>The image of version {version} is gone: another one was saved under its name outside FlowBoard.</span>;
  else if (shown.src) content = <img src={shown.src} alt={`${title || name || file}, version ${version}`} onError={shown.onDamaged} />;
  return (
    <div className="design-image" ref={ref}>
      <div className="design-image-frame">{content}</div>
      {!old && shown.src && shown.replaced && <p className="design-image-hint is-warn">{REPLACED}</p>}
      {shown.src && shown.replaced === null && <p className="design-image-hint is-warn">FlowBoard cannot check at the moment whether this is still the image of version {version}.</p>}
    </div>
  );
}

function ChangedImages({ images, from, to, ...rest }) {
  const without = (list, others) => list.filter(({ path }) => !others.some(other => other.path === path));
  const [before, after] = [without(images.before, images.after), without(images.after, images.before)];
  const side = (list, version, old) => (
    <div>
      <h5>{old ? 'Before' : 'Now'}, version {version}</h5>
      {list.length
        ? list.map((image, i) => <ChangedImage key={`${i}${image.path}`} image={image} version={version} old={old} {...rest} />)
        : <p className="design-hint">No image.</p>}
    </div>
  );
  if (!before.length && !after.length) return null;
  return <div className="design-diff-images">{side(before, from, true)}{side(after, to, false)}</div>;
}

function Change({ entry, from, to, project, topic }) {
  const { kind, change, title, section, before, after, renamedFrom, movedFrom, images } = entry;
  const name = NAMES[kind] || title || 'Untitled';
  const sameText = change === 'changed' && before === after;
  return (
    <section className="design-change" data-change={change} aria-label={`${WORDS[change]}: ${name}`}>
      <h4>
        {section && <span className="design-hint">{section} › </span>}
        {name}
        <span className={`design-change-word is-${change}`}>{WORDS[change]}</span>
      </h4>
      {renamedFrom !== undefined && <p className="design-hint">The heading was “{renamedFrom || 'Untitled'}”.</p>}
      {movedFrom !== undefined && <p className="design-hint">{movedFrom ? `It was under “${movedFrom}”.` : 'It was in no section.'}</p>}
      {!before && !after && !images && <p className="design-hint">It has no text of its own.</p>}
      {sameText && before && <p className="design-hint">Its text is the same.</p>}
      {!sameText && (before || after) && <TextChange before={before} after={after} />}
      {images && <ChangedImages images={images} from={from} to={to} project={project} topic={topic} title={title} />}
    </section>
  );
}

/**
 * What changed in a topic from version `from` to version `to` (T-543-13), part by
 * part as the server says. `current` is the version the topic has now, `about` a
 * sentence on where the older one comes from. With another `stamp` it is read
 * again: the text of a version nobody refers to can still change.
 */
export default function ChangesDialog({ project, topic, title, from, to, current, about, stamp, onClose }) {
  const { data, error, loading, reload } = useDesignData(`/api/projects/${project}/design/${encodeURIComponent(topic)}/changes?from=${from}&to=${to}`, { stamp });
  const [all, setAll] = useState(false);
  const changes = data?.changes || [];
  const shown = all ? changes : changes.slice(0, AT_FIRST);
  const count = change => changes.filter(entry => entry.change === change).length;
  const summary = Object.keys(WORDS).filter(count).map(change => `${count(change)} ${change}`).join(', ');
  const retry = <Button className="design-outline" variant="secondary" size="sm" onClick={reload} disabled={loading}>Try again</Button>;
  const lost = error?.code === 'VERSION_NOT_FOUND' || error?.code === 'TOPIC_NOT_FOUND';
  return (
    <Modal
      open
      size="full"
      title={`What changed in ${title}`}
      onClose={onClose}
      actions={<Button className="design-outline" variant="secondary" onClick={onClose}>Close</Button>}
    >
      <ScrollArea innerClassName="design-changes" tabIndex={0} role="region" aria-label="Changes">
        <p className="design-changes-head">
          <strong>Version {from} → version {to}{to === current && ', the current one'}</strong>
          {summary && <span className="design-hint">{summary}</span>}
        </p>
        {about && <p className="design-hint">{about}</p>}
        {!data && !error && <p className="design-status" role="status">Loading the changes…</p>}
        {error && (
          <Alert variant={data || lost ? 'warn' : 'error'} title={data ? 'This may be out of date' : 'The changes cannot be shown'} action={!lost && retry}>
            {lost ? `FlowBoard does not have the text of both versions any more. ${error.message}.` : error.message}
          </Alert>
        )}
        {data?.warnings.map((warning, i) => <p key={i} className="design-hint">{warning}</p>)}
        {data && !changes.length && <p>The text is the same in both versions.</p>}
        {shown.map((entry, i) => <Change key={`${i}${entry.kind}${entry.id}`} entry={entry} from={from} to={to} project={project} topic={topic} />)}
        {shown.length < changes.length && (
          <Button className="design-outline" variant="secondary" size="sm" onClick={() => setAll(true)}>Show {countOf(changes.length - shown.length, 'more change')}</Button>
        )}
      </ScrollArea>
    </Modal>
  );
}
