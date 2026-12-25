'use strict';

/**
 * T-543-6: images made for tests, none of them copied from anywhere.
 */

const zlib = require('node:zlib');

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
  return out;
}

/**
 * A real PNG of one colour. With `size` it is exactly that many bytes, filled up
 * by a chunk that viewers ignore.
 */
function png({ width = 40, height = 30, color = [200, 40, 40], size = 0 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);   // 8 bit RGB
  const line = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => color).flat())]);
  const parts = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => line)))),
  ];
  const end = chunk('IEND', Buffer.alloc(0));
  if (size) {
    const filler = size - parts.reduce((sum, part) => sum + part.length, end.length) - 12;
    if (filler < 0) throw new Error(`a PNG of ${size} bytes is too small for this image`);
    parts.push(chunk('npAd', Buffer.alloc(filler, 7)));
  }
  return Buffer.concat([...parts, end]);
}

// Built in their parts, so that type and end are found; nothing decodes these.
const segment = (marker, data) => Buffer.concat([Buffer.from([0xff, marker, 0, data.length + 2]), Buffer.from(data)]);
/** `fill` makes another image. */
const jpeg = ({ fill = 0x11 } = {}) => Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  segment(0xe1, [0x45, 0x78, 0xff, 0xd8, 1, 2, 0xff, 0xd9]),    // a preview, with an end of its own
  segment(0xda, [1, 1, 0, 0, 63, 0]),
  Buffer.from([fill, 0x22, 0xff, 0x00, 0x33, 0xff, 0xd0, fill, 0x44, 0xff, 0xd9]),
]);
const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(12)]);

module.exports = { jpeg, png, webp };
