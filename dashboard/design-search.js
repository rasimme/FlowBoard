'use strict';

/**
 * T-543-11: finds design topics by title, goal and the headings of their
 * elements, for GET /api/search. What a search needs of each topic is kept in
 * memory. A search only asks the disk which files are new or changed, and only
 * those are read, in the parser process and one after the other. A search
 * waits briefly for that and otherwise answers with what is known so far.
 *
 * Reading for the index records no version: nobody has looked at the text.
 */

const { matchScore, parseQuery, words } = require('./smart-search.js');
const { stampOf } = require('./design-stamp.js');

const LIMITS = Object.freeze({
  waitMs: 400,              // a search waits this long for changed topics
  sliceMs: 10,              // other requests are answered at least this often
  retryMs: 60 * 1000,       // a text that could not be interpreted is tried again
  goalChars: 1000,          // of a goal, for searching
  headingChars: 200,        // of one heading
  headingsChars: 64 * 1024, // of all headings of one topic
  results: 10,
});
const SNIPPET = 140;

/** Text of a topic for one line: no control characters, none that change the direction. */
const plain = text => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\s]+/gu, ' ').trim();

// A goal is Markdown; a line of results shows its words.
const withoutMarkup = text => text.replace(/!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1').replace(/[*`~]+|(?<!\w)_+|_+(?!\w)/g, '');

const field = text => {
  const lower = text.toLowerCase();
  return { lower, words: words(lower) };
};

/**
 * @param {object} deps
 * @param {object} deps.reader from createDesignReader
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignSearch({ reader, limits = {} }) {
  const limit = { ...LIMITS, ...limits };
  const projects = new Map(); // name -> Map(topic id -> entry)
  let running = null;

  function entryOf(topic, stamp, outline) {
    const title = plain(outline.title).slice(0, limit.headingChars);
    const goal = plain(withoutMarkup(outline.goal.slice(0, limit.goalChars)));
    const elements = [];
    let room = limit.headingsChars;
    for (const element of outline.elements) {
      const heading = plain(element.title).slice(0, limit.headingChars);
      room -= heading.length;
      if (room < 0) break;
      if (heading) elements.push({ id: element.id, title: heading, field: field(heading) });
    }
    return {
      id: topic.id, title, goal, elements, stamp, file: topic.file,
      titleField: field(title), goalField: field(goal),
      retryAt: outline.interpreted ? Infinity : Date.now() + limit.retryMs,
    };
  }

  async function update(names) {
    let since = Date.now();
    const breathe = async () => {
      if (Date.now() - since < limit.sliceMs) return;
      await new Promise(resolve => setImmediate(resolve));
      since = Date.now();
    };
    for (const name of names) {
      await breathe();
      const scanned = await reader.scan(name);
      const known = projects.get(name) || new Map();
      projects.set(name, known);
      for (const id of known.keys()) if (!scanned.topics.has(id)) known.delete(id);
      for (const topic of scanned.topics.values()) {
        await breathe();
        const before = known.get(topic.id);
        // Taken before the text is read: a change in between is found next time.
        const stamp = stampOf(`${scanned.projectDir}/${topic.file}`);
        if (before?.stamp === stamp && before.file === topic.file && Date.now() < before.retryAt) continue;
        known.set(topic.id, entryOf(topic, stamp, await reader.outline(scanned, topic)));
      }
    }
  }

  // One run at a time. A search that comes while one is on its way waits for the
  // next, which it shares with every other one that does: the first may have
  // passed the file already that was changed just before the question.
  let next = null;
  function refresh(names) {
    const start = () => {
      const run = update(names).catch(error => console.warn('[design] topics not indexed:', error.message))
        .finally(() => { if (running === run) running = null; });
      return (running = run);
    };
    if (!running) return start();
    return (next ||= running.then(() => { next = null; return start(); }));
  }

  function match(entry, tokens) {
    let score = 0;
    let inTitle = true;
    const best = new Map(); // element -> score
    for (const token of tokens) {
      const title = matchScore(entry.titleField, token, 100);
      let found = Math.max(title, matchScore(entry.goalField, token, 40));
      if (!title) inTitle = false;
      for (const element of entry.elements) {
        const value = matchScore(element.field, token, 60);
        if (!value) continue;
        best.set(element, (best.get(element) || 0) + value);
        found = Math.max(found, value);
      }
      if (!found) return null;
      score += found;
    }
    let element = null;
    if (!inTitle) for (const [candidate, value] of best) if (!element || value > best.get(element)) element = candidate;
    return { score, element };
  }

  return {
    /**
     * `{ topics, pending }`; `pending` says that not every topic was read yet.
     * @param {string} raw what was typed; filters that only tasks have match no topic
     * @param {object} options
     * @param {string[]} options.projects the projects that can be found
     * @param {string} [options.project] only this one
     */
    async search(raw, { projects: names, project }) {
      const { text, filters } = parseQuery(raw);
      const tokens = [...new Set(text.toLowerCase().split(/\s+/).filter(Boolean))];
      const inScope = names.filter(name => (!project || name === project)
        && (!filters.project || name.toLowerCase() === filters.project.toLowerCase()));
      if (!tokens.length || filters.status.length || filters.agent || filters.is.length || filters.hasSpec) return { topics: [], pending: false };

      // All projects, so that a change of the scope finds the others ready.
      for (const name of projects.keys()) if (!names.includes(name)) projects.delete(name);
      let timer;
      const late = new Promise(resolve => { timer = setTimeout(resolve, limit.waitMs, true); });
      const pending = await Promise.race([refresh(names).then(() => false), late]);
      clearTimeout(timer);

      const wantedId = await reader.topicId(text.toUpperCase());
      const found = [];
      let since = Date.now();
      for (const name of inScope) {
        for (const entry of projects.get(name)?.values() || []) {
          if (Date.now() - since >= limit.sliceMs) {
            await new Promise(resolve => setImmediate(resolve));
            since = Date.now();
          }
          const exact = entry.id === wantedId;
          const hit = exact ? { score: 1000, element: null } : match(entry, tokens);
          if (hit) found.push({ project: name, entry, exact, ...hit });
        }
      }
      found.sort((a, b) => b.score - a.score || a.project.localeCompare(b.project) || a.entry.id.localeCompare(b.entry.id, 'en', { numeric: true }));
      return {
        topics: found.slice(0, limit.results).map(({ project: name, entry, exact, element }) => ({
          project: name,
          id: entry.id,
          title: entry.title,
          goal: entry.goal.length > SNIPPET ? `${entry.goal.slice(0, SNIPPET).trimEnd()}…` : entry.goal,
          element: element && { id: element.id, title: element.title },
          exact,
        })),
        pending,
      };
    },
  };
}

module.exports = { LIMITS, createDesignSearch };
