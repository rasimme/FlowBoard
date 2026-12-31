/**
 * The view beside a chat (D-005, T-577-2): what waits for the user in this conversation and its
 * project, else the task the agent works on here, else the design topic of the conversation.
 * conversation.js says which. Everything that waits is answered as on the overview: the same
 * words, the same modules, and one tap saves only once the text and what follows from the answer
 * were in sight; else it leads to the same dialog as under Design.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import MarkdownPreview from '../../../dashboard/src/components/MarkdownPreview.jsx';
import { ApprovalDialog, OffDialog, useApprovalState } from '../../../dashboard/src/components/design/Approval.jsx';
import { ASSUMED, ASSUMED_THEN, PointDialog, standOf, useAnswer, useLeftAnswers } from '../../../dashboard/src/components/design/Points.jsx';
import { ImageDialog } from '../../../dashboard/src/components/design/TopicImage.jsx';
import { useWaiting } from '../../../dashboard/src/components/design/Waiting.jsx';
import { comparedSaid, StageCompare, useCompared } from '../../../dashboard/src/components/overview/StageCompare.jsx';
import { PortalProvider } from '../../../dashboard/src/context/PortalContext.jsx';
import { useAnswering } from '../../../dashboard/src/hooks/useAnswering.js';
import { useDesignData } from '../../../dashboard/src/hooks/useDesignData.js';
import { useNow } from '../../../dashboard/src/hooks/useNow.js';
import { asked, useScrolls } from '../../../dashboard/src/hooks/useScrolls.js';
import { useSteady } from '../../../dashboard/src/hooks/useSteady.js';
import { approveTopic } from '../../../dashboard/src/utils/approvalRequests.mjs';
import { answerId, answerOf, closeAnswer, openAnswer, sendAnswer, showAnswer, typeAnswer } from '../../../dashboard/src/utils/designAnswers.mjs';
import { aboutSeen, acceptOf, answerText, inPlain, leftSaid, placeAmong, statementOf, tapOf } from '../../../dashboard/src/utils/designStage.mjs';
import { designNotice } from '../../../dashboard/src/utils/designTasks.mjs';
import { countOf } from '../../../dashboard/src/utils/designTopics.mjs';
import { approvalInShort, approvalOf, approvedSaid, IS_OFF, LOOKS_GOOD } from '../../../dashboard/src/utils/topicApproval.mjs';
import { agoSaid, changedParts, familyOf, familyOfTopic, frontOf, nextOf, topicStateSaid, workSaid } from '../conversation.js';
import { approveTask } from '../task-approval.js';
import { TaskDialog, TASK_THEN, useTaskState } from './TaskDialog.jsx';
import { Button, Choice, Crumbs, Picture, Progress, Status, TaskList, TopicRow, useConversation } from './parts.jsx';

const KINDS = { question: 'Question for you', deviation: 'Built differently', assumption: 'Agents assumed' };
const Markdown = ({ children }) => <MarkdownPreview content={children} links={false} loadImages={false} showHtml />;

/** One screen of the view. It scrolls as a whole; `reading` is its useScrolls where something is to be read. */
const Screen = ({ kind, reading = null, children }) => (
  <div className="fbc-screen" data-fb-front={kind} ref={reading?.[0]} tabIndex={reading?.[1] && reading[1].full > reading[1].high + 1 ? 0 : undefined}>{children}</div>
);

/** Which of several things this is, and the way to the others. */
function Pager({ items, item, place, onPage }) {
  if (!place) return null;
  const at = items.indexOf(item);
  const to = step => items[(at + step + items.length) % items.length].id;
  return (
    <span className="fbc-pager">
      <button type="button" data-to="before" aria-label="Show the one before" title="Before" onClick={() => onPage(to(-1), 'before')}><ChevronLeft size={16} aria-hidden="true" /></button>
      <button type="button" data-to="next" aria-label={`${place}, show the next one`} title="Next" onClick={() => onPage(to(1), 'next')}><ChevronRight size={16} aria-hidden="true" /></button>
    </span>
  );
}

