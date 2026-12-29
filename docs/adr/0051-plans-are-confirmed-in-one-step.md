# ADR-0051: Planned tasks are confirmed by a person and written in one step

## Status
Accepted (2026-12-26, T-543-15); builds on [ADR-0050](0050-agent-calls-without-tools.md)

## Date
2026-12-26

## Source
- Task: **T-543-15**.
- Code: `dashboard/design-plans.js`, `dashboard/design-plan-request.js`, `dashboard/design-plan-proposal.js`, `dashboard/design-plan-store.js`.
- Test: `dashboard/test-design-plans.js`.

## Context
An agent can propose the tasks a design topic still needs. It reads text anyone may
have written, and its answer is as untrusted. It also changes existing tasks, which
people and other agents work on meanwhile. A half written plan would leave tasks
nobody asked for, and taking back changes one by one can overwrite those of others.

Creating several tasks was undone step by step until now, which a killed process
prevents. Tasks lie in two databases, the events and what is read from them.

## Decision
1. **Propose and confirm are two requests, and only the second one writes.** Asking
   the agent takes longer than a request through the Gateway may, so it is started
   and then asked for.
2. **The agent has no tools, without an exception.** `SPECIFY_WORKER_ALLOW_TOOLS`
   does not count here. A host that cannot do it gets the reason, before any agent
   is started.
3. **An answer is data.** Only title, description, acceptance, place, main task and
   the task to change are read from it, each within limits. An entry that breaks a
   rule is left out and named. Status, agent, priority and project cannot come from it.
4. **A confirmation is about what was shown.** Topic and tasks are compared again
   right before writing. If one of them is different, nothing is written.
5. **All of it is one transaction**, with both databases locked, and nothing yields
   between the last check and the commit. So taking it back cannot touch a change of
   somebody else, and a process that is killed leaves nothing behind.
6. **The same transaction notes what the plan made** (`design_plans`). A repeated
   confirmation finds that note, also after a restart, and creates nothing.
7. **The events are committed first and count.** The note names its events. If the
   second commit did not happen, they are applied from there: at once, before the next
   plan is written, or at the next start. What changed since counts: later changes of
   the same tasks are applied once more after them.
8. **A main task takes no begun work along.** If a plan moves it to another version,
   subtasks that show its reference and are being worked on or finished get the old
   one as their own first, in the same transaction. Those nobody has begun follow it.
9. **Plans live in memory only.** They are limited in number and age, and end with
   the server. Nothing is lost by it but a proposal.

## Consequences
- A plan needs to be made again after a restart. Its id says that this is the reason.
- Any change of the topic counts, also a correction with `editorial: true` and an
  assumption that is confirmed (T-543-20): an agent may have planned around it. White
  space does not count. The text of a version can be another one without a new number, and
  nobody can tell afterwards whether that was only language.
- Two plans for one topic do not both create tasks: after the first one the second
  names the tasks that are new.
- The step waits up to a second for a locked database, and the server with it.
- **What remains:**
  - After a loss of power (not of the process) the last commits can be missing, of
    one database or both, as for every write of FlowBoard (`synchronous=NORMAL`).
    Tasks can then be missing, or be shown without their events.
  - If the second commit fails and cannot be made up for, for example on a full disk,
    the tasks are saved but cannot be used until the next request about the plan or
    the next start completes them. The answer says so (`PLAN_NOT_FINISHED`). Until
    then changing a new task fails, and a changed one shows its old text. If anything
    of it that FlowBoard keeps beside title and description changes in this time
    (status, claim, reference, order, work state, a lease of its own, the trash), it
    keeps the older version of the topic, because these fields are written together;
    whoever takes it sees the difference. For the same reason a subtask that is being
    worked on or finished loses the older version it got under point 8, for example
    if it is only put in another order: it then shows the new version of its main
    task, and nobody is told. A new subtask whose main task was deleted in this time
    appears below the deleted one.
  - If `flowboard-cache.db` is missing, FlowBoard is locked (T-548). If it was never
    used by a FlowBoard that knows plans, nothing is completed: these tasks would be a small part of what it lacks.
    The log says so. An old one that such a FlowBoard has started with before the
    first plan cannot be told from one that only missed the plans: these are
    completed, and the rest of what it lacks stays missing without a word. So the
    files are restored as a pair, as `docs/project-mode/hzl.md` describes.
  - If only `flowboard.db` was restored, the other file is ahead of it. The next start
    counts plans from the last event there is, so that later ones are completed again;
    what else the two files disagree on stays as it is.
  - The policy ledger is a file. Entries for tasks that were taken back stay in it.
  - A file that is edited in the moment between the check and the commit is a new
    version. The tasks refer to the one they were planned for, and whoever takes them
    sees the difference.

## Alternatives considered
- **Undo step by step**, as creating tasks does: not after a crash, and it has to
  decide whether a task it wants to restore was changed by somebody else.
- **One database for both** (`ATTACH`): SQLite does not commit several files in one
  step in WAL mode, so the gap would stay.
- **Keep plans in the database**: a proposal that outlives a restart is about a topic
  and tasks of an earlier moment, and would need cleaning up.
- **Use the Specify session**: it is about notes and specs, asks questions, and only
  creates tasks. Only the call of the agent is shared.
