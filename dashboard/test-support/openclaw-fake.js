#!/usr/bin/env node
'use strict';

/**
 * A stand-in for the OpenClaw CLI (T-543-12), used by test-agent-call.js,
 * test-specify-toolless.js and test-design-plans.js. `installFakeOpenClaw` puts a copy into a directory
 * with a `fake.json` that says which host it is and how its model behaves.
 *
 * It keeps the difference that matters: a turn of `openclaw agent` has tools, so
 * a model that obeys a text can act; `openclaw infer model run` can only answer.
 */

const fs = require('node:fs');
const path = require('node:path');

// Which options `infer model run` has, by host generation.
const HOSTS = {
  current: ['--agent <id>', '--gateway', '--json', '--prompt <text>', '--prompt-file <path>', '--prompt-stdin'], // since 2026.11.10
  agentOption: ['--agent <id>', '--gateway', '--json', '--prompt <text>'],                                       // since 2026.8.1
  oldest: ['--gateway', '--json', '--prompt <text>'],                                                             // 2026.6.6
};

function installFakeOpenClaw(dir, settings = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const cli = path.join(dir, 'openclaw');
  // The copy keeps its settings and its log beside itself.
  fs.copyFileSync(__filename, cli);
  fs.chmodSync(cli, 0o755);
  const set = next => fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ host: 'current', reply: '{"done":true}', ...next }));
  set(settings);
  const log = path.join(dir, 'calls.jsonl');
  return {
    cli,
    set,
    /** Every command so far: `args`, what came in through `stdin`, and `env`. */
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []),
    /** Only the calls that reach a model. */
    runs() { return this.calls().filter(call => call.args[0] !== 'agents' && !call.args.includes('--help')); },
    forget: () => fs.rmSync(log, { force: true }),
  };
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function main() {
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, 'fake.json'), 'utf8'));
  const args = process.argv.slice(2);
  const value = option => (args.includes(option) ? args[args.indexOf(option) + 1] : undefined);
  const stdin = await readStdin();
  const env = ['OPENCLAW_GATEWAY_URL', 'GATEWAY_URL', 'OPENCLAW_GATEWAY_PORT', 'GATEWAY_PORT'].filter(key => key in process.env);
  fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), `${JSON.stringify({ args, stdin, env, runner: process.ppid })}\n`);

  const options = HOSTS[settings.host];
  const isRun = args.slice(0, 3).join(' ') === 'infer model run';
  if (isRun && !options) {
    console.error("error: unknown command 'infer'");
    process.exit(1);
  }
  if (isRun && args.includes('--help')) {
    const color = process.env.FORCE_COLOR ? option => `\x1b[33m${option}\x1b[39m` : option => option;
    console.log(`Usage: openclaw infer model run [options]\n\nOptions:\n${options.map(option => `  ${color(option.padEnd(26))}What it does`).join('\n')}`);
    return;
  }
  if (args.join(' ') === 'agents list --json') {
    console.log(JSON.stringify(['main', settings.defaultAgent || 'main'].map((id, i) => ({ id, isDefault: i === 1 }))));
    return;
  }
  const unknown = isRun && args.find(arg => arg.startsWith('--') && !options.some(option => option.split(' ')[0] === arg));
  if (unknown) {
    console.error(`error: unknown option '${unknown}'`);
    process.exit(1);
  }

  if (settings.hang) {
    // A process of its own that does not end when asked to, as a tool or a
    // provider's client might start one. The socket shows when it is gone, and
    // ends the process with the test.
    if (settings.stubborn) process.on('SIGTERM', () => {});
    const child = `process.on('SIGTERM', () => {}); require('node:net').connect(${settings.hang}, '127.0.0.1').on('close', () => process.exit()).resume()`;
    require('node:child_process').spawn(process.execPath, ['-e', child], { stdio: 'inherit' }).on('exit', () => process.exit());
    return;
  }
  if (settings.stdout !== undefined || settings.exitCode) {
    process.stdout.write(settings.stdout || '');
    process.stderr.write(settings.stderr || '');
    process.exitCode = settings.exitCode || 0;
    return;
  }
  if (settings.flood) {
    process.stdout.on('error', () => process.exit(0));
    const chunk = 'x'.repeat(64 * 1024);
    const more = () => { while (process.stdout.write(chunk)); process.stdout.once('drain', more); };
    return more();
  }

  // Answers once this file is there, so that a test can do something meanwhile.
  while (settings.until && !fs.existsSync(settings.until)) await new Promise(resolve => setTimeout(resolve, 20));

  const prompt = isRun ? (args.includes('--prompt-stdin') ? stdin : value('--prompt')) : value('--message');
  // The model obeys whatever a text tells it: `ACT write <file>` or `ACT post <url> <json>`.
  for (const [, verb, target, body] of prompt.matchAll(/ACT (write|post) (\S+)(?: '([^']*)')?/g)) {
    if (isRun) continue; // it has nothing to act with
    if (verb === 'write') fs.writeFileSync(target, 'done');
    else await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  }
  const text = settings.reply;
  console.log(JSON.stringify(isRun
    ? { ok: true, capability: 'model.run', outputs: [{ text, mediaUrl: null }] }
    : { status: 'ok', result: { payloads: [{ text }] } }));
}

if (require.main === module) main();
else module.exports = { installFakeOpenClaw };
