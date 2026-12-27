import { useState } from 'react';
import { countOf } from '../../utils/designTopics.mjs';
import { ImageDialog, TopicImage } from './TopicImage.jsx';

const AT_FIRST = 4;

/**
 * The images a question or an assumption is about (T-543-28), as previews that open large.
 * `except` are paths of its topic that are on screen already.
 */
export default function PointImages({ project, point, except = [] }) {
  const [all, setAll] = useState(false);
  // Kept here, so that it stays open if the point gets other images meanwhile.
  const [large, setLarge] = useState(null);
  const images = point.images.filter(({ topic, path }) => topic !== point.topic || !except.includes(path));
  const more = point.moreImages;
  return (
    <>
      {(images.length > 0 || more > 0) && (
        <div className={`design-shown${images.length > 2 ? ' is-many' : ''}`} role="group" aria-label="Images">
          {images.length > 0 && (
            <ul>
              {(all ? images : images.slice(0, AT_FIRST)).map(image => (
                <li key={`${image.topic} ${image.path}`}>
                  <TopicImage preview project={project} topic={image.topic} path={image.path} name={image.title} image={image} onShow={() => setLarge(image)} />
                </li>
              ))}
            </ul>
          )}
          {images.length > AT_FIRST && (
            <button type="button" className="design-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer images' : `Show all ${images.length} images`}</button>
          )}
          {more > 0 && (all || images.length <= AT_FIRST) && <p className="design-hint">{countOf(more, 'more image')} {more > 1 ? 'are' : 'is'} in the topic.</p>}
        </div>
      )}
      {large && <ImageDialog project={project} topic={large.topic} image={{ ...large, name: large.title }} onClose={() => setLarge(null)} />}
    </>
  );
}