/** What has changed on a topic since this day began; nothing while that is not known. */
function ChangedToday({ project, topic }) {
  const { isNew, from, to } = topic?.news || {};
  const { data } = useDesignData(topic?.news && !isNew ? `/api/projects/${project}/design/${encodeURIComponent(topic.id)}/changes?from=${from}&to=${to}` : null);
  const { names, more } = changedParts(data);
  if (!isNew && !names.length) return null;
  return (
    <div className="fbc-section">
      <p className="fbc-quiet">{isNew ? 'New today' : <>Changed today: {names.map((name, index) => <span key={name}>{index > 0 && ', '}<strong>{name}</strong></span>)}{more > 0 && ` and ${more} more`}</>}</p>
    </div>
  );
}

/** A question, a deviation or an assumption. */
function Point({ project, point, topic, steady, away, crumbs, status, titleRef, notices, onSent, onOpen, onShowImage }) {
  const id = answerId(project, point);
  const reading = useScrolls(id, { past: true, away });
  const [, text, measure] = reading;
  const compared = useCompared(project, point, away);
  // The images take their place late: what was laid out below them is somewhere else then.
  const shape = compared.shape?.shape ?? null;
  useEffect(() => { measure('step'); }, [shape]);
  const form = useAnswer(id);
  const { type, images = [], moreImages = 0 } = point;
  const { sending, open, problem } = form;
  const unsure = useRef([]); // the requests nobody knew the outcome of before this one
  const problemRef = useRef(null);
  useEffect(() => showAnswer(id), [id]);
  useEffect(() => {
    const request = open.at(-1);
    if (sending) onSent({ id, ...request, again: unsure.current.includes(request) });
    else unsure.current = open;
  }, [form]);
  useEffect(() => {
    if (problem && document.activeElement === document.body) problemRef.current?.focus({ preventScroll: true });
  }, [problem]);

  const { begun, elsewhere, trouble } = standOf(form, point);
  const partOf = name => text?.parts.find(part => part?.part === name);
  // Not `disabled`: that would take the focus away while something is saved.
  const waits = { 'aria-disabled': sending ? true : undefined };
  const press = fn => () => { if (steady && !answerOf(id).sending) fn(); };
  const sent = sending && open.at(-1);
  const goOn = <Button key="on" main {...waits} onClick={press(() => onOpen(type === 'deviation' && begun))}>{open.length ? 'Look at it' : `Go on with your ${type === 'assumption' ? 'decision' : 'answer'}`}</Button>;
  const image = type === 'deviation' ? null : images[0];
  const more = image ? images.length - 1 + moreImages : 0;
  let title = point.about;
  let content = null; // its children are parts of the screen of their own, see useScrolls
  let answers = [goOn];
  if (type === 'question') {
    const { answers: offers, recommended, lead } = point;
    content = [
      lead && <div key="lead" className="fbc-text" {...asked}><Markdown>{lead}</Markdown></div>,
      recommended && !offers.some(offered => offered.recommended) && <p key="best" className="fbc-text" {...asked}><strong>Recommended:</strong> {recommended}</p>,
      point.cut && <p key="cut" className="fbc-quiet">The text is longer than this. All of it is in the topic.</p>,
    ];
    if (!elsewhere) {
      const take = (offered, index) => press(() => {
        const { direct, fill } = tapOf(offered, { text, then: partOf(`answer ${index}`) }, answerOf(id).text);
        const words = answerText(offered);
        if (fill) typeAnswer(project, point, words);
        if (direct) sendAnswer(project, point, 'answer');
        else onOpen(false, fill ? words : null);
      });
      answers = [
        ...offers.map((offered, index) => (
          <Choice key={offered.name} part={`answer ${index}`} {...waits} best={offered.recommended} name={sent?.text === answerText(offered) ? 'Saving…' : tapOf(offered, { text, then: partOf(`answer ${index}`) }).label} onClick={take(offered, index)}>{offered.text}</Choice>
        )),
        offers.length
          ? <button key="own" type="button" className="fbc-link fbc-own" {...waits} onClick={press(() => onOpen())}>Answer in your own words…</button>
          : <Button key="own" main {...waits} onClick={press(() => onOpen())}>Answer</Button>,
      ];
    }
  } else if (type === 'assumption') {
    title = 'Is that right?';
    const { text: statement, by } = statementOf(point.said);
    content = [
      <div key="said" className="fbc-text is-strong" {...asked}><Markdown>{statement}</Markdown></div>,
      <p key="by" className="fbc-quiet" {...asked}>{by || ASSUMED} {ASSUMED_THEN}</p>,
    ];
    const seen = aboutSeen(text);
    let label = seen ? 'Confirm' : 'Confirm…';
    if (sending === 'confirm') label = 'Saving…';
    if (!elsewhere) {
      answers = [
        <div key="both" className="fbc-row">
          <Button main {...waits} onClick={press(seen ? () => sendAnswer(project, point, 'confirm') : () => onOpen())}>{label}</Button>
          <Button {...waits} onClick={press(() => onOpen())}>Decide differently</Button>
        </div>,
      ];
    }
  } else {
    const { accept, reopen, working, deviation } = point;
    const { mode, shot, hints, images: { chosen, opened }, whole, uncovered, more: others } = compared;
    const update = accept && acceptOf(point, form.images, { chosen, opened }, { whole, covered: Boolean(shot) && !uncovered, hints: hints.length > 0, text, measured: partOf('accept') });
    // Never with the field for the other answer, as long as nothing is written in it.
    const look = () => {
      if (form.kind && !begun) closeAnswer(id);
      onOpen();
    };
    const keep = () => {
      openAnswer(project, point, 'reopen');
      onOpen(true);
    };
    content = [
      mode !== 'none' && <div key="compare" className="ds-picture is-compare fbc-compare" style={shape ? { '--shape': shape } : undefined} ref={compared.seenBy[0]}><StageCompare project={project} point={point} compared={compared} /></div>,
      mode === 'none' && <span key="near" ref={compared.seenBy[0]} />,
      <p key="report" className="fbc-text is-lines" {...asked}>{deviation.note || 'The agent did not say what is different.'}</p>,
      shot?.note && mode !== 'none' && <p key="shot" className="fbc-text is-lines" {...asked}>{shot.note}</p>,
      others > 0 && <button key="others" type="button" className="fbc-link" onClick={press(look)}>{countOf(others, 'more screenshot')}</button>,
      ...comparedSaid(point, compared).map(words => <p key={words} className="fbc-quiet">{words}</p>),
    ];
    if (!elsewhere) {
      answers = accept || reopen ? [
        accept && <Choice key="accept" part="accept" best={null} {...waits} name={sending === 'accept' ? 'Saving…' : update.label} onClick={press(update.direct ? () => sendAnswer(project, point, 'accept', chosen) : look)}>{update.then}</Choice>,
        reopen && <Choice key="reopen" part="reopen" best={null} {...waits} name={working ? 'Keep design…' : 'Keep design, reopen task…'} onClick={press(keep)}>{working ? 'Whoever works on the task gets your reason.' : 'The task goes back to work with your reason.'}</Choice>,
      ] : [<Button key="look" {...waits} onClick={press(look)}>Look at it</Button>];
    }
  }
  return (
    <Screen kind={type} reading={reading}>
      {crumbs}
      {status(KINDS[type])}
      {image && <Picture key={`${image.topic} ${image.path}`} project={project} image={image} onShow={() => onShowImage(image)} />}
      {more > 0 && <button type="button" className="fbc-link" onClick={press(() => onOpen())}>{countOf(more, 'more image')}</button>}
      <h3 ref={titleRef} tabIndex={-1} {...asked}>{title}</h3>
      {content}
      {trouble && <p className="fbc-trouble" role={problem ? 'alert' : undefined} ref={problemRef} tabIndex={-1}>{trouble}.</p>}
      {answers}
      {notices}
      <ChangedToday project={project} topic={topic} />
    </Screen>
  );
}

