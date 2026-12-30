'use strict';

/**
 * T-543-17: what waits for the user on a design topic is settled with one request:
 * a deviation is accepted or its task sent back, an assumption is confirmed or
 * decided otherwise, a question is answered.
 *
 * The file is written first, then the answer on the task. Both cannot be written in
 * one step, so a table says which request entered what. Sent again, a request finds
 * its decision there and only does what is missing. The requests on one topic wait
 * for each other; everything else that changes the file is noticed by its revision.
 *
 * T-543-23: with a deviation that is accepted, screenshots can take the place of images
 * of the design. The references lead to them then, in the same text and the same step as
 * the decision; no image file is changed. Which ones were taken is kept with the request.
 * Decisions keep the images they have. The request says by checksum which image was on
 * screen, and no other one is taken.
 *
 * T-576: the user can also say that something is off without anybody having asked (`rework`).
 * That is a deviation the user reports and settles in one step: a finished task of the topic
 * goes back to work with what they said, as if an agent had reported it.
 *
 * Sending a task back changes no file. The task is opened first and the answer with
 * the reason written after it, without anything in between. Should only the second
 * fail, the question stays open, so nobody loses sight of it.
 */

const crypto = require('node:crypto');
const { inOneStep } = require('./design-assignment.js');
const { oneLine } = require('./design-handoff.js');
const { refusal, topicPath } = require('./design-files.js');
const { nameReference } = require('./design-references.js');
const { FINISHED } = require('./design-feedback.js');
const { TOO_LARGE, TOPIC_MAX_BYTES } = require('./design-writer.js');

const TEXT_MAX = 10000;
const IMAGES_MAX = 20;
const LIMITS = Object.freeze({
  readMs: 10 * 1000,   // for interpreting the topic as it is and as it will be
  writeWaitMs: 1000,   // for a locked database: the whole server waits with it
});

// Whose words go along, and whether the request is about a question on a task.
// `editorial`: what is wanted stays the same, so the topic keeps its version (T-543-20).
const KINDS = Object.freeze({
  accept: { onTask: true, text: false },
  reopen: { onTask: true, text: true },
  rework: { onTask: false, text: true },
  confirm: { onTask: false, text: false, editorial: true },
  decide: { onTask: false, text: true },
  answer: { onTask: false, text: true },
});

