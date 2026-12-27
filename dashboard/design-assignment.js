'use strict';

/**
 * T-543-5: the design topic in the assignment of an agent (task-assignment.js).
 *
 * Whoever takes a task over holds on to the version of the topic that was
 * handed out, so that the measure does not change while the work goes on. Taking
 * the text and holding on to its version happens in one step without yielding:
 * neither an edit of the topic, nor another reference, nor a second agent can
 * come between. What the text says is worked out after that, from that text.
 *
 * Nothing here may keep a task from being taken over or handed on. Every failure
 * becomes a notice in `warnings`, and nothing waits longer than LIMITS says.
 */

const path = require('node:path');
const { DESIGN_DIR, topicPath } = require('./design-files.js');
const { isPrototypePath } = require('./design-prototypes.js');

const LIMITS = Object.freeze({
  deliverMs: 2000,   // for interpreting the texts, from the moment they are taken
  imageMs: 300,      // of that, for looking at the images
  holdWaitMs: 1000,  // for a locked database when the version is noted
  screens: 100,      // images looked at
  screenChars: 16000,
  notices: 20,
});

const topicUrl = (apiBase, project, topic) => `${apiBase}/api/projects/${encodeURIComponent(project)}/design/${encodeURIComponent(topic)}`;

/**
 * What an assignment says about the topic when its text is not part of it.
 * @param {object} reference `design` of a public task
 */
function topicPointer(reference, { project, apiBase, warnings = ['The topic is not included here; read it at its url.'] }) {
  const { topic, version, element, pinned, inheritedFrom } = reference;
  return {
    topic,
    title: null,
    version,
    currentVersion: null,
    pinned,
    ...(element ? { element } : {}),
    warnings,
    changes: null,
    content: null,
    screens: [],
    prototypes: [],
    truncated: false,
    url: `${topicUrl(apiBase, project, topic)}${version ? `?version=${version}` : ''}`,
    ...(inheritedFrom ? { inheritedFrom } : {}),
  };
}

/**
 * Run `work` with all of `databases` locked for writing, waiting `ms` at most:
 * the whole server waits with it. All of it is written or nothing. The locks
 * come first, because a write that is refused for one would leave its connection
 * unable to finish later transactions.
 */
function inOneStep(databases, ms, work) {
  const until = performance.now() + ms;
  const usual = [];
  const open = [];
  try {
    for (const db of databases) {
      usual.push([db, db.prepare('PRAGMA busy_timeout').all()[0].timeout]);
      db.exec(`PRAGMA busy_timeout=${Math.max(1, Math.round(until - performance.now()))}`);
      db.exec('BEGIN IMMEDIATE');
      open.push(db);
    }
    work();
    while (open.length) {
      open[0].exec('COMMIT');
      open.shift();
    }
  } catch (error) {
    for (const db of open) try { db.exec('ROLLBACK'); } catch { /* SQLite has already done it */ }
    throw error;
  } finally {
    for (const [db, before] of usual) db.exec(`PRAGMA busy_timeout=${before}`);
  }
}

/**
 * @param {object} deps
 * @param {object} deps.reader from createDesignReader
 * @param {object} deps.versions from createDesignVersions
 * @param {(project: string) => boolean} deps.projectFound
 * @param {object} deps.tasks
 * @param {(project: string, id: string) => object|null} deps.tasks.get the public task
 * @param {(project: string, id: string, updates: object) => void} deps.tasks.update
 * @param {(project: string, id: string) => object|null} [deps.tasks.sentBack] why the
 *   user sent the task back that deviated from a topic, see hzl-service.js
 * @param {() => object[]} deps.tasks.databases the connections `update` writes with
 * @param {string} deps.apiBase
 * @param {object} [deps.limits] overrides for tests
 */
