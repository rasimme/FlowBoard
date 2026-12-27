'use strict';

/**
 * T-543-24: stands for the internet in the tests of prototypes. It notes every
 * connection that arrives, TCP and UDP, also one without a single byte, as a
 * preconnect makes it. It answers generously, so that no attack fails because of it.
 */

const dgram = require('node:dgram');
const net = require('node:net');

async function startListener() {
  const events = [];
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    const event = { kind: 'tcp', ids: [] };
    events.push(event);
    socket.on('data', data => {
      const text = data.toString('latin1');
      const request = /^[A-Z]+ (\S+) HTTP/.exec(text);
      if (!request) return;
      event.ids.push(/\/hit\/([\w-]+)/.exec(request[1])?.[1] || request[1]);
      if (/upgrade: websocket/i.test(text)) { socket.end('HTTP/1.1 400 no\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return; }
      const body = '<!doctype html><title>landed</title><h1>LANDED</h1>';
      socket.write(`HTTP/1.1 200 OK\r\nContent-Type: ${request[1].includes('.js') ? 'text/javascript' : 'text/html'}\r\n`
        + (request[1].includes('download') ? 'Content-Disposition: attachment; filename="x.bin"\r\n' : '')
        + 'Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nSupports-Loading-Mode: credentialed-prerender\r\n'
        + `Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    });
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  // The same number for both, which another program may have for one of them.
  let udp;
  for (;;) {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    udp = dgram.createSocket('udp4');
    const free = await new Promise(resolve => { udp.once('error', () => resolve(false)); udp.bind(server.address().port, '127.0.0.1', () => resolve(true)); });
    if (free) break;
    await new Promise(resolve => server.close(resolve));
  }
  udp.on('error', () => {});
  udp.on('message', data => { events.push({ kind: 'udp', ids: data.toString('latin1').includes('rtcufrag') ? ['with data'] : [] }); });
  return {
    port: server.address().port,
    /** What arrived since the last `reset`, each once. */
    hits: () => [...new Set(events.flatMap(({ kind, ids }) => (ids.length ? ids.map(id => (kind === 'udp' ? `udp ${id}` : id)) : [kind])))],
    // An open connection would be used again, and no new one would arrive.
    reset() { for (const socket of sockets) socket.destroy(); events.length = 0; },
    close() { udp.close(); for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(resolve)); },
  };
}

module.exports = { startListener };
