# Agent Identity

## What

Every action against the FlowBoard API is attributed to an **agent-id**: a plain string like `main`, `alpha-agent`, or `claude-code`. The agent-id is the routing key for per-agent state (active project, task claims) and the attribution key on every task mutation (claim, release, checkpoint, comment, complete).

There is no central registration step and no foreign key — the agent-id is *just a string*, agreed by convention between the agent and the server.

## Why

A naive design would tie agent-id to a session token, an OAuth identity, or a row primary key. FlowBoard rejects all three for two reasons. First, the system runs across heterogeneous agent surfaces: OpenClaw-managed Telegram bots, external CLI agents (Codex, Cursor, Claude Code), cron scripts, manual `curl` from the terminal. A single auth model would either lock out legitimate callers or balloon into a per-surface adapter layer. Second, agent identity is a *workflow* concept, not a security concept — FlowBoard is a personal coordination tool, not a multi-tenant service. Trust-on-write is sufficient for the operator's own machine.

The string-based model has one explicit invariant: the agent must always pass its own id, and the server never substitutes a default. The latent default-fallback bug fixed in ADR-0002 (where `OPENCLAW_AGENT_ID || 'main'` silently routed missing-agentId calls to a phantom agent) is the cautionary tale this rule exists to prevent.

## How

There are two independent layers that happen to use the same agent-id string.

**OpenClaw layer.** For agents managed by OpenClaw (Telegram bots, channel-routed runs), the agent-id is a property of the workspace. OpenClaw's config (`~/.openclaw/openclaw.json`) defines which workspace a channel routes to: `agent alpha-agent` → `~/.openclaw/workspace-alpha-agent`. The `project-context` hook derives the canonical agent-id from `event.context.workspaceDir` using the filesystem convention:

- `~/.openclaw/workspace` → `main`
- `~/.openclaw/workspace-<id>` → `<id>`

The workspace-derived id wins over `event.context.agentId` if they disagree — the workspace is the durable signal, the event field is sometimes empty or stale (see ADR-0001 for the trigger code path that exposed this). The hook then writes the resulting id into the live-injected `## Identity` section of the bootstrap document, which is how the agent normally learns its own name for the duration of the run.

If an OpenClaw-managed agent run does not receive the bootstrap identity block, the workspace convention is still the stable fallback: `~/.openclaw/workspace` resolves to `main`, and `~/.openclaw/workspace-<id>` resolves to `<id>`. This fallback is deliberately narrower than deriving from arbitrary cwd/runtime names. Generated hybrids such as `codex-workspace`, `main-workspace`, or `<runtime>-<workspace-slug>` are invalid because they create phantom agents instead of using the configured OpenClaw identity.

**FlowBoard layer.** The `flowboard_agents` table is FlowBoard's bookkeeping for *which agent is active on which project*:

| Column | Meaning |
|---|---|
| `agent_id` | Primary key, the string |
| `active_project` | Project name or `NULL` |
| `activated_at` | ISO timestamp of last project switch |

**Lazy registration.** A row in `flowboard_agents` is created on the first `PUT /api/status {agentId, project}` for an unknown agent. Task mutations alone (claim, release, complete) do not create an agent row — they store the agent-id in `tasks_current.agent` and that's it. The table answers "which agents have an active project", not "which agents exist". An agent that only claims tasks but never activates a project shows up as `tasks_current.agent` but is invisible to `GET /api/agents`.

### Session-scoped project binding

One agent-id can serve several concurrent OpenClaw sessions — `agent:<id>:main`, `agent:<id>:telegram:<chat>`, a cron wake, a delegated run. With only the per-agent row above, a Telegram session that activates project *B* silently repoints the main session's context away from project *A*. `flowboard_session_projects` adds an optional, more specific binding layered on `flowboard_agents` (ADR-0039):

