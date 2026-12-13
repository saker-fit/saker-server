import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { computeCatalogSha256 } from '../lib/hevy/catalogSnapshot.ts';
import {
  auditHevyMappings,
  type HevyAuditSnapshot,
  type HevyReviewRow,
  type HevyTemplateInput,
} from '../lib/hevy/audit.ts';
import type { ExerciseCandidate, HevyExerciseMeta } from '../lib/hevy/types.ts';
import {
  HEVY_EXERCISE_RESOLUTION_MAP as CURRENT_HEVY_EXERCISE_RESOLUTION_MAP,
} from '../builder/hevyExerciseMap.ts';

type ParsedCatalogExercise = ExerciseCandidate;

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const DOWNLOADS_DIR = path.join(os.homedir(), 'Downloads');
const DEFAULT_HEVY_SOURCE = path.join(DOWNLOADS_DIR, 'hevyexercises.json');
const DEFAULT_CATALOG_SOURCE = fs.existsSync(path.join(DOWNLOADS_DIR, 'exercises_rows.csv'))
  ? path.join(DOWNLOADS_DIR, 'exercises_rows.csv')
  : path.join(DOWNLOADS_DIR, 'exercises_rows(2).sql');

const OUTPUTS = {
  mapFile: path.join(ROOT_DIR, 'builder/hevyExerciseMap.ts'),
  reviewCsv: path.join(ROOT_DIR, 'builder/hevy_match_review.csv'),
  ambiguousQueue: path.join(ROOT_DIR, 'builder/hevy_ambiguous_queue.json'),
  hevyFixture: path.join(ROOT_DIR, 'tests/hevy/fixtures/hevyExercises.json'),
  catalogFixture: path.join(ROOT_DIR, 'tests/hevy/fixtures/catalogExercises.json'),
  snapshotFixture: path.join(ROOT_DIR, 'tests/hevy/fixtures/hevyAuditSnapshot.json'),
  sentinelFixture: path.join(ROOT_DIR, 'tests/hevy/fixtures/hevyCatalogSentinels.json'),
};

function escapeTsString(value: string): string {
  return JSON.stringify(value);
}

function ensureParentDirectory(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function stripQuotes(value: string): string {
  return value.replace(/^"+|"+$/g, '');
}

function parseConcatenatedJsonObjects<T>(raw: string): T[] {
  const objects: T[] = [];
  let index = 0;

  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index])) index += 1;
    if (index >= raw.length) break;
    if (raw[index] !== '{') {
      throw new Error(`Expected JSON object at offset ${index}.`);
    }

    const start = index;
    let depth = 0;
    let inString = false;
    let escaping = false;

    while (index < raw.length) {
      const char = raw[index];
      if (inString) {
        if (escaping) {
          escaping = false;
        } else if (char === '\\') {
          escaping = true;
        } else if (char === '"') {
          inString = false;
        }
      } else if (char === '"') {
        inString = true;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          index += 1;
          break;
        }
      }
      index += 1;
    }

    objects.push(JSON.parse(raw.slice(start, index)) as T);
  }

  return objects;
}

