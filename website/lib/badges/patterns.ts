export type PatternKind = "topo" | "wave" | "rays" | "grid";

function patternOpacity(hash: string) {
  const value = Number.parseInt(hash.slice(0, 2), 16);
  const normalized = Number.isFinite(value) ? value / 255 : 0.5;
  return (0.1 + normalized * 0.15).toFixed(3);
}

function pickPattern(hash: string): PatternKind {
  const value = Number.parseInt(hash.slice(2, 4), 16);
  if (!Number.isFinite(value)) return "topo";
  const idx = value % 4;
  if (idx === 0) return "topo";
  if (idx === 1) return "wave";
  if (idx === 2) return "rays";
  return "grid";
}

export function buildPatternDef(patternId: string, hash: string, color: string) {
  const opacity = patternOpacity(hash);
  const kind = pickPattern(hash);

  if (kind === "wave") {
    return {
      kind,
      fill: `url(#${patternId})`,
      defs: `<pattern id="${patternId}" width="24" height="24" patternUnits="userSpaceOnUse">
  <path d="M-2 8 C4 2, 12 2, 18 8 C24 14, 32 14, 38 8" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.2" fill="none" />
  <path d="M-2 18 C4 12, 12 12, 18 18 C24 24, 32 24, 38 18" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.2" fill="none" />
</pattern>`,
    };
  }

  if (kind === "rays") {
    return {
      kind,
      fill: `url(#${patternId})`,
      defs: `<pattern id="${patternId}" width="40" height="40" patternUnits="userSpaceOnUse">
  <path d="M20 20 L40 0 M20 20 L40 20 M20 20 L40 40 M20 20 L20 40" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.2" fill="none" />
</pattern>`,
    };
  }

  if (kind === "grid") {
    return {
      kind,
      fill: `url(#${patternId})`,
      defs: `<pattern id="${patternId}" width="18" height="18" patternUnits="userSpaceOnUse">
  <path d="M18 0H0V18" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1" fill="none" />
</pattern>`,
    };
  }

  return {
    kind: "topo",
    fill: `url(#${patternId})`,
    defs: `<pattern id="${patternId}" width="32" height="32" patternUnits="userSpaceOnUse">
  <path d="M0 16 C6 6, 26 6, 32 16" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.2" fill="none" />
  <path d="M0 24 C8 14, 24 14, 32 24" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.2" fill="none" />
  <path d="M0 8 C8 -2, 24 -2, 32 8" stroke="${color}" stroke-opacity="${opacity}" stroke-width="1.2" fill="none" />
</pattern>`,
  };
}
