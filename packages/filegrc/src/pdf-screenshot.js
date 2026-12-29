import { inflateSync } from "node:zlib";

// Decode the non-interlaced, eight-bit RGB and RGBA PNGs produced by browsers.
export function decodeScreenshot(bytes) {
  if (bytes.length < 33 || bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an
    || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Use a PNG screenshot.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = bytes[25] === 6 ? 4 : 3;
  if (!width || !height || width * height > 12_000_000 || bytes[24] !== 8
    || ![2, 6].includes(bytes[25]) || bytes[26] || bytes[27] || bytes[28]) {
    throw new Error("Use a non-interlaced RGB or RGBA PNG of at most 12 megapixels.");
  }
  const chunks = [];
  let end = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const kind = bytes.toString("ascii", offset + 4, offset + 8);
    if (offset + 12 + size > bytes.length) break;
    if (kind === "IDAT") chunks.push(bytes.subarray(offset + 8, offset + 8 + size));
    if (kind === "IEND") { end = true; break; }
    offset += 12 + size;
  }
  const stride = width * channels;
  const length = height * (stride + 1);
  if (!end || !chunks.length) throw new Error("The PNG screenshot is incomplete.");
  const pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: length });
  if (pixels.length !== length) throw new Error("The PNG screenshot has an invalid image size.");
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = pixels[start];
    if (filter > 4) throw new Error("The PNG screenshot uses an invalid row filter.");
    for (let x = 0; x < stride; x++) {
      const position = start + 1 + x;
      const left = x >= channels ? pixels[position - channels] : 0;
      const above = y ? pixels[position - stride - 1] : 0;
      const corner = y && x >= channels ? pixels[position - stride - 1 - channels] : 0;
      switch (filter) {
        case 1: pixels[position] += left; break;
        case 2: pixels[position] += above; break;
        case 3: pixels[position] += (left + above) >> 1; break;
        case 4: pixels[position] += paeth(left, above, corner); break;
      }
    }
    for (let x = 0; x < width; x++) {
      const position = start + 1 + x * channels;
      const alpha = channels === 4 ? pixels[position + 3] / 255 : 1;
      for (let color = 0; color < 3; color++) {
        rgb[(y * width + x) * 3 + color] = Math.round(pixels[position + color] * alpha + 255 * (1 - alpha));
      }
    }
  }
  return { width, height, rgb };
}

function paeth(left, above, corner) {
  const estimate = left + above - corner;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - above);
  const c = Math.abs(estimate - corner);
  if (a <= b && a <= c) return left;
  return b <= c ? above : corner;
}
