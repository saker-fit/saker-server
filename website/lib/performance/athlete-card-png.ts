import "server-only";

import sharp from "sharp";

import {
  renderAthleteCardSvg,
  type AthleteCardProgression,
} from "@/lib/performance/athlete-card-svg";
import type {
  AthleteCardExportOptions,
  PerformancePageData,
} from "@/lib/performance/types";

export async function renderAthleteCardPng(
  data: PerformancePageData,
  options: AthleteCardExportOptions,
  progression?: AthleteCardProgression,
) {
  const svg = renderAthleteCardSvg(data, options, progression);
  return await sharp(Buffer.from(svg))
    .png({
      compressionLevel: 9,
      effort: 7,
      palette: false,
    })
    .toBuffer();
}
