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

// How long a request waits for topics to be interpreted, to check elements.
const CHECK_MS = 5000;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isVersion = value => Number.isSafeInteger(value) && value > 0;

// ---------------------------------------------------------------------------
// The stored value
// ---------------------------------------------------------------------------

/**
 * A task's own reference as stored, or null. `version` is null if it could not
 * be read when the reference was made. `pinned` says that an agent took the task
 * over and holds on to this version (design-assignment.js); without a version
 * there is nothing to hold on to.
 */
function ownReference(value) {
  if (!isObject(value) || typeof value.topic !== 'string' || !value.topic) return null;
  return {
    topic: value.topic,
    version: isVersion(value.version) ? value.version : null,
    ...(typeof value.element === 'string' && value.element ? { element: value.element } : {}),
    pinned: value.pinned === true && isVersion(value.version),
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
 * Which versions the tasks of all projects refer to, or were compared with when
 * they were completed (T-543-7), kept beside the task cache: the versions ask on
 * every text they record, so no answer may depend on the number of tasks.
 * `questions` is the taskReferences of design-versions.js.
 */
function createReferenceIndex() {
  const projects = new Map();   // project -> topic -> version -> number of tasks
  const places = new Map();     // task -> [[project, topic, version], …]

  function remove(task) {
    const all = places.get(task) || [];
    places.delete(task);
    all.forEach(leave);
  }

  function leave([project, topic, version]) {
    const topics = projects.get(project);
    const counts = topics.get(topic);
    if (counts.get(version) > 1) { counts.set(version, counts.get(version) - 1); return; }
    counts.delete(version);
    if (!counts.size) topics.delete(topic);
    if (!topics.size) projects.delete(project);
  }

  function enter([project, topic, version]) {
    if (!projects.has(project)) projects.set(project, new Map());
    const topics = projects.get(project);
    if (!topics.has(topic)) topics.set(topic, new Map());
    const counts = topics.get(topic);
    counts.set(version, (counts.get(version) || 0) + 1);
  }

  return {
    /**
     * Record what `task` (its id in the database) refers to now. `check`: its
     * result on a topic, `{ topic, version }` as far as this index is concerned.
     */
    set(task, project, value, check = null) {
      remove(task);
      const own = ownReference(value);
      const all = [own, check].filter(Boolean).map(({ topic, version }) => [project, topic, version]);
      if (!all.length) return;
      all.forEach(enter);
      places.set(task, all);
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
  /** A stored version, null if there is none, undefined if that is not known. */
  function storedVersion({ project, wait }, topic, version) {
    if (!wait.patient) return undefined; // this request has waited in vain already
    try {
      return versions.get(project, topic, version);
    } catch (error) {
      if (error.code !== 'VERSIONS_UNAVAILABLE') throw error;
      wait.patient = false;
      return undefined;
    }
  }

  /**
   * Read one `design`. What the task refers to at the moment may change until it
   * is written, so the version is only settled then. `before` is a first look
   * at it, to know which version an element has to be in.
   */
  async function prepare(request, value, before) {
    if (value === null) return { remove: true, warnings: [] };
    const unusable = why => ({ warnings: [`${NOT_USED}: ${why}.`] });
    const { normalizeTopicId, quote } = await import('./design-format.mjs');
    if (!isObject(value)) return unusable('it must be { topic, version?, element? }, or null to remove the reference');
    if (typeof value.topic !== 'string' || !normalizeTopicId(value.topic)) return unusable('topic must be the id of a design topic, such as D-001');

    const found = await request.identify(value.topic);
    if (!found) return unusable(`the project has no topic ${quote(value.topic)}`);
    const { id: topic, version: current } = found;
    const prepared = { topic, current, given: null, warnings: [] };
    const warn = text => prepared.warnings.push(text);
    if (found.gone) warn(`The file of ${topic} is gone or cannot be read.`);

    const { version, element } = value;
    if (version !== undefined && version !== null) {
      prepared.asked = true;
      if (!isVersion(version)) warn('design.version must be the number of a version, such as 3; it was not used.');
      else {
        const row = version === current || storedVersion(request, topic, version);
        if (row) prepared.given = version;
        else if (row === null) warn(`${topic} has no version ${version}; it was not used.`);
        else warn(`Whether ${topic} has a version ${version} cannot be checked at the moment; it was not used.`);
      }
    }

    if (element !== undefined && element !== null) {
      const without = ` The task refers to ${topic} without it.`;
      const target = settleVersion(prepared, before);
      if (typeof element !== 'string' || !element) warn(`design.element must be the id of an element.${without}`);
      else {
        const row = target && storedVersion(request, topic, target);
        const ids = row && await reader.elementIds(row, topic, request.deadline);
        if (ids && !ids.has(element)) warn(`${topic} has no element ${quote(element)} in version ${target}.${without}`);
        else {
          prepared.element = {
            id: element, version: target, revision: ids ? row.revision : null,
            warning: ids
              ? `${topic} changed while its element ${quote(element)} was checked.${without} Send design again to add it.`
              : `Whether ${topic} has an element ${quote(element)} cannot be checked at the moment.${without}`,
          };
        }
      }
    }
    return prepared;
  }

  // The version a task gets: a stored one that was asked for, or, as long as
  // the topic stays the same and none is asked for, the one it has. The version
  // an agent holds on to is only left for one that exists.
  function settleVersion({ topic, given, asked, current }, before) {
    if (given) return given;
    const kept = before?.topic === topic ? before.version : null;
    return (asked && !before?.pinned ? current ?? kept : kept ?? current) ?? null;
  }

  // Edits of the file in a row are one version as long as no task refers to it,
  // so its text can be another one by now than the one the element was found in.
  const elementHolds = (request, topic, version, element) => element.revision !== null && element.version === version
    && storedVersion(request, topic, version)?.revision === element.revision;

  /** Synchronous, right before the task is written. */
  function settle(request, prepared, before) {
    const { topic, element } = prepared;
    const warnings = [...prepared.warnings];
    if (prepared.remove) return { fields: { design: null }, warnings };
    if (!topic) return { fields: {}, warnings };
    const version = settleVersion(prepared, before);
    if (!version) warnings.push(`The version of ${topic} is not known at the moment, and the reference was saved without one. Send design again later to add it.`);
    // What the task already refers to is not lost because it cannot be checked.
    const known = element && before?.topic === topic && before.version === version && before.element === element.id;
    const holds = element && (known || elementHolds(request, topic, version, element));
    if (element && !holds) warnings.push(element.warning);
    // Moving to another version is still holding on to one; another topic is not.
    const pinned = before?.topic === topic && before.pinned === true;
    return { fields: { design: { topic, version, ...(holds ? { element: element.id } : {}), pinned } }, warnings };
  }

  // An inherited reference that is sent back as it was read changes nothing.
  const isInherited = (value, before) => Boolean(before?.inheritedFrom) && isObject(value)
    && ['topic', 'version', 'element', 'inheritedFrom'].every(key => value[key] === before[key]);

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
   *   fields(task, before, inheritable)
   *                         what the route passes on for this part of the body:
   *                         `{}`, `{ design: null }` or `{ design: {…} }`.
   *                         `before` is what an existing task shows,
   *                         `inheritable` what its parent does
   *   answer()              `{ warnings }` if the body had a `design`, else `{}`
   * @param {(req: object) => object|null} [currentOf] what the task shows now
   */
  const fromBody = (currentOf = () => null) => async (req, _res, next) => {
    const project = req.params.name;
    const read = new Map();
    const warnings = [];
    const known = new Map();
    const wait = { patient: true };
    const identify = topic => {
      if (!known.has(topic)) known.set(topic, projectFound(project) ? reader.identify(project, topic, wait) : Promise.resolve(null));
      return known.get(topic);
    };
    const request = { project, identify, wait, deadline: Date.now() + checkMs };
    for (const [task, label] of tasksIn(req.body)) {
      if (!Object.hasOwn(task, 'design')) continue;
      let prepared;
      try {
        prepared = await prepare(request, task.design, currentOf(req));
      } catch (error) {
        console.warn('[design] reference not read:', error.message);
        prepared = { warnings: [`${NOT_USED}: the topic could not be read; try again.`] };
      }
      read.set(task, { prepared, label });
    }
    req.taskDesign = {
      fields(task, before = null, inheritable = null) {
        if (!read.has(task)) return {};
        if (isInherited(task.design, before)) return {};
        const { prepared, label } = read.get(task);
        const settled = settle(request, prepared, before);
        if (settled.fields.design && task.design.inheritedFrom) {
          settled.warnings.push(`design has inheritedFrom, but it was saved as the task's own reference and does not follow a parent.${inheritable ? ' Send null to inherit again.' : ''}`);
        }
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
