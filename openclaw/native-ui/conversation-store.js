/**
 * What FlowBoard says about a conversation, once for all that shows it (T-577-2): the view beside
 * the chat and the small sign above it. One small answer says what there is and whether the design
 * topics are other ones now; only then those are read again.
 *
 * Nothing is asked while nobody can see it: a watcher that is hidden does not count, and neither
 * does a page in the background. Then a change event of the plugin brings a new look at once, and
 * a slow one with an ETag finds what nobody announces, such as an edit of a design file.
 *
 * Every conversation has its own state, so none ever shows what belongs to another one.
 */

/** Between two looks, in milliseconds: with the view open, and with only the sign. */
export const LOOK_AFTER_MS = Object.freeze({ view: 10000, sign: 30000 });
const KEPT = 20; // conversations whose last answer is still there on coming back
const AGAIN_AFTER_MS = 3000; // the server was not done with reading all topics
const AGAIN_AT_MOST = 5;

/** `place` is the item somebody was at, see placeAmong. */
const EMPTY = Object.freeze({ view: null, design: null, problem: null, designProblem: null });

/**
 * @param {object} deps
 *   readView(query, etag) -> { data, etag } | { unchanged: true } | { error }
 *   readTopics(project, since) -> { data } | { error }
 *   live       { subscribe(listener), focus(project) }, see utils/liveUpdates.js
 *   onAnswered (listener) => unsubscribe: hears the project in which something was settled
 *   isHidden, onVisible: whether the page is in the background, and when that changes
 *   today      () => the beginning of this day
 */
export function createConversations({ readView, readTopics, live, onAnswered = () => () => {}, isHidden = () => false, onVisible = () => () => {}, today = () => null, timers = globalThis }) {
  const known = new Map();

  function open({ agentId, sessionKey }) {
    let state = EMPTY;
    let etag = null;
    let read = null; // what the topics were read for: project, stamp and day
    let busy = null;
    let again = false; // something happened while it was busy
    let anew = false; // and the topics have to be read, whatever the stamp says
    let timer = null;
    let retries = 0;
    let stops = null;
    const watchers = new Map(); // listener -> what it is

    const change = (next) => {
      state = Object.freeze({ ...state, ...next });
      watchers.forEach((what, listener) => listener());
    };
    const isWatched = () => watchers.size > 0 && !isHidden();
    const pace = () => ([...watchers.values()].includes('view') ? LOOK_AFTER_MS.view : LOOK_AFTER_MS.sign);

    async function readAll() {
      const answer = await readView({ agentId, sessionKey }, etag);
      if (answer.error) {
        change({ problem: answer.error });
        return;
      }
      if (!answer.unchanged) etag = answer.etag || null;
      const view = answer.unchanged ? state.view : answer.data;
      const { project, designStamp = null } = view;
      const wanted = JSON.stringify([project, designStamp, today()]);
      // Those of another project are gone at once.
      const kept = state.view?.project === project ? state.design : null;
      if (view !== state.view || state.problem) change({ view, problem: null, design: project && designStamp !== null ? kept : { topics: [] } });
      if (!project || designStamp === null) {
        read = null;
        if (state.designProblem) change({ designProblem: null });
        live?.focus?.(project);
        return;
      }
      live?.focus?.(project);
      if (wanted === read && !anew) return;
      anew = false;
      const topics = await readTopics(project, today());
      if (topics.error) {
        read = null;
        change({ designProblem: topics.error });
        return;
      }
      const unread = topics.data.topics.some(({ interpreted }) => !interpreted);
      retries = unread ? retries + 1 : 0;
      read = unread && retries <= AGAIN_AT_MOST ? null : wanted;
      change({ design: topics.data, designProblem: null });
    }

    function schedule() {
      timers.clearTimeout(timer);
      timer = isWatched() ? timers.setTimeout(look, state.design && read === null && retries ? AGAIN_AFTER_MS : pace()) : null;
    }
    /** Looks now, or right after the look that is on its way. */
    function look() {
      timers.clearTimeout(timer);
      if (!isWatched()) return;
      if (busy) {
        again = true;
        return;
      }
      again = false;
      busy = readAll().catch(error => change({ problem: { message: error?.message || 'FlowBoard cannot be reached.' } })).then(() => {
        busy = null;
        if (again) look();
        else schedule();
      });
    }
    function begin() {
      stops = [
        live?.subscribe?.(({ project } = {}) => { if (!project || !state.view || project === state.view.project) look(); }),
        onAnswered((project) => {
          if (project !== state.view?.project) return;
          anew = true;
          look();
        }),
        onVisible(look),
      ];
      look();
    }
    function end() {
      timers.clearTimeout(timer);
      timer = null;
      stops?.forEach(stop => stop?.());
      stops = null;
      live?.focus?.(null);
    }

    return {
      get: () => state,
      place: null,
      /** As somebody asks for it, such as after an error. */
      reload() {
        anew = true;
        look();
      },
      /** `what` is `view` or `sign`. Only while it can be seen: whoever is hidden leaves. */
      watch(listener, what) {
        const slower = watchers.size > 0 && pace() !== LOOK_AFTER_MS[what];
        watchers.set(listener, what);
        if (!stops) begin();
        else if (slower && !busy) look();
        return () => {
          watchers.delete(listener);
          if (!watchers.size && stops) end();
        };
      },
    };
  }

  /** The one for this conversation: the same as long as it is among the last ones. */
  return function conversationOf(session) {
    const id = JSON.stringify([session.agentId || null, session.sessionKey || null]);
    const found = known.get(id) || open(session);
    known.delete(id);
    known.set(id, found);
    if (known.size > KEPT) known.delete(known.keys().next().value);
    return found;
  };
}
