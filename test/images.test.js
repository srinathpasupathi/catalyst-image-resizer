'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { inspect } = require('../functions/image_resizer/lib/inspect');
const { convert, inTurn } = require('../functions/image_resizer/lib/convert');
const { make, open, pixel, near, draw, rawPng, chunk, withOrientation, RED, BLUE } = require('./pictures');

const shrinkModule = import('../functions/image_resizer/lib/shrink.mjs');
const noRows = Buffer.alloc(10);

test('the type comes from the content', async () => {
  for (const type of ['jpg', 'png', 'webp']) {
    const { width, height, ...found } = inspect(await make(type, 90, 50));
    assert.deepEqual([found.type, width, height], [type, 90, 50]);
  }
  const others = ['', 'hello', 'GIF89a..........', '%PDF-1.7', '<svg xmlns="http://www.w3.org/2000/svg"/>', '\0\0\0\x18ftypheic', 'RIFF\0\0\0\0WAVE'];
  for (const text of others) assert.throws(() => inspect(Buffer.from(text, 'latin1')), { status: 415 }, text);
});

test('a small file that describes a huge picture is refused before decoding', async (t) => {
  const bombs = {
    png: rawPng({ width: 15000, height: 15000, pixels: noRows }),
    'png with 16 bits': rawPng({ width: 3000, height: 3000, depth: 16, pixels: noRows }),
    'very long png': rawPng({ width: 1, height: 2 ** 31 - 1, pixels: noRows }),
  };
  const jpeg = await make('jpg');
  const sof = jpeg.findIndex((byte, i) => byte === 0xff && jpeg[i + 1] >= 0xc0 && jpeg[i + 1] <= 0xc2);
  jpeg.writeUInt16BE(60000, sof + 5);
  bombs.jpg = jpeg;
  const webp = await make('webp');
  const frame = webp.indexOf(Buffer.from([0x9d, 0x01, 0x2a]));
  webp.writeUInt16LE(16383, frame + 3);
  webp.writeUInt16LE(16383, frame + 5);
  bombs.webp = webp;
  for (const [name, file] of Object.entries(bombs)) {
    await t.test(name, () => assert.throws(() => inspect(file), { status: 422, code: 'too_many_pixels' }));
  }
  assert.equal(inspect(rawPng({ width: 4000, height: 4000, pixels: noRows })).width, 4000); // exactly at the limit
});

test('a progressive JPEG may have fewer pixels, because it needs more memory', async () => {
  const file = await make('jpg'); // the encoder makes progressive files
  const at = file.indexOf(Buffer.from([0xff, 0xc2]));
  assert.ok(at > 0);
  const state = (width, height) => { file.writeUInt16BE(height, at + 5); file.writeUInt16BE(width, at + 7); };
  state(4032, 3024); // 12 megapixels, the size of many phone photos
  assert.equal(inspect(file).width, 4032);
  state(4608, 3456);
  assert.throws(() => inspect(file), { code: 'too_many_pixels' });
});

test('a lossless WebP may have fewer pixels as well', () => {
  const file = (width, height) => {
    const out = Buffer.alloc(26);
    out.write('RIFF', 0, 'latin1'); out.writeUInt32LE(18, 4); out.write('WEBPVP8L', 8, 'latin1'); out.writeUInt32LE(5, 16);
    out[20] = 0x2f;
    out.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
    return out;
  };
  assert.equal(inspect(file(4000, 3000)).width, 4000);
  assert.throws(() => inspect(file(4000, 4000)), { code: 'too_many_pixels' });
});

test('a JPEG with two sizes or very many scans is refused', async () => {
  const jpeg = await make('jpg');
  const sof = jpeg.findIndex((byte, i) => byte === 0xff && jpeg[i + 1] >= 0xc0 && jpeg[i + 1] <= 0xc2);
  const segment = jpeg.subarray(sof, sof + 2 + jpeg.readUInt16BE(sof + 2));
  assert.throws(() => inspect(Buffer.concat([jpeg.subarray(0, sof), segment, jpeg.subarray(sof)])), { message: /size twice/ });
  const scan = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x55]);
  const many = Buffer.concat([jpeg.subarray(0, -2), ...Array(60).fill(scan), jpeg.subarray(-2)]);
  assert.throws(() => inspect(many), { message: /too many scans/ });
});

