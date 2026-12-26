'use strict';

/**
 * A dashboard whose answers can stop half way (T-543-18). `stall(pattern)` picks the
 * next request whose path fits: it reaches FlowBoard, its answer gets a head and the
 * first byte, and then nothing more. It resolves once that is so.
 */

const http = require('node:http');
const { close, listen } = require('./native-page.js');

async function stallingProxy(base) {
  const { port } = new URL(base);
  let next = null;
  const server = await listen((req, res) => {
    const { origin, ...headers } = req.headers; // of another port, so FlowBoard would refuse to write
    const stalled = next?.pattern.test(req.url) ? next : null;
    if (stalled) next = null;
    const upstream = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: { ...headers, host: `127.0.0.1:${port}` } }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      if (!stalled) { answer.pipe(res); return; }
      answer.once('data', chunk => res.write(chunk.subarray(0, 1)));
      answer.on('end', stalled.resolve);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    stall: pattern => new Promise((resolve) => { next = { pattern, resolve }; }),
    close: () => close(server),
  };
}

module.exports = { stallingProxy };
