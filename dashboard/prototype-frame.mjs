/**
 * T-543-24 (ADR-0052): the page a prototype runs in. It has no content of its own, so
 * it needs no sign-in. The dashboard serves it at PROTOTYPE_FRAME_PATH, the OpenClaw
 * plugin at PLUGIN_FRAME_PATH, with the same headers.
 *
 *   FlowBoard
 *   └─ iframe sandbox="allow-scripts"   this page, with the headers below
 *      └─ iframe sandbox="allow-scripts"   the prototype as srcdoc, which inherits them
 *
 * What keeps a prototype from opening any connection is `Connection-Allowlist: ()`: the
 * content policy alone leaves WebRTC, preconnect and prerender open. A browser that
 * does not enforce it must not run a prototype. So this page first tries a connection
 * itself and waits for the browser to report that the empty list has blocked it. Only
 * then does it say `isolated: true` and take one prototype. FlowBoard does not even
 * load the HTML before that.
 *
 * There is no way around this proof, and no guess by the name of the browser. This file
 * has no imports: the plugin loads it on every host.
 */

export const PROTOTYPE_FRAME_PATH = '/prototype-frame';
export const PLUGIN_FRAME_PATH = '/plugins/flowboard/prototype-frame';

/**
 * Why there is no proof, for the notice in FlowBoard only: nothing is decided by it.
 *   no-webrtc, no-observer  the browser lacks what the proof needs, or it is switched off
 *   no-report               it did not say that it blocked the connection
 *   not-enforced            it only reported it, or the list that arrived was not the empty one
 */
export const NO_PROOF = ['no-webrtc', 'no-observer', 'no-report', 'not-enforced'];

/** How long the browser has for its report. It takes about 50 ms where there is one. */
const PROOF_MS = 1500;

const CONTENT_POLICY = [
  'sandbox allow-scripts',
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  'img-src data: blob:', 'font-src data:', 'media-src data: blob:',
  "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "object-src 'none'", "manifest-src 'none'",
  'base-uri about:', "form-action 'none'", "webrtc 'block'",
];

const PERMISSIONS = [
  'accelerometer', 'attribution-reporting', 'autoplay', 'bluetooth', 'browsing-topics', 'camera', 'clipboard-read', 'clipboard-write',
  'display-capture', 'encrypted-media', 'fullscreen', 'gamepad', 'geolocation', 'gyroscope', 'hid', 'identity-credentials-get',
  'idle-detection', 'keyboard-map', 'local-fonts', 'local-network-access', 'magnetometer', 'microphone', 'midi', 'otp-credentials',
  'payment', 'picture-in-picture', 'publickey-credentials-create', 'publickey-credentials-get', 'screen-wake-lock', 'serial',
  'storage-access', 'usb', 'web-share', 'window-management', 'xr-spatial-tracking',
];

/** @param {string} ancestors who may embed the page, as in `frame-ancestors` */
export const frameHeaders = ancestors => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': [...CONTENT_POLICY, `frame-ancestors ${ancestors}`].join('; '),
  'Connection-Allowlist': '()',
  'Permissions-Policy': PERMISSIONS.map(name => `${name}=()`).join(', '),
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
});

// Both for convenience only, they protect nothing, and a prototype can undo them. Without
// this base a link to "#screen" would lead to the address of this page and leave an empty
// frame. A link that leads away would do the same, or open an empty tab.
const BASE = '<base href="about:srcdoc">';
const LINKS_STAY = `(() => {
  const stop = event => {
    for (const node of event.composedPath()) {
      const href = node.getAttribute?.('href') ?? node.getAttribute?.('xlink:href');
      if (href == null) continue;
      if (!/^\\s*(?:#|javascript:)/i.test(href)) event.preventDefault();
      return;
    }
  };
  for (const type of ['click', 'auxclick']) addEventListener(type, stop, { capture: true });
  document.currentScript.remove();
})()`;

const SCRIPT = `(() => {
  const host = window.parent;
  if (host === window) { document.body.textContent = 'This page only works inside FlowBoard.'; return; }
  const type = 'flowboard:prototype';
  const say = message => host.postMessage({ type, ...message }, '*');
  const first = ${JSON.stringify(`<!doctype html>${BASE}<script>${LINKS_STAY}</script>`).replaceAll('<', '\\u003c')};
  let isolated = false;
  let taken = false;
  let reason = 'no-report';

  // True only if the browser reports that it blocked a connection because the list is
  // empty, and that it did not merely report it.
  const proof = new Promise(resolve => {
    setTimeout(resolve, ${PROOF_MS}, false);
    if (typeof ReportingObserver !== 'function') reason = 'no-observer';
    else if (typeof RTCPeerConnection !== 'function') reason = 'no-webrtc';
    try {
      new ReportingObserver(reports => {
        for (const { type, body } of reports) {
          if (type !== 'connection-allowlist') continue;
          const { connection, allowlist, disposition } = body.toJSON ? body.toJSON() : body;
          if (connection !== 'webrtc') continue;
          if (disposition === 'enforce' && allowlist.length === 0) resolve(true);
          else reason = 'not-enforced';
        }
      }, { buffered: true }).observe();
      const peer = new RTCPeerConnection();
      peer.createDataChannel('proof');
      peer.createOffer().then(offer => peer.setLocalDescription(offer)).catch(() => {});
    } catch {
      if (reason === 'no-report') reason = 'no-webrtc'; // it is there, but switched off
      resolve(false);
    }
  });

  addEventListener('message', ({ source, data }) => {
    if (!isolated || taken || source !== host || data?.type !== type || typeof data.html !== 'string') return;
    taken = true;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', 'Prototype');
    frame.addEventListener('load', () => say({ state: 'shown' }), { once: true });
    frame.srcdoc = first + data.html;
    document.body.append(frame);
  });
  proof.then(found => { isolated = found === true; say({ state: 'ready', isolated, ...(isolated ? {} : { reason }) }); });
})();`;

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Prototype</title>
<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%;background:#fff}</style><body>
<script>${SCRIPT}</script></body></html>`;

/** Answers a request for the page; for Express and for the HTTP server of a Gateway. */
export function serveFrame(req, res, ancestors) {
  const read = req.method === 'GET' || req.method === 'HEAD';
  res.statusCode = read ? 200 : 405;
  if (!read) res.setHeader('Allow', 'GET, HEAD');
  res.removeHeader('X-Frame-Options'); // says less than frame-ancestors, and could contradict it
  for (const [name, value] of Object.entries(frameHeaders(ancestors))) res.setHeader(name, value);
  res.end(req.method === 'GET' ? PAGE : '');
  return true;
}