/** A topic that was compared as a whole, or that nobody compares. `onLook` opens all there is to know, `onOff` the words for what is wrong. */
function Approve({ project, topic, family, steady, away, crumbs, status, titleRef, notices, onApproved, onLook, onOff, onShowImage }) {
  const reading = useScrolls(`approve ${topic.id}`, { past: true, away });
  const said = approvalOf(topic);
  const { sending, problem } = useApprovalState(project, topic.id);
  const problemRef = useRef(null);
  useEffect(() => {
    if (problem && document.activeElement === document.body) problemRef.current?.focus({ preventScroll: true });
  }, [problem]);
  const waits = { 'aria-disabled': sending ? true : undefined };
  const press = fn => () => { if (steady && !sending) fn(); };
  const approve = async () => {
    const answer = await approveTopic(project, topic);
    if (answer) onApproved(approvedSaid(topic.title, answer));
  };
  const seen = aboutSeen(reading[1]);
  const [image] = topic.images || [];
  // Before the buttons what was found, below them what they do.
  const found = approvalInShort({ ...said, approvesSaid: '', staysSaid: '', droppedSaid: '', open: '' });
  const does = approvalInShort({ ...said, said: [], note: '' });
  return (
    <Screen kind="approval" reading={reading}>
      {crumbs}
      {status(said.head)}
      <h3 ref={titleRef} tabIndex={-1} {...asked}>{topic.title} is built</h3>
      {image && <Picture project={project} image={{ topic: topic.id, title: topic.title, ...image }} onShow={() => onShowImage({ topic: topic.id, title: topic.title, ...image })} />}
      {found.map(sentence => <p key={sentence} className="fbc-text" {...asked}>{sentence}</p>)}
      {problem && <p className="fbc-trouble" role="alert" ref={problemRef} tabIndex={-1}>{problem.title}. {problem.text}</p>}
      <div className="fbc-row">
        <Button main {...waits} onClick={press(seen ? approve : onLook)}>{sending === 'approve' ? 'Saving…' : `${LOOKS_GOOD}${seen ? '' : '…'}`}</Button>
        {said.sendBack.length > 0 && <Button {...waits} aria-haspopup="dialog" onClick={press(onOff)}>{IS_OFF}</Button>}
      </div>
      {does.map(sentence => <p key={sentence} className="fbc-quiet" {...asked}>{sentence}</p>)}
      {notices}
      {family && <div className="fbc-section"><Progress family={family} built /></div>}
    </Screen>
  );
}