function splitTopLevelSqlTuple(inner: string): string[] {
  const parts: string[] = [];
  let current = '';
  let squareDepth = 0;
  let parenDepth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];

    if (inSingleQuote) {
      current += char;
      if (char === "'" && inner[index + 1] === "'") {
        current += inner[index + 1];
        index += 1;
      } else if (char === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      current += char;
      if (char === '\\' && inner[index + 1]) {
        current += inner[index + 1];
        index += 1;
      } else if (char === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (char === "'") {
      inSingleQuote = true;
      current += char;
      continue;
    }

    if (char === '"') {
      inDoubleQuote = true;
      current += char;
      continue;
    }

    if (char === '[') {
      squareDepth += 1;
      current += char;
      continue;
    }

    if (char === ']') {
      squareDepth -= 1;
      current += char;
      continue;
    }

    if (char === '(') {
      parenDepth += 1;
      current += char;
      continue;
    }

    if (char === ')') {
      parenDepth -= 1;
      current += char;
      continue;
    }

    if (char === ',' && squareDepth === 0 && parenDepth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }

    current += char;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

function collectSqlRows(valuesSection: string): string[] {
  const rows: string[] = [];
  let current = '';
  let depth = 0;
  let squareDepth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let index = 0; index < valuesSection.length; index += 1) {
    const char = valuesSection[index];

    if (depth === 0 && /\s/.test(char)) {
      continue;
    }

    if (inSingleQuote) {
      current += char;
      if (char === "'" && valuesSection[index + 1] === "'") {
        current += valuesSection[index + 1];
        index += 1;
      } else if (char === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      current += char;
      if (char === '\\' && valuesSection[index + 1]) {
        current += valuesSection[index + 1];
        index += 1;
      } else if (char === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (char === "'") {
      inSingleQuote = true;
      current += char;
      continue;
    }

    if (char === '"') {
      inDoubleQuote = true;
      current += char;
      continue;
    }

    if (char === '[') {
      squareDepth += 1;
      current += char;
      continue;
    }

    if (char === ']') {
      squareDepth -= 1;
      current += char;
      continue;
    }

    if (char === '(') {
      depth += 1;
      current += char;
      continue;
    }

    if (char === ')') {
      depth -= 1;
      current += char;
      if (depth === 0 && squareDepth === 0) {
        rows.push(current.trim());
        current = '';
        while (valuesSection[index + 1] === ',' || /\s/.test(valuesSection[index + 1] ?? '')) {
          index += 1;
        }
      }
      continue;
    }

    if (depth > 0) {
      current += char;
    }
  }

  return rows;
}

function parseSqlString(token: string): string | null {
  if (token === 'null') return null;
  if (token.startsWith("'")) {
    return token.slice(1, -1).replace(/''/g, "'");
  }
  return token;
}

function parseSqlArray(token: string): string[] {
  const match = token.match(/^ARRAY\[(.*)\]$/s);
  if (!match) return [];

  const inner = match[1];
  const values: string[] = [];
  let current = '';
  let inDoubleQuote = false;

  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (inDoubleQuote) {
      if (char === '\\' && inner[index + 1]) {
        current += inner[index + 1];
        index += 1;
        continue;
      }
      if (char === '"') {
        values.push(current);
        current = '';
        inDoubleQuote = false;
        continue;
      }
      current += char;
      continue;
    }

    if (char === '"') {
      inDoubleQuote = true;
    }
  }

  return values;
}

function parseCatalogExercises(raw: string): ParsedCatalogExercise[] {
  const valuesKeyword = ') VALUES ';
  const valuesIndex = raw.indexOf(valuesKeyword);
  if (valuesIndex === -1) {
    throw new Error('Could not locate VALUES clause in catalog SQL dump.');
  }

  const columnStart = raw.indexOf('(');
  const columnEnd = valuesIndex;
  const rawColumns = raw.slice(columnStart + 1, columnEnd).trim();
  const columns = rawColumns.split(',').map((value) => stripQuotes(value.trim()));
  const columnIndex = new Map(columns.map((column, index) => [column, index]));

  const rows = collectSqlRows(raw.slice(valuesIndex + valuesKeyword.length).replace(/;\s*$/, ''));

  return rows.map((rowText) => {
    const tuple = splitTopLevelSqlTuple(rowText.slice(1, -1));

    const get = (columnName: string): string => {
      const index = columnIndex.get(columnName);
      if (index == null) {
        throw new Error(`Missing required catalog column "${columnName}".`);
      }
      return tuple[index] ?? 'null';
    };

    return {
      id: parseSqlString(get('id')) ?? '',
      canonical_name: parseSqlString(get('canonical_name')) ?? '',
      variation: parseSqlString(get('variation')),
      equipment: parseSqlString(get('equipment')) ?? '',
      search_aliases: parseSqlArray(get('search_aliases')),
      movement_pattern: parseSqlString(get('movement_pattern')),
    };
  });
}

function parseJsonStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry));
  }
  if (typeof value !== 'string' || value.trim() === '') {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry)) : [];
  } catch {
    return [];
  }
}

