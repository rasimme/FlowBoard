/**
 * FlowBoard feature-plugin layer (T-487-7).
 *
 * This module is the *only* place that imports the OpenClaw feature SDK, and
 * `openclaw/flowboard-plugin.js` loads it behind a guard. On a host older than
 * 2026.9.2 the `openclaw/plugin-sdk/feature-plugin` and `feature-contract`
 * subpaths do not exist, loading this module throws, and FlowBoard keeps
 * running as the hook-only plugin it has always been (ADR-0037 rule 4,
 * progressive enhancement). Nothing reachable from here — including
 * `./contract.js` and `./adapter.js` — may appear on the baseline path.
 *
 * Two host limitations shape the composition (both verified on 2026.9.5):
 *
 *  1. `defineFeaturePlugin` has no `configSchema` option, and the generated
 *     manifest takes `configSchema` from the entry's authoring metadata
 *     (plugins-authoring-command-*.mjs, `buildToolPluginManifest`). FlowBoard
 *     needs real config keys, so the feature entry is composed into a
 *     `definePluginEntry` that carries the schema, and the published metadata
 *     is re-emitted with it. Everything used here is public plugin SDK.
 *
 *  2. A feature operation runs on the plugin session-action transport, whose
 *     handler context only receives `client: { connId, scopes }`, not the
 *     authenticated operator profile. So nothing that writes to FlowBoard is a
 *     feature operation: the raw Gateway methods below receive the host-attested
 *     client itself, and the browser never supplies an identity. See ADR-0040.
 */
