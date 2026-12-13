import {
  DEFAULT_EXERCISE_SET_TYPE,
  formatExerciseSetTypeMarker,
  normalizeExerciseSetType,
  type ExerciseSetType,
} from "./setTypes.ts";

export type StrengthPrescriptionType = "reps" | "time";

/**
 * "8" → { min: 8, max: null }; "8-12", "8–12" or "8 to 12" → { min: 8, max: 12 }.
 * A range must climb ("12-8" and "8-8" are not ranges). Anything else is null.
 */
export function parseRepTargetText(raw: string): { min: number; max: number | null } | null {
  const text = raw.trim();
  const single = /^\d+$/.exec(text);
  if (single) {
    return { min: Number.parseInt(text, 10), max: null };
  }
  const range = /^(\d+)\s*(?:-|–|to)\s*(\d+)$/i.exec(text);
  if (!range) {
    return null;
  }
  const min = Number.parseInt(range[1], 10);
  const max = Number.parseInt(range[2], 10);
  return max > min && max <= 10000 ? { min, max } : null;
}

/** "8" or "8-12". */
export function formatRepTarget(reps: number, repsMax: number | null | undefined): string {
  return repsMax != null && repsMax > reps ? `${reps}-${repsMax}` : String(reps);
}
export type StrengthEffortType = "off" | "rpe" | "rir";

export interface ParsedStrengthSet {
  prescriptionType: StrengthPrescriptionType;
  reps: number;
  /** Top of a rep range ("8-12"), or null for a single target. */
  repsMax: number | null;
  repsText: string;
  weightText: string;
  effortType: StrengthEffortType;
  effortText: string;
  timeText: string;
  targetDurationSeconds: number | null;
  setType: ExerciseSetType;
}

export interface ParsedStrengthRow {
  lineIndex: number;
  rawLine: string;
  name: string;
  sets: ParsedStrengthSet[];
  restSeconds: number;
  notes: string;
}

export interface StrengthParserIssue {
  lineIndex: number;
  rawLine: string;
  message: string;
}

export interface ParsedStrengthProtocol {
  rows: ParsedStrengthRow[];
  issues: StrengthParserIssue[];
}

function formatDurationDigits(minutes: number, seconds: number): string {
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatDurationSeconds(totalSeconds: number): string {
  const normalized = Math.max(0, Math.trunc(totalSeconds));
  const minutes = Math.floor(normalized / 60);
  const seconds = normalized % 60;
  return formatDurationDigits(minutes, seconds);
}

function parseDurationSecondsInternal(
  raw: string,
  options: { allowPlainDigitsMmss: boolean },
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const minuteSecondMatch = trimmed.match(/^(\d+):(\d{1,2})$/);
  if (minuteSecondMatch) {
    const minutes = Number.parseInt(minuteSecondMatch[1], 10);
    const seconds = Number.parseInt(minuteSecondMatch[2], 10);
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) {
      return null;
    }
    return (minutes * 60) + seconds;
  }

  const secondMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)$/i);
  if (secondMatch) {
    const seconds = Number.parseFloat(secondMatch[1]);
    return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : null;
  }

  const minuteMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)$/i);
  if (minuteMatch) {
    const minutes = Number.parseFloat(minuteMatch[1]);
    return Number.isFinite(minutes) ? Math.max(0, Math.round(minutes * 60)) : null;
  }

  if (options.allowPlainDigitsMmss && /^\d{1,4}$/.test(trimmed)) {
    const secondDigits = trimmed.slice(-2);
    const minuteDigits = trimmed.slice(0, -2);
    const seconds = Number.parseInt(secondDigits, 10);
    const minutes = minuteDigits ? Number.parseInt(minuteDigits, 10) : 0;
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) {
      return null;
    }
    return (minutes * 60) + seconds;
  }

  return null;
}

export function parseDurationInputToSeconds(raw: string): number | null {
  return parseDurationSecondsInternal(raw, { allowPlainDigitsMmss: true });
}

export function parseProtocolDurationToSeconds(raw: string): number | null {
  return parseDurationSecondsInternal(raw, { allowPlainDigitsMmss: false });
}

export function normalizeDurationInputToProtocolText(raw: string): string | null {
  const seconds = parseDurationInputToSeconds(raw);
  return seconds == null ? null : formatDurationSeconds(seconds);
}

