'use strict';

/**
 * The built Control UI page in a browser, with a stand-in for its host that
 * sends every request through the Gateway passthrough (T-543-6). Needs
 * `npm run build:plugin` in the repository root; `bundleDir(reporter)` is null without, and
 * has the reporter say what was not tested.
 *
 * `?theme=light` or `?theme=dark` gives the page the colors of a host (T-543-10), and
 * `hostPage.wear({ '--accent': … })` changes them while the page is open, as the Control UI does (D-006).
 *
 * `?shell=open` puts the page where the Control UI has it, with its rules for that place (D-006):
 * beside the navigation, with it `closed`, on a `phone`, on one whose head `floats`, or in the
 * `app` for the Mac. `hostPage.chat()` shows a chat there and keeps the page hidden, as the host does.
 *
 * Its navigation does what the Control UI's does (T-543-11): `openPage` puts the
 * parameters as `p.<name>` in the address, as a new step or in place of the
 * current one, and every change of the address, also by the back button, updates
 * the page with the parameters as `props`. In the page, `hostPage` can send an
 * update without a change, and take the page off the screen and mount it again.
 *
 * It has conversations like the Control UI (T-543-14): `hostChat` holds what the
 * page asked for and can answer in another way. The address of one leads to a
 * page with an input field that takes `?draft=` over and removes it. While the server
 * has `slow` (`{ until, sent, noted }`), that page is sent once `until` resolves; then it
 * calls `sent`. Meanwhile the browser answers no question of a test about the page that is
 * being left. A script in it hears with `fetch('/asked')` that the browser wants the chat,
 * and says with `fetch('/noted')` that it is done.
 *
 * `/beside?agent=…&session=…` is a chat with what the plugin has beside it (T-577-2): the sign above
 * the conversation, and the side panel, closed at first, `width` pixels wide. `hostBeside` is what a
 * test does as the host: `open`, `close`, `present`, `go` to another conversation, and `events`
 * for what the plugin reports. With `old` it is a host that cannot open a panel for a plugin.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');

/** What the Control UI of OpenClaw 2026.12.20 sends with its page (T-543-24). */
const CONTROL_UI_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; frame-src 'self' blob: http: https:; script-src 'self'; "
    + "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com; "
    + "worker-src 'self'; connect-src 'self' ws: wss: data: blob: https://api.openai.com https://tweakcn.com",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=*, geolocation=*, clipboard-write=*',
};

// Tokens the host's theme defines, see HOST_TOKENS in scripts/build-native-ui.mjs.
const SHARED = '--accent-2:#14b8a6;--accent-2-subtle:#14b8a61a;--radius-sm:6px;--radius-md:8px;--radius-lg:12px;--radius-full:9999px;'
  + '--duration-fast:.15s;--duration-normal:.2s;--duration-slow:.35s;--ease-out:cubic-bezier(.16,1,.3,1);'
  + '--shadow-sm:0 1px 2px #0002;--shadow-md:0 4px 12px #0002;--shadow-lg:0 12px 28px #0003;';
