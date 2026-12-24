// Draws the PNG app icons without any image library. Run from the project folder: node scripts/make-icons.mjs
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const dark = hex('#2a1236'), bright = hex('#b32a6b'), rose = hex('#e79a7f'), gold = hex('#f2d9b8'), cream = hex('#fbf6f0');

// x and y are on a 64 x 64 grid
function colorAt(x, y) {
  if (x >= 26 && x < 38 && y < 28 && y >= 17 - ((x - 26) * 5) / 12) return rose;
  if (x >= 24 && x < 40 && y >= 28 && y < 36) return gold;
  if (x >= 21 && x < 43 && y >= 36 && y < 52) return cream;
  return dark.map((c, i) => c + ((bright[i] - c) * (x + y)) / 128);
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0, o = 0; y < size; y++) {
    raw[o++] = 0;
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      for (const dy of [0.17, 0.5, 0.83])
        for (const dx of [0.17, 0.5, 0.83])
          colorAt(((x + dx) * 64) / size, ((y + dy) * 64) / size).forEach((c, i) => (sum[i] += c));
      for (const c of sum) raw[o++] = Math.round(c / 9);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8;
  head[9] = 2;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
for (const [name, size] of [['icon-192', 192], ['icon-512', 512], ['apple-touch-icon', 180]])
  writeFileSync(`public/${name}.png`, png(size));
