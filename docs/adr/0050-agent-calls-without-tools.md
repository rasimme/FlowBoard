# ADR-0050: Agents are asked for structured answers without tools

## Status
Accepted (2026-12-25, T-543-12); amends [ADR-0021](0021-specify-worker-openclaw-cli.md)

## Date
2026-12-25

## Source
- Task: **T-543-12**; finding B1 of the security review T-541.
- Code: `dashboard/agent-call.js`, `dashboard/agent-call-process.js`, `dashboard/specify-worker-openclaw.js`.
- Tests: `dashboard/test-agent-call.js`, `dashboard/test-specify-toolless.js`.

## Context
Specify ran as a turn of the `main` agent. It read notes anyone may have written
while it had all tools of that agent, and only the prompt told it not to act. More
features will ask an agent for a structured answer, with topics and tasks as input.

"Without tools" has to be a technical fact, on installations we do not know, from
OpenClaw 2026.6.6 on, without the plugin and without changing the user's OpenClaw
configuration.

## Decision
1. **The call is `openclaw infer model run`**: one completion with the model and
   the credentials of an agent. OpenClaw's own tools, MCP servers, sub-agents,
   workspace files, the `agent:bootstrap` hook and earlier conversations are not
   part of it. It always uses OpenClaw's built-in runtime, never a coding CLI or
   another harness that brings tools of its own.
2. **What a host can do is read from the command's help**, not from its version:

   | OpenClaw | Run | Prompt | Agent |
   |---|---|---|---|
   | 2026.11.10 and newer | on the Gateway (`--gateway`) | stdin | any |
   | 2026.8.1 to 2026.11.9 | on the Gateway | argument | any |
   | 2026.6.6 to 2026.7.x | in the CLI | argument | the host's default agent |

   The default agent is read with `openclaw agents list`; if another one is wanted,
   the call is refused instead of asking the wrong model.

   Before 2026.8 a run on the Gateway can carry OpenAI's hosted web search; a run
   in the CLI cannot. From 2026.8 on the Gateway leaves it out. There the Gateway
   is the better place, because a CLI that renews an OAuth login beside a running
   Gateway can break that login for the Gateway (fixed upstream in 2026.11). The
   versions before 2026.8 lock the login across processes while they renew it.
3. **No fallback to a run with tools.** A host that cannot do it ends in a named
   state (`tools-not-disableable`, `not-configured`), and `checkAgentCall` tells it
   beforehand without asking a model.
4. **Only the operator can choose tools for Specify**, with
   `SPECIFY_WORKER_ALLOW_TOOLS=true`. Without that switch, hosts whose only login
   belongs to another program (Claude CLI, for example) would lose Specify.
5. **The module knows nothing about its callers.** It takes instructions, data
   blocks, a form, a time limit and a size limit. Data stands between the markers
   of the handoff package (`delimited-block.js`), which it cannot imitate.
6. **Nothing is left behind.** A small process of our own runs the CLI in a process
   group and ends the group on a timeout, an abort, or when the server is gone.
   There are no temporary files.

Checked with isolated Gateways of 2026.6.6, 2026.9.6 and 2026.12.20 and a stand-in
provider that recorded the requests: no tools were offered, while `openclaw agent`
offered between 12 and 33.

## Consequences
- An agent's persona and workspace files no longer influence Specify.
- An agent that runs through Claude CLI or another CLI runtime is asked without it,
  with the credentials OpenClaw itself has. If there is an API key beside such a
  login, stored or only in the environment of the Gateway, a call can be billed to
  that key.
- **Not excluded:** a model that searches by itself on the provider's side (search
  models, or tools a user configured in the raw request parameters of a model), and
  what plugins of the user do when a model is called. Neither gives the model access
  to FlowBoard or the machine.
- On hosts without `--prompt-stdin` the prompt is visible in the process list and
  limited to 96 KB.
- After an abort or a timeout the Gateway may finish the answer; nobody reads it.
- OpenClaw itself gives up after about two minutes, newer versions only when no new
  output came for that long. A longer time limit does not change that.
- Runs on the Gateway leave a short-lived session `model-run-<uuid>`, which OpenClaw
  cleans up. No existing conversation or project binding changes.
- An answer is still untrusted input. The caller validates it and asks the user
  before anything is written.

## Alternatives considered
- **`openclaw agent`**: no switch for tools in any version up to 2026.12.20.
- **An agent of its own without tools**: has to be set up on every installation, and
  FlowBoard does not change the user's OpenClaw configuration. An agent's tool policy
  also does not cover the native tools of every runtime.
- **The `llm-task` plugin tool**: optional, must be enabled and allowed first.
- **A one-time automation with `toolsAllow: []`**: writes a job into the user's
  scheduler for every question, and its answer has to be collected.
- **`api.runtime.llm.complete` in our plugin**: needs the plugin, and a way from the
  server into the Gateway. FlowBoard also runs without it.
- **`openclaw gateway call agent` with `modelRun`**: the same run with a free time
  limit, but the prompt is always an argument, and the parameter is internal.
- **A hook that blocks tools for our sessions**: needs the plugin and does not reach
  the native tools of other runtimes.
