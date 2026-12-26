import { useEffect, useRef, useState } from 'react';
import Alert from '../Alert.jsx';
import Button from '../Button.jsx';
import Modal from '../Modal.jsx';
import Textarea from '../Textarea.jsx';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { readDesign, useDesignData } from '../../hooks/useDesignData.js';
import { useAppState } from '../../context/AppStateContext.jsx';
import { getState } from '../../state/appStore.mjs';
import { taskOnScreen } from '../../state/pageHistory.mjs';
import { getAgentChat } from '../../utils/agentChat.js';
import { copyText } from '../../utils/clipboard.js';
import { getPortalRoot } from '../../utils/portalRoot.js';
import { showToast } from '../../utils/toast.js';
import { discussionText } from '../../utils/topicDiscussion.mjs';

const WHY = {
  standalone: 'FlowBoard can start a conversation only inside OpenClaw.',
  unsupported: 'This version of OpenClaw does not let FlowBoard start a conversation.',
  disconnected: 'OpenClaw is not connected at the moment, so no conversation was started.',
  'read-only': 'Your access to OpenClaw only allows reading, so no conversation was started.',
  failed: 'OpenClaw did not confirm a new conversation. If its list has an empty one now, it is from here.',
  slow: 'OpenClaw has not answered yet.',
  unopened: 'A new conversation was started, but it did not open from here.',
  loading: 'A new conversation was started, but it takes long to open. It can still open by itself until you close this.',
  task: 'A new conversation was started. It was not opened, because a task is open here.',
};
const READ_WITHIN_MS = 10000;
const SLOW_AFTER_MS = 20000;
const UNOPENED_AFTER_MS = 6000;

const addressOf = (project, topicId) => `/api/projects/${project}/design/${encodeURIComponent(topicId)}`;

/** Where an agent reaches FlowBoard, or '' if that is not known. */
async function readServer() {
  const { data } = await readDesign('/api/info', { timeoutMs: READ_WITHIN_MS });
  return data?.api_base || '';
}

/** A dialog, or a field somebody types in: leaving the page would take that away. */
const isBusy = () => Boolean(getPortalRoot().querySelector('[role="dialog"]')
  || document.activeElement?.closest('input, textarea, select, [contenteditable="true"]'));

/** The text to copy. It is made from the topic as it is now, whatever the page shows. */
function DiscussDialog({ project, topicId, stamp, why, conversation, onShow, onClose }) {
  const { data, error, loading, reload } = useDesignData(addressOf(project, topicId), { stamp });
  const [server, setServer] = useState(null);
  useEffect(() => {
    let shown = true;
    readServer().then((address) => { if (shown) setServer(address); });
    return () => { shown = false; };
  }, []);
  const { openTask } = useAppState().state;
  const unsaved = Boolean(conversation && openTask?.unsaved);
  const [copied, setCopied] = useState(null);
  const textRef = useRef(null);
  const text = data && !error && !loading && server !== null ? discussionText(project, data, server) : null;
  useEffect(() => setCopied(null), [text]);

  const copy = async () => {
    const done = await copyText(text);
    if (!done) textRef.current?.select();
    setCopied(done);
  };
  return (
    <Modal
      open
      size="lg"
      title="Discuss with agent"
      onClose={onClose}
      actions={(
        <>
          <Button className="design-outline" variant="secondary" onClick={onClose}>Close</Button>
          {conversation && <Button className="design-outline" variant="secondary" onClick={() => onShow(conversation)} disabled={unsaved}>Open the conversation</Button>}
          <Button onClick={copy} disabled={!text}>Copy text</Button>
        </>
      )}
    >
      <div className="design-discuss">
        {why && <p>{WHY[why]}</p>}
        {unsaved && <p>{openTask.id} has text that is not saved. Copy this text, then save or discard yours before you go there.</p>}
        {error ? (
          <Alert variant="error" title="The text cannot be prepared" action={<Button className="design-outline" variant="secondary" size="sm" onClick={reload} disabled={loading}>Try again</Button>}>
            {error.code === 'TOPIC_NOT_FOUND' ? `${topicId} is not there any more.` : error.message}
          </Alert>
        ) : (
          <>
            <p>
              {conversation ? 'Copy this text, open the conversation, paste it' : 'Copy this text into a conversation with your agent'}
              {' '}and add at the end what you want to discuss.
            </p>
            {text === null
              ? <p className="design-status" role="status">Preparing the text…</p>
              : <Textarea ref={textRef} className="design-discuss-text" readOnly rows={19} value={text} aria-label="Text for your agent" />}
          </>
        )}
        <p className="design-hint" role="status">
          {copied && 'Copied.'}
          {copied === false && 'Not copied: the browser refused. The text is selected, copy it yourself.'}
        </p>
      </div>
    </Modal>
  );
}

