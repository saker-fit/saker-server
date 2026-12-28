#!/usr/bin/env node
// NUT-03b USDA FoodData Central importer (docs/nutrition/NUT-03_VERIFIED_FOOD_CATALOG.md section 3b).
//
// Reads the FDC JSON downloads for Foundation, SR Legacy and Survey (FNDDS) plus
// fdc_nutrient_map.json, and writes, to --out:
//   food_catalog.csv, food_catalog_portions.csv, nutrient_codes.csv  (psql \copy, see load_catalog.sql)
//   food_catalog_pack_v1.sqlite.gz + food_catalog_pack_v1.manifest.json  (device pack, NUT-03c)
//   import_report.md
//
// It reads only FDC files: never Open Food Facts or food_cache (ODbL isolation). It makes no
// network calls and no Supabase calls, so self-host can reuse it unchanged. Output is
// deterministic: the same inputs and arguments give byte-identical files on the same Node
// version (sorted rows, no wall-clock time; created_at comes from --pack-date).
//
// Usage (paths are the unzipped FDC JSON files; see docs/release/FOOD_CATALOG_RUNBOOK.md):
//   node --max-old-space-size=4096 scripts/catalog/import_fdc.mjs \
//     --foundation <foundation.json> --foundation-version 2026-10-29 \
//     --sr-legacy <sr_legacy.json> --sr-legacy-version 2018-04 \
//     --fndds <survey.json> --fndds-version 2024-10-31 \
//     --nutrient-csv <nutrient.csv> --pack-date 2026-11-08 --out <dir>
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

export const LICENSE = 'CC0-1.0';
export const ATTRIBUTION =
  'USDA FoodData Central (public domain, CC0 1.0). U.S. Department of Agriculture, Agricultural Research Service. fdc.nal.usda.gov';
export const PACK_FORMAT = 'food_catalog_pack_v1';
export const ML_PER_UNIT = Object.freeze({
  ml: 1,
  cup: 236.588,
  tbsp: 14.787,
  tsp: 4.929,
  fl_oz: 29.574,
});
export const DENSITY_MIN = 0.2;
export const DENSITY_MAX = 3.0;
export const MAX_GRAM_WEIGHT = 5000;

// FDC JSON root key -> catalog data_type and display label.
export const DATASETS = Object.freeze({
  FoundationFoods: {
    flag: 'foundation',
    dataType: 'foundation',
    label: 'Foundation',
  },
  SRLegacyFoods: {
    flag: 'sr-legacy',
    dataType: 'sr_legacy',
    label: 'SR Legacy',
  },
  SurveyFoods: { flag: 'fndds', dataType: 'survey_fndds', label: 'FNDDS' },
});

const here = dirname(fileURLToPath(import.meta.url));
export const defaultMapPath = join(here, 'fdc_nutrient_map.json');

// ---------------------------------------------------------------------------
// Text normalisation and aliases

/** Lower-case ASCII words: accents folded, punctuation stripped, whitespace collapsed. */
export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const SURVEY_QUALIFIERS = [
  /^nfs$/,
  /^ns$/,
  /^ns as to\b/,
  /\bfrom fast food\b/,
  /^fast food$/,
  /\brestaurant\b/,
];

export function isSurveyQualifier(segment) {
  return SURVEY_QUALIFIERS.some((pattern) => pattern.test(segment));
}

/**
 * FNDDS survey names ("Egg, whole, fried, NFS") -> aliases. The first comma segment is the
 * core noun phrase; survey qualifiers are dropped; up to three short descriptors are kept in
 * both natural ("whole fried egg") and catalog ("egg whole fried") order. The original name
 * stays the display name, so aliases equal to it are omitted.
 */
export function surveyAliases(name) {
  const segments = String(name).split(',').map(normalizeText).filter(Boolean);
  if (segments.length === 0) return [];
  const [core, ...rest] = segments;
  if (isSurveyQualifier(core)) return [];
  const descriptors = rest
    .filter(
      (segment) =>
        !isSurveyQualifier(segment) && segment.split(' ').length <= 4,
    )
    .slice(0, 3);
  const aliases =
    descriptors.length === 0
      ? [core]
      : [
          `${descriptors.join(' ')} ${core}`,
          `${core} ${descriptors.join(' ')}`,
        ];
  const normalizedName = normalizeText(name);
  return [...new Set(aliases)].filter((alias) => alias !== normalizedName);
}

