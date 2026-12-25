'use strict';

/**
 * T-543-4: the reference from a task to a design topic. It lies in the metadata
 * of the task as `design: { topic, version, element?, pinned }` and is never the
 * spec link (ADR-0049). Only a task's own reference is stored; a subtask without
 * one shows that of its parent.
 *
 * Three parts: the stored value as pure functions, an index that answers what
 * design-versions.js asks about tasks, and reading `design` from a request. The
 * last one never refuses: what cannot be used is named in `warnings`.
 */

// How long a request waits for a topic to be interpreted, to check an element.
const CHECK_MS = 5000;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isVersion = value => Number.isSafeInteger(value) && value > 0;

// ---------------------------------------------------------------------------
// The stored value
// ---------------------------------------------------------------------------

/**
 * A task's own reference as stored, or null. `version` is null if it could not
 * be read when the reference was made. `pinned` says that the version was fixed
 * when an agent took the task over; nothing here sets it.
 */
function ownReference(value) {
  if (!isObject(value) || typeof value.topic !== 'string' || !value.topic) return null;
  return {
    topic: value.topic,
    version: isVersion(value.version) ? value.version : null,
    ...(typeof value.element === 'string' && value.element ? { element: value.element } : {}),
    pinned: value.pinned === true,
  };
}

/** The same reference for another task, which nobody has taken over yet. */
function copyReference(reference) {
  const own = ownReference(reference);
  return own && { ...own, pinned: false };
}

/** What a task shows: its own reference, or the parent's with `inheritedFrom`. */
function visibleReference(own, parent) {
  if (own) return ownReference(own);
  const inherited = parent && copyReference(parent.design);
  return inherited ? { ...inherited, inheritedFrom: parent.id } : null;
}

/**
 * `design` for a metadata patch. Patches are merged field by field, so whatever
 * the old reference has and the new one does not is removed by name.
 */
function referencePatch(old, reference) {
  if (!reference) return undefined;
  const gone = Object.fromEntries(Object.keys(isObject(old) ? old : {}).map(key => [key, undefined]));
  return { ...gone, ...ownReference(reference) };
}

/** For a comment in the history of a task. */
const nameReference = ({ topic, version, element }) => [
  topic, version && `version ${version}`, element && `element "${element}"`,
].filter(Boolean).join(', ');

// ---------------------------------------------------------------------------
// What the versions of topics ask about tasks
// ---------------------------------------------------------------------------

/**
 * Which versions the tasks of all projects refer to, kept beside the task cache:
 * the versions ask on every text they record, so no answer may depend on the
 * number of tasks. `questions` is the taskReferences of design-versions.js.
 */
function createReferenceIndex() {
  const projects = new Map();   // project -> topic -> version -> number of tasks
  const places = new Map();     // task -> [project, topic, version]

  function remove(task) {
    const place = places.get(task);
    if (!place) return;
    places.delete(task);
    const [project, topic, version] = place;
    const topics = projects.get(project);
    const counts = topics.get(topic);
    if (counts.get(version) > 1) { counts.set(version, counts.get(version) - 1); return; }
    counts.delete(version);
    if (!counts.size) topics.delete(topic);
    if (!topics.size) projects.delete(project);
  }

  return {
    /** Record what `task` (its id in the database) refers to now. */
    set(task, project, value) {
      remove(task);
      const own = ownReference(value);
      if (!own) return;
      const { topic, version } = own;
      if (!projects.has(project)) projects.set(project, new Map());
      const topics = projects.get(project);
      if (!topics.has(topic)) topics.set(topic, new Map());
      const counts = topics.get(topic);
      counts.set(version, (counts.get(version) || 0) + 1);
      places.set(task, [project, topic, version]);
    },
    remove,
    clear() { projects.clear(); places.clear(); },
    questions: Object.freeze({
      topicIds: project => [...(projects.get(project)?.keys() || [])],
      highestVersion: (project, topic) => Math.max(0, ...(projects.get(project)?.get(topic)?.keys() || [])),
      holdsVersion: (project, topic, version) => projects.get(project)?.get(topic)?.has(version) || false,
    }),
  };
}

// ---------------------------------------------------------------------------
// `design` in a request
// ---------------------------------------------------------------------------

const NOT_USED = 'design was not used';

/**
 * @param {object} deps
 * @param {object} deps.reader from createDesignReader: the version a topic has
 *   now comes from here, so that an edit nobody has read yet counts
 * @param {object} deps.versions from createDesignVersions
 * @param {(project: string) => boolean} deps.projectFound
 */
