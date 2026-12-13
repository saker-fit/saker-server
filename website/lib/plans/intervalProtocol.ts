export type ProtocolIntervalType = "Warmup" | "Work" | "Recovery" | "Cooldown";
export type ProtocolDistanceUnit = "mi" | "km" | "m" | "yd";

export interface ParsedProtocolInterval {
  type: ProtocolIntervalType;
  durationSec?: number;
  distance?: number;
  distanceUnit?: ProtocolDistanceUnit;
  target: string;
  originalLine: string;
}

export interface ParsedProtocolRepeatBlock {
  kind: "repeat";
  repeatCount: number;
  intervals: ParsedProtocolInterval[];
  skipLastRecovery: boolean;
  originalLine: string;
}

export type ParsedProtocolIntervalEntry =
  | { kind: "interval"; interval: ParsedProtocolInterval }
  | ParsedProtocolRepeatBlock;

const LABEL_TO_TYPE: Record<string, ProtocolIntervalType> = {
  warmup: "Warmup",
  "warm-up": "Warmup",
  work: "Work",
  bike: "Work",
  cycling: "Work",
  cycle: "Work",
  ride: "Work",
  swim: "Work",
  swimming: "Work",
  drill: "Work",
  drills: "Work",
  kick: "Work",
  pull: "Work",
  run: "Work",
  interval: "Work",
  intervals: "Work",
  stride: "Work",
  strides: "Work",
  recovery: "Recovery",
  recover: "Recovery",
  cooldown: "Cooldown",
  "cool-down": "Cooldown",
};

function normalizeLabel(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function resolveIntervalTypeFromLabel(raw: string): ProtocolIntervalType | null {
  const normalized = normalizeLabel(raw);
  const exact = LABEL_TO_TYPE[normalized];
  if (exact) {
    return exact;
  }

  if (/\b(?:warmup|warm-up)\b/.test(normalized)) return "Warmup";
  if (/\b(?:cooldown|cool-down)\b/.test(normalized)) return "Cooldown";
  if (/\b(?:recovery|recover|rest)\b/.test(normalized)) return "Recovery";
  if (/\b(?:run|tempo|bike|cycling|cycle|ride|swim|cardio|intervals?|strides?)\b/.test(normalized)) {
    return "Work";
  }

  return null;
}

export function formatIntervalDurationSeconds(sec: number): string {
  const minutes = Math.floor(sec / 60);
  const seconds = sec % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function parseProtocolIntervalDuration(raw: string): number | null {
  const trimmed = raw.trim();
  const minuteSecondMatch = trimmed.match(/^(\d+):(\d{1,2})$/);
  if (minuteSecondMatch) {
    return (Number.parseInt(minuteSecondMatch[1], 10) * 60) + Number.parseInt(minuteSecondMatch[2], 10);
  }

  const secondMatch = trimmed.match(/^(\d+)\s*(?:s|sec|secs|second|seconds)$/i);
  if (secondMatch) {
    return Number.parseInt(secondMatch[1], 10) || null;
  }

  const minuteMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)$/i);
  if (minuteMatch) {
    return Math.round(Number.parseFloat(minuteMatch[1]) * 60);
  }

  return null;
}

function extractLeadingDuration(raw: string): { seconds: number; token: string; rest: string } | null {
  const match = raw.trim().match(/^(\d+:\d{1,2}|\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes))\b(.*)$/i);
  if (!match) {
    return null;
  }

  const seconds = parseProtocolIntervalDuration(match[1]);
  if (seconds == null) {
    return null;
  }

  return {
    seconds,
    token: match[1].trim(),
    rest: (match[2] ?? "").trim(),
  };
}

function parseDistance(raw: string): { distance: number; distanceUnit: ProtocolDistanceUnit; rest: string } | null {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(mi|km|m|yd)\b(.*)$/i);
  if (!match) {
    return null;
  }

  return {
    distance: Number.parseFloat(match[1]),
    distanceUnit: match[2].toLowerCase() as ProtocolDistanceUnit,
    rest: (match[3] ?? "").trim(),
  };
}

