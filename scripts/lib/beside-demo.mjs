// Made-up data for the picture of the view beside a chat (T-577-2): a small app for a tool
// library, its design topic with two screens, and a question about it. The screens are drawn here,
// so nothing in them is copied from anywhere.

const CSS = `*{box-sizing:border-box}body{margin:0;background:#e9efe6;font:13px/1.35 system-ui;color:#1d2a22}
.head{display:flex;align-items:center;gap:14px;padding:16px 20px}.head b{font-size:17px}.head small{color:#5d6b62;font-size:11px}
.bar{flex:1;height:5px;border-radius:9px;background:#cfd9d0;overflow:hidden}.bar i{display:block;width:44%;height:100%;background:#1b6b45}
.b{background:#fff;border-radius:7px;padding:8px 13px;font-weight:600;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(6,1fr);gap:10px;padding:0 20px 20px}
.c{background:#fff;border-radius:9px;height:152px;padding:9px;position:relative}.c i{display:grid;place-content:center;height:104px;font:62px/1 system-ui;font-style:normal}
.c span{position:absolute;left:10px;bottom:8px;font-weight:650;font-size:13px}.c em{position:absolute;right:8px;bottom:8px;font-style:normal;font-size:11px;background:#f0f3ee;border-radius:5px;padding:2px 7px}
.w{outline:2px solid #c96a12}.n{outline:2px solid #6b3fa0}`;
const SHAPES = '▬◆▲●■⬟✚⬢▰◗▮◈';
const card = (index, color, look = '', tag = 'count') => `<div class="c ${look}"><i style="color:${color}">${SHAPES[index % SHAPES.length]}</i><span>${1 + ((index * 7) % 12)}×</span><em>${tag}</em></div>`;
const cards = (count, of) => `<div class="grid">${Array.from({ length: count }, (_, index) => of(index)).join('')}</div>`;
const SCREENS = {
  'shelf.png': `<style>${CSS}</style><div class="head"><b>Shelf 6</b><small>54 of 123 tools</small><div class="bar"><i></i></div><div class="b">Show plan</div></div>${cards(17, index => card(index, index < 6 ? '#22262b' : '#1f55b5', { 8: 'n', 14: 'w' }[index], index === 14 ? '3 / 5' : 'count'))}`,
  'overview.png': `<style>${CSS}</style><div class="head"><b>Tool lending</b><small>588 of 814 tools</small><div class="bar"><i></i></div><div class="b">Missing (1)</div></div>${cards(18, index => card(index + 3, index < 5 ? '#8fb0e6' : '#1f55b5', index === 5 ? 'w' : '', index < 5 ? 'done' : 'open'))}`,
};

const TEXT = `# Tool lending

Volunteers see at any time which tool is out, and who has it.

## Screens

### Shelf

- file: [Shelf](assets/D-001/shelf.png)

### Overview

- file: [Overview](assets/D-001/overview.png)

## Open questions

### How does somebody see that a tool is a replacement?

The label on the shelf still has the photo of the first one. Whoever looks for it takes the wrong tool.

- Small sign “Replacement” on the tool: it stays in sight under “Found” as well.
- Only after a tap: the shelf stays as calm as it is.
- file: [Shelf](assets/D-001/shelf.png)

Recommended: Small sign “Replacement” on the tool

### Who may extend a loan?

The member, or only a volunteer?
`;

/** Draws the screens in a tab of `browser`: name -> PNG. */
export async function drawScreens(browser) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 960, height: 575, deviceScaleFactor: 1.5 });
    const drawn = {};
    for (const [name, html] of Object.entries(SCREENS)) {
      await page.setContent(html);
      drawn[name] = Buffer.from(await page.screenshot({ type: 'png' }));
    }
    return drawn;
  } finally {
    await page.close();
  }
}

/** Makes the project `tool-library` in the dashboard at `api`, for the conversation `sessionKey`. */
export async function seedBeside(api, { sessionKey, screens, project = 'tool-library' }) {
  const call = async (method, path, body) => {
    const response = await fetch(`${api}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  await call('POST', '/projects', { name: project });
  await call('POST', `/projects/${project}/design`, { title: 'Tool lending', content: TEXT });
  for (const [filename, image] of Object.entries(screens)) await call('POST', `/projects/${project}/design/D-001/assets`, { filename, contentBase64: image.toString('base64') });
  await call('PUT', '/status', { agentId: sessionKey.split(':')[1], sessionKey, project });
  await call('PUT', '/session-context', { sessionKey, project, topic: 'D-001' });
}
