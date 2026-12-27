# ADR-0052: HTML prototypes run only where the browser proves that it isolates them

## Status
Accepted (2026-12-27, T-543-24); builds on [ADR-0029](0029-local-first-single-operator-security-boundary.md),
[ADR-0037](0037-trusted-collaborators-and-native-control-ui.md) and
[ADR-0049](0049-design-topics-are-files.md)

## Date
2026-12-27

## Source
- Task: **T-543-24**.
- Code: `dashboard/prototype-frame.mjs` (the page a prototype runs in, its headers and the proof),
  `dashboard/design-prototypes.js` (what a prototype is, the size limit), `dashboard/design-images.js`,
  `dashboard/src/hooks/usePrototype.js`, `dashboard/src/components/design/TopicPrototype.jsx`,
  the route in `openclaw/feature-entry.js`.
- Tests: `dashboard/test-design-prototype-isolation-e2e.js` (a hostile prototype, with a control run),
  `dashboard/test-design-prototypes-e2e.js`, `dashboard/test-design-prototypes.js`.

## Context
A clickable HTML prototype shows a design better than an image. It is also a program:
written by an agent, taken from another tool or imported with a bundle. In the
origin of the dashboard its scripts could do whatever the operator can, because
loopback needs no credential (ADR-0029), and inside OpenClaw the page has the rights
of the operator (ADR-0037). It must not reach FlowBoard, the Gateway, storage, the page
around it or the internet.

A sandboxed frame without `allow-same-origin` has no origin, which keeps it from
reading anything. It does not keep it from sending. Measured in Microsoft Edge 159 with a
listener for TCP and UDP, a content policy that forbids every connection still leaves
WebRTC, `rel=preconnect`, `rel=prerender` and the first packets of a forbidden
navigation. A prototype could tell another server what somebody typed into it, or call
the local API blindly.

Agents are the second reader. A prototype can have megabytes, and one in the assignment
of a task would leave no room for the task.

## Decision
1. **A page without content, and the prototype in a frame inside it.** FlowBoard
   embeds a fixed page with `sandbox="allow-scripts"`. It has headers of its own:
   a content policy without any address, no permissions, and `Connection-Allowlist: ()`,
   with which the browser itself refuses every connection. It puts the prototype in an
   inner frame as `srcdoc`, which inherits all of that.
2. **Scripts run only with a proof at runtime.** The page tries to open a WebRTC
   connection and waits for the browser to report that the empty allowlist has blocked
   it, enforced and not only reported. If the report does not come within 1.5
   seconds, there is no prototype. The browser is not guessed by its name, and no setting
   switches this off.
3. **Without the proof the HTML is not even loaded.** The preview image is
   shown, and that the prototype can be used on a computer in Microsoft Edge. That is
   every WebKit browser today, so every iPhone.
4. **No address runs the HTML.** It comes as base64 in a JSON answer behind the same
   sign-in as everything else, and goes to the page as a message. The page checks who sent it
   (the window around it), what it looks like, and takes one. FlowBoard listens only to
   the window of that page, which is not the one of the prototype, and expects each
   message once. The page needs no sign-in, because it is the same for everybody.
5. **Never more than `allow-scripts`.** No same origin, popups, top navigation, forms,
   downloads or dialogs.
6. **Inside OpenClaw the plugin serves the page** with `api.registerHttpRoute`
   (`auth: "plugin"`, exact path). Nobody has to configure anything.
7. **A prototype is one HTML file beside the images of its topic**, referred to like
   them, up to 5 MB (`PROTOTYPE_MAX_BYTES`). There is no new format. The first image of
   the element that refers to it is its preview. An upload never replaces a file, and
   a file that was replaced otherwise is reported.
8. **For agents HTML is only ever a link.** Assignments, handoffs and topics name
   title, place and size. The content has an address apart from `assets`, which the
   rules name for images. A spec that is an HTML file, by its name or by its content, is
   handled the same way, also one that was linked long ago. Text and images say what
   counts.
9. **A prototype is marked as one**, because it can look like FlowBoard, and the buttons
   to close it are outside of its frame.

## Consequences
- The proof is tested with a hostile file that tries more than 120 ways out. The test requires
  that the listener notices them without protection, and nothing with it: in the
  dashboard, inside OpenClaw and in a page like Telegram Web.
- If a browser changes or drops `Connection-Allowlist`, prototypes stop running there.
  They do not become unsafe.
- Everything has to be in the file. Fonts, images and scripts from elsewhere are missing.
  Storage and cookies are refused, and a script that does not expect that stops. Links to
  other pages do nothing. Forms are not sent, and `submit` is never called. Links to a
  place in the file work, because the page gives the prototype `about:srcdoc` as its base
  address; for that `base-uri` allows `about:` and nothing else.
- Exports, imports and the trash treat prototypes like images. Where a bundle has not
  room for everything, images go first.

### What remains
- **A hostile prototype can get in the way.** With a flood of messages it can
  bring the FlowBoard page to a standstill: 4 seconds of it kept the page busy for over 36.
  An endless loop leaves FlowBoard usable, but no other prototype starts until the page
  is loaded again. Both end with reloading or closing the tab, and no data is touched.
- **It can deceive.** It can look like FlowBoard and ask for a password. It cannot send
  it anywhere.
- **It can overwrite the clipboard** after a click into it. It cannot read it.
- **It can open an empty tab.** If somebody selects a link in it with the middle button, or with
  Cmd or Ctrl, the browser opens a tab, which no sandbox prevents. FlowBoard
  keeps ordinary prototypes from it; a hostile one can undo that. The browser refuses this
  tab the connection as well, and it shows an error. **Only if somebody reloads that tab
  themselves does the address get called**, and it can contain what was typed into the
  prototype. “Open link in new tab” in the context menu was not measured and has to be
  expected to behave no better.
- **Escape does not close it** once the prototype has the focus.
- **`Connection-Allowlist` is young**, and Edge calls its implementation a prototype. A
  bug in the browser itself is not covered by any of this.
- Not tested: an iPhone (only WebKit on macOS), the Telegram apps, Android, Firefox, other
  versions of Edge, and OpenClaw behind HTTPS, a proxy or a base path. Without
  the proof none of them runs a prototype.

## Alternatives considered
- **`srcdoc` or `blob:` directly in the page.** Rejected: they inherit the policy of the
  dashboard or the Control UI, which forbids their scripts. Loosening that policy
  would weaken FlowBoard itself.
- **The HTML as an answer of its own with a strict policy.** Rejected: inside OpenClaw the
  frame can then navigate anywhere, because the Control UI allows frames of any address,
  and the address would run the HTML for whoever opens it.
- **The page with a content policy, without the allowlist.** Rejected: WebRTC, preconnect
  and prerender get out.
- **A script in the prototype that takes these functions away.** Rejected: every known way
  around it was closed in Edge, but not in WebKit, and it would have to know every new
  function of every browser.
- **The HTML without scripts where there is no proof.** Rejected: it is safe once links and
  hints are removed, but most prototypes are empty without their scripts. The preview
  image shows more.
- **The sandboxed widget frame of OpenClaw.** Rejected: it is not offered to plugins, allows
  forms, and its documentation accepts WebRTC as a gap.
- **Another origin for prototypes, such as a second port.** Rejected: it protects
  storage, not the network, and needs configuration behind a tunnel or a Gateway.
