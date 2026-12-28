'use strict';

/**
 * T-543-10: the editor of the file view saves a text only over the version it
 * was made from. If somebody else changed the file meanwhile, nothing is
 * written, the text stays, and the page says what can be done.
 *
 * Run: npx vite build && node test-files-conflict-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MOD, reporter, withDashboard } = require('./test-support/browser-harness.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Saving over a changed file (T-543-10)');
const WAIT = { timeout: 15000 };
const POLL = { timeout: 45000 }; // the file view looks for changes every 15 seconds

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

async function main() {
  // The server puts a backup of the projects beside their directory.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-files-conflict-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page, base }) => {
      await api('POST', '/projects', { name: 'p' });
      const topicsDir = path.join(projects, 'p/design');
      const file = path.join(topicsDir, 'D-001-loans.md');
      fs.mkdirSync(topicsDir, { recursive: true });
      fs.writeFileSync(file, '# Loans\n\nFirst.\n');
      const onDisk = () => fs.readFileSync(file, 'utf8');

      const bodies = [];
      page.on('request', request => { if (request.method() === 'PUT' && request.url().includes('/files/')) bodies.push(JSON.parse(request.postData())); });
      // The clipboard belongs to whoever runs this test.
      await page.evaluateOnNewDocument(() => {
        window.copied = [];
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied.push(text); } } });
      });

      const has = (selector, text) => page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)]
        .some(node => node.textContent.includes(wanted)), WAIT, selector, text);
      const click = async (selector, text = '') => {
        await has(selector, text);
        await page.evaluate((target, wanted) => [...document.querySelectorAll(target)].find(node => node.textContent.includes(wanted)).click(), selector, text);
      };
      const edit = async (text) => {
        await click('.file-preview-actions button[title="Edit"]');
        await type(text);
      };
      const type = async (text) => {
        await page.waitForSelector('.cm-content', WAIT);
        await page.click('.cm-content');
        await page.keyboard.down(MOD);
        await page.keyboard.press(MOD === 'Meta' ? 'ArrowDown' : 'End'); // to the end of the text
        await page.keyboard.up(MOD);
        await page.keyboard.type(text);
        await has('.cm-content', text);
      };
      const save = () => click('.file-preview-actions button[title^="Save"]');
      const saved = () => page.waitForFunction(() => !document.querySelector('.cm-content'), WAIT);
      const banner = text => has('.file-conflict-banner[role="alert"]', text);

      // Holds the next request like this until it is let go.
      let wanted = null;
      await page.setRequestInterception(true);
      page.on('request', request => {
        const { pathname } = new URL(request.url());
        if (wanted?.method === request.method() && pathname.endsWith(wanted.suffix)) {
          const { resolve } = wanted;
          wanted = null;
          resolve(request);
        } else request.continue().catch(() => {});
      });
      const hold = (method, suffix) => {
        const held = new Promise((resolve, reject) => {
          const timer = setTimeout(reject, POLL.timeout, new Error(`no ${method} …${suffix}`));
          wanted = { method, suffix, resolve: request => { clearTimeout(timer); resolve(request); } };
        });
        held.catch(() => {}); // the step that waits for it says so
        return held;
      };
      const settled = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

      await page.goto(`${base}/?agentId=e2e`, { waitUntil: 'networkidle2' });
      await page.waitForSelector('[data-project="p"]', WAIT);
      await page.click('[data-project="p"]');
      await click('#tabBar .tab[data-tab="files"]');
      await click('.tree-item', 'D-001-loans.md');
      await has('.md-content', 'First.');

      await step('saving sends the version the text was made from', async () => {
        const { version } = (await api('GET', '/projects/p/files/design/D-001-loans.md')).body;
        await edit('mine');
        await save();
        await saved();
        assert.equal(bodies.at(-1).expectedVersion, version);
        assert.match(onDisk(), /mine/);
      });
      await step('and the next one the version that was saved, without a conflict', async () => {
        await edit('again');
        await save();
        await saved();
        assert.match(onDisk(), /again/);
        assert.equal(await page.$('.file-conflict-banner'), null);
      });
      await step('a file changed by somebody else is not overwritten, and the own text stays', async () => {
        await edit('kept');
        fs.writeFileSync(file, '# Loans\n\nTheirs.\n');
        await save();
        await banner('Not saved.');
        await banner('Your text is still here');
        assert.equal(onDisk(), '# Loans\n\nTheirs.\n');
        await has('.cm-content', 'kept');
      });
      await step('saving again changes nothing about that', async () => {
        await save();
        await page.waitForFunction(() => !document.querySelector('.file-preview-actions button[title^="Save"]').disabled, WAIT);
        await banner('Not saved.');
        assert.equal(onDisk(), '# Loans\n\nTheirs.\n');
      });
      await step('looking for changes does not turn a refused save into a mere hint', async () => {
        await page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/p/files'), POLL);
        for (let i = 0; i < 20; i++) await settled(); // time for the file view to compare
        assert.match(await page.$eval('.file-conflict-banner', node => node.textContent), /Not saved\..*Overwrite with my text/);
      });
      await step('the own text can be copied', async () => {
        await click('.file-conflict-banner button', 'Copy my text');
        await page.waitForFunction(() => window.copied.length === 1, WAIT);
        assert.match(await page.evaluate(() => window.copied[0]), /First\.[\s\S]*kept/);
      });
      await step('the file as it is now can be loaded instead', async () => {
        await click('.file-conflict-banner button', 'load the file');
        await has('.md-content', 'Theirs.');
        assert.equal(await page.$('.file-conflict-banner'), null);
        assert.ok(!(await page.$eval('.file-preview', node => node.textContent)).includes('kept'));
      });
      await step('overwriting is a decision of its own, and does not cover a third text', async () => {
        await edit('wins');
        fs.writeFileSync(file, '# Loans\n\nSecond.\n');
        await save();
        await banner('Not saved.');
        fs.writeFileSync(file, '# Loans\n\nThird text.\n');
        const refused = page.waitForResponse(response => response.request().method() === 'PUT' && response.status() === 409, WAIT);
        await click('.file-conflict-banner button', 'Overwrite with my text');
        await refused;
        await page.waitForFunction(() => !document.querySelector('.file-preview-actions button[title^="Save"]').disabled, WAIT);
        await banner('Not saved.');
        assert.equal(onDisk(), '# Loans\n\nThird text.\n');
        // The answer named the third version: now it is meant.
        await page.waitForFunction(() => !document.querySelector('.file-conflict-banner button:last-child').disabled, WAIT);
        await click('.file-conflict-banner button', 'Overwrite with my text');
        await saved();
        assert.match(onDisk(), /wins/);
      });
      await step('a file deleted meanwhile is written again only on request', async () => {
        await edit('rescued');
        fs.rmSync(file);
        await save();
        await banner('This file was deleted while you were editing');
        assert.equal(fs.existsSync(file), false);
        await click('.file-conflict-banner button', 'Save as a new file');
        await saved();
        assert.match(onDisk(), /rescued/);
      });
      for (const [way, leave] of [
        ['Cancel', () => document.querySelector('.file-preview-actions button[title^="Cancel"]').click()],
        ['Escape', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))],
      ]) {
        // It asks first (T-553). The buttons are clicked in the same moment as the answer,
        // before the page can take them away.
        const leaveAndClick = async () => {
          await page.evaluate(`(${leave})()`);
          await has('[role="dialog"]', 'Discard your changes?');
          const before = [bodies.length, await page.evaluate(() => window.copied.length)];
          await page.evaluate(`(() => {
            const buttons = [...document.querySelectorAll('.file-conflict-banner button')].filter(node => !/Discard/.test(node.textContent));
            [...document.querySelectorAll('[role="dialog"] button')].find(node => node.textContent === 'Discard').click();
            buttons.forEach(node => node.click());
          })()`);
          await page.waitForFunction(() => !document.querySelector('.cm-content, .file-conflict-banner, [role="dialog"]'), WAIT);
          await page.keyboard.down('Control');
          await page.keyboard.press('s');
          await page.keyboard.up('Control');
          await settled();
          assert.deepEqual([bodies.length, await page.evaluate(() => window.copied.length)], before, 'nothing is sent or copied');
        };
        await step(`after ${way} there is no conflict, no "Overwrite" and no "Copy my text", and the file is shown as it is`, async () => {
          await edit('dropped');
          fs.writeFileSync(file, `# Loans\n\nAgent before ${way}.\n`);
          await save();
          await banner('Not saved.');
          await has('.file-conflict-banner button', 'Overwrite with my text');
          await leaveAndClick();
          await has('.md-content', `Agent before ${way}.`);
          assert.equal(onDisk(), `# Loans\n\nAgent before ${way}.\n`);
        });
        await step(`after ${way} a deleted file is not written again by "Save as a new file"`, async () => {
          await edit('dropped');
          fs.rmSync(file);
          await save();
          await has('.file-conflict-banner button', 'Save as a new file');
          await leaveAndClick();
          assert.equal(fs.existsSync(file), false);
          fs.writeFileSync(file, '# Loans\n\nBack.\n');
          await page.reload({ waitUntil: 'networkidle2' });
          await click('#tabBar .tab[data-tab="files"]');
          await click('.tree-item', 'D-001-loans.md');
          await has('.md-content', 'Back.');
        });
      }
      await step('what is typed while a newer file is on its way is not saved over that file', async () => {
        await click('.file-preview-actions button[title="Edit"]');
        await page.waitForSelector('.cm-content', WAIT);
        const reading = hold('GET', '/D-001-loans.md');
        fs.writeFileSync(file, '# Loans\n\nWritten by an agent.\n');
        const request = await reading;
        await type('early');
        const answered = page.waitForResponse(response => response.request() === request, WAIT);
        request.continue();
        await answered;
        await settled();
        await has('.cm-content', 'early');
        await save();
        await banner('Not saved.');
        assert.equal(onDisk(), '# Loans\n\nWritten by an agent.\n');
        await has('.cm-content', 'Back.');
        await has('.cm-content', 'early');
      });
      await step('and the file is shown as it is once the own text is given up', async () => {
        await click('.file-conflict-banner button', 'load the file');
        await has('.md-content', 'Written by an agent.');
      });
      await step('an untouched editor shows the newer file, and saves over that one', async () => {
        await click('.file-preview-actions button[title="Edit"]');
        await page.waitForSelector('.cm-content', WAIT);
        fs.writeFileSync(file, '# Loans\n\nNewer.\n');
        await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('Newer.'), POLL);
        await type('mine');
        await save();
        await saved();
        assert.match(onDisk(), /Newer\.[\s\S]*mine/);
      });
      await step('a file deleted while it is read again does not take the typed text with it', async () => {
        await click('.file-preview-actions button[title="Edit"]');
        await page.waitForSelector('.cm-content', WAIT);
        const reading = hold('GET', '/D-001-loans.md');
        fs.writeFileSync(file, '# Loans\n\nShort-lived.\n');
        const request = await reading;
        await type('survives');
        fs.rmSync(file);
        request.continue();
        await banner('This file was deleted');
        await has('.cm-content', 'survives');
        await click('.file-conflict-banner button', 'Keep editing');
        await save();
        await click('.file-conflict-banner button', 'Save as a new file');
        await saved();
        assert.match(onDisk(), /survives/);
      });
      // --- Only wording (T-543-16) ---
      const topic = async (end = '') => (await api('GET', `/projects/p/design/D-001${end}`)).body;
      const wording = '.file-wording input';
      const edited = async (from, to) => { // one text for another, as the editor has it
        fs.writeFileSync(file, `# Loans\n\n${from}\n`);
        await has('.md-content', from).catch(() => page.waitForFunction(text => document.querySelector('.md-content')?.textContent.includes(text), POLL, from));
        await topic(); // it is a version now
        await edit(to);
      };
      await step('“Only wording” is off at first, and replaces the text of the current version instead of making one', async () => {
        await edited('The tool wich is out.', 'Corrected.');
        assert.equal(await page.$eval(wording, node => node.checked), false);
        const { version } = await topic();
        await page.click(wording);
        await save();
        await saved();
        const now = await topic();
        assert.match(onDisk(), /Corrected\./);
        assert.deepEqual([now.version, now.content], [version, onDisk()]);
        assert.equal((await topic(`?version=${version}`)).content, onDisk());
        await edit('Another sentence.');
        assert.equal(await page.$eval(wording, node => node.checked), false, 'off again');
        await save();
        await saved();
        assert.equal(await page.$('.file-conflict-banner'), null, 'the version of the file was taken over');
        // Within two minutes edits of the file are one version, so only the text is compared.
        assert.equal((await topic()).content, onDisk());
      });
      const theirs = '# Loans\n\nTheir decision.\n';
      const refusedWording = async () => {
        await banner('Not saved.');
        await banner('Your text is still here');
        assert.equal(onDisk(), theirs);
        assert.equal(await page.$eval(wording, node => node.checked), false, 'to overwrite somebody is no wording');
      };
      await step('it does not overwrite somebody else either, before it is sent or on its way', async () => {
        await edited('Before.', 'mine');
        await page.click(wording);
        fs.writeFileSync(file, theirs);
        await save();
        await refusedWording();
        await click('.file-conflict-banner button', 'load the file');
        await has('.md-content', 'Their decision.');

        await edited('Before that.', 'mine');
        await page.click(wording);
        const writing = hold('PUT', '/design/D-001');
        await save();
        const request = await writing;
        assert.equal(JSON.parse(request.postData()).editorial, true);
        fs.writeFileSync(file, theirs);
        request.continue();
        await refusedWording();
        const { version } = await topic();
        await click('.file-conflict-banner button', 'Overwrite with my text');
        await saved();
        assert.match(onDisk(), /Before that\.[\s\S]*mine/);
        assert.equal((await topic()).content, onDisk());
        assert.ok((await topic()).version >= version);
      });
      await step('and it does not bring back a file that was deleted meanwhile', async () => {
        await edited('Short.', 'mine');
        await page.click(wording);
        fs.rmSync(file);
        await save();
        await banner('This file was deleted while you were editing');
        assert.equal(fs.existsSync(file), false);
        await click('.file-conflict-banner button', 'Save as a new file');
        await saved();
        assert.match(onDisk(), /mine/);
      });
      await step('an answer that cannot be read: it says that nobody knows, the text stays, and saving again ends it (T-543-20)', async () => {
        for (const arrives of [true, false]) {
          const words = arrives ? 'Arrived.' : 'Lost.';
          await edited(arrives ? 'First of all.' : 'Second of all.', words);
          const { version } = await topic();
          await page.click(wording);
          const writing = hold('PUT', '/design/D-001');
          await save();
          const request = await writing;
          if (arrives) assert.equal((await api('PUT', '/projects/p/design/D-001', JSON.parse(request.postData()))).status, 200);
          request.respond({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' });
          await banner('It is not known whether your text was saved');
          await banner('Save again');
          await has('.cm-content', words);
          assert.equal(await page.$$eval('.toast, .file-conflict-banner', nodes => nodes.some(node => /not saved/i.test(node.textContent))), false);
          assert.equal(onDisk().includes(words), arrives);
          assert.equal(await page.$eval(wording, node => node.checked), true);
          await save();
          await saved();
          assert.equal(await page.$('.file-conflict-banner'), null);
          const now = await topic();
          assert.deepEqual([now.version, now.content, now.content.split(words).length], [version, onDisk(), 2], 'once, and no new version');
        }
      });
      // Saves with “Only wording”; the text arrives or not, and the answer cannot be read.
      const unread = { status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' };
      const unknown = async (from, words, arrives = true) => {
        await edited(from, words);
        const { version } = await topic();
        await page.click(wording);
        const writing = hold('PUT', '/design/D-001');
        await save();
        const request = await writing;
        if (arrives) assert.equal((await api('PUT', '/projects/p/design/D-001', JSON.parse(request.postData()))).status, 200);
        request.respond(unread);
        await banner('It is not known whether your text was saved');
        return version;
      };
      const banners = () => page.$$eval('.file-conflict-banner', nodes => nodes.map(node => node.textContent));
      await step('the next attempt fails too, before anything is sent: it is still not known, and never “Not saved” (T-543-20)', async () => {
        const version = await unknown('Third of all.', 'Arrived again.');
        await page.evaluate(() => { window.said = []; new MutationObserver(all => all.forEach(({ addedNodes }) => addedNodes.forEach(node => window.said.push(node.textContent)))).observe(document.querySelector('#toastContainer'), { childList: true }); });
        for (const ticked of [true, false]) {
          if (!ticked) await page.click(wording);
          const reading = hold('GET', ticked ? '/design/D-001' : '/D-001-loans.md');
          await save();
          const request = await reading;
          await page.waitForFunction(() => !document.querySelector('.file-conflict-banner'), WAIT); // it is being tried
          request.respond(unread);
          if (ticked) (await hold('GET', '/D-001-loans.md')).respond(unread);
          await banner('It is not known whether your text was saved');
          await has('.cm-content', 'Arrived again.');
          assert.deepEqual([(await banners()).length, await page.evaluate(() => window.said)], [1, []]);
        }
        await page.click(wording);
        await save();
        await saved();
        assert.deepEqual([(await topic()).version, (await topic()).content], [version, onDisk()]);
        assert.match(onDisk(), /Arrived again\./);
      });
      await step('who goes on typing meanwhile saves over the own text, with the tick or without (T-543-20)', async () => {
        for (const ticked of [true, false]) {
          const version = await unknown(ticked ? 'Fourth of all.' : 'Fifth of all.', 'Mine.');
          await type(' And more.');
          if (!ticked) await page.click(wording);
          await save();
          await saved();
          assert.equal(await page.$('.file-conflict-banner'), null);
          assert.match(onDisk(), /Mine\. And more\.\s*$/);
          assert.equal((await topic()).version, ticked ? version : version + 1);
        }
      });
      await step('but never over a text of somebody else (T-543-20)', async () => {
        for (const ticked of [true, false]) {
          await unknown(ticked ? 'Sixth of all.' : 'Seventh of all.', 'Mine.');
          await type(' And more.');
          if (!ticked) await page.click(wording);
          fs.writeFileSync(file, theirs);
          await save();
          await refusedWording();
          assert.equal((await banners()).length, 1);
          await click('.file-conflict-banner button', 'load the file');
          await has('.md-content', 'Their decision.');
        }
      });
      await step('the file view notices that the file is another one while the outcome is not known: one message, not two (T-543-20)', async () => {
        await unknown('Eighth of all.', 'Noticed.');
        await page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/files') && response.ok(), POLL);
        await settled();
        await settled();
        assert.deepEqual((await banners()).map(text => text.slice(0, 15)), ['It is not known']);
        await save();
        await saved();
        assert.equal(await page.$('.file-conflict-banner'), null);
      });
      await step('while a text is being saved it cannot be changed or thrown away', async () => {
        const writing = hold('PUT', '/D-001-loans.md');
        await edit('sent');
        const shown = await page.$eval('.cm-content', node => node.textContent);
        await save();
        const request = await writing;
        await page.click('.cm-content');
        await page.keyboard.type('lost?');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Escape');
        await settled();
        assert.equal(await page.$eval('.cm-content', node => node.textContent), shown);
        assert.ok(await page.$$eval('.markdown-editor-tool', tools => tools.length > 0 && tools.every(tool => tool.disabled)));
        request.continue();
        await saved();
        assert.match(onDisk(), /sent\s*$/);
      });
      await step('a refusal for another reason is said, and the text stays', async () => {
        await edit('long');
        await page.evaluate(() => {
          const real = window.fetch;
          window.fetch = (url, options) => (options?.method === 'PUT'
            ? Promise.resolve(new Response(JSON.stringify({ error: 'Content too large (max 100KB)' }), { status: 413 })) : real(url, options));
        });
        await save();
        await has('.toast', 'Content too large');
        await has('.cm-content', 'long');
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
