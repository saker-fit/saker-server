import type {
  AthleteCardExportOptions,
  PerformancePageData,
} from "@/lib/performance/types";

/** Saker Level shown on the card; omitted when progression is unavailable. */
export type AthleteCardProgression = {
  level: number;
  title: string;
} | null;

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function titleCase(value: string) {
  return value
    .split(/[_\s]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function attributeCard(
  attribute: PerformancePageData["attributes"][number],
  index: number,
) {
  const column = index % 3;
  const row = Math.floor(index / 3);
  const x = 64 + column * 360;
  const y = 224 + row * 142;
  const delta =
    attribute.delta90d == null
      ? "No 90-day comparison"
      : `${attribute.delta90d > 0 ? "+" : ""}${attribute.delta90d} over 90 days`;
  const deltaColor =
    (attribute.delta90d ?? 0) > 0
      ? "#6ee7b7"
      : (attribute.delta90d ?? 0) < 0
        ? "#fcd34d"
        : "#71717a";
  return `
    <g transform="translate(${x} ${y})">
      <rect width="336" height="118" rx="12" fill="url(#cardFill)" stroke="#ffffff" stroke-opacity="0.12"/>
      <text x="20" y="30" fill="#d4d4d8" font-size="16" font-weight="650">${escapeXml(attribute.label)}</text>
      <text x="316" y="52" text-anchor="end" fill="#ffffff" font-size="42" font-weight="700">${attribute.score ?? "—"}</text>
      <text x="20" y="62" fill="${deltaColor}" font-size="13" font-weight="600">${escapeXml(delta)}</text>
      <text x="20" y="88" fill="#71717a" font-size="12">${escapeXml(titleCase(attribute.confidence))} confidence</text>
      <text x="20" y="105" fill="#a1a1aa" font-size="11">${escapeXml(attribute.limiter ?? "No clear limiter")}</text>
    </g>
  `;
}

function optionalDetails(
  data: PerformancePageData,
  options: AthleteCardExportOptions,
) {
  const details: string[] = [];
  if (options.includeExactPerformances) {
    // All-time recorded bests only: no near-records, recent-scope or speed windows.
    const best = data.records.filter((record) => record.scope === "all_time" && !record.nearRecord);
    const runPriority = ["5K", "10K", "Mile", "1 mile"];
    const run =
      runPriority
        .map((label) => best.find((record) => record.discipline === "running" && record.label.toLowerCase().includes(label.toLowerCase())))
        .find(Boolean) ?? best.find((record) => record.discipline === "running" && !record.label.toLowerCase().includes("pace"));
    const strength = best.find((record) => record.discipline === "strength");
    if (run) details.push(`${run.label}: ${run.value}`);
    if (strength) details.push(`${strength.label}: ${strength.value}`);
  }
  if (options.includeHeartRate) {
    // Runs in the last 90 days only: a lifetime average across every activity type means little.
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const measured = data.activities.filter(
      (activity) => activity.avgHrBpm != null && activity.modality === "run" && activity.date >= since,
    );
    if (measured.length > 0) {
      const average = Math.round(
        measured.reduce(
          (total, activity) => total + (activity.avgHrBpm ?? 0),
          0,
        ) / measured.length,
      );
      details.push(`Average run heart rate (90 days): ${average} bpm`);
    }
  }
  if (options.includeBodyweight && data.strength.bodyweightKg) {
    const value =
      data.profile.weightUnit === "kg"
        ? data.strength.bodyweightKg
        : data.strength.bodyweightKg * 2.20462;
    details.push(
      `Bodyweight: ${Math.round(value * 10) / 10} ${data.profile.weightUnit}`,
    );
  }
  return details;
}

function progressionBadge(progression: AthleteCardProgression | undefined) {
  if (!progression || !Number.isFinite(progression.level) || progression.level < 1) return "";
  const level = String(Math.trunc(progression.level));
  const title = escapeXml(progression.title.slice(0, 24));
  return `
  <g transform="translate(1136 58)">
    <rect x="-236" width="236" height="54" rx="13" fill="#fbbf24" fill-opacity="0.1" stroke="#fbbf24" stroke-opacity="0.35"/>
    <text x="-218" y="22" fill="#fcd34d" font-size="11" font-weight="700" letter-spacing="2.5">SAKER LEVEL</text>
    <text x="-218" y="44" fill="#ffffff" font-size="20" font-weight="700">${title}</text>
    <text x="-18" y="42" text-anchor="end" fill="#ffffff" font-size="32" font-weight="700">${level}</text>
  </g>`;
}

export function renderAthleteCardSvg(
  data: PerformancePageData,
  options: AthleteCardExportOptions,
  progression?: AthleteCardProgression,
) {
  const details = optionalDetails(data, options);
  const safeName = escapeXml(data.profile.displayName);
  const updated = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(data.generatedAt));
  const detailsText =
    details.length > 0
      ? details
          .slice(0, 3)
          .map(
            (detail, index) =>
              `<text x="64" y="${536 + index * 20}" fill="#a1a1aa" font-size="13">${escapeXml(detail)}</text>`,
          )
          .join("")
      : `<text x="64" y="550" fill="#71717a" font-size="13">Exact performances, heart rate, and bodyweight were not included.</text>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${safeName} Saker Athlete Card">
  <defs>
    <linearGradient id="background" x1="0" y1="0" x2="1200" y2="630">
      <stop stop-color="#101b29"/>
      <stop offset="0.55" stop-color="#0b0f14"/>
      <stop offset="1" stop-color="#11111a"/>
    </linearGradient>
    <linearGradient id="cardFill" x1="0" y1="0" x2="336" y2="118">
      <stop stop-color="#3b82f6" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0.035"/>
    </linearGradient>
    <radialGradient id="glow" cx="80%" cy="0%" r="70%">
      <stop stop-color="#2563eb" stop-opacity="0.32"/>
      <stop offset="1" stop-color="#2563eb" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#background)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>
  <rect x="32" y="32" width="1136" height="566" rx="24" fill="none" stroke="#ffffff" stroke-opacity="0.1"/>
  <g transform="translate(64 58)">
    <rect width="54" height="54" rx="13" fill="#2563eb"/>
    <path d="M15 18h24l-5 7H20l-5-7Zm5 10h14l-3 13h-8l-3-13Z" fill="#fff"/>
    <text x="72" y="20" fill="#60a5fa" font-size="13" font-weight="700" letter-spacing="3">SAKER ATHLETE CARD</text>
    <text x="72" y="50" fill="#ffffff" font-size="30" font-weight="700">${safeName}</text>
  </g>${progressionBadge(progression)}
  <text x="64" y="151" fill="#a1a1aa" font-size="15">Six independent attributes built from eligible training evidence.</text>
  <text x="64" y="178" fill="#71717a" font-size="13">Personal progress · ${escapeXml(data.overview.activeBlockName ?? "No active block")} · Updated ${escapeXml(updated)}</text>
  ${data.attributes.map(attributeCard).join("")}
  ${detailsText}
  <text x="1136" y="570" text-anchor="end" fill="#52525b" font-size="12">No overall score</text>
</svg>`;
}