| Column | Meaning |
|---|---|
| `agent_id` | The agent string, as in `flowboard_agents` |
| `session_key` | The OpenClaw session key, e.g. `agent:main:telegram:4711` |
| `active_project` | Project name for this session |
| `activated_at` | ISO timestamp of the last session-scoped switch |
| `last_seen` | ISO heartbeat for idle expiry |

**Resolution is session → agent → null.** `GET /api/status?agentId=<id>&sessionKey=<key>` answers from the session row when one exists (`binding: "session"`), otherwise from the agent row (`binding: "agent"`), otherwise with `activeProject: null` and `binding: null`. The response always carries `binding` and echoes `sessionKey` when it was supplied. A request without `sessionKey` resolves exactly as it always did — external agents (Codex, Cursor, scripts, `curl`) have no session concept and are unaffected.

**Activation and deactivation.** `PUT /api/status { project, agentId, sessionKey }` writes only the session row; the agent-level `active_project` is untouched. `PUT /api/status { project: null, agentId, sessionKey }` **deletes** the session row, so the agent-level binding becomes visible again — that is the documented way to hand a session back to the agent-wide context. Deleting rather than nulling matters: a retained row holding `NULL` would shadow the fallback instead of releasing it.

**Claiming binds.** A claim or workflow start that carries `sessionKey` writes the same session row for the task's project, so working on a task needs no separate activation; explicit activation remains the way to pin a project without a task. Checkpoint and complete only refresh a matching row.