/** What the agent of a task said about it last. */
const Report = ({ report, now, ...rest }) => report && (
  <div className="fbc-report" {...rest}><p className="fbc-quiet">Last report, {agoSaid(report.at, now)}</p><p>{report.text}</p></div>
);

/** A single task in review. */
function ApproveTask({ project, task, topic, family, now, steady, away, crumbs, status, titleRef, notices, onApproved, onLook, onOff, onOpen }) {
  const reading = useScrolls(`task ${task.id}`, { past: true, away });
  const { sending, problem } = useTaskState(project, task.id);
  const waits = { 'aria-disabled': sending ? true : undefined };
  const press = fn => () => { if (steady && !sending) fn(); };
  const approve = async () => {
    const said = await approveTask(project, task);
    if (said) onApproved(said);
  };
  const seen = aboutSeen(reading[1]);
  const compared = task.design && designNotice(task, { current: topic?.version ?? null });
  return (
    <Screen kind="task" reading={reading}>
      {crumbs}
      {status('In review, waiting for you')}
      <h3 ref={titleRef} tabIndex={-1} {...asked}>{task.title}</h3>
      {/* The time goes on by itself, and is nothing to be read before an answer. */}
      {task.lastReport && <p className="fbc-quiet">Last report, {agoSaid(task.lastReport.at, now)}</p>}
      {task.lastReport && <p className="fbc-report" {...asked}>{task.lastReport.text}</p>}
      {compared && <p className="fbc-text" {...asked}>{compared.text}.</p>}
      {problem && <p className="fbc-trouble" role="alert">{problem.title}. {problem.text}</p>}
      <div className="fbc-row">
        <Button main {...waits} onClick={press(seen ? approve : onLook)}>{sending === 'approve' ? 'Saving…' : `${LOOKS_GOOD}${seen ? '' : '…'}`}</Button>
        <Button {...waits} aria-haspopup="dialog" onClick={press(onOff)}>{IS_OFF}</Button>
      </div>
      <p className="fbc-quiet" {...asked}>{TASK_THEN}</p>
      {notices}
      {family && <div className="fbc-section"><Progress family={family} built /></div>}
      {topic && <div className="fbc-section"><TopicRow project={project} topic={topic} onOpen={() => onOpen({ topic: topic.id })} /></div>}
    </Screen>
  );
}

