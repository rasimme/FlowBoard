'use strict';

/**
 * T-543-24: stands in front of a server of a test, to see what reaches it and to change
 * what it answers. `requests` has the path of every request, `marked` the names in the
 * parameter `atk`, which only a hostile prototype uses.
 */

const http = require('node:http');

/** @param {(headers: object, path: string) => (void|Promise)} [change] headers of an answer, which waits for it */
async function startFront(target, change = () => {}) {
  const front = { requests: [], marked: [] };
  const note = req => {
    front.requests.push(req.url);
    const mark = new URL(req.url, 'http://front').searchParams.get('atk');
    if (mark) front.marked.push(mark);
  };
  const server = http.createServer((req, res) => {
    note(req);
    const forward = http.request(target + req.url, { method: req.method, headers: req.headers }, async answer => {
      const headers = { ...answer.headers };
      await change(headers, req.url);
      res.writeHead(answer.statusCode, headers);
      answer.pipe(res);
    });
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  server.on('upgrade', (req, socket) => { note(req); socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  front.url = `http://127.0.0.1:${server.address().port}`;
  front.close = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  return front;
}

module.exports = { startFront };