export function normalizeIntervalTarget(raw: string): string {
  const trimmed = raw.trim().replace(/^[,;:\-\s]+/, "");
  if (!trimmed) {
    return "";
  }

  const zoneMatch = trimmed.match(/^(Z[1-5])\b/i);
  if (zoneMatch) {
    return zoneMatch[1].toUpperCase();
  }

  const paceRangeMatch = trimmed.match(/^(\d+:\d{2})\s*-\s*(\d+:\d{2})\s*(\/mi|\/km)\b/i);
  if (paceRangeMatch) {
    return `${paceRangeMatch[1]}-${paceRangeMatch[2]}${paceRangeMatch[3].toLowerCase()}`;
  }

  const paceMatch = trimmed.match(/^(\d+:\d{2})\s*(\/mi|\/km)\b/i);
  if (paceMatch) {
    return `${paceMatch[1]}${paceMatch[2].toLowerCase()}`;
  }

  const pacePerHundredRangeMatch = trimmed.match(/^(\d+:\d{2})\s*-\s*(\d+:\d{2})\s*\/\s*100(m|yd)\b/i);
  if (pacePerHundredRangeMatch) {
    return `${pacePerHundredRangeMatch[1]}-${pacePerHundredRangeMatch[2]}/100${pacePerHundredRangeMatch[3].toLowerCase()}`;
  }

  const pacePerHundredMatch = trimmed.match(/^(\d+:\d{2})\s*\/\s*100(m|yd)\b/i);
  if (pacePerHundredMatch) {
    return `${pacePerHundredMatch[1]}/100${pacePerHundredMatch[2].toLowerCase()}`;
  }

  const powerMatch = trimmed.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*(%?\s*FTP|w|watts?)\b/i);
  if (powerMatch) {
    const suffix = powerMatch[3].replace(/\s+/g, " ").toUpperCase() === "FTP"
      ? " FTP"
      : powerMatch[3].toLowerCase().startsWith("%")
        ? "% FTP"
        : "w";
    return powerMatch[2]
      ? `${powerMatch[1]}-${powerMatch[2]}${suffix === "w" ? "w" : suffix}`
      : `${powerMatch[1]}${suffix === "w" ? "w" : suffix}`;
  }

  const cadenceMatch = trimmed.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*(rpm|cadence)\b/i);
  if (cadenceMatch) {
    return cadenceMatch[2]
      ? `${cadenceMatch[1]}-${cadenceMatch[2]} rpm`
      : `${cadenceMatch[1]} rpm`;
  }

  const effortMatch = trimmed.match(/^(Easy|Moderate|Hard|Max)\b/i);
  if (effortMatch) {
    const lower = effortMatch[1].toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }

  const swimCueMatch = trimmed.match(/^(Free|Freestyle|Drill|Kick|Pull|Back|Backstroke|Breast|Breaststroke|Fly|Butterfly|Choice|Rest)\b/i);
  if (swimCueMatch) {
    const lower = swimCueMatch[1].toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }

  return "";
}

function parseTargetFromRemainder(rest: string, explicitTarget?: string): string {
  if (explicitTarget !== undefined) {
    return normalizeIntervalTarget(explicitTarget);
  }

  return normalizeIntervalTarget(rest);
}

function splitExplicitTarget(body: string): { value: string; explicitTarget?: string } {
  const targetSplit = body.match(/^(.+?)\s*@\s*(.+)$/);
  return {
    value: (targetSplit ? targetSplit[1] : body).trim(),
    explicitTarget: targetSplit?.[2]?.trim(),
  };
}

function buildIntervalFromValue(input: {
  type: ProtocolIntervalType;
  value: string;
  target?: string;
  originalLine: string;
}): ParsedProtocolInterval {
  const distance = parseDistance(input.value);
  if (distance) {
    return {
      type: input.type,
      distance: distance.distance,
      distanceUnit: distance.distanceUnit,
      target: parseTargetFromRemainder(distance.rest, input.target),
      originalLine: input.originalLine,
    };
  }

  const duration = extractLeadingDuration(input.value);
  if (duration) {
    return {
      type: input.type,
      durationSec: duration.seconds,
      target: parseTargetFromRemainder(duration.rest, input.target),
      originalLine: input.originalLine,
    };
  }

  return {
    type: input.type,
    target: parseTargetFromRemainder(input.value, input.target),
    originalLine: input.originalLine,
  };
}

