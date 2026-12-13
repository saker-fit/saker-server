import { readAllRowsResponse } from '../data/pagination.ts';
import type { SupabaseClient } from "@supabase/supabase-js";

export type ApprovedExerciseSourceType = "official" | "user";

export interface ExerciseLabelParts {
  canonical_name: string;
  variation?: string | null;
  position?: string | null;
  grip?: string | null;
  equipment?: string | null;
}

export interface OfficialExerciseRow extends ExerciseLabelParts {
  id: string;
  slug?: string | null;
  search_aliases?: string[] | null;
  logged_metrics?: string[] | null;
}

export interface UserExerciseRow extends ExerciseLabelParts {
  id: string;
  slug?: string | null;
  logged_metrics?: string[] | null;
}

export interface ExerciseMatchIdentity extends ExerciseLabelParts {
  sourceType: ApprovedExerciseSourceType;
  sourceId: string;
  slug: string | null;
  displayLabel: string;
  equipmentLabel: string;
  deterministicLabel: string;
  loggedMetrics?: string[];
}

export interface ApprovedExerciseOption extends ExerciseMatchIdentity {
  exactImportKeys: string[];
  searchableText: string;
}

export interface ApprovedExerciseCatalog {
  options: ApprovedExerciseOption[];
  exactMatchIndex: Map<string, ApprovedExerciseLookupEntry[]>;
  optionByKey: Map<string, ApprovedExerciseOption>;
}

export interface ApprovedExerciseLookupEntry {
  option: ApprovedExerciseOption;
  matchedBy: "deterministic_label" | "display_label" | "official_alias";
}

export interface ApprovedExerciseResolution extends ExerciseMatchIdentity {
  status: "resolved";
  matchedBy: "deterministic_label" | "display_label" | "official_alias";
  matchedKey: string;
}

export interface ApprovedExerciseResolutionIssue {
  status: "unresolved_not_found" | "unresolved_ambiguous";
  matchedKey: string;
  matches: ApprovedExerciseOption[];
}

export interface ParsedExerciseSearchLabel {
  input: string;
  canonical_name: string;
  variation: string | null;
  position: string | null;
  grip: string | null;
  equipment: string | null;
}

type CatalogLike = ExerciseLabelParts & {
  id: string;
  slug?: string | null;
  search_aliases?: string[] | null;
  logged_metrics?: string[] | null;
};

const CURLY_SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B]/g;
const CURLY_DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F]/g;
const DASH_VARIANTS = /[\u2010\u2011\u2012\u2013\u2014\u2015]/g;
const DETERMINISTIC_SEPARATOR = /\s+[—–]\s+/;

const KNOWN_VARIATIONS = new Set([
  "assisted",
  "base",
  "box",
  "bulgarian split",
  "clean grip",
  "clean-grip",
  "close grip",
  "close-grip",
  "conventional",
  "decline",
  "deficit",
  "front",
  "goblet",
  "incline",
  "neutral grip",
  "neutral-grip",
  "pause",
  "pin",
  "reverse grip",
  "reverse-grip",
  "romanian",
  "single arm",
  "single-arm",
  "single leg",
  "single-leg",
  "snatch grip",
  "snatch-grip",
  "spoto",
  "sumo",
  "tempo",
  "weighted",
  "wide grip",
  "wide-grip",
  "zercher",
]);

const KNOWN_POSITIONS = new Set([
  "chest supported",
  "chest-supported",
  "half kneeling",
  "half-kneeling",
  "kneeling",
  "lying",
  "prone",
  "seated",
  "standing",
  "supine",
]);

const KNOWN_GRIPS = new Set([
  "mixed",
  "neutral",
  "overhand",
  "underhand",
]);

const KNOWN_EQUIPMENT = new Set([
  "bands",
  "barbell",
  "bodyweight",
  "cable",
  "cardio machine",
  "dumbbell",
  "ez bar",
  "kettlebell",
  "medicine ball",
  "other",
  "plate loaded machine",
  "plate-loaded machine",
  "sandbag",
  "selectorized machine",
  "smith machine",
  "trap bar",
]);

