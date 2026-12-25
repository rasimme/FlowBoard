import { useMemo, useRef } from 'react';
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

// `trackSource` adds data-sourceline attributes (opt-in; off by default).
// `resolveLink(href)` may return what a click on that link does instead.
// `loadImages={false}` names every image instead of loading it, and
// `links={false}` keeps only the text of links, for a preview that is a link itself.
export default function MarkdownPreview({ content, breaks = false, trackSource = false, resolveLink, loadImages = true, links = true }) {
  const resolve = useRef(resolveLink);
  resolve.current = resolveLink;
  // The same components in every render: with new ones React would replace every
  // link, and the keyboard would lose its place.
  const components = useMemo(() => ({
    a({ href, children, node, ...props }) {
      // The address was taken out because it could run a script.
      if (!href) return <span>{children}</span>;
      const follow = resolve.current?.(href);
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          {...props}
          onClick={follow ? (event) => { event.preventDefault(); resolve.current?.(href)?.(); } : undefined}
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
      <ReactMarkdown
        remarkPlugins={breaks ? [remarkGfm, remarkBreaks] : [remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        disallowedElements={links ? undefined : ['a', 'img', 'input']}
        unwrapDisallowed={!links}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
