// A parser process for tests of design-parse-host.js and design-reader.js: the
// protocol of design-parse-process.mjs, with a failure chosen by the text
// ("fake:<what>[:<ms>]") or by DESIGN_FAKE_START. DESIGN_FAKE_LOG names a file
// that gets one line per text received.
import fs from 'node:fs'
import { parseTopic } from '../design-format.mjs'

process.on('disconnect', () => process.exit(0))

if (process.env.DESIGN_FAKE_START === 'exit') process.exit(3)
else if (process.env.DESIGN_FAKE_START === 'hang') setInterval(() => {}, 1000)
else {
  let served = 0
  process.on('message', ({ job, text }) => {
    const [, what, ms] = /fake:([a-z-]+)(?::(\d+))?/.exec(text) || []
    if (process.env.DESIGN_FAKE_LOG) fs.appendFileSync(process.env.DESIGN_FAKE_LOG, `${process.pid} ${what}\n`)
    if (what === 'dies' || (what === 'dies-when-used' && served)) return process.kill(process.pid, 'SIGKILL')
    if (what === 'throws' || (what === 'throws-when-used' && served)) return process.send({ job, failed: 'fake' })
    if (what === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms))
    served += 1
    process.send({ job, parsed: parseTopic(text) })
  })
  process.send({ ready: true })
}
