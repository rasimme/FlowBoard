'use strict';

/**
 * T-539 (ADR-0046): Host allowlist and Fetch-Metadata guard.
 *
 * The dashboard deliberately admits loopback callers without a credential
 * (ADR-0029/ADR-0033: "loopback == the operator"). That is only sound while a
 * loopback request really comes from a local client that addressed *this*
 * dashboard. DNS rebinding breaks that assumption: a hostile page re-points
 * its own hostname at 127.0.0.1, and the operator's browser then sends
 * same-origin requests to the dashboard from a loopback socket. The browser
 * still sends the attacker's hostname in `Host`, so answering only for host
 * names the operator owns closes the read path without adding credentials for
 * local agents.
 *
 * Admitted `Host` values (hostname compared case-insensitively, exact match):
 *   - loopback names: `localhost`, any 127.0.0.0/8 IPv4 literal, `[::1]`
 *     (also the unbracketed `::1` form some clients send) — on any port,
 *     because a local reverse proxy or the Vite dev proxy may forward with
 *     its own port, and the port cannot be chosen by a rebinding attacker;
 *   - any other IP literal: DNS rebinding needs a DNS name the attacker
 *     controls, so a literal address in `Host` cannot be a rebinding vector.
 *     Whether such a (LAN) client is *admitted* stays the auth middleware's
 *     decision; this guard only refuses names;
 *   - the hostname of `DASHBOARD_ORIGIN` (the tunnel / Telegram Mini App
 *     public URL), `FLOWBOARD_BASE_URL` and `FLOWBOARD_API` (operator URLs
 *     for reaching this dashboard), and `LOCAL_HOSTNAME`;
 *   - every entry of `FLOWBOARD_ALLOWED_HOSTS` (comma list of exact host
 *     names, optionally `host:port`; with a port, only that port matches).
 *
 * A request without a `Host` header (HTTP/1.0) is answered only when the
 * socket peer is loopback and the request carries no browser marker
 * (`Origin`, `Sec-Fetch-*`): browsers always send `Host`, so such a request
 * cannot come from a rebound page. Anything else gets `421 Misdirected
 * Request` with a minimal JSON body and no data.
 */

const net = require('net');
const { isLoopbackHost } = require('./host-utils.js');

const HOST_NOT_ALLOWED_BODY = Object.freeze({
  error: 'Host not allowed. Add this host name to FLOWBOARD_ALLOWED_HOSTS if it is yours.',
  code: 'HOST_NOT_ALLOWED',
});
const CROSS_SITE_READ_BODY = Object.freeze({
  error: 'Cross-site API reads are not allowed',
  code: 'CROSS_SITE_READ',
});

// RFC 3986 reg-name subset that real host names use. Anything outside it
// (userinfo, path, whitespace, percent-encoding) is malformed for our purpose.
const HOSTNAME_RE = /^[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))*$/;
const PORT_RE = /^[0-9]{1,5}$/;
const STRICT_IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function validPort(text) {
  if (!PORT_RE.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Parse an HTTP `Host` authority into `{ hostname, port, ip }`.
 * Returns null for anything malformed. `hostname` is lower-case; IPv6 is
 * returned without brackets. `port` is a number or null.
 */
function parseHostHeader(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 255) return null;

  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    if (close < 0) return null;
    const addr = value.slice(1, close);
    const rest = value.slice(close + 1);
    if (!net.isIPv6(addr) || addr.includes('%')) return null;
    let port = null;
    if (rest) {
      if (!rest.startsWith(':')) return null;
      port = validPort(rest.slice(1));
      if (port === null) return null;
    }
    return { hostname: addr, port, ip: 6 };
  }

  // A bare IPv6 literal (e.g. `::1`) is not valid in Host, but some local
  // clients send it. Accept it only when the whole value is an IPv6 address.
  if (value.split(':').length > 2) {
    if (net.isIPv6(value) && !value.includes('%')) return { hostname: value, port: null, ip: 6 };
    return null;
  }

  let hostname = value;
  let port = null;
  const colon = value.indexOf(':');
  if (colon >= 0) {
    hostname = value.slice(0, colon);
    port = validPort(value.slice(colon + 1));
    if (port === null) return null;
  }
  if (!hostname) return null;
  if (STRICT_IPV4_RE.test(hostname)) return { hostname, port, ip: 4 };
  if (!HOSTNAME_RE.test(hostname)) return null;
  // A name whose last label is numeric is parsed as IPv4 by URL parsers
  // (127.1, 0x7f.1, 0177.0.0.1) and is ambiguous between resolvers — refuse
  // it unless it is the strict dotted-quad form handled above.
  const lastLabel = hostname.slice(hostname.lastIndexOf('.') + 1);
  if (/^(0x[0-9a-f]*|[0-9]+)$/.test(lastLabel)) return null;
  return { hostname, port, ip: 0 };
}

function hostnameFromUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const parsed = parseHostHeader(url.host);
    return parsed ? { hostname: parsed.hostname, port: null } : null;
  } catch {
    return null;
  }
}

/**
 * Build the operator-owned host list from the environment.
 * Returns `{ entries: [{ hostname, port, source }], invalid: [string] }`.
 * URL-derived entries match any port: the public port seen by a tunnel or
 * proxy differs from the listening port, and the name is what matters.
 */