function parseCatalogExercisesFromCsv(raw: string): ParsedCatalogExercise[] {
  const workbook = XLSX.read(raw, { type: 'string' });
  const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
    raw: false,
    defval: '',
  });

  return rows.map((row) => ({
    id: String(row.id ?? ''),
    canonical_name: String(row.canonical_name ?? ''),
    variation: row.variation ? String(row.variation) : null,
    equipment: String(row.equipment ?? ''),
    search_aliases: parseJsonStringArray(row.search_aliases),
    movement_pattern: row.movement_pattern ? String(row.movement_pattern) : null,
  }));
}

function parseHevyTemplates(raw: string): HevyTemplateInput[] {
  const pages = parseConcatenatedJsonObjects<{
    exercise_templates: Array<{
      title: string;
      type: string;
      primary_muscle_group: string;
      secondary_muscle_groups: string[];
      equipment: string;
    }>;
  }>(raw);

  return pages
    .flatMap((page) => page.exercise_templates)
    .map((template) => ({
      title: template.title,
      meta: {
        type: template.type,
        primaryMuscleGroup: template.primary_muscle_group,
        secondaryMuscleGroups: template.secondary_muscle_groups,
        equipment: template.equipment,
      },
    }));
}

function formatHevyMetaMap(templates: HevyTemplateInput[]): string {
  const entries = [...templates]
    .sort((left, right) => left.title.localeCompare(right.title))
    .map(
      ({ title, meta }) =>
        `  ${escapeTsString(title)}: { type: ${escapeTsString(meta.type)}, primaryMuscleGroup: ${escapeTsString(meta.primaryMuscleGroup)}, equipment: ${escapeTsString(meta.equipment)}, secondaryMuscleGroups: ${JSON.stringify(meta.secondaryMuscleGroups ?? [])} },`,
    );

  return ['export const HEVY_EXERCISE_META: Record<string, HevyExerciseMeta> = {', ...entries, '};'].join('\n');
}

function formatResolutionMap(
  resolutions: Map<string, string | null>,
): string {
  const entries = [...resolutions.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([title, resolution]) =>
        `  ${escapeTsString(title)}: ${resolution ? escapeTsString(resolution) : 'null'},`,
    );

  return ['export const HEVY_EXERCISE_RESOLUTION_MAP: Record<string, string | null> = {', ...entries, '};'].join('\n');
}

function formatTsStringArray(
  constantName: string,
  values: string[],
): string {
  const entries = values
    .slice()
    .sort((left, right) => left.localeCompare(right))
    .map((value) => `  ${escapeTsString(value)},`);

  return [`export const ${constantName} = [`, ...entries, '] as const;'].join('\n');
}

