// T-543-24 (ADR-0052): FlowBoard's side of an HTML prototype. The page it runs in,
// dashboard/prototype-frame.mjs, says what it waits for, and gets the HTML once.
import { NO_PROOF, PROTOTYPE_FRAME_PATH } from '../../prototype-frame.mjs';

const TYPE = 'flowboard:prototype';

let frameAddress = PROTOTYPE_FRAME_PATH;

/** Another address of that page, where FlowBoard runs inside OpenClaw. */
export function setPrototypeFrame(address) {
  frameAddress = address;
}
export const prototypeFrame = () => frameAddress;

/**
 * What a message says, if it is one of that page: `{ state: 'ready', isolated, reason? }` or
 * `{ state: 'shown' }`, else null. A prototype can send messages too, so it counts who
 * sent it: the window of the frame itself, which has no origin. Its prototype lies one
 * frame deeper.
 */
export function readMessage({ source, origin, data }, frame) {
  if (!frame?.contentWindow || source !== frame.contentWindow || origin !== 'null') return null;
  if (data === null || typeof data !== 'object' || data.type !== TYPE) return null;
  if (data.state === 'ready' && typeof data.isolated === 'boolean') {
    return { state: 'ready', isolated: data.isolated, ...(!data.isolated && NO_PROOF.includes(data.reason) ? { reason: data.reason } : {}) };
  }
  return data.state === 'shown' ? { state: 'shown' } : null;
}

export const messageWith = html => ({ type: TYPE, html });

export const decodeHtml = base64 => new TextDecoder().decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0)));

/**
 * What the references of an element show: `{ images, prototypes }`. The first image of
 * an element stands for its prototypes, as `preview`. It is shown with them and not a
 * second time.
 */
export function picturesOf(references, { images, prototypes = [] }) {
  const isImage = ({ kind, path }) => kind === 'image' || (kind === 'file' && images.some(image => image.path === path));
  const shown = references.filter(isImage);
  const found = references.filter(({ kind }) => kind === 'file')
    .map(reference => ({ ...reference, ...prototypes.find(({ path }) => path === reference.path) }))
    .filter(reference => reference.problem !== undefined);
  const preview = (found.length && shown[0]) || null;
  return { images: preview ? shown.slice(1) : shown, prototypes: found.map(prototype => ({ ...prototype, preview })), isImage };
}

export const PHONE_WIDTH = 390;
export const PHONE_HEIGHT = 844;
export const DESKTOP_WIDTH = 1280;

/**
 * The size a prototype gets in a space of `width` × `height`, and by how much it is made
 * smaller to fit: a page for a wide window needs one, also where there is none.
 */
export function fit(view, { width, height }) {
  const inner = view === 'phone' ? PHONE_WIDTH : Math.max(DESKTOP_WIDTH, width);
  const scale = Math.min(1, width / inner);
  const tall = height / scale;
  return { width: inner, height: Math.floor(view === 'phone' ? Math.min(PHONE_HEIGHT, tall) : tall), scale };
}
