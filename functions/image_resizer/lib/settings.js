'use strict';

// Every size and format that can be asked for. The list is short on purpose:
// it is also the most copies of one image that can ever be made and stored.
const SIZES = [160, 480, 960, 1600]; // the longest side in pixels
const FORMATS = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };
const QUALITY = 80; // for webp and jpg

// Part of the name of every stored copy. Raise it when you change QUALITY or
// the resizing code, so that old copies are not used again.
const RECIPE = 'v1';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 16_000_000; // about 64 MB once decoded
const MAX_SIDE = 16_000;
const MAX_JPEG_SCANS = 50;

const RESIZE_MS = 15_000; // one image may not take longer
const REQUEST_MS = 25_000; // answer before the 30 seconds of an Advanced I/O function are over

module.exports = {
  SIZES, FORMATS, QUALITY, RECIPE, MAX_FILE_BYTES, MAX_PIXELS, MAX_SIDE, MAX_JPEG_SCANS, RESIZE_MS, REQUEST_MS,
};
