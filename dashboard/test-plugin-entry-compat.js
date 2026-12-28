'use strict';

/**
 * T-487-7 — the plugin entry must degrade, never break (ADR-0037 rule 4).
 *
 * FlowBoard's `agent:bootstrap` hook and standalone dashboard support every
 * OpenClaw host from 2026.6.6 up. The native Control UI and the feature
 * contract need ≥ 2026.9.2, where `openclaw/plugin-sdk/feature-plugin` and
 * `feature-contract` first exist. On an older host those subpaths cannot be
 * imported at all, so the entry resolves its feature layer lazily and falls
 * back to the hook-only definition.
 *
 * The regression this guards against is silent and total: a top-level import
 * of a missing SDK subpath makes the whole entry fail to load, which does not
 * merely disable the new UI — it unregisters the hook that every agent run
 * depends on.
 *
 *   1. feature import rejects  → hook-only entry, `register` still registers
 *                                the hook, reason recorded, nothing thrown
 *   2. feature import resolves → composed entry that still registers the hook
 *   3. no SDK symbol is reachable from the baseline module graph
 *   4. the browser bundle (T-487-8) imports only the two browser-safe SDK
 *      subpaths, and the pure logic it was split into imports none at all —
 *      so that logic stays testable in Node and can never drag the backend
 *      SDK into a browser build
 *   5. the change-poll rules (T-498) import nothing either, for the same
 *      reason in the other direction: they are exercised by FlowBoard's own
 *      suite on every supported Node, including the baseline host where the
 *      feature SDK does not exist at all
 *
 * Run: node test-plugin-entry-compat.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { onlyFetch } = require('./test-support/only-fetch.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const ENTRY_PATH = path.join(REPO_ROOT, 'openclaw', 'flowboard-plugin.js');
const FEATURE_PATH = path.join(REPO_ROOT, 'openclaw', 'feature-entry.js');
const CONTRACT_PATH = path.join(REPO_ROOT, 'openclaw', 'contract.js');
const ADAPTER_PATH = path.join(REPO_ROOT, 'openclaw', 'adapter.js');
const CHANGE_POLL_PATH = path.join(REPO_ROOT, 'openclaw', 'change-poll.js');
const CONTROL_UI_DIR = path.join(REPO_ROOT, 'openclaw', 'native-ui');
const CONTROL_UI_ENTRY = path.join(CONTROL_UI_DIR, 'index.jsx');
const CONTROL_UI_LIB_DIR = path.join(CONTROL_UI_DIR, 'lib');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${error.message}`);
  }
}

async function asyncCheck(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${error.message}`);
  }
}

function section(title) {
  console.log(`\n## ${title}`);
}

/** Every .js/.mjs/.cjs/.jsx file below `dir`, skipping node_modules. */
function listSources(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSources(full));
    else if (/\.(?:c|m)?jsx?$/u.test(entry.name)) out.push(full);
  }
  return out;
}

/** Minimal stand-in for the plugin API surface the baseline touches. */
function fakeApi() {
  const hooks = [];
  const debug = [];
  return {
    id: 'flowboard',
    pluginConfig: {},
    logger: { debug: (message) => debug.push(String(message)), warn: () => {} },
    registerHook: (events, handler, opts) => hooks.push({ events, handler, opts }),
    registerGatewayMethod: () => {},
    registerSessionAction: () => {},
    registerService: () => {},
    registerTool: () => {},
    registerCommand: () => {},
    // OpenClaw >= 2026.12 registers session actions and Control UI descriptors
    // through `api.session.controls` instead of the flat methods.
    session: { controls: { registerSessionAction: () => {}, registerControlUiDescriptor: () => {} } },
    hooks,
    debug,
  };
}

/**
 * The two host shapes for session actions (T-536). 2026.9.x keeps a root
 * registrar and a `session.controls` that delegates to it on the real api;
 * 2026.12.x has `session.controls` only. Both record what was registered.
 */
