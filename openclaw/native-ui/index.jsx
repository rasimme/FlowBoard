/**
 * FlowBoard native Control UI entry (T-515).
 *
 * Mounts the dashboard's own React app as the Control UI page. The app is the
 * same code as the standalone dashboard; only two things differ here: API
 * calls travel through the Gateway (ADR-0042), and the host supplies the page
 * header and the theme.
 *
 * Two smaller surfaces reuse the same transport and styles (T-515-6): the
 * "Needs me" dashboard widget and the task panel beside a session. Both link
 * into the page with `project` / `task` parameters.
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
import { createHostChat } from './lib/host-chat.js';
import { createGatewayTransport } from './gateway-transport.js';
import NeedsMeView from './views/NeedsMeView.jsx';
import TaskPanelView from './views/TaskPanelView.jsx';
import { mountDashboard } from '../../dashboard/src/mount.jsx';
import { setAgentChat } from '../../dashboard/src/utils/agentChat.js';
import { setApiTransport } from '../../dashboard/src/utils/apiFetch.js';
import { setPageAddress } from '../../dashboard/src/utils/pageAddress.js';
import { setLiveUpdates } from '../../dashboard/src/utils/liveUpdates.js';
import { setPrototypeFrame } from '../../dashboard/src/utils/prototype.mjs';
import { PLUGIN_FRAME_PATH } from '../../dashboard/prototype-frame.mjs';

const PLUGIN_ID = 'flowboard';
const PAGE_ID = 'flowboard';
export const WIDGET_ID = 'needs-me';
export const PANEL_ID = 'task';
const ROOT_CLASS = 'fb-native-root';
const NEEDS_ME_LIMIT = 40;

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
  root.className = ROOT_CLASS;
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
      address.update(next);
      chat.update(next);
    },
    dispose() {
      disposed = true;
      handle?.dispose();
      setLiveUpdates(null);
      setPageAddress(null);
      setAgentChat(null);
      // The widget and the panel outlive the page and share the transport.
      setApiTransport(transport);
      root.remove();
    },
  };
}

/** A small React view in its own scoped root (widget, panel). */
function mountView(container, context, render) {
  const root = document.createElement('div');
  root.className = `${ROOT_CLASS} fb-native-view`;
  container.replaceChildren(root);
  const reactRoot = createRoot(root);
  const draw = (current) => reactRoot.render(render(current));
  draw(context);
  return {
    update: draw,
    dispose() {
      reactRoot.unmount();
      root.remove();
    },
  };
}

export default defineControlUiPlugin({
  id: PLUGIN_ID,
  activate(host) {
    const identity = createIdentityBinder(host);
    void identity.ensure();
    const transport = createGatewayTransport((method, params) => host.request(method, params));
    setApiTransport(transport);
    setPrototypeFrame(PLUGIN_FRAME_PATH);
    const feature = createFeatureClient(contract, host);

    const openInPage = (project, task) => {
      host.navigation?.openPage?.({ id: PAGE_ID, params: buildPageParams({ project, task }) });
    };
    const watchNeedsMe = (onChange, onError) => {
      let stop = () => {};
      let cancelled = false;
      identity.ensure().then(() => {
        if (cancelled) return;
        try {
          stop = feature.watch('tasks.needing-me', { limit: NEEDS_ME_LIMIT }, {
            events: ['tasks-changed', 'projects-changed'],
            onChange,
            onError,
          });
        } catch (error) {
          onError(error instanceof Error ? error : new Error(String(error)));
        }
      });
      return () => { cancelled = true; stop(); };
    };
    const onTasksChanged = (listener) => {
      try { return feature.on('tasks-changed', listener); } catch { return () => {}; }
    };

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
      focus(project) {
        identity.ensure()
          .then(() => feature.invoke('ui.focus', { project: project || null }))
          .catch(() => { /* an optimisation, never a gate */ });
      },
    };

    const disposers = [
      host.ui.registerNavigation({ id: PAGE_ID, label: 'FlowBoard', page: { id: PAGE_ID }, icon: 'kanban' }),
      host.ui.registerPage({
        id: PAGE_ID,
        label: 'FlowBoard',
        mount: (container, context) => mountPage(container, context, transport, live, host),
      }),
      host.ui.registerWidget({
        id: WIDGET_ID,
        label: 'FlowBoard: needs me',
        mount: (container, context) => mountView(container, context, () => (
          <NeedsMeView watch={watchNeedsMe} onOpen={openInPage} />
        )),
      }),
      host.ui.registerPanel({
        id: PANEL_ID,
        label: 'FlowBoard task',
        mount: (container, context) => mountView(container, context, (current) => (
          <TaskPanelView
            session={{ agentId: current?.props?.agentId, sessionKey: current?.props?.sessionKey }}
            subscribe={onTasksChanged}
            onOpen={openInPage}
          />
        )),
      }),
    ];

    return () => {
      identity.dispose();
      for (const dispose of disposers) dispose?.();
      setApiTransport(null);
    };
  },
});
