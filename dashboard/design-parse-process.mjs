/**
 * Runs parseTopic in a process of its own (T-543-2). design-parse-host.js kills
 * it when a text takes too long, and it ends alone when a text takes too much
 * memory: a heap limit on a worker thread can take the whole server with it.
 */
import { Worker } from 'node:worker_threads'
import { parseTopic } from './design-format.mjs'

// Parsing is synchronous, for minutes with a hostile text, so a second thread
// watches over it: it ends the process when the server that started it is gone,
// or when it grows too large (ending here leaves no crash report behind).
const WATCHDOG = `
const { workerData: { parent, bytes } } = require('node:worker_threads')
setInterval(() => {
  if (process.ppid !== parent || process.memoryUsage.rss() > bytes) process.kill(process.pid, 'SIGKILL')
}, 25)
`
new Worker(WATCHDOG, { eval: true, workerData: { parent: process.ppid, bytes: Number(process.argv[2]) * 1024 * 1024 } }).unref()

process.on('disconnect', () => process.exit(0))
process.on('message', ({ job, text }) => {
  try {
    process.send({ job, parsed: parseTopic(text) })
  } catch (error) {
    process.send({ job, failed: String(error?.message || error).slice(0, 200) })
  }
})
process.send({ ready: true })
