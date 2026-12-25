'use strict';
// Makes the test images. No image files in the repo, and no second image library.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const MODULES = path.join(__dirname, '../functions/image_resizer/node_modules/@jsquash');
globalThis.ImageData ??= class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };

const FILES = {
  jpg: ['jpeg', 'codec/enc/mozjpeg_enc.wasm', 'codec/dec/mozjpeg_dec.wasm'],
  webp: ['webp', 'codec/enc/webp_enc_simd.wasm', 'codec/dec/webp_dec.wasm'],
  png: ['png', 'codec/pkg/squoosh_png_bg.wasm', 'codec/pkg/squoosh_png_bg.wasm'],
};
async function load(type, kind) {
  const [name, enc, dec] = FILES[type];
  const module = await import(pathToFileURL(path.join(MODULES, name, `${kind}.js`)));
  await module.init(await WebAssembly.compile(fs.readFileSync(path.join(MODULES, name, kind === 'encode' ? enc : dec))));
  return module.default;
}

/** paint(x, y) returns [r, g, b, a]. */
function draw(width, height, paint) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4);
  return new ImageData(data, width, height);
}
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const leftRedRightBlue = (width) => (x) => (x < width / 2 ? RED : BLUE);

async function make(type, width = 400, height = 200, paint = leftRedRightBlue(width)) {
  return Buffer.from(await (await load(type, 'encode'))(draw(width, height, paint), { quality: 90 }));
}
async function open(type, file, options) {
  return (await load(type, 'decode'))(file, options);
}
function pixel({ data, width }, x, y) {
  return [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
}
function near(actual, expected, tolerance = 12) {
  return actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance);
}

function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A PNG built by hand: any stated size, any data, extra chunks. */
function rawPng({ width, height, depth = 8, colour = 2, pixels, extra = [] }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, colour, 0, 0, 0], 8);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), ...extra, chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** Adds an EXIF segment that says how the camera was held. */
function withOrientation(jpeg, value, littleEndian = false) {
  const tiff = Buffer.from(littleEndian
    ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, value, 0, 0, 0, 0, 0, 0, 0]
    : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, body.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

module.exports = { make, open, pixel, near, draw, rawPng, chunk, withOrientation, RED, BLUE };