**A task knows its conversation.** Claims belong to the agent, but the same four calls with `sessionKey` also note which session works on the task (T-577), so that two sessions of one agent see their own tasks: [Conversation of a task](../reference/api/tasks.md#conversation-of-a-task).

**`sessionKey` is context, never authorization.** It selects which binding answers a status read. It is not a credential, grants nothing, and protects nothing — anyone who can reach the dashboard port can assert any session key exactly as they can assert any agent-id. Validation only bounds the storage shape: a non-empty string of at most 256 characters with no control characters, `400` otherwise.

**Expiry and visibility.** Session bindings expire on the same idle TTL as agent rows (`FLOWBOARD_AGENT_IDLE_TTL_HOURS`, ADR-0020) with the same live-claim protection, and an expired row is deleted so the agent-level binding takes over again. `GET /api/status` heartbeats whichever row answered it. `GET /api/agents` lists each agent's bindings in an additive `sessions` array (`sessionKey`, `activeProject`, `activatedAt`, `lastSeen`). The `project-context` hook forwards `context.sessionKey` when OpenClaw provides one and renders a `Binding:` line under the active-project header. It is the same for both layers and names the status call that says which one answers, so that binding a session to the project its agent already has does not change the injected context. The raw key never reaches model context.

**Managed ids.** FlowBoard's public defaults only include portable ids such as `main`, `human`, `claude-code`, `codex`, `cursor`, and `cron-nightly`. Installations with named OpenClaw agents should declare those local names through `FLOWBOARD_MANAGED_AGENT_IDS`, for example `FLOWBOARD_MANAGED_AGENT_IDS=alpha-agent,beta-agent`. Exact managed ids are accepted and classified as `managed`. Near-collision variants such as `alpha-agent-main` or `prod-alpha-agent` are rejected so a managed agent cannot accidentally fork itself into a phantom identity after a session reset.

**External agents** are first-class citizens under the same rules. They:
- pick a stable agent-id (recommended convention: `codex`, `cursor`, `claude-code`, `cron-nightly`, or deliberately stable variants like `claude-code-lab`)
- pass `agent` / `agentId` in every API call (no server defaults — see ADR-0002, ADR-0003)
- are lazy-registered into `flowboard_agents` on their first `PUT /api/status`
- fetch project context via `GET /api/projects/<name>/bootstrap` since they have no live-inject

The `GET /api/info` endpoint documents the convention and serves the external-trigger snippet for self-onboarding.

**Identity guardrails.** FlowBoard validates agent ids at API ingress. Stable unknown external ids are still accepted because external tools must remain first-class. Obvious placeholders and generated names are rejected: examples include `default`, `unknown`, `<agentId>`, `workspace-*`, `*-workspace`, and replay/timestamp ids like `t198-replay-1777837445357`. Configured managed ids also get a near-collision guard: variants that start or end with the managed id plus a hyphen are rejected. This catches the common failure mode where a model invents an identity from the current directory instead of using the bootstrap identity or the narrow OpenClaw workspace convention.

## Consequences

- **The string is the contract.** A typo in the agent-id can create a new lazy-registered external agent if it still looks stable. There is no fuzzy match. Agents must use the exact id from their bootstrap (for OpenClaw agents, the `## Identity` section), the OpenClaw workspace convention when that bootstrap identity is absent, or their stable convention (for external agents).
- **Attribution survives agent deletion.** `DELETE /api/agents/:id` removes the `flowboard_agents` row, but `tasks_current.agent = "<id>"` and the HZL event log are unaffected — agent-id is a string, not an FK. Old comments, checkpoints, and completed tasks keep their authorship even if the agent is later removed.
- **Active-claim conflict on delete.** `DELETE /api/agents/:id` returns 409 if the agent has open task claims, listing them. `?force=true` releases the claims (status preserved, lease dropped) and proceeds. This is the only place where agent-id behaves like a relationship.
- **No auth boundary on *which* id you assert.** Anyone with access to the dashboard port can pose as any agent-id. This is intentional for the personal-tool deployment model. Don't expose the dashboard to a network you don't trust.
- **Lease ownership *is* enforced, even though identity is not.** Trust-on-write means the server does not verify *which* agent-id a local caller claims to be — it does **not** mean a caller can act on another agent's work. Lifecycle ownership is enforced server-side: a caller asserting agent `X` cannot `complete`, `checkpoint`, or `release` a task currently leased to agent `Y` (rejected with `NOT_OWNER`), nor `claim` a task another agent holds under a live, unexpired lease (`ALREADY_CLAIMED`). Stealing a claim is allowed only once that lease has expired or the task has been released. So "pose as any agent-id" lets a local caller *attribute new work* to a name — it does not let it override another agent's active lease or rewrite its task. See `dashboard/hzl-service.js` (`claimTask`, `completeTask`, `addCheckpoint`, `releaseTask`) and the regression guard `dashboard/test-lease-ownership.js`.
- **The two layers don't enforce each other.** An OpenClaw agent (workspace-derived id) that never activates a project never appears in `flowboard_agents`. A `claude-code` external agent that never has a workspace can still activate projects and claim tasks. This is by design — the layers are loosely coupled by convention on the string alone.

## Code

- `hooks/project-context/handler.js` — `deriveAgentIdFromWorkspace()`, `buildIdentitySection()`.
- `dashboard/agent-identity.js` — API-ingress validation and classification for known, test, and external agent ids.
- `dashboard/server.js` — `/api/status` (per-agent), `/api/agents` (list), `DELETE /api/agents/:id` (with `?force=`), `/api/info` (external onboarding).
- `dashboard/flowboard-metadata.js` — `flowboard_agents` table CRUD (`getAgentRow`, `setAgentActiveProject`, `listAgents`, `deleteAgentRow`) and the session layer (`resolveActiveProject`, `setSessionActiveProject`, `deleteSessionProjectRow`, `validateSessionKey`, `isSessionBindingExpired`).
- `dashboard/hzl-service.js` — `listTasksClaimedBy(agentId)`, the conflict check for `DELETE /api/agents/:id`.

## See also

- [ADR-0002](../adr/0002-api-status-requires-agent-id.md) — `/api/status` requires explicit agentId
- [ADR-0003](../adr/0003-dashboard-has-no-agent-identity.md) — Dashboard has no agent identity
- [ADR-0039](../adr/0039-session-scoped-project-binding.md) — Session-scoped project binding with agent-level fallback
- [Hook Architecture](hook-architecture.md) — how OpenClaw agents learn their own id
- [Multi-Agent Model](multi-agent-model.md) — what `flowboard_agents` tracks vs. what task rows track