/** The task the agent works on here. */
function Building({ project, view, task, others, topic, now, crumbs, notices, onOpen }) {
  const family = familyOf(view, task);
  const { tone, said, why } = workSaid(task, now);
  const next = nextOf(family, task.id);
  const toTask = id => onOpen({ task: id });
  return (
    <Screen kind="building">
      {crumbs}
      <Status tone={tone} blocked={task.workState === 'blocked'}>{said}</Status>
      <h3>{task.title}</h3>
      {why && <p className="fbc-text">{why}</p>}
      {family && <Progress family={family} />}
      <Report report={task.lastReport} now={now} />
      {notices}
      <TaskList label="Also in progress" tasks={others.slice(0, 3)} more={Math.max(0, others.length - 3)} onOpen={toTask} />
      <TaskList label="Next" tasks={next.tasks} more={next.more} onOpen={toTask} />
      {topic && <div className="fbc-section"><TopicRow project={project} topic={topic} onOpen={() => onOpen({ topic: topic.id })} /></div>}
    </Screen>
  );
}

/** The design topic of the conversation, while nothing waits and nobody works. */
function Topic({ project, topic, family, crumbs, notices, onShowImage }) {
  const { tone, said } = topicStateSaid(topic);
  const [image] = topic.images || [];
  return (
    <Screen kind="topic">
      {crumbs}
      <Status tone={tone}>{said}</Status>
      {image && <Picture project={project} image={{ topic: topic.id, title: topic.title, ...image }} onShow={() => onShowImage({ topic: topic.id, title: topic.title, ...image })} />}
      <h3>{topic.title}</h3>
      {topic.goal && <div className="fbc-text"><Markdown>{topic.goal}</Markdown></div>}
      {notices}
      {family && <div className="fbc-section"><Progress family={family} built={topic.state !== 'building'} /></div>}
      <ChangedToday project={project} topic={topic} />
    </Screen>
  );
}

/** Something that is said in the middle, because there is nothing else. */
const Calm = ({ kind, title, children, action = null }) => (
  <Screen kind={kind}><div className="fbc-calm" role="status"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div></Screen>
);