export function searchTextFor(name, aliases) {
  return normalizeText([name, ...aliases].join(' ')).slice(0, 1000);
}

// ---------------------------------------------------------------------------
// Portions and density

const UNIT_PATTERNS = [
  [/^(fl\.? ?oz\.?|fluid ounces?)(?=\W|$)/, 'fl_oz'],
  [/^(cups?|c)(?=\W|$)/, 'cup'],
  [/^(tablespoons?|tbsps?|tbs)(?=\W|$)/, 'tbsp'],
  [/^(teaspoons?|tsps?)(?=\W|$)/, 'tsp'],
  [/^(milliliters?|millilitres?|ml)(?=\W|$)/, 'ml'],
  [/^(liters?|litres?|l)(?=\W|$)/, 'l'],
  [/^(quarts?|qt)(?=\W|$)/, 'quart'],
  [/^(pints?|pt)(?=\W|$)/, 'pint'],
  [/^(gallons?|gal)(?=\W|$)/, 'gallon'],
  [/^(ounces?|oz)(?=\W|$)/, 'oz'],
  [/^(pounds?|lbs?)(?=\W|$)/, 'lb'],
  [/^(grams?|g)(?=\W|$)/, 'g'],
  [/^(slices?)(?=\W|$)/, 'slice'],
  [/^(servings?|quantity not specified|racc)(?=\W|$)/, 'serving'],
  [/^(pieces?|each|items?|units?|whole)(?=\W|$)/, 'piece'],
];