test('cut off files are refused', async () => {
  for (const type of ['jpg', 'png', 'webp']) {
    const file = await make(type);
    for (const length of [12, 30, Math.floor(file.length / 2), file.length - 2]) {
      assert.throws(() => inspect(file.subarray(0, length)), { status: 422 }, `${type} ${length}`);
    }
  }
});

test('the decoder never sees texts and profiles in a PNG', () => {
  const extra = [chunk('iCCP', Buffer.from('x')), chunk('zTXt', Buffer.from('secret')), chunk('tRNS', Buffer.alloc(6))];
  const { bytes } = inspect(rawPng({ width: 1, height: 1, pixels: Buffer.alloc(4), extra }));
  assert.equal(bytes.includes('iCCP') || bytes.includes('zTXt'), false);
  assert.equal(bytes.includes('tRNS'), true);
});

test('animated images are refused', async () => {
  assert.throws(() => inspect(rawPng({ width: 1, height: 1, pixels: Buffer.alloc(4), extra: [chunk('acTL', Buffer.alloc(8))] })), { code: 'animated' });
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0); webp.writeUInt32LE(22, 4); webp.write('WEBPVP8X', 8); webp.writeUInt32LE(10, 16); webp[20] = 0x02;
  assert.throws(() => inspect(webp), { code: 'animated' });
});

test('a WebP whose canvas and picture differ is refused', async () => {
  const plain = await make('webp', 90, 50);
  const canvas = Buffer.alloc(18);
  canvas.write('VP8X'); canvas.writeUInt32LE(10, 4); canvas.writeUIntLE(9, 12, 3); canvas.writeUIntLE(9, 15, 3); // 10 x 10
  const file = Buffer.concat([plain.subarray(0, 12), canvas, plain.subarray(12)]);
  file.writeUInt32LE(file.length - 8, 4);
  assert.throws(() => inspect(file), { message: /two different sizes/ });
});

test('photos are turned the way the camera was held', async () => {
  const file = withOrientation(await make('jpg', 400, 200), 6); // 6: turn right by 90 degrees
  const { image } = await convert(file, { size: 160, format: 'png' });
  const picture = await open('png', image);
  assert.deepEqual([picture.width, picture.height], [80, 160]);
  assert.ok(near(pixel(picture, 40, 10), RED));
  assert.ok(near(pixel(picture, 40, 150), BLUE));
});

test('all 8 ways to hold a camera give the same picture as the turning in the decoder', async () => {
  const corners = (x, y) => (y < 100 ? (x < 200 ? RED : BLUE) : (x < 200 ? [0, 160, 0, 255] : [255, 255, 0, 255]));
  const plain = await make('jpg', 400, 200, corners);
  for (let value = 1; value <= 8; value++) {
    for (const little of [false, true]) {
      const file = withOrientation(plain, value, little);
      const theirs = await open('jpg', file, { preserveOrientation: true });
      const ours = await open('png', (await convert(file, { size: 400, format: 'png' })).image);
      assert.deepEqual([ours.width, ours.height], [theirs.width, theirs.height], `orientation ${value}`);
      for (const [x, y] of [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]) {
        const at = [Math.floor(x * ours.width), Math.floor(y * ours.height)];
        assert.ok(near(pixel(ours, ...at), pixel(theirs, ...at)), `orientation ${value} at ${at}`);
      }
    }
  }
});

test('a damaged EXIF segment turns nothing and breaks nothing', async () => {
  const good = withOrientation(await make('jpg', 400, 200), 6);
  for (const [at, bytes] of [[12, [0xff, 0xff]], [16, [0xff, 0xff, 0xff, 0xff]], [20, [0xff, 0xff]], [31, [9]]]) {
    const file = Buffer.from(good);
    file.set(bytes, at);
    const { width, height } = await convert(file, { size: 160, format: 'png' });
    assert.ok(width + height === 240, `changed at ${at}`);
  }
});

