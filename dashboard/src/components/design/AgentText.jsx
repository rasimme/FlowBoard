import { useEffect, useRef, useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Textarea from '../Textarea.jsx';
import { readDesign, useDesignData } from '../../hooks/useDesignData.js';
import { copyText } from '../../utils/clipboard.js';

const READ_WITHIN_MS = 10000;

/** Where an agent reaches FlowBoard, or '' if that is not known. */
export async function readServer() {
  const { data } = await readDesign('/api/info', { timeoutMs: READ_WITHIN_MS });
  return data?.api_base || '';
}

/**
 * A text about a topic to copy for an agent, made by `make(project, topic, server)` from
 * the topic as it is now, whatever the page shows. Nothing is read without `wanted`.
 * What it returns is for AgentText; `copy` and `text` are for the button beside it.
 */
export function useAgentText({ project, topicId, stamp, make, wanted = true }) {
  const { data, error, loading, reload } = useDesignData(wanted ? `/api/projects/${project}/design/${encodeURIComponent(topicId)}` : null, { stamp });
  const [server, setServer] = useState(null);
  useEffect(() => {
    if (!wanted) return undefined;
    let shown = true;
    readServer().then((address) => { if (shown) setServer(address); });
    return () => { shown = false; };
  }, [wanted]);
  const [copied, setCopied] = useState(null);
  const textRef = useRef(null);
  const text = data && !error && !loading && server !== null ? make(project, data, server) : null;
  useEffect(() => setCopied(null), [text]);
  const copy = async () => {
    const done = await copyText(text);
    if (!done) textRef.current?.select();
    setCopied(done);
  };
  return { text, copy, copied, textRef, topicId, error, loading, reload };
}

/** `children` say what to do with the text. */
export default function AgentText({ text, copied, textRef, topicId, error, loading, reload, rows = 19, children }) {
  return (
    <>
      {error ? (
        <Alert variant="error" title="The text cannot be prepared" action={<Button className="design-outline" variant="secondary" size="sm" onClick={reload} disabled={loading}>Try again</Button>}>
          {error.code === 'TOPIC_NOT_FOUND' ? `${topicId} is not there any more.` : error.message}
        </Alert>
      ) : (
        <>
          <p>{children}</p>
          {text === null
            ? <p className="design-status" role="status">Preparing the text…</p>
            : <Textarea ref={textRef} className="design-discuss-text" readOnly rows={rows} value={text} aria-label="Text for your agent" />}
        </>
      )}
      <p className="design-hint" role="status">
        {copied && 'Copied.'}
        {copied === false && 'Not copied: the browser refused. The text is selected, copy it yourself.'}
      </p>
    </>
  );
}
