'use strict';

/**
 * T-543-11: design topics are reached like tasks, in a real browser: by the
 * search, by links and with the back button, and a change of their files shows
 * up without losing the reading position. Everything runs in the dashboard
 * itself and in the Control UI page.
 *
 * The page part needs `npm run build:plugin` in the repository root.
 *
 * Run: npx vite build && node test-design-reach-e2e.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withDashboard, reporter } = require('./test-support/browser-harness.js');
const { bundleDir, close, pageHost } = require('./test-support/native-page.js');

process.exitCode = 1; // until the end is reached: a promise that never settles ends the process

const r = reporter('Design topics: search, links, changes (T-543-11)');
const WAIT = { timeout: 30000 };
const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 375, height: 760 };

async function step(message, fn) {
  try {
    await fn();
    r.ok(true, message);
  } catch (error) {
    r.ok(false, `${message}: ${error.message}`);
  }
}

const lines = (word, count) => Array.from({ length: count }, (_, i) => `${word} ${i + 1}.`).join('\n\n');
const loans = ({ why = '', loan = '', more = '' } = {}) => `# Loans

Volunteers see at any time which tool is out.

## Why

${why}Cards get lost, see [the tool](#tool) and [members](D-001#member).

## Parts

### Loan

${loan}${lines('Loan line', 40)}

- belongs to: [Member](D-001#member)

### Tool

${lines('Tool line', 40)}

### Rückmeldung: 100% & mehr?

${lines('Answer', 40)}
${more}`;

/** The same topics in two projects, so that each view changes its own files. */
async function seed(api, projects, name) {
  assert.equal((await api('POST', '/projects', { name })).status, 201);
  const context = path.join(projects, name, 'context');
  fs.mkdirSync(context, { recursive: true });
  const write = (file, text) => fs.writeFileSync(path.join(context, file), text);
  write('D-001-members.md', `# Members\n\nEverybody has a card.\n\n## Parts\n\n### Before\n\n${lines('Before', 40)}\n\n### Member\n\n${lines('Member line', 40)}\n\n- borrows: [Loan](D-002#loan)\n`);
  write('D-002-loans.md', loans());
  write('D-003-gone.md', '# Gone soon\n\nIt was here.\n');
  write('notes.md', '# Notes\n\nFirst.\n');
  await api('GET', `/projects/${name}/design`); // versions
  fs.rmSync(path.join(context, 'D-003-gone.md'));
  const { task } = (await api('POST', `/projects/${name}/tasks`, { title: `Repair the shed of ${name}` })).body;
  assert.equal(task.id, 'T-001', 'the same number in every project');
  return { name, context, write, task: task.id, api };
}

/** Timers of the page, and the visibility it believes in. */
const instrument = page => page.evaluateOnNewDocument(() => {
  window.timers = new Map();
  window.hurry = null; // timers of this many milliseconds run at once
  const { setTimeout: set, clearTimeout: clear } = window;
  window.setTimeout = (fn, ms, ...rest) => {
    const id = set(() => { window.timers.delete(id); fn(...rest); }, ms === window.hurry ? 5 : ms);
    window.timers.set(id, ms);
    return id;
  };
  window.clearTimeout = (id) => { window.timers.delete(id); clear(id); };
  window.show = (visible) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible });
    document.dispatchEvent(new Event('visibilitychange'));
  };
});

