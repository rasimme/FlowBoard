/**
 * Who started a subagent (T-577-2).
 *
 * A subagent has a conversation of its own, and a task it takes over is noted there. It has to
 * show up in the conversation that started it, and only the host knows which one that is. The
 * hook `subagent_spawned` says so for every start, with `childSessionKey` in the event and
 * `requesterSessionKey` in its context, and FlowBoard keeps it: a session that has ended can be
 * gone from OpenClaw while its task still waits for the user.
 *
 * It needs no access to conversations. What is not noted, on an older host or while the
 * dashboard did not run, costs nothing but the place: the task is shown at its agent then.
 *
 * This module imports nothing, so it can be unit-tested without the SDK.
 */

export const SPAWN_HOOK = 'subagent_spawned';
/** The dashboard can be restarting at that moment. */
export const RETRY_AFTER_MS = Object.freeze([2000, 15000, 60000]);

const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** `later(fn, ms)` runs `fn` after a while, without keeping the process alive. */
export function createParentNotes({ adapter, logger, later = (fn, ms) => setTimeout(fn, ms).unref?.() }) {
  async function note(child, parent, attempt = 0) {
    try {
      await adapter.noteParent(child, parent);
    } catch (error) {
      // Refused: the same request would be refused again.
      const wait = error?.code === 'flowboard_unavailable' ? RETRY_AFTER_MS[attempt] : undefined;
      if (wait === undefined) logger?.debug?.(`[flowboard] who started a subagent was not noted: ${error?.message || error}`);
      else later(() => note(child, parent, attempt + 1), wait);
    }
  }
  /** Never waited for, and never an error: a hook must not hold up a start. */
  return function onSubagentSpawned(event, ctx) {
    const child = text(event?.childSessionKey) || text(ctx?.childSessionKey);
    const parent = text(ctx?.requesterSessionKey);
    if (child && parent && child !== parent) void note(child, parent);
  };
}

/** Registers the hook. False on a host that does not have it. */
export function noteSubagentParents(api, { adapter }) {
  if (typeof api?.on !== 'function') return false;
  try {
    api.on(SPAWN_HOOK, createParentNotes({ adapter, logger: api.logger }));
    return true;
  } catch (error) {
    api.logger?.debug?.(`[flowboard] ${SPAWN_HOOK} not available on this host: ${error?.message || error}`);
    return false;
  }
}
