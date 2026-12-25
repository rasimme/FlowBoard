import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../../utils/clipboard.js';
import { copyablePath } from '../../utils/designTopics.mjs';

/**
 * A path the dashboard cannot open: it is shown and can be copied. `outside`
 * says that it does not lie in the project.
 */
export default function CopyPath({ path, outside = false }) {
  const text = copyablePath(path);
  const [copied, setCopied] = useState(null);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <span className="design-path">
      <code>{text}</code>
      {outside && <span className="design-hint">(outside the project) </span>}
      <button type="button" className="design-link" aria-label={`Copy path ${text}`} onClick={async () => setCopied(await copyText(text))}>
        {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy path'}
      </button>
      <span role="status" className={copied === false ? 'design-path-failed' : 'sr-only'}>
        {copied && 'Path copied'}
        {copied === false && 'Not copied: the browser refused. Select the path to copy it.'}
      </span>
    </span>
  );
}
