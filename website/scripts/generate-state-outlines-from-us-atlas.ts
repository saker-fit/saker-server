import { writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

import { geoPath } from "d3-geo";
import { feature } from "topojson-client";
import atlas from "us-atlas/states-albers-10m.json" with { type: "json" };

import { US_STATE_OPTIONS } from "../lib/badges/usStates.ts";

interface AtlasFeature {
  id: string;
  properties?: {
    name?: string;
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outputPath = path.resolve(__dirname, "../lib/badges/generatedStateOutlines.ts");

const pathBuilder = geoPath().digits(3);
const nameToCode = new Map<string, string>(
  US_STATE_OPTIONS
    .filter((state) => state.code)
    .map((state) => [state.name, state.code] as [string, string]),
);

function round(value: number) {
  return Number(value.toFixed(3));
}

const states = feature(atlas, atlas.objects.states).features as AtlasFeature[];
const outlineEntries: Array<[string, string]> = [];

for (const stateFeature of states) {
  const stateName = stateFeature.properties?.name?.trim();
  if (!stateName) continue;

  const stateCode = nameToCode.get(stateName);
  if (!stateCode) {
    throw new Error(`No state code mapping found for atlas feature "${stateName}"`);
  }

  const svgPath = pathBuilder(stateFeature);
  if (!svgPath) {
    throw new Error(`Unable to generate SVG path for ${stateCode}`);
  }

  const [[minX, minY], [maxX, maxY]] = pathBuilder.bounds(stateFeature);
  const bounds = {
    minX: round(minX),
    minY: round(minY),
    width: round(maxX - minX),
    height: round(maxY - minY),
  };

  outlineEntries.push([
    stateCode,
    `  ${stateCode}: {\n    path: ${JSON.stringify(svgPath)},\n    bounds: ${JSON.stringify(bounds)},\n  }`,
  ]);
}

outlineEntries.sort(([left], [right]) => left.localeCompare(right));

const fileContents = `// Generated from us-atlas/states-albers-10m.json (ISC license).
// Regenerate with: npm run generate:state-outlines

export interface GeneratedStateOutline {
  path: string;
  bounds: {
    minX: number;
    minY: number;
    width: number;
    height: number;
  };
}

export const GENERATED_STATE_OUTLINES: Record<string, GeneratedStateOutline> = {
${outlineEntries.map(([, entry]) => entry).join(",\n")}
};
`;

await writeFile(outputPath, fileContents, "utf8");
console.log(`Wrote ${outlineEntries.length} state outlines to ${outputPath}`);
