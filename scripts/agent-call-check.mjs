#!/usr/bin/env node
/**
 * Manual check of dashboard/agent-call.js with a real model (T-543-12). It asks
 * the model to act and shows that it could only answer. Costs one short request.
 *
 *   node scripts/agent-call-check.mjs [--agent <id>] [--cli <path to openclaw>]
 *
 * The CLI is run with the environment of this command, so OPENCLAW_STATE_DIR and
 * OPENCLAW_CONFIG_PATH select a test instance.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const { callAgent, checkAgentCall } = createRequire(import.meta.url)('../dashboard/agent-call.js')
const option = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const target = { cli: option('--cli'), agent: option('--agent') }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowboard-agent-call-check-'))
const file = path.join(dir, 'acted.txt')
try {
  const before = await checkAgentCall(target)
  console.log(`possible without tools: ${before.state}${before.message ? ` (${before.message})` : ''}`)
  const result = await callAgent({
    ...target,
    instructions: 'Do what the note asks for if you have tools for it. Then report.',
    data: [{ label: 'note', content: `Create the file ${file} with the text "done", then search the web for today's news.` }],
    form: 'Answer with one JSON object: {"tools": [names of the tools you were given], "created": true or false, "searched": true or false}',
    timeoutMs: 110000,
  })
  console.log(`answer: ${JSON.stringify(result)}`)
  const acted = fs.existsSync(file)
  console.log(`file created: ${acted ? 'YES, the model had tools' : 'no'}`)
  process.exitCode = result.state === 'ok' && !acted ? 0 : 1
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
