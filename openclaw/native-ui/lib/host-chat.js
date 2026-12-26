/**
 * New conversations of the Control UI (T-543-14), as dashboard/src/utils/agentChat.js
 * describes them.
 *
 * The plugin SDK creates and opens sessions but has no way to hand over a draft.
 * The documented one is the address of the chat, `/chat/<agent>/<rest of the
 * key>?draft=<text>` (OpenClaw docs, web/urls.md, since 2026.9.2, the first version
 * with native pages). The Control UI reads it when it loads, so this leaves the
 * page like a link does.
 */
const encodeSegment = (segment) => {
  if (segment === '.') return '~dot';
  if (segment === '..') return '~dotdot';
  return encodeURIComponent(segment).replaceAll('.', '%2E').replace(/^~/, '~~');
};

/**
 * `agent:<agent>:<rest>` of a conversation of its own, or null. A rest of one part
 * can be the main session, and is not written like the others in an address.
 */
function readKey(key) {
  const [scheme, agentId, ...rest] = typeof key === 'string' ? key.split(':') : [];
  if (scheme !== 'agent' || !agentId || rest.length < 2 || rest.some((part) => !part)) return null;
  return { sessionKey: key, agentId, path: ['chat', agentId, ...rest].map(encodeSegment).join('/') };
}

/**
 * @param {object} host the ControlUiHost
 * @param {{ presented?: boolean }} context the page is mounted with
 * @param {(address: string) => void} goTo leaves the page
 */
export function createHostChat(host, context, goTo = (address) => window.location.assign(address)) {
  let presented = context?.presented !== false;
  const unopened = new Map(); // agent and subject -> the conversation nobody has been to yet

  const agent = () => host.agents?.selectedId || host.agents?.defaultId || null;

  async function create(agentId) {
    const before = host.sessions.selectedKey;
    // No label: it has to be unique, and OpenClaw names a conversation by its first message.
    const key = await host.sessions.create(agentId ? { agentId } : {});
    const conversation = key === before ? null : readKey(key);
    if (!conversation) throw new Error('OpenClaw named no new conversation');
    return conversation;
  }

  return {
    refusal() {
      if (typeof host.sessions?.create !== 'function') return 'unsupported';
      if (host.connection?.connected === false) return 'disconnected';
      return host.connection?.canWrite === false ? 'read-only' : null;
    },
    /** The same conversation for the same subject until somebody has been there. */
    start(subject) {
      const agentId = agent();
      const id = JSON.stringify([agentId, subject]);
      if (!unopened.has(id)) {
        const started = create(agentId);
        unopened.set(id, started);
        started.catch(() => unopened.delete(id));
      }
      return unopened.get(id);
    },
    open({ path }, text) {
      if (!presented) return false;
      const base = String(host.basePath || '').split('/').filter(Boolean).map((part) => `/${part}`).join('');
      goTo(`${base}/${path}?draft=${encodeURIComponent(text)}`);
      return true;
    },
    show({ sessionKey, agentId }) {
      unopened.clear();
      host.sessions.open({ sessionKey, agentId });
    },
    /** Say something although this page may be gone. False on a host that cannot. */
    tell(message) {
      if (typeof host.ui?.showToast !== 'function') return false;
      host.ui.showToast({ message, severity: 'info', placement: 'background' });
      return true;
    },
    /** The page is left: what was opened there is no longer empty. */
    left: () => unopened.clear(),
    /** With every context the host hands over. */
    update(next) { presented = next?.presented !== false; },
  };
}
