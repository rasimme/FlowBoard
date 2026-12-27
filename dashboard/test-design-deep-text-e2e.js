'use strict';

/**
 * T-543-10: Markdown nested so deeply that drawing it would end the browser tab
 * is shown as it is written, on the page of a topic, on its card in the list and
 * in the file preview. Everything else looks as before.
 *
 * Every step has a tab of its own, and a tab that crashes fails only its step.
 *
 * Run: npx vite build && node test-design-deep-text-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Deeply nested Markdown (T-543-10)');
const WAIT = { timeout: 15000 };
const POLL = { timeout: 45000 }; // the file view looks for changes every 15 seconds

// What nests, by the number of levels in the parsed text.
const NESTED = {
  quotes: n => `${'>'.repeat(n)} core`,
  lists: n => `${'- '.repeat(n / 2)}core`,
  'numbered lists': n => `${'1. '.repeat(n / 2)}core`,
  'quotes and lists': n => `${'> - '.repeat(n / 3)}core`,
  'bold text': n => `${'**a '.repeat(n)}core${' b**'.repeat(n)}`,
  'emphasis of two kinds': n => `${'*a _b '.repeat(n / 2)}core${' c_ d*'.repeat(n / 2)}`,
  'struck text': n => `${'~~a '.repeat(n)}core${' b~~'.repeat(n)}`,
};
const kinds = Object.keys(NESTED);
const topic = (goal, why) => `# Topic\n\n${goal}\n\n## Why\n\n${why}\n\n## Limits\n\n- Still here.\n`;

async function main() {
  // The server puts a backup of the projects beside their directory.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-deep-text-'));
  const projects = path.join(root, 'projects');
  const topicsDir = path.join(projects, 'p/design');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      assert.equal((await api('POST', '/projects', { name: 'p' })).status, 201);
      fs.mkdirSync(topicsDir);
      const browser = first.browser();
      const files = new Map();
      const put = (name, text) => {
        if (!files.has(name)) files.set(name, `D-${String(files.size + 1).padStart(3, '0')}`);
        const file = `${files.get(name)}-t.md`;
        fs.writeFileSync(path.join(topicsDir, file), text);
        return { id: files.get(name), file };
      };

      // A crashed tab answers nothing any more, not even that it is closed.
      const step = async (message, tab, fn) => {
        const session = await browser.createBrowserContext();
        try {
          const page = await session.newPage();
          await page.setViewport({ width: 1400, height: 900 });
          const crashed = new Promise((_, reject) => page.on('error', reject));
          const work = async () => {
            await page.goto(`${base}/?agentId=e2e`, { waitUntil: 'domcontentloaded' });
            await page.waitForSelector(`#tabBar .tab[data-tab="${tab}"]`, WAIT);
            await page.waitForFunction(() => window.appState?.viewedProject === 'p', WAIT);
            await page.evaluate(id => document.querySelector(`#tabBar .tab[data-tab="${id}"]`).click(), tab);
            await fn(page);
          };
          const running = work();
          running.catch(() => {});
          await Promise.race([running, crashed]);
          r.ok(true, message);
        } catch (error) {
          r.ok(false, `${message}: ${error.message}`);
        } finally {
          await Promise.race([session.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))]);
        }
      };
      const has = (page, selector, text, wait = WAIT) => page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)]
        .some(node => node.textContent.includes(wanted)), wait, selector, text);
      const openTopic = async (page, id) => {
        await page.waitForSelector(`[data-topic="${id}"] button`, WAIT);
        await page.evaluate(name => document.querySelector(`[data-topic="${name}"] button`).click(), id);
        await page.waitForSelector('.design-section', WAIT);
      };
      const openFile = async (page, file) => {
        await has(page, '.tree-item', file);
        await page.evaluate(name => [...document.querySelectorAll('.tree-item')].find(node => node.textContent.includes(name)).click(), file);
      };

      // As a tab still survives it, and as it did not.
      for (const levels of [150, 1800]) {
        for (const kind of kinds) {
          const text = NESTED[kind](levels);
          const { id, file } = put('probe', topic('A goal.', text));
          await step(`page: ${levels} levels of ${kind} are shown as written, the rest as usual`, 'ideas', async (page) => {
            await openTopic(page, id);
            await has(page, '[data-section="Why"] .md-raw', 'core');
            assert.equal(await page.$eval('[data-section="Why"] .md-raw', node => node.textContent), text);
            await has(page, '[data-section="Limits"] li', 'Still here.');
          });
          await step(`file preview: ${levels} levels of ${kind} are shown as written`, 'files', async (page) => {
            await openFile(page, file);
            await has(page, '.file-preview .md-raw', 'core');
          });
        }
      }

      const deepGoal = put('goal', topic(NESTED.quotes(590), 'Because.'));
      const boldGoal = put('bold goal', topic(NESTED['bold text'](1800), 'Because.'));
      await step('list and page: a goal nested too deeply is shown as written, the other cards stay', 'ideas', async (page) => {
        await has(page, `[data-topic="${deepGoal.id}"] .md-raw`, 'core');
        await has(page, `[data-topic="${boldGoal.id}"]`, '**a **a');
        await has(page, `[data-topic="${files.get('probe')}"]`, 'A goal.');
        await openTopic(page, boldGoal.id);
        await has(page, '.design-goal .md-raw', 'core');
        await has(page, '[data-section="Why"]', 'Because.');
      });

      const usual = put('usual', topic(`Goal with **bold *and* more**.`, [NESTED.quotes(60), NESTED.lists(60), NESTED['bold text'](40),
        `${'['.repeat(300)}open${'](u)'.repeat(300)}`, `[x](${'('.repeat(30)}${')'.repeat(30)})`].join('\n\n')));
      await step('text nested as nobody writes it, but not too deeply, is Markdown as before; brackets do not count', 'ideas', async (page) => {
        await openTopic(page, usual.id);
        await page.waitForFunction(() => document.querySelectorAll('[data-section="Why"] blockquote').length === 60
          && document.querySelectorAll('[data-section="Why"] li').length === 30 && document.querySelectorAll('[data-section="Why"] strong').length === 40, WAIT);
        assert.equal(await page.$('.md-raw'), null);
      });

      const mended = put('mended', topic('A goal.', NESTED.quotes(1800)));
      await step('file preview: a text that was mended meanwhile is Markdown again', 'files', async (page) => {
        await openFile(page, mended.file);
        await has(page, '.file-preview .md-raw', 'core');
        // The preview stays while the file is read again: this is the same one.
        await page.evaluate(() => { document.querySelector('.file-preview .md-content').dataset.same = 'yes'; });
        fs.writeFileSync(path.join(topicsDir, mended.file), topic('A goal.', 'Mended.'));
        await has(page, '.file-preview .md-content[data-same="yes"]', 'Mended.', POLL);
        await has(page, '.file-preview .md-content[data-same="yes"] h2', 'Limits');
        assert.equal(await page.$('.file-preview .md-raw'), null);
      });
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), error => {
  console.error(error);
  process.exit(1);
});
