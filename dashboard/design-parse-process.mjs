/**
 * Runs parseTopic in a process of its own (T-543-2). design-reader.js kills it
 * when a text takes too long, and it dies alone when a text takes too much
 * memory: a heap limit on a worker thread can take the whole server with it.
 */
import { Worker } from 'node:worker_threads'
import { parseTopic } from './design-format.mjs'

// Parsing is synchronous, for minutes with a hostile text, so a second thread
// watches whether the server that started this process is still there.
new Worker(
  "const { workerData } = require('node:worker_threads'); setInterval(() => { if (process.ppid !== workerData) process.kill(process.pid, 'SIGKILL') }, 1000)",
  { eval: true, workerData: process.ppid },
).unref()

process.on('disconnect', () => process.exit(0))
process.on('message', ({ job, text }) => {
  try {
    process.send({ job, parsed: parseTopic(text) })
  } catch (error) {
    process.send({ job, failed: String(error?.message || error).slice(0, 200) })
  }
})
process.send({ ready: true })
