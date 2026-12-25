'use strict';

// Decides from the bytes alone what a file is and how large the picture will be,
// before anything is decoded. A file of a few KB can describe a picture that
// needs gigabytes of memory, so this has to come first.

const { ApiError } = require('./errors');
const { MAX_PIXELS, MAX_SIDE, MAX_JPEG_SCANS } = require('./settings');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

const broken = (why) => new ApiError(422, 'broken_image', `The image cannot be read: ${why}.`);
const animated = () => new ApiError(422, 'animated', 'Animated images are not supported.');

/** Returns { type, width, height, orientation, bytes }. `bytes` is what the decoder may see. */
function inspect(file) {
  let found;
  if (file.length >= 3 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff) found = readJpeg(file);
  else if (file.subarray(0, 8).equals(PNG_SIGNATURE)) found = readPng(file);
  else if (file.toString('latin1', 0, 4) === 'RIFF' && file.toString('latin1', 8, 12) === 'WEBP') found = readWebp(file);
  else throw new ApiError(415, 'unsupported_type', 'Send a JPEG, PNG or WebP image. The content decides, not the name.');

  const { width, height, weight = 1, orientation = 1 } = found;
  if (!width || !height) throw broken('it has no size');
  if (width > MAX_SIDE || height > MAX_SIDE || width * height * weight > MAX_PIXELS) {
    throw new ApiError(422, 'too_many_pixels', `The image has ${width} x ${height} pixels, which is more than this service decodes.`);
  }
  return { type: found.type, width, height, orientation, bytes: found.bytes || file };
}

function readJpeg(file) {
  let size = null;
  let scans = 0;
  let orientation = null;
  let progressive = false;
  let at = 2;
  while (at < file.length) {
    if (file[at] !== 0xff) throw broken('unexpected data between JPEG segments');
    while (file[at] === 0xff) at++; // a marker may be preceded by fill bytes
    const marker = file[at++];
    if (marker === 0xd9) { // end of image
      if (!size || !scans) throw broken('it has no picture data');
      // With several scans the decoder has to keep the whole picture in a second form.
      return { type: 'jpg', ...size, orientation: orientation ?? 1, weight: progressive || scans > 1 ? 1.3 : 1 };
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // markers without content
    if (at + 2 > file.length) break;
    const length = file.readUInt16BE(at);
    if (length < 2 || at + length > file.length) break;

    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (marker > 0xc2) throw broken('this kind of JPEG is not supported');
      if (size) throw broken('it states its size twice');
      if (length < 8) break;
      progressive = marker === 0xc2;
      size = { height: file.readUInt16BE(at + 3), width: file.readUInt16BE(at + 5) };
    }
    if (marker === 0xe1) orientation ??= readOrientation(file.subarray(at + 2, at + length));
    at += length;
    if (marker === 0xda) {
      // Every scan passes over the whole picture again, so many of them cost a lot of time.
      if (++scans > MAX_JPEG_SCANS) throw broken('it has too many scans');
      // Compressed data follows. In it, FF is always followed by 00 or a restart marker.
      while (at + 1 < file.length && !(file[at] === 0xff && file[at + 1] !== 0 && !(file[at + 1] >= 0xd0 && file[at + 1] <= 0xd7))) at++;
    }
  }
  throw broken('it is cut off');
}

/** How the camera was held, 1 to 8, from an EXIF segment. null if it does not say. */
function readOrientation(segment) {
  if (segment.toString('latin1', 0, 6) !== 'Exif\0\0') return null;
  const tiff = segment.subarray(6);
  const order = tiff.toString('latin1', 0, 2);
  if (tiff.length < 8 || (order !== 'II' && order !== 'MM')) return null;
  const two = (at) => (order === 'II' ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const start = order === 'II' ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (start + 2 > tiff.length) return null;
  for (let i = 0, at = start + 2; i < two(start) && at + 12 <= tiff.length; i++, at += 12) {
    if (two(at) !== 0x0112) continue;
    const value = two(at + 8);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

function readPng(file) {
  const parts = [PNG_SIGNATURE];
  let header = null;
  let hasData = false;
  let at = 8;
  while (at + 12 <= file.length) {
    const length = file.readUInt32BE(at);
    const name = file.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    if (end > file.length) break;
    if (!header) {
      if (name !== 'IHDR' || length !== 13) throw broken('the PNG header is missing');
      // 16 bits per colour need twice the memory.
      header = { width: file.readUInt32BE(at + 8), height: file.readUInt32BE(at + 12), weight: file[at + 16] === 16 ? 2 : 1 };
    } else if (name === 'IHDR') throw broken('it states its size twice');
    if (name === 'acTL') throw animated();
    if (name === 'IDAT') hasData = true;
    // Texts and colour profiles can hold compressed data of any size. The decoder never sees them.
    if (PNG_KEEP.has(name)) parts.push(file.subarray(at, end));
    if (name === 'IEND') {
      if (!hasData) throw broken('it has no picture data');
      return { type: 'png', ...header, bytes: Buffer.concat(parts) };
    }
    at = end;
  }
  throw broken('it is cut off');
}

function readWebp(file) {
  const total = file.readUInt32LE(4) + 8;
  if (total > file.length) throw broken('it is cut off');
  let canvas = null;
  let at = 12;
  while (at + 8 <= total) {
    const name = file.toString('latin1', at, at + 4);
    const length = file.readUInt32LE(at + 4);
    const start = at + 8;
    if (start + length > total) throw broken('it is cut off');
    let frame = null;
    if (name === 'ANIM' || name === 'ANMF') throw animated();
    if (name === 'VP8X' && length >= 10) {
      if (file[start] & 0x02) throw animated();
      canvas = { width: file.readUIntLE(start + 4, 3) + 1, height: file.readUIntLE(start + 7, 3) + 1 };
    } else if (name === 'VP8 ' && length >= 10) {
      if (file.readUIntBE(start + 3, 3) !== 0x9d012a) throw broken('the WebP header is wrong');
      frame = { width: file.readUInt16LE(start + 6) & 0x3fff, height: file.readUInt16LE(start + 8) & 0x3fff };
    } else if (name === 'VP8L' && length >= 5) {
      if (file[start] !== 0x2f) throw broken('the WebP header is wrong');
      const bits = file.readUInt32LE(start + 1);
      frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, weight: 1.3 }; // lossless needs more memory
    }
    if (frame) {
      if (canvas && (canvas.width !== frame.width || canvas.height !== frame.height)) throw broken('it states two different sizes');
      return { type: 'webp', ...frame };
    }
    at = start + length + (length % 2);
  }
  throw broken('it has no picture data');
}

module.exports = { inspect };
