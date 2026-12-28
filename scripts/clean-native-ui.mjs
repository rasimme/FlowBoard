#!/usr/bin/env node
/**
 * Removes earlier builds of the Control UI page (T-557-4).
 *
 * `openclaw plugins build` writes each build to `dist/control-ui/<hash>/` and leaves the ones
 * before it there. Only the one named in `openclaw.plugin.json` is ever loaded, but the package
 * takes all of `dist/control-ui/`. npm runs this after each `npm run build:plugin`.
 *
 * Usage: node scripts/clean-native-ui.mjs [directory of the plugin]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUILDS = 'dist/control-ui';

/**
 * What is in `dist/control-ui`: `{ current, stale }`. `current` is the directory the manifest names,
 * null if it is not there; then nothing counts as stale, because nobody knows what is needed.
 */
export function builtPages(root) {
  const { controlUi } = JSON.parse(fs.readFileSync(path.join(root, 'openclaw.plugin.json'), 'utf8'));
  const [, name] = /^dist\/control-ui\/([^/]+)\/[^/]+$/.exec(controlUi?.entry || '') || [];
  if (!name || name.startsWith('.') || !fs.existsSync(path.join(root, controlUi.entry))) return { current: null, stale: [] };
  return { current: name, stale: fs.readdirSync(path.join(root, BUILDS)).filter(entry => entry !== name).sort() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const { current, stale } = builtPages(root);
  if (!current) {
    console.error(`The page that openclaw.plugin.json names is not in ${BUILDS}. Nothing was removed.`);
    process.exit(1);
  }
  if (fs.realpathSync(path.join(root, BUILDS)) !== path.join(fs.realpathSync(root), BUILDS)) {
    console.log(`${BUILDS} is a link to another place. Nothing was removed there.`);
    process.exit(0);
  }
  for (const entry of stale) fs.rmSync(path.join(root, BUILDS, entry), { recursive: true, force: true });
  console.log(`Kept ${BUILDS}/${current}, removed ${stale.length} earlier.`);
}
