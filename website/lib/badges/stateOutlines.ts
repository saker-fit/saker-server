import { escapeXml } from "./badgeText.ts";
import { GENERATED_STATE_OUTLINES } from "./generatedStateOutlines.ts";

export interface StateOutlineLayout {
  outlineTranslateX: number;
  outlineTranslateY: number;
  outlineScale: number;
  strokeWidth: number;
  opacity: number;
  logoCenterX: number;
  logoCenterY: number;
  logoSize: number;
}

interface StateOutlineBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

interface StateOutlinePlacement {
  outlineCenterX: number;
  outlineCenterY: number;
  outlineWidth: number;
  outlineHeight: number;
  strokeWidth: number;
  opacity: number;
  logoCenterX: number;
  logoCenterY: number;
  logoSize: number;
}

interface StateOutlineSpec {
  path: string;
  bounds: StateOutlineBounds;
}

const DEFAULT_LAYOUT: StateOutlineLayout = {
  outlineTranslateX: 16,
  outlineTranslateY: 46,
  outlineScale: 2.2,
  strokeWidth: 0.78,
  opacity: 0.2,
  logoCenterX: 188,
  logoCenterY: 256,
  logoSize: 166,
};

const STATE_LAYOUT_OVERRIDES: Record<string, Partial<StateOutlinePlacement>> = {
  AK: {
    outlineWidth: 304,
    outlineHeight: 330,
    logoSize: 150,
  },
  CT: {
    outlineWidth: 286,
    outlineHeight: 306,
    logoSize: 154,
  },
  DC: {
    outlineWidth: 252,
    outlineHeight: 270,
    logoSize: 152,
    strokeWidth: 0.68,
    opacity: 0.18,
  },
  DE: {
    outlineWidth: 252,
    outlineHeight: 318,
    logoSize: 152,
  },
  FL: {
    outlineWidth: 292,
    outlineHeight: 364,
    logoSize: 158,
  },
  HI: {
    outlineWidth: 304,
    outlineHeight: 304,
    logoSize: 150,
  },
  MA: {
    outlineWidth: 292,
    outlineHeight: 304,
    logoSize: 154,
  },
  MD: {
    outlineWidth: 300,
    outlineHeight: 306,
    logoSize: 154,
  },
  MI: {
    outlineWidth: 292,
    outlineHeight: 366,
    logoSize: 156,
  },
  NJ: {
    outlineWidth: 254,
    outlineHeight: 326,
    logoSize: 154,
  },
  RI: {
    outlineWidth: 258,
    outlineHeight: 292,
    logoSize: 152,
  },
};

function roundTransform(value: number, precision = 4) {
  return Number(value.toFixed(precision));
}

function buildLayout(bounds: StateOutlineBounds, placement: StateOutlinePlacement): StateOutlineLayout {
  const outlineScale = Math.min(
    placement.outlineWidth / bounds.width,
    placement.outlineHeight / bounds.height,
  );
  const sourceCenterX = bounds.minX + bounds.width / 2;
  const sourceCenterY = bounds.minY + bounds.height / 2;

  return {
    outlineTranslateX: roundTransform(placement.outlineCenterX - outlineScale * sourceCenterX, 3),
    outlineTranslateY: roundTransform(placement.outlineCenterY - outlineScale * sourceCenterY, 3),
    outlineScale: roundTransform(outlineScale, 4),
    strokeWidth: placement.strokeWidth,
    opacity: placement.opacity,
    logoCenterX: placement.logoCenterX,
    logoCenterY: placement.logoCenterY,
    logoSize: placement.logoSize,
  };
}

function resolvePlacement(stateCode: string, bounds: StateOutlineBounds): StateOutlinePlacement {
  const aspect = bounds.width / bounds.height;
  const placement: StateOutlinePlacement = {
    outlineCenterX: 188,
    outlineCenterY: 256,
    outlineWidth: 296,
    outlineHeight: 388,
    strokeWidth: 0.78,
    opacity: 0.2,
    logoCenterX: 188,
    logoCenterY: 256,
    logoSize: 166,
  };

  if (aspect > 2.4) {
    placement.outlineHeight = 300;
    placement.logoSize = 150;
  } else if (aspect > 1.8) {
    placement.outlineHeight = 324;
    placement.logoSize = 156;
  } else if (aspect > 1.45) {
    placement.outlineHeight = 348;
    placement.logoSize = 160;
  }

  if (aspect < 0.55) {
    placement.outlineWidth = 246;
    placement.logoSize = 154;
  } else if (aspect < 0.72) {
    placement.outlineWidth = 262;
    placement.logoSize = 158;
  }

  return {
    ...placement,
    ...STATE_LAYOUT_OVERRIDES[stateCode],
  };
}

function getGeneratedSpec(stateCode: string | null | undefined): StateOutlineSpec | null {
  if (!stateCode) return null;
  const normalized = stateCode.trim().toUpperCase();
  const outline = GENERATED_STATE_OUTLINES[normalized];
  if (!outline) return null;

  return {
    path: outline.path,
    bounds: outline.bounds,
  };
}

export function getStateOutlineSvg(stateCode: string | null | undefined) {
  const spec = getGeneratedSpec(stateCode);
  if (!spec) return null;
  return `<path vector-effect="non-scaling-stroke" d="${escapeXml(spec.path)}" />`;
}

export function getStateOutlineLayout(stateCode: string | null | undefined) {
  const spec = getGeneratedSpec(stateCode);
  if (!spec) return DEFAULT_LAYOUT;
  return buildLayout(spec.bounds, resolvePlacement(stateCode!.trim().toUpperCase(), spec.bounds));
}

function normalizeCustomOutlineSvg(svgOrPath: string | null | undefined) {
  const trimmed = svgOrPath?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("<")) {
    return trimmed;
  }

  return `<path vector-effect="non-scaling-stroke" d="${escapeXml(trimmed)}" />`;
}

export function resolveStateOutlineSvg(params: {
  stateCode?: string | null;
  stateOutlineSvg?: string | null;
}) {
  return normalizeCustomOutlineSvg(params.stateOutlineSvg) ?? getStateOutlineSvg(params.stateCode);
}

export function resolveStateOutlineLayout(params: {
  stateCode?: string | null;
  stateOutlineSvg?: string | null;
}) {
  if (params.stateOutlineSvg?.trim()) {
    return DEFAULT_LAYOUT;
  }

  return getStateOutlineLayout(params.stateCode);
}