/** One view of FlowBoard. `base` is where it is, `prefix` how it names parameters. */
function driver(page, { base, prefix, asked }) {
  const has = (selector, text = '') => page.waitForFunction((target, wanted) => [...document.querySelectorAll(target)]
    .some(node => node.textContent.includes(wanted)), WAIT, selector, text);
  const click = async (selector, text = '') => {
    await has(selector, text);
    await page.evaluate((target, wanted) => [...document.querySelectorAll(target)].find(node => node.textContent.includes(wanted)).click(), selector, text);
  };
  const d = {
    page, has, click, asked, prefix,
    // The project list lies over a narrow window until somebody closes it.
    phone: async (narrow) => {
      await page.setViewport(narrow ? PHONE : WIDE);
      await page.evaluate(on => document.querySelector('#app').classList.toggle('sidebar-collapsed', on), narrow);
    },
    text: selector => page.$eval(selector, node => node.textContent),
    open: async (params, { keep = false } = {}) => {
      if (!keep) d.answer = null; // left over if the step before failed
      const search = new URLSearchParams({ agentId: 'e2e', ...Object.fromEntries(Object.entries(params).map(([name, value]) => [prefix + name, value])) });
      await page.goto('about:blank');
      await page.goto(`${base}/?${search}`, { waitUntil: 'domcontentloaded' });
      // The tabs are there before any data. The page is ready once it shows the
      // project of the address, if there is such a project, or else any.
      await page.waitForFunction((wanted) => {
        const { projects = [], viewedProject } = window.appState || {};
        return document.querySelector('#tabBar .tab.active') && viewedProject
          && (viewedProject === wanted || !projects.some(({ name }) => name === wanted));
      }, WAIT, params.project || null);
    },
    address: () => page.evaluate(start => Object.fromEntries([...new URLSearchParams(location.search)]
      .filter(([name]) => (start ? name.startsWith(start) : !['agentId', 'theme'].includes(name))).map(([name, value]) => [name.slice(start.length), value])), prefix),
    addressIs: async (wanted) => {
      await page.waitForFunction((start, text) => {
        const found = Object.fromEntries([...new URLSearchParams(location.search)]
          .filter(([name]) => (start ? name.startsWith(start) : !['agentId', 'theme'].includes(name))).map(([name, value]) => [name.slice(start.length), value]).sort());
        return JSON.stringify(found) === text;
      }, WAIT, prefix, JSON.stringify(Object.fromEntries(Object.entries(wanted).sort()))).catch(async () => {
        assert.deepEqual(await d.address(), wanted);
      });
    },
    tab: id => page.evaluate(name => document.querySelector(`#tabBar .tab[data-tab="${name}"]`).click(), id),
    isTab: id => page.waitForSelector(`#tabBar .tab.active[data-tab="${id}"]`, WAIT),
    project: async (name) => {
      await page.waitForSelector(`[data-project="${name}"]`, WAIT);
      await page.evaluate(id => document.querySelector(`[data-project="${id}"]`).click(), name);
      await page.waitForFunction(id => window.appState?.viewedProject === id, WAIT, name);
    },
    back: () => page.evaluate(() => history.back()),
    forward: () => page.evaluate(() => history.forward()),
    title: text => has('.design-topic h1', text),
    // In sight and with the focus: that is where one reads on.
    at: id => page.waitForFunction((wanted) => {
      const node = document.activeElement;
      const box = node?.getBoundingClientRect();
      const area = document.querySelector('.design-scroll-inner')?.getBoundingClientRect();
      return node?.dataset.designElement === wanted && box.top >= area.top - 1 && box.top < area.bottom - 20;
    }, WAIT, id),
    // Until it no longer moves.
    settled: () => page.evaluate(async () => {
      const area = document.querySelector('.design-scroll-inner');
      let last = -1;
      let same = 0;
      while (same < 6) {
        await new Promise(requestAnimationFrame);
        same = area.scrollTop === last ? same + 1 : 0;
        last = area.scrollTop;
      }
      return last;
    }),
    scroll: async (top) => {
      await page.evaluate(async (to) => {
        document.querySelector('.design-scroll-inner').scrollTop = to;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, top);
    },
    scrolled: top => page.waitForFunction(wanted => Math.abs((document.querySelector('.design-scroll-inner')?.scrollTop ?? -9) - wanted) <= 1, WAIT, top),
    // Where a line is, seen from the top of the page area.
    line: text => page.evaluate((wanted) => {
      const node = [...document.querySelectorAll('.design-topic p')].find(p => p.textContent === wanted);
      return node.getBoundingClientRect().top - document.querySelector('.design-scroll-inner').getBoundingClientRect().top;
    }, text),
    // The dashboard looks for changes now; resolves when it has the answer.
    look: async () => {
      const answered = page.waitForResponse(response => d.isSnapshot(response.request()), WAIT);
      await page.evaluate(() => window.show(true));
      await (await answered).text().catch(() => {});
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    },
    pathOf: request => (new URL(request.url()).pathname === '/gateway' ? JSON.parse(request.postData() || '{}').params?.path || '' : new URL(request.url()).pathname),
    isSnapshot: request => d.pathOf(request).startsWith('/api/dashboard/snapshot'),
    toast: text => has('.toast', text),
    // Another address, as after a click on a link in the host or in the page.
    go: params => page.evaluate((wanted) => {
      if (window.hostPage) { window.hostPage.open(wanted); return; }
      history.pushState(null, '', `?${new URLSearchParams({ agentId: 'e2e', ...wanted })}`);
      dispatchEvent(new PopStateEvent('popstate'));
    }, params),
    // The panel with this task, and closing it.
    panel: title => page.waitForFunction(wanted => [...document.querySelectorAll('[data-detail-panel] *')].some(node => node.textContent === wanted), WAIT, title),
    closePanel: async () => {
      await page.evaluate(() => document.querySelector('[data-detail-panel]').previousElementSibling.click());
      await d.noPanel();
    },
    noPanel: () => page.waitForFunction(() => !document.querySelector('[data-detail-panel]'), WAIT),
    frames: () => page.evaluate(async () => { for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame); }),
    // The next request for this path waits: resolves to a function that lets it go on.
    hold: part => new Promise((resolve) => {
      d.answer = (request, url) => {
        if (!url.includes(part)) return false;
        d.answer = null;
        resolve(() => request.continue().catch(() => {}));
        return true;
      };
    }),
    // The next change of this task waits: resolves to the request.
    holdChange: (project, id) => new Promise((resolve) => {
      d.answer = (request, url) => {
        const changes = prefix ? request.postData()?.includes('"flowboard.api.write"') : request.method() !== 'GET';
        if (!changes || !url.startsWith(`/api/projects/${project}/tasks/${id}`)) return false;
        d.answer = null;
        resolve(request);
        return true;
      };
    }),
    // An answer of the test, in the envelope of the Gateway if it has to be.
    reply: (request, status, body) => {
      const text = JSON.stringify(body);
      const gateway = { status: 200, contentType: 'application/json', body: JSON.stringify({ status, headers: { 'content-type': 'application/json' }, body: text }) };
      request.respond(prefix ? gateway : { status, contentType: 'application/json', body: text }).catch(() => {});
      return true;
    },
    answer: null, // (request, path) => true if it took care of it
    toastsGone: () => page.evaluate(() => document.querySelectorAll('.toast').forEach(node => node.remove())),
    fits: async selector => assert.deepEqual(await page.evaluate((target) => {
      const wide = [...document.querySelectorAll(`${target}, ${target} *`)].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width && (box.right > window.innerWidth + 1 || box.left < -1);
      });
      return [document.documentElement.scrollWidth > window.innerWidth, wide.map(node => node.className).slice(0, 3)];
    }, selector), [false, []]),
    search: async (text) => {
      await page.click('button[aria-label="Search tasks"]');
      // The words of the last search are taken out just after it opens.
      await page.waitForFunction(() => document.activeElement?.matches('input[aria-label="Search query"]') && document.activeElement.value === '', WAIT);
      await page.type('input[aria-label="Search query"]', text);
    },
  };
  return d;
}