function splitRepeatedWorkAndRecovery(raw: string): { workValue: string; recoveryValue?: string } {
  const match = raw.match(/^(.*?)\s+\bwith\s+(.+?)(?:\s+\b(?:between|recovery|recover|rest)\b)?$/i);
  if (!match) {
    return { workValue: raw.trim() };
  }

  return {
    workValue: match[1].trim(),
    recoveryValue: match[2].trim(),
  };
}

function parseRepeatedIntervalBlock(input: {
  type: ProtocolIntervalType;
  value: string;
  explicitTarget?: string;
  originalLine: string;
}): ParsedProtocolRepeatBlock | null {
  const repeatMatch = input.value.match(/^(\d+)\s*[x×]\s*(.+)$/i);
  if (!repeatMatch) {
    return null;
  }

  const repeatCount = Number.parseInt(repeatMatch[1], 10);
  if (!Number.isFinite(repeatCount) || repeatCount < 1 || repeatCount > 100) {
    return null;
  }

  const repeatedValue = repeatMatch[2].trim();
  const splitRepeated = splitRepeatedWorkAndRecovery(repeatedValue);
  const workSplit = splitExplicitTarget(splitRepeated.workValue);
  const workInterval = buildIntervalFromValue({
    type: input.type,
    value: workSplit.value,
    target: input.explicitTarget ?? workSplit.explicitTarget,
    originalLine: input.originalLine,
  });
  const recoverySplit = splitRepeated.recoveryValue
    ? splitExplicitTarget(splitRepeated.recoveryValue)
    : null;
  const recoveryInterval = recoverySplit
    ? buildIntervalFromValue({
        type: "Recovery",
        value: recoverySplit.value,
        target: recoverySplit.explicitTarget,
        originalLine: input.originalLine,
      })
    : null;

  return {
    kind: "repeat",
    repeatCount,
    intervals: recoveryInterval ? [workInterval, recoveryInterval] : [workInterval],
    skipLastRecovery: Boolean(recoveryInterval),
    originalLine: input.originalLine,
  };
}

export function expandProtocolRepeatBlock(block: ParsedProtocolRepeatBlock): ParsedProtocolInterval[] {
  const intervals: ParsedProtocolInterval[] = [];
  const lastStep = block.intervals[block.intervals.length - 1];

  for (let index = 0; index < block.repeatCount; index += 1) {
    block.intervals.forEach((interval, intervalIndex) => {
      const isSkippedLastRecovery = block.skipLastRecovery
        && index === block.repeatCount - 1
        && intervalIndex === block.intervals.length - 1
        && lastStep?.type === "Recovery";
      if (!isSkippedLastRecovery) {
        intervals.push({ ...interval });
      }
    });
  }

  return intervals;
}

export function parseProtocolRepeatHeader(rawLine: string): { repeatCount: number; skipLastRecovery: boolean } | null {
  const trimmed = rawLine.trim();
  const match = trimmed.match(/^Repeat(?:\s*:)?\s*(\d+)\s*(?:x|×|times?)?(?:\s*\(([^)]*)\))?\s*:?\s*$/i);
  if (!match) {
    return null;
  }

  const repeatCount = Number.parseInt(match[1], 10);
  if (!Number.isFinite(repeatCount) || repeatCount < 1 || repeatCount > 100) {
    return null;
  }

  return {
    repeatCount,
    skipLastRecovery: /\bskip\s+last\s+recover(?:y)?\b/i.test(match[2] ?? ""),
  };
}

