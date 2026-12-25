// Makes a picture smaller by averaging: every new pixel is the mean of the area
// it covers. It works row by row, so it needs almost no memory of its own.
// It only shrinks. The new size must not be larger than the old one.

// Averages have to be taken of light, not of the stored (sRGB) numbers. Otherwise fine
// patterns come out too dark.
const STEPS = 65535;
const toLight = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const fromLight = Uint8Array.from({ length: STEPS + 1 }, (_, i) => {
  const c = i / STEPS;
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
});

export function shrink({ data, width, height }, newWidth, newHeight) {
  const out = new Uint8ClampedArray(newWidth * newHeight * 4);
  const row = new Float64Array(newWidth * 4); // one source row, already narrower
  const sum = new Float64Array(newWidth * 4); // the rows collected for one new row
  const stepX = width / newWidth;
  const stepY = height / newHeight;
  let outY = 0;

  for (let y = 0; y < height; y++) {
    row.fill(0);
    let outX = 0;
    for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
      // Colours count by their opacity, so invisible pixels don't stain the edges.
      const a = data[i + 3] / 255;
      const r = toLight[data[i]] * a;
      const g = toLight[data[i + 1]] * a;
      const b = toLight[data[i + 2]] * a;
      const edge = (outX + 1) * stepX;
      const part = Math.min(1, edge - x); // how much of this pixel belongs to outX
      let o = outX * 4;
      row[o] += r * part; row[o + 1] += g * part; row[o + 2] += b * part; row[o + 3] += a * part;
      if (edge <= x + 1 && outX < newWidth - 1) {
        outX++;
        o += 4;
        const rest = 1 - part;
        row[o] += r * rest; row[o + 1] += g * rest; row[o + 2] += b * rest; row[o + 3] += a * rest;
      }
    }

    const edge = (outY + 1) * stepY;
    const part = Math.min(1, edge - y);
    for (let k = 0; k < sum.length; k++) sum[k] += row[k] * part;
    if ((edge <= y + 1 || y === height - 1) && outY < newHeight) {
      writeRow(out, outY * newWidth * 4, sum, stepX * stepY);
      for (let k = 0; k < sum.length; k++) sum[k] = row[k] * (1 - part);
      outY++;
    }
  }
  return { data: out, width: newWidth, height: newHeight };
}

function writeRow(out, start, sum, area) {
  for (let k = 0; k < sum.length; k += 4) {
    const a = sum[k + 3];
    if (a <= 0) continue;
    for (let c = 0; c < 3; c++) out[start + k + c] = fromLight[Math.min(STEPS, Math.round((sum[k + c] / a) * STEPS))];
    out[start + k + 3] = (a / area) * 255;
  }
}

// Where the pixel at (x, y) of the turned picture comes from. The numbers are those of EXIF.
const SOURCE = {
  2: (x, y, w) => [w - 1 - x, y],
  3: (x, y, w, h) => [w - 1 - x, h - 1 - y],
  4: (x, y, w, h) => [x, h - 1 - y],
  5: (x, y) => [y, x],
  6: (x, y, w, h) => [y, h - 1 - x],
  7: (x, y, w, h) => [w - 1 - y, h - 1 - x],
  8: (x, y, w) => [w - 1 - y, x],
};

export function turn(picture, orientation) {
  const from = SOURCE[orientation];
  if (!from) return picture;
  const { data, width, height } = picture;
  const [newWidth, newHeight] = orientation >= 5 ? [height, width] : [width, height];
  const source = new Uint32Array(data.buffer, data.byteOffset, width * height); // one number per pixel
  const out = new Uint32Array(width * height);
  for (let y = 0, i = 0; y < newHeight; y++) {
    for (let x = 0; x < newWidth; x++, i++) {
      const [fromX, fromY] = from(x, y, width, height);
      out[i] = source[fromY * width + fromX];
    }
  }
  return { data: new Uint8ClampedArray(out.buffer), width: newWidth, height: newHeight };
}