async function searching(d, view, { name, task }, other) {
  const { page } = d;
  await step(`${view}: the search finds a topic by an element and opens it there, with the keyboard alone`, async () => {
    await d.open({ project: other.name });
    await d.search(`project:${name} rückmeldung`);
    await d.has('[role="option"]', 'Loans › Rückmeldung: 100% & mehr?');
    assert.match(await d.text('[role="option"]'), /^D-002Loans › Rückmeldung: 100% & mehr\?Volunteers see.*topic$/);
    await page.keyboard.press('Enter');
    await d.title('Loans');
    await d.at('rückmeldung-100--mehr');
    await d.addressIs({ project: name, topic: 'D-002', element: 'rückmeldung-100--mehr' });
  });
  await step(`${view}: tasks and projects are found as before, topics come after the tasks`, async () => {
    await d.search('repair');
    await d.has('[role="option"]', 'Repair the shed');
    assert.equal(await page.$$eval('[role="option"]', nodes => nodes.filter(node => node.textContent.endsWith('topic')).length), 0);
    await page.keyboard.press('Escape');
    await d.search(`project:${name} ${task}`);
    await d.has('[role="option"]', task);
    await page.keyboard.press('Enter');
    await d.isTab('tasks');
  });
  await step(`${view}: the topic that is already open starts anew at the top, and the keyboard goes on at its title`, async () => {
    await d.open({ project: name, topic: 'D-002' });
    await d.title('Loans');
    await d.scroll(500);
    await d.search(`project:${name} loans`);
    await d.has('[role="option"]', 'Loans');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.matches('.design-topic h1'), WAIT);
    await d.scrolled(0);
  });
  await step(`${view}: at 375 pixels a result fits, and arrow keys bring the chosen one into sight`, async () => {
    await d.phone(true);
    await d.search('e');
    await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length > 3, WAIT);
    await d.fits('[role="dialog"]');
    const count = (await page.$$('[role="option"]')).length;
    for (let i = 1; i < count; i++) await page.keyboard.press('ArrowDown');
    assert.ok(await page.evaluate(() => {
      const chosen = document.querySelector('[role="option"][aria-selected="true"]').getBoundingClientRect();
      const list = document.querySelector('[role="listbox"]').getBoundingClientRect();
      return chosen.top >= list.top - 1 && chosen.bottom <= list.bottom + 1;
    }));
    await page.keyboard.press('Escape');
    await d.phone(false);
  });
}

/** What the search says while the server is still reading topics. */
async function incomplete(d, view, { name }) {
  const { page } = d;
  const notice = '[role="dialog"] [role="status"]';
  const said = 'still reading design topics';
  const nothing = { ok: true, tasks: [], total: 0, notes: [], projects: [], topicsPending: true };
  let asked = 0;
  await step(`${view}: while topics are missing in the result the search says so and asks again until they are there`, async () => {
    await d.open({ project: name });
    let enough = false;
    d.answer = (request, url) => url.startsWith('/api/search') && (asked += 1) && d.reply(request, 200, enough
      ? { ...nothing, topicsPending: undefined, topics: [{ project: name, id: 'D-002', title: 'Loans', goal: '', element: null, exact: false }] }
      : { ...nothing, topics: [] });
    await d.search('loans');
    await d.has(notice, said);
    assert.doesNotMatch(await d.text('[role="dialog"]'), /No tasks/);
    enough = true;
    await d.has('[role="option"]', 'Loans');
    assert.equal(await d.text(notice), '');
    assert.ok(asked >= 2);
  });
  await step(`${view}: it says so after the last try as well`, async () => {
    await d.open({ project: name });
    asked = 0;
    await page.evaluate(() => { window.hurry = 1000; });
    d.answer = (request, url) => url.startsWith('/api/search') && (asked += 1) && d.reply(request, 200, { ...nothing, topics: [] });
    await d.search('loans');
    await page.waitForFunction(() => document.querySelector('[role="dialog"] [role="status"]').textContent && !document.querySelector('[role="dialog"] .animate-spin'), WAIT);
    const tries = asked;
    await d.frames();
    assert.equal(asked, tries, 'it has given up');
    assert.match(await d.text(notice), new RegExp(said));
    assert.doesNotMatch(await d.text('[role="dialog"]'), /No tasks/);
    d.answer = null;
  });
}

