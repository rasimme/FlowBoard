import { Fragment, useMemo, useState } from 'react';
import { diffLines, diffWords, foldSame } from '../../utils/textDiff.mjs';
import { countOf } from '../../utils/designTopics.mjs';

// More than this of one piece, or more pieces, are shown on request.
const CHARS_AT_FIRST = 6000;
const PARTS_AT_FIRST = 40;

function Piece({ kind, text, words }) {
  const [all, setAll] = useState(false);
  const cut = !all && text.length > CHARS_AT_FIRST;
  const Tag = kind === 'before' ? 'del' : kind === 'after' ? 'ins' : 'div';
  const said = { before: 'Removed: ', after: 'Added: ' }[kind];
  return (
    <Tag className={`design-diff-piece is-${kind}`}>
      {said && <span className="sr-only">{said}</span>}
      {cut && text.slice(0, CHARS_AT_FIRST)}
      {!cut && (words ? words.map((word, i) => (word.changed ? <mark key={i}>{word.text}</mark> : <Fragment key={i}>{word.text}</Fragment>)) : text)}
      {cut && (
        <button type="button" className="design-link" onClick={() => setAll(true)}>
          Show all of it ({text.length.toLocaleString('en-GB')} characters)
        </button>
      )}
    </Tag>
  );
}

function Fold({ lines }) {
  const [open, setOpen] = useState(false);
  if (open) return <Piece kind="same" text={lines.join('\n')} />;
  return <button type="button" className="design-diff-fold" onClick={() => setOpen(true)}>Show {countOf(lines.length, 'unchanged line')}</button>;
}

function Changed({ before, after }) {
  const [old, now] = [before.join('\n'), after.join('\n')];
  const words = useMemo(() => (old && now ? diffWords(old, now) : null), [old, now]);
  return (
    <>
      {old && <Piece kind="before" text={old} words={words?.before} />}
      {now && <Piece kind="after" text={now} words={words?.after} />}
    </>
  );
}

/**
 * What changed in one text. It is shown as it is written and never rendered: a
 * link that leads elsewhere now would look the same, and the text is untrusted.
 */
export default function TextChange({ before, after }) {
  const [all, setAll] = useState(false);
  const parts = useMemo(() => foldSame(diffLines(before, after)), [before, after]);
  const shown = all ? parts : parts.slice(0, PARTS_AT_FIRST);
  return (
    <div className="design-diff">
      {shown.map((part, i) => {
        if (part.type === 'changed') return <Changed key={i} before={part.before} after={part.after} />;
        if (part.type === 'fold') return <Fold key={i} lines={part.lines} />;
        return part.lines.some(line => line.trim()) && <Piece key={i} kind="same" text={part.lines.join('\n').replace(/^\n+/, '').trimEnd()} />;
      })}
      {shown.length < parts.length && <button type="button" className="design-diff-fold" onClick={() => setAll(true)}>Show the rest of this text</button>}
    </div>
  );
}
