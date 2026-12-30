/**
 * Which tasks a session panel shows (T-515-6, T-577). Pure and DOM-free so the
 * suite tests it directly.
 *
 * FlowBoard says which tasks belong to this conversation and which of the
 * agent's tasks belong to none it knows (`GET /api/session-tasks`); tasks of
 * the agent's other conversations are in neither list. The panel lists both,
 * this conversation's first.
 */
export function pickSessionTasks(view) {
  return [...(view?.tasks || []), ...(view?.unassigned || [])];
}

/** Comments and checkpoints as one feed, newest first, bounded. */
export function mergeTaskFeed(comments, checkpoints, limit = 8) {
  const rows = [
    ...(Array.isArray(comments) ? comments : []).map((entry) => ({ kind: 'comment', entry })),
    ...(Array.isArray(checkpoints) ? checkpoints : []).map((entry) => ({ kind: 'checkpoint', entry })),
  ].map(({ kind, entry }) => ({
    kind,
    author: entry?.author || entry?.agent || null,
    text: String(entry?.message || entry?.text || ''),
    timestamp: entry?.timestamp || null,
  })).filter((row) => row.text);
  rows.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  return rows.slice(0, limit);
}