async function links(d, view, { name, task }) {
  const { page } = d;
  await step(`${view}: a link opens a topic of another project, at the top`, async () => {
    await d.open({ project: name, topic: 'D-002' });
    await d.title('Loans');
    assert.equal(await page.evaluate(() => window.appState.viewedProject), name);
    assert.equal(await page.$eval('.design-scroll-inner', node => node.scrollTop), 0);
    await d.addressIs({ project: name, topic: 'D-002' });
  });
  await step(`${view}: a link opens an element, also with special characters or as its heading is written`, async () => {
    for (const element of ['rückmeldung-100--mehr', 'Rückmeldung: 100% & mehr?']) {
      await d.open({ project: name, topic: 'D-2', element });
      await d.at('rückmeldung-100--mehr');
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await d.at('rückmeldung-100--mehr');
  });
  await step(`${view}: a link to an element that is not there shows the topic and says so`, async () => {
    await d.open({ project: name, topic: 'D-002', element: 'old-name' });
    await d.has('.design-topic [role="alert"]', '“old-name” is not in this topic');
    await d.title('Loans');
    await d.addressIs({ project: name, topic: 'D-002' });
    await d.phone(true);
    await d.fits('.design-view');
    await d.phone(false);
  });
  await step(`${view}: a link to a deleted topic says so and offers its last version`, async () => {
    await d.open({ project: name, topic: 'D-003' });
    await d.has('.design-view [role="alert"]', 'D-003 is not there');
    await d.click('.design-view [role="alert"] button', 'Show version 1');
    await d.title('Gone soon');
    await d.open({ project: name, topic: 'D-999', element: 'x' });
    await d.has('.design-view [role="alert"]', 'D-999 is not there');
    await d.click('.design-crumbs button', 'All topics');
    await page.waitForSelector('[data-topic="D-002"]', WAIT);
  });
  await step(`${view}: a link to an unknown project says so, and the dashboard is there`, async () => {
    await d.open({ project: 'nowhere', topic: 'D-002' });
    await d.toast('There is no project “nowhere”');
    await d.isTab('overview');
    assert.equal((await d.address()).topic, undefined);
  });
  await step(`${view}: a link that cannot be one says so and runs nothing`, async () => {
    for (const [params, what] of [[{ project: name, topic: '<img src=x onerror=alert(1)>' }, 'topic'], [{ project: '../../etc', topic: 'D-001' }, 'project'], [{ topic: 'D-001' }, 'project']]) {
      await d.open(params);
      await d.toast(`its ${what} is missing or not valid`);
      assert.equal(await page.$('.toast img'), null);
      await page.waitForFunction(() => document.querySelector('#content').textContent.length > 0, WAIT);
    }
  });
  await step(`${view}: a link to a task opens it`, async () => {
    await d.open({ project: name, task });
    await d.isTab('tasks');
    await d.panel(`Repair the shed of ${name}`);
    await d.addressIs({ project: name, task });
  });
}

async function goingBack(d, view, { name, task }, other) {
  const { page } = d;
  await step(`${view}: back leads through topics and places to where one was, and forward again`, async () => {
    await d.open({});
    await d.project(name);
    await d.tab('tasks');
    await d.isTab('tasks');
    const before = await d.address();
    await d.search(`project:${name} loans`);
    await d.click('[role="option"] button', 'Loans');
    await d.title('Loans');
    await d.addressIs({ project: name, topic: 'D-002' });
    await d.scroll(700);
    await d.click('[data-section="Why"] a', 'the tool'); // in the same topic
    await d.at('tool');
    await d.addressIs({ project: name, topic: 'D-002', element: 'tool' });
    await d.settled();
    await d.scroll(300);
    await d.click('[data-design-element="loan"] .design-link', 'Member'); // in another one
    await d.title('Members');
    await d.at('member');
    await d.click('.design-crumbs button', 'All topics');
    await page.waitForSelector('[data-topic="D-002"]', WAIT);
    assert.equal((await d.address()).topic, undefined);

    await d.back();
    await d.title('Members');
    await d.back();
    await d.title('Loans');
    await d.scrolled(300);
    await d.addressIs({ project: name, topic: 'D-002', element: 'tool' });
    await d.back();
    await d.addressIs({ project: name, topic: 'D-002' });
    await d.scrolled(700);
    await d.back();
    await d.isTab('tasks');
    assert.deepEqual(await d.address(), before);
    await d.forward();
    await d.title('Loans');
    await d.scrolled(700);
  });
  await step(`${view}: back from a file and from another project`, async () => {
    await d.open({ project: name, topic: 'D-002' });
    await d.title('Loans');
    await d.scroll(400);
    await d.click('.design-crumbs button', 'Open file');
    await d.has('.file-preview-name', 'context/D-002-loans.md');
    await d.back();
    await d.title('Loans');
    await d.scrolled(400);
    await d.project(other.name);
    await d.back();
    await d.title('Loans');
    assert.equal(await page.evaluate(() => window.appState.viewedProject), name);
    await d.scrolled(400);
  });
  await step(`${view}: back after a reload, when only the address is known`, async () => {
    await d.open({});
    await d.project(name);
    await d.tab('ideas');
    await d.click('[data-topic="D-001"] button');
    await d.title('Members');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await d.title('Members');
    await d.back();
    await page.waitForFunction(() => !document.querySelector('.design-topic') && document.querySelector('#content').textContent.length > 0, WAIT);
    await d.forward();
    await d.title('Members');
  });
  await step(`${view}: other tabs and projects make no step of their own`, async () => {
    await d.open({});
    const steps = await page.evaluate(() => history.length);
    await d.project(name);
    for (const tab of ['tasks', 'files', 'ideas', 'overview']) { await d.tab(tab); await d.isTab(tab); }
    assert.equal(await page.evaluate(() => history.length), steps);
  });
  await step(`${view}: from an open topic a link to a task leads to the task, and back to the topic`, async () => {
    await d.open({ project: name, topic: 'D-001', element: 'member' });
    await d.at('member');
    await d.click('.md-content p', 'Member line 1.');
    await d.go({ project: name, task });
    await d.isTab('tasks');
    await d.addressIs({ project: name, task });
    await d.back();
    await d.title('Members');
    await d.addressIs({ project: name, topic: 'D-001', element: 'member' });
  });
}

/** Every project has a T-001: a link must never open the one of another project. */
async function sameNumbers(d, view, { name, task }, other) {
  const { page } = d;
  const mine = `Repair the shed of ${name}`;
  await step(`${view}: the same link to a task, followed again after a change of the project, opens the task it names`, async () => {
    await d.open({ project: name, task });
    await d.panel(mine);
    await d.closePanel();
    const before = await page.evaluate(() => history.length);
    await d.project(other.name);
    await d.addressIs({ project: other.name });
    assert.equal(await page.evaluate(() => history.length), before, 'another project is no step');
    if (d.prefix) { // the widget is on another page of the host
      await page.evaluate(() => window.hostPage.leave());
      await d.go({ project: name, task });
      await page.evaluate(() => window.hostPage.mount());
    } else await d.go({ project: name, task });
    await d.panel(mine);
    assert.equal(await page.evaluate(() => window.appState.viewedProject), name);
    await d.addressIs({ project: name, task });
  });
  await step(`${view}: after a link to a task, another project and a topic there, back opens no task`, async () => {
    await d.open({ project: name, task });
    await d.panel(mine);
    await d.closePanel();
    await d.project(other.name);
    await d.tab('ideas');
    await d.click('[data-topic="D-002"] button');
    await d.title('Loans');
    await d.back();
    await page.waitForFunction(() => !document.querySelector('.design-topic'), WAIT);
    await d.frames();
    assert.equal(await page.$('[data-detail-panel]'), null);
    assert.equal(await page.evaluate(() => window.appState.viewedProject), other.name);
    await d.addressIs({ project: other.name });
  });
  await step(`${view}: back from a link to a task leaves no task of the other project open`, async () => {
    await d.open({ project: other.name, topic: 'D-002' });
    await d.title('Loans');
    await d.go({ project: name, task });
    await d.panel(mine);
    const seen = page.evaluate(wanted => new Promise((resolve) => {
      new MutationObserver(() => {
        const panel = document.querySelector('[data-detail-panel]');
        if (!panel) resolve('closed');
        else if (panel.textContent.includes(wanted)) resolve('the other task');
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }), `Repair the shed of ${other.name}`);
    await d.back();
    assert.equal(await seen, 'closed');
    await d.title('Loans');
    await d.frames();
    assert.equal(await page.$('[data-detail-panel]'), null);
  });
}

/** The panel while the project changes below it. */
async function panelAndProjects(d, view, { name, task, api }, other) {
  const { page } = d;
  const [mine, theirs] = [name, other.name].map(project => `Repair the shed of ${project}`);
  await step(`${view}: from an open task the address leads to the task with the same number in another project`, async () => {
    await d.open({ project: name, task });
    await d.panel(mine);
    await d.go({ project: other.name, task });
    await d.panel(theirs);
    assert.equal(await page.evaluate(() => window.appState.viewedProject), other.name);
    await d.back();
    await d.panel(mine);
  });
  const act = {
    'a new title': async () => {
      await d.click('[data-detail-panel] h2', mine);
      await page.waitForFunction(() => document.activeElement?.matches('[data-detail-panel] textarea'), WAIT);
      await page.keyboard.type('Another title');
      await page.keyboard.press('Enter');
    },
    'a new status': async () => {
      await page.evaluate(() => document.querySelector('[data-detail-panel] [aria-label="Change status"]').click());
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(node => node.textContent === 'Open'), WAIT);
      await page.evaluate(() => [...document.querySelectorAll('button')].find(node => node.textContent === 'Open').click());
    },
    'moving it to the trash': () => page.evaluate(() => document.querySelector('[data-detail-panel] [aria-label="Delete task"]').click()),
  };
  for (const [what, change] of Object.entries(act)) {
    for (const refused of [false, true]) {
      await step(`${view}: ${what}, ${refused ? 'refused' : 'saved'} only when another project is on screen, stays out of its board and its panel`, async () => {
        try {
          // The other task has the wanted status already, so that taking the change back would show there.
          if (what === 'a new status') await api('PUT', `/projects/${other.name}/tasks/${task}?agentId=human`, { status: 'open' });
          await d.open({ project: name, task });
          await d.panel(mine);
          const held = d.holdChange(name, task);
          await change();
          const request = await held;
          await d.go({ project: other.name, task });
          await d.panel(theirs);
          const board = () => page.evaluate(() => JSON.stringify(window.appState.tasks.map(({ id, title, status, trashedAt }) => ({ id, title, status, trashedAt }))));
          const before = await board();
          assert.ok(before.includes(theirs));
          const answered = page.waitForResponse(response => response.request() === request, WAIT);
          if (refused) d.reply(request, 409, { error: 'Not now' });
          else request.continue();
          await answered;
          if (refused || what !== 'a new status') await d.has('.toast'); // the answer is dealt with; a saved status says nothing
          await d.frames();
          assert.equal(await board(), before);
          await d.panel(theirs);
        } finally { // as it was, for the next step
          await api('PUT', `/projects/${name}/tasks/${task}?agentId=human`, { trashedAt: null });
          await api('PUT', `/projects/${name}/tasks/${task}?agentId=human`, { title: mine, status: 'backlog' });
          const { body } = await api('GET', `/projects/${name}/tasks/${task}`);
          assert.deepEqual([body.task.title, body.task.status, body.task.trashedAt], [mine, 'backlog', null]);
          await api('PUT', `/projects/${other.name}/tasks/${task}?agentId=human`, { status: 'backlog' });
        }
      });
    }
  }

  const field = '[data-detail-panel] textarea[placeholder="Write a comment..."]';
  const text = () => page.$eval(field, node => node.value);
  for (const typed of [false, true]) {
    await step(`${view}: a comment whose answer comes after closing ${typed ? 'does not take away what was typed since' : 'is not left for the next task'}`, async () => {
      await d.open({ project: name, task });
      await d.panel(mine);
      const held = d.holdChange(name, task);
      await page.focus(field);
      await page.keyboard.type('Once only');
      await page.keyboard.press('Enter');
      const request = await held;
      await d.closePanel();
      await d.go({ project: other.name, task });
      await d.panel(theirs);
      if (typed) {
        await page.focus(field);
        await page.keyboard.type('More: ');
      }
      request.continue();
      await d.toast('Comment sent');
      await d.frames();
      assert.equal(await text(), typed ? 'More: Once only' : '');
    });
  }
  await step(`${view}: a description whose answer comes after the task was opened again is shown`, async () => {
    await api('PUT', `/projects/${name}/tasks/${task}`, { description: 'Before.' });
    await d.open({ project: name, task });
    await d.panel('Before.');
    const held = d.holdChange(name, task);
    await d.click('[data-detail-panel] [title="Click to edit"]', 'Before.');
    await page.waitForFunction(() => document.activeElement?.placeholder === 'Describe what this task is about', WAIT);
    await page.keyboard.type('After. ');
    await d.click('[data-detail-panel] button', 'Save');
    const request = await held;
    await d.closePanel();
    await page.evaluate(id => window.openTaskDetail(id), task);
    await d.panel('Before.');
    request.continue();
    await page.waitForFunction(() => document.querySelector('[data-detail-panel] [title="Click to edit"].text-sm')?.textContent.includes('After.'), WAIT);
  });
  await step(`${view}: a task that was moved while the panel was closed is off the board at once, and nobody is taken to its new project`, async () => {
    const { id } = (await api('POST', `/projects/${name}/tasks`, { title: 'Move me' })).body.task;
    await d.open({ project: name, task: id });
    await d.panel('Move me');
    await page.evaluate(() => document.querySelector('[data-detail-panel] [aria-label="Move task or change parent"]').click());
    await d.click('[role="dialog"] button', 'Select project');
    await d.click('[role="dialog"] li', other.name);
    const held = d.holdChange(name, id);
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find(node => node.textContent === 'Move').click());
    const request = await held;
    await page.keyboard.press('Escape');
    await d.noPanel();
    d.answer = d.isSnapshot; // the poll gets no answer: it is not what puts the board right
    request.continue();
    await d.toast('Moved to');
    await page.waitForFunction(gone => !window.appState.tasks.some(entry => entry.id === gone), WAIT, id);
    await d.frames();
    assert.equal(await page.evaluate(() => window.appState.viewedProject), name);
    assert.equal(await page.$('[data-detail-panel]'), null);
  });
  await step(`${view}: activity that arrives late is not shown at the task of another project`, async () => {
    await api('POST', `/projects/${name}/tasks/${task}/comment`, { message: `Only in ${name}`, author: 'tester' });
    await api('POST', `/projects/${other.name}/tasks/${task}/comment`, { message: `Only in ${other.name}`, author: 'tester' });
    const path = `/projects/${name}/tasks/${task}/comments`;
    const held = d.hold(path);
    await d.open({ project: name, task }, { keep: true });
    const release = await held;
    await d.go({ project: other.name, task });
    await d.panel(`Only in ${other.name}`);
    const answered = page.waitForResponse(response => d.pathOf(response.request()).includes(path), WAIT);
    release();
    await answered;
    await d.frames();
    assert.doesNotMatch(await d.text('[data-detail-panel]'), new RegExp(`Only in ${name}`));
    await d.panel(`Only in ${other.name}`);
  });
}

/** A newer address counts, also while the page is still on its way to an older one. */
async function overtaken(d, view, { name }, other) {
  const { page } = d;
  await step(`${view}: a link that is overtaken by another one says and changes nothing any more`, async () => {
    await d.open({ project: name });
    let held = d.hold('/api/dashboard/snapshot');
    await d.go({ project: 'nowhere', topic: 'D-002' }); // looks for a newer list of projects
    let release = await held;
    await d.go({ project: name, topic: 'D-001' });
    await d.title('Members');
    const answered = page.waitForResponse(response => d.isSnapshot(response.request()), WAIT);
    release();
    await answered;
    await d.frames();
    assert.equal(await page.$('.toast'), null);
    await d.addressIs({ project: name, topic: 'D-001' });

    await d.open({ project: name });
    held = d.hold(`/projects/${other.name}/tasks`);
    await d.go({ project: other.name, topic: 'D-001' });
    release = await held;
    held = d.hold(`/projects/${name}/tasks`);
    await d.go({ project: name, topic: 'D-002' });
    release();
    release = await held;
    await d.frames();
    assert.deepEqual(await d.address(), { project: name, topic: 'D-002' }, 'the address of the newer link stays');
    release();
    await d.title('Loans');
    assert.equal(await page.evaluate(() => window.appState.viewedProject), name);
  });
}

/** What only an address of its own can do. */
async function ownHistory(d, view, { name }, other) {
  const { page } = d;
  await step(`${view}: forward leads to the tab after the topic, although the one before has the same address`, async () => {
    await d.open({ project: name });
    await page.evaluate(() => history.replaceState({ ...history.state, kept: 'by somebody else' }, ''));
    await d.tab('tasks');
    await d.isTab('tasks');
    await d.search(`project:${name} loans`);
    await d.click('[role="option"] button', 'Loans');
    await d.title('Loans');
    await d.click('.design-crumbs button', 'Open file');
    await d.isTab('files');
    await d.back();
    await d.title('Loans');
    await d.forward();
    await d.isTab('files');
    await d.back();
    await d.title('Loans');
    await d.back();
    await d.isTab('tasks');
    assert.equal(await page.evaluate(() => history.state.kept), 'by somebody else');
    await d.project(other.name);
    await d.addressIs({ project: other.name });
    assert.equal(await page.evaluate(() => history.state.kept), 'by somebody else', 'also when the address is replaced');
  });
}

async function hosted(d, { name }) {
  const { page } = d;
  await step('Control UI page: an update by the host without a change does nothing', async () => {
    await d.open({ project: name, topic: 'D-002', element: 'tool' });
    await d.at('tool');
    await d.settled();
    await d.scroll(200);
    await page.evaluate(() => { for (let i = 0; i < 5; i++) window.hostPage.update(); });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await d.scrolled(200);
  });
  await step('Control UI page: whoever leaves the page and comes back is where they were', async () => {
    await page.evaluate(() => window.hostPage.leave());
    await page.evaluate(() => window.hostPage.mount());
    await d.title('Loans');
    await d.scrolled(200);
    await d.addressIs({ project: name, topic: 'D-002', element: 'tool' });
  });
}

async function changes(d, view, { name, context, write, api }) {
  const { page, asked } = d;
  const requests = part => asked.filter(url => url.includes(part)).length;

  await step(`${view}: with a topic on screen the dashboard looks for changes at least every 10 seconds, also when nothing happens`, async () => {
    await d.open({ project: name, topic: 'D-002' });
    await d.title('Loans');
    // Unchanged answers make the time between two looks longer, up to 30 seconds elsewhere.
    for (let i = 0; i < 3; i++) {
      const answered = page.waitForResponse(response => d.isSnapshot(response.request()), WAIT);
      await answered;
      await page.waitForFunction(() => [...window.timers.values()].some(ms => ms === 5000 || ms === 10000), WAIT);
      assert.deepEqual(await page.evaluate(() => [...window.timers.values()].filter(ms => ms >= 20000 && ms <= 30000 && ms % 10000 === 0)), []);
    }
  });
  await step(`${view}: an edit outside FlowBoard shows up by itself`, async () => {
    const from = Date.now();
    write('D-002-loans.md', loans({ why: 'Paper is patient. ' }));
    await d.has('[data-section="Why"]', 'Paper is patient.');
    console.log(`    ${view}: shown after ${((Date.now() - from) / 1000).toFixed(1)} s`);
    await d.has('.design-meta', 'Version 2');
  });
  await step(`${view}: one change is read once, and reading causes no further one`, async () => {
    await d.look();
    const topic = requests('/design/D-002');
    const list = asked.filter(url => url.endsWith('/design')).length;
    for (let i = 0; i < 4; i++) await d.look();
    assert.equal(requests('/design/D-002'), topic);
    assert.equal(asked.filter(url => url.endsWith('/design')).length, list);
    fs.appendFileSync(path.join(context, 'D-002-loans.md'), '\nOne more.\n');
    await d.look();
    await d.has('.design-topic', 'One more.');
    for (let i = 0; i < 4; i++) await d.look();
    assert.equal(requests('/design/D-002'), topic + 1);
  });
  await step(`${view}: a change shows up while somebody types in the search`, async () => {
    await d.search('nothing');
    fs.appendFileSync(path.join(context, 'D-002-loans.md'), '\nMeanwhile.\n');
    await d.look();
    await d.has('.design-topic', 'Meanwhile.');
    assert.equal(await page.evaluate(() => document.activeElement.value), 'nothing');
    await page.keyboard.press('Escape');
  });
  await step(`${view}: a change that cannot be read says so and is read by itself a little later`, async () => {
    let refused = 0;
    d.answer = (request, url) => url.split('?')[0].endsWith('/design/D-002') && refused === 0 && (refused += 1) && d.reply(request, 500, { error: 'Not now' });
    fs.appendFileSync(path.join(context, 'D-002-loans.md'), '\nSecond try.\n');
    await d.look();
    await d.has('.design-topic [role="alert"]', 'Not now');
    await d.has('.design-topic', 'Second try.');
    await page.waitForFunction(() => !document.querySelector('.design-topic [role="alert"]'), WAIT);
    d.answer = null;
  });
  for (const native of [true, false]) {
    await step(`${view}: the line one reads stays where it is when text is added or removed above, ${native ? 'as it is' : 'in a browser that does not help'}`, async () => {
      write('D-002-loans.md', loans());
      await d.look();
      await page.waitForFunction(() => !document.querySelector('.design-topic').textContent.includes('One more.'), WAIT);
      if (!native) await page.addStyleTag({ content: '.design-scroll-inner { overflow-anchor: none !important; }' });
      const middle = await page.evaluate(() => {
        const area = document.querySelector('.design-scroll-inner');
        const node = [...document.querySelectorAll('.design-topic p')].find(p => p.textContent === 'Loan line 30.');
        return area.scrollTop + node.getBoundingClientRect().top - area.getBoundingClientRect().top - 40;
      });
      await d.scroll(middle);
      const before = await d.line('Loan line 30.');
      const stays = async (text, change) => {
        write('D-002-loans.md', change);
        await d.look();
        await page.waitForFunction((wanted, there) => document.querySelector('.design-topic').textContent.includes(wanted) === there, WAIT, text.replace(/^!/, ''), !text.startsWith('!'));
        await d.settled();
        const now = await d.line('Loan line 30.');
        assert.ok(Math.abs(now - before) <= 2, `${text}: moved by ${now - before}`);
      };
      await stays('New reason 9.', loans({ why: `${lines('New reason', 9)}\n\n` })); // in another section
      await stays('New line 12.', loans({ loan: `${lines('New line', 12)}\n\n` })); // in the same element
      await stays('!New line 12.', loans());
      await stays('Extra 5.', loans({ more: `\n${lines('Extra', 5)}\n` })); // below
      await stays('Unknown section', `${loans()}\n## Wishes\n\nA.\n`.replace('## Why', '## Behavior\n\n- One step.\n\n## Why')); // a notice and a section
    });
  }
  await step(`${view}: at 375 pixels as well`, async () => {
    await d.phone(true);
    write('D-002-loans.md', loans());
    await d.look();
    await page.waitForFunction(() => !document.querySelector('.design-topic').textContent.includes('One step.'), WAIT);
    await d.scroll(1500);
    const [text, before] = await page.evaluate(() => {
      const top = document.querySelector('.design-scroll-inner').getBoundingClientRect().top;
      const node = [...document.querySelectorAll('.design-topic p')].find(p => p.getBoundingClientRect().top > top + 5);
      return [node.textContent, node.getBoundingClientRect().top - top];
    });
    write('D-002-loans.md', loans({ why: `${lines('Phone', 6)}\n\n` }));
    await d.look();
    await d.has('.design-topic', 'Phone 6.');
    await d.settled();
    assert.ok(Math.abs((await d.line(text)) - before) <= 2, `moved by ${(await d.line(text)) - before}`);
    await d.phone(false);
  });
  await step(`${view}: a hidden tab asks for nothing, and is up to date as soon as it is seen again`, async () => {
    await d.look();
    await page.evaluate(() => window.show(false));
    assert.deepEqual(await page.evaluate(() => [...window.timers.values()].filter(ms => ms >= 3000 && ms <= 30000 && ms % 5000 === 0)), []);
    const count = asked.length;
    write('D-002-loans.md', loans({ why: 'Seen later. ' }));
    await page.evaluate(() => window.show(true));
    await d.has('[data-section="Why"]', 'Seen later.');
    assert.ok(asked.length > count);
  });
  await step(`${view}: a topic whose file goes away says so, and is back when the file is`, async () => {
    const file = path.join(context, 'D-002-loans.md');
    const text = fs.readFileSync(file);
    fs.rmSync(file);
    await d.look();
    await d.has('.design-view [role="alert"]', 'D-002 is not there');
    await d.click('.design-view [role="alert"] button', 'Show version');
    await d.has('.is-notices', 'this is a stored version');
    fs.writeFileSync(file, `${text}\nBack again.\n`);
    await d.look();
    await d.has('.design-topic', 'Back again.');
    // The next version shows up too: the page has left the stored one.
    const { content, revision } = (await api('GET', `/projects/${name}/design/D-002`)).body;
    const saved = await api('PUT', `/projects/${name}/design/D-002`, { content: `${content}\nNewer version.\n`, expectedRevision: revision });
    assert.equal(saved.status, 200);
    await d.look();
    await d.has('.design-topic', 'Newer version.');
    await page.waitForFunction(() => document.querySelector('.design-topic') && !document.querySelector('.is-notices')?.textContent.includes('stored version'), WAIT);
    await d.has('.design-crumbs button', 'Open file');
  });
  await step(`${view}: the list shows a new topic and keeps its place`, async () => {
    for (let i = 20; i < 50; i++) write(`D-0${i}-t.md`, `# Topic ${i}\n\nGoal ${i}.\n`);
    await d.click('.design-crumbs button', 'All topics');
    await d.has('.design-card', 'Topic 49');
    await d.scroll(900);
    const [id, before] = await page.evaluate(() => {
      const top = document.querySelector('.design-scroll-inner').getBoundingClientRect().top;
      const card = [...document.querySelectorAll('.design-card')].find(node => node.getBoundingClientRect().top >= top);
      return [card.dataset.topic, card.getBoundingClientRect().top - top];
    });
    for (let i = 10; i < 16; i++) write(`D-0${i}-t.md`, `# Early ${i}\n`);
    await d.look();
    await d.has('.design-card', 'Early 15');
    const now = await page.evaluate(wanted => document.querySelector(`[data-topic="${wanted}"]`).getBoundingClientRect().top
      - document.querySelector('.design-scroll-inner').getBoundingClientRect().top, id);
    assert.ok(Math.abs(now - before) <= 2, `moved by ${now - before}`);
  });
  await step(`${view}: the ideas are not looked at more often than other tabs`, async () => {
    await d.click('.design-switch button', 'Ideas');
    await page.evaluate(() => { window.hurry = 5000; });
    await page.waitForFunction(() => [...window.timers.values()].some(ms => ms === 20000 || ms === 30000), WAIT);
  });
  await step(`${view}: a text that is being edited under Files is left alone`, async () => {
    await d.open({ project: name, topic: 'D-001' });
    await d.title('Members');
    await d.click('.design-crumbs button', 'Open file');
    await d.has('.file-preview-name', 'context/D-001-members.md');
    await page.waitForSelector('.file-preview-actions button[title="Edit"]', WAIT);
    await page.click('.file-preview-actions button[title="Edit"]');
    await page.waitForSelector('.cm-content', WAIT);
    await page.click('.cm-content');
    await page.keyboard.type('My own words. ');
    await d.has('.cm-content', 'My own words.');
    fs.appendFileSync(path.join(context, 'D-001-members.md'), '\nFrom elsewhere.\n');
    for (let i = 0; i < 3; i++) await d.look();
    const text = await d.text('.cm-content');
    assert.ok(text.includes('My own words.') && !text.includes('From elsewhere.'));
    assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest('.cm-editor'))), 'the keyboard is still in the text');
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-design-reach-'));
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects);
  try {
    const result = await withDashboard(async ({ api, page: first, base }) => {
      const errors = [];
      const views = [{ view: 'dashboard', base, prefix: '', library: await seed(api, projects, 'library') }];
      const other = await seed(api, projects, 'garden');
      const dir = bundleDir();
      const host = dir ? await pageHost(dir, base) : null;
      if (host) views.push({ view: 'Control UI page', base: `http://127.0.0.1:${host.address().port}`, prefix: 'p.', library: await seed(api, projects, 'archive-2') });
      else console.log('  skip - Control UI page: not built (npm run build:plugin)');
      try {
        for (const { view, base: at, prefix, library } of views) {
          const page = await first.browser().newPage();
          await page.setViewport(WIDE);
          await instrument(page);
          const asked = [];
          const d = driver(page, { base: at, prefix, asked });
          await page.setRequestInterception(true);
          page.on('request', (request) => {
            const url = d.pathOf(request);
            asked.push(url.split('?')[0]);
            if (!d.answer?.(request, url)) request.continue().catch(() => {});
          });
          page.on('pageerror', error => errors.push(`${view}: ${error.message}`));
          await page.bringToFront();
          await searching(d, view, library, other);
          await incomplete(d, view, library);
          await links(d, view, library);
          await goingBack(d, view, library, other);
          await sameNumbers(d, view, library, other);
          await panelAndProjects(d, view, library, other);
          await overtaken(d, view, library, other);
          if (!prefix) await ownHistory(d, view, library, other);
          if (prefix) await hosted(d, library);
          await changes(d, view, library);
          await page.close();
        }
      } finally {
        if (host) await close(host);
      }
      r.ok(errors.length === 0, `no script error on any page ${errors.join(' | ')}`);
    }, { env: { FLOWBOARD_PROJECTS_DIR: projects } });
    if (result.skipped) r.skip(result.reason);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => r.done(), (error) => {
  console.error(error);
  process.exit(1);
});
