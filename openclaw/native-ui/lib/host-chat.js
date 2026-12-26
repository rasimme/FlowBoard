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
 * @param {() => void} stop ends that while the page is still here. It also ends what
 *   the page loads over HTTP just then, but not the connection to the Gateway.
 */
export function createHostChat(host, context, goTo = (address) => window.location.assign(address), stop = () => window.stop()) {
  let presented = context?.presented !== false;
  let leaving = false; // for a conversation that has not answered yet
  const starting = new Map(); // agent and subject -> { created, latest }, until OpenClaw answers

  const stay = () => {
    if (leaving) stop();
    leaving = false;
  };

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
    /**
     * Who asks again before OpenClaw has answered gets that conversation, and who
     * asked first gets null. One that exists is never given out again: somebody can
     * have been there in the meantime, and no host says for sure that nobody was.
     */
    start(subject) {
      const agentId = agent();
      const id = JSON.stringify([agentId, subject]);
      if (!starting.has(id)) starting.set(id, { created: create(agentId).finally(() => starting.delete(id)) });
      const entry = starting.get(id);
      const mine = entry.latest = Symbol(subject);
      return entry.created.then((conversation) => (entry.latest === mine ? conversation : null));
    },
    open({ path }, text) {
      if (!presented) return false;
      const base = String(host.basePath || '').split('/').filter(Boolean).map((part) => `/${part}`).join('');
      goTo(`${base}/${path}?draft=${encodeURIComponent(text)}`);
      leaving = true;
      // A browser can bring the page back as it was, and then it is no longer being left.
      globalThis.window?.addEventListener?.('pagehide', () => { leaving = false; }, { once: true });
      return true;
    },
    stay,
    show: ({ sessionKey, agentId }) => host.sessions.open({ sessionKey, agentId }),
    /** Say something although this page may be gone. False on a host that cannot. */
    tell(message) {
      if (typeof host.ui?.showToast !== 'function') return false;
      host.ui.showToast({ message, severity: 'info', placement: 'background' });
      return true;
    },
    /** With every context the host hands over. Once it shows something else, nobody is taken away from there. */
    update(next) {
      presented = next?.presented !== false;
      if (!presented) stay();
    },
  };
}