test('metadata such as the GPS position does not reach a copy', async () => {
  const jpeg = await make('jpg');
  const text = Buffer.from('GPS-HERE');
  const file = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, text.length + 2]), text, jpeg.subarray(2)]);
  for (const format of ['jpg', 'png', 'webp']) {
    assert.equal((await convert(file, { size: 160, format })).image.includes('GPS-HERE'), false);
  }
});

test('transparency stays in PNG and WebP and becomes white in JPEG', async () => {
  const file = await make('png', 400, 400, (x) => (x < 200 ? [0, 0, 0, 0] : RED));
  for (const [format, expected] of [['png', 0], ['webp', 0], ['jpg', 255]]) {
    const picture = await open(format, (await convert(file, { size: 160, format })).image);
    assert.ok(near(pixel(picture, 20, 80).slice(3), [expected]), format);
    if (format === 'jpg') assert.ok(near(pixel(picture, 20, 80), [255, 255, 255, 255]));
  }
});

test('shrinking averages light and ignores invisible colours', async () => {
  const { shrink } = await shrinkModule;
  const stripes = shrink(draw(4, 4, (x) => (x % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255])), 2, 2);
  assert.deepEqual(pixel(stripes, 0, 0), [188, 188, 188, 255]); // half the light, not the number 128
  const edge = shrink(draw(2, 1, (x) => (x ? [0, 255, 0, 0] : RED)), 1, 1);
  assert.deepEqual(pixel(edge, 0, 0), [255, 0, 0, 128]);
  // Sizes that do not divide evenly: every new pixel is written, and one colour stays one colour.
  for (const [w, h, nw, nh] of [[7, 5, 3, 2], [1000, 3, 999, 2], [161, 97, 160, 96], [13, 1, 5, 1]]) {
    const even = shrink(draw(w, h, () => [10, 100, 200, 255]), nw, nh);
    for (let i = 0; i < even.data.length; i += 4) assert.deepEqual([...even.data.subarray(i, i + 4)], [10, 100, 200, 255]);
  }
});

test('a picture that takes too long is stopped, and the next one still works', async () => {
  const file = await make('png', 2000, 1500);
  await assert.rejects(convert(file, { size: 1600, format: 'webp', limitMs: 1 }), { status: 422, code: 'too_slow' });
  assert.ok((await convert(file, { size: 160, format: 'webp' })).image.length > 0);
});

test('a broken picture does not harm the next one', async () => {
  const good = await make('jpg');
  const bad = Buffer.from(await make('webp'));
  bad.fill(0xff, 40, bad.length);
  const results = await Promise.allSettled([bad, good, bad, good].map((file) => convert(file, { size: 160, format: 'jpg' })));
  assert.deepEqual([results[1].status, results[3].status], ['fulfilled', 'fulfilled']);
});

test('a request that waited too long is not worked on', async () => {
  await assert.rejects(convert(await make('png'), { size: 160, format: 'webp', deadline: Date.now() - 1 }), { status: 503, code: 'busy' });
});

test('when the resizing runs out of memory, the caller gets an answer and the next picture works', async (t) => {
  const file = await make('jpg');
  const { fork } = childProcess;
  const mock = t.mock.method(childProcess, 'fork', (...args) => {
    const child = fork(...args);
    setImmediate(() => child.kill('SIGKILL')); // what Linux does then
    return child;
  });
  await assert.rejects(convert(file, { size: 160, format: 'webp' }), { status: 503, code: 'busy' });
  mock.mock.restore();
  assert.ok((await convert(file, { size: 160, format: 'webp' })).image.length > 0);
});

test('work that holds large files runs one at a time, also after an error', async () => {
  let running = 0;
  const work = (fail) => async () => {
    assert.equal(++running, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    if (fail) throw new Error('made up');
    return 'done';
  };
  const later = Date.now() + 5000;
  const results = await Promise.allSettled([work(false), work(true), work(false)].map((one) => inTurn(one, later)));
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
});

test('work that never ends stops the others only until its deadline', async () => {
  inTurn(() => new Promise(() => {}), Date.now() + 50);
  assert.equal(await inTurn(async () => 'done', Date.now() + 5000), 'done');
});

test('a request whose turn comes too late is not worked on', async () => {
  const work = () => assert.fail('must not run');
  await assert.rejects(inTurn(work, Date.now() - 1), { status: 503, code: 'busy' });
});
