import { Component, useMemo, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';

// T-380: tag block elements with their markdown source line so a click/selection
// in the rendered preview can be mapped back to the source (Notes widget).
const SOURCE_TAGS = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'td', 'th'];
function withSourceline(Tag) {
  return function SourcedBlock({ node, children, ...props }) {
    const line = node?.position?.start?.line;
    return <Tag {...props} data-sourceline={line ?? undefined}>{children}</Tag>;
  };
}
const SOURCE_COMPONENTS = Object.fromEntries(SOURCE_TAGS.map(t => [t, withSourceline(t)]));

// `breaks` renders single newlines as line breaks (scratchpad semantics,
// used by the overview notes widget) — file previews keep strict markdown.
// T-543-6: an image from anywhere else is named, never fetched: opening a text
// must not tell a server about the reader. The Gateway page's policy would allow it.
function isElsewhere(src) {
  try {
    return new URL(src, window.location.href).origin !== window.location.origin;
  } catch {
    return true;
  }
}

// T-543-10: HTML is never run, and without this it would be left out without a
// word. Between other words it becomes text, on its own a block of code.
const PHRASING = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'linkReference', 'tableCell']);
function htmlAsText() {
  const show = (node) => {
    for (const child of node.children || []) {
      if (child.type === 'html') child.type = PHRASING.has(node.type) ? 'text' : 'code';
      else show(child);
    }
  };
  return show;
}
// Quotes, lists or struck text nested about 1700 levels deep end the whole browser
// tab while they are drawn, and no error boundary sees that; how deep depends on
// the browser and its stack. The parsed text is measured before anything is made
// of it: every node once, without recursion. A nested list takes two levels, so
// this allows 50 lists in each other.
const MAX_DEPTH = 100;
function refuseDeep() {
  return (tree) => {
    const open = [[tree, 0]];
    while (open.length) {
      const [node, depth] = open.pop();
      if (depth > MAX_DEPTH) throw new Error(`Markdown nested more than ${MAX_DEPTH} levels deep`);
      for (const child of node.children || []) open.push([child, depth + 1]);
    }
  };
}
const PLUGINS = [remarkGfm, refuseDeep];
const PLUGINS_BREAKS = [remarkGfm, refuseDeep, remarkBreaks];
const PLUGINS_HTML = [remarkGfm, refuseDeep, htmlAsText];

// A text that cannot be rendered, or is refused above, is shown as it is
// written, and everything around it stays.
class RawOnError extends Component {
  state = { failed: null };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before) {
    if (before.content !== this.props.content && this.state.failed) this.setState({ failed: null });
  }

  render() {
    return this.state.failed
      ? <pre className="md-raw" title="This text cannot be displayed as Markdown">{this.props.content}</pre>
      : this.props.children;
  }
}

// Footnotes lead to a place in their own text. The ids get a prefix when the
// text is made safe, the links do not.
function followFootnote(event, href) {
  event.preventDefault();
  let id = href.slice(1);
  try { id = decodeURIComponent(id); } catch { /* as written */ }
  const place = [...event.currentTarget.closest('.md-content').querySelectorAll('[id]')].find(node => node.id === id || node.id === `user-content-${id}`);
  place?.scrollIntoView({ block: 'center' });
}

// `trackSource` adds data-sourceline attributes (opt-in; off by default).
// `resolveLink(href)` may return what a click on that link does instead.
// `loadImages={false}` names every image instead of loading it, and
// `links={false}` keeps only the text of links, for a preview that is a link
// itself. `showHtml` shows HTML as the text it is.
export default function MarkdownPreview({ content, breaks = false, trackSource = false, resolveLink, loadImages = true, links = true, showHtml = false }) {
  const resolve = useRef(resolveLink);
  resolve.current = resolveLink;
  // The same components in every render: with new ones React would replace every
  // link, and the keyboard would lose its place.
  const components = useMemo(() => ({
    a({ href, children, node, ...props }) {
      // The address was taken out because it could run a script.
      if (!href) return <span>{children}</span>;
      const footnote = /^#user-content-fn(?:ref)?-/.test(href);
      const follow = footnote ? null : resolve.current?.(href);
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          {...props}
          onClick={footnote
            ? (event) => followFootnote(event, href)
            : follow ? (event) => { event.preventDefault(); resolve.current?.(href)?.(); } : undefined}
        >
          {children}
        </a>
      );
    },
    img({ src, alt, node, ...props }) {
      if (!src || isElsewhere(src)) {
        return <span className="md-image-skipped" title={src}>{alt || 'Image'} (external image, not loaded)</span>;
      }
      if (!loadImages) return <span className="md-image-skipped" title={src}>{alt || 'Image'} (image, not loaded)</span>;
      return <img src={src} alt={alt} {...props} />;
    },
    ...(trackSource ? SOURCE_COMPONENTS : {}),
  }), [loadImages, trackSource]);

  return (
    <div className="md-content">
      <RawOnError content={content}>
        <ReactMarkdown
          remarkPlugins={showHtml ? PLUGINS_HTML : breaks ? PLUGINS_BREAKS : PLUGINS}
          rehypePlugins={[rehypeSanitize]}
          disallowedElements={links ? undefined : ['a', 'img', 'input']}
          unwrapDisallowed={!links}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </RawOnError>
    </div>
  );
}
