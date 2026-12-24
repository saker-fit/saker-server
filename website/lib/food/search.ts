import type { CatalogFood, CatalogPortion } from "./entry.ts";

/** The food catalog is not in the website's schema snapshot yet, so it is read untyped. */
type Client = { from: (table: string) => any };

const CATALOG_COLUMNS = "catalog_id, name, search_text, nutrients, default_portion_id";
const PORTION_COLUMNS = "portion_id, catalog_id, amount, unit, modifier, description, gram_weight";

/** Lower case, accents folded, anything but letters and digits a space: how the catalog stores its search text. */
export function normalizeQuery(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The words of a query; a plural "s" is dropped so "eggs" finds "egg". */
export function queryWords(query: string): string[] {
  const words = normalizeQuery(query).split(" ").filter(Boolean).slice(0, 8);
  return [...new Set(words.map((word) => (word.length >= 4 && word.endsWith("s") ? word.slice(0, -1) : word)))];
}

type CatalogRow = Omit<CatalogFood, "portions"> & { search_text: string };

/** Foods that start with the first word come first, then the shorter, plainer names. */
export function rankCatalog(rows: CatalogRow[], words: string[]): CatalogRow[] {
  const startsWith = (row: CatalogRow) => Number(row.search_text.startsWith(words[0] ?? ""));
  return [...new Map(rows.map((row) => [row.catalog_id, row])).values()].sort(
    (a, b) => startsWith(b) - startsWith(a) || a.name.length - b.name.length || a.catalog_id.localeCompare(b.catalog_id),
  );
}

async function withPortions(client: Client, rows: CatalogRow[]): Promise<CatalogFood[]> {
  if (!rows.length) return [];
  const response = await client.from("food_catalog_portions").select(PORTION_COLUMNS)
    .in("catalog_id", rows.map((row) => row.catalog_id)).order("seq", { ascending: true }).order("portion_id", { ascending: true });
  if (response.error) throw response.error;
  const portions = (response.data ?? []) as Array<CatalogPortion & { catalog_id: string }>;
  return rows.map((row) => ({ ...row, portions: portions.filter((portion) => portion.catalog_id === row.catalog_id) }));
}

/** USDA foods whose text has every word of the query. */
export async function searchCatalog(client: Client, query: string, limit = 15): Promise<CatalogFood[]> {
  const words = queryWords(query);
  if (!words.length) return [];
  const matching = () =>
    words.reduce((builder, word) => builder.like("search_text", `%${word}%`), client.from("food_catalog").select(CATALOG_COLUMNS));
  // A common word matches more foods than are read, so the ones that start with it are asked for on their own.
  const responses = await Promise.all([matching().like("search_text", `${words[0]}%`).limit(300), matching().limit(300)]);
  for (const response of responses) if (response.error) throw response.error;
  const ranked = rankCatalog(responses.flatMap((response) => (response.data ?? []) as CatalogRow[]), words);
  return withPortions(client, ranked.slice(0, limit));
}

export async function catalogFood(client: Client, catalogId: string): Promise<CatalogFood | null> {
  const response = await client.from("food_catalog").select(CATALOG_COLUMNS).eq("catalog_id", catalogId).limit(1);
  if (response.error) throw response.error;
  return (await withPortions(client, (response.data ?? []) as CatalogRow[]))[0] ?? null;
}
