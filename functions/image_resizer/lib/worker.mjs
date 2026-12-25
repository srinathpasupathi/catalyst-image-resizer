// Runs in its own process, one per picture. lib/convert.js starts and stops it.
import { readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { shrink, turn } from './shrink.mjs';

// The codecs are WebAssembly files, the same on macOS, Windows and Linux.
const CODECS = {
  jpg: { name: 'jpeg', decoder: 'codec/dec/mozjpeg_dec.wasm', encoder: 'codec/enc/mozjpeg_enc.wasm' },
  webp: { name: 'webp', decoder: 'codec/dec/webp_dec.wasm', encoder: 'codec/enc/webp_enc_simd.wasm' },
  png: { name: 'png', decoder: 'codec/pkg/squoosh_png_bg.wasm', encoder: 'codec/pkg/squoosh_png_bg.wasm' },
};
const require = createRequire(import.meta.url);

// The codecs were written for browsers and expect this class.
globalThis.ImageData = class ImageData {
  constructor(data, width, height) { Object.assign(this, { data, width, height }); }
};

// Left alone, the packages would try to fetch() their .wasm file, which fails in Node.js.
async function load(type, kind) {
  const { name, [`${kind}r`]: file } = CODECS[type];
  const codec = await import(`@jsquash/${name}/${kind}.js`);
  await codec.init(await WebAssembly.compile(await readFile(require.resolve(`@jsquash/${name}/${file}`))));
  return codec.default;
}

function putOnWhite({ data }) {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * a + 255 * (1 - a);
    data[i + 3] = 255;
  }
}

// If memory runs out, Linux should stop this process and not the function that has to answer.
await writeFile('/proc/self/oom_score_adj', '1000').catch(() => {});

const [job] = await once(process, 'message');
const { bytes, type, width, height, orientation, size, format, quality } = job;
const decode = await load(type, 'decode');
const encode = await load(format, 'encode');

let picture;
try {
  // The decoder could turn the photo as well, but it would do that with the large picture
  // and need twice the memory. turn() below does it with the small one.
  picture = await decode(bytes, { preserveOrientation: false });
} catch {
  // The decoder's own message says nothing useful to the caller.
}
// Another size than the one that was checked before is not trusted.
if (!picture || picture.width !== width || picture.height !== height) {
  process.send({ unreadable: true });
} else {
  const factor = size / Math.max(picture.width, picture.height);
  if (factor < 1) {
    picture = shrink(picture, Math.max(1, Math.round(picture.width * factor)), Math.max(1, Math.round(picture.height * factor)));
  }
  picture = turn(picture, orientation); // the way the camera was held
  if (format === 'jpg') putOnWhite(picture);
  process.send({ image: new Uint8Array(await encode(picture, { quality })), width: picture.width, height: picture.height });
}