export default function ConversationPanel({ conversation, presented, overlay, onOpen }) {
  const { view, design, problem, designProblem } = useConversation(conversation, 'view', presented);
  const now = useNow(presented);
  const project = view?.project || null;
  const front = useMemo(() => frontOf(view, design, now), [view, design, now]);
  const waiting = useWaiting(project, design);
  const left = useLeftAnswers(project, waiting.isThere);

  const titleRef = useRef(null);
  const savedRef = useRef(null);
  const root = useRef(null);
  const toTitle = useRef(false);
  const [approving, setApproving] = useState(null); // `{ item, dialog }`: `look` or `off`
  const [large, setLarge] = useState(null); // the image that is shown large
  const [paged, setPaged] = useState(null); // the way somebody went last, `before` or `next`
  // What was settled comes with the next look, which the conversation takes by itself.
  const { onScreen, saved, setSaved, settle, isSettled, dialog, inField, openDialog, closeDialog, opener, onSent, refusedSaid } = useAnswering({ project, data: design, reload: () => {}, titleRef, onClose: () => setApproving(null) });
  // A task can come back to review while the topics stay as they are.
  const overId = item => (item.type === 'task' ? `${item.id} ${item.basis}` : item.id);
  const items = front.items.filter(item => !isSettled(overId(item)));
  const [chosen, setChosen] = useState(conversation.place);
  const { item, place } = placeAmong(items, chosen);
  // It stays while somebody looks at it, also if something comes before it.
  useEffect(() => {
    if (!item) return;
    setChosen(item.id);
    conversation.place = item.id;
  }, [item?.id]);
  // The pager belongs to what is shown, so the one that was pressed is gone.
  useEffect(() => {
    if (paged && document.activeElement === document.body) root.current?.querySelector(`.fbc-pager [data-to="${paged}"]`)?.focus({ preventScroll: true });
  }, [item?.id]);
  onScreen.current = item;
  const steady = useSteady(saved ? `${saved.point.id} saved` : item && `${item.id} ${item.basis}`); // another text of the same thing is something else

  // The buttons are gone after an answer, and the focus with them. Whoever is elsewhere by now stays there.
  useEffect(() => {
    const here = document.activeElement === document.body || root.current?.contains(document.activeElement);
    if (saved && here) savedRef.current?.focus({ preventScroll: true });
    else if (!saved && toTitle.current) titleRef.current?.focus({ preventScroll: true });
    toTitle.current = false;
  }, [saved]);
  const goOn = () => {
    if (!steady) return;
    toTitle.current = true;
    setSaved(null);
  };
  const toTopic = (topic, element) => onOpen({ project, topic, element });
  const open = where => onOpen({ project, ...where });
  const openApproval = dialogOf => () => {
    opener.current = document.activeElement;
    setApproving({ item, dialog: dialogOf });
  };
  const onApproved = about => (text) => {
    setApproving(null);
    settle({ id: overId(about), topic: about.topic, topicTitle: about.topicTitle || about.about, about: about.topicTitle || about.about }, text);
  };

  const topicOf = id => design?.topics.find(topic => topic.id === id) || null;
  const unread = (design?.topics || []).filter(({ interpreted }) => !interpreted);
  const said = [
    unread.length > 0 && `${countOf(unread.length, 'topic')} could not be read: ${unread.map(({ title }) => title).join(', ')}. Something may wait there.`,
    design?.problem?.message && `${design.problem.message}.`,
    leftSaid(left),
    refusedSaid(items),
    designProblem && !design && `The design topics cannot be read: ${designProblem.message}`,
    ((problem && view) || (designProblem && design)) && `This may be out of date: ${(problem || designProblem).message}`,
  ].filter(Boolean);
  const notices = said.map(words => <p key={words} className="fbc-quiet" role="status">{words}</p>);
  const crumbs = (id, name, where) => <Crumbs project={project} id={id} name={name} onProject={() => open({})} onOpen={() => open(where)} />;
  const status = kind => <Status tone="waits" pager={<Pager items={items} item={item} place={place} onPage={(id, way) => { setChosen(id); setPaged(way); }} />}>{[kind, place].filter(Boolean).join(' · ')}</Status>;

  let content;
  if (!view) {
    content = problem
      ? <Calm kind="unreachable" title="FlowBoard cannot be reached" action={<Button onClick={conversation.reload}>Try again</Button>}>{problem.message}</Calm>
      : <Calm kind="loading" title="Loading FlowBoard…" />;
  } else if (!project) {
    content = <Calm kind="no-project" title="No project in this conversation">It gets one when its agent takes over a task or activates a project.</Calm>;
  } else if (saved) {
    content = (
      <Screen kind="saved">
        {crumbs()}
        <Status tone="done">Saved</Status>
        <h3>{inPlain(statementOf(saved.point.about).text)}</h3>
        <p ref={savedRef} tabIndex={-1} role="status" className="fbc-text is-strong">{saved.text}</p>
        <div className="fbc-row"><Button main onClick={goOn}>{items.length ? 'Next' : 'Done'}</Button></div>
      </Screen>
    );
  } else if (!design && !designProblem) {
    content = <Calm kind="loading" title="Loading FlowBoard…" />;
  } else if (item) {
    const shared = { project, steady, status, titleRef, notices, away: Boolean(dialog || approving || large), onShowImage: setLarge };
    if (item.type === 'approval') {
      content = <Approve key={item.id} {...shared} crumbs={crumbs(item.topic, item.topicTitle, { topic: item.topic })} topic={item.entry} family={familyOfTopic(view, item.topic)} onApproved={onApproved(item)} onLook={openApproval('look')} onOff={openApproval('off')} />;
    } else if (item.type === 'task') {
      content = <ApproveTask key={item.id} {...shared} crumbs={crumbs(item.task.id, item.task.title, { task: item.task.id })} task={item.task} topic={topicOf(item.task.design?.topic)} family={familyOf(view, item.task)} now={now} onApproved={onApproved(item)} onLook={openApproval('look')} onOff={openApproval('off')} onOpen={open} />;
    } else {
      const element = { question: item.target, assumption: 'assumptions', deviation: item.deviation?.element || null }[item.type];
      content = <Point key={item.id} {...shared} crumbs={crumbs(item.topic, item.topicTitle || item.topic, { topic: item.topic, element })} point={item} topic={topicOf(item.topic)} onSent={onSent} onOpen={(...how) => openDialog(item, ...how)} />;
    }
  } else if (front.items.length) {
    content = <Calm kind="loading" title="Loading…" />; // all of it was settled here; the next look says what comes
  } else if (front.kind === 'building') {
    const { task, others } = front;
    content = <Building project={project} view={view} task={task} others={others} topic={topicOf(task.design?.topic)} now={now} crumbs={crumbs(task.id, task.title, { task: task.id })} notices={notices} onOpen={open} />;
  } else if (front.kind === 'topic') {
    const { topic } = front;
    content = <Topic project={project} topic={topic} family={familyOfTopic(view, topic.id)} crumbs={crumbs(topic.id, topic.title, { topic: topic.id })} notices={notices} onShowImage={setLarge} />;
  } else {
    content = (
      <Screen kind="quiet">
        {crumbs()}
        <div className="fbc-calm" role="status">
          <h3>{said.length ? 'Nothing known is waiting' : 'Nothing waits for you'}</h3>
          <p>What the agent works on here, and what it needs from you, shows up in this place.</p>
        </div>
        {notices}
      </Screen>
    );
  }

  // As it is now, while its dialog is open.
  const about = approving?.item;
  const approvedTopic = about?.type === 'approval' ? topicOf(about.topic) : null;
  return (
    <PortalProvider value={overlay}>
      <div ref={root} className="fbc" data-steady={steady ? '' : undefined}>
        {content}
        {/* The pager keeps the focus, so somebody has to hear what came. */}
        <p className="sr-only" role="status">{paged && item && !saved ? [place, inPlain(statementOf(item.about).text)].filter(Boolean).join(': ') : ''}</p>
      </div>
      {dialog && (
        <PointDialog
          key={dialog.id}
          project={project}
          chosen={dialog}
          points={front.items.filter(({ key }) => key)}
          isThere={waiting.isThere}
          inField={inField}
          onOpenTopic={toTopic}
          onOpenTask={task => open({ task })}
          onClose={closeDialog}
        />
      )}
      {approvedTopic && approving.dialog === 'look' && (
        <ApprovalDialog
          project={project}
          topic={approvedTopic}
          onOff={() => setApproving({ ...approving, dialog: 'off' })}
          onApproved={answer => onApproved(about)(approvedSaid(approvedTopic.title, answer))}
          onOpenTopic={() => { setApproving(null); toTopic(approvedTopic.id); }}
          onClose={closeDialog}
        />
      )}
      {approvedTopic && approving.dialog === 'off' && <OffDialog project={project} topic={approvedTopic} onClose={closeDialog} />}
      {about?.type === 'task' && (
        <TaskDialog project={project} task={about.task} off={approving.dialog === 'off'} onOff={() => setApproving({ ...approving, dialog: 'off' })} onDone={onApproved(about)} onOpen={() => { setApproving(null); open({ task: about.task.id }); }} onClose={closeDialog} />
      )}
      {large && <ImageDialog project={project} topic={large.topic} image={{ ...large, name: large.title }} onClose={() => setLarge(null)} />}
    </PortalProvider>
  );
}