const DEFAULT_VARIATIONS = new Set(["base"]);
const DEFAULT_POSITIONS = new Set(["supine"]);
const DEFAULT_GRIPS = new Set(["neutral", "overhand"]);
const IMPLIED_GRIPS_BY_VARIATION = new Map<string, string>([
  ["reverse grip", "underhand"],
  ["neutral grip", "neutral"],
]);

function trimPart(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function formatDisplayPart(value: string | null | undefined): string | null {
  const trimmed = trimPart(value);
  if (!trimmed) {
    return null;
  }

  return trimmed.replace(/-/g, " ");
}

function dedupeStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      values
        .map((value) => value?.trim() ?? "")
        .filter((value) => value.length > 0),
    ),
  );
}

function normalizeLabelPrefix(value: string | null | undefined): string {
  return normalizeExerciseSearchText(value ?? "").replace(/-/g, " ");
}

function normalizeExerciseSearchText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(CURLY_SINGLE_QUOTES, "'")
    .replace(CURLY_DOUBLE_QUOTES, '"')
    .replace(DASH_VARIANTS, "-")
    .replace(/[()[\]{}]/g, " ")
    .replace(/[-/,:;+]/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function normalizeExerciseSearchTextLoose(value: string): string {
  return normalizeExerciseSearchText(value)
    .replace(/\bbase\b/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function tokenizeExerciseSearchText(value: string): string[] {
  return normalizeExerciseSearchTextLoose(value)
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

function isKnownDescriptor(value: string, knownValues: Set<string>): boolean {
  return knownValues.has(normalizeExerciseSearchText(value));
}

function normalizeVariationForComparison(value: string | null | undefined): string | null {
  const normalized = normalizeExerciseSearchText(value ?? "");
  if (!normalized || normalized === "base") {
    return null;
  }
  return normalized;
}

function isDefaultDescriptor(
  value: string | null | undefined,
  defaultValues: Set<string>,
): boolean {
  const normalized = normalizeExerciseSearchText(value ?? "");
  return normalized ? defaultValues.has(normalized) : false;
}

function containsDescriptorText(
  container: string | null | undefined,
  descriptor: string | null | undefined,
): boolean {
  const normalizedContainer = normalizeExerciseSearchText(container ?? "");
  const normalizedDescriptor = normalizeExerciseSearchText(descriptor ?? "");
  if (!normalizedContainer || !normalizedDescriptor) {
    return false;
  }

  return (
    normalizedContainer === normalizedDescriptor ||
    normalizedContainer.startsWith(`${normalizedDescriptor} `) ||
    normalizedContainer.endsWith(` ${normalizedDescriptor}`) ||
    normalizedContainer.includes(` ${normalizedDescriptor} `)
  );
}

function descriptorIsImpliedByContext(
  descriptor: string | null | undefined,
  contextValues: Array<string | null | undefined>,
): boolean {
  return contextValues.some((contextValue) =>
    containsDescriptorText(contextValue, descriptor),
  );
}

function gripIsImpliedByVariation(
  variation: string | null | undefined,
  grip: string | null | undefined,
): boolean {
  const normalizedVariation = normalizeExerciseSearchText(variation ?? "");
  const normalizedGrip = normalizeExerciseSearchText(grip ?? "");
  if (!normalizedVariation || !normalizedGrip) {
    return false;
  }

  return IMPLIED_GRIPS_BY_VARIATION.get(normalizedVariation) === normalizedGrip;
}

function descriptorMatches(
  queryValue: string | null | undefined,
  optionValue: string | null | undefined,
): boolean {
  const normalizedQuery = normalizeExerciseSearchText(queryValue ?? "");
  if (!normalizedQuery) {
    return true;
  }
  return normalizedQuery === normalizeExerciseSearchText(optionValue ?? "");
}

function variationMatches(
  queryValue: string | null | undefined,
  optionValue: string | null | undefined,
): boolean {
  const normalizedRawQuery = normalizeExerciseSearchText(queryValue ?? "");
  if (!normalizedRawQuery) {
    return true;
  }

  if (normalizedRawQuery === "base") {
    return normalizeVariationForComparison(optionValue) == null;
  }

  return normalizedRawQuery === normalizeVariationForComparison(optionValue);
}

function canonicalNameMatches(queryValue: string, optionValue: string): boolean {
  return normalizeExerciseSearchText(queryValue) === normalizeExerciseSearchText(optionValue);
}

function buildSearchableText(exactImportKeys: string[]): string {
  const searchParts: string[] = [];

  for (const key of exactImportKeys) {
    searchParts.push(key);
    searchParts.push(normalizeExerciseSearchText(key));
    searchParts.push(normalizeExerciseSearchTextLoose(key));
  }

  return dedupeStrings(searchParts).join("\n");
}

function extractParentheticalParts(input: string): string[] | null {
  const match = input.match(/^(.*)\(([^)]+)\)$/);
  if (!match) {
    return null;
  }

  return [match[1].trim(), match[2].trim()].filter((part) => part.length > 0);
}

export function parseExerciseSearchLabel(input: string): ParsedExerciseSearchLabel {
  const trimmed = input.trim();
  let parts = trimmed
    .split(DETERMINISTIC_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length <= 1) {
    parts = extractParentheticalParts(trimmed) ?? parts;
  }

  const canonical_name = parts[0] ?? trimmed;
  let variation: string | null = null;
  let position: string | null = null;
  let grip: string | null = null;
  let equipment: string | null = null;

  for (const part of parts.slice(1)) {
    if (!equipment && isKnownDescriptor(part, KNOWN_EQUIPMENT)) {
      equipment = part;
      continue;
    }

    if (!position && isKnownDescriptor(part, KNOWN_POSITIONS)) {
      position = part;
      continue;
    }

    if (!grip && isKnownDescriptor(part, KNOWN_GRIPS)) {
      grip = part;
      continue;
    }

    if (!variation) {
      variation = part;
      continue;
    }

    if (isKnownDescriptor(part, KNOWN_VARIATIONS)) {
      variation = part;
    }
  }

  return {
    input: trimmed,
    canonical_name,
    variation,
    position,
    grip,
    equipment,
  };
}

function optionMatchesParsedLabel(
  option: ApprovedExerciseOption,
  parsed: ParsedExerciseSearchLabel,
): boolean {
  if (!canonicalNameMatches(parsed.canonical_name, option.canonical_name)) {
    return false;
  }

  if (!variationMatches(parsed.variation, option.variation)) {
    return false;
  }

  if (!descriptorMatches(parsed.position, option.position)) {
    return false;
  }

  if (!descriptorMatches(parsed.grip, option.grip)) {
    return false;
  }

  if (!descriptorMatches(parsed.equipment, option.equipment)) {
    return false;
  }

  return true;
}

function buildOptionSearchTokens(option: ApprovedExerciseOption): Set<string> {
  return new Set(tokenizeExerciseSearchText(option.searchableText));
}

function compareSearchResults(
  left: {
    option: ApprovedExerciseOption;
    rank: number;
    overlap: number;
  },
  right: {
    option: ApprovedExerciseOption;
    rank: number;
    overlap: number;
  },
): number {
  if (left.rank !== right.rank) {
    return left.rank - right.rank;
  }

  if (left.overlap !== right.overlap) {
    return right.overlap - left.overlap;
  }

  if (left.option.sourceType !== right.option.sourceType) {
    return left.option.sourceType === "official" ? -1 : 1;
  }

  return (
    left.option.displayLabel.localeCompare(right.option.displayLabel) ||
    left.option.equipmentLabel.localeCompare(right.option.equipmentLabel) ||
    left.option.deterministicLabel.localeCompare(right.option.deterministicLabel)
  );
}

function getSearchRank(
  option: ApprovedExerciseOption,
  query: string,
  parsedQuery: ParsedExerciseSearchLabel,
  normalizedQuery: string,
  normalizedLooseQuery: string,
  queryTokens: string[],
): { rank: number; overlap: number } | null {
  const trimmedQuery = query.trim();
  const lowerQuery = trimmedQuery.toLowerCase();
  const optionTokens = buildOptionSearchTokens(option);
  const overlap = queryTokens.filter((token) => optionTokens.has(token)).length;
  const minimumOverlap = queryTokens.length <= 1 ? 1 : 2;
  let bestRank: number | null = null;

  for (const exactKey of option.exactImportKeys) {
    const exactLower = exactKey.toLowerCase();
    if (exactLower === lowerQuery) {
      bestRank = bestRank == null ? 0 : Math.min(bestRank, 0);
      continue;
    }

    const normalizedExactKey = normalizeExerciseSearchText(exactKey);
    if (normalizedExactKey === normalizedQuery) {
      bestRank = bestRank == null ? 1 : Math.min(bestRank, 1);
      continue;
    }

    const normalizedLooseExactKey = normalizeExerciseSearchTextLoose(exactKey);
    if (normalizedLooseExactKey === normalizedLooseQuery) {
      bestRank = bestRank == null ? 2 : Math.min(bestRank, 2);
      continue;
    }

    if (normalizedLooseQuery && normalizedLooseExactKey.includes(normalizedLooseQuery)) {
      bestRank = bestRank == null ? 5 : Math.min(bestRank, 5);
    }
  }

  if (parsedQuery.canonical_name && optionMatchesParsedLabel(option, parsedQuery)) {
    bestRank = bestRank == null ? 3 : Math.min(bestRank, 3);
  } else if (
    parsedQuery.canonical_name &&
    canonicalNameMatches(parsedQuery.canonical_name, option.canonical_name) &&
    descriptorMatches(parsedQuery.equipment, option.equipment)
  ) {
    bestRank = bestRank == null ? 4 : Math.min(bestRank, 4);
  }

  if (
    normalizedLooseQuery &&
    overlap >= minimumOverlap &&
    queryTokens.every((token) => optionTokens.has(token))
  ) {
    bestRank = bestRank == null ? 6 : Math.min(bestRank, 6);
  } else if (overlap >= minimumOverlap) {
    bestRank = bestRank == null ? 7 : Math.min(bestRank, 7);
  }

  if (bestRank == null) {
    return null;
  }

  return {
    rank: bestRank,
    overlap,
  };
}

export function formatExerciseDeterministicLabel(parts: ExerciseLabelParts): string {
  return dedupeStrings([
    parts.canonical_name,
    parts.variation,
    parts.position,
    parts.grip,
    parts.equipment,
  ]).join(" — ");
}

function formatExerciseLegacyDisplayLabel(parts: ExerciseLabelParts): string {
  const canonicalName = trimPart(parts.canonical_name) ?? "";
  const variation = formatDisplayPart(parts.variation);
  const position = formatDisplayPart(parts.position);
  const grip = formatDisplayPart(parts.grip);
  const equipment = trimPart(parts.equipment) ?? "";
  const displayDescriptors: string[] = [];

  if (variation && !isDefaultDescriptor(variation, DEFAULT_VARIATIONS)) {
    displayDescriptors.push(variation);
  }

  if (
    position &&
    !isDefaultDescriptor(position, DEFAULT_POSITIONS) &&
    !descriptorIsImpliedByContext(position, [canonicalName, variation])
  ) {
    displayDescriptors.push(position);
  }

  if (
    grip &&
    !isDefaultDescriptor(grip, DEFAULT_GRIPS) &&
    !gripIsImpliedByVariation(variation, grip) &&
    !descriptorIsImpliedByContext(grip, [canonicalName, variation])
  ) {
    displayDescriptors.push(grip);
  }

  const baseLabel = dedupeStrings([...displayDescriptors, canonicalName]).join(" ");
  return equipment ? `${baseLabel} (${equipment})` : baseLabel;
}

export function formatExerciseDisplayLabel(parts: ExerciseLabelParts): string {
  const canonicalName = trimPart(parts.canonical_name) ?? "";
  const variation = formatDisplayPart(parts.variation);
  if (!canonicalName) {
    return "";
  }

  if (!variation || isDefaultDescriptor(variation, DEFAULT_VARIATIONS)) {
    return canonicalName;
  }

  const normalizedCanonicalName = normalizeLabelPrefix(canonicalName);
  const normalizedVariation = normalizeLabelPrefix(variation);
  if (
    normalizedVariation &&
    (
      normalizedCanonicalName === normalizedVariation ||
      normalizedCanonicalName.startsWith(`${normalizedVariation} `)
    )
  ) {
    return canonicalName;
  }

  return `${variation} ${canonicalName}`.trim();
}

export function formatExerciseEquipmentLabel(parts: ExerciseLabelParts): string {
  return trimPart(parts.equipment) ?? "";
}

export function formatExerciseCombinedDisplayLabel(parts: ExerciseLabelParts): string {
  const displayLabel = formatExerciseDisplayLabel(parts);
  const equipmentLabel = formatExerciseEquipmentLabel(parts);
  return equipmentLabel ? `${displayLabel} (${equipmentLabel})` : displayLabel;
}

export function buildExerciseMatchIdentity(
  input: ExerciseMatchIdentity,
): ExerciseMatchIdentity {
  return {
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    slug: input.slug,
    displayLabel: input.displayLabel,
    equipmentLabel: input.equipmentLabel,
    deterministicLabel: input.deterministicLabel,
    loggedMetrics: [...(input.loggedMetrics ?? [])],
    canonical_name: input.canonical_name,
    variation: input.variation,
    position: input.position,
    grip: input.grip,
    equipment: input.equipment,
  };
}

function exerciseSourceMatches(
  left: Pick<ExerciseMatchIdentity, "sourceType" | "sourceId">,
  right: Pick<ExerciseMatchIdentity, "sourceType" | "sourceId">,
): boolean {
  return left.sourceType === right.sourceType && left.sourceId === right.sourceId;
}

function resolutionMatchesIdentity(
  resolution: ApprovedExerciseResolution | ApprovedExerciseResolutionIssue,
  identity: Pick<ExerciseMatchIdentity, "sourceType" | "sourceId">,
): resolution is ApprovedExerciseResolution {
  return resolution.status === "resolved" && exerciseSourceMatches(resolution, identity);
}

export function formatExerciseImportLabel(parts: ExerciseLabelParts): string {
  return formatExerciseDeterministicLabel(parts);
}

export function formatUserExerciseImportLabel(parts: ExerciseLabelParts): string {
  return formatExerciseDeterministicLabel(parts);
}

export function formatStableExerciseProtocolLabel(
  catalog: ApprovedExerciseCatalog,
  identity: ExerciseMatchIdentity,
): string {
  const displayLabel = identity.displayLabel.trim();
  if (displayLabel) {
    const resolution = resolveApprovedExerciseName(displayLabel, catalog);
    if (resolutionMatchesIdentity(resolution, identity)) {
      return displayLabel;
    }
  }

  const combinedLabel = formatExerciseCombinedDisplayLabel(identity).trim();
  if (combinedLabel) {
    const resolution = resolveApprovedExerciseName(combinedLabel, catalog);
    if (resolutionMatchesIdentity(resolution, identity)) {
      return combinedLabel;
    }
  }

  return identity.deterministicLabel.trim() || combinedLabel || displayLabel;
}

function buildOptionKey(sourceType: ApprovedExerciseSourceType, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

function buildExactImportKeys(option: ApprovedExerciseOption, aliases: string[] = []): string[] {
  return dedupeStrings([
    option.deterministicLabel,
    option.displayLabel,
    formatExerciseCombinedDisplayLabel(option),
    formatExerciseLegacyDisplayLabel(option),
    ...aliases,
  ]);
}

function buildApprovedOption(
  row: CatalogLike,
  sourceType: ApprovedExerciseSourceType,
): ApprovedExerciseOption {
  return {
    sourceType,
    sourceId: row.id,
    slug: trimPart(row.slug ?? null),
    canonical_name: row.canonical_name,
    variation: trimPart(row.variation),
    position: trimPart(row.position),
    grip: trimPart(row.grip),
    equipment: trimPart(row.equipment),
    displayLabel: formatExerciseDisplayLabel(row),
    equipmentLabel: formatExerciseEquipmentLabel(row),
    deterministicLabel: formatExerciseDeterministicLabel(row),
    loggedMetrics: [...(row.logged_metrics ?? [])],
    exactImportKeys: [],
    searchableText: "",
  };
}

export function buildApprovedExerciseCatalog(input: {
  officialExercises: OfficialExerciseRow[];
  userExercises: UserExerciseRow[];
}): ApprovedExerciseCatalog {
  const options: ApprovedExerciseOption[] = [];
  const exactMatchIndex = new Map<string, ApprovedExerciseLookupEntry[]>();
  const optionByKey = new Map<string, ApprovedExerciseOption>();

  const pushLookupEntry = (
    exactKey: string,
    entry: ApprovedExerciseLookupEntry,
  ) => {
    const existing = exactMatchIndex.get(exactKey) ?? [];
    if (
      existing.some(
        (current) =>
          current.option.sourceType === entry.option.sourceType &&
          current.option.sourceId === entry.option.sourceId &&
          current.matchedBy === entry.matchedBy,
      )
    ) {
      return;
    }
    exactMatchIndex.set(exactKey, [...existing, entry]);
  };

  for (const row of input.officialExercises) {
    const option = buildApprovedOption(row, "official");
    option.exactImportKeys = buildExactImportKeys(option, row.search_aliases ?? []);
    option.searchableText = buildSearchableText(option.exactImportKeys);
    options.push(option);
    optionByKey.set(buildOptionKey(option.sourceType, option.sourceId), option);
    const displayKeys = new Set([
      option.displayLabel,
      formatExerciseCombinedDisplayLabel(option),
      formatExerciseLegacyDisplayLabel(option),
    ]);

    for (const exactKey of option.exactImportKeys) {
      pushLookupEntry(exactKey, {
        option,
        matchedBy:
          exactKey === option.deterministicLabel
            ? "deterministic_label"
            : displayKeys.has(exactKey)
              ? "display_label"
            : "official_alias",
      });
    }
  }

  for (const row of input.userExercises) {
    const option = buildApprovedOption(row, "user");
    option.exactImportKeys = buildExactImportKeys(option);
    option.searchableText = buildSearchableText(option.exactImportKeys);
    options.push(option);
    optionByKey.set(buildOptionKey(option.sourceType, option.sourceId), option);
    const displayKeys = new Set([
      option.displayLabel,
      formatExerciseCombinedDisplayLabel(option),
      formatExerciseLegacyDisplayLabel(option),
    ]);

    for (const exactKey of option.exactImportKeys) {
      pushLookupEntry(exactKey, {
        option,
        matchedBy:
          exactKey === option.deterministicLabel
            ? "deterministic_label"
            : "display_label",
      });
    }
  }

  return {
    options: options.sort((left, right) =>
      left.displayLabel.localeCompare(right.displayLabel) ||
      left.equipmentLabel.localeCompare(right.equipmentLabel) ||
      left.deterministicLabel.localeCompare(right.deterministicLabel),
    ),
    exactMatchIndex,
    optionByKey,
  };
}

function uniqueResolvedOptions(entries: ApprovedExerciseLookupEntry[]): ApprovedExerciseOption[] {
  return Array.from(
    new Map(
      entries.map((entry) => [
        buildOptionKey(entry.option.sourceType, entry.option.sourceId),
        entry.option,
      ]),
    ).values(),
  );
}

export function resolveApprovedExerciseName(
  input: string,
  catalog: ApprovedExerciseCatalog,
): ApprovedExerciseResolution | ApprovedExerciseResolutionIssue {
  const matchedKey = input.trim();
  const entries = catalog.exactMatchIndex.get(matchedKey) ?? [];
  const matches = uniqueResolvedOptions(entries);

  if (matches.length === 0) {
    return {
      status: "unresolved_not_found",
      matchedKey,
      matches: [],
    };
  }

  if (matches.length > 1) {
    return {
      status: "unresolved_ambiguous",
      matchedKey,
      matches,
    };
  }

  const matchedEntry = entries.find(
    (entry) =>
      entry.option.sourceType === matches[0].sourceType &&
      entry.option.sourceId === matches[0].sourceId,
  );

  return {
    status: "resolved",
    ...buildExerciseMatchIdentity(matches[0]),
    matchedBy: matchedEntry?.matchedBy ?? "deterministic_label",
    matchedKey,
  };
}

export function searchApprovedExerciseOptions(
  options: ApprovedExerciseOption[],
  query: string,
): ApprovedExerciseOption[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return options;
  }

  const parsedQuery = parseExerciseSearchLabel(trimmed);
  const normalizedQuery = normalizeExerciseSearchText(trimmed);
  const normalizedLooseQuery = normalizeExerciseSearchTextLoose(trimmed);
  const queryTokens = tokenizeExerciseSearchText(trimmed);

  return options
    .map((option) => {
      const match = getSearchRank(
        option,
        trimmed,
        parsedQuery,
        normalizedQuery,
        normalizedLooseQuery,
        queryTokens,
      );

      return match ? { option, ...match } : null;
    })
    .filter((entry): entry is { option: ApprovedExerciseOption; rank: number; overlap: number } => entry != null)
    .sort(compareSearchResults)
    .map((entry) => entry.option);
}

export function findUniqueStructuredOfficialExerciseMatch(
  catalog: ApprovedExerciseCatalog,
  input: string,
): ApprovedExerciseOption | null {
  const parsed = parseExerciseSearchLabel(input);
  if (!parsed.canonical_name.trim()) {
    return null;
  }

  const matches = catalog.options.filter(
    (option) =>
      option.sourceType === "official" &&
      optionMatchesParsedLabel(option, parsed),
  );

  return matches.length === 1 ? matches[0] : null;
}

export function findApprovedExerciseOptionBySource(
  catalog: ApprovedExerciseCatalog,
  sourceType: ApprovedExerciseSourceType,
  sourceId: string,
): ApprovedExerciseOption | null {
  return catalog.optionByKey.get(buildOptionKey(sourceType, sourceId)) ?? null;
}

export function buildApprovedExercisePromptList(
  options: ApprovedExerciseOption[],
): string[] {
  return Array.from(new Set(options.map((option) => option.deterministicLabel))).sort(
    (left, right) => left.localeCompare(right),
  );
}

async function selectOfficialExercises(
  supabase: SupabaseClient,
): Promise<OfficialExerciseRow[]> {
  const withAliasesAndMetrics = await readAllRowsResponse(() => supabase
    .from("exercises")
    .select("id, slug, canonical_name, variation, position, grip, equipment, search_aliases, logged_metrics").order("id",{ascending:true}));

  if (!withAliasesAndMetrics.error) {
    return (withAliasesAndMetrics.data ?? []) as OfficialExerciseRow[];
  }

  const withAliases = await readAllRowsResponse(() => supabase
    .from("exercises")
    .select("id, slug, canonical_name, variation, position, grip, equipment, search_aliases").order("id",{ascending:true}));

  if (!withAliases.error) {
    return ((withAliases.data ?? []) as OfficialExerciseRow[]).map((row) => ({
      ...row,
      logged_metrics: [],
    }));
  }

  const withoutAliases = await readAllRowsResponse(() => supabase
    .from("exercises")
    .select("id, slug, canonical_name, variation, position, grip, equipment").order("id",{ascending:true}));

  if (withoutAliases.error) {
    throw withoutAliases.error;
  }

  return ((withoutAliases.data ?? []) as OfficialExerciseRow[]).map((row) => ({
    ...row,
    search_aliases: [],
    logged_metrics: [],
  }));
}

async function selectUserExercises(
  supabase: SupabaseClient,
  userId: string,
): Promise<UserExerciseRow[]> {
  const withMetrics = await readAllRowsResponse(() => supabase
    .from("user_exercises")
    .select("id, slug, canonical_name, variation, position, grip, equipment, logged_metrics")
    .eq("user_id", userId).order("id",{ascending:true}));

  if (!withMetrics.error) {
    return (withMetrics.data ?? []) as UserExerciseRow[];
  }

  const withoutMetrics = await readAllRowsResponse(() => supabase
    .from("user_exercises")
    .select("id, slug, canonical_name, variation, position, grip, equipment")
    .eq("user_id", userId).order("id",{ascending:true}));

  if (withoutMetrics.error) {
    throw withoutMetrics.error;
  }

  return ((withoutMetrics.data ?? []) as UserExerciseRow[]).map((row) => ({
    ...row,
    logged_metrics: [],
  }));
}

export async function loadApprovedExerciseCatalog(
  supabase: SupabaseClient,
  userId: string,
): Promise<ApprovedExerciseCatalog> {
  const [officialExercises, userExercises] = await Promise.all([
    selectOfficialExercises(supabase),
    selectUserExercises(supabase, userId),
  ]);

  return buildApprovedExerciseCatalog({
    officialExercises,
    userExercises,
  });
}