const THEMES = {
  // One somebody made: nothing of it is like the two others.
  own: '--bg:#1b1026;--bg-accent:#24163a;--bg-elevated:#2c1b45;--bg-hover:#3a2459;--card:#26173a;--secondary:#26173a;--text:#d9c8f0;'
    + '--text-strong:#fff7e8;--muted:#b9a3d6;--border:#3a2757;--border-strong:#5b3f86;--accent:#ffb000;--accent-hover:#ffc13d;--accent-subtle:#ffb0001a;'
    + '--ok:#7ee787;--ok-subtle:#7ee78714;--warn:#ffb86b;--warn-subtle:#ffb86b14;--danger:#ff9aa2;--danger-subtle:#ff9aa214;--info:#8be9fd;--info-subtle:#8be9fd14;--card-highlight:#ffffff0a;',
  dark: '--bg:#0e1015;--bg-accent:#13151b;--bg-elevated:#191c24;--bg-hover:#1f2330;--card:#161920;--secondary:#161920;--text:#bcbcc0;'
    + '--text-strong:#f4f4f5;--muted:#8b8b94;--border:#1e2028;--border-strong:#2e3040;--accent:#ff5c5c;--accent-hover:#ff7070;--accent-subtle:#ff5c5c1a;'
    + '--ok:#22c55e;--ok-subtle:#22c55e14;--warn:#f59e0b;--warn-subtle:#f59e0b14;--danger:#f87171;--danger-subtle:#f8717114;--info:#60a5fa;--info-subtle:#60a5fa14;--card-highlight:#ffffff0a;',
  light: '--bg:#faf9f7;--bg-accent:#f4f1ec;--bg-elevated:#fff;--bg-hover:#efebe4;--card:#fff;--secondary:#f4f1ec;--text:#403c35;'
    + '--text-strong:#211e1a;--muted:#6e6960;--border:#e8e4dc;--border-strong:#d6d0c5;--accent:#bd4531;--accent-hover:#a83c29;--accent-subtle:#bd453114;'
    + '--ok:#166534;--ok-subtle:#16653414;--warn:#92400e;--warn-subtle:#92400e14;--danger:#b91c1c;--danger-subtle:#b91c1c14;--info:#1d4ed8;--info-subtle:#1d4ed814;--card-highlight:#3c2a1808;',
};

/**
 * What OpenClaw 2026.12.20 says about the place of a page, taken from its stylesheet: only the rules
 * that give room or take it. `.shell-chrome-controls` are its buttons that float over the page.
 */
const SHELL = `html,body{height:100%}body{overflow:hidden}
.shell{--rail-header-height:48px;--shell-nav-width:258px;--shell-controls-width:104px;--shell-chrome-safe-area-left:12px;--shell-topbar-height:0px;
  height:100vh;display:grid;grid-template-columns:var(--shell-nav-width) minmax(0,1fr);grid-template-rows:var(--shell-topbar-height) auto minmax(0,1fr);
  grid-template-areas:"nav topbar" "nav notice" "nav content";gap:0;overflow:hidden}
.shell-nav{grid-area:nav;overflow:hidden}.topbar{grid-area:topbar;z-index:40;overflow:hidden}
.shell--nav-collapsed{--shell-nav-width:0px;--shell-chrome-safe-area-left:calc(var(--shell-controls-width) + 18px)}
.shell-chrome-controls{position:fixed;top:8px;left:10px;z-index:45;width:104px;height:32px;display:none}
.shell--nav-collapsed:not(.shell--mobile-nav) .shell-chrome-controls{display:flex}
.content{border-inline-start:var(--shell-nav-width) solid transparent;--content-inline-padding:20px;padding:16px var(--content-inline-padding) 32px;min-height:0;
  grid-area:content/1/content/-1;display:block;overflow:hidden auto}
.content>:where(:not(:first-child)){margin-top:20px}
.content--chat{flex-direction:column;display:flex;overflow:hidden}.content--chat{gap:2px;padding-block:0}
.shell:not(.shell--mobile-nav):not(.shell--settings) .content:not(.content--chat){--page-toolbar-height:52px;--page-toolbar-reserve:0px;
  :where(html:not(.openclaw-native-macos,.openclaw-native-desktop)) &{--page-toolbar-height:var(--rail-header-height)}}
.shell--nav-collapsed:not(.shell--mobile-nav):not(.shell--settings) .content:not(.content--chat){--page-toolbar-reserve:calc(var(--shell-chrome-safe-area-left) + var(--shell-attention-width,0px) - var(--content-inline-padding))}
html.openclaw-native-desktop .shell:not(.shell--mobile-nav) .content:not(.content--chat){padding-top:max(var(--settings-content-block-start-padding,16px),var(--openclaw-native-titlebar-height,52px))}
.shell--mobile-nav{--shell-topbar-height:58px;--shell-nav-width:0px;grid-template-columns:minmax(0,1fr);grid-template-areas:"topbar" "notice" "content"}
.shell--mobile-nav .content{--content-inline-padding:4px;padding:4px var(--content-inline-padding) 16px;gap:12px}
.shell--mobile-nav.shell--floating-header{--shell-topbar-height:0px;--floating-header-clearance:64px;& main.content{padding-top:var(--floating-header-clearance)}}`;
const SHELLS = {
  open: 'shell', closed: 'shell shell--nav-collapsed', phone: 'shell shell--mobile-nav shell--nav-collapsed',
  floats: 'shell shell--mobile-nav shell--floating-header', app: 'shell',
};