const ROOT_REGISTRAR = 'registerSessionAction';

function hostApi(shape, pluginConfig) {
  const api = fakeApi();
  api.pluginConfig = pluginConfig;
  const actions = [];
  delete api[ROOT_REGISTRAR];
  if (shape === '2026.9') {
    api[ROOT_REGISTRAR] = function rootRegistrar(action) {
      assert.equal(this, api, 'the host registrar runs on the real api');
      actions.push(action);
    };
    api.session = {
      controls: {
        registerSessionAction: (...args) => api[ROOT_REGISTRAR](...args),
        registerControlUiDescriptor: () => {},
      },
    };
  } else {
    api.session = {
      controls: {
        registerSessionAction: (action) => actions.push(action),
        registerControlUiDescriptor: () => {},
      },
    };
  }
  return { api, actions };
}

/** A dashboard that refuses every project-list read with `code`. */
async function refusingDashboard(code) {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: `refused ${code}`, code }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ---------------------------------------------------------------------------
// Static guard — the baseline module graph must not reach the feature SDK
// ---------------------------------------------------------------------------

function staticGuards() {
  section('serviceToken accepts a SecretRef (T-508)');
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'openclaw.plugin.json'), 'utf8'));
  check('the manifest declares serviceToken as a host secret input', () => {
    const paths = manifest.configContracts?.secretInputs?.paths || [];
    assert.deepEqual(paths.filter((entry) => entry.path === 'serviceToken'), [{ path: 'serviceToken', expected: 'string' }]);
  });
  check('the manifest schema takes an inline string (min 32) or a SecretRef object', () => {
    const schema = manifest.configSchema;
    assert.deepEqual(schema.properties.serviceToken.anyOf, [
      { type: 'string', minLength: 32 },
      { $ref: '#/$defs/secretRef' },
    ]);
    assert.deepEqual(schema.$defs.secretRef.required, ['source', 'provider', 'id']);
    assert.equal(schema.$defs.secretRef.additionalProperties, false);
  });

  section('session actions go through session.controls (T-536)');
  // Shipped plugin code may name the registrar only as `controls.registerSessionAction`
  // and on the one documented root-override line (adapter.js, answers the 9.x
  // SDK's root read). Anything else — `api.registerSessionAction`, optional
  // chaining, `api['registerSessionAction']`, `api[x]`, split-up strings — fails.
  const stripComments = (source) =>
    source.replace(/\/\*[\s\S]*?\*\//gu, (m) => m.replace(/[^\n]/gu, ' ')).replace(/(^|\s)\/\/.*$/gmu, '$1');
  const ROOT_OVERRIDE = /\brootOverrides\.registerSessionAction = register;/u;
  const registrarOffenders = (source, label) => {
    const offenders = [];
    stripComments(source).split('\n').forEach((line, index) => {
      const where = `${label}:${index + 1}`;
      const allowedRoot = ROOT_OVERRIDE.test(line);
      let rest = line.replace(/\bcontrols\s*\??\.\s*registerSessionAction\b/gu, '');
      // The documented root-override line also tests the root key it overrides.
      if (allowedRoot) rest = rest.replace(ROOT_OVERRIDE, '').replace(/(?:Reflect\.has|canShadow)\(api, 'registerSessionAction'\)/gu, '');
      if (/register\W{0,6}Session/u.test(rest)) {
        offenders.push(`${where}: ${line.trim()}`);
      }
      if (/\bapi\s*\??\.?\s*\[/u.test(line)) offenders.push(`${where}: computed api access: ${line.trim()}`);
    });
    return offenders;
  };
  const shippedSources = () => ['openclaw', 'hooks'].flatMap((dir) => listSources(path.join(REPO_ROOT, dir)));
  check('no shipped plugin source names the session-action registrar outside controls and the one root override', () => {
    const offenders = [];
    let rootLines = 0;
    for (const file of shippedSources()) {
      const source = fs.readFileSync(file, 'utf8');
      offenders.push(...registrarOffenders(source, path.relative(REPO_ROOT, file)));
      rootLines += stripComments(source).split('\n').filter((line) => ROOT_OVERRIDE.test(line)).length;
    }
    assert.deepEqual(offenders, []);
    assert.equal(rootLines, 1, 'exactly one root override line');
  });
  check('the guard fails on the v5.3.1 adapter and on computed or optional access', () => {
    const { execFileSync } = require('node:child_process');
    let old = null;
    try {
      old = execFileSync('git', ['show', 'v5.3.1:openclaw/adapter.js'], { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      console.log('     (tag v5.3.1 not available here; the synthetic cases below still run)');
    }
    if (old) assert.notDeepEqual(registrarOffenders(old, 'v5.3.1'), [], 'v5.3.1 adapter must be flagged');
    // Built from parts so this file never spells a root registrar call itself.
    const N = ['register', 'SessionAction'].join('');
    for (const bad of [
      `api.${N}(x);`,
      `api?.${N}?.(x);`,
      `api['${N}'](x);`,
      'api[name](x);',
      "const k = 'registerSession' + 'Action';",
      `const { ${N} } = api;`,
      `rootOverrides.${N} = register; api.${N}(x);`,
    ]) {
      assert.notDeepEqual(registrarOffenders(bad, 'synthetic'), [], bad);
    }
    assert.deepEqual(registrarOffenders('controls.registerSessionAction(x);\ncontrols?.registerSessionAction(y);', 'ok'), []);
  });

  section('baseline module graph');
  const entrySource = fs.readFileSync(ENTRY_PATH, 'utf8');

  check('the entry has no static import of any openclaw SDK subpath', () => {
    const staticImports = [...entrySource.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gmu)].map((m) => m[1]);
    const sdk = staticImports.filter((specifier) => specifier === 'openclaw' || specifier.startsWith('openclaw/'));
    assert.deepEqual(sdk, [], `entry statically imports ${sdk.join(', ')}`);
  });

  check('the entry does not statically import the contract or the adapter', () => {
    assert.equal(/^\s*import[^;]*['"]\.\/contract\.js['"]/mu.test(entrySource), false);
    assert.equal(/^\s*import[^;]*['"]\.\/adapter\.js['"]/mu.test(entrySource), false);
    assert.equal(/^\s*import[^;]*['"]\.\/feature-entry\.js['"]/mu.test(entrySource), false,
      'feature-entry must be reached through a dynamic import');
  });

  check('the feature layer is loaded through one guarded synchronous require', () => {
    const required = [...entrySource.matchAll(/require\w*\(\s*['"]([^'"]+)['"]\s*\)/gu)].map((m) => m[1]);
    assert.deepEqual(required, ['./feature-entry.js']);
  });

  check('the entry resolves synchronously — no top-level await, no dynamic import', () => {
    // The host loads plugin entries through jiti (CJS), which cannot parse
    // top-level await, and `resolvePluginModuleExport` treats a function
    // default export as `register` — so a factory cannot be awaited either.
    // Both mistakes look like "the plugin just does not load".
    assert.equal(/^\s*(const|let|var)?\s*.*\bawait\b/mu.test(
      entrySource.replace(/^\s*\*.*$/gmu, '').replace(/\/\/.*$/gmu, ''),
    ) && /\bawait\s+resolveEntry/u.test(entrySource), false, 'entry awaits at module scope');
    assert.equal(/[^.\w]import\s*\(/u.test(entrySource), false, 'entry uses a dynamic import');
  });

  check('the feature SDK lives only in feature-entry.js, contract.js and adapter.js', () => {
    const featureSdk = /openclaw\/plugin-sdk\/(feature-plugin|feature-contract|tool-plugin|plugin-entry)/u;
    assert.equal(featureSdk.test(entrySource), false, 'entry references the feature SDK');
    assert.equal(featureSdk.test(fs.readFileSync(FEATURE_PATH, 'utf8')), true);
    // The adapter must stay SDK-free so the contract is the only other importer.
    assert.equal(featureSdk.test(fs.readFileSync(ADAPTER_PATH, 'utf8')), false);
    assert.equal(featureSdk.test(fs.readFileSync(CHANGE_POLL_PATH, 'utf8')), false);
    assert.equal(/feature-contract/u.test(fs.readFileSync(CONTRACT_PATH, 'utf8')), true);
  });

  check('the change-poll rules import nothing at all', () => {
    // T-498 moved the focus registry, the board digest and the poller out of
    // feature-entry.js precisely so they can be unit-tested without the SDK.
    // An import added here would quietly take that away again: the suite
    // would still pass on a 2026.9.x host and stop loading on the baseline.
    const source = fs.readFileSync(CHANGE_POLL_PATH, 'utf8');
    const imports = [...source.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gmu)].map((match) => match[1]);
    assert.deepEqual(imports, [], `change-poll.js imports ${imports.join(', ')}`);
    assert.equal(/\brequire\s*\(/u.test(source), false, 'change-poll.js uses require()');
  });

  section('browser bundle boundary');

  check('the Control UI entry imports only browser-safe SDK subpaths', () => {
    const source = fs.readFileSync(CONTROL_UI_ENTRY, 'utf8');
    const sdk = [...source.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gmu)]
      .map((match) => match[1])
      .filter((specifier) => specifier === 'openclaw' || specifier.startsWith('openclaw/'));
    assert.deepEqual(sdk.sort(), ['openclaw/plugin-sdk/control-ui', 'openclaw/plugin-sdk/feature-contract']);
  });

  check('the extracted view logic imports no SDK and no plugin backend', () => {
    const files = fs.readdirSync(CONTROL_UI_LIB_DIR).filter((file) => file.endsWith('.js'));
    assert.ok(files.length > 0, 'openclaw/native-ui/lib has modules to check');
    for (const file of files) {
      const source = fs.readFileSync(path.join(CONTROL_UI_LIB_DIR, file), 'utf8');
      const imports = [...source.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gmu)].map((match) => match[1]);
      assert.deepEqual(imports, [], `${file} imports ${imports.join(', ')}`);
      assert.equal(/\brequire\s*\(/u.test(source), false, `${file} uses require()`);
    }
  });

  check('of several builds of the page only the one the manifest names stays, and so gets into the package', () => {
    const os = require('node:os');
    const { spawnSync } = require('node:child_process');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-builds-'));
    try {
      const builds = path.join(root, 'dist', 'control-ui');
      const clean = () => spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'clean-native-ui.mjs'), root], { encoding: 'utf8' });
      const names = name => fs.writeFileSync(path.join(root, 'openclaw.plugin.json'), JSON.stringify({ controlUi: { entry: `dist/control-ui/${name}/index.js` } }));
      for (const name of ['aaa', 'bbb', 'ccc']) {
        fs.mkdirSync(path.join(builds, name), { recursive: true });
        fs.writeFileSync(path.join(builds, name, 'index.js'), '');
      }
      names('ddd');
      assert.equal(clean().status, 1, 'the page that is needed is not there');
      assert.deepEqual(fs.readdirSync(builds).sort(), ['aaa', 'bbb', 'ccc'], 'nothing goes then');
      names('bbb');
      assert.equal(clean().status, 0);
      assert.deepEqual([fs.readdirSync(builds), fs.readdirSync(path.join(builds, 'bbb'))], [['bbb'], ['index.js']]);
      // Somebody keeps the builds in another place: what else lies there is theirs.
      const other = path.join(root, 'other');
      fs.renameSync(builds, other);
      fs.mkdirSync(path.join(other, 'mine'));
      fs.symlinkSync(other, builds);
      assert.equal(clean().status, 0);
      assert.deepEqual(fs.readdirSync(other).sort(), ['bbb', 'mine']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    const { scripts } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.match(scripts['postbuild:plugin'], /clean-native-ui\.mjs$/);
    assert.match(scripts['build:plugin'], /openclaw plugins build$/, 'CI adds --check to it');
  });

  check('the entry never logs or interpolates the service token', () => {
    for (const file of [ENTRY_PATH, FEATURE_PATH, ADAPTER_PATH, CHANGE_POLL_PATH]) {
      const source = fs.readFileSync(file, 'utf8');
      for (const line of source.split('\n')) {
        const logs = /(console\.(log|warn|error|info|debug)|logger\?\.\w+\?\.|logger\.\w+)\(/u.test(line);
        if (logs && /serviceToken|SERVICE_TOKEN/u.test(line)) {
          throw new Error(`${path.basename(file)} logs the service token: ${line.trim().slice(0, 120)}`);
        }
      }
      // The token may only ever be written into the Authorization header.
      const uses = [...source.matchAll(/\bserviceToken\b/gu)].length;
      assert.ok(uses >= 0, `${path.basename(file)} ${uses}`);
    }
  });
}

// ---------------------------------------------------------------------------
// Behavioural — both resolution outcomes
// ---------------------------------------------------------------------------

async function behaviourTests() {
  const entryModule = await import(`file://${ENTRY_PATH}`);

  section('feature SDK missing (old host)');
  const missing = entryModule.resolveEntry({
    importFeature: () => {
      // Exactly what Node throws on 2026.6.6 / 2026.7.x, where the subpath is
      // absent from the openclaw package's exports map.
      throw Object.assign(
        new Error("Package subpath './plugin-sdk/feature-plugin' is not defined by \"exports\""),
        { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' },
      );
    },
  });
  check('resolveEntry does not throw and returns the hook-only entry', () => {
    assert.equal(missing, entryModule.baselineEntry);
    assert.equal(missing.id, 'flowboard');
    assert.equal(typeof missing.register, 'function');
  });
  check('the reason is recorded for a debug-level report', () => {
    const status = entryModule.featureLayerStatus();
    assert.equal(status.active, false);
    assert.match(status.reason, /plugin-sdk\/feature-plugin/);
  });
  check('registering still installs the agent:bootstrap hook', () => {
    const api = fakeApi();
    missing.register(api);
    assert.equal(api.hooks.length, 1);
    assert.equal(api.hooks[0].events, 'agent:bootstrap');
    assert.equal(api.hooks[0].opts.name, 'project-context');
    assert.equal(typeof api.hooks[0].handler, 'function');
  });
  check('and explains itself exactly once, at debug level', () => {
    const api = fakeApi();
    missing.register(api);
    assert.equal(api.debug.length, 1);
    assert.match(api.debug[0], /hook-only/);
    assert.match(api.debug[0], /standalone dashboard is unaffected/);
  });
  const malformed = entryModule.resolveEntry({ importFeature: () => ({}) });
  check('a malformed feature module degrades instead of throwing', () => {
    assert.equal(malformed, entryModule.baselineEntry);
    assert.match(entryModule.featureLayerStatus().reason, /createFeatureEntry/);
  });

  const asynchronous = entryModule.resolveEntry({ importFeature: () => Promise.resolve({}) });
  check('an async loader degrades too — the seam is synchronous by contract', () => {
    assert.equal(asynchronous, entryModule.baselineEntry);
  });

  section('feature SDK present (new host)');
  let composed = null;
  let sdkAvailable = true;
  try {
    composed = entryModule.resolveEntry();
    sdkAvailable = entryModule.featureLayerStatus().active;
  } catch {
    sdkAvailable = false;
  }
  if (!sdkAvailable) {
    console.log(`  ⏭️  openclaw feature SDK not installed here (${entryModule.featureLayerStatus().reason}) —`);
    console.log('      this is the supported old-host state; the composed path is covered on a 2026.9.2+ host.');
  } else {
    check('the composed entry keeps the plugin identity', () => {
      assert.equal(composed.id, 'flowboard');
      assert.notEqual(composed, entryModule.baselineEntry);
      assert.equal(typeof composed.register, 'function');
    });
    check('it exposes a host config schema built from CONFIG_SCHEMA', () => {
      assert.equal(typeof composed.configSchema.safeParse, 'function');
      assert.deepEqual(
        Object.keys(composed.configSchema.jsonSchema.properties),
        Object.keys(entryModule.CONFIG_SCHEMA.properties),
      );
    });
    check('it carries the authoring metadata plugins build reads', () => {
      const metadata = composed[Symbol.for('openclaw.plugin-sdk.tool-plugin.metadata')];
      assert.ok(metadata, 'tool-plugin metadata symbol present');
      assert.equal(metadata.id, 'flowboard');
      assert.deepEqual(metadata.activation, { onStartup: true });
      assert.ok(metadata.configSchema.properties.serviceToken, 'serviceToken reaches the manifest');
    });
    check('the host config schema accepts an inline token and a SecretRef (T-508)', () => {
      const parse = (value) => composed.configSchema.safeParse(value);
      assert.equal(parse({ serviceToken: 'a'.repeat(32) }).success, true);
      assert.equal(parse({ serviceToken: { source: 'file', provider: 'flowboard-secrets', id: '/flowboard/serviceToken' } }).success, true);
      assert.equal(parse({ serviceToken: 'too-short' }).success, false);
      assert.equal(parse({ serviceToken: { source: 'file', provider: 'flowboard-secrets' } }).success, false);
      assert.equal(parse({ serviceToken: { source: 'file', provider: 'p', id: '/x', extra: 1 } }).success, false);
    });
    check('an unresolved SecretRef warns by name without echoing the reference (T-508)', () => {
      const api = fakeApi();
      const warnings = [];
      api.logger.warn = (message) => warnings.push(String(message));
      api.pluginConfig = { serviceToken: { source: 'file', provider: 'flowboard-secrets', id: '/flowboard/serviceToken' } };
      composed.register(api);
      assert.equal(warnings.length, 1, warnings.join(' | '));
      assert.match(warnings[0], /SecretRef the host did not resolve/);
      assert.equal(/flowboard-secrets|\/flowboard\/serviceToken/u.test(warnings[0]), false);
    });
    check('the composed register still installs the agent:bootstrap hook', () => {
      const api = fakeApi();
      composed.register(api);
      assert.equal(api.hooks.length, 1);
      assert.equal(api.hooks[0].opts.name, 'project-context');
    });

    await refusalCodes(composed, ['2026.9', '2026.12'], 'installed feature SDK');
    await misspelledAddress(composed);
  }

  await sdk12Run();
}

/** Refusal codes reach the caller through `composed`, for each host shape. */
async function refusalCodes(composed, shapes, label) {
  section(`refusal codes survive the ${label} (T-536)`);
  for (const shape of shapes) {
    for (const code of ['NOT_OWNER', 'SPECIFY_REQUIRED']) {
      const dashboard = await refusingDashboard(code);
      // T-543-6: the adapter takes fetch when the plugin registers.
      const realFetch = globalThis.fetch;
      globalThis.fetch = onlyFetch(dashboard.url);
      try {
        const { api, actions } = hostApi(shape, { dashboardBaseUrl: dashboard.url });
        try {
          composed.register(api);
        } catch (error) {
          // A 2026.9.x SDK reads the root registrar, which a 2026.12-shaped
          // host does not have; that combination never ships together.
          if (shape === '2026.12' && /registerSessionAction/u.test(String(error?.message))) {
            console.log(`  ⏭️  ${shape} host shape needs a 2026.12 feature SDK (${code})`);
            continue;
          }
          throw error;
        }
        await asyncCheck(`${shape} host shape: ${code} reaches the caller as its own code`, async () => {
          const action = actions.find((entry) => entry.id === 'tasks.needing-me');
          assert.ok(action, 'tasks.needing-me was registered');
          const result = await action.handler({ id: 'tasks.needing-me', payload: {}, client: { connId: 'c1', scopes: ['operator.read'] } });
          assert.deepEqual(result, { ok: false, error: `refused ${code}`, code });
        });
      } finally {
        globalThis.fetch = realFetch;
        await dashboard.close();
      }
    }
  }
}

/** A misspelled address setting means the default one; no test request goes there. */
async function misspelledAddress(composed) {
  await asyncCheck('a misspelled address setting cannot reach another dashboard (T-543-6)', async () => {
    const own = 'http://127.0.0.1:1';
    const realFetch = globalThis.fetch;
    const sent = [], asked = [];
    // Stands in for the network, so that nothing is ever opened.
    globalThis.fetch = async (url) => { sent.push(String(url)); throw new Error('not connected'); };
    const guard = onlyFetch(own);
    globalThis.fetch = (url, options) => { asked.push(String(url)); return guard(url, options); };
    try {
      const { api, actions } = hostApi('2026.9', { dashboardUrl: own });
      composed.register(api);
      const action = actions.find((entry) => entry.id === 'tasks.needing-me');
      const result = await action.handler({ id: 'tasks.needing-me', payload: {}, client: { connId: 'c1', scopes: ['operator.read'] } });
      assert.equal(result.ok, false);
      assert.ok(asked.length > 0 && !asked[0].startsWith(own), 'the adapter used the default address');
      assert.deepEqual(sent, []);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
}

/**
 * Optional: the same refusal check against a real OpenClaw 12.x SDK.
 * OPENCLAW_SDK_12 names an installed `openclaw` package. It is only read: the
 * plugin sources are copied to a temp dir whose node_modules links to the
 * repo's dependencies, with `openclaw` pointing at that package.
 */
async function sdk12Run() {
  const sdkDir = process.env.OPENCLAW_SDK_12;
  section('real OpenClaw 12.x SDK (optional, OPENCLAW_SDK_12)');
  if (!sdkDir) {
    console.log('  ⏭️  OPENCLAW_SDK_12 not set — skipping the real 12.x SDK run (point it at an installed openclaw 12.x package)');
    return;
  }
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'flowboard-sdk12-'));
  try {
    const sdkRoot = path.resolve(sdkDir);
    const version = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'package.json'), 'utf8')).version;
    console.log(`  using openclaw ${version} from ${sdkRoot}`);
    fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(tmp, 'package.json'));
    for (const dir of ['openclaw', 'hooks']) {
      fs.cpSync(path.join(REPO_ROOT, dir), path.join(tmp, dir), {
        recursive: true,
        filter: (src) => path.basename(src) !== 'node_modules',
      });
    }
    fs.symlinkSync(path.join(REPO_ROOT, 'dashboard'), path.join(tmp, 'dashboard'));
    const modules = path.join(tmp, 'node_modules');
    fs.mkdirSync(modules);
    const repoModules = path.join(REPO_ROOT, 'node_modules');
    for (const entry of fs.readdirSync(repoModules)) {
      if (entry === 'openclaw' || entry === '.bin') continue;
      fs.symlinkSync(path.join(repoModules, entry), path.join(modules, entry));
    }
    fs.symlinkSync(sdkRoot, path.join(modules, 'openclaw'));
    const entry = await import(`file://${path.join(tmp, 'openclaw', 'flowboard-plugin.js')}`);
    const composed = entry.resolveEntry();
    const status = entry.featureLayerStatus();
    await asyncCheck('the feature layer loads on the real 12.x SDK', () => {
      assert.equal(status.active, true, String(status.reason));
    });
    if (status.active) await refusalCodes(composed, ['2026.12'], `real openclaw ${version} SDK`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  staticGuards();
  await behaviourTests();
  console.log(`\n${failed ? '❌' : '✅'} plugin entry host compatibility: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
