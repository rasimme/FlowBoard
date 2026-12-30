/**
 * The small sign above a chat (D-005, T-577-2): whether something waits, and the way to the view
 * beside it. It never opens that by itself, and is not there without a project.
 */
import { useMemo } from 'react';
import { frontOf, signOf } from '../conversation.js';
import { useNow } from '../../../dashboard/src/hooks/useNow.js';
import { useConversation } from './parts.jsx';

export default function ConversationSign({ conversation, presented, onOpen }) {
  const { view, design, designProblem } = useConversation(conversation, 'sign', presented);
  const now = useNow(presented);
  // As long as nobody knows whether something waits, it says nothing.
  const isKnown = Boolean(view && (design || designProblem || !view.project));
  const sign = useMemo(() => (isKnown ? signOf(frontOf(view, design, now)) : null), [isKnown, view, design, now]);
  if (!sign) return null;
  const content = <><i className="fbc-dot" aria-hidden="true" /><span aria-hidden="true">{sign.text}</span></>;
  const look = `fbc-sign${sign.waits ? ' is-waits' : ''}`;
  // A host before 2026.10.1 cannot open a panel for a plugin: then it only says what there is.
  if (!onOpen) return <span className={look} role="img" aria-label={sign.name} title="Choose FlowBoard in the side panel to see it">{content}</span>;
  return <button type="button" className={look} aria-label={`${sign.name}. Open it beside the chat`} title="Open FlowBoard beside the chat" onClick={onOpen}>{content}</button>;
}