function parseSetPart(part: string): ParsedStrengthSet {
  let cleanPart = part.trim();
  let setType: ExerciseSetType = DEFAULT_EXERCISE_SET_TYPE;

  const setTypeMatch = cleanPart.match(/\((working set|warm-up|warmup|drop set|failure)\)\s*$/i);
  if (setTypeMatch) {
    setType = normalizeExerciseSetType(setTypeMatch[1]);
    cleanPart = cleanPart.slice(0, setTypeMatch.index).trim();
  }

  let effortType: StrengthEffortType = "off";
  let effortText = "";
  const effortMatch = cleanPart.match(/\b(RPE|RIR)\s*(\S+)\s*$/i);
  if (effortMatch) {
    effortType = effortMatch[1].trim().toLowerCase() as StrengthEffortType;
    effortText = effortMatch[2].trim();
    cleanPart = cleanPart.slice(0, effortMatch.index).trim();
  }

  cleanPart = cleanPart.replace(/\s*@\s*$/, "").trim();
  const atMatch = cleanPart.match(/^(.+?)\s*@\s*(.+)$/);
  const prescriptionText = (atMatch ? atMatch[1] : cleanPart).trim() || "10";
  const explicitDurationSeconds = parseProtocolDurationToSeconds(prescriptionText);

  if (explicitDurationSeconds != null) {
    return {
      prescriptionType: "time",
      reps: 0,
      repsMax: null,
      repsText: "",
      weightText: "",
      effortType: "off",
      effortText: "",
      timeText: formatDurationSeconds(explicitDurationSeconds),
      targetDurationSeconds: explicitDurationSeconds,
      setType,
    };
  }

  const repsText = prescriptionText;
  const weightText = (atMatch ? atMatch[2] : "").trim();

  return {
    prescriptionType: "reps",
    reps: Number.parseInt(repsText, 10) || 0,
    repsMax: parseRepTargetText(repsText)?.max ?? null,
    repsText,
    weightText,
    effortType,
    effortText,
    timeText: "",
    targetDurationSeconds: null,
    setType,
  };
}

function hasMixedEffortTargets(sets: ParsedStrengthSet[]): boolean {
  const effortTypes = new Set(
    sets
      .filter((set) => set.prescriptionType === "reps" && set.effortType !== "off")
      .map((set) => set.effortType),
  );
  return effortTypes.size > 1;
}

function buildParsedRow(
  lineIndex: number,
  rawLine: string,
  name: string,
  setParts: string[],
  restSeconds: number,
  notes: string,
): ParsedStrengthRow {
  const sets = setParts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => parseSetPart(part));

  return {
    lineIndex,
    rawLine,
    name: name.trim(),
    sets: sets.length > 0 ? sets : [parseSetPart("10")],
    restSeconds,
    notes: notes.trim(),
  };
}

