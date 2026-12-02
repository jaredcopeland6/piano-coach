// Draws the app icons (PNG + SVG) without any image library.
// Run: node scripts/make-icons.mjs

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [15, 17, 21];
const WHITE = [244, 241, 234];
const BLACK = [22, 24, 29];
const R = [255, 138, 92];
const L = [76, 184, 232];

function draw(size) {
  const px = new Uint8Array(size * size * 3);
  const set = (x, y, c) => {
    const i = (y * size + x) * 3;
    px[i] = c[0];
    px[i + 1] = c[1];
    px[i + 2] = c[2];
  };
  const rect = (x0, y0, x1, y1, c) => {
    for (let y = Math.max(0, Math.round(y0)); y < Math.min(size, Math.round(y1)); y++)
      for (let x = Math.max(0, Math.round(x0)); x < Math.min(size, Math.round(x1)); x++) set(x, y, c);
  };
  rect(0, 0, size, size, BG);
  const s = size / 100;
  // keyboard: 5 white keys across the lower part
  const kTop = 62 * s;
  const kBot = 86 * s;
  const left = 14 * s;
  const kw = 14.4 * s;
  for (let i = 0; i < 5; i++) rect(left + i * kw + s * 0.6, kTop, left + (i + 1) * kw - s * 0.6, kBot, WHITE);
  for (const i of [1, 2, 4]) rect(left + i * kw - kw * 0.3, kTop, left + i * kw + kw * 0.3, kTop + 14 * s, BLACK);
  // falling notes
  rect(left + 0.2 * kw, 22 * s, left + 0.8 * kw, 52 * s, L);
  rect(left + 2.2 * kw, 14 * s, left + 2.8 * kw, 36 * s, R);
  rect(left + 3.2 * kw, 40 * s, left + 3.8 * kw, 58 * s, R);
  return px;
}

function png(size, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, y * size * 3, size * 3).copy(raw, y * (size * 3 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = (name) => new URL(`../public/${name}`, import.meta.url);
for (const [size, name] of [
  [180, 'apple-touch-icon.png'],
  [192, 'icon-192.png'],
  [512, 'icon-512.png'],
]) {
  writeFileSync(out(name), png(size, draw(size)));
}

writeFileSync(
  out('icon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="22" fill="#0f1115"/>
  ${[0, 1, 2, 3, 4].map((i) => `<rect x="${14.6 + i * 14.4}" y="62" width="13.2" height="24" fill="#f4f1ea"/>`).join('')}
  ${[1, 2, 4].map((i) => `<rect x="${14 + i * 14.4 - 4.3}" y="62" width="8.6" height="14" fill="#16181d"/>`).join('')}
  <rect x="16.9" y="22" width="8.6" height="30" rx="2" fill="#4cb8e8"/>
  <rect x="45.7" y="14" width="8.6" height="22" rx="2" fill="#ff8a5c"/>
  <rect x="60.1" y="40" width="8.6" height="18" rx="2" fill="#ff8a5c"/>
</svg>
`,
);
console.log('icons written');