function createDesignAssignment({ reader, versions, projectFound, tasks, apiBase, limits = {} }) {
  const limit = { ...LIMITS, ...limits };

  /** A stored version, null if there is none, undefined if that is not known. */
  function storedVersion(project, topic, version, wait) {
    if (!wait.patient) return undefined; // waited in vain already
    try {
      return versions.get(project, topic, version);
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      wait.patient = false;
      return undefined;
    }
  }

  // The version is written with the task's own reference, also where the task
  // only showed that of its parent until now.
  function holdOn(project, taskId, { topic, element }, version) {
    const reference = { topic, version, ...(element ? { element } : {}), pinned: true };
    let begun = false;
    try {
      inOneStep(tasks.databases(), limit.holdWaitMs, () => {
        begun = true;
        tasks.update(project, taskId, { design: reference });
      });
    } catch (error) {
      // Taken back in the database, so what is kept in memory is read again.
      if (begun) tasks.update(project, taskId, {});
      throw error;
    }
    return reference;
  }

  /** Synchronous: the texts for one task as they are now, held on to if `hold`. */
  function takeOne(project, task, hold, wait) {
    let reference = task.design;
    const warnings = [];
    try {
      const looked = projectFound(project) ? reader.lookNow(project, reference.topic, wait) : null;
      const current = looked?.version ?? null;
      if (!looked?.topic && !current) {
        warnings.push(wait.patient
          ? `The project has no topic ${reference.topic}: there is neither a file nor a stored version of it.`
          : `There is no file of ${reference.topic}, and the stored versions cannot be reached at the moment.`);
        return { reference, warnings };
      }
      const { state } = looked;
      if (!looked.topic || state.why) {
        warnings.push(`${looked.topic ? state.why : `The file of ${reference.topic} is gone.`}${current ? ` The last version FlowBoard has is ${current}.` : ''}`);
      }
      if (state?.unversioned) warnings.push(`Which version of ${reference.topic} is the current one is not known at the moment: the stored versions cannot be reached.`);

      const newest = state && !state.why ? state : current && storedVersion(project, looked.id, current, wait);
      const { version: known, pinned } = reference;
      const older = known && known !== current ? storedVersion(project, looked.id, known, wait) : null;

      let [text, textVersion] = [newest, current];
      if (pinned && known !== current) {
        if (older || !newest) [text, textVersion] = [older, known];
        else {
          warnings.push(`This task holds on to version ${known} of ${reference.topic}, but the text of that version ${older === null ? 'is not there any more' : 'cannot be read at the moment'}. This is the current text.`);
        }
      } else if (hold && !pinned) {
        if (current && newest) {
          try {
            reference = holdOn(project, task.id, reference, current);
          } catch (error) {
            console.warn('[design] version not held:', error.message);
            warnings.push(`FlowBoard could not note that this task holds on to version ${current}. Claim the task again to have it noted.`);
          }
        } else warnings.push('FlowBoard holds on to no version for this task yet. Claim the task again later to have it noted.');
      }
      const differs = known && current && known !== current;
      if (differs && !(older && newest)) warnings.push(`What changed between version ${known} and version ${current} cannot be shown.`);
      return {
        reference, warnings, looked, text, textVersion, current,
        version: pinned ? known : current ?? known,
        changed: differs && older && newest ? { from: known, to: current, before: older, after: newest } : null,
      };
    } catch (error) {
      console.warn('[design] topic not taken:', error.message);
      return { reference, warnings: [`${reference.topic} could not be read; read it at its url.`] };
    }
  }

  // The images, and the prototypes: of these only name, place and size, and no address,
  // because no agent should read one as a whole (T-543-24, ADR-0052).
  async function screensOf(project, { looked, text }, parsed, base, waitMs, warnings) {
    const all = parsed.elements.flatMap(({ title, references }) => references
      .filter(reference => reference.kind === 'image' || (reference.kind === 'file' && isPrototypePath(topicPath(reference.path) || ''))).map(reference => ({ title, written: reference.path })));
    const considered = all.slice(0, limit.screens);
    if (!considered.length) return { screens: [], prototypes: [] };
    const { quote } = await import('./design-format.mjs');
    const { shortTitle } = await import('./design-shorten.mjs');
    const { files, prototypes: known, notices } = await reader.imagesAt(looked, text, considered.map(image => image.written), waitMs);
    const screens = [];
    const prototypes = [];
    let chars = 0;
    let more = all.length - files.length; // too many, or no time was left for them
    files.forEach(({ state, path: relative }, i) => {
      const { title, written } = considered[i];
      const isPrototype = isPrototypePath(relative);
      if (state !== 'ok') {
        warnings.push(`The ${isPrototype ? 'prototype' : 'image'} ${quote(written)} of ${quote(title)} ${state === 'outside' ? 'lies outside design/ and is not given' : 'does not exist'}.`);
        return;
      }
      const entry = {
        title: shortTitle(title),
        file: `${DESIGN_DIR}/${relative}`,
        path: path.resolve(looked.scanned.projectDir, DESIGN_DIR, relative),
        ...(isPrototype ? { size: known.find(prototype => prototype.path === relative)?.size ?? null }
          : { url: `${base}/assets?path=${encodeURIComponent(relative)}` }),
      };
      chars += Object.values(entry).join('').length;
      if (chars > limit.screenChars) more += 1;
      else (isPrototype ? prototypes : screens).push(entry);
    });
    warnings.push(...notices);
    if (more) warnings.push(`${more} more images are not listed; the elements of the topic name them.`);
    return { screens, prototypes };
  }

  // T-543-17: the reason is what the next work is about, whatever topic the task has now.
  function sentBackWith(project, taskId) {
    try {
      const sentBack = tasks.sentBack?.(project, taskId);
      return sentBack ? { sentBack } : {};
    } catch (error) {
      console.warn('[design] reason not read:', error.message);
      return {};
    }
  }

  /** What was taken, in the form of the assignment. */
  async function describe(project, taken, deadline) {
    const { reference, looked, text, textVersion, changed } = taken;
    const pointer = {
      ...topicPointer(reference, { project, apiBase, warnings: [...taken.warnings] }),
      version: taken.version ?? reference.version,
      currentVersion: taken.current ?? null,
    };
    const { warnings } = pointer;
    if (!text) return pointer;

    const { shortTitle, shortenTopic, shortenChanges } = await import('./design-shorten.mjs');
    const base = topicUrl(apiBase, project, looked.id);
    const name = looked.topic?.fileName || looked.id;
    const readings = new Map();
    const read = row => {
      if (!readings.has(row.revision)) readings.set(row.revision, reader.read(row, name, deadline));
      return readings.get(row.revision);
    };

    const { content, parsed, notices } = await read(text);
    warnings.push(...notices);
    let { element } = reference;
    if (element && parsed && !parsed.elements.some(item => item.id === element)) {
      const { quote } = await import('./design-format.mjs');
      warnings.push(`There is no element ${quote(element)} in this text any more, so the reference is to the whole topic.`);
      element = undefined;
    } else if (element && !parsed) warnings.push('Whether the element of the reference is in this text could not be checked.');

    let changes = null;
    if (changed) {
      const { diffTopics, whole } = await import('./design-changes.mjs');
      const [before, after] = [await read(changed.before), await read(changed.after)];
      // Texts that were not interpreted can be large, and are not looked through here.
      const difference = before.parsed && after.parsed ? diffTopics(before, after)
        : { changes: whole(before, after), notices: ['A version could not be interpreted, so the change is shown for the whole topic.'] };
      if (difference.changes.length) {
        const url = `${base}/changes?from=${changed.from}&to=${changed.to}`;
        const { entries, omitted, truncated } = shortenChanges(difference.changes, { element, url });
        const about = [...difference.notices];
        if (omitted) about.push(`${omitted} more changes are left out here. All of them: GET ${url}`);
        changes = { from: changed.from, to: changed.to, entries, warnings: about, truncated, url };
      }
    }

    // The address of exactly this text, as far as it has a number.
    const url = textVersion ? `${base}?version=${textVersion}` : base;
    const shown = parsed ? await screensOf(project, taken, parsed, base, Math.min(limit.imageMs, Math.max(0, deadline - Date.now())), warnings) : {};
    if (!parsed) warnings.push('The images of this topic are not listed, because its text is not interpreted.');
    // Mistakes in the format, such as an image that is no reference. They come
    // last, so that the limit leaves out these first.
    const { items, dropped } = parsed?.notices || { items: [], dropped: 0 };
    warnings.push(...[...items].sort((a, b) => (a.line || 0) - (b.line || 0)).map(({ line, message }) => (line ? `Line ${line}: ${message}` : message)));
    const unlisted = warnings.splice(limit.notices).length + dropped;
    if (unlisted) warnings.push(`${unlisted} more notices are not listed.`);
    return {
      ...pointer,
      title: shortTitle(parsed?.title || looked.topic?.name || looked.id),
      changes,
      ...shortenTopic({ content, parsed }, { element, url }),
      ...shown,
      url,
    };
  }

  async function deliver(project, taken, deadline) {
    try {
      return await describe(project, taken, deadline);
    } catch (error) {
      console.warn('[design] topic not delivered:', error.message);
      return topicPointer(taken.reference, { project, apiBase, warnings: [...taken.warnings, 'The topic could not be prepared; read it at its url.'] });
    }
  }

  return {
    /** Resolves once `take` can be used, also if it never can. */
    ready: () => reader.ready().catch(error => console.warn('[design] not loaded:', error.message)),

    /**
     * Take the topic of a task, and that of its parent if it is another one.
     * Synchronous: call it in the same step as what gives the task to an agent.
     * @param {{ hold: boolean }} options hold: an agent takes the task over now
     * @returns {{ reference: object|null, addTo: (assignment: object) => Promise<object> }}
     *   `reference`: `design` of the task from now on; `addTo` never rejects
     */
    take(project, taskId, { hold }) {
      const deadline = Date.now() + limit.deliverMs;
      const wait = { patient: true };
      const task = tasks.get(project, taskId);
      const parent = task?.parentId ? tasks.get(project, task.parentId) : null;
      const own = task?.design ? takeOne(project, task, hold, wait) : null;
      const sentBack = task ? sentBackWith(project, taskId) : null;
      const other = parent?.design && parent.design.topic !== task.design?.topic ? takeOne(project, parent, false, wait) : null;
      return {
        reference: own?.reference ?? null,
        async addTo(assignment) {
          const [design, ofParent] = await Promise.all([own, other].map(taken => taken && deliver(project, taken, deadline)));
          return {
            ...assignment,
            design,
            ...sentBack,
            parent: assignment.parent && ofParent ? { ...assignment.parent, design: ofParent } : assignment.parent,
          };
        },
      };
    },
  };
}

module.exports = { LIMITS, createDesignAssignment, inOneStep, topicPointer };
