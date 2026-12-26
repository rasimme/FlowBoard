import { Component } from 'react';

// Lines of text. The heading of a section is none: beside its text it is as tall.
const TEXT = 'h1, .design-goal, .design-element > h3, .design-assumptions > li, .design-plain,'
  + ' .md-content > :not(ul, ol), .md-content li, .md-content tr, .md-raw, .design-waiting';
const PARTS = '[data-design-element], [data-design-section], [data-topic]';

const idOf = ({ dataset }) => dataset.designElement ?? dataset.designSection ?? dataset.topic;

/** What a reader has in sight, the first line first, then the parts around it. */
function inSight(page) {
  const { top, bottom } = page.getBoundingClientRect();
  const seen = selector => [...page.querySelectorAll(selector)].flatMap((node) => {
    const box = node.getBoundingClientRect();
    return box.height && box.bottom > top && box.top < bottom ? [{ node, offset: box.top - top }] : [];
  });
  const texts = seen(TEXT).map(({ node, offset }) => {
    const text = node.textContent;
    const part = node.closest(PARTS);
    const same = [...(part || page).querySelectorAll(TEXT)].filter(other => other.textContent === text);
    return { text, part: part && idOf(part), nth: same.indexOf(node), offset };
  });
  return [...texts, ...seen(PARTS).map(({ node, offset }) => ({ part: idOf(node), offset }))];
}

/** The same place in the page as it is now. */
function findAgain(page, { text, part, nth }) {
  const parts = [...page.querySelectorAll(PARTS)].filter(node => idOf(node) === part);
  if (text === undefined) return parts[0];
  const texts = within => [...within.querySelectorAll(TEXT)].filter(node => node.textContent === text);
  if (part && parts[0]) return texts(parts[0])[nth];
  const anywhere = texts(page);
  return anywhere.length === 1 || !part ? anywhere[nth] : undefined;
}

/**
 * Keeps the reading position when the content of a page changes (T-543-11):
 * the first text in sight that is still there stays where it is, whatever was
 * added or removed above. Browsers do this only in part, some not at all.
 *
 * `page` is the ref of the scrolling element, `content` everything whose change
 * can move it. `target` is a ref to the place the page is on its way to, if any.
 */
export default class KeepPlace extends Component {
  getSnapshotBeforeUpdate(before) {
    const { page, content } = this.props;
    const changed = content.some((part, index) => part !== before.content[index]);
    // At the top, the top stays in sight.
    if (!changed || !page.current || page.current.scrollTop <= 0) return null;
    return { page: page.current, places: inSight(page.current) };
  }

  componentDidUpdate(_props, _state, before) {
    // The ref is empty at this moment: whoever renders the page is not done yet.
    if (!before?.page.isConnected) return;
    const { page, places } = before;
    const { target } = this.props;
    if (target?.current?.isConnected) {
      target.current.scrollIntoView({ block: 'start' });
      return;
    }
    for (const place of places) {
      const node = findAgain(page, place);
      if (!node) continue;
      page.scrollTop += node.getBoundingClientRect().top - page.getBoundingClientRect().top - place.offset;
      return;
    }
  }

  render() {
    return null;
  }
}
