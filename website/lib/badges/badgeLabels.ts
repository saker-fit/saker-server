import type { BadgeLabelMode, BadgeVariant } from "./types.ts";

export interface BadgeLabelLines {
  eyebrow: string;
  main: string;
}

const LABEL_LINES: Record<BadgeLabelMode, BadgeLabelLines> = {
  official: {
    eyebrow: "SAKER",
    main: "OFFICIAL SAKER EVENT",
  },
  event_record: {
    eyebrow: "SAKER",
    main: "EVENT RECORD",
  },
  verified_result: {
    eyebrow: "SAKER",
    main: "VERIFIED RESULT",
  },
};

export function resolveBadgeLabelMode(
  variant: BadgeVariant,
  _labelMode: BadgeLabelMode | null | undefined,
  verified: boolean | null | undefined,
) {
  // Family wording stays legal-safe by construction:
  // official badges always render official copy, while external badges can only
  // render "verified result" when an explicit verification flag is present.
  if (variant === "official_dark") {
    return "official" satisfies BadgeLabelMode;
  }

  if (verified === true) {
    return "verified_result" satisfies BadgeLabelMode;
  }

  return "event_record" satisfies BadgeLabelMode;
}

export function resolveBadgeLabelLines(
  variant: BadgeVariant,
  labelMode: BadgeLabelMode | null | undefined,
  verified: boolean | null | undefined,
) {
  const safeMode = resolveBadgeLabelMode(variant, labelMode, verified);
  return LABEL_LINES[safeMode];
}
