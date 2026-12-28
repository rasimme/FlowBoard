import { apiFetch } from './apiFetch.js';

/** The id of the design topic a file is by its name (T-543-16), or null. The server says whether it is one. */
export const topicOfFile = path => /^design\/(D-\d+)-[^/]+\.md$/.exec(path || '')?.[1] ?? null;

// What FlowBoard says itself when it failed and has written nothing. Any other failure
// can come from in between, such as a proxy, after the text was saved.
const NOT_WRITTEN = new Set(['TOPIC_WRITE_FAILED', 'VERSIONS_UNAVAILABLE']);

const plain = text => String(text ?? '').replace(/^\uFEFF/, '');
/** Is `text` one of `texts`? */
const isOneOf = (texts, text) => texts.some(one => plain(one) === plain(text));

/** One answer as `{ res, body }`; without one `res` is not ok. */
async function read(url, signal) {
  try {
    const res = await apiFetch(url, { signal });
    return { res, body: await res.json().catch(() => null) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { res: { ok: false, status: 0 }, body: null };
  }
}

/** An error; `certain`: FlowBoard itself has said that this text was not saved. */
const failed = (body, otherwise, certain = false) => Object.assign(new Error(`Not saved: ${body?.error || otherwise}`), { certain });
/** Nobody knows whether a text was saved. */
export const notKnown = () => Object.assign(new Error('It is not known whether your text was saved: FlowBoard gave no answer that can be read. Your text is still here. Save again; nothing is saved twice.'), { unknown: true });

/**
 * The file as it is now if its text is one of `sent`, else null. `sent` are the texts
 * that were sent from an editor and nobody knows whether they were saved (T-543-20): what
 * is there then is the own text, and the next one may take its place.
 */
export async function ownTextIn({ project, path, sent, signal }) {
  const { res, body } = await read(`/api/projects/${project}/files/${path}`, signal);
  if (res.ok ? !body : res.status !== 404) throw failed(body, 'the file cannot be read');
  return res.ok && isOneOf(sent, body.content) ? body : null;
}

/**
 * Save a file of a design topic as a correction of its wording: the text of the
 * current version is replaced, so no task and no check hears of a change.
 *
 * It replaces only the text it was made from, `base`, or one of `sent`, see ownTextIn:
 * what the topic says at its revision has to be one of them. Answers like the file API does, `{ refused: { path,
 * version, deleted } }` if somebody else was there, and throws if nothing was saved
 * for another reason. If nobody knows, the error is `unknown` (T-543-20). Then the same
 * text can be sent again: if it is there already, that is the answer.
 */
export async function saveWording({ project, path, content, base, sent = [], signal }) {
  const file = `/api/projects/${project}/files/${path}`;
  const design = `/api/projects/${project}/design/${topicOfFile(path)}`;
  const refused = async () => {
    const { res, body } = await read(file, signal);
    if (res.ok ? !body : res.status !== 404) throw failed(body, 'the file cannot be read');
    // An earlier attempt has arrived just now. That is nobody else.
    if (res.ok && isOneOf(sent, body.content)) throw notKnown();
    const version = res.ok ? body.version : null;
    return { refused: { path, version, deleted: version === null, refused: true } };
  };

  const { res: found, body: known } = await read(design, signal);
  if (!found.ok || !known) {
    const now = await refused();
    if (now.refused.deleted) return now;
    throw failed(known, 'the topic cannot be read');
  }
  if (known.file !== path) throw Object.assign(new Error(`${known.id} is read from ${known.file}, not from this file. Save without “Only wording”`), { certain: true });
  if (plain(known.content) !== plain(content)) {
    if (!isOneOf([base, ...sent], known.content)) return refused();
    let res = null;
    let body = null;
    try {
      res = await apiFetch(design, { method: 'PUT', body: { content, expectedRevision: known.revision, editorial: true }, signal });
      body = await res.json();
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    if (body?.code === 'TOPIC_REVISION_CONFLICT') return refused();
    if (!res?.ok && body?.error && (res.status < 500 || NOT_WRITTEN.has(body.code))) throw failed(body, '', true);
    if (!res?.ok || !body?.ok) throw notKnown();
  }

  // The file has another version now. If it cannot be told, or somebody wrote again
  // already, the next save must not take this text for granted.
  const after = await read(file, signal).catch(() => null);
  if (after?.res.ok && after.body && plain(after.body.content) === plain(content)) return after.body;
  return { path, version: 'not known' };
}