function buildAllowedHosts(env = process.env) {
  const entries = [];
  const invalid = [];
  const add = (entry, source) => {
    if (!entry) return;
    if (entries.some((e) => e.hostname === entry.hostname && e.port === entry.port)) return;
    entries.push({ hostname: entry.hostname, port: entry.port, source });
  };

  add(hostnameFromUrl(env.DASHBOARD_ORIGIN), 'DASHBOARD_ORIGIN');
  add(hostnameFromUrl(env.FLOWBOARD_BASE_URL), 'FLOWBOARD_BASE_URL');
  add(hostnameFromUrl(env.FLOWBOARD_API), 'FLOWBOARD_API');
  if (typeof env.LOCAL_HOSTNAME === 'string' && env.LOCAL_HOSTNAME.trim()) {
    const parsed = parseHostHeader(env.LOCAL_HOSTNAME);
    if (parsed && parsed.port === null) add({ hostname: parsed.hostname, port: null }, 'LOCAL_HOSTNAME');
  }

  const rawList = typeof env.FLOWBOARD_ALLOWED_HOSTS === 'string' ? env.FLOWBOARD_ALLOWED_HOSTS : '';
  for (const item of rawList.split(',')) {
    const candidate = item.trim();
    if (!candidate) continue;
    const parsed = parseHostHeader(candidate);
    // Exact names only: no wildcards, no schemes or paths (the parser rejects
    // them as malformed). Count invalid entries without echoing their values.
    if (!parsed || candidate.includes('*')) {
      invalid.push(candidate);
      continue;
    }
    add({ hostname: parsed.hostname, port: parsed.port }, 'FLOWBOARD_ALLOWED_HOSTS');
  }
  return { entries, invalid };
}

function isLoopbackName(parsed) {
  if (parsed.hostname === 'localhost') return true;
  if (parsed.ip === 4 || parsed.ip === 6) return isLoopbackHost(parsed.hostname);
  return false;
}

/** Decide one parsed Host against the configured entries. */
function isAllowedParsedHost(parsed, entries) {
  if (!parsed) return false;
  if (isLoopbackName(parsed)) return true;
  if (parsed.ip) return true; // IP literal: not a DNS-rebinding vector
  return entries.some((e) => e.hostname === parsed.hostname && (e.port === null || e.port === parsed.port));
}

function hasBrowserMarker(headers = {}) {
  if (headers.origin) return true;
  return Object.keys(headers).some((name) => name.toLowerCase().startsWith('sec-fetch-'));
}

function socketIsLoopback(req) {
  const addr = req?.socket?.remoteAddress || req?.connection?.remoteAddress || '';
  return isLoopbackHost(addr);
}

// Printable, bounded form of a rejected Host for the operator log. Host names
// are not personal data, but never log more than a short sanitized token.
function sanitizeForLog(raw) {
  if (typeof raw !== 'string' || raw === '') return '<missing>';
  return raw.slice(0, 80).replace(/[^\x21-\x7e]/g, '?');
}

/**
 * Express middleware factory. Must be mounted before every other middleware
 * (auth, static UI, API) so a rejected request reaches no data.
 */
function createHostGuard({ env = process.env, logger = console, maxLoggedHosts = 50 } = {}) {
  const { entries, invalid } = buildAllowedHosts(env);
  if (invalid.length > 0) {
    logger.warn(
      `⚠️  FLOWBOARD_ALLOWED_HOSTS: ignoring ${invalid.length} invalid entr${invalid.length === 1 ? 'y' : 'ies'} ` +
      `(expected exact host names, optionally host:port; no scheme, path, or wildcard).`
    );
  }
  const logged = new Set();
  let suppressed = false;
  function logRejection(raw) {
    const key = sanitizeForLog(raw);
    if (logged.has(key)) return;
    if (logged.size >= maxLoggedHosts) {
      if (!suppressed) {
        suppressed = true;
        logger.warn('[host-guard] further rejected hosts are not logged until restart');
      }
      return;
    }
    logged.add(key);
    logger.warn(
      `[host-guard] refused request for host "${key}" (421). ` +
      'If this is your own host name, add it to FLOWBOARD_ALLOWED_HOSTS.'
    );
  }

  function hostGuard(req, res, next) {
    const raw = req.headers.host;
    if (raw === undefined || raw === '') {
      if (socketIsLoopback(req) && !hasBrowserMarker(req.headers)) return next();
      logRejection(raw);
      return res.status(421).json(HOST_NOT_ALLOWED_BODY);
    }
    if (isAllowedParsedHost(parseHostHeader(raw), entries)) return next();
    logRejection(raw);
    return res.status(421).json(HOST_NOT_ALLOWED_BODY);
  }
  hostGuard.allowedHosts = entries;
  return hostGuard;
}

/**
 * Fetch-Metadata defense in depth for API reads: a browser marks a request
 * initiated by another site with `Sec-Fetch-Site: cross-site`. Such a read is
 * refused unless it is a CORS request from an origin the CORS policy already
 * trusts (so the deliberate loopback dev origins keep working). `same-origin`,
 * `same-site`, `none` (typed URL / bookmark) and absent (non-browser clients)
 * pass. Mutating requests are covered by the Origin check.
 */
function createCrossSiteReadGuard({ isAllowedCorsOrigin }) {
  return function crossSiteReadGuard(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site !== 'cross-site') return next();
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin && origin !== 'null' && isAllowedCorsOrigin(origin)) return next();
    return res.status(403).json(CROSS_SITE_READ_BODY);
  };
}

module.exports = {
  HOST_NOT_ALLOWED_BODY,
  CROSS_SITE_READ_BODY,
  buildAllowedHosts,
  createCrossSiteReadGuard,
  createHostGuard,
  isAllowedParsedHost,
  parseHostHeader,
};