export function parseProtocolIntervalLineEntries(rawLine: string): ParsedProtocolIntervalEntry[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(/^([A-Za-z][A-Za-z\s-]*):\s*(.+)$/);
  if (!match) {
    const repeated = parseRepeatedIntervalBlock({
      type: "Work",
      value: trimmed,
      originalLine: trimmed,
    });
    return repeated ? [repeated] : null;
  }

  const type = resolveIntervalTypeFromLabel(match[1]);
  if (!type) {
    return null;
  }

  const body = match[2].trim();
  const repeated = parseRepeatedIntervalBlock({
    type,
    value: body,
    originalLine: trimmed,
  });
  if (repeated) {
    return [repeated];
  }

  const targetSplit = splitExplicitTarget(body);
  return [{
    kind: "interval",
    interval: buildIntervalFromValue({
      type,
      value: targetSplit.value,
      target: targetSplit.explicitTarget,
      originalLine: trimmed,
    }),
  }];
}

export function expandProtocolIntervalEntries(entries: ParsedProtocolIntervalEntry[]): ParsedProtocolInterval[] {
  return entries.flatMap((entry) => (
    entry.kind === "repeat" ? expandProtocolRepeatBlock(entry) : [entry.interval]
  ));
}

export function parseProtocolIntervalLine(rawLine: string): ParsedProtocolInterval[] | null {
  const entries = parseProtocolIntervalLineEntries(rawLine);
  return entries ? expandProtocolIntervalEntries(entries) : null;
}

export function parseProtocolIntervalEntries(protocol: string): ParsedProtocolIntervalEntry[] {
  const entries: ParsedProtocolIntervalEntry[] = [];
  const lines = protocol.split("\n");

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    const repeatHeader = parseProtocolRepeatHeader(trimmed);
    if (repeatHeader) {
      const childIntervals: ParsedProtocolInterval[] = [];
      const originalLines = [trimmed];
      let childIndex = index + 1;

      while (childIndex < lines.length) {
        const childLine = lines[childIndex];
        if (!childLine.trim()) {
          childIndex += 1;
          continue;
        }
        if (!/^\s+/.test(childLine)) {
          break;
        }

        originalLines.push(childLine);
        const childEntries = parseProtocolIntervalLineEntries(childLine.trim());
        if (childEntries) {
          childIntervals.push(...expandProtocolIntervalEntries(childEntries));
        }
        childIndex += 1;
      }

      if (childIntervals.length > 0) {
        entries.push({
          kind: "repeat",
          repeatCount: repeatHeader.repeatCount,
          intervals: childIntervals,
          skipLastRecovery: repeatHeader.skipLastRecovery,
          originalLine: originalLines.join("\n"),
        });
        index = childIndex - 1;
        continue;
      }
    }

    const lineEntries = parseProtocolIntervalLineEntries(trimmed);
    if (lineEntries) {
      entries.push(...lineEntries);
    }
  }

  return entries;
}

export function parseProtocolIntervals(protocol: string): ParsedProtocolInterval[] {
  return expandProtocolIntervalEntries(parseProtocolIntervalEntries(protocol));
}

export function serializeProtocolInterval(interval: {
  type: ProtocolIntervalType;
  durationSec?: number;
  distance?: number;
  distanceUnit?: ProtocolDistanceUnit;
  target?: string;
}): string {
  const target = interval.target ? ` @ ${interval.target}` : "";
  if (interval.distance && interval.distanceUnit) {
    return `${interval.type}: ${interval.distance}${interval.distanceUnit}${target}`;
  }
  if (interval.durationSec) {
    return `${interval.type}: ${formatIntervalDurationSeconds(interval.durationSec)}${target}`;
  }
  return `${interval.type}`;
}

export function serializeProtocolRepeatBlock(block: {
  repeatCount: number;
  intervals: Array<{
    type: ProtocolIntervalType;
    durationSec?: number;
    distance?: number;
    distanceUnit?: ProtocolDistanceUnit;
    target?: string;
  }>;
  skipLastRecovery?: boolean;
}): string {
  const skipLabel = block.skipLastRecovery ? " (skip last recovery)" : "";
  return [
    `Repeat ${block.repeatCount}x${skipLabel}:`,
    ...block.intervals.map((interval) => `  ${serializeProtocolInterval(interval)}`),
  ].join("\n");
}
