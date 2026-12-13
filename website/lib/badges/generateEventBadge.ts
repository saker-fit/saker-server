import { createHash } from "crypto";

import { generateEventBadgeSvg } from "./generateEventBadgeSvg.ts";
import { buildEventBadgeInput } from "./resolveEventBadgeInput.ts";
import type { ResolvedBadgeData } from "./resolveEventBadgeData.ts";

const BADGE_RENDER_REVISION = 8;

function sha256(input: string) {
  return createHash("sha256").update(input).digest("hex");
}

function buildSeedInput(data: ResolvedBadgeData) {
  return JSON.stringify({
    revision: BADGE_RENDER_REVISION,
    eventId: data.eventId,
    styleVersion: data.styleVersion,
    badge: buildEventBadgeInput(data.badgeInput),
  });
}

export function generateEventBadge(data: ResolvedBadgeData) {
  const badgeInput = buildEventBadgeInput(data.badgeInput);
  const seedInput = buildSeedInput(data);
  const badgeHash = sha256(seedInput);

  return {
    svg: generateEventBadgeSvg(badgeInput),
    badgeHash,
    seedInput,
  };
}
