// One Open Food Facts product as a food_cache row. The rules are the app's own
// (FoodCacheEntry.tryFromOffJson in lib/models/nutrition_models.dart); both
// sides are checked against test/fixtures/off_food_rows.json.

type Json = Record<string, unknown>;

const MASS_OR_VOLUME = /(\d+(?:[.,]\d+)?)\s*(g|gr|gram|grams|oz|ml|l)\b/gi;
const IMAGE_URL = /^https:\/\/(images|static)\.openfoodfacts\.(org|net)\//;

/** [name in serving_nutrition, food_cache column, Open Food Facts names]. */
const NUTRIENTS: [string, string, string[]][] = [
  ['calories', 'calories_100g', ['energy-kcal']],
  ['protein_g', 'protein_100g', ['proteins']],
  ['carbs_g', 'carbs_100g', ['carbohydrates']],
  ['fat_g', 'fat_100g', ['fat']],
  ['fiber_g', 'fiber_100g', ['fiber']],
  ['sugar_g', 'sugar_100g', ['sugars']],
  ['added_sugar_g', 'added_sugar_100g', ['added-sugars', 'added_sugars']],
  ['iron_g', 'iron_100g', ['iron']],
  ['vitamin_d_g', 'vitamin_d_100g', ['vitamin-d', 'vitamin_d']],
  ['calcium_g', 'calcium_100g', ['calcium']],
  ['magnesium_g', 'magnesium_100g', ['magnesium']],
  ['potassium_g', 'potassium_100g', ['potassium']],
  ['vitamin_b12_g', 'vitamin_b12_100g', ['vitamin-b12', 'vitamin_b12']],
];

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'string' && value.trim() !== '') value = Number(value.trim().replaceAll(',', '.'));
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function read(nutriments: Json, names: string[], suffix: string): number | undefined {
  for (const name of names) {
    const value = toNumber(nutriments[name + suffix]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Some countries' labels state energy in kilojoules only; the kcal are worked out from those. */
function withKcal(nutriments: Json): Json {
  if (['_100g', '_serving'].some((suffix) => read(nutriments, ['energy-kcal'], suffix) !== undefined)) return nutriments;
  const result = { ...nutriments };
  for (const suffix of ['_100g', '_serving']) {
    const kj = read(nutriments, ['energy-kj'], suffix);
    if (kj !== undefined) result['energy-kcal' + suffix] = kj / 4.184;
  }
  return result;
}

/** The gram or millilitre weight a serving text states last: "1 bar (25 g)" is 25. */
export function servingGrams(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined;
  const last = [...text.matchAll(MASS_OR_VOLUME)].at(-1);
  if (!last) return undefined;
  const amount = Number(last[1].replace(',', '.'));
  if (!(amount > 0)) return undefined;
  const unit = last[2].toLowerCase();
  return unit === 'oz' ? amount * 28.3495 : unit === 'l' ? amount * 1000 : amount;
}

function brandLabel(raw: string): string {
  const text = raw.trim();
  if (!/^[a-z]{2,3}:/.test(text)) return text;
  return text.slice(text.indexOf(':') + 1).split(/[-_\s]+/).filter((word) => word !== '')
    .map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
}

function brands(value: unknown): string | undefined {
  const parts = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const labels = parts.filter((part): part is string => typeof part === 'string')
    .map(brandLabel).filter((label) => label !== '');
  return labels.length > 0 ? [...new Set(labels)].join(', ') : undefined;
}

function categories(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.filter((tag): tag is string => typeof tag === 'string' && tag !== '')
    .map((tag) => tag.slice(tag.indexOf(':') + 1).replace(/[-_]/g, ' ').toLowerCase());
  return result.length > 0 ? result : undefined;
}

const within = (value: unknown, max: number) =>
  value === undefined || (typeof value === 'number' && value >= 0 && value <= max);

/** Null for a product the app would not store either. */
export function foodRowFromProduct(product: Json): Json | null {
  const name = typeof product.product_name === 'string' ? product.product_name : '';
  const code = typeof product.code === 'string' ? product.code : '';
  const brand = brands(product.brands);
  if (!/^[0-9]{6,24}$/.test(code) || name === '' || name.length > 100) return null;
  if (brand !== undefined && brand.length > 50) return null;

  const nutriments = typeof product.nutriments === 'object' && product.nutriments !== null
    ? withKcal(product.nutriments as Json)
    : {};
  const servingText = typeof product.serving_size === 'string' ? product.serving_size : undefined;
  const grams = servingGrams(servingText);

  const row: Json = { barcode: code, name, brand };
  const serving: Json = {};
  for (const [key, column, names] of NUTRIENTS) {
    const per100 = read(nutriments, names, '_100g');
    const perServing = read(nutriments, names, '_serving');
    row[column] = per100 ?? (grams && perServing !== undefined ? perServing * 100 / grams : undefined);
    const amount = perServing ?? (grams && per100 !== undefined ? per100 * grams / 100 : undefined);
    if (amount !== undefined) serving[key] = amount;
  }
  const sodium = read(nutriments, ['sodium'], '_serving');
  row.sodium_100g = read(nutriments, ['sodium'], '_100g') ??
    (grams && sodium !== undefined ? sodium * 100 / grams : undefined);

  const { calories_100g: kcal, protein_100g: protein, carbs_100g: carbs, fat_100g: fat } = row;
  if (!within(kcal, 902) || ![protein, carbs, fat, row.fiber_100g].every((v) => within(v, 100))) return null;
  if ([kcal, protein, carbs, fat].every((v) => v !== undefined)) {
    const expected = (protein as number) * 4 + (carbs as number) * 4 + (fat as number) * 9;
    if ((kcal as number) < expected * 0.8 - 5 || (kcal as number) > expected * 1.2 + 5) return null;
  }

  const hasServing = Object.keys(serving).length > 0;
  const grade = typeof product.nutriscore_grade === 'string' ? product.nutriscore_grade.toLowerCase() : '';
  const nova = product.nova_group;
  const image = product.image_front_small_url;
  row.serving_description = servingText?.trim();
  row.serving_size_g = grams;
  row.serving_basis = hasServing ? 'serving' : 'per_100g';
  row.serving_nutrition = hasServing ? serving : undefined;
  row.nutriscore_grade = /^[a-e]$/.test(grade) ? grade : undefined;
  row.nova_group = [1, 2, 3, 4].includes(nova as number) ? nova : undefined;
  row.image_url = typeof image === 'string' && IMAGE_URL.test(image) ? image : undefined;
  row.off_categories = categories(product.categories_tags);
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}