function formatCsvCell(value: string | null): string {
  const normalized = value ?? '';
  if (/[",\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

function renderReviewCsv(
  catalogSha256: string,
  generatedAt: string,
  rows: HevyReviewRow[],
): string {
  const header = [
    `# generated_at=${generatedAt}`,
    `# catalog_sha256=${catalogSha256}`,
    'bucket,title,normalized_title,equipment_token,candidate_ids,candidate_labels,current_mapped_value,new_mapped_value,reason,current_map_regression',
  ];

  const body = rows
    .sort((left, right) => left.title.localeCompare(right.title))
    .map((row) =>
      [
        row.bucket,
        row.title,
        row.normalizedTitle,
        row.equipmentToken,
        row.candidateIds.join('|'),
        row.candidateLabels.join('|'),
        row.currentMappedValue,
        row.newMappedValue,
        row.reason,
        row.isCurrentMapRegression ? 'true' : 'false',
      ]
        .map(formatCsvCell)
        .join(','),
    );

  return [...header, ...body, ''].join('\n');
}

function renderGeneratedMapFile(input: {
  generatedAt: string;
  catalogSha256: string;
  sentinelIds: string[];
  snapshot: HevyAuditSnapshot;
  templates: HevyTemplateInput[];
  resolutions: Map<string, string | null>;
}): string {
  return `// Auto-generated by scripts/generate-hevy-artifacts.ts.
// Catalog SHA256: ${input.catalogSha256}
// Generated at: ${input.generatedAt}
// Regenerate after any catalog change or Hevy fixture change.
import type { HevyExerciseMeta } from '../lib/hevy/types.ts';
export const HEVY_EXERCISE_GENERATED_AT = ${escapeTsString(input.generatedAt)};
export const HEVY_EXERCISE_CATALOG_SHA256 = ${escapeTsString(input.catalogSha256)};
export const HEVY_EXERCISE_TITLE_BUCKET_COUNTS = ${JSON.stringify(input.snapshot.bucketCounts, null, 2)} as const;
export const HEVY_EXERCISE_CURRENT_MAP_REGRESSION_COUNT = ${input.snapshot.currentMapRegressionCount};

${formatTsStringArray('HEVY_EXERCISE_SENTINEL_UUIDS', input.sentinelIds)}

${formatHevyMetaMap(input.templates)}

${formatResolutionMap(input.resolutions)}
`;
}

async function main(): Promise<void> {
  const [hevyPath = DEFAULT_HEVY_SOURCE, catalogPath = DEFAULT_CATALOG_SOURCE] = process.argv.slice(2);

  const hevyRaw = fs.readFileSync(hevyPath, 'utf8');
  const catalogRaw = fs.readFileSync(catalogPath, 'utf8');

  const templates = parseHevyTemplates(hevyRaw);
  const catalogExercises = catalogPath.toLowerCase().endsWith('.csv')
    ? parseCatalogExercisesFromCsv(catalogRaw)
    : parseCatalogExercises(catalogRaw);
  const catalogSha256 = await computeCatalogSha256(catalogExercises);
  const generatedAt = new Date().toISOString();
  const audit = auditHevyMappings({
    templates,
    catalogExercises,
    currentResolutionMap: CURRENT_HEVY_EXERCISE_RESOLUTION_MAP,
    catalogSha256,
    generatedAt,
  });

  const mapFileContents = renderGeneratedMapFile({
    generatedAt,
    catalogSha256,
    sentinelIds: audit.sentinelIds,
    snapshot: audit.snapshot,
    templates,
    resolutions: audit.resolutions,
  });

  const reviewCsvContents = renderReviewCsv(catalogSha256, generatedAt, audit.reviewRows);

  for (const filePath of Object.values(OUTPUTS)) {
    ensureParentDirectory(filePath);
  }

  fs.writeFileSync(OUTPUTS.mapFile, mapFileContents);
  fs.writeFileSync(OUTPUTS.reviewCsv, reviewCsvContents);
  fs.writeFileSync(OUTPUTS.ambiguousQueue, JSON.stringify(audit.ambiguousQueue, null, 2));
  fs.writeFileSync(
    OUTPUTS.hevyFixture,
    JSON.stringify(
      templates.map((template) => ({ title: template.title, meta: template.meta })),
      null,
      2,
    ),
  );
  fs.writeFileSync(OUTPUTS.catalogFixture, JSON.stringify(catalogExercises, null, 2));
  fs.writeFileSync(OUTPUTS.snapshotFixture, JSON.stringify(audit.snapshot, null, 2));
  fs.writeFileSync(OUTPUTS.sentinelFixture, JSON.stringify(audit.sentinelIds, null, 2));

  console.log(
    JSON.stringify(
      {
        generatedAt,
        catalogSha256,
        hevyTitleCount: templates.length,
        catalogExerciseCount: catalogExercises.length,
        bucketCounts: audit.snapshot.bucketCounts,
        normalizedCollisionCount: audit.snapshot.normalizedCollisionCount,
        currentMapRegressionCount: audit.snapshot.currentMapRegressionCount,
      },
      null,
      2,
    ),
  );
}

await main();
