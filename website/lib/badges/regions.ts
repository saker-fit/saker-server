import type { PaletteKey } from "@/lib/badges/palettes";

export type RegionKey = "desert" | "coastal" | "mountain" | "plains" | "urban";

const stateToRegion: Record<string, RegionKey> = {
  AZ: "desert",
  CA: "coastal",
  CO: "mountain",
  FL: "coastal",
  IL: "urban",
  NV: "desert",
  NY: "urban",
  OR: "coastal",
  TX: "plains",
  WA: "coastal",
  UT: "mountain",
  NM: "desert",
  ID: "mountain",
  MT: "mountain",
  WY: "mountain",
  KS: "plains",
  OK: "plains",
  NE: "plains",
  IA: "plains",
  MO: "plains",
  ND: "plains",
  SD: "plains",
  MN: "plains",
  MI: "urban",
  OH: "urban",
  PA: "urban",
  MA: "coastal",
  NC: "coastal",
  SC: "coastal",
  GA: "coastal",
  VA: "coastal",
  MD: "coastal",
  NJ: "coastal",
  LA: "coastal",
};

const regionToPalette: Record<RegionKey, PaletteKey> = {
  desert: "cyber_desert",
  coastal: "deep_ocean",
  mountain: "arcade_lime",
  plains: "jewel_tone",
  urban: "neon_miami",
};

export function normalizeUsState(state: string | null | undefined) {
  if (!state) return "";
  return state.trim().toUpperCase().slice(0, 2);
}

export function resolveRegionFromState(state: string | null | undefined): RegionKey | null {
  const normalized = normalizeUsState(state);
  if (!normalized) return null;
  return stateToRegion[normalized] ?? null;
}

export function autoPaletteKeyFromStateOrRegion(state: string | null | undefined): PaletteKey {
  const region = resolveRegionFromState(state);
  if (!region) return "jewel_tone";
  return regionToPalette[region] ?? "jewel_tone";
}

export function regionMotifFromState(state: string | null | undefined): RegionKey {
  return resolveRegionFromState(state) ?? "urban";
}
