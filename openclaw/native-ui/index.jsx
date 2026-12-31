/**
 * FlowBoard native Control UI entry (T-515).
 *
 * Mounts the dashboard's own React app as the Control UI page. The app is the
 * same code as the standalone dashboard; only two things differ here: API
 * calls travel through the Gateway (ADR-0042), and the host supplies the page
 * header and the theme.
 *
 * Beside a chat there are two smaller ones with the same transport and styles
 * (D-005, T-577-2): the view in the side panel, and the sign above the
 * conversation that opens it. Both show what one conversation is about and lead
 * to the page.
 *
 * This file is compiled by scripts/build-native-ui.mjs before
 * `openclaw plugins build` sees it.
 */
import { createRoot } from 'react-dom/client';
import { defineControlUiPlugin } from 'openclaw/plugin-sdk/control-ui';
import { createFeatureClient } from 'openclaw/plugin-sdk/feature-contract';
import { contract } from '../contract.js';
import { buildPageParams } from './lib/deep-link.js';
import { createHostAddress } from './lib/host-address.js';
import { createFocus } from './lib/focus.js';
import { createHostChat } from './lib/host-chat.js';
import { createConversations } from './conversation-store.js';
import { startOfDay } from './conversation.js';
import { createGatewayTransport } from './gateway-transport.js';
import { onTaskAnswered } from './task-approval.js';
import ConversationPanel from './views/ConversationPanel.jsx';
import ConversationSign from './views/ConversationSign.jsx';
import { mountDashboard } from '../../dashboard/src/mount.jsx';
import { readDesign } from '../../dashboard/src/hooks/useDesignData.js';
import { setAgentChat } from '../../dashboard/src/utils/agentChat.js';
import { apiJson, setApiTransport } from '../../dashboard/src/utils/apiFetch.js';
import { onReread, onSettled } from '../../dashboard/src/utils/designAnswers.mjs';
import { designListUrl } from '../../dashboard/src/utils/designStage.mjs';
import { setPageAddress } from '../../dashboard/src/utils/pageAddress.js';
import { setLiveUpdates } from '../../dashboard/src/utils/liveUpdates.js';
import { setPrototypeFrame } from '../../dashboard/src/utils/prototype.mjs';
import { PLUGIN_FRAME_PATH } from '../../dashboard/prototype-frame.mjs';

const PLUGIN_ID = 'flowboard';
const PAGE_ID = 'flowboard';
// The name from before T-577-2: whoever has the panel open in a saved layout finds the new view there.
export const PANEL_ID = 'task';
export const SIGN_ID = 'waiting';
const ROOT_CLASS = 'fb-native-root';
const READ_WITHIN_MS = 15000; // the Gateway gives up then as well

/**
 * Bind this connection's Gateway-verified operator profile (ADR-0040). Per
 * connection, so it is redone after a reconnect.
 */
function createIdentityBinder(host) {
  let pending = null;
  const ensure = () => {
    if (!pending) pending = Promise.resolve().then(() => host.request('flowboard.ui.identity', {})).catch(() => null);
    return pending;
  };
  const unsubscribe = host.subscribe?.(() => {
    if (!host.connection?.connected) pending = null;
    else void ensure();
  });
  return { ensure, dispose: () => unsubscribe?.() };
}

function mountPage(container, context, transport, live, host) {
  const root = document.createElement('div');
  // The host may keep a page that is not on screen. Only one that is takes its padding away, see build-native-ui.mjs.
  const show = ({ presented } = {}) => { root.className = presented === false ? ROOT_CLASS : `${ROOT_CLASS} fb-native-page`; };
  show(context);
  container.replaceChildren(root);
  const address = createHostAddress((params, options) => host.navigation?.openPage?.({ id: PAGE_ID, params }, options), context);
  setPageAddress(address);
  const chat = createHostChat(host, context);
  setAgentChat(chat);
  setLiveUpdates(live);

  let handle = null;
  let disposed = false;
  mountDashboard(root, { transport, hostChrome: true }).then(
    (mounted) => {
      handle = mounted;
      if (disposed) mounted.dispose();
    },
    (error) => {
      root.textContent = `FlowBoard could not start: ${error?.message || error}`;
    },
  );
  return {
    update(next) {
      show(next);
      address.update(next);
      chat.update(next);
    },
    dispose() {
      disposed = true;
      handle?.dispose();
      setLiveUpdates(null);
      setPageAddress(null);
      setAgentChat(null);
      // What is beside a chat outlives the page and shares the transport.
      setApiTransport(transport);
      root.remove();
    },
  };
}

/**
 * A small React view in its own scoped root. With `dialogs` it gets a place for its dialogs in
 * the body: a panel can be narrow, and what holds it can keep `position: fixed` inside.
 */
function mountView(container, context, className, render, { dialogs = false } = {}) {
  const root = document.createElement('div');
  root.className = `${ROOT_CLASS} ${className}`;
  container.replaceChildren(root);
  let overlay = null;
  if (dialogs) {
    overlay = document.createElement('div');
    overlay.className = `${ROOT_CLASS} fb-native-overlay`;
    document.body.append(overlay);
  }
  const reactRoot = createRoot(root);
  const draw = (current) => reactRoot.render(render(current, overlay));
  draw(context);
  return {
    update: draw,
    focus: () => root.querySelector('button, [tabindex]')?.focus(),
    dispose() {
      reactRoot.unmount();
      overlay?.remove();
      root.remove();
    },
  };
}

