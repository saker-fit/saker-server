export type PaletteKey =
  | "neon_miami"
  | "cyber_desert"
  | "deep_ocean"
  | "arcade_lime"
  | "jewel_tone";

export interface BadgePalette {
  base_fill: string;
  stroke_primary: string;
  stroke_secondary: string;
  text: string;
  glow: string;
}

export const BADGE_TEXT_COLOR = "#E6E6E6";

export const badgePalettes: Record<PaletteKey, BadgePalette> = {
  neon_miami: {
    base_fill: "#130C2A",
    stroke_primary: "#00E5FF",
    stroke_secondary: "#FF2FB2",
    text: BADGE_TEXT_COLOR,
    glow: "#00E5FF",
  },
  cyber_desert: {
    base_fill: "#141517",
    stroke_primary: "#FFB200",
    stroke_secondary: "#2EF9C5",
    text: BADGE_TEXT_COLOR,
    glow: "#FFB200",
  },
  deep_ocean: {
    base_fill: "#06182E",
    stroke_primary: "#45F0FF",
    stroke_secondary: "#2D5BFF",
    text: BADGE_TEXT_COLOR,
    glow: "#45F0FF",
  },
  arcade_lime: {
    base_fill: "#15171A",
    stroke_primary: "#B7FF00",
    stroke_secondary: "#8F3DFF",
    text: BADGE_TEXT_COLOR,
    glow: "#B7FF00",
  },
  jewel_tone: {
    base_fill: "#11141C",
    stroke_primary: "#00D98D",
    stroke_secondary: "#E0364D",
    text: BADGE_TEXT_COLOR,
    glow: "#00D98D",
  },
};

export const paletteKeys: PaletteKey[] = Object.keys(badgePalettes) as PaletteKey[];