export function parseStrengthProtocol(protocol: string): ParsedStrengthProtocol {
  if (!protocol.trim()) {
    return { rows: [], issues: [] };
  }

  const rows: ParsedStrengthRow[] = [];
  const issues: StrengthParserIssue[] = [];

  for (const [lineIndex, rawLine] of protocol.split("\n").entries()) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    const colonMatch = trimmed.match(/^(.+?):\s*(.+)$/);
    if (colonMatch) {
      const name = colonMatch[1].trim();
      let body = colonMatch[2].trim();
      let restSeconds = 90;
      let notes = "";

      const restMatch = body.match(/\[Rest:\s*(\d+)s\]/i);
      if (restMatch) {
        restSeconds = Number.parseInt(restMatch[1], 10) || 90;
        body = body.replace(restMatch[0], "").trim();
      }

      const notesMatch = body.match(/—\s*(.+)$/);
      if (notesMatch) {
        notes = notesMatch[1].trim();
        body = body.replace(notesMatch[0], "").trim();
      }

      body = body.replace(/,\s*$/, "").trim();
      const setParts = body.split(",").map((part) => part.trim()).filter(Boolean);

      if (!name || setParts.length === 0) {
        issues.push({
          lineIndex,
          rawLine,
          message: "Strength line must include an exercise name and at least one set.",
        });
        continue;
      }

      const row = buildParsedRow(lineIndex, rawLine, name, setParts, restSeconds, notes);
      if (hasMixedEffortTargets(row.sets)) {
        issues.push({
          lineIndex,
          rawLine,
          message: "Mixed RPE and RIR targets in one exercise row are not supported in the structured editor.",
        });
        continue;
      }

      rows.push(row);
      continue;
    }

    const compressedMatch = trimmed.match(
      /^(.+?)\s+(\d+[x×]\S+(?:\s*\+\s*\d+[x×]\S+)*)$/i,
    );
    if (compressedMatch) {
      const name = compressedMatch[1].trim();
      const groups = compressedMatch[2].split(/\s*\+\s*/);
      const setParts: string[] = [];

      for (const group of groups) {
        const groupMatch = group.match(/^(\d+)[x×]([^:]+)(?::(.+))?$/i);
        if (!groupMatch) {
          continue;
        }

        const count = Number.parseInt(groupMatch[1], 10) || 0;
        const repsText = groupMatch[2].trim();
        const intensity = (groupMatch[3] ?? "").trim();
        const setPart = [repsText, intensity].filter(Boolean).join(" ");

        for (let index = 0; index < count; index += 1) {
          setParts.push(setPart);
        }
      }

      if (!name || setParts.length === 0) {
        issues.push({
          lineIndex,
          rawLine,
          message: "Strength line uses an unsupported compressed format.",
        });
        continue;
      }

      const row = buildParsedRow(lineIndex, rawLine, name, setParts, 90, "");
      if (hasMixedEffortTargets(row.sets)) {
        issues.push({
          lineIndex,
          rawLine,
          message: "Mixed RPE and RIR targets in one exercise row are not supported in the structured editor.",
        });
        continue;
      }

      rows.push(row);
      continue;
    }

    issues.push({
      lineIndex,
      rawLine,
      message:
        "Unsupported strength line. Use \"Exercise: set, set [Rest: Xs]\" or the legacy compressed format.",
    });
  }

  return { rows, issues };
}

export function looksLikeStructuredExerciseProtocol(protocol: string): boolean {
  const parsed = parseStrengthProtocol(protocol);
  const nonEmptyLines = protocol
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (parsed.issues.length > 0 || parsed.rows.length === 0 || parsed.rows.length !== nonEmptyLines.length) {
    return false;
  }

  return parsed.rows.every((row) => {
    const name = row.name.trim().toLowerCase();
    if (["warmup", "work", "recovery", "cooldown"].includes(name)) {
      return false;
    }

    if (/\[Rest:\s*\d+s\]/i.test(row.rawLine)) {
      return true;
    }

    if (row.sets.length > 1) {
      return true;
    }

    return row.sets.some((set) => (
      set.prescriptionType === "time"
      || Boolean(set.weightText || set.effortText || set.setType !== "working set")
    ));
  });
}

export function serializeParsedStrengthRow(
  row: ParsedStrengthRow,
  overrideName?: string,
): string {
  const setText = row.sets
    .map((set) => {
      let part = set.prescriptionType === "time"
        ? (set.timeText || formatDurationSeconds(set.targetDurationSeconds ?? 0))
        : set.repsText;
      if (set.prescriptionType === "reps" && set.weightText) {
        part += ` @ ${set.weightText}`;
      }
      if (set.prescriptionType === "reps" && set.effortType !== "off" && set.effortText) {
        part += ` ${set.effortType.toUpperCase()} ${set.effortText}`;
      }
      part += formatExerciseSetTypeMarker(set.setType);
      return part;
    })
    .join(", ");

  let line = `${(overrideName ?? row.name).trim()}: ${setText}`;
  line += ` [Rest: ${row.restSeconds}s]`;
  if (row.notes) {
    line += ` — ${row.notes}`;
  }
  return line;
}

export function replaceStrengthProtocolLineName(
  protocol: string,
  lineIndex: number,
  nextName: string,
): string {
  const parsed = parseStrengthProtocol(protocol);
  const row = parsed.rows.find((entry) => entry.lineIndex === lineIndex);
  if (!row) {
    return protocol;
  }

  const lines = protocol.split("\n");
  lines[lineIndex] = serializeParsedStrengthRow(row, nextName);
  return lines.join("\n");
}
