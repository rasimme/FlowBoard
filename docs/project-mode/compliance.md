# Compliance & Contract Monitoring

## Purpose

Monitoring of FlowBoard contract adherence: content hygiene, the `AGENTS.md` snippet, and task execution.

## Content Hygiene

Human-readable FlowBoard content is UTF-8 and language-neutral. Compliance
checks may report two classes of suspicious content:

- **Mojibake**: encoding damage such as `Ã¼`, `Ã¶`, `ÃŸ` or replacement
  characters.
- **ASCII transliteration**: likely natural-language text flattened to ASCII
  where Unicode should have been preserved, for example German words like
  `fuer`, `Pruefung` or `Koerperschaftsteuer` in project notes, specs or task
  descriptions.

The doctor is intentionally report-first. It skips code fences, inline code,
URLs, JSON-like lines and slug-like technical identifiers, and it does not apply
blind global replacements. Review the findings before editing content.

```bash
node dashboard/content-hygiene-doctor.js --root ~/.openclaw/projects/<project>
curl -s http://127.0.0.1:18700/api/projects/<project>/tasks > /tmp/tasks.json
node dashboard/content-hygiene-doctor.js --root ~/.openclaw/projects/<project> --tasks-json /tmp/tasks.json
```

## AGENTS.md Snippet

The installed `AGENTS.md` snippet is only a minimal trigger (at most 30 lines): injected-context detection, scoped status fallback, lightweight context fetch, rule pointers. Workflow, endpoint, error and retry details belong in the rule sections.

```bash
node dashboard/snippets-doctor.js [--base <openclaw home>]
```

It reports `AGENTS.md` files with a legacy (byte-identical), `[DIVERGENT]` or `[MISSING]` block and exits 2 while a divergent or missing one remains. Without `--apply` it changes nothing. `--apply` replaces byte-identical legacy blocks; `--apply --migrate` also force-replaces divergent ones and appends the snippet to files that have none (a `.bak-<ts>` copy is written). These edit agent instruction files: run them only when the user asks.

`drift-region-not-found` means an edited block could not be located: merge by hand against `snippets/AGENTS-trigger.md`.

`GET /api/snippets/status` reports the same for the dashboard (`chip` is `null` when nothing needs attention). Its advisory that the gateway started before `openclaw.json` changed is cleared by restarting the OpenClaw gateway.

## Task Execution Compliance

### Routed-Unclaimed Detection

When an agent is routed (soft-assigned) to a task but fails to claim it, the task enters a suspicious state.

Typical causes: the agent never started, crashed before claiming, or did not follow the handoff's startup steps.

**Detection:**
```
GET /api/tasks/stuck
```

The endpoint is cross-project; filter by `project` in the response if needed.

### Rejected Unclaimed Writes (T-526)

FlowBoard refuses `checkpoint` and `complete` from an agent that holds no
claim on the task (`409 NOT_CLAIMED`, see `agent-bridge`). The refusal tells
the agent what to do, but it would otherwise leave no trace for the operator,
so every refusal is recorded:

- **Stored:** time, project, task, agent, `sessionKey` (if sent), action
  (`checkpoint`/`complete`) and the checkpoint text shortened to 200
  characters, in the `flowboard_rejected_writes` table of the FlowBoard
  metadata database — not in the task's event history.
- **Bounded:** rows older than 7 days are pruned, and the table keeps at most
  1000 rows.
- **Visible:** `GET /api/tasks/stuck` returns `stuck.rejectedUnclaimed`, the
  refusals of the last 24 hours grouped per agent and task with `count`,
  `firstAt`, `lastAt`, `actions`, `sessionKey` and `lastMessage`.
- **Resolved:** once the same agent claims the task (`claim` or
  `workflows/start`), its earlier refusals for that task are marked resolved
  and drop out of the list.
- **Quiet:** the entries are not part of `combined` and never produce a stuck
  reminder. A repeated entry for one agent points at a prompt or contract that
  skips the claim step, not at stuck work.

```bash
curl -s http://127.0.0.1:18700/api/tasks/stuck | jq '.stuck.rejectedUnclaimed'
```

### Checkpoint Health

Tasks with infrequent checkpoints indicate potential stalling or agent disconnection.

**Thresholds:**
- **General stuck-list read**: 10 minutes by default (`GET /api/tasks/stuck`;
  retained for compatibility)
- **Scheduler/notifiable check and manual Retry**: 30 minutes by default,
  configurable via `STALE_THRESHOLD_MINUTES`
- **Per-task override**: positive `staleAfterMinutes` replaces the applicable
  global stale threshold
- **Expired lease**: lease end-time in the past

**Monitoring:**
```bash
curl -s http://127.0.0.1:18700/api/tasks/stuck | jq '.stuck'
```

### Stuck Notification Routing (T-434)

Stuck reminders are **session-safe**: the stuck-check pipeline (and the opt-in completion notifier) never points `/hooks/agent` at a live `agent:<x>:main` session key. The gateway runs `/hooks/agent` as an isolated turn and force-rolls the targeted key, which resets that conversation's context — pointing it at an interactive session wiped the operator's main session every scheduler round (incident 2026-07-06).

| Audience | Channel | Mechanism |
|----------|---------|-----------|
| Every stuck task | Board state | One transient `stuckIndicator`, updated in place and throttled by the notification window; no reminder comment |
| The actively claiming agent (any type) | Pull | `GET /api/status` returns `attention.stuckTasks` for the requesting agent |
| Gateway default agent (`FLOWBOARD_WAKE_AGENT`) | Push, non-destructive | `/hooks/wake` system event — enqueued into the existing session, never resets it |
| Operator (unowned tasks only) | Isolated triage turn | `/hooks/agent` on the dedicated throwaway key `agent:main:flowboard-stuck-check` |

Other gateway agents get no push: the public gateway hook surface has no per-agent, non-destructive wake primitive. Their reminder channel is the board state above.
