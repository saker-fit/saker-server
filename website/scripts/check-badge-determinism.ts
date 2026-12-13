import { generateEventBadge } from "../lib/badges/generateEventBadge.ts";
import { validateGeneratedSvg } from "../lib/badges/svgValidation.ts";
import type { ResolvedBadgeData } from "../lib/badges/resolveEventBadgeData.ts";

const sample: ResolvedBadgeData = {
  eventId: "00000000-0000-0000-0000-000000000001",
  sportKey: "running",
  sportLabel: "Running",
  dateOrTbd: "2026-03-05",
  location: {
    city: "PHOENIX",
    state: "AZ",
    country: "US",
  },
  distanceLabel: "MARATHON",
  styleVersion: 1,
  badgeInput: {
    variant: "official_dark",
    eventName: "SAKER DESERT SERIES",
    subtitle: "Phoenix, AZ",
    dateLabel: "3.5.26",
    athleteName: "Fred Hill",
    resultLabel: "02:51:12",
    resultTypeLabel: "Marathon",
    stateCode: "AZ",
    discipline: "run",
    labelMode: "official",
  },
  badgeConfig: {
    variant: "official_dark",
    label_mode: "official",
    has_state_outline: true,
  },
};

const first = generateEventBadge(sample);
const second = generateEventBadge(sample);

if (first.badgeHash !== second.badgeHash) {
  throw new Error("Determinism failed: badge hash mismatch");
}

if (first.svg !== second.svg) {
  throw new Error("Determinism failed: SVG output mismatch");
}

if (!first.svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) {
  throw new Error("Badge output is missing the UTF-8 XML declaration");
}

const warnings = validateGeneratedSvg(first.svg);
if (warnings.length > 0) {
  throw new Error(`Badge validation warnings detected: ${warnings.join(" | ")}`);
}

const different = generateEventBadge({
  ...sample,
  styleVersion: 2,
});

if (different.badgeHash === first.badgeHash) {
  throw new Error("Determinism failed: style version change should alter hash");
}

console.log("Determinism checks passed");