const AMOUNT =
  /^(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?(?=\s|$)|^(\d+)\/(\d+)(?=\s|$)/;

/** "1 1/2 cups" -> { amount: 1.5, rest: "cups" }; no leading number -> amount null. */
export function leadingAmount(text) {
  const value = String(text ?? '').trim();
  const match = AMOUNT.exec(value);
  if (match === null) return { amount: null, rest: value };
  let amount;
  if (match[4] !== undefined) {
    amount = Number(match[4]) / Number(match[5]);
  } else {
    amount = Number(match[1]);
    if (match[2] !== undefined) amount += Number(match[2]) / Number(match[3]);
  }
  return { amount, rest: value.slice(match[0].length).trim() };
}

function cleanModifier(value) {
  const cleaned = String(value ?? '')
    .replace(/^[\s,;:-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length === 0 ? null : cleaned.slice(0, 200);
}

/** Unit phrase ("cup, chopped", "large", "biscuit") -> normalized unit and modifier. */
export function classifyUnit(text) {
  const value = String(text ?? '').trim();
  const lower = value.toLowerCase();
  for (const [pattern, unit] of UNIT_PATTERNS) {
    const match = pattern.exec(lower);
    if (match !== null) {
      return { unit, modifier: cleanModifier(value.slice(match[0].length)) };
    }
  }
  // Size words ("large") and count nouns ("biscuit", "stalk") are pieces; the phrase stays
  // as the modifier so the display text is not lost.
  return { unit: 'piece', modifier: cleanModifier(value) };
}

export function formatAmount(amount) {
  return String(Number(amount.toFixed(3)));
}

/**
 * One FDC foodPortions entry -> catalog portion, or { error } when it cannot be used.
 * Foundation names the unit in measureUnit; SR Legacy and FNDDS use measureUnit
 * "undetermined" and carry the unit in modifier (SR) or portionDescription (FNDDS).
 */
export function parsePortion(raw, dataType, fdcId, index) {
  const gramWeight = Number(raw?.gramWeight);
  if (
    !Number.isFinite(gramWeight) ||
    gramWeight <= 0 ||
    gramWeight > MAX_GRAM_WEIGHT
  ) {
    return { error: 'gram_weight_out_of_range' };
  }
  const measureName = String(raw?.measureUnit?.name ?? '').trim();
  const undetermined =
    measureName === '' || measureName.toLowerCase() === 'undetermined';
  const rawModifier = String(raw?.modifier ?? '').trim();
  const usableModifier = /^\d+$/.test(rawModifier) ? '' : rawModifier; // FNDDS modifier codes
  let amount;
  let unitText;
  let description;
  let extraModifier = null;
  if (
    dataType === 'survey_fndds' &&
    String(raw?.portionDescription ?? '').trim() !== ''
  ) {
    const portionDescription = String(raw.portionDescription).trim();
    const parsed = leadingAmount(portionDescription);
    amount = parsed.amount ?? Number(raw?.amount ?? 1);
    unitText = parsed.rest === '' ? portionDescription : parsed.rest;
    description = portionDescription;
  } else if (undetermined) {
    amount = Number(raw?.amount ?? 1);
    unitText =
      usableModifier === ''
        ? String(raw?.portionDescription ?? '')
        : usableModifier;
    description = `${formatAmount(amount)} ${unitText}`.trim();
  } else {
    amount = Number(raw?.amount ?? raw?.value ?? 1);
    unitText = measureName;
    extraModifier = cleanModifier(usableModifier);
    description = `${formatAmount(amount)} ${measureName}${extraModifier ? `, ${extraModifier}` : ''}`;
  }
  if (!Number.isFinite(amount) || amount <= 0)
    return { error: 'amount_out_of_range' };
  if (String(unitText).trim() === '') return { error: 'unit_missing' };
  let { unit, modifier } = classifyUnit(unitText);
  if (extraModifier !== null)
    modifier = modifier ? `${modifier}, ${extraModifier}` : extraModifier;
  // Larger US/metric volumes become the base volume units so density sees them.
  const scale = {
    l: ['ml', 1000],
    quart: ['cup', 4],
    pint: ['cup', 2],
    gallon: ['cup', 16],
  }[unit];
  if (scale !== undefined) {
    unit = scale[0];
    amount *= scale[1];
  }
  const id = Number(raw?.id);
  const synthesized = !(Number.isSafeInteger(id) && id > 0);
  return {
    portion: {
      portion_id: synthesized ? -(fdcId * 100 + index + 1) : id,
      catalog_id: `fdc:${fdcId}`,
      seq: Number.isSafeInteger(Number(raw?.sequenceNumber))
        ? Number(raw.sequenceNumber)
        : index + 1,
      amount: Number(amount.toFixed(6)),
      unit,
      modifier,
      description: description.replace(/\s+/g, ' ').slice(0, 200),
      gram_weight: gramWeight,
    },
    synthesized,
  };
}

/** Median g/ml across volume portions, ignoring values outside 0.2-3.0; null when none. */
export function deriveDensity(portions) {
  const values = [];
  let rejected = 0;
  for (const portion of portions) {
    const mlPer = ML_PER_UNIT[portion.unit];
    if (mlPer === undefined) continue;
    const density = portion.gram_weight / (portion.amount * mlPer);
    if (density >= DENSITY_MIN && density <= DENSITY_MAX) values.push(density);
    else rejected += 1;
  }
  if (values.length === 0) return { density: null, samples: 0, rejected };
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 1
      ? values[middle]
      : (values[middle - 1] + values[middle]) / 2;
  return {
    density: Number(median.toFixed(4)),
    samples: values.length,
    rejected,
  };
}

// ---------------------------------------------------------------------------
// Nutrients

export function normalizeUnitName(unit) {
  const lower = String(unit ?? '')
    .trim()
    .toLowerCase();
  if (['ug', 'µg', 'μg', 'mcg'].includes(lower)) return 'ug';
  return lower;
}

export function roundValue(value) {
  return Number(value.toPrecision(6));
}

export function compileMap(map) {
  const factors = map.units;
  const entries = map.nutrients.map((entry) => ({
    key: entry.column,
    label: entry.label,
    unit: entry.unit,
    storageUnit: factors[entry.unit].storage_unit,
    sources: entry.sources.map((source) => ({
      id: source.id,
      unit: source.unit,
      factor: factors[source.unit].factor,
    })),
    atwater: entry.atwater_fallback === true,
    derivedSum: entry.derived_sum ?? null,
    rda: entry.rda ?? null,
  }));
  const units = new Map();
  for (const entry of entries)
    for (const source of entry.sources) units.set(source.id, source.unit);
  return { entries, units };
}

/**
 * FDC foodNutrients -> { nutrients (per 100 g, Saker keys, map order), atwater }.
 * Missing nutrients are omitted (never 0). A mapped id whose unit differs from the map is
 * FDC drift and throws.
 */
export function mapNutrients(foodNutrients, compiled, report, fdcId) {
  const amounts = new Map();
  for (const item of foodNutrients ?? []) {
    const id = Number(item?.nutrient?.id ?? item?.nutrientId);
    const amount = Number(item?.amount);
    if (
      !Number.isSafeInteger(id) ||
      item?.amount === undefined ||
      item?.amount === null ||
      !Number.isFinite(amount)
    )
      continue;
    const expected = compiled.units.get(id);
    if (expected === undefined) {
      const name = String(item?.nutrient?.name ?? item?.nutrientName ?? '');
      const seen = report.unmapped.get(id) ?? { name, count: 0 };
      seen.count += 1;
      report.unmapped.set(id, seen);
      continue;
    }
    const unit = normalizeUnitName(item?.nutrient?.unitName ?? item?.unitName);
    if (unit !== expected) {
      throw new Error(
        `FDC unit drift: nutrient ${id} on food ${fdcId} is "${unit}", the map expects "${expected}".`,
      );
    }
    if (amount < 0) {
      report.negativeValues += 1;
      continue;
    }
    if (!amounts.has(id)) amounts.set(id, amount);
  }
  const nutrients = {};
  for (const entry of compiled.entries) {
    if (entry.derivedSum !== null) {
      const parts = entry.derivedSum.map((key) => nutrients[key]);
      if (parts.every((part) => part !== undefined)) {
        nutrients[entry.key] = roundValue(
          parts.reduce((sum, part) => sum + part, 0),
        );
      }
      continue;
    }
    const source = entry.sources.find((candidate) => amounts.has(candidate.id));
    if (source !== undefined)
      nutrients[entry.key] = roundValue(amounts.get(source.id) * source.factor);
  }
  let atwater = false;
  if (nutrients.calories === undefined) {
    const { protein_g: protein, fat_g: fat, carbs_g: carbs } = nutrients;
    if (protein !== undefined && fat !== undefined && carbs !== undefined) {
      atwater = true;
      // Insert in map order so the object key order stays deterministic.
      const ordered = {
        calories: roundValue(4 * protein + 9 * fat + 4 * carbs),
      };
      for (const [key, value] of Object.entries(nutrients))
        ordered[key] = value;
      return { nutrients: ordered, atwater };
    }
  }
  return { nutrients, atwater };
}

// ---------------------------------------------------------------------------
// nutrient.csv coverage

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const value = text.replace(/^﻿/, '');
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (quoted) {
      if (char === '"' && value[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && value[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Every mapped FDC id must exist in nutrient.csv with the unit the map expects. */
export function verifyAgainstNutrientCsv(map, csvText) {
  const [header, ...rows] = parseCsv(csvText);
  const idColumn = header.indexOf('id');
  const unitColumn = header.indexOf('unit_name');
  if (idColumn < 0 || unitColumn < 0)
    throw new Error('nutrient.csv must have id and unit_name columns.');
  const units = new Map(
    rows.map((row) => [
      Number(row[idColumn]),
      normalizeUnitName(row[unitColumn]),
    ]),
  );
  const problems = [];
  for (const entry of map.nutrients) {
    for (const source of entry.sources) {
      const actual = units.get(source.id);
      if (actual === undefined)
        problems.push(
          `${entry.column}: FDC nutrient ${source.id} is not in nutrient.csv`,
        );
      else if (actual !== source.unit) {
        problems.push(
          `${entry.column}: FDC nutrient ${source.id} is ${actual} in nutrient.csv, the map expects ${source.unit}`,
        );
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Build

function newReport() {
  return {
    perType: new Map(),
    unmapped: new Map(),
    atwater: [],
    noEnergy: [],
    skippedFoods: [],
    densityDerived: 0,
    densityRejectedPortions: 0,
    droppedPortions: new Map(),
    synthesizedPortionIds: 0,
    negativeValues: 0,
    aliasCollisions: [],
  };
}

function categoryOf(food) {
  const value =
    food?.foodCategory?.description ??
    food?.wweiaFoodCategory?.wweiaFoodCategoryDescription ??
    null;
  if (value === null || String(value).trim() === '') return null;
  return String(value).trim().slice(0, 200);
}

/**
 * FDC portion ids that more than one food carries. A portion belongs to one
 * food, so such an id is a data error in the download (FNDDS 2024-10-31 gives
 * id 312548, a 248 g "Quantity not specified", to 40 "as ingredient" foods);
 * the importer drops it from every food that has it and counts it in the
 * report rather than guess which food it belongs to.
 */
export function sharedFdcPortionIds(inputs) {
  const owners = new Map();
  for (const input of inputs) {
    for (const key of Object.keys(input.json ?? {})) {
      if (!(key in DATASETS) || !Array.isArray(input.json[key])) continue;
      for (const food of input.json[key]) {
        for (const portion of food?.foodPortions ?? []) {
          const id = Number(portion?.id);
          if (!Number.isSafeInteger(id) || id <= 0) continue;
          const seen = owners.get(id);
          if (seen === undefined) owners.set(id, food?.fdcId);
          else if (seen !== food?.fdcId) owners.set(id, null);
        }
      }
    }
  }
  return new Set(
    [...owners.entries()].filter(([, owner]) => owner === null).map(([id]) => id),
  );
}

/**
 * inputs: [{ json, version }] where json is a parsed FDC download. Returns sorted foods
 * (each with its portions), sorted portions, nutrient codes and the report.
 */
export function buildCatalog(inputs, map) {
  const compiled = compileMap(map);
  const report = newReport();
  const foods = [];
  const seenFdc = new Set();
  const sourceVersions = [];
  const sharedPortionIds = sharedFdcPortionIds(inputs);
  for (const input of inputs) {
    const rootKeys = Object.keys(input.json ?? {}).filter(
      (key) => key in DATASETS,
    );
    if (rootKeys.length !== 1)
      throw new Error(
        'Each input must be one FDC JSON download (Foundation, SR Legacy or Survey).',
      );
    const dataset = DATASETS[rootKeys[0]];
    if (input.flag !== undefined && input.flag !== dataset.flag) {
      throw new Error(`--${input.flag} was given a ${dataset.label} file.`);
    }
    const sourceVersion = `FDC ${dataset.label} ${input.version}`;
    sourceVersions.push(sourceVersion);
    const counts = { foods: 0, portions: 0, skipped: 0 };
    report.perType.set(dataset.dataType, counts);
    for (const raw of input.json[rootKeys[0]]) {
      const fdcId = Number(raw?.fdcId);
      if (!Number.isSafeInteger(fdcId) || fdcId <= 0)
        throw new Error('FDC food without a valid fdcId.');
      if (seenFdc.has(fdcId))
        throw new Error(`Duplicate fdcId ${fdcId} across inputs.`);
      seenFdc.add(fdcId);
      const name = String(raw?.description ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      if (name.length === 0 || name.length > 300) {
        report.skippedFoods.push({ fdcId, reason: 'name_length' });
        counts.skipped += 1;
        continue;
      }
      const { nutrients, atwater } = mapNutrients(
        raw.foodNutrients,
        compiled,
        report,
        fdcId,
      );
      if (Object.keys(nutrients).length === 0) {
        report.skippedFoods.push({ fdcId, reason: 'no_mapped_nutrients' });
        counts.skipped += 1;
        continue;
      }
      if (atwater) report.atwater.push(fdcId);
      if (nutrients.calories === undefined) report.noEnergy.push(fdcId);
      const portions = [];
      (raw.foodPortions ?? []).forEach((portionRaw, index) => {
        if (sharedPortionIds.has(Number(portionRaw?.id))) {
          const reason = 'portion_id_shared_by_several_foods';
          report.droppedPortions.set(
            reason,
            (report.droppedPortions.get(reason) ?? 0) + 1,
          );
          return;
        }
        const parsed = parsePortion(portionRaw, dataset.dataType, fdcId, index);
        if (parsed.error !== undefined) {
          report.droppedPortions.set(
            parsed.error,
            (report.droppedPortions.get(parsed.error) ?? 0) + 1,
          );
          return;
        }
        if (parsed.synthesized) report.synthesizedPortionIds += 1;
        portions.push(parsed.portion);
      });
      portions.sort((a, b) => a.seq - b.seq || a.portion_id - b.portion_id);
      const density = deriveDensity(portions);
      if (density.density !== null) report.densityDerived += 1;
      report.densityRejectedPortions += density.rejected;
      const aliases =
        dataset.dataType === 'survey_fndds' ? surveyAliases(name) : [];
      counts.foods += 1;
      counts.portions += portions.length;
      foods.push({
        catalog_id: `fdc:${fdcId}`,
        fdc_id: fdcId,
        data_type: dataset.dataType,
        name,
        category: categoryOf(raw),
        aliases,
        search_text: searchTextFor(name, aliases),
        nutrients,
        default_portion_id: portions.length > 0 ? portions[0].portion_id : null,
        density_g_per_ml: density.density,
        source_version: sourceVersion,
        license: LICENSE,
        portions,
      });
    }
  }
  foods.sort((a, b) => a.fdc_id - b.fdc_id);
  const portions = foods.flatMap((food) => food.portions);
  const portionIds = new Set();
  for (const portion of portions) {
    if (portionIds.has(portion.portion_id))
      throw new Error(`Duplicate FDC portion id ${portion.portion_id}.`);
    portionIds.add(portion.portion_id);
  }
  const aliasOwners = new Map();
  for (const food of foods) {
    for (const alias of food.aliases) {
      const owners = aliasOwners.get(alias) ?? [];
      owners.push(food.catalog_id);
      aliasOwners.set(alias, owners);
    }
  }
  report.aliasCollisions = [...aliasOwners.entries()]
    .filter(([, owners]) => owners.length > 1)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const nutrientCodes = compiled.entries.map((entry) => ({
    key: entry.key,
    label: entry.label,
    unit: entry.unit,
    storage_unit: entry.storageUnit,
    fdc_nutrient_ids: entry.sources.map((source) => source.id),
    rda: entry.rda,
  }));
  return { foods, portions, nutrientCodes, report, sourceVersions };
}

// ---------------------------------------------------------------------------
// Output

function csvText(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

/** NULL is an unquoted empty field; every string is quoted, so '' stays ''. */
export function csvField(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return csvText(
      `{${value.map((item) => (typeof item === 'number' ? String(item) : `"${String(item).replace(/[\\"]/g, '\\$&')}"`)).join(',')}}`,
    );
  }
  if (typeof value === 'object') return csvText(JSON.stringify(value));
  return csvText(value);
}

export function toCsv(columns, rows) {
  const lines = [columns.join(',')];
  for (const row of rows)
    lines.push(columns.map((column) => csvField(row[column])).join(','));
  return `${lines.join('\n')}\n`;
}

export const CATALOG_COLUMNS = [
  'catalog_id',
  'fdc_id',
  'data_type',
  'name',
  'category',
  'aliases',
  'search_text',
  'nutrients',
  'default_portion_id',
  'density_g_per_ml',
  'source_version',
  'license',
];
export const PORTION_COLUMNS = [
  'portion_id',
  'catalog_id',
  'seq',
  'amount',
  'unit',
  'modifier',
  'description',
  'gram_weight',
];
export const NUTRIENT_CODE_COLUMNS = [
  'key',
  'label',
  'unit',
  'storage_unit',
  'fdc_nutrient_ids',
  'rda',
];

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Device pack (NUT-03c): SQLite with FTS5 trigram search, gzip with a fixed header. */
export async function buildPack(build, { packDate, path }) {
  const { DatabaseSync } = await import('node:sqlite');
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA page_size = 4096;
      PRAGMA journal_mode = OFF;
      CREATE TABLE pack_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE catalog_foods (
        catalog_id TEXT PRIMARY KEY, fdc_id INTEGER UNIQUE, data_type TEXT NOT NULL, name TEXT NOT NULL,
        category TEXT, aliases TEXT NOT NULL, search_text TEXT NOT NULL, nutrients TEXT NOT NULL,
        default_portion_id INTEGER, density_g_per_ml REAL, source_version TEXT NOT NULL, license TEXT NOT NULL);
      CREATE TABLE catalog_portions (
        portion_id INTEGER PRIMARY KEY, catalog_id TEXT NOT NULL REFERENCES catalog_foods(catalog_id),
        seq INTEGER NOT NULL, amount REAL NOT NULL, unit TEXT NOT NULL, modifier TEXT,
        description TEXT NOT NULL, gram_weight REAL NOT NULL);
      CREATE INDEX catalog_portions_catalog_idx ON catalog_portions (catalog_id, seq);
      CREATE VIRTUAL TABLE catalog_fts USING fts5(catalog_id UNINDEXED, search_text, tokenize = 'trigram');
    `);
    db.exec('BEGIN');
    const meta = db.prepare('INSERT INTO pack_meta (key, value) VALUES (?, ?)');
    for (const [key, value] of [
      ['format', PACK_FORMAT],
      ['version', `fdc-${packDate}`],
      ['created_at', `${packDate}T00:00:00Z`],
      ['source_versions', JSON.stringify(build.sourceVersions)],
      ['food_count', String(build.foods.length)],
      ['portion_count', String(build.portions.length)],
      ['license', LICENSE],
      ['attribution', ATTRIBUTION],
    ])
      meta.run(key, value);
    const food = db.prepare(
      `INSERT INTO catalog_foods VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const fts = db.prepare(
      'INSERT INTO catalog_fts (catalog_id, search_text) VALUES (?, ?)',
    );
    for (const item of build.foods) {
      food.run(
        item.catalog_id,
        item.fdc_id,
        item.data_type,
        item.name,
        item.category,
        JSON.stringify(item.aliases),
        item.search_text,
        JSON.stringify(item.nutrients),
        item.default_portion_id,
        item.density_g_per_ml,
        item.source_version,
        item.license,
      );
      fts.run(item.catalog_id, item.search_text);
    }
    const portion = db.prepare(
      'INSERT INTO catalog_portions VALUES (?,?,?,?,?,?,?,?)',
    );
    for (const item of build.portions) {
      portion.run(
        item.portion_id,
        item.catalog_id,
        item.seq,
        item.amount,
        item.unit,
        item.modifier,
        item.description,
        item.gram_weight,
      );
    }
    db.exec('COMMIT');
    db.exec("INSERT INTO catalog_fts (catalog_fts) VALUES ('optimize')");
    db.exec('VACUUM');
  } finally {
    db.close();
  }
  const raw = readFileSync(path);
  rmSync(path, { force: true });
  const gz = gzipSync(raw, { level: 9 });
  gz[9] = 0xff; // gzip OS byte "unknown": identical output on every platform (mtime is already 0)
  return gz;
}

export function renderReport(build, outputs) {
  const { report } = build;
  const lines = ['# FDC import report', ''];
  lines.push(`Sources: ${build.sourceVersions.join('; ')}`, '');
  lines.push(
    '| Data type | Foods | Portions | Skipped |',
    '| --- | --- | --- | --- |',
  );
  for (const [dataType, counts] of [...report.perType.entries()].sort(
    ([a], [b]) => (a < b ? -1 : 1),
  )) {
    lines.push(
      `| ${dataType} | ${counts.foods} | ${counts.portions} | ${counts.skipped} |`,
    );
  }
  lines.push(
    `| **total** | ${build.foods.length} | ${build.portions.length} | ${report.skippedFoods.length} |`,
    '',
  );
  lines.push('## Energy', '');
  lines.push(
    `- energy_atwater_fallback: ${report.atwater.length}${report.atwater.length ? ` (${report.atwater.slice(0, 20).join(', ')}${report.atwater.length > 20 ? ', ...' : ''})` : ''}`,
  );
  lines.push(`- no energy and no Atwater inputs: ${report.noEnergy.length}`);
  lines.push(
    `- negative nutrient values ignored: ${report.negativeValues}`,
    '',
  );
  lines.push('## Portions and density', '');
  lines.push(`- foods with derived density_g_per_ml: ${report.densityDerived}`);
  lines.push(
    `- volume portions outside ${DENSITY_MIN}-${DENSITY_MAX} g/ml ignored: ${report.densityRejectedPortions}`,
  );
  lines.push(
    `- portions without an FDC id (synthesized negative ids): ${report.synthesizedPortionIds}`,
  );
  for (const [reason, count] of [...report.droppedPortions.entries()].sort(
    ([a], [b]) => (a < b ? -1 : 1),
  )) {
    lines.push(`- portions dropped (${reason}): ${count}`);
  }
  lines.push('', '## Skipped foods', '');
  if (report.skippedFoods.length === 0) lines.push('None.');
  for (const item of report.skippedFoods.slice(0, 50))
    lines.push(`- ${item.fdcId}: ${item.reason}`);
  lines.push('', '## Unmapped FDC nutrients', '');
  const unmapped = [...report.unmapped.entries()].sort(([a], [b]) => a - b);
  if (unmapped.length === 0) lines.push('None.');
  else {
    lines.push('| FDC id | Name | Values |', '| --- | --- | --- |');
    for (const [id, item] of unmapped)
      lines.push(
        `| ${id} | ${item.name.replace(/\|/g, '/')} | ${item.count} |`,
      );
  }
  lines.push('', '## Alias collisions', '');
  lines.push(
    `${report.aliasCollisions.length} aliases are shared by more than one food.`,
  );
  for (const [alias, owners] of report.aliasCollisions.slice(0, 50))
    lines.push(`- \`${alias}\`: ${owners.join(', ')}`);
  lines.push(
    '',
    '## Outputs',
    '',
    '| File | Bytes | SHA256 |',
    '| --- | --- | --- |',
  );
  for (const output of outputs)
    lines.push(`| ${output.name} | ${output.bytes} | \`${output.sha256}\` |`);
  return `${lines.join('\n')}\n`;
}

export async function writeOutputs(build, { outDir, packDate }) {
  mkdirSync(outDir, { recursive: true });
  const files = [
    ['food_catalog.csv', Buffer.from(toCsv(CATALOG_COLUMNS, build.foods))],
    [
      'food_catalog_portions.csv',
      Buffer.from(toCsv(PORTION_COLUMNS, build.portions)),
    ],
    [
      'nutrient_codes.csv',
      Buffer.from(toCsv(NUTRIENT_CODE_COLUMNS, build.nutrientCodes)),
    ],
  ];
  const pack = await buildPack(build, {
    packDate,
    path: join(outDir, `${PACK_FORMAT}.sqlite`),
  });
  files.push([`${PACK_FORMAT}.sqlite.gz`, pack]);
  const manifest = {
    version: `fdc-${packDate}`,
    format: PACK_FORMAT,
    created_at: `${packDate}T00:00:00Z`,
    source_versions: build.sourceVersions,
    food_count: build.foods.length,
    portion_count: build.portions.length,
    bytes: pack.length,
    sha256: sha256(pack),
    license: LICENSE,
    attribution: ATTRIBUTION,
  };
  files.push([
    `${PACK_FORMAT}.manifest.json`,
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
  ]);
  const outputs = files.map(([name, buffer]) => ({
    name,
    bytes: buffer.length,
    sha256: sha256(buffer),
  }));
  files.push(['import_report.md', Buffer.from(renderReport(build, outputs))]);
  for (const [name, buffer] of files) writeFileSync(join(outDir, name), buffer);
  return { manifest, outputs };
}

export function readFdcJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
}

// ---------------------------------------------------------------------------
// CLI

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      foundation: { type: 'string' },
      'foundation-version': { type: 'string' },
      'sr-legacy': { type: 'string' },
      'sr-legacy-version': { type: 'string' },
      fndds: { type: 'string' },
      'fndds-version': { type: 'string' },
      'nutrient-csv': { type: 'string' },
      map: { type: 'string' },
      'pack-date': { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!values.out) throw new Error('--out is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values['pack-date'] ?? ''))
    throw new Error('--pack-date YYYY-MM-DD is required.');
  const map = JSON.parse(readFileSync(values.map ?? defaultMapPath, 'utf8'));
  if (!values['nutrient-csv'])
    throw new Error('--nutrient-csv (from the same FDC release) is required.');
  const problems = verifyAgainstNutrientCsv(
    map,
    readFileSync(values['nutrient-csv'], 'utf8'),
  );
  if (problems.length > 0)
    throw new Error(
      `Nutrient map does not match nutrient.csv:\n${problems.join('\n')}`,
    );
  const inputs = [];
  for (const flag of ['foundation', 'sr-legacy', 'fndds']) {
    if (values[flag] === undefined) continue;
    const version = values[`${flag}-version`];
    if (!/^\d{4}-\d{2}(-\d{2})?$/.test(version ?? ''))
      throw new Error(`--${flag}-version YYYY-MM[-DD] is required.`);
    inputs.push({ flag, version, json: readFdcJson(resolve(values[flag])) });
  }
  if (inputs.length === 0)
    throw new Error('Give at least one of --foundation, --sr-legacy, --fndds.');
  const build = buildCatalog(inputs, map);
  const { manifest } = await writeOutputs(build, {
    outDir: resolve(values.out),
    packDate: values['pack-date'],
  });
  process.stdout.write(
    `${JSON.stringify({ foods: manifest.food_count, portions: manifest.portion_count, pack_bytes: manifest.bytes, pack_sha256: manifest.sha256 })}\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
