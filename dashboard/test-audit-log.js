'use strict';

/**
 * T-417-16: append-only destructive-action audit log.
 *
 * Answers the ClawHub "Excessive Agency / no traceability" concern: every
 * destructive API action is recorded as one append-only JSONL line. The logger
 * MUST be fail-soft — a logging error can never break the request it audits.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { auditCaller, auditDestructive } = require('./audit-log.js');

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log(`  ✅ ${m}`); } else { fail++; console.error(`  ❌ ${m}`); } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-audit-'));
const dir = path.join(tmp, '.audit');

console.log('# audit-log (T-417-16)');

// 1. appends one JSONL line with the expected fields + creates .audit/
const r1 = auditDestructive({ action: 'task.hard-delete', project: 'p1', target: 'T-9', actor: 'agent-x' }, { dir });
ok(r1 === true, 'returns true on success');
ok(fs.existsSync(path.join(dir, 'destructive.log')), '.audit/destructive.log created');
const lines1 = fs.readFileSync(path.join(dir, 'destructive.log'), 'utf8').trim().split('\n');
ok(lines1.length === 1, 'exactly one line appended');
const e1 = JSON.parse(lines1[0]);
ok(e1.action === 'task.hard-delete' && e1.project === 'p1' && e1.target === 'T-9' && e1.actor === 'agent-x',
  'entry records action/project/target/actor');
ok(typeof e1.ts === 'string' && !Number.isNaN(Date.parse(e1.ts)), 'entry has an ISO timestamp');

// 2. append-only (does not overwrite)
auditDestructive({ action: 'trash.empty', project: 'p1', target: null, actor: 'agent-y' }, { dir });
const lines2 = fs.readFileSync(path.join(dir, 'destructive.log'), 'utf8').trim().split('\n');
ok(lines2.length === 2, 'second call appends (append-only)');

// 3. fail-soft: an unwritable log path must NOT throw into the caller
let threw = false;
try { auditDestructive({ action: 'x', project: 'p', target: 't', actor: 'a' }, { dir: '/dev/null/cannot-write' }); }
catch { threw = true; }
ok(threw === false, 'never throws when the log cannot be written (fail-soft)');

// 4. actor resolution precedence
const is = (req, wanted, message) => ok(JSON.stringify(auditCaller(req)) === JSON.stringify(wanted), `${message} (${JSON.stringify(auditCaller(req))})`);
const local = { ip: '127.0.0.1' };
is({ ...local, user: { id: 7, agentId: 'a1' }, body: { actor: 'b1' } }, { actor: 'session:7', agentId: 'a1', claimedActor: 'b1' }, 'a login is the actor, whatever the body says');
is({ ...local, serviceCaller: { source: 'openclaw-gateway', profileId: 'p1' }, body: { actor: 'session:7' } }, { actor: 'gateway:p1', claimedActor: 'session:7' }, 'so is a profile the Gateway has checked');
is({ ...local, body: { actor: 'b1' } }, { actor: 'local:operator', claimedActor: 'b1' }, 'a name in the body is only a claim');
is({ ...local, body: { actor: { a: 1 } } }, { actor: 'local:operator' }, 'and only if it is a text');
is({ ip: '192.0.2.1', body: { actor: 'x'.repeat(500) } }, { actor: 'agent:unverified', claimedActor: 'x'.repeat(128) }, 'from elsewhere without a login nobody is known, and a claim is short');
is(undefined, { actor: 'agent:unverified' }, 'no request, no actor');
auditDestructive({ action: 'x', project: 'p', target: 't', ...auditCaller({ ...local, body: { actor: 'b1' } }) }, { dir });
const e3 = JSON.parse(fs.readFileSync(path.join(dir, 'destructive.log'), 'utf8').trim().split('\n').at(-1));
ok(e3.actor === 'local:operator' && e3.claimedActor === 'b1', 'both are in the log');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n✅ ${pass} passed, ❌ ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
