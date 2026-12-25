// T-543-6: the images design topics refer to, as the file view shows them. The
// tree lists Markdown only; an image appears in it because a topic refers to it.
import { flattenFiles } from './fileRuntime.mjs';

const TOPIC_FILE = /^context\/D-\d+-.+\.md$/;
const NOT_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|[\\/#?])/i;
const IMAGE_NAME = /\.(?:png|jpe?g|webp)$/i;

export const isImageName = file => IMAGE_NAME.test(file || '');

export const hasTopics = entries => flattenFiles(entries).some(entry => TOPIC_FILE.test(entry.path));

/** File path in the project → the image and a topic that refers to it. */
export function imagesOfTopics(topics = []) {
  const images = new Map();
  for (const topic of topics) {
    for (const image of topic.images || []) {
      const file = `context/${image.path}`;
      // Of several topics, one that says the image was replaced.
      if (!images.has(file) || (image.replaced && !images.get(file).replaced)) {
        images.set(file, { topic: topic.id, path: image.path, size: image.size, replaced: image.replaced });
      }
    }
  }
  return images;
}

/** What tells two states of an image apart, for the tree and the preview. */
export const imageVersion = image => `image:${image.size}:${!!image.replaced}`;

const imageEntry = (file, image) => ({
  name: file.split('/').pop(), path: file, type: 'file', size: image.size,
  category: 'optional', version: imageVersion(image), image,
});

function insert(entries, parts, entry, depth = 1) {
  if (depth === parts.length) {
    entries.push(entry);
    return;
  }
  const folder = parts.slice(0, depth).join('/');
  let node = entries.find(child => child.type === 'directory' && child.path === folder);
  if (!node) {
    node = { name: parts[depth - 1], path: folder, type: 'directory', children: [] };
    entries.push(node);
  }
  insert(node.children, parts, entry, depth + 1);
}

/** The file tree with the images of the topics; the given one stays as it is. */
export function withTopicImages(entries = [], images = null) {
  if (!images?.size) return entries;
  const missing = new Map(images);
  const copy = list => list.map(entry => {
    if (entry.type === 'directory') return { ...entry, children: copy(entry.children || []) };
    const image = missing.get(entry.path);
    if (!image) return entry;
    missing.delete(entry.path);
    return imageEntry(entry.path, image);
  });
  const tree = copy(entries);
  for (const file of [...missing.keys()].sort()) insert(tree, file.split('/'), imageEntry(file, missing.get(file)));
  return tree;
}

/** The tree's footer counts, with the images added that it did not count. */
export function withImageTotals(fileTree, tree) {
  const known = new Set(flattenFiles(fileTree.tree || []).map(entry => entry.path));
  const added = flattenFiles(tree).filter(entry => !known.has(entry.path));
  return {
    fileCount: fileTree.fileCount + added.length,
    totalSize: added.reduce((sum, entry) => sum + (entry.size || 0), fileTree.totalSize),
  };
}

/** The image a link written in the file `fromFile` leads to, or null. */
export function linkedImage(fromFile, href, images) {
  if (!href || !images?.size || NOT_RELATIVE.test(href)) return null;
  let target = href.split('#')[0];
  try { target = decodeURIComponent(target); } catch { /* as written */ }
  const parts = fromFile.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  const file = parts.join('/');
  return images.has(file) ? file : null;
}
