// Regenerates the app icons from the mark in src/components/logo.tsx.
// Run from web/: node scripts/logo-assets.mjs
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const src = readFileSync(new URL("../src/components/logo.tsx", import.meta.url), "utf8");
const PATH = src.match(/MARK_PATH =\s*"([^"]+)"/)[1];
const INK = "#0d1321";

// A tile with the mark centred. `scale` is the mark's share of the tile.
// At 16px the line is drawn heavier so it survives the pixel grid.
function tile({ size = 32, radius = 7, scale = 0.62, bleed = false, stroke = 3 }) {
  const s = (size * scale) / 32;
  const o = (size - size * scale) / 2;
  const mark = `<path d="${PATH}" fill="none" stroke="#fff" stroke-width="${stroke}" stroke-linejoin="round"/>`;
  const bg = bleed ? `<rect width="${size}" height="${size}" fill="${INK}"/>` : `<rect width="${size}" height="${size}" rx="${radius}" fill="${INK}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${bg}<g transform="translate(${o} ${o}) scale(${s})">${mark}</g></svg>`;
}

const png = (svg, px) => sharp(Buffer.from(svg), { density: 72 * (px / 32) * 4 }).resize(px, px).png().toBuffer();

// icon.svg: the browser tab icon for modern browsers.
writeFileSync(new URL("../src/app/icon.svg", import.meta.url), tile({}) + "\n");

// apple-icon.png: full bleed, iOS applies its own mask.
writeFileSync(new URL("../src/app/apple-icon.png", import.meta.url), await png(tile({ size: 180, scale: 0.58, bleed: true }), 180));

// favicon.ico with PNG entries: 16, 32 and 48.
const entries = [
  [16, await png(tile({ size: 16, radius: 3.5, scale: 0.8, stroke: 3.6 }), 16)],
  [32, await png(tile({ size: 32, radius: 7, scale: 0.66 }), 32)],
  [48, await png(tile({ size: 48, radius: 10.5, scale: 0.64 }), 48)],
];
const header = Buffer.alloc(6 + 16 * entries.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(entries.length, 4);
let offset = header.length;
entries.forEach(([px, buf], i) => {
  const at = 6 + 16 * i;
  header.writeUInt8(px, at);
  header.writeUInt8(px, at + 1);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(buf.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += buf.length;
});
writeFileSync(new URL("../src/app/favicon.ico", import.meta.url), Buffer.concat([header, ...entries.map(([, b]) => b)]));
console.log("wrote icon.svg, apple-icon.png, favicon.ico");
