import { apiFetch } from './apiFetch.js';

/** The id of the design topic a file is by its name (T-543-16), or null. The server says whether it is one. */
export const topicOfFile = path => /^context\/(D-\d+)-[^/]+\.md$/.exec(path || '')?.[1] ?? null;

/**
 * Save a file of a design topic as a correction of its wording: the text of the
 * current version is replaced, so no task and no check hears of a change.
 *
 * It replaces only the text it was made from, `base`: what the topic says at its
 * revision has to be that text. Answers like the file API does, `{ refused: { path,
 * version, deleted } }` if somebody else was there, and throws if nothing was saved
 * for another reason.
 */
export async function saveWording({ project, path, content, base, signal }) {
  const file = `/api/projects/${project}/files/${path}`;
  const design = `/api/projects/${project}/design/${topicOfFile(path)}`;
  const read = async (url) => {
    const res = await apiFetch(url, { signal });
    return { res, body: await res.json().catch(() => null) };
  };
  const failed = (body, otherwise) => new Error(`Not saved: ${body?.error || otherwise}`);
  const plain = text => String(text ?? '').replace(/^\uFEFF/, '');
  const refused = async () => {
    const { res, body } = await read(file);
    if (!res.ok && res.status !== 404) throw failed(body, 'the file cannot be read');
    const version = res.ok ? body.version : null;
    return { refused: { path, version, deleted: version === null, refused: true } };
  };

  const { res: found, body: known } = await read(design);
  if (!found.ok) {
    const now = await refused();
    if (now.refused.deleted) return now;
    throw failed(known, 'the topic cannot be read');
  }
  if (known.file !== path) throw new Error(`Not saved: ${known.id} is read from ${known.file}, not from this file. Save without “Only wording”`);
  if (plain(known.content) !== plain(base)) return refused();

  const res = await apiFetch(design, { method: 'PUT', body: { content, expectedRevision: known.revision, editorial: true }, signal });
  const body = await res.json().catch(() => null);
  if (body?.code === 'TOPIC_REVISION_CONFLICT') return refused();
  if (!res.ok || !body?.ok) throw failed(body, 'FlowBoard gave no answer that can be read');

  // The file has another version now. If it cannot be told, or somebody wrote again
  // already, the next save must not take this text for granted.
  const after = await read(file).catch(() => null);
  if (after?.res.ok && plain(after.body.content) === plain(content)) return after.body;
  return { path, version: 'not known' };
}