// before, after: the revisions of the file. written: the file was written for sure;
// version: the one it got. Both are noted after the file, so they can be missing.
// images: `[{ of, path }]` as JSON, those that took the place of others, or NULL.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS design_answers (
  project    TEXT NOT NULL,
  topic      TEXT NOT NULL,
  request    TEXT NOT NULL,
  decision   TEXT NOT NULL,
  before     TEXT NOT NULL,
  after      TEXT NOT NULL,
  written    INTEGER NOT NULL DEFAULT 0,
  version    INTEGER,
  created_at TEXT NOT NULL,
  images     TEXT,
  PRIMARY KEY (project, topic, request)
)`;
// The table can be from before T-543-23.
function createTable(db) {
  db.exec(SCHEMA);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('design_answers') WHERE name = 'images'").all().length) db.exec('ALTER TABLE design_answers ADD COLUMN images TEXT');
}

// Which images were asked for, or taken, in an order of their own.
const inOrder = images => images.map(({ of, path }) => ({ of, path })).sort((a, b) => (a.of < b.of ? -1 : 1));
const seenOf = images => new Map(images.map(({ path, sha256 }) => [path, sha256]));
const sameImages = (a, b) => JSON.stringify(inOrder(a)) === JSON.stringify(inOrder(b));

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const invalid = (code, message) => refusal(400, code, message);

/**
 * @param {object} deps
 * @param {object} deps.reader from createDesignReader
 * @param {object} deps.versions from createDesignVersions
 * @param {object} deps.writer from createDesignWriter
 * @param {object} deps.screenshots from createDesignScreenshots
 * @param {object} deps.tasks see hzl-service.js
 * @param {(project: string, id: number) => object|null} deps.tasks.deviation
 * @param {(id: number) => object|null} deps.tasks.answerTo
 * @param {(project: string, id: string) => object} deps.tasks.get
 * @param {(project: string, id: string) => object} deps.tasks.reopen
 * @param {(project: string, id: string) => object|null} deps.tasks.sentBack the last reason a
 *   task was sent back with, until it is completed again
 * @param {(project: string, id: string, comment: object) => object} deps.tasks.comment
 * @param {(id: number) => boolean} deps.tasks.isSaved
 * @param {() => object[]} deps.tasks.databases
 * @param {(project: string, parentId: string) => object|null} deps.tasks.parentOf what
 *   an answer says about the parent of a task that changed
 * @param {() => number} [deps.now] for tests
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignAnswers({ reader, versions, writer, screenshots, tasks, now = Date.now, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  const { withDb, inTransaction, rows } = versions.database;
  const entries = () => import('./design-entries.mjs');

  // --- One after the other --------------------------------------------------
  const turns = new Map();
  function inTurn(key, work) {
    const mine = (turns.get(key) || Promise.resolve()).then(work);
    const over = mine.catch(() => {}).then(() => { if (turns.get(key) === over) turns.delete(key); });
    turns.set(key, over);
    return mine;
  }

  // --- What was entered already ---------------------------------------------
  const noted = (project, topic, request) => withDb(true, db => rows(db,
    'SELECT * FROM design_answers WHERE project = ? AND topic = ? AND request = ?', project, topic, request)[0] || null);
  const note = (project, topic, request, { decision, before, after, images = [] }) => withDb(true, db => inTransaction(db, () => {
    createTable(db);
    db.prepare(`INSERT OR REPLACE INTO design_answers (project, topic, request, decision, before, after, created_at, images)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(project, topic, request, decision, before, after, new Date(now()).toISOString(), images.length ? JSON.stringify(images) : null);
  }));
  const imagesOf = row => { try { return JSON.parse(row.images) || []; } catch { return []; } };
  function noteWritten(project, topic, request, version) {
    try {
      withDb(true, db => inTransaction(db, () => db.prepare('UPDATE design_answers SET written = 1, version = ? WHERE project = ? AND topic = ? AND request = ?')
        .run(version, project, topic, request)));
    } catch { /* logged; the text of the file says it too */ }
  }

  // The answer to somebody who only asks: nothing is written then, whatever is missing.
  const notEntered = (message = 'This request has entered nothing') => refusal(409, 'NOT_ENTERED', message);

  const decisionIn = (parsed, id) => parsed?.elements.find(element => element.id === id && element.kind === 'decision') || null;

  // Is the decision of this row in the file, or was it? One that somebody took out
  // again by going back to the text before does not count.
  function isEntered(row, state, parsed) {
    if (!row || state.revision === row.before) return false;
    return state.revision === row.after || Boolean(row.written) || Boolean(decisionIn(parsed, row.decision));
  }

  // What a repeated request may claim: nobody can tell a decision that was taken out
  // from one that has another heading now, so neither is called entered.
  function asItIs(parsed, id) {
    const decision = decisionIn(parsed, id);
    return decision ? { decision, warnings: [] } : { decision: null, warnings: ['The decision was entered before, but it was changed or removed since: the topic has none under that heading. Look at its decisions.'] };
  }

  // --- The topic --------------------------------------------------------------
  async function read(project, topicId) {
    await reader.ready();
    const { topic, state, version } = reader.lookNow(project, topicId, { patient: true });
    if (!topic) await reader.locate(project, topicId); // says what is wrong
    if (!topic || state.why) throw refusal(409, 'TOPIC_NOT_READABLE', `${state?.why || 'The file cannot be read.'} It can only be changed on disk`);
    const deadline = Date.now() + limit.readMs;
    const { content, parsed, notices } = await reader.read(state, topic.fileName, deadline);
    return { topic, state, version, content, parsed, notices, deadline };
  }

  /**
   * The text in which the chosen screenshots take the place of images of the design, and
   * what it says: `{ content, parsed }`. All of them or none.
   */
  async function exchange(project, topic, { content, parsed, deadline }, chosen, seen, shots) {
    const unusable = why => refusal(409, 'SCREENSHOT_NOT_USABLE', `${why}. Nothing was changed; look at the screenshots again`);
    const next = new Map(chosen.map(({ of, path }) => [of, path]));
    const newPath = written => next.get(topicPath(written) ?? '');
    const shownIn = files => new Set(files.map(({ path }) => topicPath(path)));
    const [anywhere, inText] = [shownIn(parsed.places.files), shownIn(parsed.places.files.filter(({ inDecision }) => !inDecision))];
    for (const { of, path } of chosen) {
      const shot = shots.find(known => known.path === path && known.of === of);
      if (!shot) throw unusable(`${path} is no screenshot of this deviation for the image ${of}, or not any more`);
      if (!anywhere.has(of)) throw unusable(`The topic does not show the image ${of} any more`);
      if (!inText.has(of)) throw unusable(`Only decisions of the topic still show the image ${of}, and they keep it`);
      const { problem, sha } = await screenshots.examine(project, path);
      if (problem) throw unusable(`The screenshot ${path} cannot be used: ${problem}`);
      if (shot.sha && sha !== shot.sha) throw unusable(`The file ${path} was replaced since the agent sent it`);
      if (sha !== seen.get(path)) throw unusable(`The file ${path} is not the image that was on screen`);
    }
    const { withImages, onlyImages } = await entries();
    const text = withImages(parsed, content, newPath);
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length > TOPIC_MAX_BYTES) throw refusal(413, TOO_LARGE.code, TOO_LARGE.message);
    const { parsed: after } = await reader.read({ bytes, revision: crypto.createHash('sha256').update(bytes).digest('hex') }, topic.fileName, deadline);
    if (!after || !onlyImages(parsed, after, newPath)) {
      throw refusal(409, 'ENTRY_NOT_POSSIBLE', 'The image cannot be replaced without changing other parts of this text. Nothing was changed; accept without the screenshot, or change the reference in the file yourself');
    }
    return { content: text, parsed: after };
  }

  /** The text with the decision, checked: `{ content, id }`. */
  async function compose(project, { topic, state, content: asItWas, parsed: before, notices, deadline }, answer) {
    const { entryFor, textsWith, onlyThat } = await entries();
    let [content, parsed] = [asItWas, before];
    if (!parsed) {
      throw refusal(409, 'TOPIC_NOT_INTERPRETED', `FlowBoard cannot enter a decision in a text it does not interpret. ${notices.at(-1) || ''}`.trim());
    }
    const mark = state.bytes.subarray(0, 3).equals(BOM) ? '\uFEFF' : '';
    if (!Buffer.from(mark + content, 'utf8').equals(state.bytes)) {
      throw refusal(409, 'TOPIC_NOT_TEXT', 'The file is not valid UTF-8, so FlowBoard cannot change it without changing the rest. Correct it first');
    }
    if (state.bytes.length > TOPIC_MAX_BYTES) throw refusal(413, TOO_LARGE.code, TOO_LARGE.message);
    if (answer.images?.length) ({ content, parsed } = await exchange(project, topic, { content, parsed, deadline }, answer.images, answer.seen, answer.screenshots));
    const entry = entryFor(parsed, content, { ...answer, date: new Date(now()).toISOString().slice(0, 10) }, /\r\n|\n|\r/.exec(content)?.[0]);
    if (!entry) throw refusal(404, 'POINT_NOT_FOUND', 'This point is not in the topic any more; read it again');
    for (const text of textsWith(parsed, content, entry)) {
      const bytes = Buffer.from(text.content, 'utf8');
      if (bytes.length + mark.length * 3 > TOPIC_MAX_BYTES) throw refusal(413, TOO_LARGE.code, TOO_LARGE.message);
      const revision = crypto.createHash('sha256').update(bytes).digest('hex');
      const { parsed: after } = await reader.read({ bytes, revision }, topic.fileName, deadline);
      if (after && onlyThat(parsed, after, { ...entry, id: text.id })) return { content: mark + text.content, id: text.id };
    }
    throw refusal(409, 'ENTRY_NOT_POSSIBLE', 'The decision cannot be entered without changing other parts of this text. Nothing was changed; write it in the file yourself');
  }

  /**
   * Enter the decision, unless this request has done so: `{ decision, version,
   * revision, warnings, repeated }`, for an acceptance with the `images` that were taken. `stillWanted` is asked right before the file is
   * written and throws if something else came first.
   */
  async function enter(project, topicId, request, answer, { expectedRevision, ask }, stillWanted = () => {}) {
    const found = await read(project, topicId);
    const { state, version, parsed } = found;
    const row = noted(project, topicId, request);
    if (isEntered(row, state, parsed)) {
      return { ...asItIs(parsed, row.decision), images: imagesOf(row), version: row.version || version, revision: state.revision, repeated: true };
    }
    if (ask) throw notEntered();
    if (typeof expectedRevision !== 'string' || !expectedRevision) {
      throw refusal(400, 'TOPIC_REVISION_REQUIRED', 'expectedRevision is required: the revision of the text the answer is about', { revision: state.revision, version });
    }
    if (expectedRevision !== state.revision) {
      throw refusal(409, 'TOPIC_REVISION_CONFLICT', 'The topic has changed since that revision; read it again', { revision: state.revision, version });
    }
    const { content, id } = await compose(project, found, answer);
    const bytes = Buffer.from(content, 'utf8');
    stillWanted();
    note(project, topicId, request, { decision: id, before: state.revision, after: crypto.createHash('sha256').update(bytes).digest('hex'), images: answer.images });
    const saved = await writer.updateTopic(project, topicId, { content, expectedRevision, editorial: Boolean(KINDS[answer.kind].editorial) });
    noteWritten(project, topicId, request, saved.version);
    const { parsed: now } = await reader.read({ bytes, revision: saved.revision }, found.topic.fileName, Date.now() + limit.readMs);
    return { decision: decisionIn(now, id) || { id, title: null }, images: answer.images || [], version: saved.version, revision: saved.revision, warnings: saved.warnings, repeated: false };
  }

  const said = ({ decision, version, revision, warnings, repeated }) => ({
    decision: decision && { id: decision.id, title: decision.title }, version, revision, warnings, ...(repeated ? { repeated } : {}),
  });

  // --- The task ---------------------------------------------------------------
  const requestOf = question => `question:${question}`;

  /** The question on a task, or the answer it has if that was this very request. */
  function questionFor(project, topicId, { kind, target, text }) {
    const deviation = tasks.deviation(project, target);
    if (deviation?.topic === topicId) return { deviation };
    const answered = deviation ? null : tasks.answerTo(target);
    const { design } = answered || {};
    if (design?.project === project && design.topic === topicId && design.answer === kind && (kind !== 'reopen' || design.reason === text)) return { design };
    if (answered) throw refusal(409, 'POINT_SETTLED', 'This deviation has been answered in another way meanwhile');
    throw refusal(404, 'POINT_NOT_FOUND', 'There is no such open deviation from this topic');
  }

  // `question` is asked in the same step, for an answer to something nobody had asked.
  function answerOnTask(project, { id, task, question = null }, message, design) {
    let written = null;
    try {
      inOneStep(tasks.databases(), limit.writeWaitMs, () => {
        const questionId = question ? tasks.comment(project, task.id, { kind: 'question', author: 'human', ...question }).id : id;
        written = tasks.comment(project, task.id, { kind: 'answer', questionId, author: 'human', message, design }).id;
      });
    } catch (error) {
      console.warn('[design] answer not saved:', error.message);
      // Of the two databases the first counts: what is in there is saved.
      let saved = false;
      try { saved = written !== null && tasks.isSaved(written); } catch { /* then it is not known */ }
      if (!saved) throw error;
    }
  }

  // An acceptance counts once. If somebody chose other images the first time, for example in
  // another window, those stay, and whoever asks now is told.
  function withImagesTaken(answer, taken, wanted) {
    const other = answer.repeated && !sameImages(taken, wanted)
      ? [`This deviation was accepted before, ${taken.length ? `with ${taken.length === 1 ? 'a new image' : `${taken.length} new images`} for the design` : 'without new images for the design'}. What was chosen now changed nothing.`] : [];
    return { ...answer, images: taken, warnings: [...answer.warnings, ...other] };
  }

  async function accept(project, topicId, { target, expectedRevision, ask, images, seen }) {
    const { deviation, design } = questionFor(project, topicId, { kind: 'accept', target });
    if (!deviation) {
      const { parsed, state } = await read(project, topicId);
      return withImagesTaken(said({ ...asItIs(parsed, design.decision?.id), version: design.version, revision: state.revision, repeated: true }), design.images || [], images);
    }
    const { task, version, element, scope, note: report } = deviation;
    const entered = await enter(project, topicId, requestOf(target), {
      kind: 'accept',
      images,
      seen,
      screenshots: deviation.screenshots,
      deviation: { task: task.sharesId ? null : task.id, title: task.title, version, element: scope === 'task' ? element : null, note: report },
    }, { expectedRevision, ask }, () => questionFor(project, topicId, { kind: 'accept', target }));
    const answer = withImagesTaken(said(entered), entered.images, images);

    // It took a moment: the task may be gone, or its question answered.
    const still = tasks.deviation(project, target);
    if (!still) {
      return { ...answer, warnings: [...answer.warnings, 'The decision is in the topic. The question on the task had been settled or deleted meanwhile, so nothing was added there.'] };
    }
    const { decision } = answer;
    const unfinished = () => refusal(503, 'ANSWER_NOT_SAVED', 'The decision is in the topic, but the answer was not saved on the task. Send the request again: nothing is entered twice',
      { decision, version: answer.version, revision: answer.revision });
    if (ask) throw unfinished();
    try {
      const where = nameReference({ topic: topicId, version: answer.version });
      const taken = answer.images.map(({ of, path }) => `\nIn the place of the image ${oneLine(of)} it has the screenshot ${oneLine(path)}.`).join('');
      answerOnTask(project, still, (decision
        ? `What this task built counts: the design has it as a decision now (${where}${decision.title ? `, “${decision.title}”` : ''}).`
        : `What this task built counts. The decision was entered in the design (${where}), but it was changed or removed there since.`) + taken,
        { project, topic: topicId, answer: 'accept', decision, version: answer.version, ...(answer.images.length ? { images: answer.images } : {}) });
    } catch {
      throw unfinished();
    }
    return { ...answer, task: tasks.get(project, still.task.id) };
  }

  async function reopen(project, topicId, { target, text, ask }) {
    const settled = () => questionFor(project, topicId, { kind: 'reopen', target, text });
    const { deviation: waiting } = settled();
    if (!waiting) return { repeated: true, warnings: [] };
    // Opening the task comes first, so it can be open without the reason.
    if (ask) throw notEntered(waiting.finished ? undefined : `The reason is not saved, but ${waiting.task.id} is open already`);
    const row = noted(project, topicId, requestOf(target));
    if (row) {
      // An acceptance that did not get as far as the task.
      const { state, parsed } = await read(project, topicId);
      if (isEntered(row, state, parsed) && decisionIn(parsed, row.decision)) {
        throw refusal(409, 'POINT_ENTERED', 'The topic says already that what was built counts. Accept it to finish that, or take the decision out of the topic first');
      }
    }
    const { deviation } = settled();
    if (!deviation) return { repeated: true, warnings: [] };
    const { task, keptClosed } = deviation;
    if (keptClosed) {
      throw refusal(409, 'TASK_NOT_REOPENABLE', keptClosed === 'trash'
        ? `${task.id} is in the trash. Restore it first, or accept what it built`
        : `${task.id} is archived together with its parent task. Restore that first, or accept what it built`);
    }
    return sendBack(project, topicId, deviation, text);
  }

  /** T-576: `target` is a finished task of the topic. What is wrong with the result was never asked. */
  async function rework(project, topicId, { target, text, ask }) {
    const { version } = await read(project, topicId);
    const task = tasks.get(project, target);
    if (!task || task.design?.topic !== topicId) throw refusal(404, 'POINT_NOT_FOUND', `${target} is no task of ${topicId}`);
    const before = tasks.sentBack(project, target);
    if (before && !before.project && before.topic === topicId && before.reason === text) return { repeated: true, warnings: [] };
    const finished = FINISHED.has(task.status);
    if (ask) throw notEntered(finished ? undefined : `What you wrote is not saved, but ${target} is open already`);
    const parent = task.parentId && tasks.get(project, task.parentId);
    if (task.trashedAt || (task.status === 'archived' && parent?.status === 'archived')) {
      throw refusal(409, 'TASK_NOT_REOPENABLE', `${target} is ${task.trashedAt ? 'in the trash' : 'archived together with its main task'}. Choose another task, or restore it first`);
    }
    return sendBack(project, topicId, {
      task, finished, version,
      question: {
        message: `The user looked at the result of the whole topic (${nameReference({ topic: topicId, version })}), and something is off.`,
        design: { project, topic: topicId, version, result: 'deviates', scope: 'topic', at: new Date(now()).toISOString() },
      },
    }, text);
  }

  function sendBack(project, topicId, deviation, text) {
    const { task, finished, version } = deviation;
    const about = nameReference({ topic: topicId, version });
    const message = `The design stays as it is (${about}).${finished ? ` This task goes back to work (${task.status} -> in-progress).` : ''}\n\nReason: ${text}`;
    if (finished) {
      try {
        tasks.reopen(project, task.id);
      } catch (error) {
        console.warn('[design] task not reopened:', error.message);
        throw refusal(503, 'TASK_NOT_REOPENED', `${task.id} could not be reopened, and nothing was answered. Send the request again`);
      }
    }
    try {
      answerOnTask(project, deviation, message, { project, topic: topicId, version, answer: 'reopen', reason: text });
    } catch {
      throw refusal(503, 'ANSWER_NOT_SAVED', `${finished ? `${task.id} is open again, but the` : 'The'} reason was not saved. Send the request again, or nobody will see it`);
    }
    const after = tasks.get(project, task.id);
    const parentUpdated = finished && after?.parentId ? tasks.parentOf(project, after.parentId) : null;
    return { reopened: finished, task: after, ...(parentUpdated ? { parentUpdated } : {}), warnings: [] };
  }

  // --- Requests ---------------------------------------------------------------
  const areImages = value => Array.isArray(value) && value.length <= IMAGES_MAX
    && value.every(entry => entry && ['of', 'path'].every(name => typeof entry[name] === 'string' && entry[name] !== '') && entry.of !== entry.path && /^[0-9a-f]{64}$/.test(entry.sha256))
    && ['of', 'path'].every(name => new Set(value.map(entry => entry[name])).size === value.length);

  async function understand(body) {
    const { kind, target, text, expectedRevision, ask = false, images = [] } = body && typeof body === 'object' ? body : {};
    if (!Object.hasOwn(KINDS, kind ?? '')) throw invalid('ANSWER_INVALID', `kind must be one of ${Object.keys(KINDS).join(', ')}`);
    const { onTask, text: needsText } = KINDS[kind];
    if (onTask ? !(Number.isSafeInteger(target) && target > 0) : typeof target !== 'string' || !target) {
      throw invalid('ANSWER_INVALID', onTask ? 'target must be the id of a deviation, a number' : `target must be the id of ${kind === 'rework' ? 'a task of the topic' : 'a question or an assumption'}`);
    }
    if (typeof ask !== 'boolean') throw invalid('ANSWER_INVALID', 'ask must be true or false');
    if (images !== null && !areImages(images)) throw invalid('ANSWER_INVALID', `images must be a list of up to ${IMAGES_MAX} { of, path, sha256 }: the image of the design, each named once, the screenshot that takes its place, and the checksum GET …/assets gave for the one that was looked at`);
    if (images?.length && kind !== 'accept') throw invalid('ANSWER_INVALID', `${kind} takes no images; they would be lost`);
    if (!needsText) {
      if (text !== undefined && text !== null && text !== '') throw invalid('ANSWER_INVALID', `${kind} takes no text; it would be lost`);
      return { kind, target, expectedRevision, ask, images: inOrder(images || []), seen: seenOf(images || []) };
    }
    const { saysSomething } = await entries();
    if (!saysSomething(text)) throw invalid('ANSWER_TEXT_REQUIRED', `text is required: ${{ reopen: 'the reason, for whoever works on the task next', rework: 'what is off, for whoever works on the task next' }[kind] || 'what was decided'}`);
    if (text.length > TEXT_MAX) throw invalid('ANSWER_TOO_LONG', `text is longer than ${TEXT_MAX} characters`);
    return { kind, target, text: text.trim(), expectedRevision, ask };
  }

  return {
    async answer(project, topicIdAsWritten, body) {
      const wanted = await understand(body);
      const { kind, target, text, expectedRevision } = wanted;
      const topicId = await reader.topicId(topicIdAsWritten);
      if (!topicId) throw refusal(404, 'TOPIC_NOT_FOUND', 'Topic not found');
      return inTurn(`${project}/${topicId}`, async () => {
        const done = { ok: true, id: topicId, kind };
        if (kind === 'accept') return { ...done, ...await accept(project, topicId, wanted) };
        if (kind === 'reopen') return { ...done, ...await reopen(project, topicId, wanted) };
        if (kind === 'rework') return { ...done, ...await rework(project, topicId, wanted) };
        const request = crypto.createHash('sha256').update(JSON.stringify([kind, target, text ?? null, expectedRevision ?? null])).digest('hex');
        return { ...done, ...said(await enter(project, topicId, request, { kind, target, text }, wanted)) };
      });
    },
  };
}

module.exports = { KINDS, TEXT_MAX, createDesignAnswers };
