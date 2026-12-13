// Generates the static link-preview image (app/opengraph-image.png and
// app/twitter-image.png, 1200x630) from the brand mark in public/media.
//
//   node scripts/generate-og-image.mjs
//
// The PNGs are committed: Next.js serves them as static metadata files, so a
// link preview costs no function invocation. The text is rendered by sharp's
// SVG renderer with the machine's sans-serif fonts, so output can differ
// slightly between machines; review the image before committing a rerun.
import { stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = fileURLToPath(new URL("..", import.meta.url));
const WIDTH = 1200;
const HEIGHT = 630;
const MARK_SIZE = 420;
const MAX_BYTES = 300 * 1024;

// Site palette (app/globals.css): background-dark, surface-dark, primary.
const background = `
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <radialGradient id="glow" cx="0.27" cy="0.5" r="0.55">
      <stop offset="0" stop-color="#3c83f6" stop-opacity="0.32"/>
      <stop offset="1" stop-color="#3c83f6" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="base" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0f172a"/>
      <stop offset="1" stop-color="#0b1120"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#base)"/>
  <rect width="100%" height="100%" fill="url(#glow)"/>
  <rect x="0" y="${HEIGHT - 8}" width="${WIDTH}" height="8" fill="#3c83f6"/>
  <g font-family="Segoe UI, Helvetica Neue, Arial, sans-serif" fill="#ffffff">
    <text x="560" y="250" font-size="112" font-weight="800" letter-spacing="10">SAKER</text>
    <text x="564" y="318" font-size="38" font-weight="600" fill="#e2e8f0">Training for hybrid athletes</text>
    <text x="564" y="380" font-size="28" fill="#94a3b8">Log sessions on your phone.</text>
    <text x="564" y="420" font-size="28" fill="#94a3b8">Plan and review on the web.</text>
    <text x="564" y="510" font-size="30" font-weight="700" fill="#3c83f6" letter-spacing="2">saker.fit</text>
  </g>
</svg>`;

const mark = await sharp(`${root}public/media/web_icon_nobg.png`)
  .resize(MARK_SIZE, MARK_SIZE, { fit: "contain" })
  .toBuffer();

const image = await sharp(Buffer.from(background))
  .composite([{ input: mark, left: 90, top: Math.round((HEIGHT - MARK_SIZE) / 2) - 4 }])
  .png({ compressionLevel: 9, palette: true, quality: 90, effort: 10 })
  .toBuffer();

for (const name of ["opengraph-image.png", "twitter-image.png"]) {
  const target = `${root}app/${name}`;
  await writeFile(target, image);
  const { size } = await stat(target);
  if (size > MAX_BYTES) throw new Error(`${name} is ${size} bytes; keep it under ${MAX_BYTES}.`);
  console.log(`${name}: ${WIDTH}x${HEIGHT}, ${size} bytes`);
}