import { defineFeaturePlugin } from 'openclaw/plugin-sdk/feature-plugin';
import { buildJsonPluginConfigSchema, definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { getToolPluginMetadata, toolPluginMetadataSymbol } from 'openclaw/plugin-sdk/tool-plugin';

import { createFlowBoardAdapter } from './adapter.js';
import { noteSubagentParents } from './subagent-parents.js';
import { registerTaskDiscipline } from './task-discipline.js';
import {
  createChangePoller,
  createFocusRegistry,
  MAX_TRACKED_CONNECTIONS,
  POLL_INTERVAL_MS,
  TASK_POLL_INTERVAL_MS,
} from './change-poll.js';
import { API_READ_METHOD, API_WRITE_METHOD } from './api-passthrough.js';
import { contract } from './contract.js';
import { PLUGIN_FRAME_PATH, serveFrame } from '../dashboard/prototype-frame.mjs';

// Re-exported so the poll keeps one documented import path even though its
// rules live in a module the feature SDK never touches (see change-poll.js).
export { createChangePoller, createFocusRegistry, POLL_INTERVAL_MS, TASK_POLL_INTERVAL_MS };

/**
 * The Control UI connections that have a FlowBoard view, known because they called
 * `flowboard.ui.identity`. That is what gates the background poll below, so an idle
 * Gateway does nothing at all.
 */
function createPresence(onChange) {
  const connections = new Set();
  const notify = () => {
    try {
      onChange?.();
    } catch {
      /* presence is a hint for the poller; never fail a request over it */
    }
  };
  return {
    remember(connId) {
      if (!connId) return;
      connections.delete(connId);
      connections.add(connId);
      if (connections.size > MAX_TRACKED_CONNECTIONS) connections.delete(connections.values().next().value);
      notify();
    },
    forget(connId) {
      if (connId && connections.delete(connId)) notify();
    },
    has: (connId) => Boolean(connId && connections.has(connId)),
    get size() {
      return connections.size;
    },
  };
}

function readConnectionProfile(client) {
  // The verified profile lives on the GatewayClient itself. `connect` is the
  // client's own handshake payload and carries no profile — reading it there
  // silently yields an unattributed operator (measured, 2026.9.5).
  const profile = client?.authenticatedUserProfile || client?.connect?.authenticatedUserProfile;
  const profileId = typeof profile?.profileId === 'string' ? profile.profileId : null;
  if (!profileId) return null;
  return {
    profileId,
    displayName: typeof profile.displayName === 'string' ? profile.displayName : null,
  };
}

function readConnectionScopes(source) {
  const scopes = Array.isArray(source) ? source : [];
  return scopes.filter((scope) => typeof scope === 'string');
}

function optionalString(value) {
  return typeof value === 'string' && value ? value : null;
}

/**
 * Build the feature-plugin entry.
 *
 * `baseline` is the hook-only plugin definition from flowboard-plugin.js: its
 * `register` still runs first here, so the `agent:bootstrap` contract behaves
 * identically whether or not the feature SDK was available.
 */
export function createFeatureEntry(baseline) {
  const featureEntry = defineFeaturePlugin({
    contract,
    name: baseline.name,
    description: baseline.description,
    setup(api, events) {
      const pluginConfig = api.pluginConfig || {};
      const adapter = createFlowBoardAdapter(pluginConfig);
      // Declared before `presence` so the presence callback can never read
      // it in its temporal dead zone, even if a host calls in during setup.
      let poller = null;
      const presence = createPresence(() => poller?.wake());
      const focus = createFocusRegistry(() => poller?.wake());
      poller = createChangePoller({
        adapter,
        events,
        logger: api.logger,
        hasClients: () => presence.size > 0,
        watchedProjects: () => focus.projects(),
      });

      // Exactly what an old host registers, and nothing else: the
      // project-context hook stays the baseline contract (ADR-0001).
      baseline.register(api);

      // T-521: checkpoint discipline through typed hooks. Nothing here touches
      // the injected project context, so the prompt cache is unaffected.
      registerTaskDiscipline(api, { adapter, config: pluginConfig });
      // T-577-2: a task of a subagent shows up in the conversation that started it.
      noteSubagentParents(api, { adapter });

      if (adapter.serviceTokenUnresolved()) {
        api.logger?.warn?.(
          '[flowboard] serviceToken is a SecretRef the host did not resolve — Gateway operations are attributed to the local operator. Check the secrets provider it names.',
        );
      } else if (adapter.serviceTokenWithheld()) {
        api.logger?.warn?.(
          '[flowboard] serviceToken is not sent: dashboardBaseUrl is neither on this machine nor https. Gateway operations are attributed to the local operator, or refused by a dashboard elsewhere. Use https, or a tunnel to this machine.',
        );
      } else if (!adapter.hasServiceToken()) {
        api.logger?.warn?.(
          '[flowboard] no serviceToken configured — Gateway operations are attributed to the local operator, not to the signed-in profile.',
        );
      }

      // The Control UI calls this once per connection. It is deliberately
      // read-only and returns nothing the caller did not already prove: it says
      // that a FlowBoard view is there, and answers who is signed in.
      api.registerGatewayMethod(
        'flowboard.ui.identity',
        async (opts) => {
          const client = opts?.client;
          const connId = optionalString(client?.connId);
          const profile = readConnectionProfile(client);
          // Also without a profile: a token-only client still has a FlowBoard view
          // open, and that is what the background poll is gated on.
          const known = presence.has(connId);
          presence.remember(connId);
          if (!known) {
            client?.connectionSignal?.addEventListener?.(
              'abort',
              () => {
                presence.forget(connId);
                focus.forget(connId);
              },
              { once: true },
            );
          }
          opts.respond(true, {
            dashboardUrl: adapter.dashboardUrl(),
            profileBound: Boolean(profile),
            displayName: profile?.displayName ?? null,
          });
        },
        { scope: 'operator.read', profileAccess: 'required' },
      );

      // API passthrough for the native React dashboard (T-515-1, ADR-0042).
      // Feature operations are capped by the host at 256 KiB per payload,
      // which a real board exceeds; raw Gateway methods are not. The host does
      // not schema-check them, so the adapter checks every request against
      // the allow-list in api-passthrough.js. The read lane can only GET.
      const connectionPrincipal = (client) => {
        const profile = readConnectionProfile(client);
        return {
          profileId: profile?.profileId ?? null,
          displayName: profile?.displayName ?? null,
          scopes: readConnectionScopes(client?.connect?.scopes),
          agentId: null,
          sessionKey: null,
        };
      };
      const passthroughHandler = (allowWrite) => async (opts) => {
        const params = opts?.params && typeof opts.params === 'object' ? opts.params : {};
        try {
          opts.respond(true, await adapter.passthrough(connectionPrincipal(opts?.client), params, { allowWrite }));
        } catch {
          // Never echo the cause: it can carry request headers.
          opts.respond(true, {
            status: 502,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ok: false, error: 'FlowBoard is unavailable', code: 'GATEWAY_UPSTREAM_UNAVAILABLE' }),
          });
        }
      };
      api.registerGatewayMethod(API_READ_METHOD, passthroughHandler(false), {
        scope: 'operator.read',
        profileAccess: 'required',
      });
      api.registerGatewayMethod(API_WRITE_METHOD, passthroughHandler(true), {
        scope: 'operator.write',
        profileAccess: 'required',
      });

      // The page HTML prototypes of design topics run in (T-543-24, ADR-0052). It is
      // the same for everybody and has no content, so it asks for no sign-in: a frame
      // could not send one. Only the Control UI of this Gateway may embed it.
      api.registerHttpRoute?.({
        path: PLUGIN_FRAME_PATH,
        auth: 'plugin',
        match: 'exact',
        handler: (req, res) => serveFrame(req, res, "'self'"),
      });

      // The poll is a long-lived side effect, so it belongs to a service and
      // not to `setup` (the SDK is explicit about that).
      //
      // The id must NOT be `<pluginId>:feature-events`: `defineFeaturePlugin`
      // registers a service under exactly that id for the event emitter, and
      // a second registration with the same id is silently dropped — the
      // handler never starts and nothing says so (measured on 2026.9.5,
      // `dist/plugin-sdk/feature-plugin.js`). Because that emitter service is
      // declared before `setup` runs, it is also started first, so
      // `events.emit` is already live by the time this poller ticks.
      api.registerService?.({
        id: 'flowboard:change-poll',
        start: () => poller.start(),
        stop: () => poller.stop(),
      });

      return {
        // Not a FlowBoard call at all: it records what this connection is
        // looking at so the poll above watches that board. A caller without a
        // connection (CLI, agent tool) has no page to keep fresh, so it is
        // accepted and ignored rather than refused.
        'ui.focus': (input, context) => {
          const action = context?.source === 'session-action' ? context.action : null;
          focus.remember(optionalString(action?.client?.connId), input?.project ?? null);
          return { ok: true };
        },
      };
    },
  });

  const configSchema = buildJsonPluginConfigSchema(baseline.configSchema, {
    cacheKey: 'flowboard:plugin-config',
  });

  const entry = definePluginEntry({
    id: baseline.id,
    name: baseline.name,
    description: baseline.description,
    configSchema,
    register(api) {
      featureEntry.register(api);
    },
  });

  // Re-publish the feature metadata with FlowBoard's config schema so
  // `openclaw plugins build` generates a manifest that accepts the plugin's
  // configuration. Everything else (id, name, description, activation, tools)
  // is taken unchanged from the feature contract.
  Object.defineProperty(entry, toolPluginMetadataSymbol, {
    value: { ...getToolPluginMetadata(featureEntry), configSchema: configSchema.jsonSchema },
    enumerable: false,
  });

  return entry;
}

export default createFeatureEntry;