/**
 * Starts a conversation about a topic (T-543-14): a new one with the text in its
 * input field where the host has conversations, a text to copy everywhere else.
 * Nothing is sent. Somebody who has gone elsewhere meanwhile stays there.
 */
export default function DiscussTopic({ project, topicId, stamp }) {
  const { staysIn } = useDashboard();
  const [opening, setOpening] = useState(false);
  const [dialog, setDialog] = useState(null); // { why, conversation }
  const attempt = useRef(null); // the one that may still open a conversation
  const late = useRef(null); // the one the dialog has stopped waiting for
  const leaving = useRef(null); // the chat this page is being left for; nothing may be typed here then
  const [leavingFor, setLeavingFor] = useState(null); // its conversation, as long as one waits for it

  /** The attempt is over; `shown` is what the dialog says about it. */
  const end = (shown) => {
    clearTimeout(attempt.current?.timer);
    attempt.current = null;
    setOpening(false);
    setLeavingFor(null);
    if (shown) setDialog({ conversation: null, ...shown });
  };
  /** The page stays, also if the chat answers later. */
  const stay = () => {
    leaving.current?.stay();
    leaving.current = null;
  };
  useEffect(() => {
    // The page is left. A browser can bring it back later as it was, and then the
    // conversation is no longer new.
    const left = () => {
      leaving.current = null;
      end();
      late.current = null;
      setDialog(shown => (shown?.conversation ? null : shown));
    };
    window.addEventListener('pagehide', left);
    return () => {
      window.removeEventListener('pagehide', left);
      stay(); // somebody went elsewhere after all
      end();
      late.current = null;
    };
  }, []);

  const discuss = async () => {
    if (attempt.current) return;
    const chat = getAgentChat();
    const refusal = chat ? chat.refusal() : 'standalone';
    if (refusal) {
      end({ why: refusal });
      return;
    }
    const mine = {};
    const waited = () => attempt.current === mine;
    attempt.current = mine;
    setOpening(true);

    // The page can be out of date, so the text is made from a new answer.
    const [{ data: topic }, server] = await Promise.all([
      readDesign(addressOf(project, topicId), { timeoutMs: READ_WITHIN_MS }), readServer(),
    ]);
    if (!waited()) return;
    if (!topic || !staysIn(project)) {
      end(!topic && {}); // the dialog reads the topic too, and says what is wrong
      return;
    }
    mine.timer = setTimeout(() => {
      late.current = mine;
      end({ why: 'slow' });
    }, SLOW_AFTER_MS);
    let conversation;
    try {
      conversation = await chat.start(`${project}/${topicId}`);
    } catch {
      if (waited() || late.current === mine) end({ why: 'failed' });
      return;
    }
    if (!conversation) { // somebody asked again since, and has it now
      if (waited()) end();
      return;
    }
    if (late.current === mine) {
      setDialog({ why: 'unopened', conversation });
      return;
    }
    let left = false;
    try {
      const here = waited() && staysIn(project);
      if (here && taskOnScreen(getState())) {
        end({ why: 'task', conversation });
        return;
      }
      left = here && !isBusy() && chat.open(conversation, discussionText(project, topic, server));
    } catch {
      end({ why: 'unopened', conversation });
      return;
    }
    if (left) {
      clearTimeout(mine.timer);
      leaving.current = chat;
      setLeavingFor(conversation);
      mine.timer = setTimeout(() => end({ why: 'loading', conversation }), UNOPENED_AFTER_MS);
      return;
    }
    if (waited()) end();
    const told = `A conversation about ${topicId} was started but not opened, because you went on. It is empty.`;
    if (!chat.tell(told)) showToast(told);
  };

  return (
    <>
      <Button className="design-outline" variant="secondary" onClick={discuss} aria-disabled={opening || undefined} aria-busy={opening || undefined}>
        {opening ? 'Opening…' : 'Discuss with agent'}
      </Button>
      {leavingFor && (
        <Modal
          open
          dismissible={false}
          title="Opening the conversation"
          actions={<Button className="design-outline" variant="secondary" autoFocus onClick={() => { stay(); end({ why: 'unopened', conversation: leavingFor }); }}>Stay here</Button>}
        >
          <p role="status">This page is left as soon as the conversation answers.</p>
        </Modal>
      )}
      {dialog && (
        <DiscussDialog
          project={project}
          topicId={topicId}
          stamp={stamp}
          {...dialog}
          onShow={(conversation) => { stay(); getAgentChat()?.show(conversation); }}
          onClose={() => { stay(); late.current = null; setDialog(null); }}
        />
      )}
    </>
  );
}