function createReferenceRequests({ reader, versions, projectFound, checkMs = CHECK_MS }) {
  /**
   * Read one `design`. What the task refers to at the moment may change until it
   * is written, so the version is only settled then. `before` is a first look
   * at it, to know which version an element has to be in.
   */
  async function prepare(project, value, before, { identify, deadline }) {
    if (value === null) return { remove: true, warnings: [] };
    const unusable = why => ({ warnings: [`${NOT_USED}: ${why}.`] });
    const { normalizeTopicId, quote } = await import('./design-format.mjs');
    if (!isObject(value)) return unusable('it must be { topic, version?, element? }, or null to remove the reference');
    if (typeof value.topic !== 'string' || !normalizeTopicId(value.topic)) return unusable('topic must be the id of a design topic, such as D-001');

    const found = await identify(value.topic);
    if (!found) return unusable(`the project has no topic ${quote(value.topic)}`);
    const { id: topic, version: current } = found;
    const prepared = { topic, current, given: null, warnings: [] };
    const warn = text => prepared.warnings.push(text);
    if (found.gone) warn(`The file of ${topic} is gone; only its stored versions are left.`);

    const { version, element } = value;
    const inUse = () => ` The task refers to ${topic} without it.`;
    if (version !== undefined && version !== null) {
      prepared.asked = true;
      if (!isVersion(version)) warn('design.version must be the number of a version, such as 3; it was not used.');
      else {
        try {
          if (version === current || versions.get(project, topic, version)) prepared.given = version;
          else warn(`${topic} has no version ${version}; it was not used.`);
        } catch (error) {
          if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
          warn(`Whether ${topic} has a version ${version} cannot be checked at the moment; it was not used.`);
        }
      }
    }

    if (element !== undefined && element !== null) {
      const target = settleVersion(prepared, before);
      if (typeof element !== 'string' || !element) warn(`design.element must be the id of an element.${inUse()}`);
      else {
        const ids = target && await elementIds(project, topic, target, deadline);
        if (ids?.has(element)) prepared.element = element;
        else if (ids) warn(`${topic} has no element ${quote(element)} in version ${target}.${inUse()}`);
        else {
          // Not a reason to lose an element the task already refers to.
          prepared.unchecked = { element, warning: `Whether ${topic} has an element ${quote(element)} cannot be checked at the moment.${inUse()}` };
        }
      }
    }
    return prepared;
  }

  /** The ids, or null if they are not known in time. */
  async function elementIds(project, topic, version, deadline) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), null); });
    try {
      return await Promise.race([reader.elementIds(project, topic, version), late]);
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') console.warn('[design] elements not checked:', error.message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // The version a task gets: a stored one that was asked for, or, as long as
  // the topic stays the same and none is asked for, the one it has.
  function settleVersion({ topic, given, asked, current }, before) {
    if (given) return given;
    const kept = before?.topic === topic ? before.version : null;
    return (asked ? current ?? kept : kept ?? current) ?? null;
  }

  /** Synchronous, right before the task is written. */
  function settle(prepared, before) {
    const { topic, unchecked } = prepared;
    const warnings = [...prepared.warnings];
    if (prepared.remove) return { fields: { design: null }, warnings };
    if (!topic) return { fields: {}, warnings };
    const version = settleVersion(prepared, before);
    if (!version) warnings.push(`The version of ${topic} is not known at the moment, and the reference was saved without one. Send design again later to add it.`);
    let { element } = prepared;
    if (unchecked) {
      if (before?.topic === topic && before.element === unchecked.element) element = unchecked.element;
      else warnings.push(unchecked.warning);
    }
    return { fields: { design: { topic, version, ...(element ? { element } : {}), pinned: false } }, warnings };
  }

  // The tasks in a body: itself, or a parent with its subtasks. A batch of the
  // wrong form is refused by the route and not read here.
  function tasksIn(body) {
    if (!isObject(body)) return [];
    if (!Object.hasOwn(body, 'parent')) return [[body, '']];
    const { parent, subtasks } = body;
    if (!Array.isArray(subtasks) || subtasks.length > 50) return [];
    return [[parent, 'Parent: '], ...subtasks.map((task, i) => [task, `Subtask ${i + 1}: `])].filter(([task]) => isObject(task));
  }

  /**
   * Middleware for the routes that create and change tasks. Topics are read
   * here, before the route starts, so that the route itself does not yield.
   * It leaves on `req.taskDesign`:
   *   fields(task, before)  what the route passes on for this part of the body:
   *                         `{}`, `{ design: null }` or `{ design: {…} }`
   *   answer()              `{ warnings }` if the body had a `design`, else `{}`
   * @param {(req: object) => object|null} [currentOf] what the task shows now
   */
  const fromBody = (currentOf = () => null) => async (req, _res, next) => {
    const project = req.params.name;
    const read = new Map();
    const warnings = [];
    const known = new Map();
    const identify = topic => {
      if (!known.has(topic)) known.set(topic, projectFound(project) ? reader.identify(project, topic) : Promise.resolve(null));
      return known.get(topic);
    };
    const options = { identify, deadline: Date.now() + checkMs };
    for (const [task, label] of tasksIn(req.body)) {
      if (!Object.hasOwn(task, 'design')) continue;
      let prepared;
      try {
        prepared = await prepare(project, task.design, currentOf(req), options);
      } catch (error) {
        console.warn('[design] reference not read:', error.message);
        prepared = { warnings: [`${NOT_USED}: the topic could not be read; try again.`] };
      }
      read.set(task, { prepared, label });
    }
    req.taskDesign = {
      fields(task, before = null) {
        if (!read.has(task)) return {};
        const { prepared, label } = read.get(task);
        const settled = settle(prepared, before);
        warnings.push(...settled.warnings.map(text => label + text));
        return settled.fields;
      },
      answer: () => (read.size ? { warnings } : {}),
    };
    next();
  };

  return { fromBody };
}

module.exports = {
  copyReference, createReferenceIndex, createReferenceRequests, nameReference, ownReference, referencePatch, visibleReference,
};