const listen = handler => new Promise(resolve => {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1', () => resolve(server));
});
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

// The built page bundle, or null if the plugin was not built. That is said by `r`, the reporter.
function bundleDir(r) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'openclaw.plugin.json'), 'utf8'));
  const entry = manifest.controlUi?.entry;
  if (entry && fs.existsSync(path.join(ROOT, entry))) return path.dirname(path.join(ROOT, entry));
  r.missing('the page inside OpenClaw. It is not built, or from another state: run `npm run build:plugin` in the repository root');
  return null;
}

/**
 * Serves the page bundle with a host that forwards to the passthrough. `headers` take the
 * place of those of the page, such as CONTROL_UI_HEADERS.
 */
async function pageHost(dir, dashboard, { headers = null } = {}) {
  const { PLUGIN_FRAME_PATH, serveFrame } = await import(pathToFileURL(path.join(ROOT, 'dashboard/prototype-frame.mjs')).href);
  const { createFlowBoardAdapter } = await import(pathToFileURL(path.join(ROOT, 'openclaw/adapter.js')).href);
  const adapter = createFlowBoardAdapter({ dashboardBaseUrl: dashboard }, {
    fetch: (url, options) => {
      assert.ok(String(url).startsWith(`${dashboard}/`), `the passthrough left the test dashboard: ${url}`);
      return fetch(url, options);
    },
  });
  const html = (theme, shell) => `<!doctype html><html${shell === 'app' ? ' class="openclaw-native-desktop"' : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${shell ? `<style>${SHELL}</style>` : ''}<style>:root{${SHARED}${THEMES[theme] || THEMES.dark}color-scheme:${theme === 'light' ? 'light' : 'dark'}}body{margin:0;background:var(--bg);font:14px ${theme === 'own' ? 'Georgia,serif' : 'system-ui,sans-serif'}}</style>
<link rel="stylesheet" href="/index.css">
${SHELLS[shell] ? `<div class="${SHELLS[shell]}"><nav class="shell-nav"></nav><header class="topbar"></header><div class="shell-chrome-controls"></div>
<main class="content" tabindex="-1"><openclaw-sidebar-attention style="display:none"></openclaw-sidebar-attention><openclaw-router-outlet><div data-route="plugin" style="display:contents"><div id="page" style="display:contents"></div></div></openclaw-router-outlet></main></div>`
    : '<div id="page" style="height:100vh;display:flex;flex-direction:column"></div>'}
<script type="module" src="/host.js"></script>`;
  const script = `import plugin from '/index.js';
const pages = {};
const none = () => () => {};
const hostChat = window.hostChat = {
  basePath: '', selectedId: null, defaultId: 'main', canWrite: true, connected: true,
  created: [], opened: [], toasts: [],
  answer: ({ agentId = 'main' }) => 'agent:' + agentId + ':dashboard:' + crypto.randomUUID(),
};
const host = {
  pluginId: 'flowboard',
  get basePath() { return hostChat.basePath; },
  sessions: {
    selectedKey: 'agent:main:main',
    create: async (params) => { hostChat.created.push(params); return hostChat.answer(params); },
    open: (session) => { hostChat.opened.push(session); },
  },
  agents: { get selectedId() { return hostChat.selectedId; }, get defaultId() { return hostChat.defaultId; } },
  request: async (method, params) => (await fetch('/gateway', { method: 'POST', body: JSON.stringify({ method, params }) })).json(),
  ui: { registerNavigation: none, registerPage: page => { pages[page.id] = page; return () => {}; }, registerWidget: none, registerPanel: none },
  connection: { get connected() { return hostChat.connected; }, get canWrite() { return hostChat.canWrite; } },
  subscribe: none,
  navigation: {
    openPage({ id, params = {} }, { replace = false, preserveSearch = false } = {}) {
      const search = new URLSearchParams(preserveSearch ? location.search : [...new URLSearchParams(location.search)].filter(([name]) => !name.startsWith('p.')));
      search.set('plugin', 'flowboard');
      search.set('id', id);
      for (const [name, value] of Object.entries(params)) search.set('p.' + name, value);
      history[replace ? 'replaceState' : 'pushState']({}, '', '?' + search);
      queueMicrotask(update);
    },
  },
};
const context = () => ({ host, presented: true, props: Object.fromEntries([...new URLSearchParams(location.search)].filter(([name]) => name.startsWith('p.')).map(([name, value]) => [name.slice(2), value])) });
let view = null;
const update = () => view?.update(context());
addEventListener('popstate', update);
window.hostPage = {
  update,
  present: presented => view.update({ ...context(), presented }),
  host,
  open: params => host.navigation.openPage({ id: 'flowboard', params }),
  wear(tokens) { for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(name, value); },
  chat(shown = true) {
    document.querySelector('main.content').classList.toggle('content--chat', shown);
    document.querySelector('[data-route="plugin"]').style.display = shown ? 'none' : 'contents';
    view?.update({ ...context(), presented: !shown });
  },
  leave() { view.dispose(); view = null; },
  mount() { view = pages.flowboard.mount(document.getElementById('page'), context()); },
};
plugin.activate(host);
window.hostPage.mount();`;
  const beside = theme => html(theme).replace(/<div id="page"[^]*$/, `<style>
#app{display:flex;height:100vh;color:var(--text)}#chat{flex:1;min-width:0;display:flex;flex-direction:column}
#head{height:52px;flex:none;display:flex;align-items:center;padding:0 20px;border-bottom:1px solid var(--border);color:var(--text-strong);font-weight:600}
#sign{display:contents}#log{flex:1}#chat textarea{margin:0 60px 26px;height:52px;border:1px solid var(--border-strong);border-radius:14px;background:var(--card)}
#side{flex:none;display:flex;flex-direction:column;border-left:1px solid var(--border);min-width:0}#side[hidden]{display:none}
#tabs{height:52px;flex:none;display:flex;align-items:center;padding:0 14px;border-bottom:1px solid var(--border)}#panel{display:flex;flex:1;min-height:0;container-type:inline-size}
@media (max-width:760px){#side{position:fixed;inset:0;width:auto!important;background:var(--bg)}}</style>
<div id="app"><div id="chat"><div id="head">Workshop</div><div id="sign"></div><div id="log"></div><textarea aria-label="Message"></textarea></div>
<div id="side" hidden><div id="tabs">FlowBoard</div><div id="panel"></div></div></div>
<script type="module" src="/beside.js"></script>`);
  const besideScript = `import plugin from '/index.js';
const search = new URLSearchParams(location.search);
let session = { agentId: search.get('agent') || undefined, sessionKey: search.get('session') || undefined };
const [panels, signs, listeners, watchers] = [{}, {}, new Map(), new Set()];
const add = (map) => (it) => { map[it.id] = it; return () => { delete map[it.id]; }; };
const side = document.getElementById('side');
side.style.width = (search.get('width') || 470) + 'px';
const connection = { connected: true, canWrite: true };
const seen = window.hostBeside = { asked: [], focus: [], opened: [], panels, signs, connection };
const host = {
  pluginId: 'flowboard', basePath: '', connection, signal: new AbortController().signal,
  request: async (method, params) => {
    if (!connection.connected) throw new Error('gateway not connected');
    if (method === 'plugins.sessionAction') { seen.focus.push(params.payload?.project ?? null); return { ok: true, result: { ok: true } }; }
    if (method === 'flowboard.ui.identity') return {};
    seen.asked.push([params.method || 'GET', params.path]);
    return (await fetch('/gateway', { method: 'POST', body: JSON.stringify({ method, params }) })).json();
  },
  onEvent: (name, listener) => { listeners.set(listener, name); return () => listeners.delete(listener); },
  subscribe: (listener) => { watchers.add(listener); return () => watchers.delete(listener); },
  ui: {
    registerNavigation: add({}), registerPage: add({}), registerPanel: add(panels), registerAccessory: add(signs),
    ...(search.has('old') ? {} : { openPanel: (id, about) => { seen.opened.push([id, about]); seen.open(); } }),
  },
  navigation: { openPage: ({ id, params }) => { seen.page = [id, params]; } },
};
const signal = new AbortController().signal;
const context = presented => ({ host, signal, presented, props: { ...session } });
let [panel, sign, isShown] = [null, null, true];
const place = id => document.getElementById(id);
Object.assign(seen, {
  open() { if (panel) return; side.hidden = false; panel = panels.task.mount(place('panel'), context(isShown)); },
  close() { panel?.dispose(); panel = null; side.hidden = true; },
  present(presented) { isShown = presented; panel?.update(context(presented)); sign?.update(context(presented)); },
  go(next) { session = next; panel?.update(context(isShown)); sign?.update(context(isShown)); },
  tell: (event, payload = {}) => listeners.forEach((name, listener) => { if (name.endsWith(event)) listener(payload); }),
  connect(connected) { connection.connected = connected; watchers.forEach(listener => listener()); },
});
const stop = plugin.activate(host);
seen.stop = stop;
sign = signs.waiting?.mount(place('sign'), context(true));
document.body.dataset.ready = 'true';`;
  const chat = `const url = new URL(location.href);
const field = document.querySelector('textarea');
field.value = url.searchParams.get('draft') || '';
field.focus();
url.searchParams.delete('draft');
history.replaceState({}, '', url);
document.body.dataset.ready = 'true';`;
  const server = await listen((req, res) => {
    const send = (type, body) => {
      // Like the Control UI, the page may load images from any https address,
      // here http too: only the page itself keeps them out.
      res.writeHead(200, { 'Content-Type': type, ...headers || { 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:" } });
      res.end(body);
    };
    // The route the plugin registers, see openclaw/feature-entry.js.
    if (req.url === PLUGIN_FRAME_PATH) return serveFrame(req, res, "'self'");
    if (req.url.split('?')[0] === '/gateway') {
      let text = '';
      req.on('data', chunk => { text += chunk; });
      req.on('end', async () => {
        const { method, params } = JSON.parse(text);
        const answer = method.startsWith('flowboard.api.')
          ? await adapter.passthrough({}, params, { allowWrite: method === 'flowboard.api.write' })
          : null;
        send('application/json', JSON.stringify(answer));
      });
      return;
    }
    if (req.url === '/index.js') return send('text/javascript', fs.readFileSync(path.join(dir, 'index.js')));
    if (req.url === '/index.css') return send('text/css', fs.readFileSync(path.join(dir, 'index.css')));
    if (req.url === '/asked') return send('application/json', String(Boolean(server.slow?.asked)));
    if (req.url === '/noted') {
      server.slow?.noted?.();
      return send('text/plain', '');
    }
    if (req.url === '/chat.js') return send('text/javascript', chat);
    if (/^(?:\/[\w-]+)?\/chat\//.test(req.url)) {
      const { until, sent } = server.slow || {};
      if (server.slow) server.slow.asked = true;
      Promise.resolve(until).then(() => {
        send('text/html', '<!doctype html><meta charset="utf-8"><title>Chat</title><textarea aria-label="Message"></textarea><script type="module" src="/chat.js"></script>');
        sent?.();
      });
      return;
    }
    if (req.url === '/beside.js') return send('text/javascript', besideScript);
    if (req.url.startsWith('/beside?')) return send('text/html', beside(new URL(req.url, 'http://host').searchParams.get('theme')));
    if (req.url === '/host.js') return send('text/javascript', script);
    if (req.url.startsWith('/?') || req.url === '/') {
      const { searchParams } = new URL(req.url, 'http://host');
      return send('text/html', html(searchParams.get('theme'), searchParams.get('shell')));
    }
    res.writeHead(404);
    res.end();
  });
  return server;
}

module.exports = { CONTROL_UI_HEADERS, bundleDir, close, listen, pageHost };