/** What `GET /api/session-tasks` says, as conversation-store.js wants it. */
async function readConversation({ agentId: named, sessionKey }, etag) {
  const agentId = named || /^agent:([^:]+):/u.exec(sessionKey || '')?.[1]; // the host may leave it out
  if (!agentId) return { data: { project: null } };
  const query = new URLSearchParams(sessionKey ? { agentId, sessionKey } : { agentId });
  try {
    const answer = await apiJson(`/api/session-tasks?${query}`, { withETag: true, timeoutMs: READ_WITHIN_MS, ...(etag ? { headers: { 'If-None-Match': etag } } : {}) });
    return answer.notModified ? { unchanged: true } : { data: answer.data, etag: answer.etag };
  } catch (error) {
    return { error: { message: error?.message || 'FlowBoard cannot be reached.' } };
  }
}
const readTopics = (project, since) => readDesign(designListUrl(encodeURIComponent(project), since), { timeoutMs: READ_WITHIN_MS });

export default defineControlUiPlugin({
  id: PLUGIN_ID,
  activate(host) {
    const identity = createIdentityBinder(host);
    void identity.ensure();
    const transport = createGatewayTransport((method, params) => host.request(method, params));
    setApiTransport(transport);
    setPrototypeFrame(PLUGIN_FRAME_PATH);
    const feature = createFeatureClient(contract, host);

    const openInPage = (where) => host.navigation?.openPage?.({ id: PAGE_ID, params: buildPageParams(where) });
    const focus = createFocus((project) => {
      identity.ensure()
        .then(() => feature.invoke('ui.focus', { project }))
        .catch(() => { /* an optimisation, never a gate */ });
    });

    // Board changes reach the page as contract events (T-515-8); `ui.focus`
    // makes the backend watch the board that is on screen.
    const live = {
      subscribe(listener) {
        const stops = [];
        for (const event of ['tasks-changed', 'projects-changed']) {
          try { stops.push(feature.on(event, listener)); } catch { /* older contract: the slow poll remains */ }
        }
        return () => stops.forEach((stop) => stop?.());
      },
      focus: focus.page,
    };

    // A connection that is back is another one to the Gateway: it hears of everything anew.
    let connected = host.connection?.connected !== false;
    const returns = new Set();
    const stopWatching = host.subscribe?.(() => {
      const now = host.connection?.connected !== false;
      if (now && !connected) {
        focus.renew();
        returns.forEach((listener) => listener());
      }
      connected = now;
    });
    const conversationOf = createConversations({
      readView: readConversation,
      readTopics,
      live: { subscribe: live.subscribe, focus: focus.beside },
      onAnswered(listener) {
        const stops = [onSettled(listener), onReread(listener), onTaskAnswered(listener)];
        return () => stops.forEach((stop) => stop());
      },
      isHidden: () => document.hidden,
      onVisible(listener) {
        returns.add(listener);
        document.addEventListener('visibilitychange', listener);
        return () => {
          returns.delete(listener);
          document.removeEventListener('visibilitychange', listener);
        };
      },
      today: () => startOfDay(Date.now()),
    });
    // The host gives a view of its own to every conversation; the key makes sure of it.
    const about = (context) => {
      const session = { agentId: context?.props?.agentId, sessionKey: context?.props?.sessionKey };
      return { session, key: JSON.stringify(session), conversation: conversationOf(session), presented: context?.presented !== false };
    };
    const openPanel = typeof host.ui.openPanel === 'function' ? (session) => host.ui.openPanel(PANEL_ID, session) : null;

    const disposers = [
      () => stopWatching?.(),
      host.ui.registerNavigation({ id: PAGE_ID, label: 'FlowBoard', page: { id: PAGE_ID }, icon: 'kanban' }),
      host.ui.registerPage({
        id: PAGE_ID,
        label: 'FlowBoard',
        mount: (container, context) => mountPage(container, context, transport, live, host),
      }),
      host.ui.registerPanel({
        id: PANEL_ID,
        label: 'FlowBoard',
        icon: 'kanban',
        mount: (container, context) => mountView(container, context, 'fb-native-view', (current, overlay) => {
          const { key, conversation, presented } = about(current);
          return <ConversationPanel key={key} conversation={conversation} presented={presented} overlay={overlay} onOpen={openInPage} />;
        }, { dialogs: true }),
      }),
      host.ui.registerAccessory?.({
        id: SIGN_ID,
        placement: 'session-header',
        mount: (container, context) => mountView(container, context, 'fb-native-sign', (current) => {
          const { key, session, conversation, presented } = about(current);
          return <ConversationSign key={key} conversation={conversation} presented={presented} onOpen={openPanel && (() => openPanel(session))} />;
        }),
      }),
    ];

    return () => {
      identity.dispose();
      for (const dispose of disposers) dispose?.();
      setApiTransport(null);
    };
  },
});
