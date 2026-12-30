import { useCallback, useEffect, useRef, useState } from 'react';
import { useReread, useSettled } from '../components/design/Points.jsx';
import { approvalState, onApprovals } from '../utils/approvalRequests.mjs';
import { answerId, answerOf, closeAnswer, onAnswers } from '../utils/designAnswers.mjs';
import { savedSaid } from '../utils/designStage.mjs';

/**
 * T-557, T-577-2: what goes on around the one point somebody is looking at, on the overview and
 * beside a chat: which dialog is open, what was settled just now, and what is said about it.
 *
 *   data      the answer of the design list `points` come from. What was settled is in it until
 *             it is read again, which `reload` asks for
 *   titleRef  gets the focus when a dialog closes and its button is gone
 *
 * `onScreen.current` has to be the point that is shown. It returns:
 *   isSettled(id)     whether that point is over, though it is still in `data`
 *   saved, setSaved   `{ point, text }`, what was just settled here
 *   settle(point, text)   the same for what no answer of a point says, such as an approval
 *   dialog, inField   the point whose dialog is open, and whether it was opened to write
 *   openDialog(point, write, text)   `text` was put in its field for them
 *   closeDialog, opener
 *   onSent(request)   hears what is on its way, to say later what was saved
 *   refusedSaid(items)   why an approval given here was refused, if its topic is not among the
 *             `items` any more and so cannot say it itself; else null
 */
export function useAnswering({ project, data, reload, titleRef, onClose }) {
  const onScreen = useRef(null);
  const [settled, setSettled] = useState({ data: null, ids: [] });
  const [saved, setSaved] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [inField, setInField] = useState(false);
  const opener = useRef(null);
  const sent = useRef(null);
  // An answer that was only put in the field, and that nobody has changed or sent, was not begun:
  // it goes with the dialog, however that is left.
  const filled = useRef(null);
  useEffect(() => onAnswers(() => {
    // Whoever changed it has written, also if it says the same again later.
    if (filled.current && answerOf(filled.current.id).text !== filled.current.text) filled.current = null;
  }), []);
  useEffect(() => (dialog ? () => {
    if (!filled.current) return;
    const { id, text } = filled.current;
    filled.current = null;
    const form = answerOf(id);
    if (form.text === text && !form.sending && !form.open.length && !form.problem) closeAnswer(id);
  } : undefined), [dialog]);
  const openDialog = (point, write = false, text = null) => {
    opener.current = document.activeElement;
    filled.current = text === null ? null : { id: answerId(project, point), text };
    setDialog(point);
    setInField(write);
  };
  const closed = useRef(onClose);
  closed.current = onClose;
  // A dialog that begins in its field does not know where somebody came from.
  const closeDialog = useCallback(() => {
    setDialog(null);
    closed.current?.();
    setTimeout(() => {
      if (document.activeElement === document.body) ((opener.current?.isConnected && opener.current !== document.body) ? opener.current : titleRef.current)?.focus({ preventScroll: true });
    }, 0);
  }, []);

  const [refused, setRefused] = useState(null);
  useEffect(() => onApprovals(() => {
    const point = onScreen.current;
    if (point?.type === 'approval' && approvalState(project, point.topic).problem) setRefused(point);
  }), [project]);
  const refusedSaid = (items) => {
    const problem = refused && approvalState(project, refused.topic).problem;
    if (!problem || items.some(({ type, topic }) => type === 'approval' && topic === refused.topic)) return null;
    return `“${refused.topicTitle}”: ${problem.title}. ${problem.text}`;
  };

  const over = (id) => {
    setRefused(null);
    setSettled(before => ({ data, ids: before.data === data ? [...before.ids, id] : [id] }));
  };
  useSettled(project, (topic, key) => {
    const id = `${topic} ${key}`;
    if (!answerOf(answerId(project, { topic, key })).problem) {
      over(id);
      const point = [onScreen.current, dialog].find(shown => shown && `${shown.topic} ${shown.key}` === id);
      const request = sent.current?.id === answerId(project, { topic, key }) ? sent.current : null;
      if (point) setSaved({ point, text: savedSaid(point, request) });
    }
    reload();
  });
  useReread(project, reload);

  return {
    onScreen, saved, setSaved, refusedSaid, dialog, inField, openDialog, closeDialog, opener,
    isSettled: id => settled.data === data && settled.ids.includes(id),
    settle: (point, text) => {
      over(point.id);
      setSaved({ point, text });
    },
    onSent: useCallback((request) => { sent.current = request; }, []),
  };
}
