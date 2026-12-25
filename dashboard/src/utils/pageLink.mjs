/**
 * The parameters of a link to something in FlowBoard (T-487-8, T-515-6, T-543-11):
 * a project, and in it a task or a design topic with one of its elements.
 *
 * The standalone dashboard has them in its address (`?project=…&topic=…`). In
 * the Control UI, `host.navigation.openPage({ id, params })` puts them as
 * `?p.project=…&p.topic=…` in the host's URL and hands them back as the view's
 * `props`. A shared link, a reload and the back button all arrive in the same
 * place. What a link says is untrusted.
 */
import { normalizeTopicId, slug } from '../../design-format.mjs';

export const PROJECT_PARAM = 'project';
export const TASK_PARAM = 'task';
export const TAB_PARAM = 'tab';
export const FILE_PARAM = 'file';
export const TOPIC_PARAM = 'topic';
export const ELEMENT_PARAM = 'element';

const MAX_PARAM_LENGTH = 128;
const MAX_FILE_LENGTH = 512;
const MAX_ELEMENT_LENGTH = 512;

/*
 * The tabs a link may name. `board` is the default and never written; the
 * transient `specify` view is never a link.
 */
const LINK_TABS = new Set(['ideas', 'files', 'projects']);

/** A workspace-relative file path: bounded, no control characters, no traversal. */
function boundedFile(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > MAX_FILE_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/u.test(text)) return null;
  if (text.startsWith('/') || text.split(/[\\/]/u).includes('..')) return null;
  return text;
}

/** An identifier (project name, task id) or null. */
export function boundedParam(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > MAX_PARAM_LENGTH) return null;
  // Project names and task ids are identifiers; anything else is not a link.
  return /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(text) ? text : null;
}

/** `D-2` → `D-002`, or null. */
export function topicParam(value) {
  const id = typeof value === 'string' && value.length <= MAX_PARAM_LENGTH ? normalizeTopicId(value.trim().toUpperCase()) : null;
  return id && id.length <= MAX_PARAM_LENGTH ? id : null;
}

/** The id of an element. A heading as it is written gives its id. */
export function elementParam(value) {
  return typeof value === 'string' && value.length <= MAX_ELEMENT_LENGTH ? slug(value.trim()) || null : null;
}

/**
 * Page params for `host.navigation.openPage`; only defined values survive.
 * `tab` is written only for a framed tab (a link without it is the board, as
 * every link before T-499 was) and `file` only with the Files tab. `element`
 * needs a topic, and both need a project.
 */
export function buildPageParams({ project, task, tab, file, topic, element } = {}) {
  const params = {};
  const name = boundedParam(project);
  if (name) params[PROJECT_PARAM] = name;
  const id = boundedParam(task);
  if (id && name) params[TASK_PARAM] = id;
  if (LINK_TABS.has(tab)) {
    params[TAB_PARAM] = tab;
    const path = tab === 'files' && name ? boundedFile(file) : null;
    if (path) params[FILE_PARAM] = path;
  }
  const about = name ? topicParam(topic) : null;
  if (about) {
    params[TOPIC_PARAM] = about;
    const part = elementParam(element);
    if (part) params[ELEMENT_PARAM] = part;
  }
  return params;
}

/**
 * Read the selection (and the tab / file, T-499) back out of the view's props.
 * With a topic there are `topic` and `element` as well, and `invalid` names what
 * keeps a link from leading anywhere: a project or topic that cannot exist, or
 * a topic without a project.
 */
export function readPageParams(props) {
  const project = boundedParam(props?.[PROJECT_PARAM]);
  const task = project ? boundedParam(props?.[TASK_PARAM]) : null;
  const tab = LINK_TABS.has(props?.[TAB_PARAM]) ? props[TAB_PARAM] : 'board';
  const file = tab === 'files' && project ? boundedFile(props?.[FILE_PARAM]) : null;
  const topic = project ? topicParam(props?.[TOPIC_PARAM]) : null;
  const element = topic ? elementParam(props?.[ELEMENT_PARAM]) : null;
  let invalid = null;
  if (!project && (props?.[PROJECT_PARAM] || props?.[TOPIC_PARAM])) invalid = PROJECT_PARAM;
  else if (props?.[TOPIC_PARAM] && !topic) invalid = TOPIC_PARAM;
  return {
    project: project || null, task: task || null, tab, file: file || null,
    ...(topic ? { topic, element } : {}),
    ...(invalid ? { invalid } : {}),
  };
}
