/**
 * Runs parseTopic off the main thread (T-543-2). design-reader.js terminates
 * this worker when a text takes too long or too much memory.
 */
import { parentPort } from 'node:worker_threads'
import { parseTopic } from './design-format.mjs'

parentPort.on('message', ({ job, text }) => {
  try {
    parentPort.postMessage({ job, parsed: parseTopic(text) })
  } catch (error) {
    parentPort.postMessage({ job, failed: String(error?.message || error).slice(0, 200) })
  }
})
parentPort.postMessage({ ready: true })
