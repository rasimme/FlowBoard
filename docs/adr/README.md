# Architecture Decision Records (ADRs)

Immutable records of architectural decisions that shaped FlowBoard. Each ADR captures *what was decided, when, and why* — once accepted, an ADR is not edited. If a later decision overrides an earlier one, a new ADR supersedes the old.

## Template

Each ADR follows the [Nygard-style](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html) template:

```markdown
# ADR-NNNN: <decision title>

## Status
Draft | Accepted | Superseded by ADR-MMMM

## Date
YYYY-MM-DD

## Source
The artefact this ADR distils. Concrete reference required for `Status: Accepted`:
- private spec (`specs/T-XXX-name.md` in operator's local FlowBoard project), or
- public commit `<hash>` and message, or
- code comment at `<file:line>`.

ADRs without a concrete source artefact stay `Status: Draft`.

## Context
The forces that influenced the decision.

## Decision
What we decided to do.

## Consequences
What follows — positive and negative.
```

## Numbering

ADRs are numbered monotonically: `0001`, `0002`, …. Numbers are assigned at merge time to avoid collisions on parallel branches.

## Index

<!-- Accepted ADRs only. Drafts are not linked from llms.txt or the index. -->

- [ADR-0001](0001-live-inject-bootstrap.md) — Project context delivered via live-inject, not file-write (2026-05-01)
- [ADR-0002](0002-api-status-requires-agent-id.md) — `/api/status` requires an explicit agentId (2026-04-30)
- [ADR-0003](0003-dashboard-has-no-agent-identity.md) — The dashboard service has no agent identity (2026-04-30)
- [ADR-0004](0004-disk-bootstrap-is-non-authoritative.md) — On-disk `BOOTSTRAP.md` is non-authoritative (2026-05-01)
- [ADR-0005](0005-minimal-trigger-and-lazy-rules.md) — Minimal-trigger snippet + lazy rule loading (2026-05-02)
- [ADR-0006](0006-structural-fingerprinting-for-snippet-drift.md) — Multi-phrase structural fingerprinting for snippet drift detection (2026-05-02)
- [ADR-0007](0007-hzl-task-bridge-and-brain-muscle-split.md) — HZL Task-Bridge + Brain/Muscle split (umbrella, retroactive 2026-04-01)
- [ADR-0008](0008-hzl-single-writer-constraint.md) — HZL DB single-writer constraint (retroactive 2026-04-01)
- [ADR-0009](0009-blocked-as-flag-not-status.md) — `blocked` is a flag, not a status (retroactive 2026-04-01)
- [ADR-0010](0010-subtask-depth-max-one.md) — Subtask depth hard-capped at one level (retroactive 2026-04-01)
- [ADR-0011](0011-external-agent-discovery.md) — External-agent discovery via `/api/info` and self-onboarding snippet (2026-04-30)
- [ADR-0012](0012-canvas-migration-deferred.md) — Canvas migration deferred — vanilla retained pending scope review (2026-05-03; superseded by ADR-0024)
- [ADR-0013](0013-x-openclaw-agent-id-header-dual-acceptance.md) — `x-openclaw-agent-id` header accepted as alternative to `?agentId=` on `/api/status` (2026-04-30)
- [ADR-0014](0014-canvas-state-as-json-not-event-sourced.md) — Canvas state in `canvas.json` per project, not HZL event-sourced (retroactive 2026-04-01; superseded by ADR-0025)
- [ADR-0015](0015-specify-sessions-ram-only.md) — Specify sessions are RAM-only — no DB persistence (2026-05-02)
- [ADR-0016](0016-specify-persist-step-ordering.md) — Specify PERSIST step — strict ordering as rollback contract (2026-05-02)
- [ADR-0017](0017-project-drift-and-heal.md) — Project drift detection and `healProject()` recovery path (2026-05-22)
- [ADR-0018](0018-hzl-filesystem-rollback-detection.md) — HZL filesystem-level rollback detection via boot watermark (2026-05-22)
- [ADR-0019](0019-frontend-runtime-foundation.md) — Frontend runtime foundation owns task UI state convergence (2026-05-29)
- [ADR-0020](0020-agent-idle-auto-deactivation.md) — Agent idle auto-deactivation via `last_seen` heartbeat, lease-protected TTL (2026-06-05)
- [ADR-0021](0021-specify-worker-openclaw-cli.md) — Specify worker as OpenClaw CLI one-shot; no dedicated agent, no FlowBoard LLM layer (2026-06-10)
- [ADR-0022](0022-parent-status-aggregation-review-gate.md) — Parent status aggregation — one rule, review-gated (2026-06-11)
- [ADR-0023](0023-overview-sdui-trusted-registry.md) — Overview — server-driven UI with a trusted widget registry (2026-06-11)
- [ADR-0024](0024-canvas-react-migration.md) — Canvas migrated to React — logic-preserving port, no vanilla runtime left (2026-06-12)
- [ADR-0025](0025-canvas-state-in-db.md) — Canvas state in relational DB tables — gated migration off `canvas.json` (2026-06-12)
- [ADR-0026](0026-frontend-architecture-invariants.md) — Frontend architecture invariants — no reintroduced `window.*` globals, single task-state path; enforced by the runtime-guardrails test (2026-06-15)
- [ADR-0027](0027-agent-doc-separation.md) — Agent-facing docs split by home — trigger (`AGENTS.md`) vs project dev-rules (`PROJECT.md`) vs repo conventions (`CONTRIBUTING`) (2026-06-16)
- [ADR-0028](0028-auth-model-middleware.md) — Auth model: one `/api/` middleware gated on origin + credentials + config; loopback-trusted, production fail-closed on non-loopback binds (2026-06-16; amended by T-509)
- [ADR-0029](0029-local-first-single-operator-security-boundary.md) — Local-first single-operator security boundary: loopback == operator, attribution-not-authorization; multi-user/RBAC out-of-scope (OpenClaw is single-user); enforce accidental-damage invariants + audit instead (2026-06-25; premise amended in part by ADR-0037)
- [ADR-0030](0030-multi-bot-identity-and-session-rebinding.md) — Multi-bot identities are ordered and fresh init-data rebinds sessions (2026-08-17)
- [ADR-0031](0031-canonical-work-state-and-transient-indicator.md) — Canonical work state, one transient indicator, and explicit non-destructive actions (2026-08-17; supersedes the execution-context portion of ADR-0009)
- [ADR-0032](0032-dashboard-snapshot-and-rate-limit-lanes.md) — Versioned dashboard snapshot and isolated rate-limit lanes (2026-08-24)
- [ADR-0033](0033-server-authoritative-principal-and-specify-confirmation.md) — Server-authoritative principal resolution + verified-human Specify confirmation; caller identity/approval fields are descriptive-only; loopback admission is not human authority (2026-08-24; extended by ADR-0037)
- [ADR-0034](0034-project-scoped-governance-rollout.md) — Project-scoped compat/enforce governance rollout with observation telemetry and manual rollback (2026-08-24; superseded by ADR-0035)
- [ADR-0035](0035-task-form-not-authorization.md) — Task discipline and structure review are form checks, not task-creation authorization (2026-08-25)
- [ADR-0036](0036-portable-project-review-bundles.md) — Portable project review bundles are create-only application documents (2026-08-26)
- [ADR-0037](0037-trusted-collaborators-and-native-control-ui.md) — Trusted collaborators and a native Control UI that runs with operator authority (2026-09-20; amends the premise of ADR-0029, extends ADR-0033)
- [ADR-0038](0038-workboard-coexistence-flowboard-canonical.md) — Workboard coexistence — FlowBoard stays the canonical task store; link, never mirror (2026-09-20)
- [ADR-0039](0039-session-scoped-project-binding.md) — Session-scoped project binding with agent-level fallback; `sessionKey` is context, never authorization (2026-09-20)
- [ADR-0040](0040-gateway-verified-principal-via-service-credential.md) — Gateway-verified principal via a loopback service credential; `X-FlowBoard-Gateway-*` headers are attribution only after the token matched (2026-09-20; extends ADR-0033)
- [ADR-0041](0041-default-dashboard-port-18700.md) — Default dashboard port 18700, clear of OpenClaw's Gateway-derived ports; updates keep an existing install's port (2026-09-25)
- [ADR-0042](0042-gateway-api-passthrough-for-native-dashboard.md) — Gateway API passthrough for the native React dashboard: two raw Gateway methods behind an explicit path allow-list (2026-11-14; extends ADR-0040)
- [ADR-0043](0043-claim-required-for-agent-task-writes.md) — Claim required for agent task writes: checkpoint and complete on an unclaimed task answer `409 NOT_CLAIMED` with the fix in the body; refusals are recorded; `PUT` stays ungated (2026-11-17)
- [ADR-0044](0044-project-activity-from-live-claims-and-recent-bindings.md) — Project activity is derived from live claims and recent session bindings; it drives the sidebar dot and the viewer's start project (2026-11-17)
- [ADR-0045](0045-bounded-transient-noise-compaction.md) — Bounded exception to the append-only events table: offline, archived compaction of transient stuck-indicator noise and no-op metadata rewrites; the monitor persists only material indicator changes (2026-12-14)
- [ADR-0046](0046-host-allowlist-for-loopback-admission.md) — Host allowlist for loopback admission: answer only for loopback names, IP literals and configured host names (`421` otherwise); closes DNS-rebinding reads while loopback agents stay credential-free (2026-12-19; builds on ADR-0029, ADR-0033)
- [ADR-0047](0047-spec-changes-through-the-spec-route.md) — Specs are changed through the spec route with a mandatory file version; only the task's own spec, under the path rules of the file API (2026-12-24)
- [ADR-0048](0048-bootstrap-names-rules-instead-of-embedding-them.md) — The bootstrap names the rules instead of embedding them: task state, `PROJECT.md`, rules list and when to load which; `?rules=full` returns the former full document (2026-12-24; changes the endpoint default described with ADR-0005)
- [ADR-0049](0049-design-topics-are-files.md) — Design topics are Markdown files in the project; the database only keeps their versions, a task has its own reference to a topic, and a topic is never required (2026-12-24)
- [ADR-0050](0050-agent-calls-without-tools.md) — Agents are asked for structured answers through `openclaw infer model run`, without tools; hosts that cannot do it are reported, never run with tools instead (2026-12-25; amends ADR-0021)
- [ADR-0051](0051-plans-are-confirmed-in-one-step.md) — An agent without tools proposes tasks for a design topic, a person confirms them; what was confirmed is written in one transaction with a note of it, so nothing is half done or done twice (2026-12-26; builds on ADR-0050)
- [ADR-0052](0052-prototypes-run-only-with-proven-isolation.md) — HTML prototypes of design topics run in a page without content, and only where the browser proves at runtime that it refuses every connection they open; that a click with Alt can still send what was typed is an accepted risk; elsewhere the preview image is shown and no HTML is loaded; for agents HTML is only ever a link (2026-12-27; builds on ADR-0029, ADR-0037, ADR-0049)

## See also

- [Concepts](../concepts/) — the *why* layer (current architecture truth)
- [llms.txt](../../llms.txt) — agent-facing index
