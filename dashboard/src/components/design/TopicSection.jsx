import { memo, useContext, createContext } from 'react';
import Button from '../Button.jsx';
import MarkdownPreview from '../MarkdownPreview.jsx';
import { countOf, fileAction, MAX_RENDERED, projectPath, readLink, readTarget, withoutListed } from '../../utils/designTopics.mjs';
import { picturesOf } from '../../utils/prototype.mjs';
import CopyPath from './CopyPath.jsx';
import PointImages from './PointImages.jsx';
import { ASSUMED, ASSUMED_THEN, PointForm } from './Points.jsx';
import { TopicImage } from './TopicImage.jsx';
import { TopicPrototype } from './TopicPrototype.jsx';

/**
 * What the parts of a page share: `{ project, topic, points, follow, showImage,
 * showPrototype, openFile }`. `points` are those that can be settled, by key, see designPoints.mjs.
 * `follow(link)` goes where a link leads, see readLink.
 */
export const TopicContext = createContext(null);

/** The answers to a question or an assumption, where it can be settled (T-543-17). */
function Settle({ of }) {
  const { project, points } = useContext(TopicContext);
  const point = points.get(of);
  return point ? <PointForm project={project} point={point} /> : null;
}

/** The images a question or an assumption links to, right beside it (T-543-28). `except` are there already. */
function Shown({ of, except }) {
  const { project, points } = useContext(TopicContext);
  const point = points.get(of);
  return point ? <PointImages project={project} point={point} except={except} /> : null;
}

/** Text of a topic. It is untrusted: no HTML, no scripts, nothing loaded. */
export const TopicText = memo(function TopicText({ text }) {
  const { topic, follow } = useContext(TopicContext);
  if (!text) return null;
  if (text.length > MAX_RENDERED) {
    return (
      <>
        <p className="design-hint">This text is very long and shown as it is written.</p>
        <pre className="design-plain">{text}</pre>
      </>
    );
  }
  return (
    <MarkdownPreview
      content={text}
      loadImages={false}
      showHtml
      resolveLink={(href) => {
        const link = readLink(href, topic.id);
        return link.type === 'web' ? null : () => follow(link);
      }}
    />
  );
});

function Relations({ relations }) {
  const { topic, follow } = useContext(TopicContext);
  if (!relations.length) return null;
  return (
    <ul className="design-relations">
      {relations.map(({ label, name, target }, index) => {
        const link = readTarget(target, topic.id);
        const elsewhere = link.topic && link.topic !== topic.id;
        const text = name || link.element || target || 'unnamed';
        return (
          <li key={index}>
            {label}{' '}
            {link.type === 'element'
              ? <button type="button" className="design-link" onClick={() => follow(link)}>{text}</button>
              : <span className="design-lost" title="This link leads nowhere">{text} (not found)</span>}
            {elsewhere && text !== link.topic && <span className="design-hint"> in {link.topic}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function References({ references }) {
  const { openFile } = useContext(TopicContext);
  if (!references.length) return null;
  return (
    <ul className="design-references">
      {references.map(({ label, name, path, kind }, index) => (
        <li key={index}>
          <span className="design-hint">{label}</span>{' '}
          {kind === 'code' && <CopyPath path={path} />}
          {kind !== 'code' && (fileAction(path) === 'open'
            ? <button type="button" className="design-link" onClick={() => openFile(projectPath(path).path)}>{name || path}</button>
            : <CopyPath {...projectPath(path)} />)}
        </li>
      ))}
    </ul>
  );
}

function Element({ element }) {
  const { project, topic, showImage, showPrototype } = useContext(TopicContext);
  const { id, kind, title, text, relations, references, listed } = element;
  const imageOf = path => topic.images.find(image => image.path === path);
  const { images, prototypes, isImage } = picturesOf(references, topic);
  return (
    <article className={`design-element is-${kind}`} data-design-element={id} tabIndex={-1}>
      <h3>{title || 'Untitled'}</h3>
      {prototypes.map(prototype => (
        <TopicPrototype key={prototype.path} project={project} topic={topic.id} prototype={prototype} name={title || prototype.name || prototype.path} onOpen={showPrototype} onShowImage={showImage} />
      ))}
      {images.map(({ name, path }, index) => (
        <TopicImage key={index} project={project} topic={topic.id} path={path} name={title || name || path} image={imageOf(path)} onShow={showImage} />
      ))}
      {kind === 'question' && <Shown of={`question:${id}`} except={references.filter(isImage).map(({ path }) => path)} />}
      <TopicText text={withoutListed(text, listed)} />
      <Relations relations={relations} />
      <References references={references.filter(reference => !isImage(reference))} />
      {kind === 'question' && <Settle of={`question:${id}`} />}
    </article>
  );
}

/** The place of a section nobody has written yet, and what belongs there (T-543-14). */
export function NotWritten({ title, explanation }) {
  return (
    <section className="design-section is-not-written" data-not-written={title}>
      <h2>{title}</h2>
      <p>{explanation}</p>
    </section>
  );
}

/** Thousands of entries are possible; more than this many are shown on request. */
export const SHOWN_AT_FIRST = 100;

export default function TopicSection({ section, all, onShowAll }) {
  const { title, text, elements, assumptions } = section;
  const shown = list => (all ? list : list.slice(0, SHOWN_AT_FIRST));
  const more = Math.max(elements.length, assumptions.length) - SHOWN_AT_FIRST;
  // An earlier text has nothing to settle.
  const { points } = useContext(TopicContext);
  const settles = (type, list) => list.some(({ id }) => points.has(`${type}:${id}`));
  return (
    <section className="design-section" data-section={title} data-design-section={section.id} tabIndex={-1}>
      <h2>{title}</h2>
      <div className="design-section-body">
        {title === 'Assumptions' && <p className="design-hint">{ASSUMED}{settles('assumption', assumptions) && ` ${ASSUMED_THEN}`}</p>}
        {settles('question', elements) && <p className="design-hint">Agents need these decisions. Your answer is saved here as a decision, and they read it the next time they work with the topic.</p>}
        {assumptions.length > 0 && (
          <ul className="design-assumptions">
            {shown(assumptions).map(assumption => <li key={assumption.id} data-assumption={assumption.id}><TopicText text={assumption.text} /><Shown of={`assumption:${assumption.id}`} /><Settle of={`assumption:${assumption.id}`} /></li>)}
          </ul>
        )}
        <TopicText text={text} />
        {elements.length > 0 && (
          <div className={title === 'Screens' ? 'design-screens' : 'design-elements'}>
            {shown(elements).map(element => <Element key={element.id} element={element} />)}
          </div>
        )}
        {!all && more > 0 && <Button className="design-outline" variant="secondary" size="sm" onClick={onShowAll}>Show {countOf(more, 'more entry', 'more entries')}</Button>}
      </div>
    </section>
  );
}
