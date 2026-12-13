import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

import {
  externalBadgeExampleInApp,
  externalBadgeExampleWithDisclaimer,
  officialBadgeExample,
} from "../lib/badges/examples.ts";
import { generateEventBadgeSvg } from "../lib/badges/generateEventBadgeSvg.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outputDir = path.resolve(__dirname, "../public/media/badges/examples");

const examples = [
  {
    filename: "official-dark-hyrox-dc.svg",
    svg: generateEventBadgeSvg(officialBadgeExample),
  },
  {
    filename: "external-dark-rnr-marathon-share.svg",
    svg: generateEventBadgeSvg(externalBadgeExampleWithDisclaimer),
  },
  {
    filename: "external-dark-rnr-marathon-app.svg",
    svg: generateEventBadgeSvg(externalBadgeExampleInApp),
  },
];

await mkdir(outputDir, { recursive: true });

for (const example of examples) {
  await writeFile(path.join(outputDir, example.filename), example.svg, "utf8");
}

console.log(`Wrote ${examples.length} badge example SVGs to ${outputDir}`);
