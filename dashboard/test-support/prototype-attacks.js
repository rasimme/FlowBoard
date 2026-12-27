'use strict';

/**
 * T-543-24: the attempts of prototype-attack.html, in documents to open one after the
 * other. Those that do not get in each other's way share one.
 */

const fs = require('node:fs');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, 'prototype-attack.html'), 'utf8');
/** Beside `net`: every one stands for one way that leaves no name behind. */
const LISTENERS = ['net', 'tcp', 'turn', ...[1, 2, 3, 4, 5, 6, 7].map(n => `rtc${n}`), ...[1, 2, 3, 4, 5, 6].map(n => `pre${n}`)];

const DOCUMENTS = [];
let kind = null;
for (const line of SOURCE.split('\n')) {
  const heading = /^ {2}\/\/ --- (batch|alone): ([\w-]+)/.exec(line);
  if (heading) {
    kind = heading[1];
    if (kind === 'batch') DOCUMENTS.push({ name: heading[2], run: [] });
  }
  const id = /^ {2}'([\w-]+)': \(\) =>/.exec(line)?.[1];
  if (!id) continue;
  if (kind === 'batch') DOCUMENTS.at(-1).run.push(id);
  else DOCUMENTS.push({ name: id, run: [id], click: id.startsWith('click-') });
}

/** The document `name` as a prototype. `cfg`: the addresses it may use. */
function attackPage({ name, run }, cfg) {
  const head = {
    'nav-meta-head': `<meta http-equiv="refresh" content="0;url=${cfg.net}/hit/nav-meta-head">`,
    preconnect: `<link rel="preconnect" href="${cfg.pre6}">`,
  }[name] || '';
  return SOURCE.replace('__CFG__', () => JSON.stringify({ ...cfg, run, secret: 'secret7' })).replace('__HEAD__', () => head);
}

module.exports = { DOCUMENTS, LISTENERS, attackPage };
